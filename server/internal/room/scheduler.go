package room

import (
	"context"
	"fmt"
	"sync"
	"time"

	"billiards.local/server/internal/diaglog"
)

// Run resumes due rooms immediately, then polls the persisted deadline index.
// It belongs to the single service instance. Callbacks must return promptly
// (e.g. enqueue WebSocket updates); updates are delivered only after commit.
// A failed computation/transaction stays due and is retried in a later batch.
func (s *Service) Run(ctx context.Context, onUpdate func(*Room), onError func(error)) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	retries := make(map[string]struct {
		count int
		until time.Time
	})
	report := func(err error) {
		if ctx.Err() == nil && onError != nil {
			onError(err)
		}
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		queryContext, cancel := context.WithTimeout(ctx, 2*time.Second)
		entries, err := s.dueRooms(queryContext, 128)
		cancel()
		if err != nil {
			report(err)
		} else {
			s.recordDueBatch(entries)
			type outcome struct {
				id      string
				dueMS   int64
				room    *Room
				changed bool
				err     error
			}
			jobs := make(chan dueRoom)
			results := make(chan outcome, len(entries))
			var workers sync.WaitGroup
			for i := 0; i < 2; i++ {
				workers.Go(func() {
					for entry := range jobs {
						r, changed, err := s.Advance(ctx, entry.id)
						results <- outcome{id: entry.id, dueMS: entry.dueMS, room: r, changed: changed, err: err}
					}
				})
			}
			for _, entry := range entries {
				if retry := retries[entry.id]; time.Now().Before(retry.until) {
					continue
				}
				select {
				case jobs <- entry:
				case <-ctx.Done():
					close(jobs)
					workers.Wait()
					return
				}
			}
			close(jobs)
			workers.Wait()
			close(results)
			for result := range results {
				s.recordDueResult(result.dueMS, result.err)
				if result.changed && result.room != nil {
					stepID := fmt.Sprintf("room-%s-revision-%d", result.id, result.room.Revision)
					outcome, level, errorCode := "committed", "INFO", ""
					if result.err != nil {
						outcome, level, errorCode = "unconfirmed", "WARN", "outcome_unknown"
					}
					s.log.Emit(diaglog.Event{Event: "scheduled_advance_result", Level: level, GameRoomID: result.id, InstanceID: result.room.InstanceID, MatchID: result.room.MatchID, StepID: stepID, Source: "scheduler", Revision: result.room.Revision, Phase: string(result.room.Phase), Outcome: outcome, ErrorCode: errorCode})
					if result.err == nil && result.room.Phase == Finished {
						s.log.Emit(diaglog.Event{Event: "match_finish", GameRoomID: result.id, InstanceID: result.room.InstanceID, MatchID: result.room.MatchID, StepID: stepID, Revision: result.room.Revision})
					}
				}
				if result.changed && result.room != nil && onUpdate != nil {
					// Recovery may return authoritative state with an uncertain
					// outcome. Publishing that state is safe even when we retry.
					onUpdate(result.room)
				}
				if result.err != nil {
					if !result.changed {
						s.log.Emit(diaglog.Event{Event: "scheduled_advance_result", Level: "WARN", GameRoomID: result.id, Outcome: "failed", ErrorCode: "advance_failed"})
					}
					retry := retries[result.id]
					retry.count++
					if retry.count > 5 {
						retry.count = 5
					}
					retry.until = time.Now().Add(time.Duration(100<<retry.count) * time.Millisecond)
					retries[result.id] = retry
					report(fmt.Errorf("advance room %s: %w", result.id, result.err))
					continue
				}
				delete(retries, result.id)
			}
		}
		timer.Reset(100 * time.Millisecond)
	}
}
