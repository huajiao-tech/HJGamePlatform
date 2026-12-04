package platform

import (
	"bytes"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"billiards.local/server/internal/diaglog"
	"github.com/gorilla/websocket"
)

type websocketEventBuffer struct {
	sync.Mutex
	bytes.Buffer
}

func (b *websocketEventBuffer) Write(p []byte) (int, error) {
	b.Lock()
	defer b.Unlock()
	return b.Buffer.Write(p)
}
func (b *websocketEventBuffer) events() []diaglog.Event {
	b.Lock()
	defer b.Unlock()
	var events []diaglog.Event
	for _, line := range bytes.Split(b.Bytes(), []byte{'\n'}) {
		var e diaglog.Event
		if json.Unmarshal(line, &e) == nil {
			events = append(events, e)
		}
	}
	return events
}

// A command must be traceable from the authenticated connection to the ACK
// writer's completion, without exposing credentials or command payloads.
func TestControlSQLWatermelonAckDiagnostics(t *testing.T) {
	f, _, load := watermelonFixture(t)
	var output websocketEventBuffer
	f.service.Log = diaglog.New("platform", "test", "fixture", "owned", &output)
	loaded := load("owner", "ack-diagnostics")
	c, _, err := websocket.DefaultDialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v2/ws", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	if err = c.WriteJSON(map[string]any{"type": "auth", "hostContract": 2, "requestId": "auth-diagnostic", "sessionId": loaded.ID, "token": loaded.Ticket}); err != nil {
		t.Fatal(err)
	}
	var first map[string]any
	for _, kind := range []string{"authenticated", "state"} {
		if err = c.ReadJSON(&first); err != nil || first["type"] != kind {
			t.Fatal(first, err)
		}
	}
	match := first["matchId"]
	command := map[string]any{"kind": "ready", "operationId": "op-diagnostic-ready", "roomId": "ack-diagnostics", "matchId": match, "ready": true}
	if err = c.WriteJSON(map[string]any{"type": "command", "hostContract": 2, "requestId": "op-diagnostic-ready", "command": command}); err != nil {
		t.Fatal(err)
	}
	var reply map[string]any
	for {
		if err = c.ReadJSON(&reply); err != nil {
			t.Fatal(err)
		}
		if reply["type"] == "ack" {
			break
		}
	}
	if reply["ack"].(map[string]any)["operationId"] != "op-diagnostic-ready" {
		t.Fatal(reply)
	}
	var linked []diaglog.Event
	until := time.Now().Add(time.Second)
	for time.Now().Before(until) {
		linked = nil
		for _, e := range output.events() {
			if e.OperationID == "op-diagnostic-ready" {
				linked = append(linked, e)
			}
		}
		if len(linked) >= 3 {
			break
		}
		time.Sleep(time.Millisecond)
	}
	if len(linked) != 3 {
		t.Fatalf("missing received/result/ACK-write correlation: %+v", linked)
	}
	for i, want := range []string{"command_received", "command_result", "ack_write_result"} {
		e := linked[i]
		if e.Event != want || e.ConnectionID == "" || e.ConnectionID != linked[0].ConnectionID || e.AppID != "10000001" || e.GameID != "20000003" || e.GameRoomID != "ack-diagnostics" || e.ActorUserID != "owner" || e.RequestID != "op-diagnostic-ready" {
			t.Fatalf("stage %d: %+v", i, e)
		}
	}
	if linked[1].Outcome != "accepted" || linked[2].Outcome != "written" {
		t.Fatal(linked)
	}
	output.Lock()
	leaked := bytes.Contains(output.Bytes(), []byte(loaded.Ticket))
	output.Unlock()
	if leaked {
		t.Fatal("credential in diagnostic output")
	}
	// Rejected gameplay in a waiting room must be identifiable, with no
	// misleading ACK-written event for that operation.
	command = map[string]any{"kind": "drop", "operationId": "op-diagnostic-rejected", "roomId": "ack-diagnostics", "matchId": match, "x": 200}
	if err = c.WriteJSON(map[string]any{"type": "command", "hostContract": 2, "requestId": "op-diagnostic-rejected", "command": command}); err != nil {
		t.Fatal(err)
	}
	for {
		if err = c.ReadJSON(&reply); err != nil {
			t.Fatal(err)
		}
		if reply["type"] == "error" && reply["requestId"] == "op-diagnostic-rejected" {
			break
		}
	}
	var rejected []diaglog.Event
	for _, event := range output.events() {
		if event.OperationID == "op-diagnostic-rejected" {
			rejected = append(rejected, event)
		}
	}
	if len(rejected) != 2 || rejected[1].Event != "command_result" || rejected[1].Outcome != "rejected" || rejected[1].ErrorCode != "invalid_drop" {
		t.Fatal("rejection lost or falsely acknowledged", rejected)
	}
	if err = c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, ""), time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	until = time.Now().Add(3 * time.Second)
	for time.Now().Before(until) {
		for _, event := range output.events() {
			if event.Event == "platform_websocket" && event.Stage == "closed" && event.ConnectionID == linked[0].ConnectionID {
				if event.Outcome != "ok" || event.Reason != "peer_closed" || event.ErrorCode != "" {
					t.Fatal("normal close misreported as a transport failure", event)
				}
				return
			}
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("normal close diagnostic missing")
}
