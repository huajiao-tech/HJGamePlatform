package game_test

import (
	"billiards.local/server/internal/watermelon/game"
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestPowerUpsAtomicReplayAndIdle(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	a := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "tools-single", Mode: "single"})
	r, _ := db.Load(ctx, a.RoomID)
	load := func() *game.Player {
		t.Helper()
		r, _ = db.Load(ctx, r.ID)
		return r.Player("u0")
	}
	assertRejected := func(c game.Command, reason string) {
		t.Helper()
		if _, err := s.Execute(ctx, "u0", "u0", "session-u0", c); err == nil || err.Error() != reason {
			t.Fatalf("%s rejection: %v; want %s", c.Kind, err, reason)
		}
		if _, err := db.Operation(ctx, "u0", c.OperationID); err != game.ErrNotFound {
			t.Fatal("rejected action acquired a receipt", err)
		}
	}
	shake := game.Command{Kind: "shake", OperationID: "shake", RoomID: r.ID, MatchID: r.MatchID}
	initial := load().State
	if initial.Schema != 3 || initial.RulesVersion != 5 || initial.ShakeRemaining != 3 || initial.RemoveRemaining != 3 || initial.LastMergeTick != -181 {
		t.Fatal("new rule state was not initialized")
	}
	assertRejected(shake, "empty_board")
	x := 200.0
	drop := game.Command{Kind: "drop", OperationID: "tools-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	cmd(t, s, "u0", drop)
	lastDrop := load().LastDrop
	*now = now.Add(100 * time.Millisecond)
	before, _ := json.Marshal(r)
	db.Fail = true
	if _, err := s.Execute(ctx, "u0", "u0", "session-u0", shake); err == nil {
		t.Fatal("failed commit acknowledged shake")
	}
	db.Fail = false
	after, _ := json.Marshal(func() *game.Room { q, _ := db.Load(ctx, r.ID); return q }())
	if string(before) != string(after) {
		t.Fatal("failed shake changed committed room or frames")
	}
	if _, err := db.Operation(ctx, "u0", shake.OperationID); err != game.ErrNotFound {
		t.Fatal("failed shake committed receipt")
	}
	first := cmd(t, s, "u0", shake)
	committed, _ := json.Marshal(load())
	if retry := cmd(t, s, "u0", shake); *first != *retry {
		t.Fatal("shake retry changed receipt")
	}
	replayed, _ := json.Marshal(load())
	if string(committed) != string(replayed) || r.Player("u0").State.ShakeRemaining != 2 || r.Player("u0").State.ShakeUntilTick != 138 {
		t.Fatal("shake replay duplicated deduction or events")
	}
	p := load()
	frame := decodedFrame(t, p.Frames[len(p.Frames)-1])
	if frame.ShakeRemaining != 2 || frame.ShakeUntilTick != 138 || frame.CanDrop || len(frame.Events) != 1 || frame.Events[0].Type != "shake" || frame.Events[0].UntilTick == nil || *frame.Events[0].UntilTick != 138 || frame.Events[0].OperationID != shake.OperationID || frame.Events[0].EventID == "" {
		t.Fatalf("shake presentation contract: %+v", frame)
	}
	fruitID := p.State.Fruits[0].ID
	remove := game.Command{Kind: "remove_fruit", OperationID: "remove", RoomID: r.ID, MatchID: r.MatchID, FruitID: &fruitID}
	assertRejected(remove, "shaking")
	busyShake := shake
	busyShake.OperationID = "busy-shake"
	assertRejected(busyShake, "shaking")
	busyDrop := drop
	busyDrop.OperationID = "busy-drop"
	assertRejected(busyDrop, "shaking")
	if p = load(); p.State.ShakeRemaining != 2 || p.State.RemoveRemaining != 3 || p.LastDrop != lastDrop || p.LastDropOperationID != drop.OperationID {
		t.Fatal("rejected actions or shake affected counters/drop deadline")
	}
	*now = now.Add(2200 * time.Millisecond)
	for i := 0; i < 3; i++ {
		if err := s.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	beforePlayer, _ := json.Marshal(load())
	db.Fail = true
	if _, err := s.Execute(ctx, "u0", "u0", "session-u0", remove); err == nil {
		t.Fatal("failed remove commit acknowledged")
	}
	db.Fail = false
	afterPlayer, _ := json.Marshal(load())
	if string(beforePlayer) != string(afterPlayer) {
		t.Fatal("failed remove changed state or presentation")
	}
	first = cmd(t, s, "u0", remove)
	if retry := cmd(t, s, "u0", remove); *retry != *first {
		t.Fatal("remove retry changed receipt")
	}
	p = load()
	frame = decodedFrame(t, p.Frames[len(p.Frames)-1])
	if p.State.RemoveRemaining != 2 || len(p.State.Fruits) != 1 || p.State.PendingRemoval == nil || p.State.Score != 0 || p.LastDrop != lastDrop || p.LastDropOperationID != drop.OperationID || len(frame.Events) != 1 || frame.Events[0].Type != "remove_start" || frame.Events[0].OperationID != remove.OperationID || frame.Events[0].ID == nil || *frame.Events[0].ID != fruitID {
		t.Fatal("remove did not atomically preserve score/drop timing and event")
	}
	// The target stays alive until the committed impact tick. Busy actions do
	// not consume receipts or release shake protection during windup.
	busyShake.OperationID = "hammer-busy"
	assertRejected(busyShake, "removing")
	*now = now.Add(800 * time.Millisecond)
	if err := s.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	p = load()
	frame = decodedFrame(t, p.Frames[len(p.Frames)-1])
	if p.State.PendingRemoval != nil || len(p.State.Fruits) != 0 || p.State.RemoveRemaining != 2 {
		t.Fatal("impact failed to finish reserved removal")
	}
	found := false
	for _, f := range p.Frames {
		f = decodedFrame(t, f)
		for _, e := range f.Events {
			if e.Type == "remove" {
				found = e.OperationID == remove.OperationID
			}
		}
	}
	if !found {
		t.Fatal("deferred impact lost original operation identity")
	}
	emptyShake := shake
	emptyShake.OperationID = "empty-again"
	assertRejected(emptyShake, "empty_board")
	// Power-ups must not extend the original successful-drop idle deadline.
	for now.UnixMilli() < lastDrop+game.IdleMillis {
		step := time.Second
		if remaining := time.Duration(lastDrop+game.IdleMillis-now.UnixMilli()) * time.Millisecond; remaining < step {
			step = remaining
		}
		*now = now.Add(step)
		if err := s.Heartbeat(ctx, "u0", "session-u0"); err != nil {
			t.Fatal(err)
		}
		if err := s.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	p = load()
	if r.Phase != "finished" || p.Reason != "idle" || !r.ResultSaved || len(db.Results) != 1 {
		t.Fatal("power-ups extended idle or changed result finalization")
	}
	oldMatch := r.MatchID
	oldShake := shake
	oldShake.OperationID = "old-match-shake"
	assertRejected(oldShake, "invalid_drop")
	action(t, s, r, "u0", "next_round", "tools-next")
	p = load()
	if r.MatchID == oldMatch || p.State.ShakeRemaining != 3 || p.State.RemoveRemaining != 3 || p.State.ShakeUntilTick != 0 || p.State.ShakeProtected || p.State.PendingRemoval != nil || p.State.EndReason != nil || p.State.ComboCount != 0 || p.State.LastMergeTick != -181 || p.LastDropOperationID != "" || len(db.Results) != 1 {
		t.Fatal("next round retained tools/combo or removed historical result")
	}
	assertRejected(oldShake, "stale_match")
}

func TestPowerUpsCatchupPrivacyAndVanishedTarget(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	r := setup(t, s, 2)
	readyStart(t, s, r)
	r, _ = db.Load(ctx, r.ID)
	p := r.Player("u0")
	// Trusted fixture: two mature, touching fruits disappear in the command's
	// mandatory advance. The requested old ID must not consume a charge.
	p.State.Ticks, p.State.NextID, p.State.Drops = 60, 3, 2
	p.State.Fruits = []game.Fruit{{ID: 1, Level: 0, X: 200, Y: 200}, {ID: 2, Level: 0, X: 239, Y: 200}}
	r.Player("u1").State.Ticks = 60
	r.StartedAt -= 1000
	if err := db.Commit(ctx, r.Revision, r, nil); err != nil {
		t.Fatal(err)
	}
	*now = now.Add(17 * time.Millisecond)
	id := 1
	remove := game.Command{Kind: "remove_fruit", OperationID: "vanished", RoomID: r.ID, MatchID: r.MatchID, FruitID: &id}
	if _, err := s.Execute(ctx, "u0", "u0", "session-u0", remove); err == nil || err.Error() != "fruit_not_found" {
		t.Fatal("target was checked before command-time catchup", err)
	}
	if _, err := db.Operation(ctx, "u0", remove.OperationID); err != game.ErrNotFound {
		t.Fatal("vanished target acquired receipt")
	}
	if err := s.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Player("u0").State.RemoveRemaining != 3 || r.Player("u0").State.Score != 1 || len(r.Player("u0").State.Fruits) != 1 {
		t.Fatal("vanished remove charged tool or catchup merge was lost")
	}
	id = r.Player("u0").State.Fruits[0].ID
	remove.OperationID = "current-target"
	cmd(t, s, "u0", remove)
	r, _ = db.Load(ctx, r.ID)
	_, self, err := s.View(ctx, "u1", "session-u1", r.ID)
	if err != nil || self.Checkpoint.ShakeRemaining != 3 || self.Checkpoint.RemoveRemaining != 3 || self.Checkpoint.ComboCount != 0 || len(self.Checkpoint.Fruits) != 0 {
		t.Fatal("private tools or board leaked to another player", err)
	}
	public, _ := json.Marshal(r.Public())
	for _, field := range []string{"shakeRemaining", "removeRemaining", "shakeUntilTick", "comboCount", "lastMergeTick", "checkpoint", "fruits", "pendingRemoval", "shakeProtected", "endReason"} {
		if strings.Contains(string(public), field) {
			t.Fatal("public board leaked", field)
		}
	}
}

func TestPowerUpsExhaustionAndCommandCutoff(t *testing.T) {
	for _, kind := range []string{"shake", "remove_fruit"} {
		t.Run(kind, func(t *testing.T) {
			s, db, now := fixture(t)
			ctx := context.Background()
			r := setup(t, s, 8)
			readyStart(t, s, r)
			x := 200.0
			cmd(t, s, "u0", game.Command{Kind: "drop", OperationID: "tools-cutoff-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x})
			r, _ = db.Load(ctx, r.ID)
			id := r.Player("u0").State.Fruits[0].ID
			c := game.Command{Kind: kind, OperationID: "tools-cutoff", RoomID: r.ID, MatchID: r.MatchID}
			if kind == "remove_fruit" {
				c.FruitID = &id
			}
			*now = now.Add(100 * time.Millisecond)
			s.Computer = elapsedComputer{s.Computer, now, &sync.Mutex{}}
			cmd(t, s, "u0", c)
			r, _ = db.Load(ctx, r.ID)
			if r.Player("u0").State.Ticks != 6 {
				t.Fatal("action used computation-end time instead of command cutoff")
			}
			last := decodedFrame(t, r.Player("u0").Frames[len(r.Player("u0").Frames)-1])
			if len(last.Events) != 1 || last.Events[0].Tick != 6 || last.Events[0].OperationID != c.OperationID {
				t.Fatal("action event did not retain actual acceptance tick")
			}
		})
	}
	s, db, _ := fixture(t)
	ctx := context.Background()
	a := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "exhaustion", Mode: "single"})
	r, _ := db.Load(ctx, a.RoomID)
	r.StartedAt -= 1000
	p := r.Player("u0")
	p.State.Ticks, p.State.ShakeUntilTick, p.State.ShakeRemaining, p.State.RemoveRemaining = 60, 48, 0, 0
	p.State.NextID = 2
	p.State.Fruits = []game.Fruit{{ID: 1, Level: 0, X: 200, Y: 200}}
	if err := db.Commit(ctx, r.Revision, r, nil); err != nil {
		t.Fatal(err)
	}
	id := 1
	for _, c := range []game.Command{
		{Kind: "shake", OperationID: "exhausted-shake", RoomID: r.ID, MatchID: r.MatchID},
		{Kind: "remove_fruit", OperationID: "exhausted-remove", RoomID: r.ID, MatchID: r.MatchID, FruitID: &id},
	} {
		reason := "shake_exhausted"
		if c.Kind == "remove_fruit" {
			reason = "remove_exhausted"
		}
		if _, err := s.Execute(ctx, "u0", "u0", "session-u0", c); err == nil || err.Error() != reason {
			t.Fatal("exhausted action accepted", c.Kind, err)
		}
		if _, err := db.Operation(ctx, "u0", c.OperationID); err != game.ErrNotFound {
			t.Fatal("exhausted operation acquired receipt")
		}
		if _, err := s.Execute(ctx, "u0", "u0", "old-session", c); err == nil || err.Error() != "not_member" {
			t.Fatal("old connection could use tools", err)
		}
	}
}
