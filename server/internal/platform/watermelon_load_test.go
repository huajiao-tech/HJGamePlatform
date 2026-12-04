//go:build watermelon_load

package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"billiards.local/server/internal/diaglog"
	"billiards.local/server/internal/gamecontract"
	"billiards.local/server/internal/games/watermelon"
	"billiards.local/server/internal/testutil/processcpu"
	worker "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
)

func TestWatermelonV2Capacity(t *testing.T) {
	raw := os.Getenv("WATERMELON_LOAD_DURATION")
	if raw == "" {
		t.Skip("explicit owned-soak duration required")
	}
	duration, err := time.ParseDuration(raw)
	if err != nil || duration < 10*time.Second || duration > 2*time.Hour {
		t.Fatal("load duration must be 10s..2h")
	}
	players, _ := strconv.Atoi(os.Getenv("WATERMELON_LOAD_PLAYERS"))
	if players == 0 {
		players = 20
	}
	if players < 2 || players > 40 || players%2 != 0 {
		t.Fatal("even load players 2..40 required")
	}
	roomSize, _ := strconv.Atoi(os.Getenv("WATERMELON_LOAD_ROOM_SIZE"))
	if roomSize == 0 {
		roomSize = 2
	}
	if roomSize < 2 || roomSize > 8 || players%roomSize != 0 {
		t.Fatal("room size 2..8 must divide players")
	}
	spectators, err := strconv.Atoi(os.Getenv("WATERMELON_LOAD_SPECTATORS"))
	if os.Getenv("WATERMELON_LOAD_SPECTATORS") == "" {
		spectators, err = 0, nil
	}
	if err != nil || spectators < 0 || spectators > 40 || spectators%(players/roomSize) != 0 {
		t.Fatal("spectators 0..40 must divide evenly between rooms")
	}
	capacity := os.Getenv("WATERMELON_LOAD_SCENARIO") == "capacity"
	if spectators > 0 && !capacity {
		t.Fatal("spectators require the capacity scenario")
	}
	workerCount := 0
	var f *controlFixture
	var rooms *game.Service
	var load func(string, string) SessionResponse
	if capacity {
		f = newControlFixture(t)
		publicGame := game.NewClientSimulation(&game.SQLStore{DB: f.db})
		_, _, load = registerWatermelonFixture(t, f, publicGame)
		f.service.WatermelonSplit = true
		rooms = game.NewClientSimulation(&game.SQLStore{DB: f.db})
		rooms.Clock = f.now
		realtime := *f.service
		realtime.WatermelonSplit = false
		realtime.Modules = map[string]gamecontract.Module{"watermelon": watermelon.New(rooms, &realtime)}
		handler, err := NewHTTP(&realtime, nil, 128)
		if err != nil {
			t.Fatal(err)
		}
		handler.Role = "watermelon"
		dedicated := httptest.NewTLSServer(handler)
		t.Cleanup(dedicated.Close)
		t.Cleanup(handler.Close)
		f.service.WSSEndpoints = map[string]string{"watermelon": strings.Replace(dedicated.URL, "https", "wss", 1) + WatermelonSocketPath}
	} else {
		workerCount = 5
		f, rooms, load = watermelonFixtureWithWorkers(t, workerCount)
	}
	if path := os.Getenv("WATERMELON_LOAD_PERFORMANCE_LOG"); path != "" {
		file, err := os.Create(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { file.Close() })
		rooms.SetPerformanceLog(diaglog.New("watermelon-load", "test", "local-profile", "owned", file))
		f.service.Log = diaglog.New("platform-load", "test", "local-profile", "owned", file)
	}
	f.handler.wsSlots = make(chan struct{}, 128)
	var extraCA string
	if capacity || os.Getenv("WATERMELON_LOAD_TLS") == "1" {
		f.server.Close()
		f.server = httptest.NewTLSServer(f.handler)
		t.Cleanup(f.server.Close)
		extraCA = filepath.Join(t.TempDir(), "server.crt")
		if err := os.WriteFile(extraCA, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: f.server.Certificate().Raw}), 0600); err != nil {
			t.Fatal(err)
		}
	}
	f.roomTTL.Store(int64(3 * time.Hour / time.Millisecond))
	f.tokenTTL.Store(int64(3 * time.Hour / time.Millisecond))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		tick := time.NewTicker(10 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-tick.C:
				f.clock.Store(now.UnixMilli())
			}
		}
	}()
	scheduler := make(chan struct{})
	var capture sync.Once
	var schedulingErrors atomic.Int64
	go func() {
		defer close(scheduler)
		rooms.Run(ctx, func(err error) {
			if schedulingErrors.Add(1) <= 10 {
				t.Log("scheduler_error", err)
			}
			if strings.Contains(err.Error(), "1213") {
				capture.Do(func() {
					var kind, name, status string
					if f.db.QueryRow("SHOW ENGINE INNODB STATUS").Scan(&kind, &name, &status) == nil {
						_ = os.WriteFile(os.Getenv("WATERMELON_LOAD_REPORT")+".innodb.txt", []byte(status), 0600)
					}
				})
			}
		})
	}()
	defer func() { cancel(); <-done; <-scheduler }()
	var inputs []map[string]any
	for i := 0; i < players/roomSize; i++ {
		external := "load-room-" + strconv.Itoa(i)
		owner := "load-owner-" + strconv.Itoa(i)
		f.roomContexts.Store(external, map[string]any{"schema": 1, "initial_owner_user_id": owner})
		pair := []map[string]any{}
		for seat := range roomSize {
			uid := owner
			if seat > 0 {
				uid = "load-guest-" + strconv.Itoa(i) + "-" + strconv.Itoa(seat)
			}
			v := load(uid, external)
			pair = append(pair, map[string]any{"uid": uid, "id": v.ID, "ticket": v.Ticket, "clientId": f.request("10000001", uid, external).ClientID,
				"refreshAfterMs": v.Refresh, "expiresAtMs": v.Expires})
		}
		observers := []map[string]any{}
		for n := 0; n < spectators/(players/roomSize); n++ {
			uid := "load-observer-" + strconv.Itoa(i) + "-" + strconv.Itoa(n)
			v := load(uid, external)
			observers = append(observers, map[string]any{"uid": uid, "id": v.ID, "ticket": v.Ticket, "clientId": f.request("10000001", uid, external).ClientID,
				"refreshAfterMs": v.Refresh, "expiresAtMs": v.Expires})
		}
		inputs = append(inputs, map[string]any{"id": external, "players": pair, "spectators": observers})
	}
	client := os.Getenv("WATERMELON_TEST_CLIENT")
	if client == "" {
		client, _ = filepath.Abs("../../../cocos-watermelon/temp/core-tests")
	}
	node := os.Getenv("WATERMELON_NODE")
	if node == "" {
		node = "node"
	}
	deadline, stop := context.WithTimeout(ctx, duration+3*time.Minute)
	defer stop()
	script := "testdata/watermelon-load.cjs"
	if capacity {
		script = "testdata/watermelon-capacity.cjs"
	}
	cmd := exec.CommandContext(deadline, node, "--experimental-websocket", script)
	if extraCA != "" {
		cmd.Env = append(os.Environ(), "NODE_EXTRA_CA_CERTS="+extraCA)
	}
	refreshInterval, _ := time.ParseDuration(os.Getenv("WATERMELON_LOAD_REFRESH_INTERVAL"))
	scope := "Owned local MySQL and five mTLS Node Workers, without the TEST gateway or resource quotas."
	if capacity {
		scope = "Owned local MySQL, public and dedicated V4 WS handlers, and the shared TS client core. No TEST gateway or cluster quotas."
	}
	parameters := map[string]any{"refreshIntervalMs": refreshInterval.Milliseconds(), "client": client, "endpoint": strings.Replace(f.server.URL, "http", "ws", 1) + "/v2/ws", "durationMs": duration.Milliseconds(), "rooms": inputs, "workers": workerCount, "spectators": spectators, "scope": scope}
	if path := os.Getenv("WATERMELON_LOAD_EVIDENCE_DIR"); path != "" {
		parameters["evidenceDir"] = path
	}
	if raw := os.Getenv("WATERMELON_LOAD_WAVE_MS"); raw != "" {
		ms, err := strconv.Atoi(raw)
		if err != nil || ms < 1000 {
			t.Fatal("invalid shake wave time")
		}
		parameters["waveAtMs"] = []int{ms}
	}
	input, _ := json.Marshal(parameters)
	cmd.Stdin = bytes.NewReader(input)
	var output, stderr bytes.Buffer
	cmd.Stdout = &output
	cmd.Stderr = &stderr
	cpuBefore, err := processcpu.Capture(workerCount)
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Run(); err != nil {
		if path := os.Getenv("WATERMELON_LOAD_REPORT"); path != "" {
			_ = os.WriteFile(path+".failed.json", output.Bytes(), 0600)
			_ = os.WriteFile(path+".progress.jsonl", stderr.Bytes(), 0600)
		}
		var kind, name, status string
		if f.db.QueryRow("SHOW ENGINE INNODB STATUS").Scan(&kind, &name, &status) == nil {
			_ = os.WriteFile(os.Getenv("WATERMELON_LOAD_REPORT")+".innodb.txt", []byte(status), 0600)
		}
		t.Fatalf("owned V2 soak: %v: %s", err, stderr.String())
	}
	if path := os.Getenv("WATERMELON_LOAD_REPORT"); path != "" {
		_ = os.WriteFile(path+".progress.jsonl", stderr.Bytes(), 0600)
	}
	cpuAfter, err := processcpu.Capture(workerCount)
	if err != nil {
		t.Fatal(err)
	}
	goCPU, nodeCPU, err := processcpu.Delta(cpuBefore, cpuAfter)
	if err != nil {
		t.Fatal(err)
	}
	var report map[string]any
	if json.Unmarshal(output.Bytes(), &report) != nil {
		t.Fatal("invalid soak report")
	}
	report["goCPUSeconds"], report["workerCPUSeconds"], report["totalCPUSeconds"] = goCPU, nodeCPU, goCPU+nodeCPU
	report["cpuScope"] = "Owned Go handlers and any owned Node Workers during the client run, excluding MySQL and the separate load client process"
	report["coreId"] = game.ClientCoreID
	if pool, ok := rooms.Computer.(*worker.Pool); ok {
		report["coreId"] = pool.CoreID()
		report["simulationId"] = pool.Identity()
		report["queue"] = pool.Stats().Queue
	}
	report["snapshots"] = rooms.Store.(*game.SQLStore).SnapshotStats()
	report["sqlPoolStats"] = f.db.Stats()
	var memory runtime.MemStats
	runtime.ReadMemStats(&memory)
	report["goHeapAllocBytes"] = memory.HeapAlloc
	report["goMaxProcs"] = runtime.GOMAXPROCS(0)
	report["schedulerErrors"] = schedulingErrors.Load()
	if schedulingErrors.Load() > 0 {
		report["latencyTargetsPassed"] = false
	}
	encoded, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	if path := os.Getenv("WATERMELON_LOAD_REPORT"); path != "" {
		if err = os.WriteFile(path, encoded, 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Log(string(encoded))
	if os.Getenv("WATERMELON_LOAD_REQUIRE_TARGETS") == "1" && report["latencyTargetsPassed"] != true {
		t.Fatal("soak latency/error targets not met")
	}
}
