package room

import (
	"context"
	"errors"
	"sync"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/compute"
	"billiards.local/server/internal/diaglog"
)

var ErrBusy = errors.New("room computation queue is full or timed out")

type roomGate struct {
	token chan struct{}
	users int
}

// A gate avoids duplicate speculative calculations for the same room. Room
// lifecycle operations deliberately do not take this gate; the database fence
// still decides whether a calculation may commit after a lifecycle change.
func (s *Service) acquireGate(ctx context.Context, id string) (func(), error) {
	started := time.Now()
	s.gatesMu.Lock()
	gate := s.gates[id]
	if gate == nil {
		gate = &roomGate{token: make(chan struct{}, 1)}
		gate.token <- struct{}{}
		s.gates[id] = gate
	}
	if gate.users >= 33 {
		s.gatesMu.Unlock()
		s.recordGate(time.Since(started), "full")
		s.log.Emit(diaglog.Event{Event: "gate_wait_result", Level: "WARN", GameRoomID: id, Outcome: "full", DurationMS: time.Since(started).Seconds() * 1000})
		return nil, ErrBusy
	}
	gate.users++
	s.gatesMu.Unlock()
	waitCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	select {
	case <-gate.token:
		cancel()
		s.recordGate(time.Since(started), "granted")
		var once sync.Once
		return func() {
			once.Do(func() {
				gate.token <- struct{}{}
				s.gatesMu.Lock()
				gate.users--
				if gate.users == 0 {
					delete(s.gates, id)
				}
				s.gatesMu.Unlock()
			})
		}, nil
	case <-waitCtx.Done():
		cancel()
		s.gatesMu.Lock()
		gate.users--
		if gate.users == 0 {
			delete(s.gates, id)
		}
		s.gatesMu.Unlock()
		s.recordGate(time.Since(started), "timeout")
		s.log.Emit(diaglog.Event{Event: "gate_wait_result", Level: "WARN", GameRoomID: id, Outcome: "timeout", DurationMS: time.Since(started).Seconds() * 1000})
		return nil, ErrBusy
	}
}

type computeStage struct {
	base  Computer
	lease compute.Lease
	ctx   context.Context
	due   bool
}

func (s *Service) stage(ctx context.Context, due bool) *computeStage {
	return &computeStage{base: s.computer, ctx: ctx, due: due}
}

func (stage *computeStage) target() (Computer, error) {
	if stage.lease != nil {
		return stage.lease, nil
	}
	if provider, ok := stage.base.(compute.LeaseProvider); ok {
		lease, err := provider.Borrow(stage.ctx, stage.due)
		if err != nil {
			return nil, err
		}
		stage.lease = lease
		return lease, nil
	}
	return stage.base, nil
}

func (stage *computeStage) Initialize(ctx context.Context, versions *pb.Versions) (*pb.Snapshot, error) {
	computer, err := stage.target()
	if err != nil {
		return nil, err
	}
	return computer.Initialize(ctx, versions)
}

func (stage *computeStage) Execute(ctx context.Context, request *pb.ExecuteRequest) (*pb.ExecuteResponse, error) {
	computer, err := stage.target()
	if err != nil {
		return nil, err
	}
	return computer.Execute(ctx, request)
}

func (stage *computeStage) Close() {
	if stage.lease != nil {
		stage.lease.Release()
		stage.lease = nil
	}
}
