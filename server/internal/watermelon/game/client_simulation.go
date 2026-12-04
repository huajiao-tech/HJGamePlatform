package game

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"strconv"
)

const MaxCheckpointBytes = 64 << 10
const maxClientInteger = 1<<53 - 1
const maxActions = 64
const maxActionBytes = 32 << 10

type ClientAction struct {
	Sequence uint64   `json:"actionSeq"`
	Tick     int64    `json:"tick"`
	Kind     string   `json:"kind"`
	X        *float64 `json:"x,omitempty"`
	FruitID  *int     `json:"fruitId,omitempty"`
}

type CheckpointReport struct {
	StateSeq          uint64     `json:"stateSeq"`
	IncludedActionSeq uint64     `json:"includedActionSeq"`
	Tick              int64      `json:"tick"`
	State             Simulation `json:"state"`
}

type LockedScore struct {
	Source            string `json:"source"`
	StateSeq          uint64 `json:"stateSeq"`
	IncludedActionSeq uint64 `json:"includedActionSeq"`
	Tick              int64  `json:"tick"`
	Score             int    `json:"score"`
}

func NewClientSimulation(store Store) *Service {
	s := New(store, nil)
	s.ClientSimulation = true
	if sql, ok := store.(*SQLStore); ok {
		sql.ClientSimulation = true
	}
	return s
}

func resetClientPlayer(p *Player) {
	p.State = nil
	p.Actions = nil
	p.ActionSeq, p.StateSeq, p.IncludedActionSeq, p.NextClientDropTick = 0, 0, 0, 0
	p.Final = nil
	p.LastDropTick, p.LastDropOperationID = 0, ""
}

func finishClientPlayer(p *Player, reason, source string) {
	p.Status, p.Reason = "finished", reason
	p.Final = &LockedScore{Source: source, StateSeq: p.StateSeq, IncludedActionSeq: p.IncludedActionSeq}
	if p.State != nil {
		p.Final.Tick, p.Final.Score = p.State.Ticks, p.State.Score
	}
}

func (s *Service) expireClients(r *Room, now int64) (bool, error) {
	if r.Phase == "closed" {
		return false, nil
	}
	if r.Phase == "playing" && r.SimulationID != ClientCoreID {
		return false, fail("simulation_mismatch")
	}
	changed := false
	for _, p := range r.Players {
		deadline, reason := p.LastDrop+IdleMillis, "idle"
		if p.Lease < deadline {
			deadline, reason = p.Lease, "disconnected"
		}
		if p.Status == "playing" && now >= deadline {
			finishClientPlayer(p, reason, "server")
			changed = true
		}
		if now >= p.Lease && (!p.Left || p.Status == "waiting") {
			p.Left = true
			if p.Status == "waiting" {
				p.Status, p.Ready = "left", false
			}
			changed = true
		}
	}
	phase, host := r.Phase, r.Host
	s.finish(r)
	s.host(r)
	return changed || phase != r.Phase || host != r.Host, nil
}

func maxClientTick(r *Room, now int64) int64 {
	// Allow one 100ms transport interval for the client's clock estimate.
	return max(0, (now-r.StartedAt)*60/1000) + 6
}

func acceptClientAction(r *Room, p *Player, c Command, now int64) error {
	if r.Phase != "playing" || p.Status != "playing" {
		return fail("invalid_drop")
	}
	if p.State == nil {
		return fail("checkpoint_required")
	}
	if c.ActionSeq != p.ActionSeq+1 || c.Tick == nil || *c.Tick < p.State.Ticks || *c.Tick > maxClientTick(r, now) {
		return fail("action_sequence")
	}
	a := ClientAction{Sequence: c.ActionSeq, Tick: *c.Tick, Kind: c.Kind, X: c.X, FruitID: c.FruitID}
	if len(p.Actions) > 0 && a.Tick < p.Actions[len(p.Actions)-1].Tick {
		return fail("action_sequence")
	}
	if c.Kind == "drop" {
		if c.X == nil || !finite(*c.X) || *c.X < 0 || *c.X > 584 {
			return fail("invalid_request")
		}
		if a.Tick < p.NextClientDropTick {
			return fail("drop_cooldown")
		}
	}
	tail := p.Actions
	// Keep covered actions available to watchers until their space is needed.
	// A checkpoint must cover any action we evict from the replay window.
	if len(tail) >= maxActions {
		evict := len(tail) - maxActions + 1
		if tail[evict-1].Sequence > p.IncludedActionSeq {
			return fail("checkpoint_required")
		}
		tail = tail[evict:]
	}
	tail = append(tail, a)
	b, err := json.Marshal(tail)
	if err != nil || len(b) > maxActionBytes {
		return fail("checkpoint_required")
	}
	p.Actions, p.ActionSeq = tail, a.Sequence
	if c.Kind == "drop" {
		p.LastDrop, p.LastDropTick, p.NextClientDropTick = now, a.Tick, a.Tick+23
	}
	return nil
}

