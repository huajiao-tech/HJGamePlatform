package watermelon

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
)

func TestClientEmptyStreamPoll(t *testing.T) {
	ctx := context.Background()
	store := game.NewMemoryStore()
	m := New(game.NewClientSimulation(store), nil)
	viewer := gamecontract.Access{
		Scope:        gamecontract.Scope{Environment: "test", AppID: "app", GameID: "20000003", RoomID: "room", UID: "viewer"},
		InternalRoom: "test-room", ClientID: "viewer-client",
	}
	room := &game.Room{
		ID: viewer.InternalRoom, Scope: scopeFor(viewer), MatchID: "match", Revision: 1, Phase: "playing",
		Players: []*game.Player{{ID: "player", Status: "playing", StateSeq: 1}},
	}
	save := func() {
		t.Helper()
		if err := store.Commit(ctx, room.Revision-1, room, nil); err != nil {
			t.Fatal(err)
		}
	}
	save()
	raw, err := m.NewStream(viewer, "test-connection")
	if err != nil {
		t.Fatal(err)
	}
	s := raw.(*stream)
	defer s.Close()
	if err := s.Message(ctx, viewer, json.RawMessage(`{"kind":"watch_player","matchId":"match","targetUserId":"player","subscriptionId":"watch-1"}`)); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	empty := func(want bool, reason string) {
		t.Helper()
		if got := s.EmptyPoll(ctx, viewer, now); got != want {
			t.Fatalf("%s: empty=%v, want %v", reason, got, want)
		}
	}
	next := func() *gamecontract.StreamEvent {
		t.Helper()
		event, err := s.Next(ctx, viewer, now)
		if err != nil || event == nil {
			t.Fatalf("missing event: %v", err)
		}
		return event
	}

	empty(false, "first baseline")
	baseline := next()
	empty(false, "baseline awaits successful write")
	s.Sent(baseline)
	empty(true, "confirmed unchanged view")
	if event, err := s.Next(ctx, viewer, now); err != nil || event != nil {
		t.Fatalf("probe and normal next disagree: %v %v", event, err)
	}

	ack := &gamecontract.StreamEvent{Payload: json.RawMessage(`{"kind":"checkpoint_ack","stateSeq":1}`)}
	s.clientAck = ack
	empty(false, "checkpoint receipt")
	if s.clientAck != ack || next() != ack {
		t.Fatal("probe consumed or reordered checkpoint receipt")
	}
	s.Sent(ack)
	empty(true, "confirmed receipt")

	room.Players[0].StateSeq++
	room.Revision++
	save()
	empty(false, "changed checkpoint watermark")
	s.Sent(next())
	empty(true, "unchanged view awaiting periodic correction")
	now = now.Add(5 * time.Second)
	empty(false, "periodic correction is due")
	s.Sent(next())

	room.MatchID = "new-match"
	room.Revision++
	save()
	empty(false, "match changed")
	if s.match != "match" || s.subscription != "watch-1" {
		t.Fatal("probe mutated the subscription")
	}
	closed := next()
	var payload struct{ Kind string }
	if err := json.Unmarshal(closed.Payload, &payload); err != nil || payload.Kind != "watch_closed" {
		t.Fatalf("match transition lost close notification: %s (%v)", closed.Payload, err)
	}
}
