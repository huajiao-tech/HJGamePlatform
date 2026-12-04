package demo

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStaticReleasePathsMimeAndNoFallback(t *testing.T) {
	source := t.TempDir()
	root := t.TempDir()
	os.WriteFile(filepath.Join(source, "index.html"), []byte("game"), 0644)
	os.WriteFile(filepath.Join(source, "billiards-core.wasm"), []byte("\x00asm"), 0644)
	r, e := BuildRelease(source, root, strings.Repeat("a", 40), demoOrigin)
	if e != nil {
		t.Fatal(e)
	}
	if _, err := NewFiles(root, demoOrigin+"/unexpected"); err == nil {
		t.Fatal("invalid WebSocket origin accepted")
	}
	files, e := NewFiles(root, "https://gateway.example.com:9443")
	if e != nil {
		t.Fatal(e)
	}
	w := perform(files, http.MethodGet, r.Entry, "")
	if w.Code != 200 || w.Body.String() != "game" || !strings.Contains(w.Header().Get("Content-Security-Policy"), "'unsafe-eval'") {
		t.Fatal(w.Code, w.Body)
	}
	if !strings.Contains(w.Header().Get("Content-Security-Policy"), "connect-src 'self' wss://gateway.example.com:9443;") {
		t.Fatal("CSP does not use the configured WebSocket origin")
	}
	w = perform(files, http.MethodGet, strings.TrimSuffix(r.Entry, "index.html")+"billiards-core.wasm", "")
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/wasm" {
		t.Fatal(w.Code, w.Header())
	}
	for _, p := range []string{"/demo/web/releases/unknown/index.html", "/demo/web/releases/" + r.ID + "/", "/demo/web/../go.mod", "/demox", "/demo/web/releases/" + r.ID + "/private"} {
		if got := perform(files, http.MethodGet, p, ""); got.Code != 404 {
			t.Fatal("unknown path served or redirected", p, got.Code)
		}
	}
	w = perform(files, http.MethodGet, "/demo/", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "创建房间") || strings.Contains(w.Header().Get("Content-Security-Policy"), "'unsafe-eval'") {
		t.Fatal("Demo UI not embedded", w.Code)
	}
}
