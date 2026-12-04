package compute

import (
	pb "billiards.local/server/gen/worker/v1"
	"context"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type trackedWorker struct {
	testWorker
	closes atomic.Int32
}

func (w *trackedWorker) Close() error { w.closes.Add(1); return nil }
func TestDNSPoolDrainDoesNotDuplicateAddress(t *testing.T) {
	var created atomic.Int32
	var clients []*trackedWorker
	p, e := NewPool(PoolConfig{Versions: versions(), Wait: 300 * time.Millisecond, InteractiveQueue: 45, DueQueue: 2, Factory: func(context.Context, Endpoint) (WorkerClient, error) {
		created.Add(1)
		w := &trackedWorker{}
		clients = append(clients, w)
		return w, nil
	}})
	if e != nil {
		t.Fatal(e)
	}
	defer p.Close()
	endpoint := Endpoint{ID: "10.0.0.1:50051", Address: "10.0.0.1:50051"}
	if e = p.Reconcile(context.Background(), []Endpoint{endpoint}); e != nil {
		t.Fatal(e)
	}
	lease, e := p.Borrow(context.Background(), false)
	if e != nil {
		t.Fatal(e)
	}
	if e = p.Reconcile(context.Background(), nil); e != nil {
		t.Fatal(e)
	}
	if p.Stats().Draining != 1 || p.Stats().Healthy != 0 || clients[0].closes.Load() != 0 {
		t.Fatal("busy slot was closed or remained dispatchable")
	}
	if e = p.Reconcile(context.Background(), []Endpoint{endpoint}); e != nil {
		t.Fatal(e)
	}
	if created.Load() != 1 {
		t.Fatal("draining address duplicated")
	}
	lease.Release()
	if clients[0].closes.Load() != 1 || p.Stats().Draining != 0 {
		t.Fatal("lease release did not close once")
	}
	if e = p.Reconcile(context.Background(), []Endpoint{endpoint}); e != nil {
		t.Fatal(e)
	}
	if created.Load() != 2 || p.Stats().Healthy != 1 {
		t.Fatal("address not recreated after drain")
	}
	p.mu.Lock()
	p.slots[endpoint.ID].lastVerified = time.Now().Add(-16 * time.Second)
	p.mu.Unlock()
	if p.Stats().Verified != 0 {
		t.Fatal("stale verification accepted")
	}
	data, _ := json.Marshal(p.ReleaseHealth("test", "sha", 1))
	if strings.Contains(string(data), "10.0.0.1") || strings.Contains(string(data), "pod_uid") {
		t.Fatal("public health leaked internal identity")
	}
}
func TestDNSPoolRetiredLeaseKeepsClientReference(t *testing.T) {
	p, _ := makeTestPool(t, 1, 300*time.Millisecond, 0)
	lease, e := p.Borrow(context.Background(), false)
	if e != nil {
		t.Fatal(e)
	}
	if e = p.Reconcile(context.Background(), nil); e != nil {
		t.Fatal(e)
	}
	p.finishDrain(lease.(*poolLease).slot)
	if _, e = lease.Initialize(context.Background(), &pb.Versions{}); e != nil {
		t.Fatal(e)
	}
	lease.Release()
}

// Healthy probes must obey the same lease ownership as business requests.
func TestDNSPoolProbeSkipsLeasedWorkerAndReverifiesIdle(t *testing.T) {
	p, _ := makeTestPool(t, 1, 300*time.Millisecond, 0)
	p.mu.Lock()
	for _, s := range p.slots {
		s.lastVerified = time.Now().Add(-16 * time.Second)
	}
	p.mu.Unlock()
	lease, err := p.Borrow(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { p.RunProbes(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	time.Sleep(1100 * time.Millisecond)
	if p.Stats().Verified != 0 {
		t.Fatal("probe ran concurrently with a held lease")
	}
	lease.Release()
	deadline := time.Now().Add(3 * time.Second)
	for p.Stats().Verified != 1 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if p.Stats().Verified != 1 {
		t.Fatal("idle health was not reverified")
	}
}

func TestDNSPoolCloseDuringDialRetiresReturnedClient(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	client := &trackedWorker{}
	p, err := NewPool(PoolConfig{Versions: versions(), Wait: 300 * time.Millisecond, InteractiveQueue: 45, DueQueue: 2, Factory: func(context.Context, Endpoint) (WorkerClient, error) { close(started); <-finish; return client, nil }})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		done <- p.Reconcile(context.Background(), []Endpoint{{ID: "10.0.0.1:50051", Address: "10.0.0.1:50051"}})
	}()
	<-started
	_ = p.Close()
	close(finish)
	if err = <-done; err == nil || client.closes.Load() != 1 || p.Stats().Endpoints != 0 {
		t.Fatal("client leaked after concurrent pool close")
	}
}
