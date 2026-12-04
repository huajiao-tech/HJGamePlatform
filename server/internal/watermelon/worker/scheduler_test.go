package worker

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
)

// Lease tests control slot completion directly. No sleep or RPC timing decides
// which room wins a slot; the remote tests cover the actual transport as well.
func schedulerPool(t *testing.T, slots int) *Pool {
	t.Helper()
	p := remotePool(t, &remoteFixture{identity: remoteIdentity()})
	p.config.QueueLimit, p.config.Wait = 32, time.Second
	p.mu.Lock()
	for _, e := range p.endpoints {
		for i := 1; i < slots; i++ {
			p.endpoints[fmt.Sprint(i)] = &endpoint{healthy: true, connection: e.connection}
		}
		break
	}
	p.mu.Unlock()
	return p
}

func waitQueued(t *testing.T, p *Pool, n int) {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for p.Stats().Waiting != n {
		if time.Now().After(deadline) {
			t.Fatalf("waiting=%d, want %d", p.Stats().Waiting, n)
		}
		time.Sleep(time.Millisecond)
	}
}

func TestRoomQueueUsesFiveSlotsThenRotatesWithoutBarging(t *testing.T) {
	p := schedulerPool(t, 5)
	a := game.WithComputeRoom(context.Background(), "app-a", "room")
	b := game.WithComputeRoom(context.Background(), "app-b", "room")
	var active []*endpoint
	for range 5 {
		e, err := p.borrow(a)
		if err != nil {
			t.Fatal(err)
		}
		active = append(active, e)
	}
	if p.Stats().Busy != 5 {
		t.Fatal("single room could not use all five slots")
	}
	type grant struct {
		name string
		e    *endpoint
		err  error
	}
	grants := make(chan grant, 4)
	queue := func(ctx context.Context, name string, n int) {
		go func() { e, err := p.borrow(ctx); grants <- grant{name, e, err} }()
		waitQueued(t, p, n)
	}
	queue(a, "a1", 1)
	queue(a, "a2", 2)
	queue(b, "b1", 3)
	queue(b, "b2", 4)
	for i, name := range []string{"a1", "b1", "a2", "b2"} {
		p.release(active[i], true)
		select {
		case g := <-grants:
			if g.err != nil || g.name != name {
				t.Fatalf("grant=%s err=%v, want %s", g.name, g.err, name)
			}
			active[i] = g.e
		case <-time.After(time.Second):
			t.Fatal("slot stranded")
		}
	}
	for _, e := range active {
		p.release(e, true)
	}
	if s := p.Stats(); s.Waiting != 0 || s.Busy != 0 {
		t.Fatalf("leaked leases: %+v", s)
	}
}

func TestCancelledAndExpiredRoomWaitersCannotTakeNextSlot(t *testing.T) {
	p := schedulerPool(t, 1)
	e, err := p.borrow(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(game.WithComputeRoom(context.Background(), "app", "cancelled"))
	done := make(chan error, 1)
	go func() { _, err := p.borrow(ctx); done <- err }()
	waitQueued(t, p, 1)
	cancel()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	waitQueued(t, p, 0)
	p.config.Wait = 10 * time.Millisecond
	if _, err := p.borrow(context.Background()); !errors.Is(err, errBusy) {
		t.Fatal(err)
	}
	waitQueued(t, p, 0)
	p.release(e, true)
	next, err := p.borrow(context.Background())
	if err != nil {
		t.Fatal("cancelled waiter stranded the only slot", err)
	}
	p.release(next, true)
}

func TestCloseReleasesAllQueuedRooms(t *testing.T) {
	p := schedulerPool(t, 1)
	if _, err := p.borrow(context.Background()); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 2)
	for i := range 2 {
		go func() {
			_, err := p.borrow(game.WithComputeRoom(context.Background(), "app", fmt.Sprint(i)))
			done <- err
		}()
	}
	waitQueued(t, p, 2)
	p.Close()
	for range 2 {
		if err := <-done; !errors.Is(err, errUnavailable) {
			t.Fatal(err)
		}
	}
	if p.Stats().Waiting != 0 {
		t.Fatal("closed queue retains rooms")
	}
}

func TestCancelledHeadCannotConsumeReleasedSlot(t *testing.T) {
	p := schedulerPool(t, 1)
	e, err := p.borrow(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(game.WithComputeRoom(context.Background(), "app", "cancelled"))
	defer cancel()
	cancelled := make(chan error, 1)
	go func() { _, err := p.borrow(ctx); cancelled <- err }()
	waitQueued(t, p, 1)
	next := make(chan *endpoint, 1)
	failed := make(chan error, 1)
	go func() {
		e, err := p.borrow(game.WithComputeRoom(context.Background(), "app", "normal"))
		next <- e
		failed <- err
	}()
	waitQueued(t, p, 2)
	// Hold the dispatcher lock across cancellation and release so the caller's
	// cancellation cleanup cannot hide a cancelled head from dispatchLocked.
	p.mu.Lock()
	cancel()
	p.releaseLocked(e, true)
	p.mu.Unlock()
	if err := <-cancelled; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	select {
	case e := <-next:
		if err := <-failed; err != nil || e == nil {
			t.Fatal("next room did not receive released slot", err)
		}
		p.release(e, true)
	case <-time.After(time.Second):
		t.Fatal("cancelled head consumed the slot")
	}
}

func TestFencedLastEndpointFailsQueuedRoomsImmediately(t *testing.T) {
	p := schedulerPool(t, 1)
	e, err := p.borrow(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := p.borrow(context.Background()); done <- err }()
	waitQueued(t, p, 1)
	p.release(e, false)
	if err := <-done; !errors.Is(err, errUnavailable) {
		t.Fatal(err)
	}
	if p.Stats().Waiting != 0 || p.Stats().Healthy != 0 {
		t.Fatal("fenced pool retained queued work")
	}
}
