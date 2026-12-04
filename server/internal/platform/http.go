package platform

import (
	"compress/flate"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"billiards.local/server/internal/diaglog"
	"billiards.local/server/internal/gamecontract"
	"github.com/gorilla/websocket"
)

type HTTPServer struct {
	Role        string
	Health      func() any
	Ready       func(context.Context) error
	Service     *Service
	Origins     map[string]bool
	httpSlots   chan struct{}
	wsSlots     chan struct{}
	mu          sync.Mutex
	connections map[*websocket.Conn]bool
	idle        *idleChecks
}

func NewHTTP(s *Service, origins []string, maxConnections int) (*HTTPServer, error) {
	if e := s.CheckConfiguration(); e != nil {
		return nil, e
	}
	if maxConnections < 1 || maxConnections > 4096 {
		return nil, Invalid
	}
	h := &HTTPServer{Service: s, Origins: map[string]bool{}, httpSlots: make(chan struct{}, 64), wsSlots: make(chan struct{}, maxConnections), connections: map[*websocket.Conn]bool{}}
	h.idle = newIdleChecks(s)
	for _, v := range origins {
		h.Origins[v] = true
	}
	return h, nil
}
func (h *HTTPServer) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for c := range h.connections {
		_ = c.Close()
	}
}

const WatermelonSocketPath = "/watermelon/v2/ws"

func (h *HTTPServer) isWebSocket(path string) bool {
	switch h.Role {
	case "billiards":
		return path == "/billiards/v2/ws"
	case "watermelon":
		return path == WatermelonSocketPath
	}
	return path == "/v2/ws"
}

