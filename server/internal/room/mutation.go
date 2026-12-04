package room

import (
	"context"
	"fmt"
	"time"
)

// mutate performs all potentially slow Worker calls against a committed
// snapshot. The short commit transaction fences every field of the original
// row, including lease-only updates which do not increment revision.
func (s *Service) mutate(ctx context.Context, id string, due bool, prepare func(*Room, Computer) (changed, clearDue bool, err error)) (*Room, bool, error) {
	release, err := s.acquireGate(ctx, id)
	if err != nil {
		return nil, false, err
	}
	defer release()
	for attempt := 0; attempt < 3; attempt++ {
		if err = ctx.Err(); err != nil {
			return nil, false, err
		}
		original, err := readSnapshot(ctx, s.db, id)
		if err != nil {
			return nil, false, err
		}
		stage := s.stage(ctx, due)
		changed, clearDue, err := prepare(original.room, stage)
		stage.Close()
		if err != nil {
			return nil, false, err
		}
		if !changed && !clearDue {
			return original.room, false, nil
		}
		committed, conflict, err := s.commitMutation(ctx, original, changed, clearDue)
		if conflict {
			continue
		}
		if err != nil {
			// Never publish speculative state after an uncertain COMMIT. A
			// read-lock waits for the old transaction and yields authority.
			readCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			latest, readErr := s.readLockedRoom(readCtx, id)
			cancel()
			if readErr != nil {
				return nil, false, fmt.Errorf("mutation outcome unknown: %w", readErr)
			}
			if !original.same(latest) {
				// Another writer can change the row even if our COMMIT failed.
				// The latest row is safe to broadcast, but cannot prove success.
				return latest.room, latest.revision != original.revision, fmt.Errorf("mutation outcome unknown: %w", err)
			}
			return nil, false, err
		}
		return committed, changed, nil
	}
	return nil, false, ErrStale
}

func (s *Service) commitMutation(ctx context.Context, original *roomSnapshot, changed, clearDue bool) (*Room, bool, error) {
	tx, err := begin(ctx, s.db)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, original.room.ID); err != nil {
		return nil, false, err
	}
	latest, err := lockedSnapshot(ctx, tx, original.room.ID)
	if err != nil {
		return nil, false, err
	}
	if !original.same(latest) {
		return nil, true, nil
	}
	if s.commitGuard != nil {
		if err = s.commitGuard.Validate(ctx, tx, original.room.ID); err != nil {
			return nil, false, err
		}
	}
	if !latest.room.Closed && latest.room.closedAt(s.clock().UnixMilli()) && latest.room.Phase != Waiting && latest.room.Phase != Finished {
		if err = recordCancellation(ctx, tx, latest.room.ID, latest.room.MatchID, "authorization_expired", s.clock().UnixMilli()); err != nil {
			return nil, false, err
		}
	}
	if !latest.room.Closed && latest.room.closedAt(s.clock().UnixMilli()) {
		original.room = latest.room
		if err = expireAuthority(original.room); err != nil {
			return nil, false, err
		}
		changed, clearDue = true, false
	}
	if changed {
		if err = s.save(ctx, tx, original.room, s.clock().UnixMilli()); err != nil {
			return nil, false, err
		}
	} else if clearDue {
		if _, err = tx.ExecContext(ctx, "UPDATE billiards_rooms SET due_ms=0 WHERE room_id=?", original.room.ID); err != nil {
			return nil, false, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, false, err
	}
	return original.room, false, nil
}

func (s *Service) readLockedRoom(ctx context.Context, id string) (*roomSnapshot, error) {
	tx, err := begin(ctx, s.db)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	return lockedSnapshot(ctx, tx, id)
}
