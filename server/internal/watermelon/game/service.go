package game

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"sync"
	"time"
)

type ComputeResult struct {
	State    *Simulation         `json:"state"`
	Accepted bool                `json:"accepted"`
	Events   json.RawMessage     `json:"events"`
	Error    string              `json:"error"`
	Frames   []PresentationFrame `json:"frames"`
}
type Action struct {
	Kind        string   `json:"kind"`
	X           *float64 `json:"x,omitempty"`
	FruitID     *int     `json:"fruitId,omitempty"`
	OperationID string   `json:"operationId,omitempty"`
	Reason      string   `json:"reason,omitempty"`
}

func (a Action) Valid() bool {
	switch a.Kind {
	case "drop":
		return a.X != nil && !math.IsNaN(*a.X) && !math.IsInf(*a.X, 0) && a.FruitID == nil && a.OperationID == "" && a.Reason == ""
	case "shake":
		return a.X == nil && a.FruitID == nil && a.OperationID == "" && a.Reason == ""
	case "remove_fruit":
		return a.X == nil && a.FruitID != nil && *a.FruitID > 0 && int64(*a.FruitID) <= 9_007_199_254_740_991 && ValidID(a.OperationID) && a.Reason == ""
	case "finish":
		return a.X == nil && a.FruitID == nil && a.OperationID == "" && (a.Reason == "left" || a.Reason == "idle" || a.Reason == "disconnected")
	}
	return false
}

type Computer interface {
	// Independent boards may run concurrently. Compute must not mutate state.
	Compute(context.Context, *Simulation, uint32, int64, *Action) (*ComputeResult, error)
	Identity() string
	CoreID() string
}
type Service struct {
	Store            Store
	ClientSimulation bool
	Computer         Computer
	Clock            func() time.Time
	Performance      *Performance
	actors           KeyedLocks
	rooms            KeyedLocks
	onlineMu         sync.RWMutex
	online           map[string]string
}

func New(store Store, computer Computer) *Service {
	return &Service{Store: store, Computer: computer, Clock: time.Now, online: map[string]string{}}
}

