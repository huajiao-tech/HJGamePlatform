package game_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	worker "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
)

// This benchmark uses real Node physics and the real service/JSON path, but an
// in-memory store. It measures a controlled calculation/input burst, not TEST
// MySQL, WebSocket delivery or the container's actual CPU/memory capacity.
func BenchmarkMultiRoomAuthority(b *testing.B) {
	for _, processes := range []int{2, 3, 5} {
		for _, rooms := range []int{2, 5, 10} {
			for _, players := range []int{2, 8} {
				b.Run(fmt.Sprintf("node%d/rooms%d/players%d/fruits40", processes, rooms, players), func(b *testing.B) {
					benchmarkRooms(b, processes, rooms, players)
				})
			}
		}
	}
}

func benchmarkRooms(b *testing.B, processes, roomCount, players int) {
	ctx := context.Background()
	node := os.Getenv("WATERMELON_NODE")
	if node == "" {
		node = "node"
	}
	script := os.Getenv("WATERMELON_TEST_WORKER")
	if script == "" {
		script, _ = filepath.Abs("../../../../watermelon-server/build/runtime/worker.cjs")
	}
	pool, err := worker.New(b, node, script, processes)
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(pool.Close)
	initial, err := pool.Compute(ctx, nil, 71, 0, nil)
	if err != nil {
		b.Fatal(err)
	}
	state := *initial.State
	state.Ticks, state.NextDropTick = 600, 600
	state.NextID, state.Drops, state.HighestLevel = 41, 40, 4
	// Mature mixed fruits with floor contacts and overlapping neighbors stress
	// collision work; this is a reproducible synthetic scene, not a played round.
	for i := range 40 {
		state.Fruits = append(state.Fruits, game.Fruit{ID: i + 1, Level: i % 5,
			X: 30 + float64(i%10)*53, Y: 25 + float64(i/10)*48, BornAt: 0})
	}
	base := time.UnixMilli(1700000010000)
	store := game.NewMemoryStore()
	service := game.New(store, pool)
	service.Clock = func() time.Time { return base.Add(100 * time.Millisecond) }
	templates := make([][]byte, roomCount)
	ids := make([]string, roomCount)
	for room := range roomCount {
		id := fmt.Sprintf("room-%d", room)
		r := &game.Room{ID: id, Code: fmt.Sprintf("%06d", room), MatchID: "match-" + id, Mode: "multiplayer",
			Phase: "playing", Revision: 1, SimulationID: pool.Identity(), Seed: 71, StartedAt: base.Add(-10 * time.Second).UnixMilli()}
		for seat := range players {
			user := fmt.Sprintf("r%d-p%d", room, seat)
			copy := state
			r.Players = append(r.Players, &game.Player{ID: user, Name: user, Session: "session-" + user, Status: "playing",
				LastDrop: base.UnixMilli(), Lease: base.UnixMilli() + game.LeaseMillis, State: &copy})
		}
		r.Host = r.Players[0].ID
		if err := store.Commit(ctx, 0, r, nil); err != nil {
			b.Fatal(err)
		}
		ids[room] = id
		templates[room], _ = json.Marshal(r)
	}
	type sample struct {
		elapsed float64
		err     error
	}
	drops := make([]float64, 0, b.N*roomCount*players)
	tickMS := 0.0
	b.ReportAllocs()
	b.ResetTimer()
	for iteration := 0; iteration < b.N; iteration++ {
		b.StopTimer()
		for room, id := range ids {
			previous, err := store.Load(ctx, id)
			if err != nil {
				b.Fatal(err)
			}
			var reset game.Room
			if err := json.Unmarshal(templates[room], &reset); err != nil {
				b.Fatal(err)
			}
			reset.Revision = previous.Revision + 1
			if err := store.Commit(ctx, previous.Revision, &reset, nil); err != nil {
				b.Fatal(err)
			}
		}
		b.StartTimer()
		started := time.Now()
		if err := service.Tick(ctx); err != nil {
			b.Fatal(err)
		}
		tickMS += float64(time.Since(started)) / float64(time.Millisecond)
		completed := make(chan sample, roomCount*players)
		for room, id := range ids {
			for seat := range players {
				go func() {
					user := fmt.Sprintf("r%d-p%d", room, seat)
					x := 292.0
					started := time.Now()
					_, err := service.Execute(ctx, user, user, "session-"+user, game.Command{Kind: "drop",
						OperationID: fmt.Sprintf("drop-%d", iteration), RoomID: id, MatchID: "match-" + id, X: &x})
					completed <- sample{float64(time.Since(started)) / float64(time.Millisecond), err}
				}()
			}
		}
		for range roomCount * players {
			sample := <-completed
			if sample.err != nil {
				b.Fatal(sample.err)
			}
			drops = append(drops, sample.elapsed)
		}
	}
	b.StopTimer()
	slices.Sort(drops)
	b.ReportMetric(tickMS/float64(b.N), "tick-ms/op")
	b.ReportMetric(drops[(len(drops)*95+99)/100-1], "drop-p95-ms")
	b.ReportMetric(drops[len(drops)-1], "drop-max-ms")
}
