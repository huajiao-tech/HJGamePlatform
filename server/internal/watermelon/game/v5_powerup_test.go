package game_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
)

func TestV5PendingHammerTerminalRefundAtomic(t *testing.T) {
	for _, reason := range []string{"left", "idle", "disconnected"} {
		t.Run(reason, func(t *testing.T) {
			s, db, now := fixture(t)
			ctx := context.Background()
			receipt := cmd(t, s, "u0", game.Command{Kind: "create", Mode: "single", OperationID: "terminal-create"})
			r, _ := db.Load(ctx, receipt.RoomID)
			x := 200.0
			cmd(t, s, "u0", game.Command{Kind: "drop", OperationID: "terminal-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x})
			cmd(t, s, "u0", game.Command{Kind: "shake", OperationID: "terminal-shake", RoomID: r.ID, MatchID: r.MatchID})
			*now = now.Add(2200 * time.Millisecond)
			for i := 0; i < 3; i++ {
				if err := s.Tick(ctx); err != nil {
					t.Fatal(err)
				}
			}
			r, _ = db.Load(ctx, r.ID)
			id := r.Player("u0").State.Fruits[0].ID
			remove := game.Command{Kind: "remove_fruit", OperationID: "hammer-original", RoomID: r.ID, MatchID: r.MatchID, FruitID: &id}
			cmd(t, s, "u0", remove)
			r, _ = db.Load(ctx, r.ID)
			p := r.Player("u0")
			if p.State.PendingRemoval == nil || p.State.RemoveRemaining != 2 || p.State.PendingRemoval.OperationID != remove.OperationID {
				t.Fatal("reservation not durable")
			}
			if !p.State.ShakeProtected {
				t.Fatal("terminal fixture lost active protection")
			}
			if reason == "idle" {
				p.LastDrop = now.UnixMilli() - game.IdleMillis
			}
			if reason == "disconnected" {
				p.Lease = now.UnixMilli()
			}
			if err := db.Commit(ctx, r.Revision, r, nil); err != nil {
				t.Fatal(err)
			}
			before, _ := json.Marshal(r)
			terminate := func() error {
				if reason == "left" {
					_, err := s.Execute(ctx, "u0", "u0", "session-u0", game.Command{Kind: "leave", OperationID: "terminal-leave", RoomID: r.ID, MatchID: r.MatchID})
					return err
				}
				return s.Tick(ctx)
			}
			db.Fail = true
			if err := terminate(); err == nil {
				t.Fatal("failed transaction acknowledged terminal refund")
			}
			db.Fail = false
			unchanged, _ := db.Load(ctx, r.ID)
			encoded, _ := json.Marshal(unchanged)
			if string(encoded) != string(before) {
				t.Fatal("failed terminal transaction consumed reservation")
			}
			if err := terminate(); err != nil {
				t.Fatal(err)
			}
			r, _ = db.Load(ctx, r.ID)
			p = r.Player("u0")
			if p.Status != "finished" || p.Reason != reason || p.State.Phase != "over" || p.State.EndReason == nil || *p.State.EndReason != reason || p.State.PendingRemoval != nil || p.State.ShakeProtected || p.State.RemoveRemaining != 3 || len(db.Results) != 1 {
				t.Fatalf("terminal cleanup mismatch: %+v", p)
			}
			cancelled := 0
			for _, f := range p.Frames {
				f = decodedFrame(t, f)
				for _, e := range f.Events {
					if e.Type == "remove_cancel" {
						cancelled++
						if e.OperationID != remove.OperationID || e.Reason != "round_over" || e.EventID == "" {
							t.Fatal("cancel lost original operation identity")
						}
					}
				}
			}
			if cancelled != 1 {
				t.Fatal("expected exactly one reservation cancellation", cancelled)
			}
			*now = now.Add(time.Second)
			if err := s.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			r, _ = db.Load(ctx, r.ID)
			if r.Player("u0").State.RemoveRemaining != 3 || len(db.Results) != 1 {
				t.Fatal("terminal replay refunded twice or settled again")
			}
		})
	}
}

func TestV5ShakeProtectionOnlyNewAcceptedDropReleases(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	receipt := cmd(t, s, "u0", game.Command{Kind: "create", Mode: "single", OperationID: "protected-create"})
	r, _ := db.Load(ctx, receipt.RoomID)
	x := 200.0
	drop := game.Command{Kind: "drop", OperationID: "before-shake-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	cmd(t, s, "u0", drop)
	shake := game.Command{Kind: "shake", OperationID: "protected-shake", RoomID: r.ID, MatchID: r.MatchID}
	cmd(t, s, "u0", shake)
	*now = now.Add(2200 * time.Millisecond)
	for i := 0; i < 3; i++ {
		if err := s.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	r, _ = db.Load(ctx, r.ID)
	if !r.Player("u0").State.ShakeProtected || r.Player("u0").State.ShakeUntilTick > r.Player("u0").State.Ticks {
		t.Fatal("shake did not finish with durable protection")
	}
	cmd(t, s, "u0", drop)
	r, _ = db.Load(ctx, r.ID)
	if !r.Player("u0").State.ShakeProtected || r.Player("u0").State.Drops != 1 {
		t.Fatal("old receipt released protection")
	}
	_, self, err := s.View(ctx, "u0", "session-u0", r.ID)
	if err != nil || !self.ShakeProtected {
		t.Fatal("sync released protection", err)
	}
	drop.OperationID = "next-drop"
	db.Fail = true
	if _, err := s.Execute(ctx, "u0", "u0", "session-u0", drop); err == nil {
		t.Fatal("failed drop acknowledged")
	}
	db.Fail = false
	r, _ = db.Load(ctx, r.ID)
	if !r.Player("u0").State.ShakeProtected {
		t.Fatal("failed commit released protection")
	}
	cmd(t, s, "u0", drop)
	r, _ = db.Load(ctx, r.ID)
	if r.Player("u0").State.ShakeProtected || r.Player("u0").State.Drops != 2 {
		t.Fatal("new accepted drop did not release protection exactly once")
	}
}
