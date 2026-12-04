package watermelon

import (
	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
	"context"
	"encoding/json"
	"regexp"
	"time"
)

// Each stream is used by one gateway loop. Its cursor and target never enter
// room persistence and cannot grant a seat or another player's private state.
type stream struct {
	module                      *Module
	access                      gamecontract.Access
	target, match, subscription string
	connectionID                string
	pendingCloseNext            string
	cursor                      game.PresentationCursor
	fingerprint                 streamFingerprint
	initialized, closed         bool
	pending                     *gamecontract.StreamEvent
	pendingCursor               game.PresentationCursor
	pendingFingerprint          streamFingerprint
	lastClientSnapshot          time.Time
	pendingClientSnapshot       time.Time
	lastClientStateSeq          uint64
	clientAck                   *gamecontract.StreamEvent
}

type streamFingerprint struct {
	Target, MatchID    string
	Revision, Sequence uint64
	AimX               float64
	HasSelf            bool
}

var wireID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

func (s *stream) ObserveStream(stage string, elapsed time.Duration) {
	s.module.rooms.Performance.Observe(stage, elapsed)
}

func (m *Module) NewStream(v gamecontract.Access, connectionID string) (gamecontract.Stream, error) {
	if !wireID.MatchString(connectionID) {
		return nil, gamecontract.Error("invalid_request")
	}
	if err := allowed(v); err != nil {
		return nil, err
	}
	defer m.lockActor(v)()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.connections[connectionKey(v)]++
	m.latest[actorKey(v)] = v.ClientID
	return &stream{module: m, access: v, connectionID: connectionID}, nil
}
func (s *stream) bound(v gamecontract.Access) bool {
	return !s.closed && v.Scope == s.access.Scope && v.InternalRoom == s.access.InternalRoom && v.ClientID == s.access.ClientID
}
func (s *stream) Message(ctx context.Context, v gamecontract.Access, raw json.RawMessage) error {
	if !s.bound(v) {
		return gamecontract.Error("invalid_request")
	}
	var typeOnly struct {
		Kind string `json:"kind"`
	}
	if s.module.rooms.ClientSimulation && json.Unmarshal(raw, &typeOnly) == nil && typeOnly.Kind == "checkpoint" {
		return s.checkpoint(ctx, v, raw)
	}
	var q struct {
		Kind         string   `json:"kind"`
		Match        string   `json:"matchId"`
		Target       string   `json:"targetUserId"`
		Subscription string   `json:"subscriptionId"`
		X            *float64 `json:"x"`
	}
	if strict(raw, &q) != nil || (q.Kind != "watch_player" && q.Kind != "unwatch_player" && q.Kind != "heartbeat" && q.Kind != "aim") {
		return gamecontract.Error("invalid_request")
	}
	r, err := s.module.read(ctx, v)
	if err != nil {
		return err
	}
	if q.Match != r.MatchID {
		return gamecontract.Error("stale_match")
	}
	if q.Kind == "aim" {
		p := r.Player(v.UID)
		if q.X == nil || *q.X < 0 || *q.X > 584 || q.Target != "" || q.Subscription != "" {
			return gamecontract.Error("invalid_request")
		}
		if r.Phase != "playing" || p == nil || p.Left || p.Status != "playing" || p.Session != clientFor(v) {
			return gamecontract.Error("own_board_required")
		}
		s.module.mu.Lock()
		defer s.module.mu.Unlock()
		if s.module.latest[actorKey(v)] != v.ClientID {
			return gamecontract.Error("session_replaced")
		}
		s.module.aims[actorKey(v)] = aimState{room: v.InternalRoom, match: r.MatchID, client: v.ClientID, x: *q.X}
		return nil
	}
	if q.X != nil {
		return gamecontract.Error("invalid_request")
	}
	if q.Kind == "heartbeat" {
		if q.Target != "" || q.Subscription != "" {
			return gamecontract.Error("invalid_request")
		}
		// A lease renewal must not reset presentation cursors or interrupt input.
		return s.module.Touch(ctx, v, false)
	}
	if !wireID.MatchString(q.Subscription) {
		return gamecontract.Error("invalid_request")
	}
	if q.Kind == "unwatch_player" {
		if q.Target != "" || q.Subscription != s.subscription {
			return gamecontract.Error("invalid_watch_subscription")
		}
		s.queueClosed(r, "unwatched")
		return nil
	}
	if p := r.Player(v.UID); p != nil && p.Status == "playing" {
		return gamecontract.Error("own_board_required")
	}
	if q.Target == "" {
		return gamecontract.Error("invalid_watch_target")
	}
	p := r.Player(q.Target)
	if p == nil || (p.State == nil && !s.module.rooms.ClientSimulation) {
		return gamecontract.Error("invalid_watch_target")
	}
	s.target = q.Target
	s.match = r.MatchID
	s.subscription = q.Subscription
	s.Reset()
	return nil
}

