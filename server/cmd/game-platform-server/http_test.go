package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRetiredRoutesNeverReachV2(t *testing.T) {
	current := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusAccepted)
	})
	handler := publicHTTPHandler(current)
	for _, path := range []string{
		"/ws", "/session/token", "/internal/game/activate", "/internal/game/close",
		"/healthz", "/readyz", "/v2/games/watermelon/skins",
		"/v2/games/watermelon/skins/garden/2/manifest.json",
	} {
		for _, method := range []string{http.MethodGet, http.MethodHead, http.MethodPost, http.MethodOptions} {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequest(method, path, nil))
			if response.Code != http.StatusNotFound {
				t.Fatalf("%s %s: %d", method, path, response.Code)
			}
		}
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v2/healthz", nil))
	if response.Code != http.StatusAccepted {
		t.Fatal("V2 route did not reach V2 handler", response.Code)
	}
}
