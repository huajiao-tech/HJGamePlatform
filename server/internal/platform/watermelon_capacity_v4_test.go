package platform

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"billiards.local/server/internal/diaglog"
	"billiards.local/server/internal/gamecontract"
	watermelon "billiards.local/server/internal/games/watermelon"
	"billiards.local/server/internal/room"
	game "billiards.local/server/internal/watermelon/game"
)

func newWatermelonV4Fixture(t *testing.T) (*controlFixture, *HTTPServer, func(string, string) SessionResponse) {
	t.Helper()
	f := newControlFixture(t)
	f.service.Now = time.Now
	// The fixture callback's clock is fixed, so its leases must outlast the run.
	f.roomTTL.Store((30 * time.Minute).Milliseconds())
	_, publicGame, load := registerWatermelonFixture(t, f, game.NewClientSimulation(&game.SQLStore{DB: f.db}))
	publicGame.Clock = time.Now
	f.service.WatermelonSplit = true

	db, err := room.Open(context.Background(), f.dsn)
	if err != nil {
		t.Fatal("open dedicated V4 fixture pool", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := game.CheckClientSchema(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	independent := *f.service
	independent.WatermelonSplit = false
	independent.WSSEndpoints = nil
	independent.Store = &Store{DB: db, Now: time.Now, Environment: f.store.Environment, ReleaseID: f.store.ReleaseID}
	rooms := game.NewClientSimulation(&game.SQLStore{DB: db})
	independent.Modules = map[string]gamecontract.Module{"watermelon": watermelon.New(rooms, &independent)}
	handler, err := NewHTTP(&independent, nil, 128)
	if err != nil {
		t.Fatal(err)
	}
	handler.Role = "watermelon"
	t.Cleanup(handler.Close)
	return f, handler, load
}

func watermelonCapacityTestTools(t *testing.T) (string, string) {
	t.Helper()
	client := os.Getenv("WATERMELON_TEST_CLIENT")
	if client == "" {
		client = "../../../cocos-watermelon/temp/core-tests"
	}
	client, err := filepath.Abs(client)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(client, "network/NetworkSession.js")); err != nil {
		t.Fatal("compile the Cocos network client before integration tests", err)
	}
	node := os.Getenv("WATERMELON_NODE")
	if node == "" {
		node = "node"
	}
	return node, client
}

type watermelonCapacityScenario struct {
	rooms, spectatorsPerRoom, durationMS, watchDrainMS int
	wavesMS                                            []int
	evidenceDir                                        string
	measure                                            bool
}

func watermelonCapacityAB(t *testing.T, dir string) watermelonCapacityScenario {
	t.Helper()
	// GLOBAL status is instance-wide. Use the disposable local MySQL runner for
	// each A/B run and do not run other fixtures on its instance concurrently.
	if os.Getenv("GAME_CONTROL_TEST_DSN_FILE") == "" {
		t.Fatal("A/B requires a dedicated local MySQL instance and GAME_CONTROL_TEST_DSN_FILE")
	}
	dir, err := filepath.Abs(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("A/B evidence requires an empty directory: %s: %v", dir, err)
	}
	return watermelonCapacityScenario{
		rooms: 4, spectatorsPerRoom: 10, durationMS: 360000, watchDrainMS: 60000,
		wavesMS: []int{90000, 180000, 300000}, evidenceDir: dir, measure: true,
	}
}

type watermelonCapacityIdentity struct {
	ID             string `json:"id"`
	Ticket         string `json:"ticket"`
	UID            string `json:"uid"`
	ClientID       string `json:"clientId"`
	RefreshAfterMS int64  `json:"refreshAfterMs"`
}

type watermelonCapacityRoom struct {
	ID         string                       `json:"id"`
	Players    []watermelonCapacityIdentity `json:"players"`
	Spectators []watermelonCapacityIdentity `json:"spectators"`
}

type watermelonCapacityReport struct {
	Simulation                                        string
	Players, Rooms, Spectators, CompressedConnections int
	Commands, CheckpointAck                           struct{ Count int }
	UnresolvedCommands, UnresolvedCheckpoints         int
	WatchMeasurement                                  struct {
		ByObserver []struct {
			RoomID, Watcher             string
			Expected, Received, Applied int
		}
	}
	ObserverMessageCounts []int
	Waves                 []struct{ Submitted int }
}

func testWatermelonCapacityV4(t *testing.T, node, client string, scenario watermelonCapacityScenario) {
	t.Helper()
	f, handler, load := newWatermelonV4Fixture(t)
	socket := httptest.NewTLSServer(handler)
	t.Cleanup(socket.Close)
	wss := strings.Replace(socket.URL, "https", "wss", 1) + WatermelonSocketPath
	f.service.WSSEndpoints = map[string]string{"watermelon": wss}
	public := httptest.NewTLSServer(f.handler)
	t.Cleanup(public.Close)
	if handler.Role != "watermelon" || !handler.isWebSocket(WatermelonSocketPath) || handler.isWebSocket("/v2/ws") {
		t.Fatal("fixture does not serve the dedicated Watermelon WebSocket role")
	}
	checkWatermelonCapacityDiscovery(t, public, wss)
	authority := filepath.Join(t.TempDir(), "local-ca.pem")
	writable := append(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: public.Certificate().Raw}),
		pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: socket.Certificate().Raw})...)
	if err := os.WriteFile(authority, writable, 0600); err != nil {
		t.Fatal(err)
	}
	rooms := make([]watermelonCapacityRoom, scenario.rooms)
	for index := range rooms {
		r := &rooms[index]
		r.ID = fmt.Sprintf("cocos-capacity-v4-%d", index+1)
		owner := fmt.Sprintf("owner-%d", index+1)
		f.roomContexts.Store(r.ID, map[string]any{"schema": 1, "initial_owner_user_id": owner})
		identity := func(uid string) watermelonCapacityIdentity {
			s := load(uid, r.ID)
			return watermelonCapacityIdentity{ID: s.ID, Ticket: s.Ticket, UID: uid, ClientID: "client-" + uid, RefreshAfterMS: s.Refresh}
		}
		r.Players = append(r.Players, identity(owner))
		for seat := 2; seat <= 8; seat++ {
			r.Players = append(r.Players, identity(fmt.Sprintf("player-%d-%d", index+1, seat)))
		}
		for observer := 1; observer <= scenario.spectatorsPerRoom; observer++ {
			r.Spectators = append(r.Spectators, identity(fmt.Sprintf("observer-%d-%d", index+1, observer)))
		}
	}
	config := map[string]any{
		"appId": "10000001", "client": client, "durationMs": scenario.durationMS, "waveAtMs": scenario.wavesMS,
		"spectators": scenario.rooms * scenario.spectatorsPerRoom, "watchDrainMs": scenario.watchDrainMS,
		"endpoint": strings.Replace(public.URL, "https", "wss", 1) + "/v2/ws", "evidenceDir": scenario.evidenceDir,
		"scope": "Isolated real-MySQL V4 fixture with public discovery and dedicated TLS WebSocket, without a Worker.",
		"rooms": rooms,
	}
	input, err := json.Marshal(config)
	if err != nil {
		t.Fatal(err)
	}

	module := handler.Service.Modules["watermelon"].(*watermelon.Module)
	var before map[string]uint64
	if scenario.measure {
		file, err := os.Create(filepath.Join(scenario.evidenceDir, "server-performance.jsonl"))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = file.Close() })
		log := diaglog.New("watermelon-capacity", "test", "local-ab", "owned", file)
		handler.Service.Log = log
		module.SetPerformanceLog(log)
		before = watermelonCapacitySQLStatus(t, f.db)
	}
	schedulerCtx, stop := context.WithCancel(context.Background())
	schedulerDone := make(chan struct{})
	go func() {
		defer close(schedulerDone)
		module.Run(schedulerCtx, func(err error) { t.Errorf("V4 scheduler: %v", err) })
	}()
	defer func() {
		stop()
		<-schedulerDone
	}()

	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(scenario.durationMS+scenario.watchDrainMS)*time.Millisecond+60*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "testdata/watermelon-capacity-shards.cjs")
	progress, err := os.Create(filepath.Join(scenario.evidenceDir, "coordinator-progress.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	cmd.Env = append(os.Environ(), "NODE_EXTRA_CA_CERTS="+authority, "WATERMELON_WS_TRANSPORT=ws", "WATERMELON_WS_COMPRESSION=auto")
	cmd.Stdin, cmd.Stderr = bytes.NewReader(input), progress
	started := time.Now()
	output, runErr := cmd.Output()
	ended := time.Now()
	_ = progress.Close()
	if len(output) > 0 {
		if err := os.WriteFile(filepath.Join(scenario.evidenceDir, "report.json"), output, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if scenario.measure {
		after := watermelonCapacitySQLStatus(t, f.db)
		delta := make(map[string]uint64, len(before))
		for name, value := range before {
			if after[name] < value {
				t.Fatalf("MySQL GLOBAL status counter %s decreased", name)
			}
			delta[name] = after[name] - value
		}
		watermelonCapacityWriteJSON(t, scenario.evidenceDir, "mysql-status.json", map[string]any{
			"scope":       "Exclusive MySQL instance, from before scheduler and Node launch through Node shutdown. Includes WS admission, setup, workload and drain. Excludes schema/HTTP fixture setup and final database cleanup.",
			"startedAtMs": started.UnixMilli(), "endedAtMs": ended.UnixMilli(), "elapsedMs": ended.Sub(started).Milliseconds(),
			"before": before, "after": after, "delta": delta,
		})
	}
	if runErr != nil {
		t.Fatalf("V4 capacity: %v. Evidence in %s: %s", runErr, scenario.evidenceDir, output)
	}
	assertWatermelonCapacityV4(t, scenario, rooms, output)
}

func checkWatermelonCapacityDiscovery(t *testing.T, public *httptest.Server, want string) {
	t.Helper()
	resp, err := public.Client().Post(public.URL+"/v2/sdk/session/connection", "application/json", strings.NewReader(`{"game":"watermelon"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var discovery struct {
		Code int `json:"ret_code"`
		Data struct {
			Endpoint string `json:"wss_endpoint"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&discovery); err != nil || resp.StatusCode != http.StatusOK || discovery.Code != 0 || discovery.Data.Endpoint != want {
		t.Fatalf("dedicated discovery returned status %d, code %d, endpoint %q: %v", resp.StatusCode, discovery.Code, discovery.Data.Endpoint, err)
	}
}

func assertWatermelonCapacityV4(t *testing.T, scenario watermelonCapacityScenario, rooms []watermelonCapacityRoom, output []byte) {
	t.Helper()
	var report watermelonCapacityReport
	if err := json.Unmarshal(output, &report); err != nil {
		t.Fatalf("bad V4 capacity report: %v: %s", err, output)
	}
	numPlayers, numSpectators := scenario.rooms*8, scenario.rooms*scenario.spectatorsPerRoom
	if report.Simulation != "V4" || report.Rooms != scenario.rooms || report.Players != numPlayers || report.Spectators != numSpectators ||
		report.CompressedConnections != numPlayers+numSpectators || report.UnresolvedCommands != 0 || report.UnresolvedCheckpoints != 0 ||
		report.Commands.Count == 0 || report.CheckpointAck.Count == 0 || len(report.ObserverMessageCounts) != numSpectators ||
		len(report.WatchMeasurement.ByObserver) != numSpectators || len(report.Waves) != len(scenario.wavesMS) {
		t.Fatalf("missing real V4, negotiated compression, ACK or watch evidence: %s", output)
	}
	for index, messages := range report.ObserverMessageCounts {
		if messages == 0 {
			t.Errorf("spectator %d did not receive a watch message", index+1)
		}
	}
	watchers := make(map[string]bool, numSpectators)
	for _, observer := range report.WatchMeasurement.ByObserver {
		if observer.Received > 0 && observer.Applied > 0 && observer.Expected >= observer.Received && observer.Received >= observer.Applied {
			watchers[observer.RoomID+"/"+observer.Watcher] = true
		}
	}
	for _, r := range rooms {
		for _, observer := range r.Spectators {
			if !watchers[r.ID+"/"+observer.UID] {
				t.Errorf("%s/%s lacks a received and applied action", r.ID, observer.UID)
			}
		}
	}
	var actionCount, checkpointCount int
	for index, r := range rooms {
		shard := filepath.Join(scenario.evidenceDir, fmt.Sprintf("room-%d", index))
		var actions []struct{ UID, Kind string }
		var checkpoints []struct{ UID, RoomID string }
		watermelonCapacityReadJSON(t, shard, "raw-acks.json", &actions)
		watermelonCapacityReadJSON(t, shard, "raw-checkpoint-acks.json", &checkpoints)
		actionCount += len(actions)
		checkpointCount += len(checkpoints)
		drops := make(map[string]bool, len(r.Players))
		saved := make(map[string]bool, len(r.Players))
		for _, action := range actions {
			if action.Kind == "drop" {
				drops[action.UID] = true
			}
		}
		for _, checkpoint := range checkpoints {
			if checkpoint.RoomID == r.ID {
				saved[checkpoint.UID] = true
			}
		}
		for _, player := range r.Players {
			if !drops[player.UID] || !saved[player.UID] {
				t.Errorf("%s/%s drop ACK=%t, checkpoint ACK=%t", r.ID, player.UID, drops[player.UID], saved[player.UID])
			}
		}
	}
	if actionCount != report.Commands.Count || checkpointCount != report.CheckpointAck.Count {
		t.Errorf("shard action/checkpoint counts %d/%d disagree with aggregate %d/%d",
			actionCount, checkpointCount, report.Commands.Count, report.CheckpointAck.Count)
	}
	// This short run should exercise the coordinated shake, too. The longer A/B
	// run keeps the report's observed wave and coverage results as evidence.
	if !scenario.measure && report.Waves[0].Submitted != numPlayers {
		t.Errorf("smoke shake wave submitted %d out of %d players", report.Waves[0].Submitted, numPlayers)
	}
	t.Logf("V4 role=watermelon path=%s rooms=%d compressed=%d action ACKs=%d checkpoint ACKs=%d spectators applied=%d/%d",
		WatermelonSocketPath, scenario.rooms, report.CompressedConnections, report.Commands.Count, report.CheckpointAck.Count, len(watchers), numSpectators)
}

func watermelonCapacitySQLStatus(t *testing.T, db *sql.DB) map[string]uint64 {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	rows, err := db.QueryContext(ctx, "SHOW GLOBAL STATUS WHERE Variable_name IN ('Com_select', 'Com_stmt_execute', 'Com_insert', 'Com_update', 'Com_delete', 'Queries')")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	result := make(map[string]uint64, 6)
	for rows.Next() {
		var name string
		var value uint64
		if err := rows.Scan(&name, &value); err != nil {
			t.Fatal(err)
		}
		result[name] = value
	}
	if err := rows.Err(); err != nil || len(result) != 6 {
		t.Fatalf("incomplete MySQL GLOBAL status: %v, %v", result, err)
	}
	return result
}

func watermelonCapacityReadJSON(t *testing.T, dir, name string, output any) {
	t.Helper()
	file := filepath.Join(dir, name)
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, output); err != nil {
		t.Fatalf("%s: %v", file, err)
	}
}

func watermelonCapacityWriteJSON(t *testing.T, dir, name string, value any) {
	t.Helper()
	raw, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name), append(raw, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
}
