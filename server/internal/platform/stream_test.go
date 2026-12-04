package platform

import (
	"billiards.local/server/internal/gamecontract"
	"context"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type streamTestModule struct {
	gamecontract.Module
	opened chan *streamTestPeer
}

func (m *streamTestModule) NewStream(_ gamecontract.Access, _ string) (gamecontract.Stream, error) {
	p := &streamTestPeer{}
	m.opened <- p
	return p, nil
}

type streamTestPeer struct {
	pending *gamecontract.StreamEvent
	sent    atomic.Int64
	closed  atomic.Bool
}

func (p *streamTestPeer) Message(_ context.Context, v gamecontract.Access, raw json.RawMessage) error {
	var q struct {
		Kind string `json:"kind"`
	}
	if Decode(raw, &q) != nil || q.Kind != "watch_player" {
		return Invalid
	}
	data, _ := json.Marshal(map[string]any{"kind": "watch_state", "userId": v.UID})
	p.pending = &gamecontract.StreamEvent{Payload: data}
	return nil
}
func (p *streamTestPeer) Next(context.Context, gamecontract.Access, time.Time) (*gamecontract.StreamEvent, error) {
	return p.pending, nil
}
func (p *streamTestPeer) Sent(e *gamecontract.StreamEvent) {
	if e == p.pending {
		p.pending = nil
	}
	p.sent.Add(1)
}
func (p *streamTestPeer) Reset() {}
func (p *streamTestPeer) Close() { p.closed.Store(true) }

func TestControlSQLModuleStreamIsScopedAndReleased(t *testing.T) {
	f := newControlFixture(t)
	m := &streamTestModule{Module: f.service.Modules["billiards"], opened: make(chan *streamTestPeer, 1)}
	f.service.Modules["billiards"] = m
	loaded := f.load("10000001", "alice", "stream-room")
	c, _, err := websocket.DefaultDialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v2/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	if err = c.WriteJSON(map[string]any{"type": "auth", "requestId": "auth", "hostContract": 2, "sessionId": loaded.ID, "token": loaded.Ticket}); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"authenticated", "state"} {
		var response map[string]any
		if err = c.ReadJSON(&response); err != nil || response["type"] != kind {
			t.Fatal("initial message", response, err)
		}
	}
	peer := <-m.opened
	request := map[string]any{"type": "game_message", "requestId": "wrong-room", "hostContract": 2, "roomId": "other-room", "payload": map[string]any{"kind": "watch_player"}}
	if err = c.WriteJSON(request); err != nil {
		t.Fatal(err)
	}
	var response map[string]any
	if err = c.ReadJSON(&response); err != nil || response["type"] != "error" {
		t.Fatal("cross-room message accepted", response, err)
	}
	request["requestId"], request["roomId"] = "watch-1", "stream-room"
	if err = c.WriteJSON(request); err != nil {
		t.Fatal(err)
	}
	if err = c.ReadJSON(&response); err != nil || response["type"] != "game_event" || response["roomId"] != "stream-room" || response["serverTimeMs"] != float64(f.now().UnixMilli()) {
		t.Fatal("stream event", response, err)
	}
	if response["payload"].(map[string]any)["userId"] != "alice" {
		t.Fatal("untrusted stream identity")
	}
	if _, err = f.close("10000001", "stream-room", "close-stream"); err != nil {
		t.Fatal(err)
	}
	if err = c.ReadJSON(&response); err != nil || response["type"] != "error" || response["code"] != "game_closed" {
		t.Fatal("closed stream retains permission", response, err)
	}
	c.Close()
	until := time.Now().Add(time.Second)
	for !peer.closed.Load() && time.Now().Before(until) {
		time.Sleep(time.Millisecond)
	}
	if !peer.closed.Load() || peer.sent.Load() != 1 {
		t.Fatal("stream release/send cursor", peer.closed.Load(), peer.sent.Load())
	}
}

func TestControlSQLStreamPayloadRejectedByLegacyEnvelope(t *testing.T) {
	f := newControlFixture(t)
	loaded := f.load("10000001", "alice", "legacy-stream-room")
	c, _, err := websocket.DefaultDialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v2/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	auth := map[string]any{"type": "auth", "requestId": "auth", "hostContract": 2, "sessionId": loaded.ID, "token": loaded.Ticket, "payload": map[string]any{"kind": "watch_player"}}
	if err = c.WriteJSON(auth); err != nil {
		t.Fatal(err)
	}
	var response map[string]any
	if err = c.ReadJSON(&response); err != nil || response["type"] != "error" || response["code"] != "invalid_request" {
		t.Fatal("auth accepted extension payload", response, err)
	}
	delete(auth, "payload")
	if err = c.WriteJSON(auth); err != nil {
		t.Fatal(err)
	}
	for _, kind := range []string{"authenticated", "state"} {
		if err = c.ReadJSON(&response); err != nil || response["type"] != kind {
			t.Fatal(response, err)
		}
	}
	if err = c.WriteJSON(map[string]any{"type": "sync", "requestId": "sync", "hostContract": 2, "roomId": "legacy-stream-room", "payload": map[string]any{"kind": "watch_player"}}); err != nil {
		t.Fatal(err)
	}
	if err = c.ReadJSON(&response); err != nil || response["type"] != "error" || response["code"] != "invalid_request" {
		t.Fatal("sync accepted extension payload", response, err)
	}
}
