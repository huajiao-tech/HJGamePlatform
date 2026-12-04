package platform

import (
	"context"
	"strconv"
	"sync"
	"time"
)

// The WSS loop checks every 250ms. A 750ms cache bounds remote-process
// invalidation visibility to one second (plus database/network scheduling).
// Entry lifetimes include dependencies' original read times; they never slide.
const idleTTL = 750 * time.Millisecond
const idleCacheLimit = 4096

type idleEntry[T any] struct {
	value      T
	err        error
	until      time.Time
	generation uint64
	ready      chan struct{}
}
type idleCache[T any] struct {
	mu        sync.Mutex
	entries   map[string]*idleEntry[T]
	nextSweep time.Time
}

func (c *idleCache[T]) get(ctx context.Context, key string, generation uint64, ttl time.Duration,
	load func() (T, time.Time, error)) (T, time.Time, error) {
	for {
		now := time.Now()
		c.mu.Lock()
		if c.entries == nil {
			c.entries = make(map[string]*idleEntry[T])
		}
		if e := c.entries[key]; e != nil && e.generation == generation {
			if e.ready != nil {
				ready := e.ready
				c.mu.Unlock()
				select {
				case <-ready:
					continue
				case <-ctx.Done():
					var zero T
					return zero, time.Time{}, ctx.Err()
				}
			}
			if now.Before(e.until) {
				c.mu.Unlock()
				return e.value, e.until, e.err
			}
		}
		// Both stored values and in-flight bookkeeping are bounded. Under
		// churn the caller may load uncached; stale data is never the fallback.
		if !now.Before(c.nextSweep) {
			for k, e := range c.entries {
				if e.ready == nil && !now.Before(e.until) {
					delete(c.entries, k)
				}
			}
			c.nextSweep = now.Add(ttl)
		}
		entry := &idleEntry[T]{generation: generation, ready: make(chan struct{})}
		cached := c.entries[key] != nil || len(c.entries) < idleCacheLimit
		if cached {
			c.entries[key] = entry
		}
		c.mu.Unlock()
		value, dependencyUntil, err := load()
		until := now.Add(ttl)
		if !dependencyUntil.IsZero() && dependencyUntil.Before(until) {
			until = dependencyUntil
		}
		c.mu.Lock()
		entry.value, entry.err, entry.until = value, err, until
		close(entry.ready)
		entry.ready = nil
		c.mu.Unlock()
		return value, until, err
	}
}

type idleChecks struct {
	service      *Service
	runtime      idleCache[Runtime]
	applications idleCache[Application]
	games        idleCache[RegisteredGame]
	sessions     idleCache[Session]
	revisions    idleCache[uint64]
}

func newIdleChecks(s *Service) *idleChecks { return &idleChecks{service: s} }
func (i *idleChecks) authenticate(ctx context.Context, id, ticket string) (Session, error) {
	s := i.service
	// Hash the opaque ticket; never retain the ticket or plaintext SS token in caches.
	generation := s.Store.authGeneration.Load()
	sessionGeneration := s.Store.sessionGeneration(id)
	key := id + "/" + Digest([]byte(ticket)) + "/" + strconv.FormatUint(generation, 10)
	v, _, err := i.sessions.get(ctx, key, sessionGeneration, idleTTL, func() (Session, time.Time, error) {
		var controlUntil time.Time
		runtime := func(ctx context.Context, env string) (Runtime, error) {
			r, until, err := i.runtime.get(ctx, env, generation, idleTTL, func() (Runtime, time.Time, error) {
				value, err := s.Store.Runtime(ctx, env)
				return value, time.Time{}, err
			})
			controlUntil = until
			return r, err
		}
		v, err := s.Store.session(ctx, id, ticket, false, false, runtime)
		if err != nil {
			return v, controlUntil, err
		}
		a, until, err := i.applications.get(ctx, v.Environment+"/"+v.AppID, generation, idleTTL, func() (Application, time.Time, error) {
			a, err := s.Store.Application(ctx, v.Environment, v.AppID)
			return a, time.Time{}, err
		})
		if controlUntil.IsZero() || until.Before(controlUntil) {
			controlUntil = until
		}
		if err != nil {
			return v, controlUntil, err
		}
		_, gameUntil, err := i.games.get(ctx, v.GameID, generation, idleTTL, func() (RegisteredGame, time.Time, error) { g, err := s.game(ctx, v.GameID); return g, time.Time{}, err })
		if gameUntil.Before(controlUntil) {
			controlUntil = gameUntil
		}
		if err != nil {
			return v, controlUntil, err
		}
		return v, controlUntil, s.validateAuthentication(v, a)
	})
	// Even a cache hit cannot extend a lease. Policy commits invalidate all entries; session changes
	// invalidate only a fixed shard. A racing load may not publish stale permission.
	if generation != s.Store.authGeneration.Load() || sessionGeneration != s.Store.sessionGeneration(id) {
		// A local update raced the read; retry the uncached metadata path.
		fresh, err := s.Store.session(ctx, id, ticket, false, false, s.Store.Runtime)
		if err != nil {
			return fresh, err
		}
		app, err := s.Store.Application(ctx, fresh.Environment, fresh.AppID)
		if err != nil {
			return fresh, err
		}
		if _, err := s.game(ctx, fresh.GameID); err != nil {
			return fresh, err
		}
		return fresh, s.validateAuthentication(fresh, app)
	}
	if err == nil && (v.Expires <= s.Now().UnixMilli() || v.TokenExpires <= s.Now().UnixMilli() || v.RoomExpires <= s.Now().UnixMilli()) {
		err = NeedsAuth
	}
	return v, err
}
func (i *idleChecks) revision(ctx context.Context, v Session) (uint64, error) {
	value, _, err := i.revisions.get(ctx, v.Environment+"/"+v.InternalRoom, 0, 250*time.Millisecond, func() (uint64, time.Time, error) {
		m, e := i.service.module(v)
		if e != nil {
			return 0, time.Time{}, e
		}
		revision, e := m.Revision(ctx, v.ref())
		return revision, time.Time{}, e
	})
	return value, err
}
