package room

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"billiards.local/server/internal/gamecontract"
	"billiards.local/server/internal/player"
)

// SetCommitGuard injects access fences without importing a control service.
func (s *Service) SetCommitGuard(g gamecontract.CommitGuard) { s.commitGuard = g }
func (s *Service) SetNamespace(prefix string)                { s.namespace = prefix }
func (s *Service) lockExternal(ctx context.Context, tx *sql.Tx, id string) error {
	if s.commitGuard != nil {
		return s.commitGuard.Lock(ctx, tx, id)
	}
	return nil
}
func (s *Service) save(ctx context.Context, tx *sql.Tx, r *Room, now int64) error {
	if s.commitGuard != nil {
		if err := s.commitGuard.Validate(ctx, tx, r.ID); err != nil {
			return err
		}
	}
	return save(ctx, tx, r, now)
}

// EnsureExternalRoom creates an empty room, never seats the loading user.
// The injected guard validates its external lifecycle and fixed release.
func (s *Service) EnsureExternalRoom(ctx context.Context, id string, epoch uint64) (*Room, error) {
	if !validID(id) || epoch == 0 || s.commitGuard == nil {
		return nil, ErrInvalid
	}
	release, e := s.acquireGate(ctx, id)
	if e != nil {
		return nil, e
	}
	defer release()
	tx, e := begin(ctx, s.db)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	if e = s.lockExternal(ctx, tx, id); e != nil {
		return nil, e
	}
	previous, e := load(ctx, tx, id)
	if e != nil && !errors.Is(e, ErrNotFound) {
		return nil, e
	}
	if previous != nil && !previous.Closed {
		if e = s.commitGuard.Validate(ctx, tx, previous.ID); e != nil {
			return nil, e
		}
		return previous, tx.Commit()
	}
	m, e := newMatchID()
	if e != nil {
		return nil, e
	}
	r := &Room{ID: id, Schema: 1, MatchID: m, Revision: 1, Versions: currentVersions(), Phase: Waiting}
	if previous != nil {
		r.Revision = previous.Revision + 1
	}
	if e = s.commitGuard.Validate(ctx, tx, r.ID); e != nil {
		return nil, e
	}
	if previous == nil {
		body, e := json.Marshal(r)
		if e != nil {
			return nil, e
		}
		_, e = tx.ExecContext(ctx, "INSERT INTO billiards_rooms(room_id,revision,due_ms,document) VALUES(?,?,0,?)", id, r.Revision, body)
		if e != nil {
			return nil, e
		}
	} else if e = save(ctx, tx, r, s.clock().UnixMilli()); e != nil {
		return nil, e
	}
	return r, tx.Commit()
}

// CloseExternalRoomTx does not wait for speculative Worker calculations. Its
// caller holds the platform scope lock; snapshot comparison fences late commits.
// Game state and results share the caller's control-state/receipt commit.
func (s *Service) CloseExternalRoomTx(ctx context.Context, tx *sql.Tx, id, reason string) ([]string, error) {
	cancelled := []string{}
	original, e := lockedSnapshot(ctx, tx, id)
	if errors.Is(e, ErrNotFound) {
		return cancelled, nil
	}
	if e != nil {
		return nil, e
	}
	r := original.room
	if r.Closed {
		return cancelled, nil
	}
	if r.Phase != Waiting && r.Phase != Finished {
		cancelled = append(cancelled, r.MatchID)
		cancellationReason := "play_ended"
		if reason == "release_drained" {
			cancellationReason = "release_drained"
		}
		if e = recordCancellation(ctx, tx, id, r.MatchID, cancellationReason, s.clock().UnixMilli()); e != nil {
			return cancelled, e
		}
	}
	if e = r.resetMatch(); e != nil {
		return nil, e
	}
	r.Seats = [2]string{}
	r.Profiles = [2]*player.Profile{}
	r.SeatSessions = [2]string{}
	r.SeatExpiresMS = [2]int64{}
	r.Closed = true
	r.Revision++
	if e = s.save(ctx, tx, r, s.clock().UnixMilli()); e != nil {
		return nil, e
	}
	return cancelled, nil
}
