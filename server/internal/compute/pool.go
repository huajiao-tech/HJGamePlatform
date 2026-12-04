package compute

import (
	"context"
	"errors"
	"net"
	"sort"
	"sync"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/diaglog"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

var ErrPoolBusy = errors.New("worker pool wait limit reached")
var ErrNoWorkers = errors.New("no healthy workers")
var ErrPoolClosed = errors.New("worker pool closed")

type Lease interface {
	Initialize(context.Context, *pb.Versions) (*pb.Snapshot, error)
	Execute(context.Context, *pb.ExecuteRequest) (*pb.ExecuteResponse, error)
	Release()
}

type LeaseProvider interface {
	Borrow(context.Context, bool) (Lease, error)
}

type Endpoint struct {
	ID      string
	Address string
}

type WorkerClient interface {
	Initialize(context.Context, *pb.Versions) (*pb.Snapshot, error)
	Execute(context.Context, *pb.ExecuteRequest) (*pb.ExecuteResponse, error)
	Close() error
}

type PoolConfig struct {
	Versions         *pb.Versions
	Factory          func(context.Context, Endpoint) (WorkerClient, error)
	Wait             time.Duration
	InteractiveQueue int
	DueQueue         int
	Log              *diaglog.Logger
}

type PoolStats struct {
	DNSAddresses        int               `json:"dns_addresses"`
	DNSLastSuccessAgeMS int64             `json:"dns_last_success_age_ms"`
	Verified            int               `json:"verified"`
	Pending             int               `json:"pending"`
	Draining            int               `json:"draining"`
	DistinctAddresses   int               `json:"distinct_addresses"`
	Endpoints           int               `json:"endpoints"`
	Healthy             int               `json:"healthy"`
	Busy                int               `json:"busy"`
	Quarantined         int               `json:"quarantined"`
	Interactive         int               `json:"interactiveWaiting"`
	Due                 int               `json:"dueWaiting"`
	InteractiveBorrow   DurationHistogram `json:"interactiveBorrow"`
	DueBorrow           DurationHistogram `json:"dueBorrow"`
	InitializeRPC       DurationHistogram `json:"initializeRpc"`
	ExecuteRPC          DurationHistogram `json:"executeRpc"`
	Occupancy           DurationHistogram `json:"occupancy"`
	Workers             []WorkerStats     `json:"workers"`
	BorrowBusy          uint64            `json:"borrowBusy"`
	BorrowFull          uint64            `json:"borrowFull"`
	BorrowTimeout       uint64            `json:"borrowTimeout"`
	BorrowNoWorkers     uint64            `json:"borrowNoWorkers"`
	BorrowCanceled      uint64            `json:"borrowCanceled"`
	BorrowClosed        uint64            `json:"borrowClosed"`
	BorrowOtherFailures uint64            `json:"borrowOtherFailures"`
	InitializeErrors    uint64            `json:"initializeErrors"`
	ExecuteErrors       uint64            `json:"executeErrors"`
	InitializeStatuses  RPCStatusCounts   `json:"initializeErrorStatuses"`
	ExecuteStatuses     RPCStatusCounts   `json:"executeErrorStatuses"`
}

type RPCStatusCounts struct {
	Aborted           uint64 `json:"aborted"`
	ResourceExhausted uint64 `json:"resourceExhausted"`
	DeadlineExceeded  uint64 `json:"deadlineExceeded"`
	Unavailable       uint64 `json:"unavailable"`
	Canceled          uint64 `json:"canceled"`
	Invalid           uint64 `json:"invalid"`
	Other             uint64 `json:"other"`
}

func (counts *RPCStatusCounts) record(err error) {
	switch status.Code(err) {
	case codes.Aborted:
		counts.Aborted++
	case codes.ResourceExhausted:
		counts.ResourceExhausted++
	case codes.DeadlineExceeded:
		counts.DeadlineExceeded++
	case codes.Unavailable:
		counts.Unavailable++
	case codes.Canceled:
		counts.Canceled++
	case codes.InvalidArgument, codes.OutOfRange, codes.FailedPrecondition:
		counts.Invalid++
	default:
		counts.Other++
	}
}

type WorkerStats struct {
	ID                 string            `json:"endpoint_id"`
	Healthy            bool              `json:"healthy"`
	Busy               bool              `json:"busy"`
	BusyForMS          int64             `json:"busyForMs,omitempty"`
	LastErrorCode      string            `json:"lastErrorCode,omitempty"`
	InitializeRPC      DurationHistogram `json:"initializeRpc"`
	ExecuteRPC         DurationHistogram `json:"executeRpc"`
	Occupancy          DurationHistogram `json:"occupancy"`
	InitializeErrors   uint64            `json:"initializeErrors"`
	ExecuteErrors      uint64            `json:"executeErrors"`
	InitializeStatuses RPCStatusCounts   `json:"initializeErrorStatuses"`
	ExecuteStatuses    RPCStatusCounts   `json:"executeErrorStatuses"`
}

// Buckets are disjoint and cumulative over the process lifetime. Subtract two
// /poolz samples to obtain a time-window distribution without per-room labels.
type DurationHistogram struct {
	BoundsMS [12]float64 `json:"boundsMs"`
	Buckets  [13]uint64  `json:"buckets"`
	Count    uint64      `json:"count"`
	SumMS    float64     `json:"sumMs"`
}

var durationBoundsMS = [12]float64{1, 5, 10, 25, 50, 100, 200, 300, 500, 1000, 3000, 10000}

func NewDurationHistogram() DurationHistogram {
	return DurationHistogram{BoundsMS: durationBoundsMS}
}

func (h *DurationHistogram) Record(duration time.Duration) {
	ms := float64(duration) / float64(time.Millisecond)
	h.Count++
	h.SumMS += ms
	for index, bound := range h.BoundsMS {
		if ms <= bound {
			h.Buckets[index]++
			return
		}
	}
	h.Buckets[len(h.Buckets)-1]++
}

type poolSlot struct {
	endpoint     Endpoint
	client       WorkerClient
	stats        WorkerStats
	healthy      bool
	busy         bool
	busySince    time.Time
	draining     bool
	pending      bool
	lastVerified time.Time
	closeOnce    sync.Once
	retired      bool
}

type poolWaiter struct {
	done chan struct{}
	slot *poolSlot
	due  bool
}

type Pool struct {
	reconcileMu      sync.Mutex
	mu               sync.Mutex
	config           PoolConfig
	slots            map[string]*poolSlot
	waiters          []*poolWaiter
	interactive      int
	due              int
	interactiveTurns int
	closed           bool
	dnsLastSuccess   time.Time
	metrics          PoolStats
	executeCompleted int
	executeTop10     []diaglog.SlowRPC
}

func NewPool(config PoolConfig) (*Pool, error) {
	if config.Factory == nil || config.Versions == nil || config.Wait <= 0 || config.InteractiveQueue < 1 || config.DueQueue < 1 {
		return nil, errors.New("invalid worker pool configuration")
	}
	return &Pool{config: config, slots: make(map[string]*poolSlot), metrics: PoolStats{
		InteractiveBorrow: NewDurationHistogram(), DueBorrow: NewDurationHistogram(),
		InitializeRPC: NewDurationHistogram(), ExecuteRPC: NewDurationHistogram(), Occupancy: NewDurationHistogram(),
	}}, nil
}

// Reconcile applies a valid DNS snapshot. DNS endpoint IDs are normalized addresses.
// A removed leased slot drains before its connection is closed or replaced.
func (p *Pool) Reconcile(ctx context.Context, endpoints []Endpoint) error {
	p.reconcileMu.Lock()
	defer p.reconcileMu.Unlock()
	desired := make(map[string]Endpoint, len(endpoints))
	addresses := map[string]string{}
	if len(endpoints) > 50 {
		return errors.New("too many Worker endpoints")
	}
	for _, e := range endpoints {
		host, port, err := net.SplitHostPort(e.Address)
		if e.ID == "" || err != nil || net.ParseIP(host) == nil || port == "" {
			return errors.New("invalid Worker endpoint")
		}
		if old, ok := addresses[e.Address]; ok && old != e.ID {
			return errors.New("two Worker endpoint IDs share an address")
		}
		if old, ok := desired[e.ID]; ok && old.Address != e.Address {
			return errors.New("Worker endpoint ID has multiple addresses")
		}
		addresses[e.Address] = e.ID
		desired[e.ID] = e
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return ErrPoolClosed
	}
	p.dnsLastSuccess = time.Now()
	p.metrics.DNSAddresses = len(desired)
	var removed []*poolSlot
	for id, slot := range p.slots {
		want, ok := desired[id]
		if ok && want.Address == slot.endpoint.Address && !slot.draining {
			continue
		}
		if !slot.draining {
			slot.draining = true
			// A lease can span several RPCs. Bound retirement even if its caller stalls.
			time.AfterFunc(3*time.Second, func() { p.finishDrain(slot) })
		}
		if !slot.busy {
			removed = append(removed, slot)
		}
	}
	p.mu.Unlock()
	for _, slot := range removed {
		p.finishDrain(slot)
	}
	var firstErr error
	for id, e := range desired {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		p.mu.Lock()
		if p.closed {
			p.mu.Unlock()
			return ErrPoolClosed
		}
		exists := p.slots[id] != nil
		for _, slot := range p.slots {
			if slot.endpoint.Address == e.Address {
				exists = true
			}
		}
		if exists {
			p.mu.Unlock()
			continue
		}
		// Reserve before dialing so health and removal see bounded pending slots.
		slot := &poolSlot{endpoint: e, pending: true, busy: true, busySince: time.Now(), stats: WorkerStats{ID: id, InitializeRPC: NewDurationHistogram(), ExecuteRPC: NewDurationHistogram(), Occupancy: NewDurationHistogram()}}
		p.slots[id] = slot
		p.mu.Unlock()
		client, err := p.config.Factory(ctx, e)
		if err != nil && client != nil {
			_ = client.Close()
			client = nil
		}
		if err == nil && client == nil {
			err = errors.New("Worker factory returned no client")
		}
		if err == nil && !p.attachClient(slot, client) {
			err = ErrPoolClosed
		}
		if err == nil {
			initialCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			_, err = client.Initialize(initialCtx, p.config.Versions)
			cancel()
		}
		p.mu.Lock()
		slot.busy = false
		slot.busySince = time.Time{}
		if !slot.draining && !p.closed {
			slot.healthy = err == nil
			if err == nil {
				slot.pending = false
				slot.lastVerified = time.Now()
			}
			p.pumpLocked()
		}
		draining := slot.draining || p.closed
		p.mu.Unlock()
		if draining {
			p.finishDrain(slot)
		}
		if err != nil {
			p.config.Log.Emit(diaglog.Event{Event: "worker_discovery_result", Level: "WARN", WorkerEndpoint: id, Outcome: "failed", ErrorCode: status.Code(err).String()})
			if firstErr == nil {
				firstErr = err
			}
		} else {
			p.config.Log.Emit(diaglog.Event{Event: "worker_added", WorkerEndpoint: id, Outcome: "healthy"})
		}
	}
	return firstErr
}
func (p *Pool) attachClient(slot *poolSlot, client WorkerClient) bool {
	p.mu.Lock()
	retired := slot.retired || p.closed
	if !retired {
		slot.client = client
	}
	p.mu.Unlock()
	if retired && client != nil {
		_ = client.Close()
	}
	return !retired
}
func (p *Pool) finishDrain(slot *poolSlot) {
	slot.closeOnce.Do(func() {
		p.mu.Lock()
		slot.retired = true
		client := slot.client
		slot.client = nil
		p.mu.Unlock()
		if client != nil {
			_ = client.Close()
		}
		p.mu.Lock()
		if p.slots[slot.endpoint.ID] == slot {
			delete(p.slots, slot.endpoint.ID)
		}
		p.mu.Unlock()
		p.config.Log.Emit(diaglog.Event{Event: "worker_removed", WorkerEndpoint: slot.endpoint.ID})
	})
}

func (p *Pool) idleLocked() *poolSlot {
	for _, slot := range p.slots {
		if slot.healthy && !slot.busy && !slot.draining {
			return slot
		}
	}
	return nil
}

func (p *Pool) healthyLocked() int {
	count := 0
	for _, slot := range p.slots {
		if slot.healthy && !slot.draining {
			count++
		}
	}
	return count
}

func (p *Pool) Borrow(ctx context.Context, due bool) (lease Lease, err error) {
	started := time.Now()
	reason := ""
	defer func() {
		duration := time.Since(started)
		if pooled, ok := lease.(*poolLease); ok {
			pooled.waitDuration = duration
		}
		p.recordBorrow(due, duration, err, reason)
		if err != nil {
			p.config.Log.Emit(diaglog.Event{Event: "pool_borrow_result", Level: "WARN", Outcome: "failed", Stage: reason, ErrorCode: borrowErrorCode(err), DurationMS: duration.Seconds() * 1000})
		}
	}()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil, ErrPoolClosed
	}
	if slot := p.idleLocked(); slot != nil && len(p.waiters) == 0 {
		slot.busy = true
		slot.busySince = time.Now()
		client := slot.client
		p.mu.Unlock()
		return &poolLease{pool: p, slot: slot, client: client, borrowedAt: time.Now()}, nil
	}
	if p.healthyLocked() == 0 {
		p.mu.Unlock()
		return nil, ErrNoWorkers
	}
	if due && p.due >= p.config.DueQueue || !due && p.interactive >= p.config.InteractiveQueue {
		p.mu.Unlock()
		reason = "full"
		return nil, ErrPoolBusy
	}
	waiter := &poolWaiter{done: make(chan struct{}), due: due}
	p.waiters = append(p.waiters, waiter)
	if due {
		p.due++
	} else {
		p.interactive++
	}
	p.pumpLocked()
	p.mu.Unlock()
	timer := time.NewTimer(p.config.Wait)
	defer timer.Stop()
	outcome := 0
	select {
	case <-waiter.done:
		outcome = 1
	case <-timer.C:
		outcome = 2
	case <-ctx.Done():
		outcome = 3
	}
	p.mu.Lock()
	if waiter.slot != nil {
		slot := waiter.slot
		if outcome == 1 && ctx.Err() == nil && !p.closed {
			client := slot.client
			p.mu.Unlock()
			return &poolLease{pool: p, slot: slot, client: client, borrowedAt: time.Now()}, nil
		}
		p.releaseLocked(slot, false)
		closed := p.closed
		p.mu.Unlock()
		if closed {
			return nil, ErrPoolClosed
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		reason = "timeout"
		return nil, ErrPoolBusy
	}
	if p.closed {
		p.mu.Unlock()
		return nil, ErrPoolClosed
	}
	for i, queued := range p.waiters {
		if queued == waiter {
			p.waiters = append(p.waiters[:i], p.waiters[i+1:]...)
			p.countWaiterLocked(waiter, -1)
			break
		}
	}
	p.mu.Unlock()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	reason = "timeout"
	return nil, ErrPoolBusy
}

func (p *Pool) recordBorrow(due bool, duration time.Duration, err error, reason string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if due {
		p.metrics.DueBorrow.Record(duration)
	} else {
		p.metrics.InteractiveBorrow.Record(duration)
	}
	switch {
	case errors.Is(err, ErrPoolBusy):
		p.metrics.BorrowBusy++
		if reason == "full" {
			p.metrics.BorrowFull++
		} else {
			p.metrics.BorrowTimeout++
		}
	case errors.Is(err, ErrNoWorkers):
		p.metrics.BorrowNoWorkers++
	case errors.Is(err, ErrPoolClosed):
		p.metrics.BorrowClosed++
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		p.metrics.BorrowCanceled++
	case err != nil:
		p.metrics.BorrowOtherFailures++
	}
}

func (p *Pool) recordRPC(slot *poolSlot, initializing bool, duration time.Duration, err error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if err == nil {
		slot.lastVerified = time.Now()
	}
	if initializing {
		p.metrics.InitializeRPC.Record(duration)
		slot.stats.InitializeRPC.Record(duration)
		if err != nil {
			p.metrics.InitializeErrors++
			slot.stats.InitializeErrors++
			p.metrics.InitializeStatuses.record(err)
			slot.stats.InitializeStatuses.record(err)
		}
	} else {
		p.metrics.ExecuteRPC.Record(duration)
		slot.stats.ExecuteRPC.Record(duration)
		if err != nil {
			slot.stats.LastErrorCode = status.Code(err).String()
			p.metrics.ExecuteErrors++
			slot.stats.ExecuteErrors++
			p.metrics.ExecuteStatuses.record(err)
			slot.stats.ExecuteStatuses.record(err)
		}
	}
}

func (p *Pool) countWaiterLocked(waiter *poolWaiter, delta int) {
	if waiter.due {
		p.due += delta
	} else {
		p.interactive += delta
	}
}

func (p *Pool) pumpLocked() {
	for len(p.waiters) > 0 {
		slot := p.idleLocked()
		if slot == nil {
			return
		}
		index := 0
		wantDue := p.due > 0 && (p.interactiveTurns == 0 || p.interactive == 0)
		for i, queued := range p.waiters {
			if queued.due == wantDue {
				index = i
				break
			}
		}
		waiter := p.waiters[index]
		p.waiters = append(p.waiters[:index], p.waiters[index+1:]...)
		p.countWaiterLocked(waiter, -1)
		if waiter.due {
			p.interactiveTurns = 3
		} else if p.interactiveTurns > 0 {
			p.interactiveTurns--
		}
		slot.busy = true
		slot.busySince = time.Now()
		waiter.slot = slot
		close(waiter.done)
	}
}

func (p *Pool) releaseLocked(slot *poolSlot, bad bool) {
	slot.busy = false
	slot.busySince = time.Time{}
	if bad {
		slot.healthy = false
	}
	if !slot.draining {
		p.pumpLocked()
	}
}

type poolLease struct {
	pool         *Pool
	slot         *poolSlot
	client       WorkerClient
	once         sync.Once
	bad          bool
	borrowedAt   time.Time
	waitDuration time.Duration
}

func (lease *poolLease) note(err error) {
	if err == nil {
		return
	}
	switch status.Code(err) {
	case codes.ResourceExhausted, codes.InvalidArgument, codes.OutOfRange, codes.FailedPrecondition:
		return
	}
	lease.bad = true
}

func (lease *poolLease) Initialize(ctx context.Context, versions *pb.Versions) (*pb.Snapshot, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	started := time.Now()
	result, err := lease.client.Initialize(ctx, versions)
	lease.pool.recordRPC(lease.slot, true, time.Since(started), err)
	lease.note(err)
	return result, err
}

func (lease *poolLease) Execute(ctx context.Context, request *pb.ExecuteRequest) (*pb.ExecuteResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	started := time.Now()
	result, err := lease.client.Execute(ctx, request)
	duration := time.Since(started)
	lease.pool.recordRPC(lease.slot, false, duration, err)
	outcome := "ok"
	if err != nil {
		outcome = "error"
	}
	record := diaglog.SlowRPC{WorkerEndpoint: lease.slot.endpoint.ID, DurationMS: duration.Seconds() * 1000, Outcome: outcome}
	if request != nil {
		record.OperationID = request.OperationId
	}
	lease.pool.recordSlowRPC(record)
	event := diaglog.Event{Event: "worker_rpc_result", OperationID: record.OperationID, WorkerEndpoint: record.WorkerEndpoint, Outcome: outcome, RPCMS: record.DurationMS, PoolWaitMS: lease.waitDuration.Seconds() * 1000}
	if err != nil {
		event.Level, event.ErrorCode = "WARN", status.Code(err).String()
	}
	lease.pool.config.Log.Emit(event)
	lease.note(err)
	return result, err
}

func (lease *poolLease) Release() {
	lease.once.Do(func() {
		lease.pool.mu.Lock()
		occupied := time.Since(lease.borrowedAt)
		lease.pool.metrics.Occupancy.Record(occupied)
		lease.slot.stats.Occupancy.Record(occupied)
		lease.pool.releaseLocked(lease.slot, lease.bad)
		draining := lease.slot.draining
		lease.pool.mu.Unlock()
		if draining {
			lease.pool.finishDrain(lease.slot)
		}
		if lease.bad {
			lease.pool.config.Log.Emit(diaglog.Event{Event: "worker_quarantined", Level: "WARN", WorkerEndpoint: lease.slot.endpoint.ID})
		}
	})
}

// These methods allow direct use where a room step has exactly one RPC. The
// room service uses Borrow lazily to retain one slot across a multi-RPC step.
func (p *Pool) Initialize(ctx context.Context, versions *pb.Versions) (*pb.Snapshot, error) {
	lease, err := p.Borrow(ctx, false)
	if err != nil {
		return nil, err
	}
	defer lease.Release()
	return lease.Initialize(ctx, versions)
}

func (p *Pool) Execute(ctx context.Context, request *pb.ExecuteRequest) (*pb.ExecuteResponse, error) {
	lease, err := p.Borrow(ctx, false)
	if err != nil {
		return nil, err
	}
	defer lease.Release()
	return lease.Execute(ctx, request)
}

func (p *Pool) Stats() PoolStats {
	p.mu.Lock()
	defer p.mu.Unlock()
	stats := p.metrics
	stats.DNSLastSuccessAgeMS = -1
	if !p.dnsLastSuccess.IsZero() {
		stats.DNSLastSuccessAgeMS = time.Since(p.dnsLastSuccess).Milliseconds()
	}
	stats.Healthy, stats.Interactive, stats.Due = p.healthyLocked(), p.interactive, p.due
	addresses := map[string]bool{}
	for _, slot := range p.slots {
		if slot.draining {
			stats.Draining++
			continue
		}
		stats.Endpoints++
		addresses[slot.endpoint.Address] = true
		if slot.pending {
			stats.Pending++
		}
		if slot.busy {
			stats.Busy++
		}
		if !slot.healthy {
			stats.Quarantined++
		}
		if slot.healthy && !slot.lastVerified.IsZero() && time.Since(slot.lastVerified) <= 15*time.Second {
			stats.Verified++
		}
		worker := slot.stats
		worker.Healthy, worker.Busy = slot.healthy, slot.busy
		if slot.busy {
			worker.BusyForMS = time.Since(slot.busySince).Milliseconds()
		}
		stats.Workers = append(stats.Workers, worker)
	}
	stats.DistinctAddresses = len(addresses)
	sort.Slice(stats.Workers, func(i, j int) bool { return stats.Workers[i].ID < stats.Workers[j].ID })
	return stats
}

func borrowErrorCode(err error) string {
	switch {
	case errors.Is(err, ErrNoWorkers):
		return "no_workers"
	case errors.Is(err, ErrPoolBusy):
		return "pool_busy"
	case errors.Is(err, ErrPoolClosed):
		return "pool_closed"
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, context.DeadlineExceeded):
		return "deadline"
	default:
		return "other"
	}
}

