package platform

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"billiards.local/server/internal/watermelon/game"
)

func TestControlSQLWatermelonCommittedSnapshotIsolation(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	store := &game.SQLStore{DB: f.db}
	reason := "left"
	r := &game.Room{ID: "snapshot-room", Code: "SNAP01", Revision: 1, Phase: "playing", PreviousResult: &game.RoomView{MatchID: "previous"}, Players: []*game.Player{
		{ID: "snapshot-user", Session: "session", Events: json.RawMessage(`[ {"type":"merge"} ]`), State: &game.Simulation{Schema: 3, RulesVersion: 5, Phase: "playing", Score: 7, Fruits: []game.Fruit{{ID: 1, X: 123}}, PendingRemoval: &game.PendingRemoval{ID: 1}, EndReason: &reason}, FrameSequence: 1, Frames: []game.PresentationFrame{{Sequence: 1, Ticks: 3, Fruits: []game.VisibleFruit{{ID: 1, X: 123}}}}},
	}}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	r.Players[0].State.Score = 999
	r.Players[0].State.Fruits[0].X = 999
	r.Players[0].Frames[0].Fruits[0].X = 999
	r.Players[0].Events[0] = 'x'
	a, err := store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	if a.Players[0].State.Score != 7 || a.Players[0].State.Fruits[0].X != 123 || a.PreviousResult != nil {
		t.Fatal("commit input aliases persisted snapshot")
	}
	a.Players[0].State.Fruits[0].X = 888
	a.Players[0].State.PendingRemoval.ID = 888
	*a.Players[0].State.EndReason = "changed"
	a.Players[0].Events[0] = 'x'
	a.Players[0].Frames[0] = game.PresentationFrame{}
	b, err := store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	frame, err := b.Players[0].Frames[0].Decoded()
	if err != nil || frame.Fruits[0].X != 123 || b.Players[0].State.PendingRemoval.ID != 1 || *b.Players[0].State.EndReason != "left" || b.Players[0].State.Fruits[0].X != 123 || !json.Valid(b.Players[0].Events) {
		t.Fatal("load callers share mutable state", err)
	}
	if stats := store.SnapshotStats(); stats.Hits < 2 || stats.Misses != 0 {
		t.Fatalf("committed document was unnecessarily read/decoded: %+v", stats)
	}
	b.Revision++
	b.Players[0].State.Score = 1000
	if err := store.Commit(ctx, 999, b, nil); !errors.Is(err, game.ErrConflict) {
		t.Fatal(err)
	}
	clean, err := store.Load(ctx, r.ID)
	if err != nil || clean.Players[0].State.Score != 7 {
		t.Fatal("failed commit published a snapshot", err)
	}
	// An independent Store models another process writing/closing the room.
	other := &game.SQLStore{DB: f.db}
	changed, err := other.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	changed.Revision++
	changed.Phase = "closed"
	changed.Players[0].Session = "replacement"
	if err := other.Commit(ctx, 1, changed, nil); err != nil {
		t.Fatal(err)
	}
	latest, err := store.Load(ctx, r.ID)
	if err != nil || latest.Phase != "closed" || latest.Players[0].Session != "replacement" {
		t.Fatal("cache hid external revision/closure", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := store.Load(cancelled, r.ID); !errors.Is(err, context.Canceled) {
		t.Fatal("cached room bypassed DB revision error", err)
	}
	if err := f.db.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Load(ctx, r.ID); err == nil {
		t.Fatal("cached room hid database unavailability")
	}
}
