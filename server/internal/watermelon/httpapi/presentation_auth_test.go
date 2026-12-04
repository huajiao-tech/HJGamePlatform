package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
	"github.com/gorilla/websocket"
)

// This boundary fixture has no room or physics computation. Real Node/MySQL
// lifecycle tests separately verify the same handshake with gameplay messages.
type handshakeComputer struct{}

func (handshakeComputer) CoreID() string   { return strings.Repeat("a", 64) }
func (handshakeComputer) Identity() string { return strings.Repeat("b", 64) }
func (handshakeComputer) Compute(context.Context, *game.Simulation, uint32, int64, *game.Action) (*game.ComputeResult, error) {
	return nil, errors.New("unexpected handshake computation")
}

func TestPresentationVersionHandshakeFence(t *testing.T) {
	api := &Server{Game: game.New(game.NewMemoryStore(), handshakeComputer{}), Signer: Signer{Key: []byte(strings.Repeat("x", 32))}}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	cases := []struct {
		name      string
		present   bool
		value     any
		wrongCore bool
	}{
		{name: "missing"},
		{name: "null", present: true, value: nil},
		{name: "zero", present: true, value: 0},
		{name: "negative", present: true, value: -1},
		{name: "previous-presentation", present: true, value: 2},
		{name: "future", present: true, value: 4},
		{name: "string", present: true, value: "3"},
		{name: "fraction", present: true, value: json.RawMessage("3.5")},
		{name: "non-integer-token", present: true, value: json.RawMessage("3.0")},
		{name: "boolean", present: true, value: true},
		{name: "object", present: true, value: map[string]any{}},
		{name: "wrong-core", present: true, value: 3, wrongCore: true},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c, _, err := websocket.DefaultDialer.Dial(strings.Replace(server.URL, "http:", "ws:", 1)+"/watermelon/v1/ws", nil)
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
			user := fmt.Sprintf("handshake-%d", i)
			token, err := api.Signer.Issue(user, user)
			if err != nil {
				t.Fatal(err)
			}
			requestID := 0
			exchange := func(q map[string]any, wantType, wantCode string) {
				t.Helper()
				requestID++
				q["requestId"] = fmt.Sprintf("request-%d", requestID)
				if err := c.WriteJSON(q); err != nil {
					t.Fatal(err)
				}
				var m struct {
					Type string `json:"type"`
					ID   string `json:"requestId"`
					Data struct {
						Code                string `json:"code"`
						PresentationVersion int    `json:"presentationVersion"`
						CoreID              string `json:"coreId"`
						User                string `json:"userId"`
					} `json:"data"`
				}
				if err := c.ReadJSON(&m); err != nil {
					t.Fatal(err)
				}
				if m.Type != wantType || m.ID != q["requestId"] || m.Data.Code != wantCode {
					t.Fatalf("wrong handshake outcome: %+v", m)
				}
				if wantType == "authenticated" && (m.Data.PresentationVersion != 3 || m.Data.CoreID != api.Game.Computer.CoreID() || m.Data.User != user) {
					t.Fatalf("handshake lost version/core/identity fence: %+v", m)
				}
			}
			invalid := map[string]any{"type": "auth", "token": token, "coreId": api.Game.Computer.CoreID()}
			if tc.present {
				invalid["presentationVersion"] = tc.value
			}
			if tc.wrongCore {
				invalid["coreId"] = strings.Repeat("c", 64)
			}
			exchange(invalid, "error", "authentication_or_core_mismatch")
			exchange(map[string]any{"type": "heartbeat"}, "error", "unauthorized")
			valid := map[string]any{"type": "auth", "token": token, "coreId": api.Game.Computer.CoreID(), "presentationVersion": 3}
			exchange(valid, "authenticated", "")
			// A token refresh must carry the same presentation fence; the existing
			// authenticated identity remains intact after rejecting an invalid refresh.
			exchange(invalid, "error", "authentication_or_core_mismatch")
			exchange(valid, "authenticated", "")
		})
	}
}
