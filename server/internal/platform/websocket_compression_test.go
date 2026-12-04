package platform

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"net"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// Observe server frame headers below the client's decompressor. Keep all
// payloads in this private fixture; failure output never includes tickets.
type capturedWebsocketConn struct {
	net.Conn
	read bytes.Buffer
}

func (c *capturedWebsocketConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	c.read.Write(p[:n])
	return n, err
}

func serverTextCompression(t *testing.T, raw []byte) []bool {
	t.Helper()
	var compressed []bool
	for len(raw) >= 2 {
		header, n := 2, uint64(raw[1]&127)
		if raw[1]&128 != 0 {
			t.Fatal("server frame is masked")
		}
		switch n {
		case 126:
			if len(raw) < 4 {
				return compressed
			}
			header, n = 4, uint64(binary.BigEndian.Uint16(raw[2:4]))
		case 127:
			if len(raw) < 10 {
				return compressed
			}
			header, n = 10, binary.BigEndian.Uint64(raw[2:10])
		}
		if n > uint64(len(raw)-header) {
			return compressed
		}
		if raw[0]&15 == websocket.TextMessage {
			compressed = append(compressed, raw[0]&64 != 0)
		}
		raw = raw[header+int(n):]
	}
	return compressed
}

func TestControlSQLWatermelonWebsocketCompression(t *testing.T) {
	for _, test := range []struct {
		name, module string
		offer        bool
	}{
		{"watermelon-plain", "watermelon", false},
		{"watermelon-deflate", "watermelon", true},
		{"billiards-deflate", "billiards", true},
	} {
		t.Run(test.name, func(t *testing.T) {
			f, _, load := watermelonFixture(t)
			var loaded SessionResponse
			if test.module == "billiards" {
				loaded = f.load("10000001", "owner", "billiards-compression")
			} else {
				loaded = load("owner", test.name)
			}
			var wire *capturedWebsocketConn
			dialer := websocket.Dialer{EnableCompression: test.offer, HandshakeTimeout: 3 * time.Second,
				NetDialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
					c, err := (&net.Dialer{}).DialContext(ctx, network, address)
					if err != nil {
						return nil, err
					}
					wire = &capturedWebsocketConn{Conn: c}
					return wire, nil
				}}
			c, response, err := dialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v2/ws", nil)
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			if strings.Contains(response.Header.Get("Sec-WebSocket-Extensions"), "permessage-deflate") != test.offer {
				t.Fatal("compression negotiation did not respect the client offer")
			}
			wire.read.Reset() // Discard the HTTP upgrade, before any application writes.
			c.SetReadDeadline(time.Now().Add(5 * time.Second))
			if err = c.WriteJSON(map[string]any{"type": "auth", "hostContract": 2, "requestId": "auth-compression", "sessionId": loaded.ID, "token": loaded.Ticket}); err != nil {
				t.Fatal(err)
			}
			var state struct {
				Type  string          `json:"type"`
				State json.RawMessage `json:"state"`
				Match string          `json:"matchId"`
			}
			for _, kind := range []string{"authenticated", "state"} {
				if err = c.ReadJSON(&state); err != nil || state.Type != kind {
					t.Fatal("initial message", state.Type, err)
				}
			}
			flags := serverTextCompression(t, wire.read.Bytes())
			want := test.offer && test.module == "watermelon"
			if len(flags) < 2 || flags[0] || flags[1] != want {
				t.Fatal("authentication must stay plain; only negotiated watermelon state is compressed", flags)
			}
			// The JSON returned over the compressed or plain wire must equal the
			// authoritative public/private projection, without changing its fields.
			snapshot, err := f.handler.externalState(context.Background(), f.authenticated(loaded))
			if err != nil {
				t.Fatal(err)
			}
			var got, expected any
			if json.Unmarshal(state.State, &got) != nil || json.Unmarshal(snapshot.State, &expected) != nil || !reflect.DeepEqual(got, expected) {
				t.Fatal("wire compression changed the authoritative projection")
			}
			if test.module == "watermelon" {
				command := map[string]any{"kind": "ready", "operationId": "op-compression-ready", "roomId": test.name, "matchId": state.Match, "ready": true}
				if err = c.WriteJSON(map[string]any{"type": "command", "hostContract": 2, "requestId": "op-compression-ready", "command": command}); err != nil {
					t.Fatal(err)
				}
				kinds := []string{"authenticated", "state"}
				for {
					var message struct {
						Type string `json:"type"`
						Ack  struct {
							Operation string `json:"operationId"`
						} `json:"ack"`
					}
					if err = c.ReadJSON(&message); err != nil {
						t.Fatal(err)
					}
					kinds = append(kinds, message.Type)
					if message.Type == "ack" {
						if message.Ack.Operation != "op-compression-ready" {
							t.Fatal("operation receipt changed")
						}
						break
					}
				}
				flags = serverTextCompression(t, wire.read.Bytes())
				if len(flags) < len(kinds) {
					t.Fatal("missing complete receipt frame")
				}
				for i, kind := range kinds {
					if flags[i] != (want && (kind == "state" || kind == "game_event")) {
						t.Fatal("unexpected compressed message kind", kind)
					}
				}
			}
		})
	}
}