// The spectator DTO is an explicit allowlist. Never marshal SelfView or a
// Simulation and then delete a few private fields: future core fields are private.
type spectatorFrame struct {
	Sequence     uint64                   `json:"sequence"`
	Ticks        int64                    `json:"ticks"`
	Score        int                      `json:"score"`
	CurrentLevel int                      `json:"currentLevel"`
	NextLevel    int                      `json:"nextLevel"`
	Fruits       []game.VisibleFruit      `json:"fruits"`
	Events       []game.PresentationEvent `json:"events"`
}

func (s *stream) readRoom(ctx context.Context, v gamecontract.Access) (*game.Room, error) {
	if !s.bound(v) {
		return nil, gamecontract.Error("invalid_request")
	}
	s.module.mu.Lock()
	current := s.module.latest[actorKey(v)] == v.ClientID
	s.module.mu.Unlock()
	if !current {
		return nil, gamecontract.Error("session_replaced")
	}
	return s.module.read(ctx, v)
}

func (s *stream) boardTarget(own *game.Player, viewer string) string {
	if own != nil && (own.Status == "playing" || s.target == "" &&
		(own.State != nil || s.module.rooms.ClientSimulation && own.Status != "waiting")) {
		return viewer
	}
	return s.target
}

func (s *stream) boardAim(v gamecontract.Access, target, match string) float64 {
	if target != v.UID {
		return s.module.aim(v, target, match)
	}
	return 0
}

// EmptyPoll identifies steady V4 ticks without mutating delivery state.
// Any pending write, transition or read failure uses the authenticated path.
func (s *stream) EmptyPoll(ctx context.Context, v gamecontract.Access, now time.Time) bool {
	if !s.module.rooms.ClientSimulation || !s.initialized || s.pending != nil ||
		s.clientAck != nil || s.pendingCloseNext != "" {
		return false
	}
	r, err := s.readRoom(ctx, v)
	if err != nil || r.MatchID != s.match {
		return false
	}
	own := r.Player(v.UID)
	if own != nil && !own.Left && own.Session != clientFor(v) {
		return false
	}
	target := s.boardTarget(own, v.UID)
	p := r.Player(target)
	if p == nil {
		return target == ""
	}
	fp, reset := s.clientFrame(r, p, target != v.UID, s.boardAim(v, target, r.MatchID), now)
	return fp == s.fingerprint && !reset
}

