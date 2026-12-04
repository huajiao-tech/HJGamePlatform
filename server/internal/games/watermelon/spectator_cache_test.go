package watermelon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
)

// This fixture includes private checkpoint/event fields and persisted lazy frames.
// Reintroducing per-viewer frame decoding must exceed the allocation budget below.
func spectatorFixtureRoom() (*game.Room, gamecontract.Access) {
	v := gamecontract.Access{Scope: gamecontract.Scope{Environment: "test", AppID: "app", GameID: "20000003", RoomID: "platform-room", UID: "viewer"}, InternalRoom: "internal-room", ClientID: "viewer-client"}
	p := &game.Player{ID: "alice", Status: "playing", Session: "alice-client", FrameSequence: 4,
		State: &game.Simulation{Phase: "playing", Ticks: 24, Score: 30, CurrentLevel: 2, NextLevel: 3, RandomState: 123456}}
	for i := 0; i < 50; i++ {
		p.State.Fruits = append(p.State.Fruits, game.Fruit{ID: i + 1, Level: i % 5, X: float64(i) + .5, Y: 500, VX: 99})
	}
	for i := 1; i <= 4; i++ {
		f := game.PresentationFrame{Sequence: uint64(i), Ticks: int64(i * 6), Score: i * 10, CurrentLevel: 2, NextLevel: 3,
			Events: []game.PresentationEvent{{Type: "merge", EventID: fmt.Sprintf("match:alice:%d:0", i), Tick: int64(i * 6), OperationID: "private-operation"}}}
		for _, fruit := range p.State.Fruits {
			f.Fruits = append(f.Fruits, game.VisibleFruit{ID: fruit.ID, Level: fruit.Level, X: fruit.X, Y: fruit.Y})
		}
		p.Frames = append(p.Frames, f)
	}
	r := &game.Room{ID: v.InternalRoom, Scope: scopeFor(v), Code: "ABC123", MatchID: "match", Revision: 1, Phase: "playing", Mode: "multiplayer", Host: "alice", Players: []*game.Player{p}}
	return r, v
}

func TestSpectatorFanoutAllocationBudget(t *testing.T) {
	r, v := spectatorFixtureRoom()
	store := game.NewMemoryStore()
	ctx := context.Background()
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	m := New(game.New(store, nil), nil)
	streams := make([]*stream, 40)
	for i := range streams {
		access := v
		access.UID = fmt.Sprintf("viewer-%d", i)
		s, err := m.NewStream(access, fmt.Sprintf("connection-%d", i))
		if err != nil {
			t.Fatal(err)
		}
		streams[i] = s.(*stream)
		defer s.Close()
		if err := s.Message(ctx, access, json.RawMessage(`{"kind":"watch_player","matchId":"match","targetUserId":"alice","subscriptionId":"watch"}`)); err != nil {
			t.Fatal(err)
		}
	}
	allocs := testing.AllocsPerRun(5, func() {
		for _, s := range streams {
			s.Reset()
			s.cursor = game.PresentationCursor{MatchID: "match", Sequence: 1, Initialized: true}
			e, err := s.Next(ctx, s.access, time.UnixMilli(1000))
			if err != nil || e == nil {
				t.Fatal("missing spectator delta", err)
			}
		}
	})
	if perViewer := allocs / float64(len(streams)); perViewer > 80 {
		t.Fatalf("same committed board costs %.0f allocations/viewer; want <=80 without repeated frame decoding", perViewer)
	}
	t.Logf("40 viewers: %.0f allocations, %.1f/viewer", allocs, allocs/40)
}

// Decode the public wire independently of the shared cache's representation.
type spectatorView struct {
	MatchID           string              `json:"matchId"`
	Status            string              `json:"status"`
	Reason            string              `json:"reason"`
	Ticks             int64               `json:"ticks"`
	Score             int                 `json:"score"`
	CurrentLevel      int                 `json:"currentLevel"`
	NextLevel         int                 `json:"nextLevel"`
	Fruits            []game.VisibleFruit `json:"fruits"`
	FrameSequence     uint64              `json:"frameSequence"`
	PresentationReset bool                `json:"presentationReset"`
	Frames            []spectatorFrame    `json:"frames"`
}

