package platform

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"billiards.local/server/internal/gamecontract"
	"github.com/gorilla/websocket"
)

type observedWatermelonPollModule struct {
	gamecontract.Module
	peer *observedWatermelonPoll
}

func (m observedWatermelonPollModule) NewStream(gamecontract.Access, string) (gamecontract.Stream, error) {
	return m.peer, nil
}

type watermelonPollOutput struct {
	event  gamecontract.StreamEvent
	before func()
}

type observedWatermelonPoll struct {
	pending atomic.Pointer[watermelonPollOutput]
	empty   chan struct{}
	skipped atomic.Int64
	checks  atomic.Int64
}

func (p *observedWatermelonPoll) EmptyPoll(context.Context, gamecontract.Access, time.Time) bool {
	output := p.pending.Load()
	if output == nil {
		return true
	}
	if output.before != nil {
		output.before()
	}
	return false
}
func (p *observedWatermelonPoll) ObserveStream(stage string, _ time.Duration) {
	switch stage {
	case "stream_empty_poll":
		p.skipped.Add(1)
		select {
		case p.empty <- struct{}{}:
		default:
		}
	case "stream_authenticate":
		p.checks.Add(1)
	}
}
func (*observedWatermelonPoll) Message(context.Context, gamecontract.Access, json.RawMessage) error {
	return nil
}
func (p *observedWatermelonPoll) Next(context.Context, gamecontract.Access, time.Time) (*gamecontract.StreamEvent, error) {
	if output := p.pending.Load(); output != nil {
		return &output.event, nil
	}
	return nil, nil
}
func (p *observedWatermelonPoll) Sent(event *gamecontract.StreamEvent) {
	if output := p.pending.Load(); output != nil && &output.event == event {
		p.pending.CompareAndSwap(output, nil)
	}
}
func (*observedWatermelonPoll) Reset() {}
func (*observedWatermelonPoll) Close() {}

func TestControlSQLWatermelonEmptyPollAuthorization(t *testing.T) {
	for _, change := range []string{"revoke", "rotate_ticket", "close_room"} {
		t.Run(change, func(t *testing.T) {
			ctx := context.Background()
			f, handler, load := newWatermelonV4Fixture(t)
			p := &observedWatermelonPoll{empty: make(chan struct{}, 1)}
			handler.Service.Modules["watermelon"] = observedWatermelonPollModule{handler.Service.Modules["watermelon"], p}
			server := httptest.NewServer(handler)
			t.Cleanup(server.Close)
			t.Cleanup(handler.Close)

			loaded := load("owner", "empty-poll-room")
			conn, _, err := websocket.DefaultDialer.Dial(strings.Replace(server.URL, "http", "ws", 1)+WatermelonSocketPath, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			if err := conn.SetReadDeadline(time.Now().Add(6 * time.Second)); err != nil {
				t.Fatal(err)
			}
			if err := conn.WriteJSON(map[string]any{
				"type": "auth", "requestId": "auth", "hostContract": 2, "sessionId": loaded.ID, "token": loaded.Ticket,
			}); err != nil {
				t.Fatal(err)
			}
			readKind := func(want string) map[string]any {
				t.Helper()
				for {
					var response map[string]any
					if err := conn.ReadJSON(&response); err != nil {
						t.Fatal(err)
					}
					if response["type"] == want {
						return response
					}
					if response["type"] == "error" || response["type"] == "game_event" {
						t.Fatalf("waiting for %s, received %v", want, response)
					}
				}
			}
			waitEmptyAfter := func(previous int64) {
				t.Helper()
				timeout := time.NewTimer(2 * time.Second)
				defer timeout.Stop()
				for p.skipped.Load() <= previous {
					select {
					case <-p.empty:
					case <-timeout.C:
						t.Fatal("missing empty poll")
					}
				}
			}
			readKind("authenticated")
			readKind("state")
			waitEmptyAfter(0)
			if got := p.checks.Load(); got != 0 {
				t.Fatalf("empty stream tick authenticated %d times", got)
			}
			for idx, kind := range []string{"watch_board", "checkpoint_ack"} {
				p.pending.Store(&watermelonPollOutput{event: gamecontract.StreamEvent{Payload: json.RawMessage(`{"kind":"` + kind + `"}`)}})
				message := readKind("game_event")
				if message["payload"].(map[string]any)["kind"] != kind || p.checks.Load() != int64(idx+1) {
					t.Fatalf("missing fresh authorization before %s: %v", kind, message)
				}
				waitEmptyAfter(p.skipped.Load())
			}
			before := make(chan error, 1)
			p.pending.Store(&watermelonPollOutput{
				event: gamecontract.StreamEvent{Payload: json.RawMessage(`{"kind":"checkpoint_ack"}`)},
				before: func() {
					switch change {
					case "revoke":
						before <- f.store.Revoke(ctx, loaded.ID, loaded.Ticket)
					case "rotate_ticket":
						_, err := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
						before <- err
					case "close_room":
						request := RoomControlRequest{GameID: "20000003", RoomID: "empty-poll-room", Reason: "host_ended"}
						raw, _ := json.Marshal(request)
						_, err := f.service.CloseRoom(ctx, "10000001", "close-empty-poll", raw, request)
						before <- err
					}
				},
			})
			readKind("error")
			if err := <-before; err != nil {
				t.Fatal(err)
			}
			if p.checks.Load() != 3 {
				t.Fatal("pending output did not check the latest authorization")
			}
		})
	}
}
