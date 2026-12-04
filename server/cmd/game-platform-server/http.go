package main

import "net/http"

// Keep retired endpoints out of the V2 handler even when reached directly.
func publicHTTPHandler(current http.Handler) http.Handler {
	mux := http.NewServeMux()
	for _, path := range []string{
		"/ws", "/session/token", "/internal/game/activate", "/internal/game/close",
		"/healthz", "/readyz", "/v2/games/watermelon/skins",
		"/v2/games/watermelon/skins/",
	} {
		mux.Handle(path, http.NotFoundHandler())
	}
	mux.Handle("/", current)
	return mux
}
