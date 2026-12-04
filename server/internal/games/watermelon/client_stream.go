package watermelon

import (
	"context"
	"encoding/json"
	"time"

	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
)

func (s *stream) checkpoint(ctx context.Context, v gamecontract.Access, raw json.RawMessage) error {
	var q struct {
		Kind   string                `json:"kind"`
		Match  string                `json:"matchId"`
		Report game.CheckpointReport `json:"checkpoint"`
	}
	if len(raw) > game.MaxCheckpointBytes+1024 || strict(raw, &q) != nil || !game.ValidID(q.Match) {
		return gamecontract.Error("invalid_request")
	}
	defer s.module.lockActor(v)()
	if !s.module.connected(v) {
		return gamecontract.Error("session_replaced")
	}
	seq, err := s.module.rooms.SubmitCheckpoint(contextFor(ctx, v), v.InternalRoom, q.Match, v.UID, clientFor(v), q.Report)
	if err != nil {
		return mapped(err)
	}
	body, err := json.Marshal(map[string]any{"kind": "checkpoint_ack", "matchId": q.Match, "stateSeq": seq})
	if err != nil {
		return err
	}
	s.clientAck = &gamecontract.StreamEvent{Payload: body}
	return nil
}

func (s *stream) clientNext(r *game.Room, target, viewer string, aimX float64, now time.Time) (*gamecontract.StreamEvent, error) {
	if s.clientAck != nil {
		return s.clientAck, nil
	}
	p := r.Player(target)
	if p == nil {
		return nil, nil
	}
	watch := target != viewer
	fp, reset := s.clientFrame(r, p, watch, aimX, now)
	if s.initialized && fp == s.fingerprint && !reset {
		return nil, nil
	}
	view := r.ClientView(p, s.cursor.Sequence, reset)
	envelope := map[string]any{"kind": "self_board", "matchId": r.MatchID, "serverTimeMs": now.UnixMilli(), "reset": reset, "board": view}
	if watch {
		envelope["kind"], envelope["subscriptionId"], envelope["targetUserId"], envelope["aimX"] =
			"watch_board", s.subscription, target, aimX
	}
	body, err := json.Marshal(envelope)
	if err != nil {
		return nil, err
	}
	s.pending = &gamecontract.StreamEvent{Payload: body}
	s.pendingCursor = game.PresentationCursor{MatchID: r.MatchID, Sequence: p.ActionSeq, Initialized: true}
	s.pendingFingerprint = fp
	if reset {
		s.pendingClientSnapshot = now
	}
	return s.pending, nil
}

func (s *stream) clientFrame(r *game.Room, p *game.Player, watch bool, aimX float64, now time.Time) (streamFingerprint, bool) {
	missing := s.cursor.Sequence < p.IncludedActionSeq &&
		(len(p.Actions) == 0 || p.Actions[0].Sequence > s.cursor.Sequence+1)
	reset := !s.initialized || s.cursor.MatchID != r.MatchID || missing
	// The private stream advertises checkpoint watermarks without echoing a
	// player's own checkpoint, except when it must rebuild its baseline.
	if !watch && s.initialized && s.cursor.MatchID == r.MatchID {
		reset = false
	}
	// Deliver any retained actions the checkpoint covers first. A routine
	// baseline excludes those actions, so sending it first would skip replay.
	if watch && !reset && s.cursor.Sequence >= p.IncludedActionSeq &&
		p.StateSeq != s.lastClientStateSeq && (now.Sub(s.lastClientSnapshot) >= 5*time.Second || p.Status != "playing") {
		reset = true
	}
	return streamFingerprint{Target: p.ID, MatchID: r.MatchID, AimX: aimX, Revision: p.StateSeq, Sequence: p.ActionSeq, HasSelf: p.Status == "playing"}, reset
}
