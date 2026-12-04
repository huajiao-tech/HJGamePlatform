// Package worker owns the stateless remote watermelon computation pool.
// Production code never creates a Node process or owns authoritative board state.
package worker

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"regexp"
	"sort"
	"sync"
	"time"

	pb "billiards.local/server/gen/watermelon/v1"
	"billiards.local/server/internal/compute"
	"billiards.local/server/internal/watermelon/game"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/status"
)

const MaxInputBytes = 1024 * 1024
const MaxOutputBytes = 2 * 1024 * 1024

var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
var errUnavailable = errors.New("worker_unavailable")
var errBusy = errors.New("worker_busy")

type Identity struct {
	ProtocolVersion uint32 `json:"protocolVersion"`
	CoreID          string `json:"coreId"`
	SimulationID    string `json:"simulationId"`
	NodeVersion     string `json:"nodeVersion"`
	Architecture    string `json:"architecture"`
}

func (id Identity) valid() bool {
	return id.ProtocolVersion == 1 && digestPattern.MatchString(id.CoreID) && digestPattern.MatchString(id.SimulationID) && id.NodeVersion == "20.20.2" && (id.Architecture == "x64" || id.Architecture == "arm64")
}
func (id Identity) matches(other *pb.Identity) bool {
	return other != nil && other.ProtocolVersion == id.ProtocolVersion && other.CoreId == id.CoreID && other.SimulationId == id.SimulationID && other.NodeVersion == id.NodeVersion && other.Architecture == id.Architecture
}
func ReadIdentity(path string) (Identity, error) {
	var id Identity
	data, err := os.ReadFile(path)
	if err != nil || len(data) > 4096 || json.Unmarshal(data, &id) != nil || !id.valid() {
		return id, errors.New("invalid watermelon runtime identity manifest")
	}
	return id, nil
}

type Config struct {
	Identity        Identity
	Discovery       *compute.Discovery
	Endpoints       []compute.Endpoint // Explicit local/test addresses; deployed services use DNS.
	Transport       credentials.TransportCredentials
	AllowLoopback   bool
	QueueLimit      int
	Wait            time.Duration
	RPCTimeout      time.Duration
	RefreshInterval time.Duration
}
type endpoint struct {
	address                 string
	connection              *grpc.ClientConn
	rpc                     pb.WatermelonWorkerClient
	healthy, busy, draining bool
}
type Pool struct {
	config     Config
	mu         sync.Mutex
	refreshMu  sync.Mutex
	endpoints  map[string]*endpoint
	queues     []*roomQueue
	byRoom     map[string]*roomQueue
	waiting    int
	queueStats QueueStats
	ctx        context.Context
	cancel     context.CancelFunc
	closed     bool
}
type Stats struct {
	CoreID       string     `json:"core_id"`
	SimulationID string     `json:"simulation_id"`
	Healthy      int        `json:"healthy_workers"`
	Busy         int        `json:"busy_workers"`
	Waiting      int        `json:"waiting"`
	Endpoints    int        `json:"discovered_workers"`
	Queue        QueueStats `json:"queue"`
}

