package platform

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"testing"

	"billiards.local/server/internal/gamecontract"
	gomokumodule "billiards.local/server/internal/games/gomoku"
	"billiards.local/server/internal/gomoku"
	"github.com/gorilla/websocket"
	"strings"
)

func TestGomokuPlatformTicketCommandsGrowthAndAtomicClose(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	if err := gomoku.Bootstrap(ctx, f.db); err != nil {
		t.Fatal(err)
	}
	rooms := gomoku.NewService(f.db, "example-tenant")
	rooms.Now = f.now
	module := gomokumodule.New(rooms, f.service, f.store.ExternalUsers)
	f.service.Modules["gomoku"] = module
	if _, err := f.store.RegisterGame(ctx, RegisteredGame{Game: Game{ID: "20000002", Name: "五子棋", Module: "gomoku", ModuleVersion: "1", Platforms: []Platform{"android"}}, Key: "gomoku", ContentGameID: "gomoku", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	app := f.apps["10000001"]
	f.grant(app.ID, "20000002", "android")
	app.Games = append(app.Games, "20000002")
	if err := f.store.UpdateApplication(ctx, app, "fixture"); err != nil {
		t.Fatal(err)
	}
	app.Revision++
	f.apps[app.ID] = app
	delivery := f.service.Release.SDKReleases["android"]["0.2.0"]
	delivery.Games = append(delivery.Games, "20000002")
	f.service.Release.SDKReleases["android"]["0.2.0"] = delivery
	q := f.request(app.ID, "player1", "room-gomoku")
	q.GameID = "20000002"
	raw, _ := json.Marshal(Scope{Environment: q.Environment, AppID: q.AppID, GameID: q.GameID, UID: q.UID, RoomID: q.RoomID})
	q.Code = base64.RawURLEncoding.EncodeToString(raw)
	response, err := f.service.Load(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	v := f.authenticated(response)
	// Growth belongs to the authenticated environment/application subject.
	key := fmt.Sprintf("%x", sha256.Sum256([]byte("example-tenant:"+v.Subject)))
	if _, err := f.db.Exec("INSERT INTO gomoku_growth_accounts(account_key,lifetime_trophies,growth_version) VALUES(?,42,7)", key); err != nil {
		t.Fatal(err)
	}
	snap, err := module.Snapshot(ctx, v.access())
	if err != nil {
		t.Fatal(err)
	}
	var room gomoku.Room
	if err = json.Unmarshal(snap.State, &room); err != nil {
		t.Fatal(err)
	}
	if room.RoomID != q.RoomID || room.ControlVersion != 2 {
		t.Fatal("external scope or lifecycle not projected")
	}
	command := gomoku.Command{RoomID: room.RoomID, InstanceID: room.InstanceID, MatchID: room.MatchID, ExpectedRevision: room.Revision, OperationID: room.MatchID + ".00000000-0000-4000-8000-000000000001", Kind: "join"}
	body, _ := json.Marshal(command)
	var c gamecontract.Command
	_ = json.Unmarshal(body, &c)
	ack, err := f.service.Command(ctx, v, c)
	if err != nil {
		t.Fatal(err)
	}
	replay, err := f.service.Command(ctx, v, c)
	if err != nil || string(replay) != string(ack) {
		t.Fatal("idempotent command", err)
	}
	// A second authenticated user joins the same projected room, readies,
	// and starts a real authoritative match before lifecycle cancellation.
	second := q
	second.UID = "player2"
	second.ClientID = "client-player2"
	secondScope := Scope{Environment: q.Environment, AppID: q.AppID, GameID: q.GameID, RoomID: q.RoomID, UID: second.UID}
	secondRaw, _ := json.Marshal(secondScope)
	second.Code = base64.RawURLEncoding.EncodeToString(secondRaw)
	secondResponse, e := f.service.Load(ctx, second)
	if e != nil {
		t.Fatal(e)
	}
	secondSession := f.authenticated(secondResponse)
	send := func(who Session, kind string, ready *bool) {
		t.Helper()
		snapshot, e := module.Snapshot(ctx, who.access())
		if e != nil {
			t.Fatal(e)
		}
		var state gomoku.Room
		if e = json.Unmarshal(snapshot.State, &state); e != nil {
			t.Fatal(e)
		}
		n := f.sequence.Add(1)
		cmd := gomoku.Command{RoomID: state.RoomID, InstanceID: state.InstanceID, MatchID: state.MatchID, ExpectedRevision: state.Revision, OperationID: fmt.Sprintf("%s.%08x-0000-4000-8000-%012x", state.MatchID, n+10, n+10), Kind: kind, Ready: ready}
		body, _ := json.Marshal(cmd)
		var command gamecontract.Command
		_ = json.Unmarshal(body, &command)
		if _, e = f.service.Command(ctx, who, command); e != nil {
			t.Fatal(kind, e)
		}
	}
	yes := true
	send(secondSession, "join", nil)
	send(v, "ready", &yes)
	send(secondSession, "ready", &yes)
	send(v, "start", nil)
	started, e := module.Snapshot(ctx, v.access())
	if e != nil {
		t.Fatal(e)
	}
	var active gomoku.Room
	if e = json.Unmarshal(started.State, &active); e != nil || active.Phase != "starting" {
		t.Fatal("two-player match did not start", e)
	}
	// Subject-scoped growth remains accessible over the shared V2 socket.
	ws, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(f.server.URL, "http")+"/v2/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	if err = ws.WriteJSON(map[string]any{"type": "auth", "requestId": "auth1", "hostContract": 2, "sessionId": response.ID, "token": response.Ticket, "clientId": q.ClientID}); err != nil {
		t.Fatal(err)
	}
	var msg map[string]any
	if err = ws.ReadJSON(&msg); err != nil || msg["type"] != "authenticated" {
		t.Fatal("auth", msg, err)
	}
	if err = ws.ReadJSON(&msg); err != nil || msg["type"] != "state" {
		t.Fatal("state", msg, err)
	}
	if err = ws.WriteJSON(map[string]any{"type": "growth_get", "requestId": "growth1", "hostContract": 2}); err != nil {
		t.Fatal(err)
	}
	if err = ws.ReadJSON(&msg); err != nil || msg["type"] != "growth" {
		t.Fatal("growth", msg, err)
	}
	growth, err := rooms.Growth(ctx, v.Subject)
	if err != nil {
		t.Fatal(err)
	}
	if growth.LifetimeTrophies != 42 || growth.GrowthVersion != 7 || msg["growth"].(map[string]any)["lifetimeTrophies"] != float64(growth.LifetimeTrophies) {
		t.Fatal("growth account mismatch")
	}

	// Inject failure after the business close to prove the control/receipt
	// transaction rolls back both authoritative tables.
	if _, err = f.db.Exec(`CREATE TRIGGER fail_gomoku_close BEFORE UPDATE ON gp_rooms FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='isolated close failure'`); err != nil {
		t.Fatal(err)
	}
	closeRequest := RoomControlRequest{GameID: q.GameID, RoomID: q.RoomID, Reason: "host_ended"}
	closeRaw, _ := json.Marshal(closeRequest)
	if _, err = f.service.CloseRoom(ctx, q.AppID, "close1", closeRaw, closeRequest); err == nil {
		t.Fatal("injected close succeeded")
	}
	rolledBack, e := module.Snapshot(ctx, v.access())
	if e != nil || string(rolledBack.State) != string(started.State) {
		t.Fatal("failed close changed game room", e)
	}
	if _, e = rooms.Result(ctx, v.Subject, active.MatchID); e != gomoku.ErrNotFound {
		t.Fatal("failed close leaked cancellation", e)
	}
	if _, err = f.db.Exec("DROP TRIGGER fail_gomoku_close"); err != nil {
		t.Fatal(err)
	}
	first, err := f.service.CloseRoom(ctx, q.AppID, "close1", closeRaw, closeRequest)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Cancelled) != 1 || first.Cancelled[0] != active.MatchID {
		t.Fatal("active match cancellation missing")
	}
	result, e := rooms.Result(ctx, v.Subject, active.MatchID)
	if e != nil || result.Status != "cancelled" {
		t.Fatal("cancellation not committed", e)
	}
	again, err := f.service.CloseRoom(ctx, q.AppID, "close2", closeRaw, closeRequest)
	if err != nil || first.OperationID != again.OperationID {
		t.Fatal("close replay", err)
	}
	if _, err = f.service.Authenticate(ctx, response.ID, response.Ticket); err == nil {
		t.Fatal("closed ticket survived")
	}
	if _, err = module.Snapshot(ctx, v.access()); err == nil {
		t.Fatal("closed room readable")
	}
	// The scheduler cannot revive the closed lifecycle.
	if _, _, err = rooms.Advance(ctx, v.InternalRoom); err == nil {
		t.Fatal("closed room scheduled")
	}
}