func (s *stream) Next(ctx context.Context, v gamecontract.Access, now time.Time) (*gamecontract.StreamEvent, error) {
	started := time.Now()
	defer func() { s.ObserveStream("stream_next", time.Since(started)) }()
	r, err := s.readRoom(ctx, v)
	if err != nil {
		return nil, err
	}
	if s.pendingCloseNext != "" {
		return s.pending, nil
	}
	if s.match != "" && s.match != r.MatchID {
		if s.subscription != "" {
			s.queueClosed(r, "match_changed")
			return s.pending, nil
		}
		s.target = ""
		s.Reset()
	}
	s.match = r.MatchID
	own := r.Player(v.UID)
	target := s.boardTarget(own, v.UID)
	if target != "" {
		p := r.Player(target)
		if p == nil || (p.State == nil && !s.module.rooms.ClientSimulation) {
			if s.subscription != "" {
				s.queueClosed(r, "target_unavailable")
				return s.pending, nil
			}
			target = ""
			s.target = ""
			s.Reset()
		}
	}
	if own != nil && !own.Left && own.Session != clientFor(v) {
		return nil, gamecontract.Error("session_replaced")
	}
	aimX := s.boardAim(v, target, r.MatchID)
	if s.module.rooms.ClientSimulation {
		return s.clientNext(r, target, v.UID, aimX, now)
	}
	encoding := time.Now()
	fingerprint := streamFingerprint{Target: target, MatchID: r.MatchID, AimX: aimX}
	if player := r.Player(target); player != nil && player.State != nil {
		fingerprint.HasSelf = true
		fingerprint.Revision = r.Revision
		fingerprint.Sequence = player.FrameSequence
	}
	s.ObserveStream("stream_fingerprint", time.Since(encoding))
	if s.initialized && fingerprint == s.fingerprint {
		return nil, nil
	}
	if s.pending != nil && fingerprint == s.pendingFingerprint {
		return s.pending, nil
	}
	var encoded []byte
	var cursor game.PresentationCursor
	if target == v.UID {
		self := r.Private(target)
		view, next, projectionErr := game.PresentationView(self, s.cursor, false)
		if projectionErr != nil {
			return nil, projectionErr
		}
		cursor = next
		encoding = time.Now()
		encoded, err = json.Marshal(map[string]any{"kind": "self_state", "matchId": r.MatchID, "self": game.PresentationAt(view, now.UnixMilli())})
	} else {
		board, err := s.module.spectators.load(r, target)
		if err != nil {
			return nil, err
		}
		encoding = time.Now()
		wire, next, err := board.watch(r.MatchID, target, s.subscription, aimX, s.cursor)
		if err != nil {
			return nil, err
		}
		cursor = next
		encoded = wire
	}
	s.ObserveStream("stream_encode", time.Since(encoding))
	if player := r.Player(target); player != nil && player.State != nil && player.Status == "playing" {
		age := now.UnixMilli() - r.StartedAt - player.State.Ticks*1000/60
		if age >= 0 {
			s.ObserveStream("authority_age", time.Duration(age)*time.Millisecond)
		}
	}
	if err != nil {
		return nil, err
	}
	s.pending = &gamecontract.StreamEvent{Payload: encoded}
	s.pendingCursor = cursor
	s.pendingFingerprint = fingerprint
	return s.pending, nil
}
func (s *stream) Sent(e *gamecontract.StreamEvent) {
	if e == s.clientAck {
		s.clientAck = nil
		return
	}
	if e == s.pending && !s.pendingClientSnapshot.IsZero() {
		s.lastClientSnapshot = s.pendingClientSnapshot
		s.lastClientStateSeq = s.pendingFingerprint.Revision
		s.pendingClientSnapshot = time.Time{}
	}
	if e == s.pending {
		if s.pendingCloseNext != "" {
			s.match = s.pendingCloseNext
			s.target = ""
			s.subscription = ""
			s.Reset()
			return
		}
		s.cursor = s.pendingCursor
		s.fingerprint = s.pendingFingerprint
		s.initialized = true
		s.pending = nil
	}
}
func (s *stream) Reset() {
	s.cursor = game.PresentationCursor{}
	s.lastClientSnapshot = time.Time{}
	s.lastClientStateSeq = 0
	s.pendingClientSnapshot = time.Time{}
	s.clientAck = nil
	s.initialized = false
	s.pending = nil
	s.pendingCloseNext = ""
}
func (s *stream) Close() {
	if s.closed {
		return
	}
	s.closed = true
	s.pending = nil
	m := s.module
	defer m.lockActor(s.access)()
	m.mu.Lock()
	disconnect := false
	key := connectionKey(s.access)
	m.connections[key]--
	if m.connections[key] == 0 {
		delete(m.connections, key)
		if m.latest[actorKey(s.access)] == s.access.ClientID {
			delete(m.aims, actorKey(s.access))
			delete(m.latest, actorKey(s.access))
			disconnect = true
		}
	}
	m.mu.Unlock()
	if disconnect {
		m.rooms.DisconnectScoped(scopeFor(s.access), s.access.UID, clientFor(s.access))
	}
}

func (s *stream) queueClosed(r *game.Room, reason string) {
	raw, _ := json.Marshal(map[string]any{"kind": "watch_closed", "matchId": s.match, "targetUserId": s.target, "subscriptionId": s.subscription, "reason": reason})
	s.pending = &gamecontract.StreamEvent{Payload: raw}
	s.pendingCloseNext = r.MatchID
}
