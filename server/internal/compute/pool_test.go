package compute

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type testWorker struct {
	active *atomic.Int32
	peak   *atomic.Int32
	delay  time.Duration
	err    error
}

func (w *testWorker) Initialize(context.Context, *pb.Versions) (*pb.Snapshot, error) {
	return &pb.Snapshot{}, nil
}
func (w *testWorker) Execute(context.Context, *pb.ExecuteRequest) (*pb.ExecuteResponse, error) {
	active := w.active.Add(1)
	for {
		peak := w.peak.Load()
		if active <= peak || w.peak.CompareAndSwap(peak, active) {
			break
		}
	}
	time.Sleep(w.delay)
	w.active.Add(-1)
	return &pb.ExecuteResponse{}, w.err
}
func (w *testWorker) Close() error { return nil }

func makeTestPool(t *testing.T, count int, wait time.Duration, delay time.Duration) (*Pool, *atomic.Int32) {
	t.Helper()
	active, peak := &atomic.Int32{}, &atomic.Int32{}
	p, err := NewPool(PoolConfig{Versions: &pb.Versions{Protocol: 1}, Wait: wait, InteractiveQueue: 45, DueQueue: 2,
		Factory: func(context.Context, Endpoint) (WorkerClient, error) {
			return &testWorker{active: active, peak: peak, delay: delay}, nil
		}})
	if err != nil {
		t.Fatal(err)
	}
	endpoints := make([]Endpoint, count)
	for i := range endpoints {
		endpoints[i] = Endpoint{ID: fmt.Sprintf("pod-%d", i), Address: fmt.Sprintf("127.0.0.%d:50051", i+1)}
	}
	if err = p.Reconcile(context.Background(), endpoints); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Close() })
	return p, peak
}

