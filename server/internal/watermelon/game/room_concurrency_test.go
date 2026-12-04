package game_test

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	adapter "billiards.local/server/internal/games/watermelon"
	"billiards.local/server/internal/watermelon/game"
)

// Only the external calculation is gated; all service, receipt and store work
// runs normally, backed by the real Node core used by the existing fixture.
type roomGateComputer struct {
	game.Computer
	entered chan struct{}
	release chan struct{}
	x       float64
}

func (c *roomGateComputer) Compute(ctx context.Context, state *game.Simulation, seed uint32, until int64, action *game.Action) (*game.ComputeResult, error) {
	if state != nil && action == nil && len(state.Fruits) > 0 && (c.x == 0 || state.Fruits[0].X == c.x) {
		// Released gates no longer need a notification consumer. In particular,
		// a full notification buffer must not prevent scheduler cancellation.
		select {
		case c.entered <- struct{}{}:
		case <-c.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		select {
		case <-c.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return c.Computer.Compute(ctx, state, seed, until, action)
}

func TestRoomGateNotificationHonorsCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	gate := &roomGateComputer{entered: make(chan struct{}), release: make(chan struct{})}
	done := make(chan error, 1)
	go func() {
		_, err := gate.Compute(ctx, &game.Simulation{Fruits: []game.Fruit{{}}}, 0, 1, nil)
		done <- err
	}()
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("blocked notification ignored cancellation: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("blocked notification prevented calculation shutdown")
	}
}

func singleRoom(t *testing.T, s *game.Service, user string, x *float64) *game.Room {
	t.Helper()
	a := cmd(t, s, user, game.Command{Kind: "create", OperationID: "create", Mode: "single"})
	r, err := s.Store.Load(context.Background(), a.RoomID)
	if err != nil {
		t.Fatal(err)
	}
	if x != nil {
		cmd(t, s, user, game.Command{Kind: "drop", OperationID: "first", RoomID: r.ID, MatchID: r.MatchID, X: x})
	}
	return r
}

func gateTick(t *testing.T, s *game.Service, x float64) (*roomGateComputer, func(), <-chan error) {
	t.Helper()
	c := &roomGateComputer{Computer: s.Computer, entered: make(chan struct{}, 16), release: make(chan struct{}), x: x}
	s.Computer = c
	var once sync.Once
	release := func() { once.Do(func() { close(c.release) }) }
	done := make(chan error, 1)
	go func() { done <- s.Tick(context.Background()) }()
	t.Cleanup(release)
	select {
	case <-c.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("room never reached the calculation gate")
	}
	return c, release, done
}

func TestSlowRoomTickDoesNotBlockAnotherRoomsDrop(t *testing.T) {
	s, store, now := fixture(t)
	x := 100.0
	singleRoom(t, s, "slow", &x)
	fast := singleRoom(t, s, "fast", nil)
	*now = now.Add(100 * time.Millisecond)
	_, release, tick := gateTick(t, s, x)
	dropped := make(chan error, 1)
	go func() {
		x := 400.0
		_, err := s.Execute(context.Background(), "fast", "fast", "session-fast", game.Command{Kind: "drop", OperationID: "independent", RoomID: fast.ID, MatchID: fast.MatchID, X: &x})
		dropped <- err
	}()
	select {
	case err := <-dropped:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		release()
		<-dropped
		<-tick
		t.Fatal("one room's calculation blocked another room's drop")
	}
	release()
	if err := <-tick; err != nil {
		t.Fatal(err)
	}
	r, _ := store.Load(context.Background(), fast.ID)
	if r.Player("fast").State.Drops != 1 || r.Player("fast").State.Fruits[0].X != 400 {
		t.Fatal("the independent drop was lost or acquired another room's fruit")
	}
}

func TestDifferentRoomsAdvanceBeforeEitherCalculationFinishes(t *testing.T) {
	s, store, now := fixture(t)
	x, y := 100.0, 400.0
	a := singleRoom(t, s, "first", &x)
	b := singleRoom(t, s, "second", &y)
	*now = now.Add(100 * time.Millisecond)
	gate, release, done := gateTick(t, s, 0)
	select {
	case <-gate.entered:
	case <-time.After(2 * time.Second):
		release()
		<-done
		t.Fatal("second room could not advance while the first room was in flight")
	}
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	for _, room := range []*game.Room{a, b} {
		r, _ := store.Load(context.Background(), room.ID)
		if r.Players[0].State.Ticks != 6 || r.Players[0].State.Drops != 1 {
			t.Fatalf("room %s was not independently advanced", room.ID)
		}
	}
}

func TestSameRoomTickOrdersConcurrentDuplicateDrops(t *testing.T) {
	s, store, now := fixture(t)
	x := 100.0
	r := singleRoom(t, s, "player", &x)
	*now = now.Add(500 * time.Millisecond)
	gate, release, tick := gateTick(t, s, 0)
	type outcome struct {
		receipt *game.Receipt
		err     error
	}
	results := make(chan outcome, 2)
	x = 400
	c := game.Command{Kind: "drop", OperationID: "duplicate", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	for range 2 {
		go func() {
			receipt, err := s.Execute(context.Background(), "player", "player", "session-player", c)
			results <- outcome{receipt, err}
		}()
	}
	select {
	case <-gate.entered:
		t.Error("same room started a second calculation before committing its tick")
	case <-time.After(100 * time.Millisecond):
	}
	release()
	if err := <-tick; err != nil {
		t.Fatal(err)
	}
	a, b := <-results, <-results
	if a.err != nil || b.err != nil || a.receipt == nil || b.receipt == nil || *a.receipt != *b.receipt {
		t.Fatalf("duplicate commands did not share one durable receipt: %+v %+v", a, b)
	}
	r, _ = store.Load(context.Background(), r.ID)
	if r.Players[0].State.Drops != 2 {
		t.Fatal("duplicate operation was lost or applied twice")
	}
}

type orderedRoomStore struct {
	game.Store
	ids []string
}

func (s orderedRoomStore) List(context.Context) ([]string, error) { return s.ids, nil }

func TestFailedRoomTickDoesNotSkipOtherRooms(t *testing.T) {
	s, store, now := fixture(t)
	x, y := 150.0, 400.0
	a := singleRoom(t, s, "failed", &x)
	b := singleRoom(t, s, "healthy", &y)
	s.Store = orderedRoomStore{store, []string{a.ID, b.ID}}
	s.Computer = failedAdvanceComputer{s.Computer}
	*now = now.Add(100 * time.Millisecond)
	if err := s.Tick(context.Background()); err == nil || err.Error() != "advance unavailable" {
		t.Fatalf("failed room error was lost: %v", err)
	}
	for _, tc := range []struct {
		id    string
		ticks int64
	}{{a.ID, 0}, {b.ID, 6}} {
		r, err := store.Load(context.Background(), tc.id)
		if err != nil || r.Players[0].State.Ticks != tc.ticks {
			t.Fatalf("room isolation failed: %s ticks=%d err=%v", tc.id, tc.ticks, err)
		}
	}
}

func TestConcurrentJoinsKeepOneMembershipPerActor(t *testing.T) {
	s, store, _ := fixture(t)
	rooms := make([]*game.Room, 2)
	for i := range rooms {
		u := fmt.Sprintf("owner%d", i)
		a := cmd(t, s, u, game.Command{Kind: "create", OperationID: "create", Mode: "multiplayer"})
		rooms[i], _ = store.Load(context.Background(), a.RoomID)
	}
	joined := make(chan error, 2)
	for i, r := range rooms {
		go func() {
			_, err := s.Execute(context.Background(), "guest", "guest", "session-guest", game.Command{Kind: "join", OperationID: fmt.Sprintf("join%d", i), Code: r.Code})
			joined <- err
		}()
	}
	a, b := <-joined, <-joined
	if (a == nil) == (b == nil) || (a != nil && a.Error() != "already_in_room") || (b != nil && b.Error() != "already_in_room") {
		t.Fatalf("concurrent joins must admit exactly one membership: %v %v", a, b)
	}
	if _, err := store.ForUser(context.Background(), "guest"); errors.Is(err, game.ErrNotFound) {
		t.Fatal("successful join did not persist membership")
	}
}

// A whole-batch scheduler would leave the healthy room on its first tick until
// the gated calculation finishes, even though a calculation slot is available.
func TestScheduledRoomKeepsAdvancingWhileAnotherRoomIsSlow(t *testing.T) {
	s, store, now := fixture(t)
	x, y := 100.0, 400.0
	singleRoom(t, s, "slow", &x)
	fast := singleRoom(t, s, "fast", &y)
	base, started := *now, time.Now()
	s.Clock = func() time.Time { return base.Add(time.Since(started)) }
	gate := &roomGateComputer{Computer: s.Computer, entered: make(chan struct{}, 16), release: make(chan struct{}), x: x}
	s.Computer = gate
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	errs := make(chan error, 16)
	go func() {
		adapter.New(s, nil).Run(ctx, func(err error) { errs <- err })
		close(done)
	}()
	t.Cleanup(func() {
		cancel()
		close(gate.release)
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("scheduler did not join its in-flight rooms on shutdown")
		}
	})
	select {
	case <-gate.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("slow room was never scheduled")
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		r, err := store.Load(ctx, fast.ID)
		if err != nil {
			t.Fatal(err)
		}
		if r.Player("fast").State.Ticks >= 18 {
			return // At least three independent 100 ms scheduled advances.
		}
		select {
		case err := <-errs:
			t.Fatal(err)
		case <-gate.entered:
			t.Fatal("the scheduler queued the slow room twice")
		case <-time.After(10 * time.Millisecond):
		}
	}
	t.Fatal("healthy room stopped advancing behind another room's calculation")
}

func TestScheduledRoomsBoundInFlightWorkAndEventuallyVisitEveryRoom(t *testing.T) {
	s, store, now := fixture(t)
	var ids []string
	x := 100.0
	for i := range 12 {
		r := singleRoom(t, s, fmt.Sprintf("player%d", i), &x)
		ids = append(ids, r.ID)
	}
	base, started := *now, time.Now()
	s.Clock = func() time.Time { return base.Add(time.Since(started)) }
	gate := &roomGateComputer{Computer: s.Computer, entered: make(chan struct{}, 32), release: make(chan struct{})}
	s.Computer = gate
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	errs := make(chan error, 32)
	go func() {
		adapter.New(s, nil).Run(ctx, func(err error) { errs <- err })
		close(done)
	}()
	var once sync.Once
	release := func() { once.Do(func() { close(gate.release) }) }
	t.Cleanup(func() { cancel(); release(); <-done })
	for range 4 {
		select {
		case <-gate.entered:
		case <-time.After(3 * time.Second):
			t.Fatal("scheduler did not admit independent rooms")
		}
	}
	select {
	case <-gate.entered:
		t.Fatal("scheduler exceeded its in-flight bound")
	case <-time.After(220 * time.Millisecond):
	}
	release()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		all := true
		for _, id := range ids {
			r, err := store.Load(ctx, id)
			if err != nil {
				t.Fatal(err)
			}
			all = all && r.Players[0].State.Ticks > 0
		}
		if all {
			return
		}
		select {
		case err := <-errs:
			t.Fatal(err)
		case <-time.After(10 * time.Millisecond):
		}
	}
	t.Fatal("rooms outside the first batch starved")
}

type scheduledListBarrier struct {
	game.Store
	lists                       int
	loads                       atomic.Int64
	scanning, release, admitted chan struct{}
	once                        sync.Once
}

func (s *scheduledListBarrier) List(ctx context.Context) ([]string, error) {
	s.lists++
	if s.lists == 2 {
		close(s.scanning)
		select {
		case <-s.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	} else if s.lists > 2 {
		// A completed room must be resubmitted after the slow scan returns,
		// before paying for another scan. Hold the next scan to expose that.
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return s.Store.List(ctx)
}
func (s *scheduledListBarrier) Load(ctx context.Context, id string) (*game.Room, error) {
	if s.loads.Add(1) > 4 {
		s.once.Do(func() { close(s.admitted) })
	}
	return s.Store.Load(ctx, id)
}

func TestScheduledRoomsReleaseCompletedSlotsAfterSlowList(t *testing.T) {
	s, store, now := fixture(t)
	x := 100.0
	ids := make([]string, 4)
	for i := range ids {
		ids[i] = singleRoom(t, s, fmt.Sprintf("scan-player-%d", i), &x).ID
	}
	base, started := *now, time.Now()
	s.Clock = func() time.Time { return base.Add(time.Since(started)) }
	gate := &roomGateComputer{Computer: s.Computer, entered: make(chan struct{}, 16), release: make(chan struct{})}
	s.Computer = gate
	barrier := &scheduledListBarrier{Store: store, scanning: make(chan struct{}), release: make(chan struct{}), admitted: make(chan struct{})}
	s.Store = barrier
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	errs := make(chan error, 8)
	go func() { defer close(done); s.Run(ctx, func(err error) { errs <- err }) }()
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(gate.release) }) }
	t.Cleanup(func() { cancel(); release(); <-done })
	select {
	case <-barrier.scanning:
	case <-time.After(2 * time.Second):
		t.Fatal("second room scan did not start")
	}
	release()
	until := time.Now().Add(time.Second)
	for {
		complete := true
		for _, id := range ids {
			r, err := store.Load(ctx, id)
			if err != nil {
				t.Fatal(err)
			}
			complete = complete && r.Players[0].State.Ticks > 0
		}
		if complete {
			break
		}
		if time.Now().After(until) {
			t.Fatal("first advances did not commit")
		}
		time.Sleep(time.Millisecond)
	}
	// The existing SQL observation is >100ms. Keep the scan open long enough
	// for the just-committed goroutines to enqueue their completion notices.
	time.Sleep(120 * time.Millisecond)
	close(barrier.release)
	select {
	case <-barrier.admitted:
	case err := <-errs:
		t.Fatal(err)
	case <-time.After(time.Second):
		t.Fatal("completed slots stayed occupied until another room scan")
	}
}
