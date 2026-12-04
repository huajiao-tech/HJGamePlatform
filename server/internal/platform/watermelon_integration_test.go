package platform

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"billiards.local/server/internal/gamecontract"
	watermelon "billiards.local/server/internal/games/watermelon"
	worker "billiards.local/server/internal/testutil/watermelonworker"
	game "billiards.local/server/internal/watermelon/game"
	"github.com/gorilla/websocket"
)

func watermelonFixture(t *testing.T) (*controlFixture, *game.Service, func(string, string) SessionResponse) {
	t.Helper()
	return watermelonFixtureWithWorkers(t, 2)
}

func watermelonFixtureWithWorkers(t *testing.T, count int) (*controlFixture, *game.Service, func(string, string) SessionResponse) {
	t.Helper()
	f := newControlFixture(t)

	if err := game.CheckSchema(context.Background(), f.db); err != nil {
		t.Fatal(err)
	}
	node := os.Getenv("WATERMELON_NODE")
	if node == "" {
		node = "node"
	}
	script := os.Getenv("WATERMELON_TEST_WORKER")
	if script == "" {
		script, _ = filepath.Abs("../../../watermelon-server/build/runtime/worker.cjs")
	}
	pool, err := worker.New(t, node, script, count)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return registerWatermelonFixture(t, f, game.New(&game.SQLStore{DB: f.db}, pool))
}

