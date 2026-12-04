package platform

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"billiards.local/server/internal/gamecontract"
	"billiards.local/server/internal/games/watermelon"
	game "billiards.local/server/internal/watermelon/game"
	"github.com/gorilla/websocket"
)

func TestControlSQLWatermelonClientWSS(t *testing.T) {
	for _, oldTable := range []bool{false, true} {
		name := "four_tables"
		if oldTable {
			name = "five_tables"
		}
		t.Run(name, func(t *testing.T) { testWatermelonClientWSS(t, oldTable) })
	}
}

func testWatermelonClientWSS(t *testing.T, oldTable bool) {
	f := newControlFixture(t)
	ctx := context.Background()
	if !oldTable {
		// The fixture database belongs to this invocation.
		if _, err := f.db.Exec("DROP TABLE watermelon_presentation_frames"); err != nil {
			t.Fatal(err)
		}
	}
	if err := game.CheckClientSchema(ctx, f.db); err != nil {
		t.Fatal(err)
	}
	_, _, load := registerWatermelonFixture(t, f, game.NewClientSimulation(&game.SQLStore{DB: f.db}))
	f.service.WatermelonSplit = true
	f.service.WSSEndpoints = map[string]string{"watermelon": "wss://game.example" + WatermelonSocketPath}
	realtime := *f.service
	realtime.WatermelonSplit, realtime.WSSEndpoints = false, nil
	rooms := game.NewClientSimulation(&game.SQLStore{DB: f.db})
	rooms.Clock = f.now
	realtime.Modules = map[string]gamecontract.Module{"watermelon": watermelon.New(rooms, &realtime)}
	handler, err := NewHTTP(&realtime, nil, 8)
	if err != nil {
		t.Fatal(err)
	}
	handler.Role = "watermelon"
	dedicated := httptest.NewServer(handler)
	t.Cleanup(dedicated.Close)
	t.Cleanup(handler.Close)

	owner := load("owner", "end-compute")
	viewer := load("viewer", "end-compute")
	v := f.authenticated(owner)
	public, _, err := websocket.DefaultDialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v2/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer public.Close()
	watermelonWrite(t, public, map[string]any{"type": "auth", "requestId": "public", "hostContract": 2, "sessionId": owner.ID, "token": owner.Ticket})
	var rejected map[string]any
	_ = public.SetReadDeadline(time.Now().Add(3 * time.Second))
	if err = public.ReadJSON(&rejected); err != nil || rejected["type"] != "error" {
		t.Fatalf("public socket admitted a split session: %v (%v)", rejected, err)
	}
	connect := func(v SessionResponse) *websocket.Conn {
		t.Helper()
		c, _, err := (&websocket.Dialer{EnableCompression: true}).Dial(strings.Replace(dedicated.URL, "http", "ws", 1)+WatermelonSocketPath, nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		q := map[string]any{"type": "auth", "requestId": "auth", "hostContract": 2, "sessionId": v.ID, "token": v.Ticket}
		watermelonWrite(t, c, q)
		auth := watermelonRead(t, c, "authenticated", "")
		mode := auth["mode"].(map[string]any)
		if mode["authority"] != "client" || mode["presentationVersion"] != float64(4) || mode["coreId"] != game.ClientCoreID || auth["streamRetained"] == true {
			t.Fatal("new socket cannot retain a previous stream", mode)
		}
		watermelonRead(t, c, "state", "")
		return c
	}
	player, audience := connect(owner), connect(viewer)
	r, err := rooms.Store.Load(ctx, v.InternalRoom)
	if err != nil {
		t.Fatal(err)
	}
	command := func(conn *websocket.Conn, c game.Command) {
		c.RoomID, c.MatchID = v.RoomID, r.MatchID
		watermelonWrite(t, conn, map[string]any{"type": "command", "requestId": c.OperationID, "hostContract": 2, "command": c})
	}
	message := func(conn *websocket.Conn, id string, payload map[string]any) {
		payload["matchId"] = r.MatchID
		watermelonWrite(t, conn, map[string]any{"type": "game_message", "requestId": id, "hostContract": 2, "roomId": v.RoomID, "payload": payload})
	}
	command(player, game.Command{Kind: "set_mode", OperationID: "mode", Mode: "single"})
	watermelonRead(t, player, "ack", "")
	r, err = rooms.Store.Load(ctx, v.InternalRoom)
	if err != nil {
		t.Fatal(err)
	}
	command(player, game.Command{Kind: "start", OperationID: "start"})
	watermelonRead(t, player, "ack", "")
	baseline := watermelonRead(t, player, "game_event", "self_board")
	state := game.Simulation{Schema: 3, RulesVersion: 5, Phase: "playing", Fruits: []game.Fruit{}, NextID: 1,
		ShakeRemaining: 3, RemoveRemaining: 3, LastMergeTick: -181}
	board := baseline["payload"].(map[string]any)["board"].(map[string]any)
	state.Seed = uint32(board["seed"].(float64))
	cp := game.CheckpointReport{StateSeq: 1, State: state}
	message(player, "init", map[string]any{"kind": "checkpoint", "checkpoint": cp})
	watermelonRead(t, player, "game_event", "checkpoint_ack")
	message(audience, "watch", map[string]any{"kind": "watch_player", "targetUserId": "owner", "subscriptionId": "sub"})
	initial := watermelonRead(t, audience, "game_event", "watch_board")
	if !initial["payload"].(map[string]any)["reset"].(bool) {
		t.Fatal("first watch must start with baseline")
	}
	renewed, err := f.service.Renew(ctx, viewer.ID, viewer.Ticket, "", false)
	if err != nil {
		t.Fatal(err)
	}
	watermelonWrite(t, audience, map[string]any{"type": "auth", "requestId": "renew", "hostContract": 2, "sessionId": renewed.ID, "token": renewed.Ticket})
	renewal := watermelonRead(t, audience, "authenticated", "")
	if renewal["streamRetained"] != true || renewal["matchId"] != r.MatchID {
		t.Fatal("same-session renewal must keep the existing V4 stream")
	}
	watermelonRead(t, audience, "state", "")
	tick, x := int64(0), 250.0
	drop := game.Command{Kind: "drop", OperationID: "original-drop", ActionSeq: 1, Tick: &tick, X: &x}
	command(player, drop)
	first := watermelonRead(t, player, "ack", "")
	actionEvent := watermelonRead(t, audience, "game_event", "watch_board")
	payload := actionEvent["payload"].(map[string]any)
	actionBoard := payload["board"].(map[string]any)
	encoded, _ := json.Marshal(payload)
	if payload["reset"] != false || actionBoard["state"] != nil || len(actionBoard["actions"].([]any)) != 1 || strings.Contains(string(encoded), "original-drop") {
		t.Fatalf("expected an action without snapshot or private ID: %s", encoded)
	}
	player.Close()
	player = connect(owner)
	command(player, drop)
	retry := watermelonRead(t, player, "ack", "")
	if first["ack"].(map[string]any)["acceptedRevision"] != retry["ack"].(map[string]any)["acceptedRevision"] {
		t.Fatal("receipt changed after reconnect")
	}
	rebuilt := watermelonRead(t, player, "game_event", "self_board")
	rebuiltBoard := rebuilt["payload"].(map[string]any)["board"].(map[string]any)
	if rebuiltBoard["includedActionSeq"] != float64(0) || len(rebuiltBoard["actions"].([]any)) != 1 {
		t.Fatalf("missing confirmed tail: %v", rebuiltBoard)
	}
	f.clock.Add(1000)
	cp.StateSeq, cp.IncludedActionSeq, cp.Tick = 2, 1, 60
	cp.State.Ticks, cp.State.NextID, cp.State.Drops, cp.State.NextDropTick = 60, 161, 1, 23
	for id := 1; id <= 160; id++ {
		cp.State.Fruits = append(cp.State.Fruits, game.Fruit{ID: id, X: 234.123456789, Y: 456.123456789, VX: 34.123456789, VY: 56.123456789, Angle: 0.123456789, AngularVelocity: 0.987654321})
	}
	wire, _ := json.Marshal(cp)
	if len(wire) <= 16<<10 {
		t.Fatalf("test state too small: %d", len(wire))
	}
	message(player, "periodic", map[string]any{"kind": "checkpoint", "checkpoint": cp})
	watermelonRead(t, player, "game_event", "checkpoint_ack")
	f.clock.Add(5000)
	for {
		correction := watermelonRead(t, audience, "game_event", "watch_board")["payload"].(map[string]any)
		if correction["reset"] != true {
			continue
		}
		checkpoint := correction["board"].(map[string]any)
		if checkpoint["includedActionSeq"] != float64(1) || len(checkpoint["actions"].([]any)) != 0 {
			t.Fatal(checkpoint)
		}
		break
	}
	if !oldTable {
		message(player, "oversize", map[string]any{"kind": "checkpoint", "checkpoint": cp, "padding": strings.Repeat("a", 256<<10)})
		_ = player.SetReadDeadline(time.Now().Add(3 * time.Second))
		for {
			var received map[string]any
			if err := player.ReadJSON(&received); err != nil {
				if !websocket.IsCloseError(err, websocket.CloseMessageTooBig) {
					t.Fatalf("compressed input exceeded the decompressed byte limit: %v", err)
				}
				break
			}
		}
	}

	// A replacement scheduler must finish the room from MySQL with everyone
	// disconnected, while the control service still owns lifecycle close.
	_ = player.Close()
	_ = audience.Close()
	restarted := game.NewClientSimulation(&game.SQLStore{DB: f.db})
	restarted.Clock = f.now
	restartedModule := watermelon.New(restarted, &realtime)
	schedule, stop := context.WithCancel(ctx)
	defer stop()
	f.clock.Add(game.LeaseMillis + 1000)
	schedulerErrors := make(chan error, 1)
	go restartedModule.Run(schedule, func(err error) {
		select {
		case schedulerErrors <- err:
		default:
		}
	})
	deadline := time.Now().Add(4 * time.Second)
	for {
		ended, err := restarted.Store.Load(ctx, v.InternalRoom)
		if err != nil {
			t.Fatal(err)
		}
		if ended.Phase == "finished" {
			if ended.Player("owner").Final == nil || ended.Player("owner").Final.StateSeq != cp.StateSeq {
				t.Fatalf("expiration did not settle the latest checkpoint: %+v", ended.Player("owner").Final)
			}
			break
		}
		select {
		case err := <-schedulerErrors:
			t.Fatal(err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("restarted scheduler did not settle the room without connections")
		}
		time.Sleep(20 * time.Millisecond)
	}
	stop()
	// Exercise V4 closure of an old inline window without the optional table.
	if _, err := f.db.Exec(`UPDATE watermelon_rooms SET document=JSON_SET(CAST(document AS CHAR CHARACTER SET utf8mb4), '$.players[0].frameSequence', 1,
		'$.players[0].frames', JSON_ARRAY(JSON_OBJECT('sequence', 1, 'ticks', 0, 'fruits', JSON_ARRAY()))) WHERE room_id=?`, v.InternalRoom); err != nil {
		t.Fatal(err)
	}
	closeRequest := RoomControlRequest{GameID: v.GameID, RoomID: v.RoomID, Reason: "empty_mic"}
	body, _ := json.Marshal(closeRequest)
	if _, err := f.service.CloseRoom(ctx, v.AppID, "split-close", body, closeRequest); err != nil {
		t.Fatal(err)
	}
	closed, err := restarted.Store.Load(ctx, v.InternalRoom)
	if err != nil || closed.Phase != "closed" || closed.Player("owner").FrameSequence != 0 ||
		len(closed.Player("owner").Frames) != 0 || closed.Player("owner").Final == nil {
		t.Fatalf("close did not remove only the legacy presentation data: %v", err)
	}
	receipt, err := restarted.Store.Operation(game.WithScope(ctx, closed.Scope), "owner", "original-drop")
	if err != nil || receipt == nil || receipt.Receipt.Revision != uint64(first["ack"].(map[string]any)["acceptedRevision"].(float64)) {
		t.Fatalf("close changed a previously accepted receipt: %v", err)
	}
	if oldTable {
		var count int
		if err := f.db.QueryRow("SELECT COUNT(*) FROM watermelon_presentation_frames").Scan(&count); err != nil || count != 0 {
			t.Fatalf("legacy frame table was written: %d %v", count, err)
		}
	}
}

func watermelonWrite(t *testing.T, conn *websocket.Conn, q map[string]any) {
	t.Helper()
	if err := conn.WriteJSON(q); err != nil {
		t.Fatal(err)
	}
}

func watermelonRead(t *testing.T, conn *websocket.Conn, kind, payloadKind string) map[string]any {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		var q map[string]any
		if err := conn.ReadJSON(&q); err != nil {
			t.Fatal(kind, payloadKind, err)
		}
		if q["type"] == "error" {
			t.Fatal(q)
		}
		if q["type"] != kind {
			continue
		}
		if payloadKind != "" && q["payload"].(map[string]any)["kind"] != payloadKind {
			continue
		}
		return q
	}
}
