package demo

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	webassets "example.com/game-platform-demo/web"
)

type staticFiles struct {
	root    *os.Root
	allowed map[string]string
	mapping []byte
	wss     string
}

func NewFiles(directory, platformOrigin string) (http.Handler, error) {
	origin, e := parseHTTPSOrigin(platformOrigin)
	if e != nil {
		return nil, e
	}
	releases, e := ValidateReleases(directory)
	if e != nil {
		return nil, e
	}
	root, e := os.OpenRoot(directory)
	if e != nil {
		return nil, e
	}
	mapping, _ := json.Marshal(releases)
	h := &staticFiles{root: root, allowed: map[string]string{}, mapping: mapping, wss: "wss://" + origin.Host}
	for _, release := range releases {
		prefix := "releases/" + release.ID + "/"
		raw, e := os.ReadFile(filepath.Join(directory, filepath.FromSlash(prefix+"manifest.json")))
		if e != nil {
			root.Close()
			return nil, e
		}
		var manifest WebManifest
		if e = json.Unmarshal(raw, &manifest); e != nil {
			root.Close()
			return nil, e
		}
		for name := range manifest.Files {
			h.allowed["/demo/web/"+prefix+name] = prefix + name
		}
		for _, name := range []string{"manifest.json", "game.zip"} {
			h.allowed["/demo/web/"+prefix+name] = prefix + name
		}
	}
	return h, nil
}
func (h *staticFiles) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" && r.Method != "HEAD" {
		w.WriteHeader(405)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; connect-src 'self' "+h.wss+"; img-src 'self' data: blob: https:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; object-src 'none'; base-uri 'self'")
	if r.URL.Path == "/demo/web/web-releases.json" {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		http.ServeContent(w, r, "web-releases.json", time.Time{}, bytes.NewReader(h.mapping))
		return
	}
	if name, ok := h.allowed[r.URL.Path]; ok {
		// Cocos 3.8.8's generated polyfills and engine compile functions at
		// runtime. Admit eval only for the checksum-pinned game document;
		// the parent Demo UI retains its stricter script policy.
		w.Header().Set("Content-Security-Policy", strings.Replace(w.Header().Get("Content-Security-Policy"), "'wasm-unsafe-eval'", "'wasm-unsafe-eval' 'unsafe-eval'", 1))
		f, e := h.root.Open(name)
		if e != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		info, e := f.Stat()
		if e != nil || !info.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		if strings.HasSuffix(name, ".wasm") {
			w.Header().Set("Content-Type", "application/wasm")
		} else if kind := mime.TypeByExtension(filepath.Ext(name)); kind != "" {
			w.Header().Set("Content-Type", kind)
		}
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeContent(w, r, name, info.ModTime(), f)
		return
	}
	ui := map[string]string{"/demo/": "ui/index.html", "/demo/ui/app.js": "ui/app.js", "/demo/ui/directory.js": "ui/directory.js", "/demo/ui/style.css": "ui/style.css", "/demo/ui/platform-client.js": "platform-client.js", "/demo/ui/adapters/billiards.js": "adapters/billiards.js", "/demo/ui/adapters/runtime.js": "adapters/runtime.js"}
	if name, ok := ui[r.URL.Path]; ok {
		raw, e := fs.ReadFile(webassets.Assets, name)
		if e == nil {
			w.Header().Set("Cache-Control", "no-store")
			if kind := mime.TypeByExtension(filepath.Ext(name)); kind != "" {
				w.Header().Set("Content-Type", kind)
			}
			http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(raw))
			return
		}
	}
	http.NotFound(w, r)
}
