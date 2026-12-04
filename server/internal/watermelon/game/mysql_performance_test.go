//go:build watermelon_load

package game_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"billiards.local/server/internal/room"
	"billiards.local/server/internal/testutil/processcpu"
	worker "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
)

// Fixed work through the actual SQLStore and two real Workers. The caller owns
// an empty disposable DB. This intentionally excludes WS, rendering and quotas;
// use the V2 capacity test for delivery behavior and cross-game acceptance.
func TestMySQLAuthorityReplay(t *testing.T) {
	file := os.Getenv("WATERMELON_TEST_DSN_FILE")
	if file == "" {
		t.Skip("owned MySQL DSN required")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	db, err := room.Open(ctx, strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err = game.Bootstrap(ctx, db); err != nil {
		t.Fatal(err)
	}
	rounds, _ := strconv.Atoi(os.Getenv("WATERMELON_REPLAY_ROUNDS"))
	if rounds == 0 {
		rounds = 100
	}
	history, _ := strconv.Atoi(os.Getenv("WATERMELON_REPLAY_HISTORY"))
	if os.Getenv("WATERMELON_REPLAY_HISTORY") == "" {
		history = 32
	}
	if history < 0 || history > 32 {
		t.Fatal("history 0..32")
	}
	fruits, _ := strconv.Atoi(os.Getenv("WATERMELON_REPLAY_FRUITS"))
	if fruits == 0 {
		fruits = 40
	}
	if rounds < 1 || rounds > 10000 || (fruits != 20 && fruits != 40) {
		t.Fatal("rounds 1..10000; fruits 20 or 40")
	}
	pool, err := worker.New(t, os.Getenv("WATERMELON_NODE"), os.Getenv("WATERMELON_TEST_WORKER"), 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	initial, err := pool.Compute(ctx, nil, 71, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	state := *initial.State
	state.Ticks, state.NextDropTick = 600, 600
	state.NextID, state.Drops, state.HighestLevel = fruits+1, fruits, 4
	for i := range fruits {
		state.Fruits = append(state.Fruits, game.Fruit{ID: i + 1, Level: i % 5, X: 30 + float64(i%10)*53, Y: 25 + float64(i/10)*48, BornAt: 0})
	}
	base := time.UnixMilli(1700000010000)
	store := &game.SQLStore{DB: db}
	service := game.New(store, pool)
	service.Clock = func() time.Time { return base.Add(100 * time.Millisecond) }
	templates := make([][]byte, 10)
	revisions := make([]uint64, 10)
	for room := range 10 {
		id := fmt.Sprintf("room-%d", room)
		r := &game.Room{ID: id, Code: fmt.Sprintf("%06d", room), MatchID: "match-" + id, Mode: "multiplayer", Phase: "playing", Revision: 1, SimulationID: pool.Identity(), Seed: 71, StartedAt: base.Add(-10 * time.Second).UnixMilli()}
		for seat := range 2 {
			user := fmt.Sprintf("r%d-p%d", room, seat)
			copy := state
			r.Players = append(r.Players, &game.Player{ID: user, Name: user, Session: "session-" + user, Status: "playing", LastDrop: base.UnixMilli(), Lease: base.UnixMilli() + game.LeaseMillis, State: &copy})
		}
		for _, p := range r.Players {
			visible := make([]game.VisibleFruit, len(state.Fruits))
			for i, f := range state.Fruits {
				visible[i] = game.VisibleFruit{ID: f.ID, Level: f.Level, X: f.X, Y: f.Y, Angle: f.Angle, BornAt: f.BornAt}
			}
			for f := range history {
				p.Frames = append(p.Frames, game.PresentationFrame{Sequence: uint64(f + 1), Ticks: 600 - int64(history-f)*3, Fruits: visible, Events: []game.PresentationEvent{}})
			}
			p.FrameSequence = uint64(history)
		}
		r.Host = r.Players[0].ID
		if err = store.Commit(ctx, 0, r, nil); err != nil {
			t.Fatal(err)
		}
		templates[room], err = json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		revisions[room] = 1
	}
	runtime.GC()
	cpuBefore, err := processcpu.Capture(2)
	if err != nil {
		t.Fatal(err)
	}
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	started := time.Now()
	drops := make([]float64, 0, rounds*20)
	digest := sha256.New()
	presentationDigest := sha256.New()
	for iteration := range rounds {
		for room := range 10 {
			var reset game.Room
			if err = json.Unmarshal(templates[room], &reset); err != nil {
				t.Fatal(err)
			}
			reset.Revision = revisions[room] + 1
			if err = store.Commit(ctx, revisions[room], &reset, nil); err != nil {
				t.Fatal(err)
			}
		}
		if err = service.Tick(ctx); err != nil {
			t.Fatal(err)
		}
		type sample struct {
			ms  float64
			err error
		}
		completed := make(chan sample, 20)
		for room := range 10 {
			for seat := range 2 {
				go func() {
					user := fmt.Sprintf("r%d-p%d", room, seat)
					x := 292.0
					start := time.Now()
					_, e := service.Execute(ctx, user, user, "session-"+user, game.Command{Kind: "drop", OperationID: fmt.Sprintf("drop-%d", iteration), RoomID: fmt.Sprintf("room-%d", room), MatchID: fmt.Sprintf("match-room-%d", room), X: &x})
					completed <- sample{float64(time.Since(start)) / float64(time.Millisecond), e}
				}()
			}
		}
		for range 20 {
			v := <-completed
			if v.err != nil {
				t.Fatal(v.err)
			}
			drops = append(drops, v.ms)
		}
		for room := range 10 {
			r, e := store.Load(ctx, fmt.Sprintf("room-%d", room))
			if e != nil {
				t.Fatal(e)
			}
			revisions[room] = r.Revision
			for _, p := range r.Players {
				v, e := json.Marshal(p.State)
				if e != nil {
					t.Fatal(e)
				}
				digest.Write(v)
				frames, e := json.Marshal(p.Frames)
				if e != nil {
					t.Fatal(e)
				}
				presentationDigest.Write(frames)
				presentationDigest.Write(p.Events)
			}
		}
	}
	elapsed := time.Since(started)
	cpuAfter, err := processcpu.Capture(2)
	if err != nil {
		t.Fatal(err)
	}
	goCPU, nodeCPU, err := processcpu.Delta(cpuBefore, cpuAfter)
	if err != nil {
		t.Fatal(err)
	}
	runtime.ReadMemStats(&after)
	slices.Sort(drops)
	report := map[string]any{"coreId": pool.CoreID(), "simulationId": pool.Identity(), "goVersion": runtime.Version(), "os": runtime.GOOS, "arch": runtime.GOARCH, "steadyCPUSeconds": goCPU + nodeCPU, "goCPUSeconds": goCPU, "workerCPUSeconds": nodeCPU, "cpuStart": cpuBefore, "cpuEnd": cpuAfter, "cpuScope": "Go getrusage + both stable Node direct children; Darwin ps 0.01s / Linux proc ticks; setup/startup/teardown excluded, fixed replay reset/verification included", "sqlPoolStats": db.Stats(), "kind": "watermelon-mysql-fixed-replay", "rounds": rounds, "rooms": 10, "players": 20, "fruits": fruits, "historicalFrames": history, "goMaxProcs": runtime.GOMAXPROCS(0), "sqlPoolMaxOpen": 8, "sqlPoolMaxIdle": 8, "dropAcks": len(drops), "elapsedMs": float64(elapsed) / float64(time.Millisecond), "dropP95Ms": drops[(len(drops)*95+99)/100-1], "allocatedBytes": after.TotalAlloc - before.TotalAlloc, "allocations": after.Mallocs - before.Mallocs, "stateSHA256": hex.EncodeToString(digest.Sum(nil)), "presentationSHA256": hex.EncodeToString(presentationDigest.Sum(nil)), "scope": "Actual MySQL SQLStore + 2 real Workers, fixed inputs/ticks and owned empty DB; includes deterministic reset/verification work, excludes V2/WS, quotas, rendering and capacity assertions"}
	encoded, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	if path := os.Getenv("WATERMELON_REPLAY_REPORT"); path != "" {
		if err = os.WriteFile(path, encoded, 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Log(string(encoded))
}