func boundedPose(value float64) bool { return finite(value) && math.Abs(value) <= 1e6 }

func finite(value float64) bool { return !math.IsNaN(value) && !math.IsInf(value, 0) }

func validateCheckpoint(r *Room, p *Player, report CheckpointReport, now int64) error {
	s := report.State
	if report.StateSeq == 0 || report.StateSeq > maxClientInteger || report.IncludedActionSeq != p.ActionSeq ||
		s.Ticks != report.Tick || s.Ticks < 0 || s.Ticks > maxClientTick(r, now) ||
		s.Schema != 3 || s.RulesVersion != 5 || s.Seed != r.Seed || s.Score < 0 || s.Score > maxClientInteger ||
		s.Fruits == nil || len(s.Fruits) > 160 || s.CurrentLevel < 0 || s.CurrentLevel > 4 || s.NextLevel < 0 || s.NextLevel > 4 ||
		s.Drops < 0 || s.Drops > maxClientInteger || s.NextID < 1 || s.NextID > maxClientInteger ||
		s.HighestLevel < 0 || s.HighestLevel > 10 || s.Watermelons < 0 || s.Watermelons > maxClientInteger ||
		s.ShakeRemaining < 0 || s.ShakeRemaining > 3 || s.RemoveRemaining < 0 || s.RemoveRemaining > 3 ||
		s.NextDropTick < 0 || s.NextDropTick > s.Ticks+23 || s.NextDropTick != p.NextClientDropTick || s.ShakeUntilTick < 0 || s.ShakeUntilTick > s.Ticks+132 {
		return fail("invalid_checkpoint")
	}
	if (s.ShakeUntilTick == 0) != (s.ShakeRemaining == 3) ||
		(s.ShakeUntilTick != 0 && s.ShakeUntilTick < 132) ||
		(s.ShakeProtected && s.ShakeUntilTick == 0) ||
		(s.Phase == "playing" && s.ShakeUntilTick > s.Ticks && !s.ShakeProtected) ||
		s.ComboCount < 0 || s.ComboCount > maxClientInteger ||
		(s.ComboCount == 0 && s.LastMergeTick != -181) ||
		(s.ComboCount != 0 && (s.LastMergeTick < 0 || s.LastMergeTick > s.Ticks || s.Ticks-s.LastMergeTick >= 60 || s.Phase != "playing")) {
		return fail("invalid_checkpoint")
	}
	if s.Phase == "playing" {
		if s.EndReason != nil {
			return fail("invalid_checkpoint")
		}
	} else if s.Phase != "over" || s.EndReason == nil || (*s.EndReason != "spill" && *s.EndReason != "capacity") ||
		s.ShakeProtected || s.PendingRemoval != nil {
		return fail("invalid_checkpoint")
	}
	if p.State == nil {
		if s.Ticks != 0 || s.Phase != "playing" || len(s.Fruits) != 0 || s.Score != 0 || s.Drops != 0 {
			return fail("invalid_checkpoint")
		}
	} else if s.Ticks < p.State.Ticks || s.Score < p.State.Score {
		return fail("invalid_checkpoint")
	}
	if len(p.Actions) > 0 && s.Ticks < p.Actions[len(p.Actions)-1].Tick {
		return fail("invalid_checkpoint")
	}
	ids := make(map[int]struct{}, len(s.Fruits))
	for _, f := range s.Fruits {
		if _, dup := ids[f.ID]; dup || f.ID <= 0 || f.ID >= s.NextID || f.Level < 0 || f.Level > 10 ||
			!boundedPose(f.X) || !boundedPose(f.Y) || !boundedPose(f.VX) || !boundedPose(f.VY) || !boundedPose(f.Angle) ||
			!boundedPose(f.AngularVelocity) || !finite(f.BornAt) || f.BornAt < 0 || f.BornAt > float64(s.Ticks)*(1.0/60) {
			return fail("invalid_checkpoint")
		}
		ids[f.ID] = struct{}{}
	}
	if pending := s.PendingRemoval; pending != nil {
		_, exists := ids[pending.ID]
		if !exists || pending.StartedTick < 0 || pending.StartedTick > s.Ticks || pending.ImpactTick <= s.Ticks ||
			s.RemoveRemaining == 3 || s.ShakeUntilTick > s.Ticks || pending.ImpactTick != pending.StartedTick+48 || len(pending.OperationID) < 3 || pending.OperationID[:2] != "a-" {
			return fail("invalid_checkpoint")
		}
		seq, err := strconv.ParseUint(pending.OperationID[2:], 10, 64)
		if err != nil || seq == 0 || seq > p.ActionSeq || pending.OperationID != "a-"+strconv.FormatUint(seq, 10) {
			return fail("invalid_checkpoint")
		}
	}
	return nil
}

