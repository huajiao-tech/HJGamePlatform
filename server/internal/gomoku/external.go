package gomoku

import (
	"billiards.local/server/internal/gamecontract"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
)

// Platform rooms use the common lifecycle, never the standalone Live lease.
func (s *Service) SetCommitGuard(g gamecontract.CommitGuard) {
	s.commitGuard = g
	s.namespace = "gpr2-"
}
func (s *Service) lockExternal(ctx context.Context, tx *sql.Tx, id string) error {
	if s.commitGuard != nil {
		return s.commitGuard.Lock(ctx, tx, id)
	}
	return nil
}
func (s *Service) EnsureExternalRoom(ctx context.Context, id string, epoch uint64) error {
	if s.commitGuard == nil || !ValidID(id) || epoch == 0 {
		return ErrInvalid
	}
	tx, err := s.begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, id); err != nil {
		return err
	}
	old, err := readRoom(ctx, tx, id, true)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	instance := strconv.FormatUint(epoch, 10)
	if old != nil && old.Phase != "closed" {
		if old.InstanceID != instance {
			return ErrClosed
		}
		return tx.Commit()
	}
	if old != nil && compareInstance(instance, old.InstanceID) <= 0 {
		return ErrStale
	}
	r := NewRoom(id, instance)
	r.ControlVersion = 2
	if err = s.commitGuard.Validate(ctx, tx, id); err != nil {
		return err
	}
	if old != nil {
		r.Revision = old.Revision + 1
		if err = s.save(ctx, tx, r); err != nil {
			return err
		}
		return tx.Commit()
	}
	body, err := json.Marshal(r)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO gomoku_rooms(room_id,revision,due_ms,document) VALUES(?,?,?,?)", id, r.Revision, r.Due(), body); err != nil {
		return err
	}
	return tx.Commit()
}

// Close participates in the caller's control/receipt transaction. No nested commit.
func (s *Service) CloseExternalRoomTx(ctx context.Context, tx *sql.Tx, id string) ([]string, error) {
	cancelled := []string{}
	r, err := readRoom(ctx, tx, id, true)
	if errors.Is(err, ErrNotFound) {
		return cancelled, nil
	}
	if err != nil {
		return nil, err
	}
	if r.Phase == "closed" {
		return cancelled, nil
	}
	now := s.Now().UnixMilli()
	if r.active() {
		cancelled = append(cancelled, r.MatchID)
		r.finish("instance_closed", -1, nil, now)
	}
	r.Phase = "closed"
	r.Seats = [2]*Seat{}
	r.event("closed", -1, now, "")
	return cancelled, s.save(ctx, tx, r)
}
func (s *Service) Revision(ctx context.Context, id string) (uint64, error) {
	var v uint64
	err := s.DB.QueryRowContext(ctx, "SELECT revision FROM gomoku_rooms WHERE room_id=?", id).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return v, err
}
