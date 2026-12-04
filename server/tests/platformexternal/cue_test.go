//go:build legacy_platform_schema

package platformexternal

import (
	"billiards.local/server/internal/cue"
	"billiards.local/server/internal/room"
	"encoding/json"
	"github.com/gorilla/websocket"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestExternalV2Cue(t *testing.T) {
	h := newHarness(t)
	id := "cue-" + uuid()
	a := h.connect(t, h.load(t, "a", "用户甲", id, "1001"))
	b := h.connect(t, h.load(t, "a", "用户乙", id, "1001"))
	v := h.connect(t, h.load(t, "a", "旁观者", id, "1001"))
	a.command(t, "join", nil)
	b.command(t, "join", nil)
	yes := true
	a.command(t, "ready", &yes)
	b.command(t, "ready", &yes)
	a.command(t, "start", nil)
	a.sync(t)
	b.sync(t)
	v.sync(t)
	if a.state.Phase != room.Aiming || a.state.Snapshot == nil {
		t.Fatal("aim missing")
	}
	// Complete mode is shared by first authentication and room snapshots.
	if a.state.Versions.SimulationId == "" {
		t.Fatal("simulation identity missing")
	}
	actor := a
	if a.state.Snapshot.Rules.Turn == 1 {
		actor = b
	}
	q := cue.Input{MatchID: actor.state.MatchID, Revision: actor.state.Revision, TurnID: actor.state.TurnID, Seq: 1, DX: 1, Pullback: .25, Visible: true}
	actor.send(t, map[string]any{"type": "cue_pose", "requestId": uuid(), "roomId": id, "cue": q})
	message := v.until(t, "cue_pose", "")
	var pose cue.Pose
	if json.Unmarshal(message["cue"], &pose) != nil || pose.UserID != actor.session.User.UID || pose.Pullback != .25 || !pose.Visible {
		t.Fatal("cue identity or presentation mismatch")
	}
	// Cue does not alter the authoritative revision or create an ACK dependency.
	previous := v.state.Revision
	v.sync(t)
	if v.state.Revision != previous {
		t.Fatal("cue changed room")
	}
	q.Seq = 2
	q.Visible = false
	actor.send(t, map[string]any{"type": "cue_pose", "requestId": uuid(), "roomId": id, "cue": q})
	for {
		m := v.until(t, "cue_pose", "")
		if json.Unmarshal(m["cue"], &pose) != nil {
			t.Fatal("cue decode")
		}
		if !pose.Visible {
			break
		}
	}
	h.closeGame(t, "a", "1001", id, uuid())
	dialer := websocket.Dialer{TLSClientConfig: h.tls}
	c, _, err := dialer.Dial(strings.Replace(h.f.PlatformURL, "https:", "wss:", 1)+"/v2/ws", http.Header{"Origin": []string{h.f.PlatformURL}})
	if err != nil {
		t.Fatal("closed room dial")
	}
	defer c.Close()
	request := uuid()
	if c.WriteJSON(map[string]any{"type": "auth", "requestId": request, "hostContract": 2, "sessionId": actor.session.ID, "token": actor.session.Ticket}) != nil {
		t.Fatal("closed auth send")
	}
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	var denied struct{ Type, Code, RequestID string }
	if c.ReadJSON(&denied) != nil || denied.Type != "error" || denied.RequestID != request || denied.Code != "game_closed" {
		t.Fatalf("closed session authorization: type=%s code=%s", denied.Type, denied.Code)
	}
}
