package game_test

import (
	"billiards.local/server/internal/watermelon/game"
	"bytes"
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestPresentationAtomicDropReplayAndNextRound(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	a := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "presentation-create", Mode: "single"})
	r, _ := db.Load(ctx, a.RoomID)
	initial, _ := json.Marshal(r)
	if r.Player("u0").FrameSequence != 1 || len(r.Player("u0").Frames) != 1 {
		t.Fatal("initial frame missing")
	}
	*now = now.Add(100 * time.Millisecond)
	x := 200.0
	c := game.Command{Kind: "drop", OperationID: "presentation-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	db.Fail = true
	if _, err := s.Execute(ctx, "u0", "u0", "session-u0", c); err == nil {
		t.Fatal("failed commit acknowledged")
	}
	db.Fail = false
	unchanged, _ := db.Load(ctx, r.ID)
	encoded, _ := json.Marshal(unchanged)
	if !bytes.Equal(initial, encoded) {
		t.Fatal("failed commit persisted presentation state")
	}
	if _, err := db.Operation(ctx, "u0", c.OperationID); err != game.ErrNotFound {
		t.Fatal("failed commit persisted receipt")
	}
	first := cmd(t, s, "u0", c)
	r, _ = db.Load(ctx, r.ID)
	p := r.Player("u0")
	committed, _ := json.Marshal(p)
	if p.LastDropOperationID != c.OperationID || p.LastDropTick != 6 || p.State.Drops != 1 {
		t.Fatal("missing accepted drop handoff")
	}
	drops := 0
	for _, frame := range p.Frames {
		frame = decodedFrame(t, frame)
		for _, event := range frame.Events {
			if event.Type == "drop" {
				drops++
				if event.OperationID != c.OperationID || event.EventID == "" || event.Tick != 6 || event.ID == nil {
					t.Fatal("drop event lacks stable operation/tick/fruit identity")
				}
			}
		}
	}
	if drops != 1 {
		t.Fatal("accepted drop did not create exactly one event")
	}
	if retry := cmd(t, s, "u0", c); *retry != *first {
		t.Fatal("lost-ACK retry changed receipt")
	}
	r, _ = db.Load(ctx, r.ID)
	after, _ := json.Marshal(r.Player("u0"))
	if !bytes.Equal(committed, after) {
		t.Fatal("lost-ACK retry duplicated or changed frame/event identities")
	}
	public, _ := json.Marshal(r.Public())
	for _, secret := range []string{"checkpoint", "frames", "frameSequence", "randomState", "fruits", "lastDropOperationId"} {
		if bytes.Contains(public, []byte(secret)) {
			t.Fatal("private presentation leaked", secret)
		}
	}
	_, private, err := s.View(ctx, "u0", "session-u0", r.ID)
	if err != nil || private.Checkpoint.Drops != 1 || len(private.Frames) == 0 {
		t.Fatal("owner private checkpoint missing", err)
	}
	if _, _, err = s.View(ctx, "stranger", "session-stranger", r.ID); err != game.ErrNotFound {
		t.Fatal("stranger could read private timeline")
	}
	// Keep the member online while the normal idle deadline ends this round.
	for i := 0; i < 121; i++ {
		*now = now.Add(time.Second)
		if i%20 == 0 {
			if err = s.Heartbeat(ctx, "u0", "session-u0"); err != nil {
				t.Fatal(err)
			}
		}
		if err = s.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	r, _ = db.Load(ctx, r.ID)
	old := r.MatchID
	if r.Phase != "finished" {
		t.Fatal("idle round did not finish")
	}
	cmd(t, s, "u0", game.Command{Kind: "next_round", OperationID: "presentation-next", RoomID: r.ID, MatchID: old})
	r, _ = db.Load(ctx, r.ID)
	p = r.Player("u0")
	if r.MatchID == old || p.FrameSequence != 1 || len(p.Frames) != 1 || p.LastDropOperationID != "" || p.LastDropTick != 0 || p.State.Drops != 0 {
		t.Fatal("next round retained old timeline")
	}
	if _, ok := db.Results[old]; !ok {
		t.Fatal("next round erased old result")
	}
}
