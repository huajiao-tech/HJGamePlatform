package watermelon

import (
	"context"
	"encoding/json"
	"sync"
	"testing"
	"time"

	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
)

// Gate only a room's external storage read; the adapter, authority, session
// validation, persistence and receipt paths all remain real.
type gatedRoomStore struct {
	game.Store
	room    string
	enabled bool
	entered chan struct{}
	release chan struct{}
}

func (s *gatedRoomStore) Load(ctx context.Context, id string) (*game.Room, error) {
	if s.enabled && id == s.room {
		s.entered <- struct{}{}
		select {
		case <-s.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return s.Store.Load(ctx, id)
}

func TestSlowRoomTouchDoesNotBlockOtherActors(t *testing.T) {
	for _, operation := range []string{"command", "touch", "connect"} {
		t.Run(operation, func(t *testing.T) {
			ctx := context.Background()
			memory := game.NewMemoryStore()
			store := &gatedRoomStore{Store: memory, room: "internal-slow", entered: make(chan struct{}, 4), release: make(chan struct{})}
			m := New(game.New(store, nil), nil)
			slow := gamecontract.Access{Scope: gamecontract.Scope{Environment: "test", AppID: "app", GameID: "20000003", RoomID: "slow", UID: "slow"},
				InternalRoom: store.room, ClientID: "slow-client", RoomContext: json.RawMessage(`{"schema":1,"initial_owner_user_id":"slow"}`)}
			fast := slow
			fast.UID, fast.RoomID, fast.InternalRoom, fast.ClientID = "fast", "fast", "internal-fast", "fast-client"
			fast.RoomContext = json.RawMessage(`{"schema":1,"initial_owner_user_id":"fast"}`)
			for _, access := range []gamecontract.Access{slow, fast} {
				if err := m.Ensure(ctx, access, 1); err != nil {
					t.Fatal(err)
				}
				stream, err := m.NewStream(access, access.UID+"-connection")
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(stream.Close)
				if err := m.Touch(ctx, access, false); err != nil {
					t.Fatal(err)
				}
			}
			r, _ := memory.Load(ctx, fast.InternalRoom)
			store.enabled = true
			var once sync.Once
			release := func() { once.Do(func() { close(store.release) }) }
			t.Cleanup(release)
			slowDone := make(chan error, 1)
			go func() { slowDone <- m.Touch(ctx, slow, false) }()
			select {
			case <-store.entered:
			case <-time.After(3 * time.Second):
				t.Fatal("slow room never reached the storage gate")
			}
			fastDone := make(chan error, 1)
			go func() {
				switch operation {
				case "command":
					raw, _ := json.Marshal(game.Command{Kind: "ready", OperationID: "prepare", RoomID: fast.RoomID, MatchID: r.MatchID, Ready: new(true)})
					_, err := m.Execute(ctx, fast, gamecontract.Command{Raw: raw})
					fastDone <- err
				case "touch":
					fastDone <- m.Touch(ctx, fast, false)
				case "connect":
					viewer := fast
					viewer.UID, viewer.ClientID = "viewer", "viewer-client"
					stream, err := m.NewStream(viewer, "viewer-connection")
					if stream != nil {
						stream.Close()
					}
					fastDone <- err
				}
			}()
			select {
			case err := <-fastDone:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(2 * time.Second):
				release()
				<-fastDone
				<-slowDone
				t.Fatalf("slow room Touch blocked another actor's %s", operation)
			}
			release()
			if err := <-slowDone; err != nil {
				t.Fatal(err)
			}
			if operation == "command" {
				r, _ := memory.Load(ctx, fast.InternalRoom)
				if !r.Players[0].Ready {
					t.Fatal("independent command did not commit")
				}
			}
		})
	}
}

func TestInFlightTouchOrdersReplacementForTheSameActor(t *testing.T) {
	ctx := context.Background()
	memory := game.NewMemoryStore()
	store := &gatedRoomStore{Store: memory, room: "internal-room", entered: make(chan struct{}, 16), release: make(chan struct{})}
	m := New(game.New(store, nil), nil)
	old := gamecontract.Access{Scope: gamecontract.Scope{Environment: "test", AppID: "app", GameID: "20000003", RoomID: "room", UID: "owner"},
		InternalRoom: store.room, ClientID: "old", RoomContext: json.RawMessage(`{"schema":1,"initial_owner_user_id":"owner"}`)}
	if err := m.Ensure(ctx, old, 1); err != nil {
		t.Fatal(err)
	}
	oldStream, err := m.NewStream(old, "old-connection")
	if err != nil {
		t.Fatal(err)
	}
	defer oldStream.Close()
	if err := m.Touch(ctx, old, false); err != nil {
		t.Fatal(err)
	}
	store.enabled = true
	var once sync.Once
	release := func() { once.Do(func() { close(store.release) }) }
	defer release()
	touchDone := make(chan error, 1)
	go func() { touchDone <- m.Touch(ctx, old, false) }()
	select {
	case <-store.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("in-flight Touch never reached storage")
	}
	replacement := old
	replacement.ClientID = "new"
	type opened struct {
		stream gamecontract.Stream
		err    error
	}
	connected := make(chan opened, 1)
	go func() {
		stream, err := m.NewStream(replacement, "new-connection")
		connected <- opened{stream, err}
	}()
	var next opened
	select {
	case next = <-connected:
		t.Error("replacement overtook an in-flight Touch for the same actor")
	case <-time.After(100 * time.Millisecond):
	}
	release()
	if err := <-touchDone; err != nil {
		t.Fatal(err)
	}
	if next.stream == nil && next.err == nil {
		next = <-connected
	}
	if next.err != nil || next.stream == nil {
		t.Fatal("replacement connection failed", next.err)
	}
	defer next.stream.Close()
	if err := m.Touch(ctx, replacement, false); err != nil {
		t.Fatal(err)
	}
	oldStream.Close()
	r, _ := memory.Load(ctx, old.InternalRoom)
	raw, _ := json.Marshal(game.Command{Kind: "ready", OperationID: "ready-new", RoomID: old.RoomID, MatchID: r.MatchID, Ready: new(true)})
	if _, err := m.Execute(ctx, replacement, gamecontract.Command{Raw: raw}); err != nil {
		t.Fatal("closing the old stream removed the replacement's permission", err)
	}
	if _, err := m.Execute(ctx, old, gamecontract.Command{Raw: raw}); err == nil || err.Error() != "session_replaced" {
		t.Fatalf("old connection remained authorized: %v", err)
	}
}