func TestPoolFiftyCommandsUseAtMostFivePods(t *testing.T) {
	p, peak := makeTestPool(t, 5, 300*time.Millisecond, 8*time.Millisecond)
	start := make(chan struct{})
	var wg sync.WaitGroup
	errorsOut := make(chan error, 50)
	for i := 0; i < 50; i++ {
		wg.Go(func() {
			<-start
			lease, err := p.Borrow(context.Background(), false)
			if err != nil {
				errorsOut <- err
				return
			}
			_, err = lease.Execute(context.Background(), &pb.ExecuteRequest{})
			lease.Release()
			errorsOut <- err
		})
	}
	close(start)
	wg.Wait()
	close(errorsOut)
	for err := range errorsOut {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := peak.Load(); got < 2 || got > 5 {
		t.Fatalf("unexpected concurrent Worker calls: %d", got)
	}
	if stats := p.Stats(); stats.Healthy != 5 || stats.Busy != 0 || stats.Interactive != 0 || stats.Due != 0 {
		t.Fatalf("slots leaked: %+v", stats)
	}
}

func TestExecuteWindowOnlyIncludesCompletedCalls(t *testing.T) {
	p, _ := makeTestPool(t, 1, 100*time.Millisecond, time.Millisecond)
	lease, err := p.Borrow(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * time.Millisecond)
	if stats := p.Stats(); stats.Busy != 1 || stats.Workers[0].BusyForMS < 1 {
		t.Fatalf("in-flight Worker duration missing: %+v", stats.Workers)
	}
	lease.Release()
	for i := 0; i < 12; i++ {
		if _, err := p.Execute(context.Background(), &pb.ExecuteRequest{OperationId: fmt.Sprintf("op-%d", i)}); err != nil {
			t.Fatal(err)
		}
	}
	count, top := p.TakeExecuteWindow()
	if count != 12 || len(top) != 10 {
		t.Fatalf("unexpected completed-call window: %d %+v", count, top)
	}
	for i := range top {
		if top[i].OperationID == "" || i > 0 && top[i-1].DurationMS < top[i].DurationMS {
			t.Fatalf("top 10 not correlated and descending: %+v", top)
		}
	}
	count, top = p.TakeExecuteWindow()
	if count != 0 || len(top) != 0 || top == nil {
		t.Fatalf("empty window retained old calls: %d %+v", count, top)
	}
}

func TestPoolWaitLimitAndCancellationReturnSlots(t *testing.T) {
	p, _ := makeTestPool(t, 1, 30*time.Millisecond, 0)
	held, err := p.Borrow(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	if _, err = p.Borrow(context.Background(), false); !errors.Is(err, ErrPoolBusy) || time.Since(start) < 20*time.Millisecond {
		t.Fatalf("wait limit not enforced: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = p.Borrow(ctx, true); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled wait returned %v", err)
	}
	held.Release()
	held.Release()
	lease, err := p.Borrow(context.Background(), false)
	if err != nil {
		t.Fatalf("released slot unavailable: %v", err)
	}
	lease.Release()
	if stats := p.Stats(); stats.Busy != 0 || stats.Interactive != 0 || stats.Due != 0 {
		t.Fatalf("pool counters leaked: %+v", stats)
	}
	stats := p.Stats()
	if stats.InteractiveBorrow.Count != 3 || stats.DueBorrow.Count != 1 || stats.BorrowBusy != 1 || stats.BorrowTimeout != 1 || stats.BorrowCanceled != 1 {
		t.Fatalf("borrow outcomes missing: %+v", stats)
	}
	var bucketTotal uint64
	for _, count := range stats.InteractiveBorrow.Buckets {
		bucketTotal += count
	}
	if stats.InteractiveBorrow.BoundsMS != durationBoundsMS || bucketTotal != stats.InteractiveBorrow.Count || stats.InteractiveBorrow.SumMS < 20 {
		t.Fatalf("wait duration bucket missing: %+v", stats.InteractiveBorrow)
	}
	if _, err := p.Execute(context.Background(), &pb.ExecuteRequest{}); err != nil {
		t.Fatal(err)
	}
	if stats := p.Stats(); stats.ExecuteRPC.Count != 1 || stats.ExecuteErrors != 0 {
		t.Fatalf("RPC latency missing: %+v", stats)
	}
}

func TestDueWorkGetsAReservedDispatchTurn(t *testing.T) {
	p, _ := makeTestPool(t, 1, 300*time.Millisecond, 0)
	held, err := p.Borrow(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	order := make(chan string, 2)
	for _, task := range []struct {
		name string
		due  bool
	}{{"interactive", false}, {"due", true}} {
		go func(name string, due bool) {
			lease, err := p.Borrow(context.Background(), due)
			if err != nil {
				order <- "error: " + err.Error()
				return
			}
			order <- name
			lease.Release()
		}(task.name, task.due)
		deadline := time.Now().Add(time.Second)
		for time.Now().Before(deadline) {
			stats := p.Stats()
			if task.due && stats.Due == 1 || !task.due && stats.Interactive == 1 {
				break
			}
			time.Sleep(time.Millisecond)
		}
	}
	held.Release()
	if first := <-order; first != "due" {
		t.Fatalf("due task was starved behind interactive work: %s", first)
	}
	if second := <-order; second != "interactive" {
		t.Fatalf("interactive task lost its turn: %s", second)
	}
}

func TestPoolDispatchesThreeInteractiveTurnsPerDueTurn(t *testing.T) {
	p, _ := makeTestPool(t, 1, time.Second, 0)
	held, err := p.Borrow(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	order := make(chan string, 8)
	for index, kind := range []string{"due", "interactive", "interactive", "interactive", "due", "interactive", "interactive", "interactive"} {
		kind := kind
		go func() {
			lease, borrowErr := p.Borrow(context.Background(), kind == "due")
			if borrowErr != nil {
				order <- "error"
				return
			}
			order <- kind
			lease.Release()
		}()
		deadline := time.Now().Add(time.Second)
		for time.Now().Before(deadline) {
			stats := p.Stats()
			if stats.Interactive+stats.Due == index+1 {
				break
			}
			time.Sleep(time.Millisecond)
		}
		if stats := p.Stats(); stats.Interactive+stats.Due != index+1 {
			t.Fatalf("waiter %d was not queued: %+v", index, stats)
		}
	}
	held.Release()
	for _, want := range []string{"due", "interactive", "interactive", "interactive", "due", "interactive", "interactive", "interactive"} {
		if got := <-order; got != want {
			t.Fatalf("dispatch order: got %s, want %s", got, want)
		}
	}
}

func TestPoolQuarantinesAmbiguousWorkerFailure(t *testing.T) {
	active, peak := &atomic.Int32{}, &atomic.Int32{}
	var failing atomic.Bool
	failing.Store(true)
	p, err := NewPool(PoolConfig{Versions: &pb.Versions{}, Wait: 20 * time.Millisecond, InteractiveQueue: 1, DueQueue: 1,
		Factory: func(context.Context, Endpoint) (WorkerClient, error) {
			w := &testWorker{active: active, peak: peak}
			if failing.Load() {
				w.err = status.Error(codes.DeadlineExceeded, "worker call timed out")
			}
			return w, nil
		}})
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	if err = p.Reconcile(context.Background(), []Endpoint{{ID: "one", Address: "127.0.0.1:50051"}}); err != nil {
		t.Fatal(err)
	}
	lease, err := p.Borrow(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	_, err = lease.Execute(context.Background(), &pb.ExecuteRequest{})
	if status.Code(err) != codes.DeadlineExceeded {
		t.Fatalf("unexpected Worker failure: %v", err)
	}
	lease.Release()
	if stats := p.Stats(); stats.Healthy != 0 || stats.ExecuteStatuses.DeadlineExceeded != 1 || len(stats.Workers) != 1 || stats.Workers[0].ExecuteStatuses.DeadlineExceeded != 1 {
		t.Fatalf("timed-out slot was reused: %+v", stats)
	}
	if _, err = p.Borrow(context.Background(), false); !errors.Is(err, ErrNoWorkers) {
		t.Fatalf("quarantined slot accepted work: %v", err)
	}
	// Reconciliation keeps the same ID quarantined; only a successful probe
	// or a different Pod ID is allowed to restore capacity.
	if err = p.Reconcile(context.Background(), []Endpoint{{ID: "one", Address: "127.0.0.1:50051"}}); err != nil || p.Stats().Healthy != 0 {
		t.Fatalf("reconcile bypassed quarantine: %v %+v", err, p.Stats())
	}
}
