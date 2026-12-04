package game

import (
	"context"
	"sort"
	"sync"
	"time"
)

// Four rooms submit at most 32 boards per batch, within the remote queue
// budget (32 waiting plus running slots). The room cursor still rotates.
const maxRoomTicks = 4

// Run schedules disposable room work; durable checkpoints/deadlines remain in
// Store. A room has at most one in-flight scheduled tick. Unlike Tick's explicit
// batch barrier, a slow room cannot delay the next advance of a healthy room.
// The existing deployment remains a single scheduler/Go replica.
func (s *Service) Run(ctx context.Context, report func(error)) {
	ctx, cancel := context.WithCancel(ctx)
	ticker := time.NewTicker(100 * time.Millisecond)
	type completion struct {
		id  string
		err error
	}
	done := make(chan completion, maxRoomTicks)
	busy := make(map[string]bool)
	completed := func(result completion) {
		delete(busy, result.id)
		if result.err != nil && ctx.Err() == nil {
			report(result.err)
		}
	}
	var pending sync.WaitGroup
	defer func() {
		ticker.Stop()
		cancel()
		pending.Wait()
	}()
	cursor := 0
	for {
		select {
		case <-ctx.Done():
			return
		case result := <-done:
			completed(result)
		case <-ticker.C:
			listCtx, finish := context.WithTimeout(ctx, 5*time.Second)
			ids, err := s.Store.List(listCtx)
			finish()
			// A scan can outlast the 100ms tick. Release work that completed
			// during that scan before checking capacity; otherwise a ready
			// ticker can force another slow scan while finished slots look busy.
		drain:
			for {
				select {
				case result := <-done:
					completed(result)
				default:
					break drain
				}
			}
			if err != nil {
				if ctx.Err() == nil {
					report(err)
				}
				continue
			}
			sort.Strings(ids)
			// Rotate admission so rooms beyond the first batch cannot starve.
			for scanned := 0; scanned < len(ids) && len(busy) < maxRoomTicks; scanned++ {
				cursor %= len(ids)
				id := ids[cursor]
				cursor++
				if busy[id] {
					continue
				}
				busy[id] = true
				pending.Go(func() {
					stepCtx, finish := context.WithTimeout(ctx, 5*time.Second)
					defer finish()
					done <- completion{id, s.tickRoom(stepCtx, id)}
				})
			}
		}
	}
}

// KeyedLocks only coordinate this process. SQL revision checks, unique membership
// and the platform commit guard remain the durable authority across processes.
// Entries live only while a caller holds or waits for that key.
type KeyedLocks struct {
	mu      sync.Mutex
	entries map[string]*keyedLock
}

type keyedLock struct {
	mu    sync.Mutex
	users int
}

// Lock returns the release function. Callers use a consistent actor-before-room
// order; no lock table mutex is held while waiting for or working on a key.
func (l *KeyedLocks) Lock(key string) func() {
	l.mu.Lock()
	if l.entries == nil {
		l.entries = make(map[string]*keyedLock)
	}
	entry := l.entries[key]
	if entry == nil {
		entry = &keyedLock{}
		l.entries[key] = entry
	}
	entry.users++
	l.mu.Unlock()
	entry.mu.Lock()
	return func() {
		entry.mu.Unlock()
		l.mu.Lock()
		entry.users--
		if entry.users == 0 {
			delete(l.entries, key)
		}
		l.mu.Unlock()
	}
}

func (s *Service) lockActor(scope, user string) func() {
	started := time.Now()
	unlock := s.actors.Lock(storageUser(scope, user))
	s.Performance.Observe("actor_lock_wait", time.Since(started))
	return unlock
}

func (s *Service) lockRoom(id, stage string) func() {
	started := time.Now()
	unlock := s.rooms.Lock(id)
	s.Performance.Observe(stage, time.Since(started))
	return unlock
}

func (s *Service) onlineSession(scope, user string) string {
	s.onlineMu.RLock()
	defer s.onlineMu.RUnlock()
	return s.online[storageUser(scope, user)]
}

func (s *Service) setOnline(scope, user, session string) {
	s.onlineMu.Lock()
	defer s.onlineMu.Unlock()
	key := storageUser(scope, user)
	if session == "" {
		delete(s.online, key)
	} else {
		s.online[key] = session
	}
}
