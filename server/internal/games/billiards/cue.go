package billiards

import (
	"billiards.local/server/internal/cue"
	"billiards.local/server/internal/gamecontract"
	"billiards.local/server/internal/room"
	"encoding/json"
	"sync"
	"time"
)

type cuePeer struct {
	order    uint64
	stream   string
	session  Session
	revision uint64
	inputSeq uint64
	sentAt   time.Time
	visible  bool
	pending  *platformCue
	wake     chan struct{}
}
type platformCue struct {
	pose       cue.Pose
	at         int64
	generation uint64
	owner      uint64
}
type platformCueRoom struct {
	generation     uint64
	revision, turn uint64
	match          string
	actor          int
	seats, clients [2]string
	departed       [2]bool
	expires        [2]int64
	deadline       int64
	owner          [2]uint64
	sequence       uint64
	last           *platformCue
	peers          map[*cuePeer]bool
}
type cueHub struct {
	mu    sync.Mutex
	next  uint64
	rooms map[string]*platformCueRoom
}

func newCueHub() *cueHub { return &cueHub{rooms: map[string]*platformCueRoom{}} }
func (h *cueHub) peer(stream string) *cuePeer {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.next++
	return &cuePeer{order: h.next, stream: stream, wake: make(chan struct{}, 1)}
}
func (h *cueHub) bind(p *cuePeer, v Session) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if p.session.InternalRoom != "" && (p.session.InternalRoom != v.InternalRoom || p.session.RoomGeneration != v.RoomGeneration) {
		h.removeLocked(p)
	}
	p.session = v
	r := h.rooms[v.InternalRoom]
	if r == nil {
		r = &platformCueRoom{actor: -1, peers: map[*cuePeer]bool{}}
		h.rooms[v.InternalRoom] = r
	}
	r.peers[p] = true
}
func (h *cueHub) removeLocked(p *cuePeer) {
	r := h.rooms[p.session.InternalRoom]
	if r != nil {
		if r.last != nil && r.last.owner == p.order {
			hidden := *r.last
			hidden.pose.Visible = false
			hidden.at = time.Now().UnixMilli()
			r.sequence++
			hidden.pose.Seq = r.sequence
			h.queue(r, p, &hidden)
			r.last = nil
		}
		delete(r.peers, p)
		if len(r.peers) == 0 {
			delete(h.rooms, p.session.InternalRoom)
		}
	}
	p.pending = nil
}
func (h *cueHub) remove(p *cuePeer) { h.mu.Lock(); defer h.mu.Unlock(); h.removeLocked(p) }

// Only authoritative state reads update this cache. Poses never read a room document or renew a lease.
func (h *cueHub) remember(v Session, s *room.Room) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[v.InternalRoom]
	if r == nil {
		return
	}
	if r.generation == v.RoomGeneration && s.Revision < r.revision {
		return
	}
	for i := range r.owner {
		if r.generation != v.RoomGeneration || r.seats[i] != s.Seats[i] || r.clients[i] != s.SeatSessions[i] {
			r.owner[i] = 0
		}
	}
	changed := r.generation != v.RoomGeneration || r.revision != s.Revision || r.match != s.MatchID
	r.generation, r.revision, r.turn, r.match = v.RoomGeneration, s.Revision, s.TurnID, s.MatchID
	r.seats, r.clients, r.departed, r.expires, r.deadline = s.Seats, s.SeatSessions, s.Departed, s.SeatExpiresMS, s.DeadlineMS
	r.actor = -1
	if !s.Closed && s.Phase == room.Aiming && s.Snapshot != nil && s.Snapshot.Rules != nil {
		r.actor = int(s.Snapshot.Rules.Turn)
	}
	if changed || r.actor < 0 {
		r.last = nil
		for p := range r.peers {
			p.pending = nil
		}
	}
	for p := range r.peers {
		if p.session.RoomGeneration != r.generation {
			continue
		}
		for i := range r.seats {
			if p.session.Subject == r.seats[i] && p.session.ClientID == r.clients[i] && p.order > r.owner[i] {
				r.owner[i] = p.order
			}
		}
	}
}
func (h *cueHub) observed(p *cuePeer, revision uint64) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p.revision = revision
	if r := h.rooms[p.session.InternalRoom]; r != nil && r.last != nil && r.last.pose.Revision == revision && r.last.owner != p.order {
		p.pending = r.last
		select {
		case p.wake <- struct{}{}:
		default:
		}
	}
}

