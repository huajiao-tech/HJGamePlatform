package game_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	game "billiards.local/server/internal/watermelon/game"
)

func clientFixture(t *testing.T) (*game.Service, *game.MemoryStore, *game.Room, *time.Time, *game.CheckpointReport) {
	t.Helper()
	db := game.NewMemoryStore()
	s := game.NewClientSimulation(db)
	now := time.UnixMilli(1700000000000)
	s.Clock = func() time.Time { return now }
	ack := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "create", Mode: "single"})
	r, err := db.Load(context.Background(), ack.RoomID)
	if err != nil {
		t.Fatal(err)
	}
	return s, db, r, &now, &game.CheckpointReport{StateSeq: 1, State: game.Simulation{
		Schema: 3, RulesVersion: 5, Seed: r.Seed, Phase: "playing", Fruits: []game.Fruit{}, NextID: 1,
		ShakeRemaining: 3, RemoveRemaining: 3, LastMergeTick: -181,
	}}
}

func TestClientSimulationActionReceiptCheckpointAndLock(t *testing.T) {
	ctx := context.Background()
	s, db, r, now, cp := clientFixture(t)
	report := func() (uint64, error) { return s.SubmitCheckpoint(ctx, r.ID, r.MatchID, "u0", "session-u0", *cp) }
	tick, x := int64(0), 250.0
	drop := game.Command{Kind: "drop", OperationID: "d1", RoomID: r.ID, MatchID: r.MatchID, ActionSeq: 1, Tick: &tick, X: &x}
	submit := func(c game.Command) (*game.Receipt, error) { return s.Execute(ctx, "u0", "u0", "session-u0", c) }
	if _, err := submit(drop); err == nil || err.Error() != "checkpoint_required" {
		t.Fatalf("first input before baseline: %v", err)
	}
	if seq, err := report(); err != nil || seq != 1 {
		t.Fatalf("initial checkpoint: %d %v", seq, err)
	}
	first, err := submit(drop)
	if err != nil || first.ActionSeq != 1 {
		t.Fatalf("drop: %+v %v", first, err)
	}
	retry, err := submit(drop)
	if err != nil || *retry != *first {
		t.Fatalf("idempotent receipt: %+v %v", retry, err)
	}
	tick++
	if _, err := submit(drop); !errors.Is(err, game.ErrConflict) {
		t.Fatalf("changed tick: %v", err)
	}
	tick--
	cp.StateSeq++
	if _, err := report(); err == nil || err.Error() != "invalid_checkpoint" {
		t.Fatalf("stale inclusion: %v", err)
	}
	room, _ := db.Load(ctx, r.ID)
	view := room.ClientView(room.Player("u0"), 0, true)
	if len(view.Actions) != 1 || view.IncludedActionSeq != 0 || view.State.Score != 0 {
		t.Fatalf("baseline and confirmed tail: %+v", view)
	}
	cp.IncludedActionSeq, cp.State.Score, cp.State.Drops, cp.State.NextDropTick = 1, 17, 1, 23
	if seq, err := report(); err != nil || seq != 2 {
		t.Fatalf("checkpoint: %d %v", seq, err)
	}
	if _, err := report(); err != nil {
		t.Fatalf("retry checkpoint: %v", err)
	}
	cp.State.Score++
	if _, err := report(); !errors.Is(err, game.ErrConflict) {
		t.Fatalf("changed checkpoint: %v", err)
	}
	*now = now.Add(89 * time.Second)
	if err := s.Heartbeat(ctx, "u0", "session-u0"); err != nil {
		t.Fatal(err)
	}
	*now = now.Add(31 * time.Second)
	if err := s.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	room, _ = db.Load(ctx, r.ID)
	p := room.Player("u0")
	if p.Reason != "idle" || p.Final == nil || p.Final.Score != 17 || p.Final.StateSeq != 2 ||
		p.Final.IncludedActionSeq != 1 || room.Phase != "finished" {
		t.Fatalf("score watermark: %+v %+v", p, p.Final)
	}
	if db.Results[r.MatchID].Players[0].Final.Score != 17 {
		t.Fatal("result lost score proof")
	}
}

func TestClientSimulationTailBackpressureAndTerminal(t *testing.T) {
	ctx := context.Background()
	s, db, r, now, cp := clientFixture(t)
	report := func() (uint64, error) { return s.SubmitCheckpoint(ctx, r.ID, r.MatchID, "u0", "session-u0", *cp) }
	*now = now.Add(30 * time.Second)
	if _, err := report(); err != nil {
		t.Fatal(err)
	}
	x := 250.0
	for i := 0; i < 65; i++ {
		tick := int64(i * 23)
		_, err := s.Execute(ctx, "u0", "u0", "session-u0", game.Command{Kind: "drop", OperationID: fmt.Sprintf("d%d", i),
			RoomID: r.ID, MatchID: r.MatchID, ActionSeq: uint64(i + 1), Tick: &tick, X: &x})
		if i < 64 && err != nil || i == 64 && (err == nil || err.Error() != "checkpoint_required") {
			t.Fatalf("action %d: %v", i, err)
		}
	}
	cp.StateSeq, cp.IncludedActionSeq, cp.Tick = 2, 64, 64*23
	cp.State.Ticks, cp.State.NextDropTick, cp.State.Drops = cp.Tick, cp.Tick, 64
	if _, err := report(); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	p := r.Player("u0")
	if len(p.Actions) != 64 || len(r.ClientView(p, 0, true).Actions) != 0 {
		t.Fatal("checkpoint did not preserve covered actions for live cursors and exclude them from recovery")
	}
	tick := cp.Tick
	if _, err := s.Execute(ctx, "u0", "u0", "session-u0", game.Command{Kind: "drop", OperationID: "after-checkpoint",
		RoomID: r.ID, MatchID: r.MatchID, ActionSeq: 65, Tick: &tick, X: &x}); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	p = r.Player("u0")
	if len(p.Actions) != 64 || p.Actions[0].Sequence != 2 || p.Actions[63].Sequence != 65 {
		t.Fatal("the full replay window must evict only the oldest covered action")
	}
	reason := "spill"
	cp.StateSeq, cp.State.Phase, cp.State.EndReason = 3, "over", &reason
	cp.IncludedActionSeq, cp.State.Drops, cp.State.NextDropTick = 65, 65, tick+23
	if _, err := report(); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Phase != "finished" || r.Player("u0").Final.Source != "client" {
		t.Fatalf("client terminal not committed: %+v", r)
	}
}
