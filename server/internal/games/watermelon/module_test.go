package watermelon

import (
	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestContextRequiresTrustedOwner(t *testing.T) {
	m := New(game.New(game.NewMemoryStore(), nil), nil)
	for _, raw := range []string{`null`, `{}`, `{"schema":2,"initial_owner_user_id":"a"}`, `{"schema":1,"initial_owner_user_id":"a","host":"b"}`} {
		if m.ValidateRoomContext(json.RawMessage(raw)) == nil {
			t.Fatal("accepted", raw)
		}
	}
	if err := m.ValidateRoomContext(json.RawMessage(`{"schema":1,"initial_owner_user_id":"owner"}`)); err != nil {
		t.Fatal(err)
	}
}

func TestTrustedPortraitPersistsAndProjectsInSeatOrder(t *testing.T) {
	ctx := context.Background()
	store := game.NewMemoryStore()
	m := New(game.New(store, nil), nil)
	owner := gamecontract.Access{Scope: gamecontract.Scope{Environment: "test", AppID: "app", GameID: "20000003", RoomID: "room", UID: "owner"}, InternalRoom: "internal-room", ClientID: "owner-client", Nickname: "房主", Avatar: "https://example.com/owner.png", RoomContext: json.RawMessage(`{"schema":1,"initial_owner_user_id":"owner"}`)}
	if err := m.Ensure(ctx, owner, 1); err != nil {
		t.Fatal(err)
	}
	stream, err := m.NewStream(owner, "connection")
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if err = m.Touch(ctx, owner, false); err != nil {
		t.Fatal(err)
	}
	r, err := store.Load(ctx, owner.InternalRoom)
	if err != nil || r.Players[0].AvatarURL != owner.Avatar {
		t.Fatal("trusted portrait lost on JSON persistence", err)
	}
	snapshot, err := m.Snapshot(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	var public struct {
		Room game.RoomView `json:"room"`
	}
	if err = json.Unmarshal(snapshot.State, &public); err != nil || public.Room.Players[0].AvatarURL != owner.Avatar || public.Room.Players[0].Name != owner.Nickname {
		t.Fatal("public portrait missing", err)
	}
	owner.Avatar = "https://example.com/updated.png"
	if err = m.Touch(ctx, owner, false); err != nil {
		t.Fatal(err)
	}
	r, _ = store.Load(ctx, owner.InternalRoom)
	if r.Players[0].AvatarURL != owner.Avatar {
		t.Fatal("renewed trusted profile not saved")
	}
	apply := func(v gamecontract.Access, raw string) {
		t.Helper()
		if _, err := m.Execute(ctx, v, gamecontract.Command{Raw: json.RawMessage(raw)}); err != nil {
			t.Fatal(err)
		}
	}
	if r.Mode != "multiplayer" {
		t.Fatal("new public room must allow joining without selecting the default mode", r.Mode)
	}
	guest := owner
	guest.UID, guest.ClientID, guest.Nickname, guest.Avatar = "guest", "guest-client", "嘉宾", "https://example.com/guest.png"
	guestStream, err := m.NewStream(guest, "guest-connection")
	if err != nil {
		t.Fatal(err)
	}
	defer guestStream.Close()
	if err = m.Touch(ctx, guest, false); err != nil {
		t.Fatal(err)
	}
	apply(guest, `{"kind":"join","operationId":"join-guest","roomId":"room","matchId":"`+r.MatchID+`"}`)
	r, _ = store.Load(ctx, owner.InternalRoom)
	if len(r.Players) != 2 || r.Public().Players[0].ID != "owner" || r.Public().Players[1].AvatarURL != guest.Avatar {
		t.Fatal("join lost portrait or game seat order")
	}
}

func TestSpectatorStreamNeverContainsPrivateCore(t *testing.T) {
	ctx := context.Background()
	store := game.NewMemoryStore()
	service := game.New(store, nil)
	m := New(service, nil)
	access := gamecontract.Access{Scope: gamecontract.Scope{Environment: "test", AppID: "app", GameID: "20000003", RoomID: "platform-room", UID: "viewer"}, InternalRoom: "internal-room", ClientID: "viewer-client"}
	r := &game.Room{ID: access.InternalRoom, Scope: scopeFor(access), Code: "ABC123", MatchID: "match", Revision: 3, Phase: "playing", Mode: "multiplayer", Host: "alice", Players: []*game.Player{
		{ID: "alice", Status: "playing", State: &game.Simulation{Phase: "playing", RandomState: 123456, NextLevel: 9, CurrentLevel: 4, Fruits: []game.Fruit{{ID: 1, Level: 1, X: 120, Y: 700, VX: 51}}}, FrameSequence: 1, Frames: []game.PresentationFrame{{Sequence: 1, CurrentLevel: 4, NextLevel: 9, Fruits: []game.VisibleFruit{{ID: 1, Level: 1, X: 120, Y: 700}}, Events: []game.PresentationEvent{{Type: "remove", OperationID: "private-op"}}}}},
	}}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	stream, err := m.NewStream(access, "connection")
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if err = stream.Message(ctx, access, json.RawMessage(`{"kind":"watch_player","matchId":"match","targetUserId":"alice","subscriptionId":"watch-1"}`)); err != nil {
		t.Fatal(err)
	}
	event, err := stream.Next(ctx, access, time.Now())
	if err != nil || event == nil {
		t.Fatal(err)
	}
	payload := string(event.Payload)
	for _, private := range []string{"checkpoint", "randomState", "shakeRemaining", "removeRemaining", "vx", "51", "123456", "operationId", "private-op"} {
		if strings.Contains(payload, private) {
			t.Fatalf("private field %s in spectator event: %s", private, payload)
		}
	}
	if !strings.Contains(payload, `"targetUserId":"alice"`) || !strings.Contains(payload, `"x":120`) {
		t.Fatal("missing confirmed view", payload)
	}
	if !strings.Contains(payload, `"currentLevel":4`) || !strings.Contains(payload, `"nextLevel":9`) {
		t.Fatal("missing confirmed public fruit preview", payload)
	}
	// Reading does not consume a cursor; only a successful gateway write does.
	retry, _ := stream.Next(ctx, access, time.Now())
	if retry == nil || string(retry.Payload) != payload {
		t.Fatal("cursor advanced before Sent")
	}
	stream.Sent(event)
	if next, _ := stream.Next(ctx, access, time.Now()); next != nil {
		t.Fatal("resent unchanged view")
	}
	// A new round closes the exact old subscription before another baseline.
	r.MatchID = "next-match"
	r.Phase = "waiting"
	r.Revision++
	r.Players = nil
	if err := store.Commit(ctx, 3, r, nil); err != nil {
		t.Fatal(err)
	}
	closed, err := stream.Next(ctx, access, time.Now())
	if err != nil || closed == nil {
		t.Fatal(err)
	}
	var notice map[string]any
	if err = json.Unmarshal(closed.Payload, &notice); err != nil {
		t.Fatal(err)
	}
	if notice["kind"] != "watch_closed" || notice["matchId"] != "match" || notice["subscriptionId"] != "watch-1" {
		t.Fatal("wrong subscription closed", notice)
	}
	stream.Sent(closed)
	next, err := stream.Next(ctx, access, time.Now())
	if err != nil || next == nil || strings.Contains(string(next.Payload), "watch-1") {
		t.Fatal("old cursor leaked into next round", err)
	}
}