// Bound incoming presentation work before doing ordinary fresh session authorization.
func (h *cueHub) allow(p *cuePeer, c cue.Input, now time.Time) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if !c.Valid() || c.Seq <= p.inputSeq {
		return false
	}
	if !c.Visible && !p.visible {
		return false
	}
	if c.Visible && p.visible && !p.sentAt.IsZero() && now.Sub(p.sentAt) < time.Second/20 {
		return false
	}
	p.inputSeq, p.sentAt, p.visible = c.Seq, now, c.Visible
	return true
}
func (h *cueHub) publish(p *cuePeer, v Session, c cue.Input, now time.Time) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.rooms[v.InternalRoom]
	if r == nil {
		return
	}
	a := r.actor
	if a < 0 || a > 1 || r.generation != v.RoomGeneration || r.match != c.MatchID || r.revision != c.Revision || r.turn != c.TurnID || r.deadline <= now.UnixMilli() || r.departed[a] || r.expires[a] <= now.UnixMilli() || r.seats[a] != v.Subject || r.clients[a] != v.ClientID || r.owner[a] != p.order {
		return
	}
	r.sequence++
	pose := cue.Pose{Input: c, UserID: v.UID, ClientID: v.ClientID, StreamID: p.stream}
	pose.Seq = r.sequence
	message := &platformCue{pose: pose, at: now.UnixMilli(), generation: r.generation, owner: p.order}
	r.last = message
	h.queue(r, p, message)
}
func (h *cueHub) queue(r *platformCueRoom, sender *cuePeer, message *platformCue) {
	for receiver := range r.peers {
		if receiver == sender || receiver.session.RoomGeneration != r.generation || receiver.revision != r.revision {
			continue
		}
		receiver.pending = message
		select {
		case receiver.wake <- struct{}{}:
		default:
		}
	}
}

func (h *cueHub) drain(p *cuePeer, now time.Time) *platformCue {
	h.mu.Lock()
	defer h.mu.Unlock()
	m := p.pending
	p.pending = nil
	if m == nil {
		return nil
	}
	r := h.rooms[p.session.InternalRoom]
	if r == nil || r.actor < 0 || r.generation != m.generation || p.session.RoomGeneration != m.generation || p.revision != m.pose.Revision || r.revision != m.pose.Revision || r.match != m.pose.MatchID || r.turn != m.pose.TurnID || r.deadline <= now.UnixMilli() || m.at+cue.TTLMillis <= now.UnixMilli() {
		return nil
	}
	a := r.actor
	if a > 1 || r.departed[a] || r.expires[a] <= now.UnixMilli() || r.clients[a] != m.pose.ClientID || r.owner[a] != m.owner {
		return nil
	}
	return m
}

// Session is only the non-secret access view used by the realtime extension.
type Session = gamecontract.Access
type Scope = gamecontract.Scope

type realtimePeer struct {
	hub  *cueHub
	peer *cuePeer
}

func (m *Module) NewPeer(id string) gamecontract.RealtimePeer {
	return &realtimePeer{m.cues, m.cues.peer(id)}
}
func (p *realtimePeer) Wake() <-chan struct{}      { return p.peer.wake }
func (p *realtimePeer) Bind(v gamecontract.Access) { p.hub.bind(p.peer, v) }
func (p *realtimePeer) Observed(v uint64)          { p.hub.observed(p.peer, v) }
func (p *realtimePeer) Allow(kind string, raw json.RawMessage, now time.Time) bool {
	var q cue.Input
	return kind == "cue_pose" && json.Unmarshal(raw, &q) == nil && p.hub.allow(p.peer, q, now)
}
func (p *realtimePeer) Publish(v gamecontract.Access, kind string, raw json.RawMessage, now time.Time) {
	var q cue.Input
	if kind == "cue_pose" && json.Unmarshal(raw, &q) == nil && q.Valid() {
		p.hub.publish(p.peer, v, q, now)
	}
}
func (p *realtimePeer) Drain(now time.Time) (gamecontract.Event, bool) {
	m := p.hub.drain(p.peer, now)
	if m == nil {
		return gamecontract.Event{}, false
	}
	return gamecontract.Event{Kind: "cue_pose", Data: m.pose, At: m.at}, true
}
func (p *realtimePeer) Close() { p.hub.remove(p.peer) }
