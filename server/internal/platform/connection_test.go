package platform

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWSSEndpoint(t *testing.T) {
	for _, endpoint := range []string{"wss://game.example/billiards/v2/ws", "wss://other.example:443/custom/path"} {
		if !ValidWSSEndpoint(endpoint) {
			t.Fatal(endpoint)
		}
	}
	for _, endpoint := range []string{"ws://game.example/v2/ws", "wss://user@game.example/ws", "wss://game.example/ws?token=x", "wss://game.example/ws#x", "wss://game.example:99999/ws", "wss://game.example:0/ws", "wss://game.example"} {
		if ValidWSSEndpoint(endpoint) {
			t.Fatal(endpoint)
		}
	}
}

func TestPublicConnectionConfiguration(t *testing.T) {
	const endpoint = "wss://billiards.example/billiards/v2/ws"
	service := &Service{WSSEndpoints: map[string]string{"billiards": endpoint}}
	h := &HTTPServer{Service: service, httpSlots: make(chan struct{}, 64)}
	request := httptest.NewRequest(http.MethodPost, "/v2/sdk/session/connection", strings.NewReader(`{"game":"billiards"}`))
	request.Host = "untrusted-request-host.example"
	response := httptest.NewRecorder()
	h.ServeHTTP(response, request)
	var result struct {
		Code int                `json:"ret_code"`
		Data ConnectionResponse `json:"data"`
	}
	if json.Unmarshal(response.Body.Bytes(), &result) != nil || response.Code != 200 || result.Code != 0 || result.Data.WSSEndpoint != endpoint {
		t.Fatal("public lookup requires credentials or inferred host", response.Body.String())
	}
	if _, err := service.Connection("gomoku"); err != Unsupported {
		t.Fatal("unconfigured game accepted", err)
	}
	service.WSSEndpoints = nil
	if _, err := service.Connection("billiards"); err != Unsupported {
		t.Fatal("missing configuration did not fail", err)
	}
}

func TestPublicConnectionConfigurationForMultipleGames(t *testing.T) {
	endpoints := map[string]string{
		"billiards":   "wss://billiards.example/billiards/v2/ws",
		"watermelon":  "wss://watermelon.example/watermelon/v2/ws",
		"future-game": "wss://future.example:443/custom/ws",
	}
	h := &HTTPServer{Service: &Service{WSSEndpoints: endpoints}, httpSlots: make(chan struct{}, 64)}
	for game, endpoint := range endpoints {
		t.Run(game, func(t *testing.T) {
			response := httptest.NewRecorder()
			h.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v2/sdk/session/connection", strings.NewReader(`{"game":"`+game+`"}`)))
			var result struct {
				Code int                `json:"ret_code"`
				Data ConnectionResponse `json:"data"`
			}
			if json.Unmarshal(response.Body.Bytes(), &result) != nil || response.Code != http.StatusOK || result.Code != 0 || result.Data.WSSEndpoint != endpoint {
				t.Fatal("configured game endpoint was not returned", response.Body.String())
			}
		})
	}
	for _, game := range []string{"", "../billiards", "billiards?token=x", strings.Repeat("a", 129)} {
		if _, err := h.Service.Connection(game); err != Invalid {
			t.Fatalf("invalid game %q: %v", game, err)
		}
	}
	for _, endpoint := range []string{"", "ws://watermelon.example/ws", "wss://watermelon.example/ws?token=x"} {
		h.Service.WSSEndpoints["watermelon"] = endpoint
		if _, err := h.Service.Connection("watermelon"); err != Unsupported {
			t.Fatalf("invalid configured endpoint %q: %v", endpoint, err)
		}
	}
}

func TestPublicConnectionConfigurationWithGameServiceStopped(t *testing.T) {
	game := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("discovery contacted the game service")
	}))
	endpoint := strings.Replace(game.URL, "https://", "wss://", 1) + "/billiards/v2/ws"
	game.Close()
	h := &HTTPServer{Service: &Service{WSSEndpoints: map[string]string{"billiards": endpoint}}, httpSlots: make(chan struct{}, 64)}
	response := httptest.NewRecorder()
	h.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v2/sdk/session/connection", strings.NewReader(`{"game":"billiards"}`)))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), endpoint) {
		t.Fatal("stopped game service prevented discovery", response.Body.String())
	}
}

func TestBilliardsRoleOnlyExposesSplitSocket(t *testing.T) {
	h := &HTTPServer{Role: "billiards", Service: &Service{}, httpSlots: make(chan struct{}, 64)}
	if !h.isWebSocket("/billiards/v2/ws") || h.isWebSocket("/v2/ws") {
		t.Fatal("billiards role accepted shared WebSocket")
	}
	for _, path := range []string{"/v2/sdk/session", "/v2/server/room_info", "/v2/sdk/session/connection"} {
		response := httptest.NewRecorder()
		h.ServeHTTP(response, httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}")))
		if response.Code != http.StatusBadRequest {
			t.Fatalf("%s: %d", path, response.Code)
		}
	}
	unified := &HTTPServer{}
	if !unified.isWebSocket("/v2/ws") || unified.isWebSocket("/billiards/v2/ws") {
		t.Fatal("unified role route changed")
	}
}
