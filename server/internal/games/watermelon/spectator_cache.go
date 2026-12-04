package watermelon

import (
	"encoding/json"
	"strconv"
	"sync"

	game "billiards.local/server/internal/watermelon/game"
)

type spectatorRoomKey struct{ scope, room string }

type spectatorRoom struct {
	mu       sync.Mutex
	snapshot *game.Room
	boards   map[string]*spectatorBoard
}

// This disposable cache is reached only after read() verifies the durable revision
// and viewer scope. Retain one immutable snapshot per room, at most 32 rooms; each
// board retains only its existing bounded frame window, never a window per viewer.
type spectatorCache struct {
	mu    sync.Mutex
	rooms map[spectatorRoomKey]*spectatorRoom
	order []spectatorRoomKey
}

func (c *spectatorCache) load(r *game.Room, target string) (*spectatorBoard, error) {
	key := spectatorRoomKey{r.Scope, r.ID}
	c.mu.Lock()
	entry := c.rooms[key]
	if entry == nil || entry.snapshot != r {
		if c.rooms == nil {
			c.rooms = make(map[spectatorRoomKey]*spectatorRoom)
		}
		if entry == nil {
			if len(c.order) == decodedRoomLimit {
				delete(c.rooms, c.order[0])
				c.order = c.order[1:]
			}
			c.order = append(c.order, key)
		}
		entry = &spectatorRoom{snapshot: r, boards: make(map[string]*spectatorBoard)}
		c.rooms[key] = entry
	}
	c.mu.Unlock()
	// Projection/encoding in one room never holds the cache's global lock.
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if board := entry.boards[target]; board != nil {
		return board, nil
	}
	self := r.Private(target)
	if self == nil {
		return nil, nil
	}
	header, err := json.Marshal(spectatorState{
		MatchID: self.MatchID, Status: self.Status, Reason: self.Reason,
		Ticks: self.Ticks, Score: self.Score, CurrentLevel: self.CurrentLevel,
		NextLevel: self.NextLevel, Fruits: self.Fruits, FrameSequence: self.FrameSequence,
	})
	if err != nil {
		return nil, err
	}
	board := &spectatorBoard{header: header[:len(header)-1], match: self.MatchID, sequence: self.FrameSequence, frames: make([]sharedSpectatorFrame, len(self.Frames))}
	for i, frame := range self.Frames {
		board.frames[i].source = frame
	}
	entry.boards[target] = board
	return board, nil
}

// Explicit public field allowlists are encoded before sharing. Private checkpoint,
// velocity, random state and operation IDs never enter the shared wire buffers.
type spectatorState struct {
	MatchID       string              `json:"matchId"`
	Status        string              `json:"status"`
	Reason        string              `json:"reason"`
	Ticks         int64               `json:"ticks"`
	Score         int                 `json:"score"`
	CurrentLevel  int                 `json:"currentLevel"`
	NextLevel     int                 `json:"nextLevel"`
	Fruits        []game.VisibleFruit `json:"fruits"`
	FrameSequence uint64              `json:"frameSequence"`
}

type spectatorEncoding struct {
	once sync.Once
	wire json.RawMessage
	err  error
}

type sharedSpectatorFrame struct {
	source     game.PresentationFrame
	projection sync.Once
	public     spectatorFrame
	err        error
	delta      spectatorEncoding
	baseline   spectatorEncoding
}

func (f *sharedSpectatorFrame) wire(reset bool) (json.RawMessage, error) {
	encoded := &f.delta
	if reset {
		encoded = &f.baseline
	}
	encoded.once.Do(func() {
		f.projection.Do(func() {
			frame, err := f.source.Decoded()
			f.err = err
			if err != nil {
				return
			}
			events := make([]game.PresentationEvent, 0, len(frame.Events))
			for _, event := range frame.Events {
				event.OperationID = ""
				events = append(events, event)
			}
			f.public = spectatorFrame{Sequence: frame.Sequence, Ticks: frame.Ticks, Score: frame.Score, CurrentLevel: frame.CurrentLevel, NextLevel: frame.NextLevel, Fruits: frame.Fruits, Events: events}
		})
		encoded.err = f.err
		if encoded.err != nil {
			return
		}
		view := f.public
		if reset {
			view.Events = []game.PresentationEvent{}
		}
		encoded.wire, encoded.err = json.Marshal(view)
	})
	return encoded.wire, encoded.err
}

type spectatorBoard struct {
	header   []byte // JSON object without its final brace, encoded once per snapshot.
	match    string
	sequence uint64
	frames   []sharedSpectatorFrame
}

func (b *spectatorBoard) appendView(prefix []byte, cursor game.PresentationCursor) ([]byte, game.PresentationCursor, error) {
	if b == nil {
		return append(prefix, "null"...), game.PresentationCursor{}, nil
	}
	// Same selection/reset rules as game.PresentationView. Only selected frames
	// materialize; a new connection does not decode the entire historical window.
	reset := !cursor.Initialized || cursor.MatchID != b.match || cursor.Sequence > b.sequence
	if len(b.frames) > 0 && b.frames[0].source.Sequence > cursor.Sequence+1 {
		reset = true
	}
	parts := make([]json.RawMessage, 0, len(b.frames))
	size := len(b.header) + 48
	for i := range b.frames {
		if reset && i != len(b.frames)-1 || !reset && b.frames[i].source.Sequence <= cursor.Sequence {
			continue
		}
		wire, err := b.frames[i].wire(reset)
		if err != nil {
			return nil, cursor, err
		}
		parts = append(parts, wire)
		size += len(wire) + 1
	}
	// Assemble connection-specific reset and frame selection from immutable JSON
	// fragments. No full board/window encoding is cached for each cursor combination.
	wire := make([]byte, len(prefix), len(prefix)+size)
	copy(wire, prefix)
	wire = append(wire, b.header...)
	wire = append(wire, `,"presentationReset":`...)
	wire = strconv.AppendBool(wire, reset)
	wire = append(wire, `,"frames":[`...)
	for i, frame := range parts {
		if i > 0 {
			wire = append(wire, ',')
		}
		wire = append(wire, frame...)
	}
	wire = append(wire, ']', '}')
	return wire, game.PresentationCursor{MatchID: b.match, Sequence: b.sequence, Initialized: true}, nil
}

// Encode dynamic envelope fields with encoding/json, then append already encoded
// public fragments directly. Sending them through RawMessage in another Marshal
// would scan/copy every fruit again for each viewer, including the first viewer.
func (b *spectatorBoard) watch(match, target, subscription string, aim float64, cursor game.PresentationCursor) ([]byte, game.PresentationCursor, error) {
	envelope, err := json.Marshal(struct {
		AimX         float64 `json:"aimX"`
		Kind         string  `json:"kind"`
		MatchID      string  `json:"matchId"`
		Subscription string  `json:"subscriptionId"`
		Target       string  `json:"targetUserId"`
	}{aim, "watch_state", match, subscription, target})
	if err != nil {
		return nil, cursor, err
	}
	prefix := append(envelope[:len(envelope)-1], `,"board":`...)
	wire, next, err := b.appendView(prefix, cursor)
	if err != nil {
		return nil, cursor, err
	}
	return append(wire, '}'), next, nil
}
