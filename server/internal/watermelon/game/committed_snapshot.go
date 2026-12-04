package game

import (
	"bytes"
	"encoding/json"
	"slices"
	"sync"
	"sync/atomic"
)

const committedSnapshotLimit = 32

type committedSnapshot struct {
	mu   sync.Mutex
	room *Room
}
type committedSnapshots struct {
	mu           sync.Mutex
	entries      map[string]*committedSnapshot
	order        []string
	hits, misses atomic.Uint64
}

type SnapshotStats struct {
	Rooms  int    `json:"rooms"`
	Hits   uint64 `json:"hits"`
	Misses uint64 `json:"misses"`
}

func (c *committedSnapshots) entry(id string) *committedSnapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e := c.entries[id]; e != nil {
		return e
	}
	if c.entries == nil {
		c.entries = make(map[string]*committedSnapshot)
	}
	if len(c.order) == committedSnapshotLimit {
		delete(c.entries, c.order[0])
		c.order = slices.Delete(c.order, 0, 1)
	}
	e := &committedSnapshot{}
	c.entries[id] = e
	c.order = append(c.order, id)
	return e
}

func (s *SQLStore) SnapshotStats() SnapshotStats {
	c := &s.snapshots
	c.mu.Lock()
	defer c.mu.Unlock()
	return SnapshotStats{Rooms: len(c.entries), Hits: c.hits.Load(), Misses: c.misses.Load()}
}

// Snapshots contain only committed data. History wire bytes are immutable by
// the existing frame contract; all mutable checkpoints, events and slice headers
// belong to each caller. PreviousResult is transient and is never read from DB.
func cloneSnapshot(r *Room) *Room {
	copy := *r
	copy.PreviousResult = nil
	copy.Players = slices.Clone(r.Players)
	for i, p := range r.Players {
		if p == nil {
			continue
		}
		player := *p
		player.Events = bytes.Clone(p.Events)
		player.Frames = slices.Clone(p.Frames)
		player.Actions = slices.Clone(p.Actions)
		for i := range player.Actions {
			a := &player.Actions[i]
			if a.X != nil {
				x := *a.X
				a.X = &x
			}
			if a.FruitID != nil {
				fruitID := *a.FruitID
				a.FruitID = &fruitID
			}
		}
		if p.Final != nil {
			final := *p.Final
			player.Final = &final
		}
		if p.State != nil {
			state := *p.State
			state.Fruits = slices.Clone(p.State.Fruits)
			if p.State.PendingRemoval != nil {
				value := *p.State.PendingRemoval
				state.PendingRemoval = &value
			}
			if p.State.EndReason != nil {
				value := *p.State.EndReason
				state.EndReason = &value
			}
			player.State = &state
		}
		copy.Players[i] = &player
	}
	return &copy
}

// Freeze before opening the transaction; publish only after Commit succeeds.
// New frames use the same canonical encoding as persistence. Loaded/cached
// frames already own immutable wire bytes and need no further JSON pass.
func freezeSnapshot(r *Room) (*Room, error) {
	copy := cloneSnapshot(r)
	for _, p := range copy.Players {
		if p == nil {
			continue
		}
		if len(p.Events) > 0 {
			wire, err := json.Marshal(p.Events)
			if err != nil {
				return nil, err
			}
			p.Events = wire
		} else {
			p.Events = nil
		}
		for i, f := range p.Frames {
			if f.encoded != nil {
				continue
			}
			frozen, err := cacheFrame(f)
			if err != nil {
				return nil, err
			}
			p.Frames[i] = frozen
		}
	}
	return copy, nil
}
