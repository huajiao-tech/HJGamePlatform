package game_test

import (
	"context"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
)

type membershipReadCounter struct {
	game.Store
	calls int
}

func (s *membershipReadCounter) ForUser(ctx context.Context, id string) (*game.Room, error) {
	s.calls++
	return s.Store.ForUser(ctx, id)
}

func TestExplicitScopedRoomDoesNotReadDiscardedMembershipDocument(t *testing.T) {
	ctx := game.WithScope(context.Background(), "application-game")
	store := &membershipReadCounter{Store: game.NewMemoryStore()}
	r := &game.Room{ID: "scoped", Scope: "application-game", Code: "SCOPED", Phase: "waiting", Revision: 1, Players: []*game.Player{{ID: "viewer", Status: "waiting", Session: "session", Lease: time.Now().Add(time.Hour).UnixMilli()}}}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	s := game.New(store, nil)
	if err := s.Attach(ctx, "viewer", "session", "scoped"); err != nil {
		t.Fatal(err)
	}
	view, self, err := s.View(ctx, "viewer", "session", "scoped")
	if err != nil || view.ID != "scoped" || self != nil {
		t.Fatal(view, self, err)
	}
	if store.calls != 0 {
		t.Fatalf("explicit scoped room discarded %d full membership documents", store.calls)
	}
	if _, _, err := s.View(game.WithScope(context.Background(), "another-application"), "viewer", "session", "scoped"); err == nil {
		t.Fatal("scope check bypassed")
	}
}

func TestUnscopedRoomStillResolvesCurrentMembership(t *testing.T) {
	ctx := context.Background()
	store := &membershipReadCounter{Store: game.NewMemoryStore()}
	r := &game.Room{ID: "legacy", Code: "LEGACY", Phase: "waiting", Revision: 1, Players: []*game.Player{{ID: "player", Status: "waiting", Session: "session", Lease: time.Now().Add(time.Hour).UnixMilli()}}}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	s := game.New(store, nil)
	if err := s.Attach(ctx, "player", "session", "other-room"); err != nil {
		t.Fatal(err)
	}
	view, _, err := s.View(ctx, "player", "session", "other-room")
	if err != nil || view.ID != "legacy" || store.calls != 2 {
		t.Fatal(view, err, store.calls)
	}
}
