package httpapi

import (
	"context"
	"encoding/json"
	"math"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
	"github.com/gorilla/websocket"
)

// Catch sampling age at commit/read time, silently capping real backlog, unsafe
// tick arithmetic, and leaking another player's checkpoint through the new field.
func TestPresentationStateAgeAtSend(t *testing.T) {
	ctx := context.Background()
	store := game.NewMemoryStore()
	service := game.New(store, handshakeComputer{})
	const started int64 = 1_700_000_000_000
	var millis atomic.Int64
	millis.Store(started + 100)
	service.Clock = func() time.Time { return time.UnixMilli(millis.Load()) }
	r := &game.Room{ID: "age-room", Code: "AGE123", MatchID: "age-match", Revision: 1,
		Mode: "multiplayer", Phase: "playing", Host: "age-alice", StartedAt: started,
		SimulationID: service.Computer.Identity(), Players: []*game.Player{}}
	for i, user := range []string{"age-alice", "age-bob"} {
		r.Players = append(r.Players, &game.Player{ID: user, Name: user, Session: "before-auth", Status: "playing",
			Lease: started + game.LeaseMillis, LastDrop: started, FrameSequence: 1,
			State: &game.Simulation{Schema: 3, RulesVersion: 5, Seed: 1, RandomState: 1, Phase: "playing", Ticks: 6,
				Drops: 1, CurrentLevel: 0, NextLevel: 1, NextID: 30, NextDropTick: 23,
				Fruits: []game.Fruit{{ID: 11 + i, Level: 0, X: float64(120 + i*200), Y: 700}}},
			Frames: []game.PresentationFrame{{Sequence: 1, Ticks: 6, Fruits: []game.VisibleFruit{{ID: 11 + i}}}},
		})
	}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	api := &Server{Game: service, Signer: Signer{Key: []byte(strings.Repeat("x", 32))}}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	connect := func(user string) *peer {
		t.Helper()
		c, _, err := websocket.DefaultDialer.Dial(strings.Replace(server.URL, "http:", "ws:", 1)+"/watermelon/v1/ws", nil)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		token, err := api.Signer.Issue(user, user)
		if err != nil {
			t.Fatal(err)
		}
		p := &peer{c: c, t: t}
		id := p.send("auth", map[string]any{"token": token, "coreId": service.Computer.CoreID(), "presentationVersion": 3})
		p.until("authenticated", id)
		return p
	}
	alice, bob := connect("age-alice"), connect("age-bob")
	syncSelf := func(p *peer, wantAge int64, wantFruit int) {
		t.Helper()
		id := p.send("sync", map[string]any{})
		_ = p.c.SetReadDeadline(time.Now().Add(5 * time.Second))
		var latest json.RawMessage
		var sampledAt int64
		for {
			var m struct {
				Type       string          `json:"type"`
				ID         string          `json:"requestId"`
				ServerTime int64           `json:"serverTimeMs"`
				Data       json.RawMessage `json:"data"`
			}
			if err := p.c.ReadJSON(&m); err != nil {
				t.Fatal(err)
			}
			if m.Type == "error" {
				t.Fatalf("unexpected WS error: %s", m.Data)
			}
			if m.Type == "self_state" {
				latest, sampledAt = m.Data, m.ServerTime
			}
			if m.Type == "room_state" || m.Type == "result" {
				for _, private := range []string{`"checkpoint"`, `"fruits"`, `"stateAgeMs"`, `"simulationStartedAt"`} {
					if strings.Contains(string(m.Data), private) {
						t.Fatalf("public message leaked %s: %s", private, m.Data)
					}
				}
			}
			if m.Type == "synced" && m.ID == id {
				break
			}
		}
		var view struct {
			Age        *int64           `json:"stateAgeMs"`
			Checkpoint *game.Simulation `json:"checkpoint"`
		}
		if err := json.Unmarshal(latest, &view); err != nil {
			t.Fatal(err)
		}
		if view.Age == nil || *view.Age != wantAge || sampledAt != millis.Load() {
			t.Fatalf("state age was not sampled at send: want=%d at=%d got=%s at=%d", wantAge, millis.Load(), latest, sampledAt)
		}
		if view.Checkpoint == nil || len(view.Checkpoint.Fruits) != 1 || view.Checkpoint.Fruits[0].ID != wantFruit {
			t.Fatalf("another player's checkpoint leaked: %s", latest)
		}
		if strings.Contains(string(latest), `"simulationStartedAt"`) {
			t.Fatal("internal clock anchor leaked")
		}
	}
	syncSelf(alice, 0, 11)
	syncSelf(bob, 0, 12)
	for _, tc := range []struct {
		name                     string
		now, started, ticks, age int64
	}{
		{"unchanged-committed-state", started + 235, started, 6, 135},
		{"fractional-tick-rounding", started + 235, started, 2, 201},
		{"clock-rewind", started - 100, started, 6, 0},
		{"restart-backlog-not-capped", started + 20_100, started, 6, 20_000},
		{"tick-product-overflow", started + 235, started, math.MaxInt64, 0},
		{"elapsed-subtraction-overflow", math.MaxInt64, math.MinInt64, 0, 9_007_199_254_740_991},
	} {
		t.Run(tc.name, func(t *testing.T) {
			room, err := store.Load(ctx, r.ID)
			if err != nil {
				t.Fatal(err)
			}
			before := room.Revision
			room.StartedAt = tc.started
			room.Player("age-alice").State.Ticks = tc.ticks
			room.Revision++
			if err := store.Commit(ctx, before, room, nil); err != nil {
				t.Fatal(err)
			}
			committed, _ := json.Marshal(room)
			millis.Store(tc.now)
			syncSelf(alice, tc.age, 11)
			after, err := store.Load(ctx, r.ID)
			if err != nil {
				t.Fatal(err)
			}
			unchanged, _ := json.Marshal(after)
			if string(unchanged) != string(committed) {
				t.Fatal("sending state age mutated the committed room")
			}
		})
	}
	room, err := store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	before := room.Revision
	room.StartedAt = started
	room.Player("age-alice").Status = "finished"
	room.Player("age-alice").State.Ticks = 6
	room.Revision++
	if err := store.Commit(ctx, before, room, nil); err != nil {
		t.Fatal(err)
	}
	millis.Store(started + 235)
	// Alice is terminal while Bob is still playing: age belongs to this board,
	// not just the room's phase, and Bob must still receive only his own state.
	syncSelf(alice, 0, 11)
	syncSelf(bob, 135, 12)
}
