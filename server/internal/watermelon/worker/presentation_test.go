package worker_test

import (
	workertest "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestPresentationStepEventsAndMovingCheckpoint(t *testing.T) {
	node := os.Getenv("WATERMELON_NODE")
	if node == "" {
		node = "node"
	}
	script := os.Getenv("WATERMELON_TEST_WORKER")
	if script == "" {
		script, _ = filepath.Abs("../../../../watermelon-server/build/runtime/worker.cjs")
	}
	p, err := workertest.New(t, node, script, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	ctx := context.Background()
	initial, err := p.Compute(ctx, nil, 42, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(initial.Frames) != 1 || initial.Frames[0].Ticks != 0 {
		t.Fatal("initial presentation frame missing")
	}
	x := 200.0
	drop, err := p.Compute(ctx, initial.State, 0, 0, &game.Action{Kind: "drop", X: &x})
	if err != nil {
		t.Fatal(err)
	}
	if !drop.Accepted || len(drop.Frames) != 1 || drop.Frames[0].Ticks != 0 || len(drop.Frames[0].Events) != 1 || drop.Frames[0].Events[0].Type != "drop" || drop.Frames[0].Events[0].ID == nil {
		t.Fatal("same-tick drop frame missing")
	}
	continuous, err := p.Compute(ctx, drop.State, 0, 60, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(continuous.Frames) != 20 {
		t.Fatalf("expected 3-tick sampling: %d", len(continuous.Frames))
	}
	for _, f := range continuous.Frames {
		if f.Ticks%3 != 0 || len(f.Fruits) != 1 || f.Fruits[0].BornAt != drop.State.Fruits[0].BornAt {
			t.Fatal("frame sampling or birth time changed")
		}
	}
	mid, err := p.Compute(ctx, drop.State, 0, 30, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Start a fresh process to prove only the trusted moving checkpoint is needed.
	restored, err := workertest.New(t, node, script, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	end, err := restored.Compute(ctx, mid.State, 0, 60, nil)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := json.Marshal(continuous.State)
	b, _ := json.Marshal(end.State)
	if !bytes.Equal(a, b) {
		t.Fatal("presentation capture changed moving checkpoint recovery")
	}
	a, _ = json.Marshal(continuous.Frames)
	b, _ = json.Marshal(append(mid.Frames, end.Frames...))
	if !bytes.Equal(a, b) {
		t.Fatal("restored moving timeline differs from continuous execution")
	}
	// A merge at tick 61 must be captured there, before the ordinary tick-63 sample.
	state := *initial.State
	state.Ticks = 60
	state.NextID = 3
	state.Drops = 2
	state.Fruits = []game.Fruit{{ID: 1, Level: 0, X: 200, Y: 200, BornAt: 0}, {ID: 2, Level: 0, X: 239, Y: 200, BornAt: 0}}
	merged, err := p.Compute(ctx, &state, 0, 66, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(merged.Frames) < 3 || merged.Frames[0].Ticks != 61 || merged.Frames[0].Score != 1 || len(merged.Frames[0].Events) != 1 || merged.Frames[0].Events[0].Type != "merge" || merged.Frames[0].Events[0].Tick != 61 {
		t.Fatalf("merge event was moved to batch end: %+v", merged.Frames)
	}
	for _, frame := range merged.Frames {
		for _, event := range frame.Events {
			if event.Tick != frame.Ticks {
				t.Fatal("event detached from its actual state tick")
			}
		}
	}
}