// The b2402df4 projection is kept only as a reference for wire equivalence and
// before/after benchmarks. Literal assertions below separately check its contract.
func uncachedSpectator(self *game.SelfView) *spectatorView {
	if self == nil {
		return nil
	}
	v := &spectatorView{MatchID: self.MatchID, Status: self.Status, Reason: self.Reason, Ticks: self.Ticks, Score: self.Score, CurrentLevel: self.CurrentLevel, NextLevel: self.NextLevel, Fruits: self.Fruits, FrameSequence: self.FrameSequence, PresentationReset: self.PresentationReset, Frames: []spectatorFrame{}}
	for _, f := range self.Frames {
		events := make([]game.PresentationEvent, 0, len(f.Events))
		for _, event := range f.Events {
			event.OperationID = ""
			events = append(events, event)
		}
		v.Frames = append(v.Frames, spectatorFrame{Sequence: f.Sequence, Ticks: f.Ticks, Score: f.Score, CurrentLevel: f.CurrentLevel, NextLevel: f.NextLevel, Fruits: f.Fruits, Events: events})
	}
	return v
}

func persistedSpectatorRoom(tb testing.TB) (*game.Room, gamecontract.Access) {
	tb.Helper()
	r, access := spectatorFixtureRoom()
	wire, err := json.Marshal(r)
	if err != nil {
		tb.Fatal(err)
	}
	var restored game.Room
	if err := json.Unmarshal(wire, &restored); err != nil {
		tb.Fatal(err)
	}
	return &restored, access
}

func TestSharedSpectatorWireMatchesUncachedProjection(t *testing.T) {
	r, _ := persistedSpectatorRoom(t)
	cache := &spectatorCache{}
	board, err := cache.load(r, "alice")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		cursor game.PresentationCursor
		reset  bool
		seqs   []uint64
	}{
		{"initial", game.PresentationCursor{}, true, []uint64{4}},
		{"delta", game.PresentationCursor{MatchID: "match", Sequence: 1, Initialized: true}, false, []uint64{2, 3, 4}},
		{"caught-up", game.PresentationCursor{MatchID: "match", Sequence: 4, Initialized: true}, false, []uint64{}},
		{"future", game.PresentationCursor{MatchID: "match", Sequence: 5, Initialized: true}, true, []uint64{4}},
		{"another-match", game.PresentationCursor{MatchID: "old", Sequence: 1, Initialized: true}, true, []uint64{4}},
		{"maximum-sequence", game.PresentationCursor{MatchID: "match", Sequence: math.MaxUint64, Initialized: true}, true, []uint64{4}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			wire, cursor, err := board.appendView(nil, tc.cursor)
			if err != nil {
				t.Fatal(err)
			}
			legacy, oldCursor, err := game.PresentationView(r.Private("alice"), tc.cursor, false)
			if err != nil {
				t.Fatal(err)
			}
			want, err := json.Marshal(uncachedSpectator(legacy))
			if err != nil || string(wire) != string(want) || cursor != oldCursor {
				t.Fatalf("projection changed: %v\nnew=%s\nold=%s", err, wire, want)
			}
			var public spectatorView
			if err := json.Unmarshal(wire, &public); err != nil {
				t.Fatal(err)
			}
			seqs := []uint64{}
			for _, f := range public.Frames {
				seqs = append(seqs, f.Sequence)
				if !tc.reset && (len(f.Events) != 1 || f.Events[0].EventID != fmt.Sprintf("match:alice:%d:0", f.Sequence)) {
					t.Fatal("delta lost event identity", f)
				}
				if tc.reset && len(f.Events) != 0 {
					t.Fatal("baseline replayed historical events")
				}
			}
			if public.MatchID != "match" || public.Score != 30 || len(public.Fruits) != 50 || public.PresentationReset != tc.reset || !reflect.DeepEqual(seqs, tc.seqs) {
				t.Fatal("incorrect public state/reset/selection", public.PresentationReset, seqs)
			}
			for _, private := range []string{"checkpoint", "randomState", "vx", "operationId", "private-operation", "canDrop", "shakeRemaining"} {
				if strings.Contains(string(wire), private) {
					t.Fatal("private data in shared wire", private)
				}
			}
		})
	}
}

