package game_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
)

type gatedAdvanceComputer struct {
	game.Computer
	entered chan struct{}
	release chan struct{}
}

func (c *gatedAdvanceComputer) ComputeParallelism() int { return 5 }

type failedAdvanceComputer struct {
	game.Computer
}

func (c failedAdvanceComputer) Compute(ctx context.Context, state *game.Simulation, seed uint32, until int64, action *game.Action) (*game.ComputeResult, error) {
	if state != nil && action == nil && len(state.Fruits) > 0 && state.Fruits[0].X == 150 {
		return nil, errors.New("advance unavailable")
	}
	return c.Computer.Compute(ctx, state, seed, until, action)
}

func TestFailedParallelAdvanceCannotCommitPartialBoards(t *testing.T) {
	s, store, now := fixture(t)
	r := setup(t, s, 7)
	readyStart(t, s, r)
	ctx := context.Background()
	for i := 0; i < 7; i++ {
		x := 100 + float64(i)*50
		cmd(t, s, fmt.Sprintf("u%d", i), game.Command{Kind: "drop", OperationID: "first-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x})
	}
	before, err := store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	expected, _ := json.Marshal(before)
	s.Computer = failedAdvanceComputer{s.Computer}
	*now = now.Add(100 * time.Millisecond)
	if err := s.Tick(ctx); err == nil || err.Error() != "advance unavailable" {
		t.Fatalf("advance failure was lost: %v", err)
	}
	after, err := store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	actual, _ := json.Marshal(after)
	if !bytes.Equal(expected, actual) {
		t.Fatal("one failed board advanced other durable boards or presentation events")
	}
}

func (c *gatedAdvanceComputer) Compute(ctx context.Context, state *game.Simulation, seed uint32, until int64, action *game.Action) (*game.ComputeResult, error) {
	if state != nil && action == nil {
		c.entered <- struct{}{}
		select {
		case <-c.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return c.Computer.Compute(ctx, state, seed, until, action)
}

func TestSevenBoardsAdvanceConcurrentlyWithSerialCoreResults(t *testing.T) {
	s, store, now := fixture(t)
	r := setup(t, s, 7)
	readyStart(t, s, r)
	ctx := context.Background()
	for i := 0; i < 7; i++ {
		x := 100 + float64(i)*50
		cmd(t, s, fmt.Sprintf("u%d", i), game.Command{Kind: "drop", OperationID: "first-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x})
	}
	r, err := store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	core := s.Computer
	expected := make([][]byte, len(r.Players))
	for i, p := range r.Players {
		result, err := core.Compute(ctx, p.State, 0, p.State.Ticks+6, nil)
		if err != nil {
			t.Fatal(err)
		}
		expected[i], _ = json.Marshal(result.State)
	}
	gate := &gatedAdvanceComputer{Computer: core, entered: make(chan struct{}, 8), release: make(chan struct{})}
	s.Computer = gate
	*now = now.Add(100 * time.Millisecond)
	done := make(chan struct{})
	var tickError error
	go func() { defer close(done); tickError = s.Tick(ctx) }()
	var once sync.Once
	release := func() { once.Do(func() { close(gate.release) }) }
	t.Cleanup(func() {
		release()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
		}
	})
	for i := 0; i < 5; i++ {
		select {
		case <-gate.entered:
		case <-time.After(time.Second):
			release()
			t.Fatal("room-local admission prevented independent boards from reaching the shared scheduler")
		}
	}
	select {
	case <-gate.entered:
		t.Fatal("room submitted more boards than the healthy pool hint")
	case <-time.After(20 * time.Millisecond):
	}
	release()
	<-done
	if tickError != nil {
		t.Fatal(tickError)
	}
	after, err := store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	for i, p := range after.Players {
		actual, _ := json.Marshal(p.State)
		if !bytes.Equal(actual, expected[i]) {
			t.Fatalf("seat %d differs from the same core's serial advance", i)
		}
		if p.State.Fruits[0].X != r.Players[i].State.Fruits[0].X {
			t.Fatalf("seat %d acquired another player's fruit", i)
		}
	}
}