func registerWatermelonFixture(t *testing.T, f *controlFixture, rooms *game.Service) (*controlFixture, *game.Service, func(string, string) SessionResponse) {
	t.Helper()
	ctx := context.Background()
	rooms.Clock = f.now
	module := watermelon.New(rooms, f.service)
	f.service.Modules[module.Name()] = module
	if _, err := f.store.RegisterGame(ctx, RegisteredGame{Game: Game{ID: "20000003", Name: "大西瓜", Module: "watermelon", ModuleVersion: "1", Platforms: []Platform{"android", "ios", "harmony"}}, Key: "watermelon", ContentGameID: "watermelon", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	f.grant("10000001", "20000003", "android")
	f.roomContext.Store(map[string]any{"schema": 1, "initial_owner_user_id": "owner"})
	load := func(user, room string) SessionResponse {
		q := f.request("10000001", user, room)
		q.GameID = "20000003"
		raw, _ := json.Marshal(Scope{Environment: "test", AppID: q.AppID, GameID: q.GameID, RoomID: room, UID: user})
		q.Code = base64.RawURLEncoding.EncodeToString(raw)
		v, err := f.service.Load(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	return f, rooms, load
}

// Declaring a platform never grants an application access to its resources.
func TestControlSQLWatermelonHarmonyRequiresOwnGrant(t *testing.T) {
	f, _, _ := watermelonFixture(t)
	ctx := context.Background()
	app := f.apps["10000001"]
	app.Packages["harmony"] = []string{"dev.gameplatform.example.harmony"}
	if err := f.store.UpdateApplication(ctx, app, "fixture"); err != nil {
		t.Fatal(err)
	}
	q := f.request(app.ID, "owner", "harmony-watermelon")
	q.GameID, q.Platform, q.Package, q.SDK = "20000003", "harmony", "dev.gameplatform.example.harmony", "0.3.0"
	raw, _ := json.Marshal(Scope{Environment: q.Environment, AppID: q.AppID, GameID: q.GameID, UID: q.UID, RoomID: q.RoomID})
	q.Code = base64.RawURLEncoding.EncodeToString(raw)
	if _, err := f.service.Load(ctx, q); err != GameDenied {
		t.Fatal("Android grant must not authorize Harmony", err)
	}
	f.grant(app.ID, q.GameID, "harmony")
	loaded, err := f.service.Load(ctx, q)
	if err != nil || loaded.Game == nil || loaded.Game.Module != "watermelon" || loaded.Game.Resource == nil || loaded.Game.Resource.Platform != "harmony" {
		t.Fatal("Harmony must select its own authorized resource", err)
	}
	v := f.authenticated(loaded)
	snapshot, err := f.service.Modules["watermelon"].Snapshot(ctx, v.access())
	if err != nil {
		t.Fatal(err)
	}
	var state struct {
		Room game.RoomView `json:"room"`
	}
	if err = json.Unmarshal(snapshot.State, &state); err != nil || state.Room.Host != "owner" || state.Room.Phase != "waiting" {
		t.Fatal("Harmony lost trusted owner or waiting state", err, string(snapshot.State))
	}
	q.Package = "unregistered.harmony.app"
	if _, err = f.service.Load(ctx, q); err != AppDisabled {
		t.Fatal("Harmony package admission was bypassed", err)
	}
}

type blockingWatermelonComputer struct {
	game.Computer
	armed            atomic.Bool
	started, release chan struct{}
}

func (c *blockingWatermelonComputer) Compute(ctx context.Context, state *game.Simulation, seed uint32, until int64, action *game.Action) (*game.ComputeResult, error) {
	result, err := c.Computer.Compute(ctx, state, seed, until, action)
	if action != nil && action.Kind == "drop" && c.armed.CompareAndSwap(true, false) {
		close(c.started)
		select {
		case <-c.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return result, err
}

func TestControlSQLWatermelonCloseFencesLateCore(t *testing.T) {
	for _, fence := range []string{"closed_room", "disabled_application", "revoked_session"} {
		t.Run(fence, func(t *testing.T) { testWatermelonLateCoreFence(t, fence) })
	}
}

func testWatermelonLateCoreFence(t *testing.T, fence string) {
	f, rooms, load := watermelonFixture(t)
	ctx := context.Background()
	owner := load("owner", "late-core-room")
	v := f.authenticated(owner)
	module := f.service.Modules["watermelon"].(*watermelon.Module)
	peer, err := module.NewStream(v.access(), "connection")
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	if err = module.Touch(sessionContext(ctx, v), v.access(), false); err != nil {
		t.Fatal(err)
	}
	selectWatermelonMode(t, f, v, "single")
	hint, err := module.Hint(ctx, v.access())
	if err != nil {
		t.Fatal(err)
	}
	command := func(kind, operation string, x *float64) gamecontract.Command {
		raw, _ := json.Marshal(game.Command{Kind: kind, OperationID: operation, RoomID: v.RoomID, MatchID: hint.MatchID, X: x})
		var c gamecontract.Command
		_ = json.Unmarshal(raw, &c)
		return c
	}
	if _, err = f.service.Command(ctx, v, command("start", "start", nil)); err != nil {
		t.Fatal(err)
	}
	computer := &blockingWatermelonComputer{Computer: rooms.Computer, started: make(chan struct{}), release: make(chan struct{})}
	computer.armed.Store(true)
	rooms.Computer = computer
	done := make(chan error, 1)
	x := 220.0
	go func() { _, e := f.service.Command(ctx, v, command("drop", "late-drop", &x)); done <- e }()
	select {
	case <-computer.started:
	case <-time.After(5 * time.Second):
		t.Fatal("core not reached")
	}
	wantErr, wantPhase := error(RoomDenied), "closed"
	switch fence {
	case "closed_room":
		q := RoomControlRequest{GameID: v.GameID, RoomID: v.RoomID, Reason: "empty_mic"}
		body, _ := json.Marshal(q)
		_, err = f.service.CloseRoom(ctx, v.AppID, "close-during-core", body, q)
	case "disabled_application":
		wantErr, wantPhase = AppDisabled, "playing"
		var app Application
		app, err = f.store.GetApplication(ctx, v.Environment, v.AppID)
		if err == nil {
			app.Enabled = false
			err = f.store.UpdateApplication(ctx, app, "fixture")
		}
	case "revoked_session":
		wantErr, wantPhase = NeedsAuth, "playing"
		err = f.store.NeedsAuthentication(ctx, v)
	}
	if err != nil {
		close(computer.release)
		t.Fatal(err)
	}
	close(computer.release)
	select {
	case err = <-done:
		if err != wantErr {
			t.Fatal("late core result passed fence", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("command did not finish")
	}
	r, err := rooms.Store.Load(ctx, v.InternalRoom)
	if err != nil || r.Phase != wantPhase || r.Player(v.UID).State.Drops != 0 {
		t.Fatal("late drop escaped commit fence", err)
	}
	var count int
	if err = f.db.QueryRow("SELECT COUNT(*) FROM watermelon_operations WHERE operation_id='late-drop'").Scan(&count); err != nil || count != 0 {
		t.Fatal("uncommitted operation acquired receipt", err)
	}
}

func selectWatermelonMode(t *testing.T, f *controlFixture, v Session, mode string) {
	t.Helper()
	hint, err := f.service.Modules["watermelon"].Hint(context.Background(), v.access())
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(game.Command{Kind: "set_mode", RoomID: v.RoomID, MatchID: hint.MatchID, OperationID: "select-mode", Mode: mode})
	var command gamecontract.Command
	_ = json.Unmarshal(raw, &command)
	if _, err = f.service.Command(context.Background(), v, command); err != nil {
		t.Fatal(err)
	}
}

func TestControlSQLWatermelonV2LifecycleAndCloseRollback(t *testing.T) {
	f, rooms, load := watermelonFixture(t)
	ctx := context.Background()
	first := load("viewer", "wm-room")
	owner := load("owner", "wm-room")
	v := f.authenticated(owner)
	r, err := rooms.Store.Load(ctx, v.InternalRoom)
	if err != nil {
		t.Fatal(err)
	}
	if r.Host != "owner" || len(r.Players) != 1 || r.Phase != "waiting" {
		t.Fatal("first loader stole owner or auto-started")
	}
	module := f.service.Modules["watermelon"].(*watermelon.Module)
	peer, err := module.NewStream(v.access(), "owner-connection")
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	if err = module.Touch(sessionContext(ctx, v), v.access(), false); err != nil {
		t.Fatal(err)
	}
	selectWatermelonMode(t, f, v, "single")
	r, _ = rooms.Store.Load(ctx, v.InternalRoom)
	raw, _ := json.Marshal(game.Command{Kind: "start", RoomID: v.RoomID, MatchID: r.MatchID, OperationID: "start"})
	var command gamecontract.Command
	_ = json.Unmarshal(raw, &command)
	if _, err = f.service.Command(ctx, v, command); err != nil {
		t.Fatal(err)
	}
	r, _ = rooms.Store.Load(ctx, v.InternalRoom)
	if r.Phase != "playing" || r.Player("owner").State == nil {
		t.Fatal("V2 did not invoke real core")
	}
	q := RoomControlRequest{GameID: "20000003", RoomID: v.RoomID, Reason: "empty_mic"}
	body, _ := json.Marshal(q)
	if _, err = f.db.Exec(`CREATE TRIGGER fail_watermelon_close BEFORE UPDATE ON gp_rooms FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='isolated close failure'`); err != nil {
		t.Fatal(err)
	}
	if _, err = f.service.CloseRoom(ctx, v.AppID, "close-retry", body, q); err == nil {
		t.Fatal("expected close rollback")
	}
	r, _ = rooms.Store.Load(ctx, v.InternalRoom)
	if r.Phase != "playing" {
		t.Fatal("game close escaped failed control transaction")
	}
	if _, err = f.db.Exec("DROP TRIGGER fail_watermelon_close"); err != nil {
		t.Fatal(err)
	}
	result, err := f.service.CloseRoom(ctx, v.AppID, "close-retry", body, q)
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Cancelled) != 1 || result.Cancelled[0] != r.MatchID {
		t.Fatal("unfinished round not cancelled", result)
	}
	r, _ = rooms.Store.Load(ctx, v.InternalRoom)
	if r.Phase != "closed" || r.Player("owner").Status != "cancelled" {
		t.Fatal("business room remains active")
	}
	if _, err = f.service.Authenticate(ctx, first.ID, first.Ticket); err != RoomDenied {
		t.Fatal("spectator session not fenced", err)
	}
	if err = rooms.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	var count int
	if err = f.db.QueryRow("SELECT COUNT(*) FROM watermelon_players WHERE room_id=?", r.ID).Scan(&count); err != nil || count != 0 {
		t.Fatal("closed membership remains", err)
	}
	repeated, err := f.service.CloseRoom(ctx, v.AppID, "close-repeat", body, q)
	if err != nil || repeated.OperationID != result.OperationID {
		t.Fatal("repeat changed close", err)
	}
}

func TestControlSQLWatermelonSpectatorWSS(t *testing.T) {
	f, _, load := watermelonFixture(t)
	owner := load("owner", "watch-room")
	viewer := load("viewer", "watch-room")
	connect := func(v SessionResponse) *websocket.Conn {
		t.Helper()
		c, _, err := websocket.DefaultDialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v2/ws", nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		c.SetReadDeadline(time.Now().Add(5 * time.Second))
		if err = c.WriteJSON(map[string]any{"type": "auth", "requestId": "auth", "hostContract": 2, "sessionId": v.ID, "token": v.Ticket}); err != nil {
			t.Fatal(err)
		}
		for _, kind := range []string{"authenticated", "state"} {
			var response map[string]any
			if err = c.ReadJSON(&response); err != nil || response["type"] != kind {
				t.Fatal(response, err)
			}
		}
		return c
	}
	player := connect(owner)
	audience := connect(viewer)
	v := f.authenticated(owner)
	selectWatermelonMode(t, f, v, "single")
	hint, err := f.service.Modules["watermelon"].Hint(context.Background(), v.access())
	if err != nil {
		t.Fatal(err)
	}
	if err = player.WriteJSON(map[string]any{"type": "command", "requestId": "start", "hostContract": 2, "command": game.Command{Kind: "start", RoomID: v.RoomID, MatchID: hint.MatchID, OperationID: "start"}}); err != nil {
		t.Fatal(err)
	}
	for {
		var response map[string]any
		if err = player.ReadJSON(&response); err != nil {
			t.Fatal(err)
		}
		if response["type"] == "ack" {
			break
		}
		if response["type"] == "error" {
			t.Fatal(response)
		}
	}
	if err = audience.WriteJSON(map[string]any{"type": "game_message", "requestId": "watch", "hostContract": 2, "roomId": v.RoomID, "payload": map[string]any{"kind": "watch_player", "matchId": hint.MatchID, "targetUserId": "owner", "subscriptionId": "watch-1"}}); err != nil {
		t.Fatal(err)
	}
	for {
		var response map[string]any
		if err = audience.ReadJSON(&response); err != nil {
			t.Fatal(err)
		}
		if response["type"] == "error" {
			t.Fatal(response)
		}
		if response["type"] != "game_event" {
			continue
		}
		payload := response["payload"].(map[string]any)
		if payload["targetUserId"] != "owner" {
			continue
		}
		encoded, _ := json.Marshal(payload)
		if payload["kind"] != "watch_state" || payload["board"] == nil || strings.Contains(string(encoded), "checkpoint") || strings.Contains(string(encoded), "randomState") {
			t.Fatal("spectator projection", payload)
		}
		break
	}
}

func TestControlSQLWatermelonTakeoverResultRollback(t *testing.T) {
	f, rooms, load := watermelonFixture(t)
	ctx := context.Background()
	owner := f.authenticated(load("owner", "claim-room"))
	viewer := f.authenticated(load("viewer", "claim-room"))
	module := f.service.Modules["watermelon"].(*watermelon.Module)
	for _, v := range []Session{owner, viewer} {
		peer, err := module.NewStream(v.access(), "connection-"+v.UID)
		if err != nil {
			t.Fatal(err)
		}
		defer peer.Close()
		if err = module.Touch(sessionContext(ctx, v), v.access(), false); err != nil {
			t.Fatal(err)
		}
	}
	selectWatermelonMode(t, f, owner, "single")
	r, err := rooms.Store.Load(ctx, owner.InternalRoom)
	if err != nil {
		t.Fatal(err)
	}
	send := func(v Session, kind, id string) ([]byte, error) {
		raw, _ := json.Marshal(game.Command{Kind: kind, OperationID: id, RoomID: v.RoomID, MatchID: r.MatchID})
		var command gamecontract.Command
		_ = json.Unmarshal(raw, &command)
		return f.service.Command(ctx, v, command)
	}
	if _, err = send(owner, "start", "start"); err != nil {
		t.Fatal(err)
	}
	r, _ = rooms.Store.Load(ctx, owner.InternalRoom)
	// The core has reached terminal state; the next authority transaction must
	// finish the round and save its result before resetting for a new owner.
	reason := "overflow"
	r.Player("owner").State.Phase = "over"
	r.Player("owner").State.EndReason = &reason
	r.Player("owner").State.Score = 88
	r.Player("owner").Left = true
	before := r.Revision
	r.Revision++
	if err = rooms.Store.Commit(ctx, before, r, nil); err != nil {
		t.Fatal(err)
	}
	if _, err = f.db.Exec(`CREATE TRIGGER fail_watermelon_result BEFORE INSERT ON watermelon_results FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='isolated result failure'`); err != nil {
		t.Fatal(err)
	}
	if _, err = send(viewer, "join", "claim"); err == nil {
		t.Fatal("claim ACK despite result failure")
	}
	unchanged, _ := rooms.Store.Load(ctx, r.ID)
	if unchanged.MatchID != r.MatchID || unchanged.Phase != "playing" || unchanged.Player("viewer") != nil {
		t.Fatal("failed result committed new round")
	}
	if _, err = f.db.Exec("DROP TRIGGER fail_watermelon_result"); err != nil {
		t.Fatal(err)
	}
	raw, err := send(viewer, "join", "claim")
	if err != nil {
		t.Fatal(err)
	}
	var receipt game.Receipt
	if err = json.Unmarshal(raw, &receipt); err != nil {
		t.Fatal(err)
	}
	next, _ := rooms.Store.Load(ctx, r.ID)
	if receipt.MatchID != r.MatchID || receipt.NextMatchID != next.MatchID || next.Host != "viewer" || next.Phase != "waiting" {
		t.Fatal("claim did not converge", receipt)
	}
	var body []byte
	if err = f.db.QueryRow("SELECT document FROM watermelon_results WHERE match_id=?", r.MatchID).Scan(&body); err != nil {
		t.Fatal(err)
	}
	var result game.RoomView
	if err = json.Unmarshal(body, &result); err != nil || result.Phase != "finished" || result.Players[0].Score != 88 {
		t.Fatal("old result was lost", err, string(body))
	}
}

// The client is the production TypeScript build, with Node's standard WebSocket
// implementation replacing only Cocos' native WebSocket at this transport seam.
func TestControlSQLWatermelonCocosClient(t *testing.T) {
	if dir := os.Getenv("WATERMELON_V4_AB_EVIDENCE_DIR"); dir != "" {
		t.Run("capacity-v4-ab", func(t *testing.T) {
			node, client := watermelonCapacityTestTools(t)
			testWatermelonCapacityV4(t, node, client, watermelonCapacityAB(t, dir))
		})
		return
	}
	f := newControlFixture(t)
	// The compiled client executes real fixed steps from the server clock.
	f.service.Now = time.Now
	_, rooms, load := registerWatermelonFixture(t, f, game.NewClientSimulation(&game.SQLStore{DB: f.db}))
	rooms.Clock = time.Now
	owner := load("owner", "cocos-client-room")
	viewer := load("viewer", "cocos-client-room")
	node, client := watermelonCapacityTestTools(t)
	participants := make([]map[string]string, 0, 8)
	for _, uid := range []string{"player2", "player3", "player4", "player5", "player6", "player7", "observer1", "observer2"} {
		v := load(uid, "cocos-client-room")
		participants = append(participants, map[string]string{"uid": uid, "ID": v.ID, "Ticket": v.Ticket})
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "--experimental-websocket", "testdata/watermelon-client.cjs")
	input, _ := json.Marshal(map[string]any{"client": client, "endpoint": strings.Replace(f.server.URL, "http", "ws", 1) + "/v2/ws", "roomId": "cocos-client-room", "owner": map[string]string{"ID": owner.ID, "Ticket": owner.Ticket}, "viewer": map[string]string{"ID": viewer.ID, "Ticket": viewer.Ticket}, "participants": participants})
	cmd.Stdin = bytes.NewReader(input)
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("Cocos production client: %v: %s", err, output)
	}
	t.Log(string(output))
	t.Run("capacity-v4", func(t *testing.T) {
		testWatermelonCapacityV4(t, node, client, watermelonCapacityScenario{
			rooms: 1, spectatorsPerRoom: 5, durationMS: 10000, watchDrainMS: 8000,
			wavesMS: []int{4200}, evidenceDir: t.TempDir(),
		})
	})
}
