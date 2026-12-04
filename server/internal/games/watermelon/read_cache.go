package watermelon

import (
	"context"
	"sync"

	game "billiards.local/server/internal/watermelon/game"
)

const decodedRoomLimit = 32

type decodedRoom struct {
	mu   sync.Mutex
	room *game.Room
}

// Only V2 read projections share these immutable room pointers. The SQLStore
// returns independent mutable copies to authority callers. Every hit verifies
// the durable row revision; errors never fall back to an older snapshot,
// including after another process commits. At most 32 documents are retained.
type roomReadCache struct {
	mu    sync.Mutex
	store game.Store
	rooms map[string]*decodedRoom
	order []string
}

func (c *roomReadCache) load(ctx context.Context, id string) (*game.Room, error) {
	revision, err := c.store.Revision(ctx, id)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	entry := c.rooms[id]
	if entry == nil {
		if len(c.order) == decodedRoomLimit {
			delete(c.rooms, c.order[0])
			c.order = c.order[1:]
		}
		entry = &decodedRoom{}
		c.rooms[id] = entry
		c.order = append(c.order, id)
	}
	c.mu.Unlock()
	// Same-room readers join one load. A slow room does not lock another room.
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if entry.room != nil && entry.room.Revision == revision {
		return entry.room, nil
	}
	room, err := c.store.Load(ctx, id)
	if err != nil {
		return nil, err
	}
	entry.room = room
	return room, nil
}