func (p *Pool) recordSlowRPC(record diaglog.SlowRPC) {
	p.mu.Lock()
	p.executeCompleted++
	p.executeTop10 = append(p.executeTop10, record)
	sort.Slice(p.executeTop10, func(i, j int) bool { return p.executeTop10[i].DurationMS > p.executeTop10[j].DurationMS })
	if len(p.executeTop10) > 10 {
		p.executeTop10 = p.executeTop10[:10]
	}
	p.mu.Unlock()
}

// TakeExecuteWindow returns only calls completed since the previous take.
func (p *Pool) TakeExecuteWindow() (int, []diaglog.SlowRPC) {
	p.mu.Lock()
	defer p.mu.Unlock()
	count := p.executeCompleted
	top := append([]diaglog.SlowRPC{}, p.executeTop10...)
	p.executeCompleted = 0
	p.executeTop10 = nil
	return count, top
}

// Probe only unleased slots. Healthy idle Workers are reverified every five
// seconds; quarantined Workers retry each second. Each probe owns its busy slot.
func (p *Pool) RunProbes(ctx context.Context) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		p.mu.Lock()
		var probing []*poolSlot
		for _, slot := range p.slots {
			if !p.closed && !slot.busy && !slot.draining && (!slot.healthy || time.Since(slot.lastVerified) >= 5*time.Second) {
				slot.busy = true
				slot.busySince = time.Now()
				probing = append(probing, slot)
			}
		}
		p.mu.Unlock()
		var wg sync.WaitGroup
		for _, slot := range probing {
			wg.Go(func() { p.probe(ctx, slot) })
		}
		wg.Wait()
	}
}
func (p *Pool) probe(ctx context.Context, slot *poolSlot) {
	probeCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	p.mu.Lock()
	client := slot.client
	p.mu.Unlock()
	var err error
	if client == nil {
		client, err = p.config.Factory(probeCtx, slot.endpoint)
		if err != nil && client != nil {
			_ = client.Close()
			client = nil
		}
		if err == nil && client == nil {
			err = errors.New("nil Worker client")
		}
		if err == nil && !p.attachClient(slot, client) {
			err = ErrPoolClosed
		}
	}
	if err == nil {
		_, err = client.Initialize(probeCtx, p.config.Versions)
	}
	p.mu.Lock()
	wasHealthy := slot.healthy
	slot.healthy = err == nil && !slot.draining && !p.closed
	if slot.healthy {
		slot.pending = false
		slot.lastVerified = time.Now()
	}
	p.releaseLocked(slot, false)
	draining := slot.draining || p.closed
	p.mu.Unlock()
	if draining {
		p.finishDrain(slot)
	}
	if !wasHealthy && err == nil {
		p.config.Log.Emit(diaglog.Event{Event: "worker_recovered", WorkerEndpoint: slot.endpoint.ID})
	}
}

func (p *Pool) Close() error {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil
	}
	p.closed = true
	var slots []*poolSlot
	for _, slot := range p.slots {
		slot.draining = true
		slots = append(slots, slot)
	}
	for _, waiter := range p.waiters {
		close(waiter.done)
	}
	p.waiters = nil
	p.interactive, p.due = 0, 0
	p.mu.Unlock()
	for _, slot := range slots {
		p.finishDrain(slot)
	}
	return nil
}
