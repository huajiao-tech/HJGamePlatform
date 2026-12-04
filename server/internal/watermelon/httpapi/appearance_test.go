package httpapi

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAppearanceHasNoHTTPRoutes(t *testing.T) {
	handler := (&Server{}).Handler()
	for _, path := range []string{"/watermelon/v1/skins", "/watermelon/v1/skins/garden/2/manifest.json", "/watermelon/v1/skins/garden/2/fruit-0.png"} {
		for _, method := range []string{http.MethodGet, http.MethodHead} {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequest(method, path, nil))
			if response.Code != http.StatusNotFound {
				t.Fatalf("%s %s: got %d", method, path, response.Code)
			}
		}
	}
}