func (h *HTTPServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// WebSocket keeps the original writer (Hijacker/upgrade semantics unchanged).
	if r.URL.Path != "/v2/ws" && r.URL.Path != "/billiards/v2/ws" && r.URL.Path != WatermelonSocketPath && r.URL.Path != "/healthz" && r.URL.Path != "/v2/healthz" && r.URL.Path != "/readyz" && r.URL.Path != "/v2/readyz" {
		var logger *diaglog.Logger
		if h.Service != nil {
			logger = h.Service.Log
		}
		ctx, d := diagnosticContext(r.Context(), logger, diagnosticRoute(r.URL.Path))
		r = r.WithContext(ctx)
		observed := &diagnosticResponse{ResponseWriter: w}
		w = observed
		defer func() {
			status := observed.status
			if status == 0 {
				status = 500
			}
			d.result("", observed.fault, status)
		}()
	}
	if r.URL.Path == "/healthz" || r.URL.Path == "/v2/healthz" {
		if h.Health != nil {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(h.Health())
			return
		}
		Reply(w, map[string]string{"status": "running"}, nil)
		return
	}
	if r.URL.Path == "/readyz" || r.URL.Path == "/v2/readyz" {
		if h.Ready != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
			defer cancel()
			if h.Ready(ctx) != nil {
				http.Error(w, "not ready", http.StatusServiceUnavailable)
				return
			}
			w.WriteHeader(http.StatusOK)
			return
		}
		_, e := h.Service.runtime(r.Context())
		Reply(w, nil, e)
		return
	}
	if h.isWebSocket(r.URL.Path) {
		h.websocket(w, r)
		return
	}
	if h.Role == "billiards" || h.Role == "watermelon" {
		Reply(w, nil, Unsupported)
		return
	}
	if !strings.HasPrefix(r.URL.Path, "/v2/") {
		Reply(w, nil, Upgrade)
		return
	}
	if r.Method != "POST" || r.URL.RawQuery != "" || r.URL.RawPath != "" {
		Reply(w, nil, Invalid)
		return
	}
	if !h.originAllowed(r) {
		Reply(w, nil, OriginNotAllowed)
		return
	}
	select {
	case h.httpSlots <- struct{}{}:
		defer func() { <-h.httpSlots }()
	default:
		Reply(w, nil, RateLimited)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, MaxBodyBytes)
	raw, e := io.ReadAll(r.Body)
	if e != nil {
		Reply(w, nil, Invalid)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	var data any
	switch r.URL.Path {
	case "/v2/sdk/init":
		var q InitRequest
		if e = Decode(raw, &q); e == nil {
			var games []Game
			games, e = h.Service.Init(ctx, q)
			data = map[string]any{"host_contract": 2, "release_id": h.Service.Release.ID, "sdk_version": q.SDK, "environment": h.Service.Environment, "mg_info_list": games}
		}
	case "/v2/sdk/session":
		var q SessionRequest
		if e = Decode(raw, &q); e == nil {
			data, e = h.Service.Load(ctx, q)
		}
	case "/v2/sdk/session/connection":
		var q ConnectionRequest
		if e = Decode(raw, &q); e == nil {
			data, e = h.Service.Connection(q.Game)
		}
	case "/v2/sdk/session/refresh", "/v2/sdk/session/reauthenticate", "/v2/sdk/session/destroy":
		var q RenewRequest
		e = Decode(raw, &q)
		if e == nil {
			diagnosticSession(ctx, q.SessionID)
		}
		if e == nil && !strings.HasSuffix(r.URL.Path, "reauthenticate") && q.Code != "" {
			e = Invalid
		}
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if e == nil && (token == r.Header.Get("Authorization") || len(r.Header.Values("Authorization")) != 1) {
			e = NeedsAuth
		}
		if e == nil {
			switch r.URL.Path {
			case "/v2/sdk/session/destroy":
				e = h.Service.Store.Revoke(ctx, q.SessionID, token)
			default:
				data, e = h.Service.Renew(ctx, q.SessionID, token, q.Code, strings.HasSuffix(r.URL.Path, "reauthenticate"))
			}
		}
	case "/v2/server/mg_list", "/v2/server/mg_info", "/v2/server/push_event", "/v2/server/room_close", "/v2/server/room_info":
		data, e = h.serverAPI(ctx, r, raw)
	default:
		e = Unsupported
	}
	Reply(w, data, e)
}
func (h *HTTPServer) serverAPI(ctx context.Context, r *http.Request, raw []byte) (any, error) {
	s := h.Service
	control := r.URL.Path == closePath || r.URL.Path == "/v2/server/room_info"
	if control {
		budget := time.Second
		if r.URL.Path == closePath {
			budget = 2 * time.Second
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, budget)
		defer cancel()
	}
	a, e := ParseSignature(r)
	if e != nil {
		return nil, e
	}
	var app Application
	if control {
		app, e = s.Store.controlApplication(ctx, s.Store.DB, s.Environment, a.AppID, false)
	} else {
		app, e = s.Store.Application(ctx, s.Environment, a.AppID)
	}
	if e != nil {
		return nil, e
	}
	secret, e := decodeSecret(app.CommunicationKey.SecretBase64)
	if e != nil {
		return nil, Upstream
	}
	if e = Verify(ctx, r, raw, s.Environment, a, secret, s.Now(), s.Store); e != nil {
		return nil, e
	}
	if control {
		ctx = context.WithValue(ctx, controlAuthKey{}, app.Revision)
		var q RoomControlRequest
		if r.URL.Path != closePath {
			var info struct {
				GameID string `json:"mg_id"`
				RoomID string `json:"room_id"`
			}
			if Decode(raw, &info) != nil {
				return nil, Invalid
			}
			return s.RoomInfo(ctx, a.AppID, RoomControlRequest{GameID: info.GameID, RoomID: info.RoomID})
		}
		if Decode(raw, &q) != nil {
			return nil, Invalid
		}
		return s.CloseRoom(ctx, a.AppID, r.Header.Get(RequestIDHeader), raw, q)
	}
	if _, e = s.runtime(ctx); e != nil {
		return nil, e
	}
	if r.URL.Path == "/v2/server/push_event" {
		return nil, Unsupported
	}
	var q struct {
		GameID   string   `json:"mg_id,omitempty"`
		Platform Platform `json:"platform,omitempty"`
		Unity    string   `json:"unity_engine_version,omitempty"`
	}
	if Decode(raw, &q) != nil {
		return nil, Invalid
	}
	if q.Platform == "" {
		q.Platform = "ios"
	}
	if _, ok := s.Release.Combinations[q.Platform]; !ok && !usesSDKDelivery(q.Platform) {
		return nil, PlatformUnsupported
	}
	if r.URL.Path == "/v2/server/mg_list" {
		games, e := s.Catalog(ctx, app, q.Platform)
		return map[string]any{"mg_info_list": games}, e
	}
	g, gameErr := s.game(ctx, q.GameID)
	if gameErr != nil {
		return nil, gameErr
	}
	if _, denied := app.grant(q.GameID, q.Platform); denied != nil || !g.supports(q.Platform) {
		return nil, GameDenied
	}
	return map[string]any{"mg_info": controlCapabilities(g.Game)}, nil
}

