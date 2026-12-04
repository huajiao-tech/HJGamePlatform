package room

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"time"

	pb "billiards.local/server/gen/worker/v1"
)

// A dropped transport retains its seat briefly. The deadline is persisted so
// process death does not turn an abandoned seat into an immortal reservation.
const SeatLeaseMillis int64 = 90_000

func newMatchID() (string, error) {
	token := make([]byte, 16)
	if _, err := rand.Read(token); err != nil {
		return "", err
	}
	return "m-" + hex.EncodeToString(token), nil
}

func (r *Room) captain() int {
	for i, user := range r.Seats {
		if user != "" && !r.Departed[i] {
			return i
		}
	}
	return -1
}

func (r *Room) clearSeat(actor int) {
	r.Seats[actor] = ""
	r.Profiles[actor] = nil
	r.Ready[actor] = false
	r.SeatSessions[actor] = ""
	r.SeatExpiresMS[actor] = 0
	r.Departed[actor] = false
}

func (r *Room) resetMatch() error {
	id, err := newMatchID()
	if err != nil {
		return err
	}
	r.MatchID = id
	r.Versions = currentVersions()
	r.TurnID = 0
	r.Ready = [2]bool{}
	r.Participants = [2]string{}
	r.Departed = [2]bool{}
	r.Phase = Waiting
	r.Snapshot = nil
	r.Trajectory = nil
	r.PlaybackStartMS = 0
	r.PlaybackEndMS = 0
	r.DeadlineMS = 0
	r.PendingForfeit = nil
	r.ForfeitReason = ""
	r.Result = nil
	return nil
}

func (s *Service) depart(ctx context.Context, computer Computer, r *Room, actor int, reason string) error {
	// Legacy persisted matches predate participants; preserve their result identities.
	if r.Phase != Waiting && r.Participants == [2]string{} {
		r.Participants = r.Seats
	}
	if r.Phase == Waiting || r.Phase == Finished {
		r.clearSeat(actor)
		return nil
	}
	r.Departed[actor] = true
	r.Ready[actor] = false
	r.SeatSessions[actor] = ""
	r.SeatExpiresMS[actor] = 0
	if r.PendingForfeit != nil {
		return nil
	}
	r.ForfeitReason = reason
	if r.Phase == Playing {
		v := uint32(actor)
		r.PendingForfeit = &v
		return nil
	}
	q := request(r, actor, "sys-depart")
	q.Command = &pb.ExecuteRequest_Resignation{Resignation: &pb.Resignation{}}
	out, err := computer.Execute(ctx, q)
	if err != nil {
		return err
	}
	r.Snapshot = out.After
	s.finish(r)
	return nil
}

// Presence can claim only the authenticated user's existing seat. Heartbeats
// cannot reclaim a newer session; only an explicit enter/sync may take over.
func (s *Service) Presence(ctx context.Context, user, id, session string, claim bool) (*Room, error) {
	if !validID(user) || !validID(id) || !validID(session) {
		return nil, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	// Heartbeats must not queue behind a long physics calculation. Its short
	// row transaction is independently fenced by the command's snapshot check.
	tx, err := begin(ctx, s.db)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, id); err != nil {
		return nil, err
	}
	r, err := load(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if r.closedAt(s.clock().UnixMilli()) {
		return nil, ErrClosed
	}
	if !currentMode(r.Versions) {
		return r, nil
	}
	changed := false
	actor := r.Seat(user)
	if actor >= 0 && (claim || r.SeatSessions[actor] == session) {
		now := s.clock().UnixMilli()
		if r.SeatSessions[actor] != session {
			r.Revision++
			r.SeatSessions[actor] = session
			changed = true
		}
		// A 90-second lease needs only one persisted renewal per 30 seconds.
		if r.SeatExpiresMS[actor] <= now+60_000 {
			r.SeatExpiresMS[actor] = now + SeatLeaseMillis
			changed = true
		}
	}
	if !changed {
		return r, nil
	}
	if err = s.save(ctx, tx, r, s.clock().UnixMilli()); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return r, nil
}

// Exit is independent of stale aim revisions, but fenced by both match and
// seat session. A delayed close from an old host cannot evict its replacement.
func (s *Service) Exit(ctx context.Context, user, id, match, session string) (*Room, error) {
	if !validID(user) || !validID(id) || !validID(match) || !validID(session) {
		return nil, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	r, _, err := s.mutate(ctx, id, false, func(r *Room, computer Computer) (bool, bool, error) {
		if r.Closed || !currentMode(r.Versions) {
			return false, false, nil
		}
		actor := r.Seat(user)
		if r.MatchID != match || actor < 0 || r.SeatSessions[actor] != session {
			return false, false, nil
		}
		changed, err := s.advance(ctx, computer, r)
		if err != nil {
			return false, false, err
		}
		actor = r.Seat(user)
		if actor >= 0 {
			if err = s.depart(ctx, computer, r, actor, "leave"); err != nil {
				return false, false, err
			}
			r.Revision++
			changed = true
		}
		return changed, false, nil
	})
	return r, err
}

// The gateway must verify room-scoped credentials before querying history.
func (s *Service) Result(ctx context.Context, user, id, match string) (*Result, error) {
	if !validID(user) || !validID(id) || !validID(match) {
		return nil, ErrInvalid
	}
	var body []byte
	err := s.db.QueryRowContext(ctx, "SELECT document FROM billiards_results WHERE room_id=? AND match_id=?", id, match).Scan(&body)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var result Result
	if err = json.Unmarshal(body, &result); err != nil {
		return nil, err
	}
	if result.MatchID != match || result.Status == "cancelled" && (result.Winner != "" || result.Loser != "" || result.Reason == "") || result.Status != "cancelled" && (!validID(result.Winner) || !validID(result.Loser) || result.Winner == result.Loser) {
		return nil, ErrInvalid
	}
	return &result, nil
}