var validID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,80}$`)

func ValidID(id string) bool { return validID.MatchString(id) }
func randomID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func stringsCode() string { return strings.ToUpper(randomID()[:6]) }
func seed() uint32 {
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return uint32(b[0])<<24 | uint32(b[1])<<16 | uint32(b[2])<<8 | uint32(b[3])
}
func (s *Service) now() int64 { return s.Clock().UnixMilli() }
func (s *Service) start(ctx context.Context, r *Room) error {
	r.Seed = seed()
	r.StartedAt = s.now()
	r.Phase = "playing"
	if s.ClientSimulation {
		r.SimulationID = ClientCoreID
		for _, p := range r.Players {
			resetClientPlayer(p)
			p.Status, p.Reason, p.LastDrop = "playing", "", r.StartedAt
		}
		return nil
	}
	r.SimulationID = s.Computer.Identity()
	for _, p := range r.Players {
		q, err := s.compute(ctx, r, nil, r.Seed, 0, nil)
		if err != nil {
			return err
		}
		p.State = q.State
		p.Status = "playing"
		p.LastDrop = r.StartedAt
		p.Reason = ""
		p.Events = nil
		p.EventRevision = 0
		p.FrameSequence = 0
		p.Frames = nil
		p.LastDropOperationID = ""
		p.LastDropTick = 0
		if err := s.presentation(r, p, q.Frames, ""); err != nil {
			return err
		}
	}
	return nil
}
func (s *Service) advance(ctx context.Context, r *Room) error {
	return s.advanceAt(ctx, r, s.now())
}
func (s *Service) advanceAt(ctx context.Context, r *Room, now int64) error {
	_, err := s.advanceChangedAt(ctx, r, now)
	return err
}
func (s *Service) advanceChangedAt(ctx context.Context, r *Room, now int64) (bool, error) {
	if s.ClientSimulation {
		return s.expireClients(r, now)
	}
	dirty := false
	priorPhase, priorHost, priorResult := r.Phase, r.Host, r.ResultSaved
	if r.Phase == "closed" {
		return false, nil
	}
	if r.Phase == "playing" && r.SimulationID != s.Computer.Identity() {
		return false, fail("simulation_mismatch")
	}
	type advance struct {
		deadline int64
		reason   string
		result   *ComputeResult
		err      error
	}
	plans := make([]advance, len(r.Players))
	var pending sync.WaitGroup
	// Submit at most one pool's worth per room. Remaining seats stay local
	// until a result completes, rather than spending their wait budget early.
	// The shared dispatcher still decides the winner across different rooms.
	computeSlots := make(chan struct{}, min(len(plans), computeParallelism(s.Computer)))
	for index, p := range r.Players {
		if p.Status == "playing" {
			deadline := p.LastDrop + IdleMillis
			reason := "idle"
			if p.Lease < deadline {
				deadline = p.Lease
				reason = "disconnected"
			}
			until := now
			if deadline < until {
				until = deadline
			}
			plans[index].deadline, plans[index].reason = deadline, reason
			target := int64(math.Max(0, float64(until-r.StartedAt)) * 60 / 1000)
			if target > p.State.Ticks {
				if target > p.State.Ticks+60 {
					target = p.State.Ticks + 60
				}
				// The Node pool bounds actual execution. Only independent core
				// requests overlap; results and events are applied in seat order
				// after every request has joined, before the existing transaction.
				computeSlots <- struct{}{}
				pending.Go(func() {
					defer func() { <-computeSlots }()
					plans[index].result, plans[index].err = s.compute(ctx, r, p.State, 0, target, nil)
				})
			}
		}
	}
	pending.Wait()
	for _, plan := range plans {
		if plan.err != nil {
			return false, plan.err
		}
	}
	for index, p := range r.Players {
		if p.Status == "playing" {
			plan := plans[index]
			deadline, reason := plan.deadline, plan.reason
			if q := plan.result; q != nil {
				dirty = true
				p.State = q.State
				if err := s.presentation(r, p, q.Frames, ""); err != nil {
					return false, err
				}
				if len(q.Events) > 2 {
					p.Events = q.Events
					p.EventRevision = r.Revision + 1
				}
			}
			if p.State.Phase == "over" {
				if p.State.EndReason == nil || *p.State.EndReason == "" {
					return false, fail("missing_terminal_reason")
				}
				dirty = true
				p.Status = "finished"
				p.Reason = *p.State.EndReason
			}
			if p.Status == "playing" && now >= deadline && p.State.Ticks >= int64(math.Max(0, float64(deadline-r.StartedAt))*60/1000) {
				if err := s.endPlayer(ctx, r, p, reason); err != nil {
					return false, err
				}
				dirty = true
			}
		}
		if now >= p.Lease {
			dirty = dirty || !p.Left || p.Status == "waiting"
			p.Left = true
			if p.Status == "waiting" {
				p.Status = "left"
				p.Ready = false
			}
		}
	}
	s.finish(r)
	s.host(r)
	return dirty || r.Phase != priorPhase || r.Host != priorHost || r.ResultSaved != priorResult, nil
}

// Termination uses the same core transition as physical failure, so reserved
// tools and protection cannot survive a durable terminal result.
func (s *Service) endPlayer(ctx context.Context, r *Room, p *Player, reason string) error {
	if s.ClientSimulation {
		finishClientPlayer(p, reason, "server")
		return nil
	}
	q, err := s.compute(ctx, r, p.State, 0, p.State.Ticks, &Action{Kind: "finish", Reason: reason})
	if err != nil {
		return err
	}
	if !q.Accepted || q.State.Phase != "over" || q.State.EndReason == nil || *q.State.EndReason != reason {
		return fail("terminal_transition_rejected")
	}
	p.State = q.State
	p.Status = "finished"
	p.Reason = reason
	if err := s.presentation(r, p, q.Frames, ""); err != nil {
		return err
	}
	p.Events = q.Events
	p.EventRevision = r.Revision + 1
	return nil
}

func (s *Service) host(r *Room) {
	if r.Scope != "" && r.Phase == "playing" {
		return
	}
	p := r.Player(r.Host)
	if p != nil && !p.Left {
		return
	}
	r.Host = ""
	for _, p := range r.Players {
		if !p.Left && s.onlineSession(r.Scope, p.ID) == p.Session {
			r.Host = p.ID
			break
		}
	}
}
func (s *Service) finish(r *Room) {
	if r.Phase != "playing" {
		return
	}
	for _, p := range r.Players {
		if p.Status == "playing" {
			return
		}
	}
	r.Phase = "finished"
	r.ResultSaved = true
}
func (s *Service) Execute(ctx context.Context, user, name, session string, c Command) (*Receipt, error) {
	started := time.Now()
	defer func() { s.Performance.Observe("command_total", time.Since(started)) }()
	if !validActor(ctx, user) || !ValidID(session) || !ValidID(c.OperationID) || !c.Valid() {
		return nil, fail("invalid_request")
	}
	// Actor before room everywhere: duplicate operations, competing joins and
	// socket replacement stay ordered without holding unrelated rooms.
	defer s.lockActor(scopeOf(ctx), user)()
	encoded, _ := json.Marshal(c)
	hash := sha256.Sum256(encoded)
	if old, err := s.Store.Operation(ctx, user, c.OperationID); err == nil {
		if !bytes.Equal(old.Hash, hash[:]) {
			return nil, ErrConflict
		}
		defer s.lockRoom(old.Receipt.RoomID, "command_lock_wait")()
		r, e := s.Store.Load(ctx, old.Receipt.RoomID)
		if e != nil {
			return nil, e
		}
		p := r.Player(user)
		if (p != nil && p.Session != session) || (p == nil && s.onlineSession(scopeOf(ctx), user) != session) {
			return nil, fail("session_replaced")
		}
		return &old.Receipt, nil
	} else if !errors.Is(err, ErrNotFound) {
		return nil, err
	}
	roomID := c.RoomID
	if c.Kind == "create" {
		roomID = randomID()
	} else if c.Kind == "join" && roomID == "" {
		room, err := s.Store.ByCode(ctx, strings.ToUpper(c.Code))
		if err != nil {
			return nil, err
		}
		roomID = room.ID
	}
	defer s.lockRoom(roomID, "command_lock_wait")()
	var r *Room
	var err error
	var before uint64
	if c.Kind == "create" {
		if scopeOf(ctx) != "" {
			return nil, fail("invalid_command")
		}
		if c.Mode != "single" && c.Mode != "multiplayer" {
			return nil, fail("invalid_mode")
		}
		if _, e := s.Store.ForUser(ctx, user); e == nil {
			return nil, fail("already_in_room")
		} else if !errors.Is(e, ErrNotFound) {
			return nil, e
		}
		r = &Room{ID: roomID, Code: strings.ToUpper(randomID()[:6]), Mode: c.Mode, MatchID: randomID(), Phase: "waiting", Host: user, Players: []*Player{{ID: user, Name: name, Session: session, Lease: s.now() + LeaseMillis, Status: "waiting"}}}
		if c.Mode == "single" {
			if err = s.start(ctx, r); err != nil {
				return nil, err
			}
		}
	} else {
		// Reload after acquiring the room: an earlier lookup only resolves its
		// identity and cannot be used as a transaction candidate after waiting.
		r, err = s.Store.Load(ctx, roomID)
		if err != nil {
			return nil, err
		}
		if r.Scope != scopeOf(ctx) || r.Phase == "closed" {
			return nil, fail("game_closed")
		}
		before = r.Revision
		// The command and physics catchup share one cutoff. Node computation may
		// cross several real-time frames, especially with eight separate boards.
		// Comparing against a second clock reading would reject a caught-up board.
		commandTime := s.now()
		if err = s.advanceAt(ctx, r, commandTime); err != nil {
			return nil, err
		}
		if (c.Kind != "join" || r.Scope != "") && c.MatchID != r.MatchID {
			return nil, fail("stale_match")
		}
		p := r.Player(user)
		if c.Kind == "join" {
			if r.Scope != "" && r.Host == "" && r.Phase == "finished" {
				resetRound(r, nil)
			}
			if (r.Mode != "multiplayer" && !(r.Scope != "" && r.Host == "")) || r.Phase != "waiting" {
				return nil, fail("room_not_joinable")
			}
			if _, e := s.Store.ForUser(ctx, user); e == nil {
				return nil, fail("already_in_room")
			} else if !errors.Is(e, ErrNotFound) {
				return nil, e
			}
			active := []*Player{}
			for _, q := range r.Players {
				if !q.Left {
					active = append(active, q)
				}
			}
			if len(active) >= 8 {
				return nil, fail("room_full")
			}
			r.Players = append(active, &Player{ID: user, Name: name, AvatarURL: avatarOf(ctx), Session: session, Lease: s.now() + LeaseMillis, Status: "waiting"})
			if r.Scope != "" && r.Host == "" {
				r.Host = user
			}
		} else {
			if p == nil || p.Session != session || p.Left {
				return nil, fail("not_member")
			}
			p.Lease = s.now() + LeaseMillis
			switch c.Kind {
			case "ready":
				if r.Phase != "waiting" || c.Ready == nil {
					return nil, fail("invalid_phase")
				}
				p.Ready = *c.Ready
			case "start":
				if r.Mode != "single" && r.Mode != "multiplayer" {
					return nil, fail("invalid_mode")
				}
				if r.Phase != "waiting" || r.Host != user {
					return nil, fail("not_host_or_phase")
				}
				active := []*Player{}
				for _, q := range r.Players {
					if !q.Left {
						if (r.Mode != "single" && !q.Ready) || s.onlineSession(r.Scope, q.ID) != q.Session {
							return nil, fail("not_ready")
						}
						active = append(active, q)
					}
				}
				minimum := 2
				if r.Scope != "" && r.Mode == "single" {
					minimum = 1
					if len(active) != 1 || active[0].ID != user {
						return nil, fail("player_count")
					}
				}
				if len(active) < minimum || len(active) > 8 {
					return nil, fail("player_count")
				}
				r.Players = active
				if err = s.start(ctx, r); err != nil {
					return nil, err
				}
			case "drop", "shake", "remove_fruit":
				if s.ClientSimulation {
					if err := acceptClientAction(r, p, c, commandTime); err != nil {
						return nil, err
					}
					break
				}
				action := &Action{Kind: c.Kind, X: c.X, FruitID: c.FruitID}
				if c.Kind == "remove_fruit" {
					action.OperationID = c.OperationID
				}
				if r.Phase != "playing" || p.Status != "playing" || !action.Valid() {
					return nil, fail("invalid_drop")
				}
				target := (commandTime - r.StartedAt) * 60 / 1000
				if p.State.Ticks < target {
					return nil, fail("recovering")
				}
				if p.State.ShakeUntilTick > p.State.Ticks {
					return nil, fail("shaking")
				}
				if p.State.PendingRemoval != nil {
					return nil, fail("removing")
				}
				if c.Kind != "drop" {
					if len(p.State.Fruits) == 0 {
						return nil, fail("empty_board")
					}
					if c.Kind == "shake" && p.State.ShakeRemaining <= 0 {
						return nil, fail("shake_exhausted")
					}
					if c.Kind == "remove_fruit" {
						if p.State.RemoveRemaining <= 0 {
							return nil, fail("remove_exhausted")
						}
						found := false
						for _, fruit := range p.State.Fruits {
							if fruit.ID == *c.FruitID {
								found = true
								break
							}
						}
						if !found {
							return nil, fail("fruit_not_found")
						}
					}
				}
				q, e := s.compute(ctx, r, p.State, 0, p.State.Ticks, action)
				if e != nil {
					return nil, e
				}
				if !q.Accepted {
					if c.Kind == "drop" {
						return nil, fail("drop_cooldown")
					}
					return nil, fail("action_rejected")
				}
				p.State = q.State
				if e = s.presentation(r, p, q.Frames, c.OperationID); e != nil {
					return nil, e
				}
				if c.Kind == "drop" {
					p.LastDropOperationID = c.OperationID
					p.LastDropTick = q.State.Ticks
					p.LastDrop = s.now()
				}
				p.Events = q.Events
				p.EventRevision = r.Revision + 1
			case "leave":
				p.Left = true
				p.Ready = false
				if p.Status == "playing" {
					if err := s.endPlayer(ctx, r, p, "left"); err != nil {
						return nil, err
					}
				} else if p.Status == "waiting" {
					p.Status = "left"
				}
				s.finish(r)
				s.host(r)
			case "set_mode":
				if r.Scope == "" || r.Host != user || (r.Phase != "waiting" && r.Phase != "finished") {
					return nil, fail("not_host_or_phase")
				}
				active := []*Player{}
				for _, q := range r.Players {
					if !q.Left && (c.Mode != "single" || q.ID == user) {
						active = append(active, q)
					}
				}
				resetRound(r, active)
				r.Mode = c.Mode
			case "next_round":
				if r.Phase != "finished" || r.Host != user {
					return nil, fail("not_host_or_phase")
				}
				active := []*Player{}
				for _, q := range r.Players {
					if !q.Left && s.onlineSession(r.Scope, q.ID) == q.Session {

						active = append(active, q)
					}
				}
				resetRound(r, active)
				if r.Mode == "single" && r.Scope == "" {
					if err = s.start(ctx, r); err != nil {
						return nil, err
					}
				}
			default:
				return nil, fail("invalid_command")
			}
		}
	}
	r.Revision = before + 1
	receipt := &Receipt{OperationID: c.OperationID, RoomID: r.ID, MatchID: r.MatchID, Revision: r.Revision, ActionSeq: c.ActionSeq}
	if r.Scope != "" && c.MatchID != "" && c.MatchID != r.MatchID {
		receipt.MatchID = c.MatchID
		receipt.NextMatchID = r.MatchID
	}
	if err = s.Store.Commit(ctx, before, r, &Operation{user, c.OperationID, hash[:], *receipt}); err != nil {
		return nil, err
	}
	if c.Kind == "leave" {
		s.setOnline(scopeOf(ctx), user, "")
	} else {
		s.setOnline(scopeOf(ctx), user, session)
	}
	return receipt, nil
}

// The room is a private transaction candidate until Store.Commit succeeds.
// Allocating IDs here means a failed commit or operation retry cannot publish a
// second drop or change already committed event identities.
func (s *Service) presentation(r *Room, p *Player, frames []PresentationFrame, operationID string) error {
	for _, stored := range frames {
		frame, err := stored.Decoded()
		if err != nil {
			return err
		}
		p.FrameSequence++
		frame.Sequence = p.FrameSequence
		for i := range frame.Events {
			frame.Events[i].EventID = fmt.Sprintf("%s:%s:%d:%d", r.MatchID, p.ID, frame.Sequence, i)
			if operationID != "" && frame.Events[i].OperationID == "" {
				frame.Events[i].OperationID = operationID
			}
		}
		frame, err = cacheFrame(frame)
		if err != nil {
			return err
		}
		p.Frames = append(p.Frames, frame)
	}
	if len(p.Frames) > PresentationWindow {
		p.Frames = p.Frames[len(p.Frames)-PresentationWindow:]
	}
	size := 2
	for i, frame := range p.Frames {
		if frame.encoded == nil {
			var err error
			p.Frames[i], err = cacheFrame(frame)
			if err != nil {
				return err
			}
		}
		size += len(p.Frames[i].encoded)
		if i > 0 {
			size++
		}
	}
	first := 0
	for size > PresentationWindowBytes && len(p.Frames)-first > 1 {
		size -= len(p.Frames[first].encoded) + 1
		first++
	}
	p.Frames = p.Frames[first:]
	return nil
}

func (s *Service) Attach(ctx context.Context, user, session, roomID string, names ...string) error {
	defer s.lockActor(scopeOf(ctx), user)()
	var r *Room
	var err error
	if scopeOf(ctx) != "" && roomID != "" {
		r, err = s.Store.Load(ctx, roomID)
	} else {
		r, err = s.Store.ForUser(ctx, user)
	}
	if errors.Is(err, ErrNotFound) && roomID != "" {
		r, err = s.Store.Load(ctx, roomID)
	}
	if errors.Is(err, ErrNotFound) {
		s.setOnline(scopeOf(ctx), user, session)
		return nil
	}
	if err != nil {
		return err
	}
	defer s.lockRoom(r.ID, "attach_lock_wait")()
	r, err = s.Store.Load(ctx, r.ID)
	if err != nil {
		return err
	}
	if r.Scope != scopeOf(ctx) || r.Phase == "closed" {
		return fail("game_closed")
	}
	if r.Player(user) == nil {
		s.setOnline(scopeOf(ctx), user, session)
		return nil
	}
	before := r.Revision
	if err = s.advance(ctx, r); err != nil {
		return err
	}
	p := r.Player(user)
	p.Session = session
	if scopeOf(ctx) != "" {
		p.AvatarURL = avatarOf(ctx)
	}
	if len(names) > 0 && names[0] != "" {
		p.Name = names[0]
	}
	if !p.Left {
		p.Lease = s.now() + LeaseMillis
	}
	r.Revision++
	if err = s.Store.Commit(ctx, before, r, nil); err != nil {
		return err
	}
	s.setOnline(scopeOf(ctx), user, session)
	return nil
}
func (s *Service) Heartbeat(ctx context.Context, user, session string) error {
	defer s.lockActor(scopeOf(ctx), user)()
	r, err := s.Store.ForUser(ctx, user)
	if err != nil {
		return err
	}
	defer s.lockRoom(r.ID, "heartbeat_lock_wait")()
	r, err = s.Store.Load(ctx, r.ID)
	if err != nil {
		return err
	}
	p := r.Player(user)
	if p == nil {
		return ErrNotFound
	}
	if p.Session != session {
		return fail("session_replaced")
	}
	before := r.Revision
	if err = s.advance(ctx, r); err != nil {
		return err
	}
	if p.Left {
		// An expired lease is a completed membership, not a replacement socket.
		// Commit deadlines, host transfer and any result before the API treats
		// this as a heartbeat without an active room; never renew this lease.
		r.Revision++
		if err = s.Store.Commit(ctx, before, r, nil); err != nil {
			return err
		}
		return ErrNotFound
	}
	p.Lease = s.now() + LeaseMillis
	r.Revision++
	return s.Store.Commit(ctx, before, r, nil)
}
func (s *Service) Tick(ctx context.Context) error {
	started := time.Now()
	defer func() { s.Performance.Observe("tick_total", time.Since(started)) }()
	ids, err := s.Store.List(ctx)
	if err != nil {
		return err
	}
	// Bound loaded room candidates and calculation waiters independently of
	// room count. Actual core execution is still bounded by the shared Node pool.
	jobs := make(chan int)
	errs := make([]error, len(ids))
	var pending sync.WaitGroup
	for range min(maxRoomTicks, len(ids)) {
		pending.Go(func() {
			for index := range jobs {
				errs[index] = s.tickRoom(ctx, ids[index])
			}
		})
	}
	for index := range ids {
		jobs <- index
	}
	close(jobs)
	pending.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) tickRoom(ctx context.Context, id string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	defer s.lockRoom(id, "tick_lock_wait")()
	started := time.Now()
	defer func() { s.Performance.Observe("tick_room_total", time.Since(started)) }()
	r, err := s.Store.Load(ctx, id)
	if err != nil {
		return err
	}
	before := r.Revision
	changed, err := s.advanceChangedAt(ctx, r, s.now())
	if err != nil {
		return err
	}
	if changed {
		r.Revision++
		return s.Store.Commit(ctx, before, r, nil)
	}
	return nil
}
func (s *Service) View(ctx context.Context, user, session, roomID string) (*RoomView, *SelfView, error) {
	r, err := s.ViewRoom(ctx, user, session, roomID)
	if err != nil {
		return nil, nil, err
	}
	v := r.Public()
	return &v, r.Private(user), nil
}

func (s *Service) ViewRoom(ctx context.Context, user, session, roomID string) (*Room, error) {
	var r *Room
	var err error
	if scopeOf(ctx) != "" && roomID != "" {
		r, err = s.Store.Load(ctx, roomID)
	} else {
		r, err = s.Store.ForUser(ctx, user)
	}
	if errors.Is(err, ErrNotFound) && roomID != "" {
		r, err = s.Store.Load(ctx, roomID)
	}
	if err != nil {
		return nil, err
	}
	if r.Scope != scopeOf(ctx) || r.Phase == "closed" {
		return nil, fail("game_closed")
	}
	p := r.Player(user)
	if p == nil {
		return nil, ErrNotFound
	}
	if p.Session != session {
		return nil, fail("session_replaced")
	}
	return r, nil
}

// A closed old socket cannot remove the replacement connection's presence.
func (s *Service) Disconnect(user, session string) { s.DisconnectScoped("", user, session) }

func resetRound(r *Room, players []*Player) {
	if r.ResultSaved && r.PreviousResult == nil {
		result := r.Public()
		r.PreviousResult = &result
	}
	r.Players = players
	r.MatchID = randomID()
	r.Phase = "waiting"
	r.ResultSaved = false
	r.StartedAt = 0
	r.Seed = 0
	r.SimulationID = ""
	for _, p := range players {
		p.Ready = false
		p.Status = "waiting"
		p.Reason = ""
		resetClientPlayer(p)
		p.State = nil
		p.Events = nil
		p.EventRevision = 0
		p.FrameSequence = 0
		p.Frames = nil
		p.LastDropOperationID = ""
		p.LastDropTick = 0
	}
}