// NewRemote validates configuration without waiting for a dependency. The
// application remains ready for other games while Run discovers this pool.
func NewRemote(c Config) (*Pool, error) {
	if !c.Identity.valid() || c.Transport == nil || (c.Discovery == nil && len(c.Endpoints) == 0) {
		return nil, errors.New("invalid watermelon remote configuration")
	}
	if c.QueueLimit == 0 {
		c.QueueLimit = 32
	}
	if c.Wait == 0 {
		c.Wait = 300 * time.Millisecond
	}
	if c.RPCTimeout == 0 {
		c.RPCTimeout = 3 * time.Second
	}
	if c.RefreshInterval == 0 {
		c.RefreshInterval = 5 * time.Second
	}
	if c.QueueLimit < 1 || c.QueueLimit > 32 || c.Wait <= 0 || c.Wait > time.Second || c.RPCTimeout <= 0 || c.RPCTimeout > 3*time.Second || c.RefreshInterval <= 0 {
		return nil, errors.New("invalid watermelon remote budgets")
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &Pool{config: c, endpoints: map[string]*endpoint{}, byRoom: make(map[string]*roomQueue), ctx: ctx, cancel: cancel}, nil
}
func (p *Pool) Identity() string { return p.config.Identity.SimulationID }
func (p *Pool) CoreID() string   { return p.config.Identity.CoreID }

// ComputeParallelism is only a local submission hint, never a reservation.
// Central leasing remains authoritative as health/room demand changes.
func (p *Pool) ComputeParallelism() int { return max(1, p.Stats().Healthy) }
func (p *Pool) Stats() Stats {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := Stats{CoreID: p.CoreID(), SimulationID: p.Identity(), Endpoints: len(p.endpoints), Waiting: p.waiting, Queue: p.queueStats}
	for _, e := range p.endpoints {
		if e.healthy && !e.draining {
			s.Healthy++
		}
		if e.busy {
			s.Busy++
		}
	}
	return s
}
func (p *Pool) Refresh(ctx context.Context) error {
	if p.config.Discovery != nil {
		return p.config.Discovery.Refresh(ctx, p)
	}
	return p.Reconcile(ctx, p.config.Endpoints)
}
func (p *Pool) Run(ctx context.Context, report func(error)) {
	ticker := time.NewTicker(p.config.RefreshInterval)
	defer ticker.Stop()
	for {
		if ctx.Err() != nil || p.ctx.Err() != nil {
			return
		}
		probe, cancel := context.WithTimeout(ctx, 2*time.Second)
		err := p.Refresh(probe)
		cancel()
		if err != nil && ctx.Err() == nil && report != nil {
			report(err)
		}
		select {
		case <-ctx.Done():
			return
		case <-p.ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Reconcile shares only the DNS endpoint contract with billiards. All RPC
// connections, identities, leases and failures belong to this game alone.
func (p *Pool) Reconcile(ctx context.Context, addresses []compute.Endpoint) error {
	p.refreshMu.Lock()
	defer p.refreshMu.Unlock()
	if len(addresses) == 0 || len(addresses) > 50 {
		return errors.New("invalid watermelon endpoint set")
	}
	desired := map[string]bool{}
	for _, a := range addresses {
		host, port, err := net.SplitHostPort(a.Address)
		ip := net.ParseIP(host)
		if err != nil || port == "" || ip == nil || ip.IsUnspecified() || ip.IsMulticast() || (!p.config.AllowLoopback && ip.IsLoopback()) || desired[a.Address] {
			return errors.New("invalid watermelon endpoint")
		}
		desired[a.Address] = true
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return errUnavailable
	}
	for address, e := range p.endpoints {
		if !desired[address] {
			e.draining = true
			delete(p.endpoints, address)
			if !e.busy {
				e.connection.Close()
			}
		}
	}
	p.dispatchLocked()
	p.mu.Unlock()
	ordered := make([]string, 0, len(desired))
	for a := range desired {
		ordered = append(ordered, a)
	}
	sort.Strings(ordered)
	for _, address := range ordered {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		p.mu.Lock()
		if p.closed {
			p.mu.Unlock()
			return errUnavailable
		}
		e := p.endpoints[address]
		if e == nil {
			connection, err := grpc.NewClient(address, grpc.WithTransportCredentials(p.config.Transport.Clone()), grpc.WithDisableRetry(), grpc.WithDefaultCallOptions(grpc.MaxRetryRPCBufferSize(0), grpc.MaxCallSendMsgSize(MaxInputBytes+4096), grpc.MaxCallRecvMsgSize(MaxOutputBytes+4096)))
			if err != nil {
				p.mu.Unlock()
				return errUnavailable
			}
			e = &endpoint{address: address, connection: connection, rpc: pb.NewWatermelonWorkerClient(connection)}
			p.endpoints[address] = e
		}
		if e.busy {
			p.mu.Unlock()
			continue
		}
		// Reserve the endpoint while probing so a normal Compute cannot race it.
		e.busy = true
		p.mu.Unlock()
		probe, cancel := context.WithTimeout(ctx, time.Second)
		e.connection.ResetConnectBackoff()
		id, err := e.rpc.GetIdentity(probe, &pb.IdentityRequest{}, grpc.WaitForReady(true))
		cancel()
		p.mu.Lock()
		e.busy = false
		e.healthy = err == nil && p.config.Identity.matches(id)
		if p.closed || e.draining {
			e.connection.Close()
		}
		p.dispatchLocked()
		p.mu.Unlock()
	}
	return nil
}
func (p *Pool) Compute(ctx context.Context, state *game.Simulation, seed uint32, until int64, action *game.Action) (*game.ComputeResult, error) {
	if action != nil && !action.Valid() {
		return nil, errors.New("worker_input_invalid")
	}
	start := int64(0)
	if state != nil {
		start = state.Ticks
	}
	if until < start || until-start > 60 || start < 0 {
		return nil, errors.New("worker_input_invalid")
	}
	ctx, cancel := context.WithTimeout(ctx, p.config.RPCTimeout)
	defer cancel()
	if until-start <= 12 {
		return p.computeChunk(ctx, state, seed, until, action)
	}
	// A backlog must not retain one Worker for all 60 ticks. Return its lease
	// between <=12-tick chunks so the room dispatcher can run other rooms.
	// Intermediate boundaries are existing 3-tick presentation boundaries;
	// they introduce no additional frames. The original overall deadline and
	// maximum 60-tick advance still apply, and actions execute only at the end.
	current := state
	var last *game.ComputeResult
	frames := make([]game.PresentationFrame, 0)
	events := make([]json.RawMessage, 0)
	collect := func(result *game.ComputeResult) error {
		var batch []json.RawMessage
		if err := json.Unmarshal(result.Events, &batch); err != nil {
			return errors.New("worker_result_invalid")
		}
		events = append(events, batch...)
		frames = append(frames, result.Frames...)
		last = result
		return nil
	}
	for until-start > 12 && (current == nil || current.Phase == "playing") {
		target := (start + 12) / 3 * 3
		part, err := p.computeChunk(ctx, current, seed, target, nil)
		if err != nil {
			return nil, err
		}
		if err := collect(part); err != nil {
			return nil, err
		}
		current, start = part.State, part.State.Ticks
	}
	if last == nil || last.State.Phase == "playing" || action != nil {
		part, err := p.computeChunk(ctx, current, seed, until, action)
		if err != nil {
			return nil, err
		}
		if err := collect(part); err != nil {
			return nil, err
		}
	}
	last.Frames = frames
	var err error
	last.Events, err = json.Marshal(events)
	return last, err
}

func (p *Pool) computeChunk(ctx context.Context, state *game.Simulation, seed uint32, until int64, action *game.Action) (*game.ComputeResult, error) {
	start := int64(0)
	if state != nil {
		start = state.Ticks
	}
	e, err := p.borrow(ctx)
	if err != nil {
		return nil, err
	}
	valid := true
	defer func() { p.release(e, valid) }()
	// Encode only admitted work. A full/expired queue must not spend CPU
	// serializing a checkpoint that will never reach a Worker.
	payload, err := json.Marshal(struct {
		State  *game.Simulation `json:"state,omitempty"`
		Seed   uint32           `json:"seed"`
		Until  int64            `json:"untilTick"`
		Action *game.Action     `json:"action,omitempty"`
	}{state, seed, until, action})
	if err != nil || len(payload) > MaxInputBytes {
		return nil, errors.New("worker_input_invalid")
	}
	id := p.config.Identity
	response, err := e.rpc.Compute(ctx, &pb.ComputeRequest{ProtocolVersion: id.ProtocolVersion, CoreId: id.CoreID, SimulationId: id.SimulationID, Payload: payload})
	if err != nil {
		code := status.Code(err)
		valid = code != codes.Unavailable && code != codes.Internal && code != codes.FailedPrecondition
		if code == codes.ResourceExhausted {
			return nil, errBusy
		}
		return nil, errUnavailable
	}
	if response == nil || !id.matches(response.Identity) || len(response.Payload) > MaxOutputBytes {
		valid = false
		return nil, errors.New("worker_result_invalid")
	}
	result, err := game.DecodeComputeResult(response.Payload)
	if err != nil || result.Error != "" || result.State == nil || result.State.Schema != 3 || result.State.RulesVersion != 5 || result.State.Ticks < start || result.State.Ticks > until || (result.State.Phase == "playing" && result.State.Ticks != until) || len(result.State.Fruits) > 160 {
		valid = false
		return nil, errors.New("worker_result_invalid")
	}
	return result, nil
}
func (p *Pool) Close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return
	}
	p.closed = true
	p.cancel()
	for _, e := range p.endpoints {
		e.connection.Close()
	}
	p.dispatchLocked()
}