// SubmitCheckpoint uses the same actor, room and SQL transaction ordering as commands.
func (s *Service) SubmitCheckpoint(ctx context.Context, roomID, matchID, user, session string, report CheckpointReport) (uint64, error) {
	started := s.Clock()
	defer func() { s.Performance.Observe("checkpoint_submit", s.Clock().Sub(started)) }()
	if !s.ClientSimulation {
		return 0, fail("invalid_request")
	}
	body, err := json.Marshal(report.State)
	if err != nil || len(body) > MaxCheckpointBytes {
		return 0, fail("invalid_checkpoint")
	}
	defer s.lockActor(scopeOf(ctx), user)()
	defer s.lockRoom(roomID, "checkpoint_lock_wait")()
	r, err := s.Store.Load(ctx, roomID)
	if err != nil {
		return 0, err
	}
	if r.Scope != scopeOf(ctx) || r.Phase == "closed" {
		return 0, fail("game_closed")
	}
	if r.MatchID != matchID {
		return 0, fail("stale_match")
	}
	p := r.Player(user)
	if p == nil || p.Session != session {
		return 0, fail("not_member")
	}
	if report.StateSeq != 0 && report.StateSeq == p.StateSeq {
		previous, err := json.Marshal(p.State)
		if err != nil || report.IncludedActionSeq != p.IncludedActionSeq || report.Tick != p.State.Ticks || !bytes.Equal(previous, body) {
			return 0, ErrConflict
		}
		return p.StateSeq, nil
	}
	if report.StateSeq < p.StateSeq {
		return 0, fail("stale_checkpoint")
	}

	now := s.now()
	changed, err := s.expireClients(r, now)
	if err != nil {
		return 0, err
	}
	if p.Left || p.Status != "playing" {
		if changed {
			r.Revision++
			if err = s.Store.Commit(ctx, r.Revision-1, r, nil); err != nil {
				return 0, err
			}
		}
		return 0, fail("invalid_phase")
	}
	if err = validateCheckpoint(r, p, report, now); err != nil {
		return 0, err
	}
	p.State, p.StateSeq, p.IncludedActionSeq = &report.State, report.StateSeq, report.IncludedActionSeq
	if report.State.Phase == "over" {
		finishClientPlayer(p, *report.State.EndReason, "client")
		s.finish(r)
		s.host(r)
	}
	r.Revision++
	return p.StateSeq, s.Store.Commit(ctx, r.Revision-1, r, nil)
}

type ClientBoard struct {
	Status            string         `json:"status"`
	Reason            string         `json:"reason,omitempty"`
	Seed              uint32         `json:"seed"`
	StartedAt         int64          `json:"startedAt"`
	Revision          uint64         `json:"revision"`
	ActionSeq         uint64         `json:"actionSeq"`
	StateSeq          uint64         `json:"stateSeq"`
	IncludedActionSeq uint64         `json:"includedActionSeq"`
	CommittedTick     int64          `json:"committedTick"`
	State             *Simulation    `json:"state,omitempty"`
	Actions           []ClientAction `json:"actions"`
}

func (r *Room) ClientView(p *Player, after uint64, baseline bool) ClientBoard {
	view := ClientBoard{Status: p.Status, Reason: p.Reason, Seed: r.Seed, StartedAt: r.StartedAt, Revision: r.Revision,
		ActionSeq: p.ActionSeq, StateSeq: p.StateSeq, IncludedActionSeq: p.IncludedActionSeq, Actions: []ClientAction{}}
	if p.State != nil {
		view.CommittedTick = p.State.Ticks
	}
	if len(p.Actions) > 0 {
		view.CommittedTick = max(view.CommittedTick, p.Actions[len(p.Actions)-1].Tick)
	}
	if baseline {
		view.State = p.State
		after = p.IncludedActionSeq
	}
	for _, action := range p.Actions {
		if action.Sequence > after {
			view.Actions = append(view.Actions, action)
		}
	}
	return view
}
