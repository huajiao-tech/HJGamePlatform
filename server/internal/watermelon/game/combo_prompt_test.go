package game_test

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
)

// Every case owns its MemoryStore, Node pool and clock. No shared DB, ports or
// process-global state; keep these cases sequential with the package fixtures.
func TestComboPromptPendingWaveClearedOnTerminal(t *testing.T) {
	for _, reason := range []string{"left", "idle", "disconnected"} {
		t.Run(reason, func(t *testing.T) {
			s, db, now := fixture(t)
			ctx := context.Background()
			a := cmd(t, s, "u0", game.Command{Kind: "create", Mode: "single", OperationID: "combo-terminal"})
			r, _ := db.Load(ctx, a.RoomID)
			p := r.Player("u0")
			r.StartedAt = now.UnixMilli() - 1000
			p.State.Ticks, p.State.LastMergeTick, p.State.ComboCount, p.State.Score = 60, 60, 5, 31
			if reason == "idle" {
				p.LastDrop = now.UnixMilli() - game.IdleMillis
			} else if reason == "disconnected" {
				p.Lease = now.UnixMilli()
			}
			if err := db.Commit(ctx, r.Revision, r, nil); err != nil {
				t.Fatal(err)
			}
			if reason == "left" {
				action(t, s, r, "u0", "leave", "combo-leave")
			} else if err := s.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			r, _ = db.Load(ctx, r.ID)
			p = r.Player("u0")
			if p.Status != "finished" || p.Reason != reason || p.State.ComboCount != 0 || p.State.LastMergeTick != -181 || p.State.Score != 31 {
				t.Fatalf("terminal checkpoint retained pending praise: status=%s reason=%s count=%d tick=%d score=%d", p.Status, p.Reason, p.State.ComboCount, p.State.LastMergeTick, p.State.Score)
			}
			_, self, err := s.View(ctx, "u0", "session-u0", r.ID)
			if err != nil || self.ComboCount != 0 || self.LastMergeTick != -181 || self.Checkpoint.ComboCount != 0 {
				t.Fatal("terminal private projection retained a pending wave", err)
			}
			// A second service reads the persisted terminal state after restart.
			restarted := game.New(db, s.Computer)
			restarted.Clock = func() time.Time { return *now }
			if err := restarted.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			r, _ = db.Load(ctx, r.ID)
			if r.Player("u0").State.ComboCount != 0 || len(db.Results) != 1 {
				t.Fatal("restart revived praise or duplicated settlement")
			}
			for _, frame := range r.Player("u0").Frames {
				frame = decodedFrame(t, frame)
				for _, event := range frame.Events {
					if event.Type == "combo_prompt" {
						t.Fatal("terminal path created a delayed prompt")
					}
				}
			}
		})
	}
}

func TestComboPromptCommitFailureAndReplay(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	a := cmd(t, s, "u0", game.Command{Kind: "create", Mode: "single", OperationID: "combo-commit"})
	r, _ := db.Load(ctx, a.RoomID)
	p := r.Player("u0")
	p.State.Ticks, p.State.LastMergeTick, p.State.ComboCount, p.State.Score = 60, 60, 5, 30
	r.StartedAt = now.UnixMilli() - 1000
	if err := db.Commit(ctx, r.Revision, r, nil); err != nil {
		t.Fatal(err)
	}
	before, _ := json.Marshal(r)
	*now = now.Add(time.Second)
	db.Fail = true
	if err := s.Tick(ctx); err == nil {
		t.Fatal("failed prompt transaction acknowledged")
	}
	db.Fail = false
	unchanged, _ := db.Load(ctx, r.ID)
	encoded, _ := json.Marshal(unchanged)
	if string(encoded) != string(before) {
		t.Fatal("failed transaction consumed the pending wave")
	}
	if err := s.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	prompts := func(r *game.Room) []game.PresentationEvent {
		out := []game.PresentationEvent{}
		for _, frame := range r.Player("u0").Frames {
			frame = decodedFrame(t, frame)
			for _, event := range frame.Events {
				if event.Type == "combo_prompt" {
					out = append(out, event)
				}
			}
		}
		return out
	}
	first := prompts(r)
	if len(first) != 1 || first[0].EffectType == "" || first[0].EventID == "" || first[0].Tick != 120 {
		t.Fatalf("retry did not commit exactly one complete prompt: %+v", first)
	}
	if err := s.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	if !reflect.DeepEqual(first, prompts(r)) || r.Player("u0").State.ComboCount != 0 {
		t.Fatal("same-tick retry duplicated or changed the settled prompt")
	}
}
