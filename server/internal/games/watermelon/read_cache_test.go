package watermelon

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"

	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
)

// Keep real JSON persistence and observe only the expensive full-room read.
type observedReadStore struct {
	game.Store
	loads         atomic.Int32
	revisionError error
}

func (s *observedReadStore) Load(ctx context.Context, id string) (*game.Room, error) {
	s.loads.Add(1)
	return s.Store.Load(ctx, id)
}

func (s *observedReadStore) Revision(ctx context.Context, id string) (uint64, error) {
	if s.revisionError != nil {
		return 0, s.revisionError
	}
	return s.Store.Revision(ctx, id)
}

func readFixture(t *testing.T) (*Module, *observedReadStore, *game.Room, gamecontract.Access) {
	t.Helper()
	v := gamecontract.Access{Scope: gamecontract.Scope{Environment: "test", AppID: "app", GameID: "20000003", RoomID: "platform-room", UID: "owner"}, InternalRoom: "internal-room", ClientID: "owner-client"}
	r := &game.Room{ID: v.InternalRoom, Scope: scopeFor(v), MatchID: "match", Revision: 1, Phase: "playing", Mode: "multiplayer", Host: "owner",
		Players: []*game.Player{{ID: "owner", Status: "playing", State: &game.Simulation{Phase: "playing", Score: 1357}}}}
	store := &observedReadStore{Store: game.NewMemoryStore()}
	if err := store.Commit(context.Background(), 0, r, nil); err != nil {
		t.Fatal(err)
	}
	return New(game.New(store, nil), nil), store, r, v
}

func TestSevenReadersShareDecodedCommittedRoom(t *testing.T) {
	m, store, r, v := readFixture(t)
	var wg sync.WaitGroup
	for i := 0; i < 7; i++ {
		wg.Go(func() {
			view, err := m.read(context.Background(), v)
			if err != nil {
				t.Error(err)
				return
			}
			if score := view.Public().Players[0].Score; score != 1357 {
				t.Errorf("score = %d", score)
			}
		})
	}
	wg.Wait()
	if n := store.loads.Load(); n != 1 {
		t.Fatalf("seven readers decoded the same committed room %d times; want once", n)
	}
	r.Revision = 2
	r.Players[0].State.Score = 1999
	if err := store.Commit(context.Background(), 1, r, nil); err != nil {
		t.Fatal(err)
	}
	view, err := m.read(context.Background(), v)
	if err != nil || view.Public().Players[0].Score != 1999 {
		t.Fatal("new committed score not visible", err)
	}
	if n := store.loads.Load(); n != 2 {
		t.Fatalf("new revision full reads = %d; want 2", n)
	}
}

func TestReadCacheCannotHideClosureOrRevisionReadFailure(t *testing.T) {
	m, store, r, v := readFixture(t)
	if _, err := m.read(context.Background(), v); err != nil {
		t.Fatal(err)
	}
	store.revisionError = errors.New("revision database unavailable")
	if _, err := m.read(context.Background(), v); err == nil {
		t.Fatal("served cached data after revision verification failed")
	}
	store.revisionError = nil
	r.Revision = 2
	r.Phase = "closed"
	if err := store.Commit(context.Background(), 1, r, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := m.read(context.Background(), v); err == nil || err.Error() != "game_closed" {
		t.Fatal("served a closed room", err)
	}
}

func TestCachedRoomStillChecksViewerScope(t *testing.T) {
	m, _, _, v := readFixture(t)
	if _, err := m.read(context.Background(), v); err != nil {
		t.Fatal(err)
	}
	foreign := v
	foreign.AppID = "another-app"
	if _, err := m.read(context.Background(), foreign); err == nil || err.Error() != "game_closed" {
		t.Fatal("cached state crossed application scope", err)
	}
}

func TestReadCacheRetiresOldRoomsWithoutLosingTheirDurableState(t *testing.T) {
	m, store, r, v := readFixture(t)
	for i := 0; i < 40; i++ {
		copy := *r
		copy.ID = fmt.Sprintf("internal-room-%d", i)
		copy.Code = fmt.Sprintf("%06d", i)
		player := *r.Players[0]
		player.ID = fmt.Sprintf("owner-%d", i)
		copy.Players = []*game.Player{&player}
		if err := store.Commit(context.Background(), 0, &copy, nil); err != nil {
			t.Fatal(err)
		}
		access := v
		access.InternalRoom = copy.ID
		if _, err := m.read(context.Background(), access); err != nil {
			t.Fatal(err)
		}
	}
	n := store.loads.Load()
	v.InternalRoom = "internal-room-0"
	view, err := m.read(context.Background(), v)
	if err != nil || view.Public().Players[0].Score != 1357 {
		t.Fatal("evicted room lost its persisted state", err)
	}
	if store.loads.Load() != n+1 {
		t.Fatal("old room remained in an unbounded decoded cache")
	}
}
