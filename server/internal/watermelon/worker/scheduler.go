package worker

import (
	"context"
	"slices"
	"time"

	"billiards.local/server/internal/watermelon/game"
)

type roomQueue struct {
	key      string
	requests []*leaseRequest
}

type leaseRequest struct {
	ctx                context.Context
	room               *roomQueue
	ready              chan struct{}
	enqueued, deadline time.Time
	pending            bool
	endpoint           *endpoint
	err                error
}

// QueueStats is bounded process telemetry, with no room/user labels. Wait
// buckets count waits at <=1, 2, 4, 8, 16, 32, 64, 100, 200, 300,
// 500, 1000ms and +Inf, for calculating P95/P99 without retaining requests.
type QueueStats struct {
	Granted     uint64     `json:"granted"`
	Full        uint64     `json:"full"`
	TimedOut    uint64     `json:"timed_out"`
	Cancelled   uint64     `json:"cancelled"`
	WaitBuckets [13]uint64 `json:"wait_buckets"`
	MaxWaitMS   float64    `json:"max_wait_ms"`
}

var waitBounds = [...]time.Duration{time.Millisecond, 2 * time.Millisecond, 4 * time.Millisecond, 8 * time.Millisecond,
	16 * time.Millisecond, 32 * time.Millisecond, 64 * time.Millisecond, 100 * time.Millisecond, 200 * time.Millisecond,
	300 * time.Millisecond, 500 * time.Millisecond, time.Second}

func (p *Pool) recordGrantLocked(start time.Time) {
	p.queueStats.Granted++
	elapsed := time.Since(start)
	ms := float64(elapsed) / float64(time.Millisecond)
	if ms > p.queueStats.MaxWaitMS {
		p.queueStats.MaxWaitMS = ms
	}
	for i, bound := range waitBounds {
		if elapsed <= bound {
			p.queueStats.WaitBuckets[i]++
			return
		}
	}
	p.queueStats.WaitBuckets[len(waitBounds)]++
}

// dispatchLocked is the only path assigning a slot. FIFO within each room;
// one grant per room per round while multiple rooms wait. A lone room uses all
// idle slots. Existing RPCs are never preempted and new arrivals cannot barge.
func (p *Pool) dispatchLocked() {
	for len(p.queues) > 0 {
		var idle *endpoint
		healthy := false
		if !p.closed {
			for _, e := range p.endpoints {
				if e.healthy && !e.draining {
					healthy = true
					if !e.busy {
						idle = e
						break
					}
				}
			}
		}
		if healthy && idle == nil {
			return
		}
		q := p.queues[0]
		w := q.requests[0]
		p.removeLocked(w)
		if err := w.ctx.Err(); err != nil {
			w.err = err
			p.queueStats.Cancelled++
		} else if p.closed || !healthy {
			w.err = errUnavailable
		} else if !time.Now().Before(w.deadline) {
			w.err = errBusy
			p.queueStats.TimedOut++
		} else {
			idle.busy = true
			w.endpoint = idle
			p.recordGrantLocked(w.enqueued)
		}
		close(w.ready)
		if len(q.requests) > 0 && w.endpoint != nil {
			// q remains at the head after removal; rotate only actual grants.
			copy(p.queues, p.queues[1:])
			p.queues[len(p.queues)-1] = q
		}
	}
}

func (p *Pool) removeLocked(w *leaseRequest) {
	q := w.room
	for i, candidate := range q.requests {
		if candidate == w {
			q.requests = slices.Delete(q.requests, i, i+1)
			break
		}
	}
	w.pending = false
	p.waiting--
	if len(q.requests) == 0 {
		delete(p.byRoom, q.key)
		for i, candidate := range p.queues {
			if candidate == q {
				p.queues = slices.Delete(p.queues, i, i+1)
				break
			}
		}
	}
}

func (p *Pool) borrow(ctx context.Context) (*endpoint, error) {
	p.mu.Lock()
	if err := ctx.Err(); err != nil {
		p.mu.Unlock()
		return nil, err
	}
	p.dispatchLocked()
	if p.closed {
		p.mu.Unlock()
		return nil, errUnavailable
	}
	// Direct admission is safe only with no queued room. All waiting work is
	// assigned above before a newly arrived request can claim an idle endpoint.
	healthy := false
	for _, e := range p.endpoints {
		if e.healthy && !e.draining {
			healthy = true
			if !e.busy && p.waiting == 0 {
				e.busy = true
				p.recordGrantLocked(time.Now())
				p.mu.Unlock()
				return e, nil
			}
		}
	}
	if !healthy {
		p.mu.Unlock()
		return nil, errUnavailable
	}
	if p.waiting >= p.config.QueueLimit {
		p.queueStats.Full++
		p.mu.Unlock()
		return nil, errBusy
	}
	key := game.ComputeRoom(ctx)
	q := p.byRoom[key]
	if q == nil {
		q = &roomQueue{key: key}
		p.byRoom[key] = q
		p.queues = append(p.queues, q)
	}
	now := time.Now()
	w := &leaseRequest{ctx: ctx, room: q, ready: make(chan struct{}), enqueued: now, deadline: now.Add(p.config.Wait), pending: true}
	q.requests = append(q.requests, w)
	p.waiting++
	p.mu.Unlock()
	timer := time.NewTimer(time.Until(w.deadline))
	defer timer.Stop()
	select {
	case <-w.ready:
	case <-ctx.Done():
	case <-timer.C:
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if w.pending {
		p.removeLocked(w)
		if err := ctx.Err(); err != nil {
			w.err = err
			p.queueStats.Cancelled++
		} else {
			w.err = errBusy
			p.queueStats.TimedOut++
		}
		p.dispatchLocked()
	}
	if w.endpoint != nil && ctx.Err() != nil {
		// Cancellation and a slot grant may arrive together. Return the unused
		// lease before waking the next room; never send that cancelled RPC.
		p.releaseLocked(w.endpoint, true)
		p.queueStats.Cancelled++
		return nil, ctx.Err()
	}
	return w.endpoint, w.err
}

func (p *Pool) releaseLocked(e *endpoint, valid bool) {
	e.busy = false
	if !valid {
		e.healthy = false
	}
	if p.closed || e.draining {
		e.connection.Close()
	}
	p.dispatchLocked()
}

func (p *Pool) release(e *endpoint, valid bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.releaseLocked(e, valid)
}