type WSRequest struct {
	Type         string                `json:"type"`
	RequestID    string                `json:"requestId"`
	HostContract int                   `json:"hostContract"`
	SessionID    string                `json:"sessionId,omitempty"`
	Token        string                `json:"token,omitempty"`
	ClientID     string                `json:"clientId,omitempty"`
	RoomID       string                `json:"roomId,omitempty"`
	MatchID      string                `json:"matchId,omitempty"`
	Command      *gamecontract.Command `json:"command,omitempty"`
	Cue          json.RawMessage       `json:"cue,omitempty"`
	Payload      json.RawMessage       `json:"payload,omitempty"`
}

func gameError(e error) string {
	if e == RoomDenied {
		return "game_closed"
	}
	var fault *Fault
	if errors.As(e, &fault) {
		return fault.Code
	}
	var game interface{ GameErrorCode() string }
	if errors.As(e, &game) {
		return game.GameErrorCode()
	}
	return "temporarily_unavailable"
}
func hasPayload(raw json.RawMessage) bool { return len(raw) > 0 && string(raw) != "null" }
func (h *HTTPServer) externalState(ctx context.Context, v Session) (gamecontract.Snapshot, error) {
	if e := h.Service.Store.validSessionRoom(ctx, h.Service.Store.DB, v); e != nil {
		return gamecontract.Snapshot{}, e
	}
	m, e := h.Service.module(v)
	if e != nil {
		return gamecontract.Snapshot{}, e
	}
	snapshot, e := m.Snapshot(sessionContext(ctx, v), v.access())
	if e != nil {
		return snapshot, e
	}
	if e = h.Service.Store.validSessionRoom(ctx, h.Service.Store.DB, v); e != nil {
		return snapshot, e
	}
	return snapshot, nil
}
func (h *HTTPServer) websocket(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" || r.URL.RawQuery != "" || r.URL.RawPath != "" {
		// Log fixed categories only: URL queries and headers may contain credentials.
		slog.Warn("platform_websocket_rejected", "reason", "invalid_envelope", "isGET", r.Method == "GET", "hasQuery", r.URL.RawQuery != "", "hasRawPath", r.URL.RawPath != "")
		Reply(w, nil, Invalid)
		return
	}
	if _, e := h.Service.runtime(r.Context()); e != nil {
		Reply(w, nil, e)
		return
	}
	select {
	case h.wsSlots <- struct{}{}:
		defer func() { <-h.wsSlots }()
	default:
		Reply(w, nil, RateLimited)
		return
	}
	u := websocket.Upgrader{CheckOrigin: h.originAllowed, HandshakeTimeout: 3 * time.Second, EnableCompression: true,
		Error: func(w http.ResponseWriter, _ *http.Request, status int, _ error) {
			slog.Warn("platform_websocket_rejected", "reason", "upgrade_failed", "status", status)
			http.Error(w, http.StatusText(status), status)
		},
	}
	c, e := u.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	defer c.Close()
	if err := c.SetCompressionLevel(flate.BestSpeed); err != nil {
		return
	}
	h.mu.Lock()
	h.connections[c] = true
	h.mu.Unlock()
	defer func() { h.mu.Lock(); delete(h.connections, c); h.mu.Unlock() }()
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	const ordinaryMessageLimit = 16 << 10
	const checkpointMessageLimit = 256 << 10
	c.SetReadLimit(checkpointMessageLimit)
	var checkpointAllowed atomic.Bool
	c.SetPongHandler(func(string) error { return c.SetReadDeadline(time.Now().Add(35 * time.Second)) })
	type incoming struct {
		raw []byte
		err error
		at  time.Time
	}
	requests := make(chan incoming, 1)
	go func() {
		for {
			_ = c.SetReadDeadline(time.Now().Add(35 * time.Second))
			_, reader, e := c.NextReader()
			var raw []byte
			if e == nil {
				limit := int64(ordinaryMessageLimit)
				if checkpointAllowed.Load() {
					limit = checkpointMessageLimit
				}
				raw, e = io.ReadAll(io.LimitReader(reader, limit+1))
				if int64(len(raw)) > limit {
					_ = c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseMessageTooBig, "message too big"), time.Now().Add(time.Second))
					e = errors.New("websocket message exceeds decompressed limit")
					raw = nil
				}
			}
			select {
			case requests <- incoming{raw, e, time.Now()}:
			case <-ctx.Done():
				return
			}
			if e != nil {
				return
			}
		}
	}()
	var connectionErr error
	closeReason := "handler_returned"
	var current Session
	write := func(kind, id string, data map[string]any) error {
		if data == nil {
			data = map[string]any{}
		}
		data["type"] = kind
		data["requestId"] = id
		data["protocol"] = 2
		data["hostContract"] = 2
		if kind != "cue_pose" && kind != "game_event" {
			data["serverTimeMs"] = h.Service.Now().UnixMilli()
		}
		_ = c.SetWriteDeadline(time.Now().Add(5 * time.Second))
		// Only compress large watermelon projections, after the client has
		// negotiated permessage-deflate. Receipts/auth and other games retain
		// their existing wire representation; decompressed JSON is unchanged.
		c.EnableWriteCompression(current.Module == "watermelon" && (kind == "state" || kind == "game_event"))
		err := c.WriteJSON(data)
		if err != nil {
			connectionErr, closeReason = err, "write_failed"
		}
		return err
	}
	var diagnosticSessionID string
	connectionID, e := RandomID("conn-", 16)
	if e != nil {
		return
	}
	wsEvent := func(stage string, err error, requestID string) {
		code, reason := diagnosticFault(err)
		outcome := "ok"
		if err != nil {
			outcome = "failed"
		}
		closedBy := ""
		if stage == "closed" {
			closedBy = closeReason
		}
		h.Service.Log.Emit(diaglog.Event{Event: "platform_websocket", Stage: stage, Outcome: outcome, Reason: closedBy, ErrorCode: reason, RetCode: code, ConnectionID: connectionID, SessionID: diagnosticSessionID, RequestID: safeDiagnosticID(requestID), AppID: safeDiagnosticID(current.AppID), GameID: safeDiagnosticID(current.GameID), GameRoomID: safeDiagnosticID(current.RoomID), ActorUserID: safeDiagnosticID(current.UID), Platform: safeDiagnosticID(string(current.Platform)), SDKVersion: safeDiagnosticID(current.Versions.SDK)})
	}
	wsEvent("upgraded", nil, "")
	defer func() { wsEvent("closed", connectionErr, "") }()
	var peer gamecontract.RealtimePeer
	var stream gamecontract.Stream
	var streamMetrics gamecontract.StreamMetrics
	var streamTicker *time.Ticker
	var streamTicks <-chan time.Time
	var streamMessageWindow time.Time
	streamMessageCount := 0
	defer func() {
		if streamTicker != nil {
			streamTicker.Stop()
		}
		if stream != nil {
			stream.Close()
		}
	}()
	var peerWake <-chan struct{}
	defer func() {
		if peer != nil {
			peer.Close()
		}
	}()
	defer func() {
		if current.ID != "" {
			cleanup, done := context.WithTimeout(context.Background(), 3*time.Second)
			defer done()
			_ = h.Service.connection(cleanup, current, connectionID, false)
		}
	}()
	var ticket string
	var revision uint64
	authenticated := false
	tick := time.NewTicker(250 * time.Millisecond)
	defer tick.Stop()
	authUntil := time.Now().Add(5 * time.Second)
	lastPresence := time.Time{}
	lastPing := time.Now()
	firstState := true
	state := func(id string) error {
		snapshot, e := h.externalState(ctx, current)
		if e != nil {
			if firstState {
				wsEvent("first_state", e, id)
			}
			return e
		}
		revision = snapshot.Revision
		if peer != nil {
			peer.Observed(revision)
		}
		err := write("state", id, map[string]any{"state": snapshot.State, "roomId": current.RoomID, "matchId": snapshot.MatchID, "revision": snapshot.Revision})
		if firstState {
			wsEvent("first_state", err, id)
			if err == nil {
				firstState = false
			}
		}
		return err
	}
	for {
		select {
		case <-ctx.Done():
			return
		case scheduled := <-streamTicks:
			if !authenticated {
				continue
			}
			started := time.Now()
			if streamMetrics != nil {
				streamMetrics.ObserveStream("stream_schedule_delay", time.Since(scheduled))
			}
			if h.Role == "watermelon" && current.Module == "watermelon" {
				probe, ok := stream.(interface {
					EmptyPoll(context.Context, gamecontract.Access, time.Time) bool
				})
				if ok && probe.EmptyPoll(sessionContext(ctx, current), current.access(), h.Service.Now()) {
					if streamMetrics != nil {
						streamMetrics.ObserveStream("stream_empty_poll", time.Since(started))
					}
					continue
				}
				started = time.Now()
			}
			fresh, err := h.Service.Authenticate(ctx, current.ID, ticket)
			if streamMetrics != nil {
				streamMetrics.ObserveStream("stream_authenticate", time.Since(started))
			}
			if err != nil {
				_ = write("error", "", map[string]any{"code": gameError(err)})
				if err == RoomDenied {
					return
				}
				authenticated = false
				checkpointAllowed.Store(false)
				authUntil = time.Now().Add(30 * time.Second)
				continue
			}
			current = fresh
			// A module cannot drain an unbounded queue or starve auth/commands.
			for range 2 {
				now := h.Service.Now()
				event, err := stream.Next(sessionContext(ctx, current), current.access(), now)
				if err != nil {
					if write("error", "", map[string]any{"code": gameError(err)}) != nil {
						return
					}
					break
				}
				if event == nil {
					break
				}
				if len(event.Payload) == 0 || len(event.Payload) > 256*1024 || !json.Valid(event.Payload) {
					_ = write("error", "", map[string]any{"code": "temporarily_unavailable"})
					return
				}
				started = time.Now()
				writeErr := write("game_event", "", map[string]any{"roomId": current.RoomID, "payload": event.Payload, "serverTimeMs": now.UnixMilli()})
				if streamMetrics != nil {
					streamMetrics.ObserveStream("stream_write", time.Since(started))
				}
				if writeErr != nil {
					return
				}
				stream.Sent(event)
			}
		case <-peerWake:
			if !authenticated {
				continue
			}
			if _, err := h.Service.Authenticate(ctx, current.ID, ticket); err != nil {
				continue
			}
			if event, ok := peer.Drain(h.Service.Now()); ok {
				if write(event.Kind, "", map[string]any{"roomId": current.RoomID, "cue": event.Data, "serverTimeMs": event.At}) != nil {
					return
				}
			}
		case <-tick.C:
			if time.Since(lastPing) >= 15*time.Second {
				if err := c.WriteControl(websocket.PingMessage, nil, time.Now().Add(3*time.Second)); err != nil {
					connectionErr, closeReason = err, "ping_write_failed"
					return
				}
				lastPing = time.Now()
			}
			if !authenticated {
				if time.Now().After(authUntil) {
					wsEvent("auth_timeout", Expired, "")
					return
				}
				continue
			}
			fresh, e := h.idle.authenticate(ctx, current.ID, ticket)
			if e != nil {
				_ = write("error", "", map[string]any{"code": gameError(e)})
				_ = h.Service.connection(ctx, current, connectionID, false)
				if e == RoomDenied {
					return
				}
				authenticated = false
				checkpointAllowed.Store(false)
				authUntil = time.Now().Add(30 * time.Second)
				continue
			}
			current = fresh
			if time.Since(lastPresence) > 10*time.Second {
				e = h.Service.touch(ctx, current, false)
				if e != nil {
					_ = write("error", "", map[string]any{"code": gameError(e)})
				}
				if e = h.Service.connection(ctx, current, connectionID, true); e != nil {
					return
				}
				lastPresence = time.Now()
			}
			latest, e := h.idle.revision(ctx, current)
			if e == nil && latest != revision {
				if state("") != nil {
					return
				}
			}
		case received := <-requests:
			if received.err != nil {
				closeReason = "peer_closed"
				if !websocket.IsCloseError(received.err, websocket.CloseNormalClosure, websocket.CloseGoingAway, websocket.CloseNoStatusReceived) {
					connectionErr, closeReason = received.err, "read_failed"
					var transport net.Error
					if errors.As(received.err, &transport) && transport.Timeout() {
						closeReason = "read_timeout"
					}
				}
				return
			}
			var q WSRequest
			if Decode(received.raw, &q) != nil || !safeID.MatchString(q.RequestID) || q.HostContract != 2 {
				if write("error", q.RequestID, map[string]any{"code": "upgrade_required"}) != nil {
					return
				}
				continue
			}
			if len(received.raw) > ordinaryMessageLimit {
				var payload struct {
					Kind string `json:"kind"`
				}
				if !checkpointAllowed.Load() || q.Type != "game_message" || json.Unmarshal(q.Payload, &payload) != nil || payload.Kind != "checkpoint" {
					_ = c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseMessageTooBig, "message too big"), time.Now().Add(time.Second))
					return
				}
			}
			if q.Type != "game_message" && len(q.Payload) != 0 {
				if write("error", q.RequestID, map[string]any{"code": "invalid_request"}) != nil {
					return
				}
				continue
			}
			if q.Type == "auth" {
				if q.Command != nil || hasPayload(q.Cue) || q.RoomID != "" || q.MatchID != "" {
					_ = write("error", q.RequestID, map[string]any{"code": "invalid_request"})
					continue
				}
				v, e := h.Service.Authenticate(ctx, q.SessionID, q.Token)
				if e == nil && v.Module == "watermelon" && h.Service.WatermelonSplit {
					e = Unsupported
				}
				diagnosticSessionID = safeDiagnosticID(q.SessionID)
				if e == nil && current.ID != "" && (v.ID != current.ID || v.Scope != current.Scope) {
					e = IdentityMismatch
				}
				if e != nil {
					wsEvent("authenticate", e, q.RequestID)
					_ = write("error", q.RequestID, map[string]any{"code": gameError(e)})
					continue
				}
				retainCandidate := stream != nil && v.Module == "watermelon" &&
					current.ID == v.ID && current.ClientID == v.ClientID &&
					current.RoomGeneration == v.RoomGeneration && current.InternalRoom == v.InternalRoom
				current = v
				wsEvent("authenticate", nil, q.RequestID)
				if peer == nil {
					m, err := h.Service.module(current)
					if err != nil {
						return
					}
					if realtime, ok := m.(gamecontract.Realtime); ok {
						peer = realtime.NewPeer(connectionID)
						peerWake = peer.Wake()
					}
				}
				if peer != nil {
					peer.Bind(current.access())
				}
				ticket = q.Token
				authenticated = true
				module, e := h.Service.module(v)
				if e != nil {
					return
				}
				if connected, ok := module.(interface{ RegisterConnectedRoom(gamecontract.Access) }); ok {
					connected.RegisterConnectedRoom(v.access())
				}
				hint, e := module.Hint(ctx, v.access())
				if e != nil {
					_ = write("error", q.RequestID, map[string]any{"code": gameError(e)})
					continue
				}
				if streams, ok := module.(gamecontract.Streams); ok && stream == nil {
					stream, e = streams.NewStream(current.access(), connectionID)
					if e != nil || stream == nil {
						_ = write("error", q.RequestID, map[string]any{"code": "temporarily_unavailable"})
						return
					}
					// Batch consecutive presentation frames without changing their
					// cadence or sequence. Fewer full projections/checkpoints avoid
					// repeating the same baseline alongside every small frame batch.
					interval := 100 * time.Millisecond
					if current.Module == "watermelon" {
						interval = 200 * time.Millisecond
					}
					streamTicker = time.NewTicker(interval)
					streamMetrics, _ = stream.(gamecontract.StreamMetrics)
					streamTicks = streamTicker.C
				}
				if e = h.Service.connection(ctx, current, connectionID, true); e != nil {
					_ = write("error", q.RequestID, map[string]any{"code": gameError(e)})
					authenticated = false
					checkpointAllowed.Store(false)
					continue
				}
				var mode struct {
					Authority string `json:"authority"`
				}
				_ = json.Unmarshal(hint.Mode, &mode)
				clientBoard := v.Module == "watermelon" && mode.Authority == "client"
				checkpointAllowed.Store(clientBoard)
				retained := retainCandidate && clientBoard
				if stream != nil && !retained {
					stream.Reset()
				}
				reply := map[string]any{"userId": v.UID, "roomId": v.RoomID, "matchId": hint.MatchID, "revision": hint.Revision, "expiresAt": v.Expires, "mode": hint.Mode}
				if retained {
					reply["streamRetained"] = true
				}
				if write("authenticated", q.RequestID, reply) != nil {
					return
				}
				if state("") != nil {
					return
				}
				continue
			}
			if !authenticated {
				_ = write("error", q.RequestID, map[string]any{"code": "needs_auth"})
				continue
			}
			if q.Type == "cue_pose" && hasPayload(q.Cue) && (peer == nil || !peer.Allow(q.Type, q.Cue, h.Service.Now())) {
				continue
			}
			fresh, e := h.Service.Authenticate(ctx, current.ID, ticket)
			if e != nil {
				_ = write("error", q.RequestID, map[string]any{"code": gameError(e)})
				continue
			}
			current = fresh
			if q.SessionID != "" || q.Token != "" || q.ClientID != "" {
				_ = write("error", q.RequestID, map[string]any{"code": "invalid_request"})
				continue
			}
			if q.Type != "cue_pose" && hasPayload(q.Cue) {
				_ = write("error", q.RequestID, map[string]any{"code": "invalid_request"})
				continue
			}
			switch q.Type {
			case "game_message":
				if stream == nil || q.RoomID != current.RoomID || q.MatchID != "" || q.Command != nil || !hasPayload(q.Payload) {
					e = Invalid
				} else {
					now := time.Now()
					if streamMessageWindow.IsZero() || now.Sub(streamMessageWindow) >= time.Second {
						streamMessageWindow, streamMessageCount = now, 0
					}
					streamMessageCount++
					if streamMessageCount > 20 {
						e = RateLimited
					} else {
						e = stream.Message(sessionContext(ctx, current), current.access(), q.Payload)
					}
				}
			case "cue_pose":
				if !hasPayload(q.Cue) || peer == nil || q.RoomID != current.RoomID || q.Command != nil || q.MatchID != "" {
					e = Invalid
				} else {
					peer.Publish(current.access(), q.Type, q.Cue, h.Service.Now())
				}
			case "watch", "sync":
				if q.RoomID != current.RoomID || q.Command != nil {
					e = RoomDenied
				} else {
					e = h.Service.touch(ctx, current, true)
					if e == nil {
						if stream != nil {
							stream.Reset()
						}
						e = state(q.RequestID)
					}
				}
			case "command":
				if q.Command == nil || q.RoomID != "" {
					e = Invalid
				} else {
					// Correlate the real authenticated socket with a command and the
					// ACK writer. Never log the raw command or authentication data.
					var identity struct {
						OperationID string `json:"operationId"`
					}
					_ = json.Unmarshal(q.Command.Raw, &identity)
					commandEvent := func(event, outcome string, duration, queue time.Duration, err error) {
						code, reason := 0, ""
						if err != nil {
							reason = gameError(err)
							var fault *Fault
							if errors.As(err, &fault) {
								code = fault.Number
							}
						}
						h.Service.Log.Emit(diaglog.Event{Event: event, Outcome: outcome, ErrorCode: reason, RetCode: code,
							ConnectionID: connectionID, SessionID: diagnosticSessionID,
							OperationID: safeDiagnosticID(identity.OperationID), RequestID: safeDiagnosticID(q.RequestID),
							AppID: safeDiagnosticID(current.AppID), GameID: safeDiagnosticID(current.GameID),
							GameRoomID: safeDiagnosticID(current.RoomID), ActorUserID: safeDiagnosticID(current.UID),
							Kind: safeDiagnosticID(q.Command.Kind), DurationMS: duration.Seconds() * 1000, GateWaitMS: queue.Seconds() * 1000})
					}
					commandEvent("command_received", "", 0, time.Since(received.at), nil)
					started := time.Now()
					var ack []byte
					ack, e = h.Service.Command(ctx, current, *q.Command)
					outcome := "accepted"
					if e != nil {
						outcome = "rejected"
					}
					commandEvent("command_result", outcome, time.Since(started), 0, e)
					if e == nil {
						started = time.Now()
						e = write("ack", q.RequestID, map[string]any{"ack": json.RawMessage(ack)})
						outcome = "written"
						if e != nil {
							outcome = "write_failed"
						}
						commandEvent("ack_write_result", outcome, time.Since(started), 0, e)
						if e == nil {
							e = state("")
						}
					}
				}
			case "result":
				if q.RoomID != current.RoomID || q.Command != nil {
					e = RoomDenied
				} else {
					module, err := h.Service.module(current)
					if err != nil {
						e = err
					} else if results, ok := module.(gamecontract.Results); ok {
						result, err := results.Result(ctx, current.access(), q.MatchID)
						e = err
						if e == nil {
							e = write("result", q.RequestID, map[string]any{"result": result, "roomId": current.RoomID})
						}
					} else {
						e = Unsupported
					}

				}
			default:
				module, err := h.Service.module(current)
				if err != nil {
					e = err
				} else if messages, ok := module.(gamecontract.Messages); ok && q.Command == nil && q.RoomID == "" {
					var kind string
					var data map[string]any
					kind, data, e = messages.Message(sessionContext(ctx, current), current.access(), q.Type, q.MatchID)
					if e == nil {
						e = write(kind, q.RequestID, data)
					}
				} else {
					e = Unsupported
				}
			}
			if e != nil && write("error", q.RequestID, map[string]any{"code": gameError(e)}) != nil {
				return
			}
		}
	}
}

// Native Cocos/OkHttp sends the HTTPS origin of its WSS endpoint. Same-origin
// requests are safe without a cross-origin exception; other browser origins
// must be explicitly registered. Proxies must preserve Host or register their
// public origin. Never trust caller-supplied Forwarded headers here.
func (h *HTTPServer) originAllowed(r *http.Request) bool {
	values := r.Header.Values("Origin")
	if len(values) > 1 {
		return false
	}
	origin := r.Header.Get("Origin")
	return origin == "" || h.Origins[origin] || r.TLS != nil && origin == "https://"+r.Host
}
