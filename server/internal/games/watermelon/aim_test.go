package watermelon

import (
	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
	"context"
	"encoding/json"
	"testing"
	"time"
)

func TestAimIsScopedEphemeralAndDoesNotResetThePresentationCursor(t *testing.T) {
	ctx := context.Background()
	store := game.NewMemoryStore()
	m := New(game.New(store, nil), nil)
	player := gamecontract.Access{Scope: gamecontract.Scope{Environment: "test", AppID: "app", GameID: "20000003", RoomID: "room", UID: "alice"}, InternalRoom: "internal", ClientID: "player-client"}
	viewer := player
	viewer.UID, viewer.ClientID = "viewer", "viewer-client"
	r := &game.Room{ID: player.InternalRoom, Scope: scopeFor(player), Code: "ABC123", MatchID: "match", Revision: 1, Phase: "playing", Mode: "multiplayer", Host: "alice", Players: []*game.Player{
		{ID: player.UID, Session: clientFor(player), Status: "playing", State: &game.Simulation{Phase: "playing", CurrentLevel: 0, NextLevel: 1}, FrameSequence: 1, Frames: []game.PresentationFrame{{Sequence: 1, CurrentLevel: 0, NextLevel: 1, Events: []game.PresentationEvent{}}}},
	}}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	ps, _ := m.NewStream(player, "player-connection")
	vs, _ := m.NewStream(viewer, "viewer-connection")
	defer ps.Close()
	defer vs.Close()
	if err := vs.Message(ctx, viewer, json.RawMessage(`{"kind":"watch_player","matchId":"match","targetUserId":"alice","subscriptionId":"watch"}`)); err != nil {
		t.Fatal(err)
	}
	first, err := vs.Next(ctx, viewer, time.Now())
	if err != nil || first == nil {
		t.Fatal(err)
	}
	vs.Sent(first)
	if err = ps.Message(ctx, player, json.RawMessage(`{"kind":"aim","matchId":"match","x":123}`)); err != nil {
		t.Fatal(err)
	}
	event, err := vs.Next(ctx, viewer, time.Now())
	if err != nil || event == nil {
		t.Fatal("aim-only update not delivered", err)
	}
	var payload struct {
		AimX  float64       `json:"aimX"`
		Board spectatorView `json:"board"`
	}
	if err = json.Unmarshal(event.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.AimX != 123 || payload.Board.FrameSequence != 1 || payload.Board.PresentationReset || len(payload.Board.Frames) != 0 {
		t.Fatal("aim changed core presentation cursor", string(event.Payload))
	}
	vs.Sent(event)
	if next, _ := vs.Next(ctx, viewer, time.Now()); next != nil {
		t.Fatal("unchanged aim resent")
	}
	saved, _ := store.Load(ctx, r.ID)
	if saved.Revision != 1 || saved.Players[0].FrameSequence != 1 {
		t.Fatal("aim persisted or advanced the core")
	}
	for _, raw := range []string{`{"kind":"aim","matchId":"match"}`, `{"kind":"aim","matchId":"match","x":-1}`, `{"kind":"aim","matchId":"match","x":585}`, `{"kind":"aim","matchId":"old","x":100}`, `{"kind":"aim","matchId":"match","x":100,"targetUserId":"bob"}`} {
		if ps.Message(ctx, player, json.RawMessage(raw)) == nil {
			t.Fatal("accepted invalid aim", raw)
		}
	}
	if vs.Message(ctx, viewer, json.RawMessage(`{"kind":"aim","matchId":"match","x":100}`)) == nil {
		t.Fatal("spectator controlled aim")
	}
	other := player
	other.InternalRoom = "other"
	if m.aim(other, player.UID, "match") != 292 || m.aim(player, player.UID, "next") != 292 {
		t.Fatal("aim crossed room or match")
	}
	replacement := player
	replacement.ClientID = "replacement"
	rs, _ := m.NewStream(replacement, "replacement-connection")
	defer rs.Close()
	if m.aim(player, player.UID, "match") != 292 {
		t.Fatal("old client aim survived replacement")
	}
	if ps.Message(ctx, player, json.RawMessage(`{"kind":"aim","matchId":"match","x":100}`)) == nil {
		t.Fatal("replaced client still aims")
	}
}
