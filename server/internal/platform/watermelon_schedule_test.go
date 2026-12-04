package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	worker "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
)

// Real SQLStore, mTLS and five owned Node processes. The stalled room uses a
// genuine ten-second checkpoint backlog, not an artificial slow RPC. Existing
// room-concurrency tests separately gate an RPC to prove non-blocking behavior.
func TestControlSQLWatermelonFiveWorkerRoomScheduling(t *testing.T) {
	for _, scenario := range []struct {
		name    string
		rooms   int
		backlog bool
	}{
		{"single-eight", 1, false}, {"four-full-rooms", 4, false}, {"catchup-and-normal", 4, true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			f, service, _ := watermelonFixtureWithWorkers(t, 5)
			pool := service.Computer.(*worker.Pool)
			if pool.Stats().Healthy != 5 {
				t.Fatal("five real Workers are not ready")
			}
			ctx := context.Background()
			initial, err := pool.Compute(ctx, nil, 71, 0, nil)
			if err != nil {
				t.Fatal(err)
			}
			state := *initial.State
			state.Ticks, state.NextDropTick, state.NextID, state.Drops = 600, 600, 41, 40
			for i := range 40 {
				state.Fruits = append(state.Fruits, game.Fruit{ID: i + 1, Level: i % 5, X: 30 + float64(i%10)*53, Y: 25 + float64(i/10)*48})
			}
			base := f.now().UnixMilli()
			service.Clock = func() time.Time { return time.UnixMilli(base + 100) }
			ids := make([]string, scenario.rooms)
			expected := make([][]byte, scenario.rooms)
			for room := range scenario.rooms {
				id := fmt.Sprintf("schedule-room-%d", room)
				ids[room] = id
				r := &game.Room{ID: id, Code: fmt.Sprintf("S%05d", room), MatchID: "match-" + id, Mode: "multiplayer", Phase: "playing", Revision: 1,
					SimulationID: pool.Identity(), Seed: 71, StartedAt: base - 10000}
				steps := 1
				if scenario.backlog && room == 0 {
					r.StartedAt -= 10000
					steps = 11
				}
				for seat := range 8 {
					copy := state
					user := fmt.Sprintf("room-%d-seat-%d", room, seat)
					r.Players = append(r.Players, &game.Player{ID: user, Name: user, Session: "session-" + user, Status: "playing", State: &copy, LastDrop: base, Lease: base + game.LeaseMillis})
				}
				r.Host = r.Players[0].ID
				if err := service.Store.Commit(ctx, 0, r, nil); err != nil {
					t.Fatal(err)
				}
				// Serial reference uses the exact same maximum-60-tick chunks.
				serial := &state
				for range steps {
					target := min(serial.Ticks+60, (base+100-r.StartedAt)*60/1000)
					q, err := pool.Compute(ctx, serial, 0, target, nil)
					if err != nil {
						t.Fatal(err)
					}
					serial = q.State
				}
				expected[room], _ = json.Marshal(serial)
			}
			started := time.Now()
			errors := make(chan error, 64)
			var stop context.CancelFunc
			var done chan struct{}
			if scenario.backlog {
				var run context.Context
				run, stop = context.WithCancel(ctx)
				done = make(chan struct{})
				go func() { defer close(done); service.Run(run, func(err error) { errors <- err }) }()
				var once sync.Once
				t.Cleanup(func() { once.Do(stop); <-done })
			} else if err := service.Tick(ctx); err != nil {
				t.Fatalf("%v pool=%+v", err, pool.Stats())
			}
			healthyAt, allAt := time.Duration(0), time.Duration(0)
			deadline := time.Now().Add(8 * time.Second)
			for time.Now().Before(deadline) {
				all, healthy := true, true
				for i, id := range ids {
					r, err := service.Store.Load(ctx, id)
					if err != nil {
						t.Fatal(err)
					}
					for seat, p := range r.Players {
						actual, _ := json.Marshal(p.State)
						match := bytes.Equal(actual, expected[i])
						all = all && match
						if !scenario.backlog || i > 0 {
							healthy = healthy && match
						}
						if match && p.State.Ticks != 606 && (!scenario.backlog || i != 0) {
							t.Fatalf("room %d seat %d tick changed", i, seat)
						}
					}
				}
				if healthy && healthyAt == 0 {
					healthyAt = time.Since(started)
				}
				if all {
					allAt = time.Since(started)
					break
				}
				select {
				case err := <-errors:
					t.Fatalf("%v pool=%+v", err, pool.Stats())
				case <-time.After(10 * time.Millisecond):
				}
			}
			if done != nil {
				stop()
				<-done
			}
			select {
			case err := <-errors:
				t.Fatal(err)
			default:
			}
			if allAt == 0 {
				t.Fatal("rooms never reached their serial reference")
			}
			if scenario.backlog && (healthyAt == 0 || healthyAt >= allAt) {
				t.Fatal("healthy rooms waited for the backlog room to finish")
			}
			stats := pool.Stats()
			if stats.Queue.Full != 0 || stats.Queue.TimedOut != 0 || stats.Waiting != 0 || stats.Busy != 0 {
				t.Fatalf("queue failed/drained incorrectly: %+v", stats)
			}
			t.Logf("rooms=%d players=%d workers=5 healthy_ms=%.2f all_ms=%.2f queue=%+v serial_state_equal=true", scenario.rooms, scenario.rooms*8, float64(healthyAt)/float64(time.Millisecond), float64(allAt)/float64(time.Millisecond), stats.Queue)
		})
	}
}
