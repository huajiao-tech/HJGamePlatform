package platform

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDeploymentHealthDoesNotMaskReadinessFailure(t *testing.T) {
	h := &HTTPServer{Health: func() any { return map[string]any{"service": "game-platform-server", "release_id": "fixture-v2"} }}
	h.Ready = func(context.Context) error { return errors.New("private database details") }
	for _, path := range []string{"/readyz", "/v2/readyz"} {
		r := httptest.NewRecorder()
		h.ServeHTTP(r, httptest.NewRequest("GET", path, nil))
		if r.Code != http.StatusServiceUnavailable || r.Body.String() != "not ready\n" {
			t.Fatal("failed readiness exposed details or returned success")
		}
	}
	for _, path := range []string{"/healthz", "/v2/healthz"} {
		r := httptest.NewRecorder()
		h.ServeHTTP(r, httptest.NewRequest("GET", path, nil))
		if r.Code != http.StatusOK {
			t.Fatal("liveness coupled to unavailable dependencies")
		}
	}
	h.Ready = func(context.Context) error { return nil }
	for _, path := range []string{"/readyz", "/v2/readyz"} {
		r := httptest.NewRecorder()
		h.ServeHTTP(r, httptest.NewRequest("GET", path, nil))
		if r.Code != http.StatusOK {
			t.Fatal("ready service rejected")
		}
	}
}
