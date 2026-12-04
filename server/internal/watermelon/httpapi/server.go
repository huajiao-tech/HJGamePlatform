package httpapi

import (
	"billiards.local/server/internal/watermelon/game"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/gorilla/websocket"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type Server struct {
	Game           *game.Service
	Signer         Signer
	Origins        []string
	Ready          func(context.Context) error
	MaxConnections int
	mu             sync.Mutex
	connections    int
}
type request struct {
	Type                string          `json:"type"`
	ID                  string          `json:"requestId"`
	Token               string          `json:"token,omitempty"`
	CoreID              string          `json:"coreId,omitempty"`
	PresentationVersion json.RawMessage `json:"presentationVersion,omitempty"`
	RoomID              string          `json:"roomId,omitempty"`
	Payload             json.RawMessage `json:"payload,omitempty"`
	Command             *game.Command   `json:"command,omitempty"`
}

func decode(data []byte, target any) error {
	if !utf8.Valid(data) {
		return errors.New("invalid_request")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil || decoder.Decode(new(any)) != io.EOF {
		return errors.New("invalid_request")
	}
	return nil
}
func (s *Server) origin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	for _, allowed := range s.Origins {
		if origin == allowed {
			return true
		}
	}
	return false
}
func loopback(address string) bool {
	host, _, err := net.SplitHostPort(address)
	ip := net.ParseIP(host)
	return err == nil && ip != nil && ip.IsLoopback()
}
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"service": "watermelon", "coreId": s.Game.Computer.CoreID(), "simulationId": s.Game.Computer.Identity()})
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		if s.Ready != nil && s.Ready(r.Context()) != nil {
			http.Error(w, "unavailable", 503)
			return
		}
		w.WriteHeader(200)
	})
	mux.HandleFunc("POST /watermelon/v1/dev/token", func(w http.ResponseWriter, r *http.Request) {
		if !loopback(r.RemoteAddr) {
			http.Error(w, "loopback_only", 403)
			return
		}
		var q struct {
			User string `json:"userId"`
			Name string `json:"nickname"`
		}
		b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
		if err != nil || decode(b, &q) != nil || !game.ValidID(q.User) || len(q.Name) < 1 || len([]rune(q.Name)) > 24 || strings.IndexFunc(q.Name, func(r rune) bool { return r < 32 }) >= 0 {
			http.Error(w, "invalid_identity", 400)
			return
		}
		token, err := s.Signer.Issue(q.User, q.Name)
		if err != nil {
			http.Error(w, "unavailable", 503)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{"token": token, "expiresAt": s.Signer.now().Add(5 * time.Minute).Unix()})
	})
	mux.HandleFunc("GET /watermelon/v1/ws", s.socket)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.origin(r) {
			http.Error(w, "origin_forbidden", 403)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Add("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method == "OPTIONS" {
			w.WriteHeader(204)
			return
		}
		mux.ServeHTTP(w, r)
	})
}
func (s *Server) socket(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	max := s.MaxConnections
	if max == 0 {
		max = 128
	}
	if s.connections >= max {
		s.mu.Unlock()
		http.Error(w, "capacity", 503)
		return
	}
	s.connections++
	s.mu.Unlock()
	defer func() { s.mu.Lock(); s.connections--; s.mu.Unlock() }()
	upgrader := websocket.Upgrader{CheckOrigin: s.origin, HandshakeTimeout: 5 * time.Second}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	readLimit := int64(8192)
	if s.Game.ClientSimulation {
		readLimit = game.MaxCheckpointBytes + 2048
	}
	conn.SetReadLimit(readLimit)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	incoming := make(chan []byte, 8)
	go func() {
		defer cancel()
		for {
			_, b, e := conn.ReadMessage()
			if e != nil {
				return
			}
			select {
			case incoming <- b:
			case <-ctx.Done():
				return
			}
		}
	}()
	var random [16]byte
	_, _ = rand.Read(random[:])
	session := hex.EncodeToString(random[:])
	var claims Claims
	defer func() {
		if claims.User != "" {
			s.Game.Disconnect(claims.User, session)
		}
	}()
	var boundRoom string
	var lastRoom, lastSelf, lastResult []byte
	var clientCursor, clientRevision uint64
	var clientMatch string
	coreID, version := game.ClientCoreID, "4"
	if !s.Game.ClientSimulation {
		coreID, version = s.Game.Computer.CoreID(), "3"
	}
	presentation := presentationCursor{}
	resetPresentation := true
	send := func(kind string, payload any, id string) error {
		_ = conn.SetWriteDeadline(time.Now().Add(3 * time.Second))
		now := s.Game.Clock().UnixMilli()
		if self, ok := payload.(*game.SelfView); kind == "self_state" && ok {
			payload = presentationAt(self, now)
		}
		return conn.WriteJSON(map[string]any{"type": kind, "protocol": 1, "requestId": id, "serverTimeMs": now, "data": payload})
	}
	code := func(err error) string {
		if err == nil {
			return ""
		}
		switch err.Error() {
		case "checkpoint_required", "invalid_checkpoint", "stale_checkpoint", "action_sequence", "not_found", "conflict", "already_in_room", "invalid_mode", "invalid_request", "stale_match", "not_member", "room_not_joinable", "room_full", "invalid_phase", "not_host_or_phase", "not_ready", "player_count", "invalid_drop", "drop_cooldown", "shaking", "removing", "empty_board", "shake_exhausted", "remove_exhausted", "fruit_not_found", "action_rejected", "recovering", "invalid_command", "session_replaced", "simulation_mismatch", "worker_busy", "worker_unavailable":
			return err.Error()
		}
		slog.Error("request_failed", "service", "watermelon", "code", "storage_or_worker")
		return "temporarily_unavailable"
	}
	flush := func() error {
		r, e := s.Game.ViewRoom(ctx, claims.User, session, boundRoom)
		if errors.Is(e, game.ErrNotFound) {
			if boundRoom != "" {
				boundRoom = ""
				lastRoom = nil
				lastSelf = nil
				presentation = presentationCursor{}
				resetPresentation = true
				return send("room_closed", map[string]bool{"ok": true}, "")
			}
			return nil
		}
		if e != nil {
			return e
		}
		room := r.Public()
		b, _ := json.Marshal(room)
		if !bytes.Equal(b, lastRoom) {
			if e = send("room_state", room, ""); e != nil {
				return e
			}
			lastRoom = b
		}
		if s.Game.ClientSimulation {
			p := r.Player(claims.User)
			if room.Phase != "waiting" && (resetPresentation || clientMatch != r.MatchID || r.Revision != clientRevision) {
				reset := resetPresentation || clientMatch != r.MatchID
				view := r.ClientView(p, clientCursor, reset)
				data := map[string]any{"kind": "self_board", "matchId": r.MatchID, "serverTimeMs": s.Game.Clock().UnixMilli(), "reset": reset, "board": view}
				if err := send("self_board", data, ""); err != nil {
					return err
				}
				clientCursor, clientMatch, resetPresentation = p.ActionSeq, r.MatchID, false
				clientRevision = r.Revision
			}
		} else {
			self := r.Private(claims.User)
			b, _ = json.Marshal(self)
			if !bytes.Equal(b, lastSelf) {
				private, next, viewErr := presentationView(self, presentation, resetPresentation)
				if viewErr != nil {
					return viewErr
				}
				if e = send("self_state", private, ""); e != nil {
					return e
				}
				presentation = next
				resetPresentation = self == nil
				lastSelf = b
			}
		}
		if room.Phase == "finished" {
			b, _ = json.Marshal(room)
			if !bytes.Equal(b, lastResult) {
				if e = send("result", room, ""); e != nil {
					return e
				}
				lastResult = b
			}
		}
		return nil
	}
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	authDeadline := time.NewTimer(5 * time.Second)
	defer authDeadline.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-authDeadline.C:
			if claims.User == "" {
				return
			}
		case <-ticker.C:
			if claims.User != "" {
				if claims.Expires <= s.Signer.now().Unix() {
					_ = send("error", map[string]string{"code": "credential_expired"}, "")
					return
				}
				if e := flush(); e != nil {
					_ = send("error", map[string]string{"code": code(e)}, "")
					if e.Error() == "session_replaced" {
						return
					}
				}
			}
		case data := <-incoming:
			var q request
			if decode(data, &q) != nil || !game.ValidID(q.ID) {
				_ = send("error", map[string]string{"code": "invalid_request"}, q.ID)
				continue
			}
			if q.Type == "auth" {
				c, e := s.Signer.Verify(q.Token)
				if e != nil || !game.ValidID(c.User) || q.CoreID != coreID || string(bytes.TrimSpace(q.PresentationVersion)) != version || q.Command != nil || (claims.User != "" && claims.User != c.User) {
					_ = send("error", map[string]string{"code": "authentication_or_core_mismatch"}, q.ID)
					continue
				}
				if claims.User == "" {
					if e = s.Game.Attach(ctx, c.User, session, q.RoomID); e != nil {
						_ = send("error", map[string]string{"code": code(e)}, q.ID)
						continue
					}
				}
				claims = c
				if q.RoomID != "" {
					boundRoom = q.RoomID
				}
				_ = send("authenticated", map[string]any{"userId": c.User, "coreId": coreID, "presentationVersion": json.RawMessage(version)}, q.ID)
				_ = flush()
				continue
			}
			if claims.User == "" || claims.Expires <= s.Signer.now().Unix() || q.Token != "" || q.CoreID != "" || len(q.PresentationVersion) != 0 {
				_ = send("error", map[string]string{"code": "unauthorized"}, q.ID)
				continue
			}
			if (q.Type != "game_message" && len(q.Payload) != 0) || len(data) > 8192 && q.Type != "game_message" {
				_ = send("error", map[string]string{"code": "invalid_request"}, q.ID)
				continue
			}
			switch q.Type {
			case "game_message":
				var body struct {
					Kind    string                `json:"kind"`
					MatchID string                `json:"matchId"`
					Report  game.CheckpointReport `json:"checkpoint"`
				}
				if !s.Game.ClientSimulation || q.Command != nil || boundRoom == "" ||
					decode(q.Payload, &body) != nil || body.Kind != "checkpoint" || !game.ValidID(body.MatchID) {
					_ = send("error", map[string]string{"code": "invalid_request"}, q.ID)
					continue
				}
				seq, err := s.Game.SubmitCheckpoint(ctx, boundRoom, body.MatchID, claims.User, session, body.Report)
				if err != nil {
					_ = send("error", map[string]string{"code": code(err)}, q.ID)
					continue
				}
				_ = send("checkpoint_ack", map[string]any{"matchId": body.MatchID, "stateSeq": seq}, q.ID)
				_ = flush()
			case "command":
				if q.Command == nil {
					_ = send("error", map[string]string{"code": "invalid_request"}, q.ID)
					continue
				}
				started := time.Now()
				receipt, e := s.Game.Execute(ctx, claims.User, claims.Name, session, *q.Command)
				outcome := "accepted"
				if e != nil {
					outcome = code(e)
				}
				slog.Info("command_completed", "service", "watermelon", "kind", q.Command.Kind, "operationId", q.Command.OperationID, "outcome", outcome, "elapsedMs", time.Since(started).Milliseconds())
				if e != nil {
					_ = send("error", map[string]string{"code": outcome}, q.ID)
				} else {
					boundRoom = receipt.RoomID
					if q.Command.Kind == "leave" {
						boundRoom = ""
					}
					_ = send("ack", receipt, q.ID)
					_ = flush()
				}
			case "sync":
				if q.Command != nil {
					_ = send("error", map[string]string{"code": "invalid_request"}, q.ID)
					continue
				}
				lastRoom = nil
				lastSelf = nil
				resetPresentation = true
				_ = flush()
				_ = send("synced", map[string]bool{"ok": true}, q.ID)
			case "heartbeat":
				if q.Command != nil {
					_ = send("error", map[string]string{"code": "invalid_request"}, q.ID)
					continue
				}
				e := s.Game.Heartbeat(ctx, claims.User, session)
				if e != nil && !errors.Is(e, game.ErrNotFound) {
					_ = send("error", map[string]string{"code": code(e)}, q.ID)
				} else {
					_ = send("heartbeat", map[string]bool{"ok": true}, q.ID)
				}
			default:
				_ = send("error", map[string]string{"code": "invalid_request"}, q.ID)
			}
		}
	}
}