func TestSharedSpectatorFrameBuffersAreReusedConcurrently(t *testing.T) {
	r, _ := persistedSpectatorRoom(t)
	cache := &spectatorCache{}
	boards := make([]*spectatorBoard, 40)
	wires := make([]json.RawMessage, 40)
	var wg sync.WaitGroup
	for i := range boards {
		wg.Go(func() {
			var err error
			boards[i], err = cache.load(r, "alice")
			if err != nil {
				t.Error(err)
				return
			}
			// Request reset and delta concurrently: resetting one viewer must not
			// clear another viewer's events or mutate the durable lazy frame.
			cursor := game.PresentationCursor{MatchID: "match", Sequence: 1, Initialized: i%2 == 0}
			if _, _, err := boards[i].appendView(nil, cursor); err != nil {
				t.Error(err)
			}
			wires[i], err = boards[i].frames[3].wire(false)
			if err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	for i := range boards {
		if boards[i] != boards[0] || len(wires[i]) == 0 || &wires[i][0] != &wires[0][0] {
			t.Fatal("viewers allocated separate public boards/frame encodings")
		}
	}
	decoded, err := r.Players[0].Frames[3].Decoded()
	if err != nil || decoded.Events[0].OperationID != "private-operation" || !strings.Contains(string(wires[0]), `"eventId":"match:alice:4:0"`) {
		t.Fatal("shared projection mutated or lost the original event", err)
	}
}

func TestSharedSpectatorGapAndSelectedCorruptFrames(t *testing.T) {
	r, _ := persistedSpectatorRoom(t)
	// Stored lazy frames validate their metadata first; the bad historical fruit
	// is irrelevant to an initial reset, but must fail a delta selecting that frame.
	var corrupt game.PresentationFrame
	if err := json.Unmarshal([]byte(`{"sequence":2,"ticks":12,"fruits":"corrupt"}`), &corrupt); err != nil {
		t.Fatal(err)
	}
	r.Players[0].Frames = []game.PresentationFrame{corrupt, r.Players[0].Frames[3]}
	board, err := new(spectatorCache).load(r, "alice")
	if err != nil {
		t.Fatal(err)
	}
	for _, cursor := range []game.PresentationCursor{{}, {MatchID: "match", Sequence: 0, Initialized: true}} {
		wire, next, err := board.appendView(nil, cursor)
		if err != nil || next.Sequence != 4 || !strings.Contains(string(wire), `"presentationReset":true`) || strings.Contains(string(wire), `"sequence":2`) {
			t.Fatal("reset decoded an unused historical frame or missed the gap", err)
		}
	}
	cursor := game.PresentationCursor{MatchID: "match", Sequence: 1, Initialized: true}
	for range 2 {
		if _, next, err := board.appendView(nil, cursor); err == nil || next != cursor {
			t.Fatal("corrupt selected frame silently fell back or advanced the cursor", err)
		}
	}
}

func TestSharedSpectatorCacheTracksSnapshotAndEviction(t *testing.T) {
	r, _ := persistedSpectatorRoom(t)
	cache := &spectatorCache{}
	first, err := cache.load(r, "alice")
	if err != nil {
		t.Fatal(err)
	}
	updated := *r
	updated.Revision++
	updated.MatchID = "next-match"
	second, err := cache.load(&updated, "alice")
	if err != nil || first == second {
		t.Fatal("new immutable snapshot reused the old projection", err)
	}
	wire, cursor, err := second.appendView(nil, game.PresentationCursor{MatchID: "match", Sequence: 4, Initialized: true})
	if err != nil || cursor.MatchID != "next-match" || !strings.Contains(string(wire), `"presentationReset":true`) {
		t.Fatal("new match inherited a cursor or old header", err)
	}
	foreign := *r
	foreign.Scope = "another-scope"
	if board, err := cache.load(&foreign, "alice"); err != nil || board == first {
		t.Fatal("projection shared across scopes", err)
	}
	for i := 0; i < decodedRoomLimit; i++ {
		copy := *r
		copy.ID = fmt.Sprintf("room-%d", i)
		if _, err := cache.load(&copy, "alice"); err != nil {
			t.Fatal(err)
		}
	}
	if len(cache.rooms) > decodedRoomLimit {
		t.Fatal("unbounded shared room snapshots")
	}
	reloaded, err := cache.load(r, "alice")
	if err != nil || reloaded == first {
		t.Fatal("old room was not evicted", err)
	}
	got, _, err := reloaded.appendView(nil, game.PresentationCursor{})
	want, _, oldErr := first.appendView(nil, game.PresentationCursor{})
	if err != nil || oldErr != nil || string(got) != string(want) {
		t.Fatal("eviction changed the durable projection", err, oldErr)
	}
}

func TestSharedSpectatorEmptyAndMissingBoards(t *testing.T) {
	r, _ := spectatorFixtureRoom()
	r.Players[0].Frames = nil
	r.Players[0].FrameSequence = 0
	cache := &spectatorCache{}
	for _, target := range []string{"alice", "missing"} {
		board, err := cache.load(r, target)
		if err != nil {
			t.Fatal(err)
		}
		wire, cursor, err := board.watch("match", target, "sub-1", 292, game.PresentationCursor{})
		if err != nil || !json.Valid(wire) {
			t.Fatal("invalid empty board envelope", err)
		}
		var msg struct {
			Kind         string         `json:"kind"`
			Target       string         `json:"targetUserId"`
			Subscription string         `json:"subscriptionId"`
			Aim          float64        `json:"aimX"`
			Board        *spectatorView `json:"board"`
		}
		if err := json.Unmarshal(wire, &msg); err != nil || msg.Kind != "watch_state" || msg.Target != target || msg.Subscription != "sub-1" || msg.Aim != 292 {
			t.Fatal("incorrect connection envelope", err)
		}
		if target == "missing" {
			if msg.Board != nil || cursor != (game.PresentationCursor{}) {
				t.Fatal("missing board gained state or a cursor")
			}
		} else if msg.Board == nil || msg.Board.Frames == nil || len(msg.Board.Frames) != 0 || !msg.Board.PresentationReset || cursor.MatchID != "match" || !cursor.Initialized {
			t.Fatal("empty window lost its baseline", msg.Board, cursor)
		}
	}
}

func TestSharedSpectatorStreamsKeepConnectionDeliveryState(t *testing.T) {
	ctx := context.Background()
	r, v := spectatorFixtureRoom()
	store := game.NewMemoryStore()
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	m := New(game.New(store, nil), nil)
	open := func(uid, subscription string) *stream {
		t.Helper()
		access := v
		access.UID = uid
		s, err := m.NewStream(access, uid+"-connection")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(s.Close)
		if err := s.Message(ctx, access, json.RawMessage(`{"kind":"watch_player","matchId":"match","targetUserId":"alice","subscriptionId":"`+subscription+`"}`)); err != nil {
			t.Fatal(err)
		}
		return s.(*stream)
	}
	next := func(s *stream, subscription string, reset bool, sequences []uint64, events []string) *gamecontract.StreamEvent {
		t.Helper()
		e, err := s.Next(ctx, s.access, time.UnixMilli(1000))
		if err != nil || e == nil {
			t.Fatal("missing stream event", err)
		}
		var msg struct {
			Subscription string        `json:"subscriptionId"`
			Board        spectatorView `json:"board"`
		}
		if err := json.Unmarshal(e.Payload, &msg); err != nil {
			t.Fatal(err)
		}
		seqs, kinds := []uint64{}, []string{}
		for _, frame := range msg.Board.Frames {
			seqs = append(seqs, frame.Sequence)
			for _, event := range frame.Events {
				kinds = append(kinds, event.Type)
			}
		}
		if msg.Subscription != subscription || msg.Board.PresentationReset != reset || !reflect.DeepEqual(seqs, sequences) || !reflect.DeepEqual(kinds, events) {
			t.Fatalf("connection state crossed viewers: sub=%s reset=%t seqs=%v events=%v", msg.Subscription, msg.Board.PresentationReset, seqs, kinds)
		}
		return e
	}
	slow, fast := open("slow", "slow-sub"), open("fast", "fast-sub")
	old := next(slow, "slow-sub", true, []uint64{4}, []string{})
	fast.Sent(next(fast, "fast-sub", true, []uint64{4}, []string{}))
	r.Revision++
	r.Players[0].FrameSequence = 5
	r.Players[0].Frames = append(r.Players[0].Frames, game.PresentationFrame{Sequence: 5, Ticks: 30, Fruits: []game.VisibleFruit{}, Events: []game.PresentationEvent{
		{Type: "merge", EventID: "merge-5", OperationID: "private-merge"},
		{Type: "shake", EventID: "shake-5", OperationID: "private-shake"},
		{Type: "remove", EventID: "remove-5", OperationID: "private-remove"},
	}})
	if err := store.Commit(ctx, 1, r, nil); err != nil {
		t.Fatal(err)
	}
	newSlow := next(slow, "slow-sub", true, []uint64{5}, []string{})
	newFast := next(fast, "fast-sub", false, []uint64{5}, []string{"merge", "shake", "remove"})
	slow.Sent(old)
	if retry := next(slow, "slow-sub", true, []uint64{5}, []string{}); retry != newSlow {
		t.Fatal("late Sent consumed a replacement pending event")
	}
	if retry := next(fast, "fast-sub", false, []uint64{5}, []string{"merge", "shake", "remove"}); retry != newFast {
		t.Fatal("unsent delta was consumed")
	}
	slow.Sent(newSlow)
	fast.Sent(newFast)
	for _, s := range []*stream{slow, fast} {
		if event, err := s.Next(ctx, s.access, time.Now()); err != nil || event != nil {
			t.Fatal("successful send repeated unchanged state", err)
		}
	}
	// A target switch within the same match must reset even at the same sequence.
	r.Revision++
	r.Players = append(r.Players, &game.Player{ID: "bob", Status: "playing", FrameSequence: 5, State: &game.Simulation{Phase: "playing"}, Frames: []game.PresentationFrame{{Sequence: 5, Fruits: []game.VisibleFruit{{ID: 777}}, Events: []game.PresentationEvent{{Type: "remove", EventID: "bob-private-history"}}}}})
	if err := store.Commit(ctx, 2, r, nil); err != nil {
		t.Fatal(err)
	}
	if err := slow.Message(ctx, slow.access, json.RawMessage(`{"kind":"watch_player","matchId":"match","targetUserId":"bob","subscriptionId":"bob-sub"}`)); err != nil {
		t.Fatal(err)
	}
	e := next(slow, "bob-sub", true, []uint64{5}, []string{})
	if !strings.Contains(string(e.Payload), `"id":777`) || !strings.Contains(string(e.Payload), `"targetUserId":"bob"`) {
		t.Fatal("target switch reused the prior board")
	}
}

func TestSharedSpectatorStreamDoesNotBypassDurableReadChecks(t *testing.T) {
	ctx := context.Background()
	r, access := spectatorFixtureRoom()
	store := &observedReadStore{Store: game.NewMemoryStore()}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	m := New(game.New(store, nil), nil)
	s, err := m.NewStream(access, "connection")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err := s.Message(ctx, access, json.RawMessage(`{"kind":"watch_player","matchId":"match","targetUserId":"alice","subscriptionId":"watch"}`)); err != nil {
		t.Fatal(err)
	}
	if e, err := s.Next(ctx, access, time.Now()); err != nil || e == nil {
		t.Fatal("missing initial shared view", err)
	}
	store.revisionError = errors.New("database unavailable")
	if e, err := s.Next(ctx, access, time.Now()); err == nil || e != nil {
		t.Fatal("shared/pending buffer bypassed a failed revision check")
	}
	store.revisionError = nil
	r.Phase, r.Revision = "closed", 2
	if err := store.Commit(ctx, 1, r, nil); err != nil {
		t.Fatal(err)
	}
	if e, err := s.Next(ctx, access, time.Now()); err == nil || err.Error() != "game_closed" || e != nil {
		t.Fatal("shared/pending buffer hid a closed room", err)
	}
}

func BenchmarkSpectatorFanout(b *testing.B) {
	for _, viewers := range []int{1, 10, 40} {
		for _, shared := range []bool{false, true} {
			name := "uncached"
			if shared {
				name = "shared"
			}
			b.Run(fmt.Sprintf("%s/%d-viewers", name, viewers), func(b *testing.B) {
				r, _ := persistedSpectatorRoom(b)
				cache := &spectatorCache{}
				cursor := game.PresentationCursor{MatchID: "match", Sequence: 1, Initialized: true}
				b.ReportAllocs()
				b.ResetTimer()
				for n := 0; n < b.N; n++ {
					// Include one cold projection per committed snapshot. This does
					// not measure DB, authentication, WS writes, or physics.
					snapshot := *r
					snapshot.Revision += uint64(n)
					for i := 0; i < viewers; i++ {
						var wire []byte
						var err error
						if shared {
							board, loadErr := cache.load(&snapshot, "alice")
							if loadErr != nil {
								b.Fatal(loadErr)
							}
							wire, _, err = board.watch(r.MatchID, "alice", fmt.Sprintf("watch-%d", i), 292, cursor)
							if err != nil {
								b.Fatal(err)
							}
						} else {
							private, _, projectionErr := game.PresentationView(snapshot.Private("alice"), cursor, false)
							if projectionErr != nil {
								b.Fatal(projectionErr)
							}
							wire, err = json.Marshal(map[string]any{"kind": "watch_state", "matchId": r.MatchID, "targetUserId": "alice", "subscriptionId": fmt.Sprintf("watch-%d", i), "aimX": 292, "board": uncachedSpectator(private)})
						}
						if err != nil {
							b.Fatal(err)
						}
						b.SetBytes(int64(len(wire)) * int64(viewers))
					}
				}
			})
		}
	}
}
