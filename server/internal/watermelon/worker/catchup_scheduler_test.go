package worker

import (
	"context"
	"encoding/json"
	"sync"
	"testing"

	pb "billiards.local/server/gen/watermelon/v1"
	"billiards.local/server/internal/watermelon/game"
)

type quantumFixture struct {
	pb.UnimplementedWatermelonWorkerServer
	entered, release chan struct{}
	mu               sync.Mutex
	calls            []struct {
		seed  uint32
		ticks int64
	}
}

func (f *quantumFixture) GetIdentity(context.Context, *pb.IdentityRequest) (*pb.Identity, error) {
	return remoteIdentity(), nil
}
func (f *quantumFixture) Compute(ctx context.Context, request *pb.ComputeRequest) (*pb.ComputeResponse, error) {
	var q struct {
		State *game.Simulation `json:"state"`
		Seed  uint32           `json:"seed"`
		Until int64            `json:"untilTick"`
	}
	if err := json.Unmarshal(request.Payload, &q); err != nil {
		return nil, err
	}
	seed := q.Seed
	if q.State != nil {
		seed = q.State.Seed
	}
	f.mu.Lock()
	first := len(f.calls) == 0
	f.calls = append(f.calls, struct {
		seed  uint32
		ticks int64
	}{seed, q.Until})
	f.mu.Unlock()
	if first {
		close(f.entered)
		select {
		case <-f.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	payload, _ := json.Marshal(game.ComputeResult{State: &game.Simulation{Schema: 3, RulesVersion: 5, Phase: "playing", Seed: seed, Ticks: q.Until}, Accepted: true, Events: json.RawMessage(`[]`), Frames: []game.PresentationFrame{}})
	return &pb.ComputeResponse{Identity: remoteIdentity(), Payload: payload}, nil
}

func TestLongCatchupReturnsSlotBeforeWholeBoardCompletes(t *testing.T) {
	f := &quantumFixture{entered: make(chan struct{}), release: make(chan struct{})}
	p := remotePool(t, f)
	done := make(chan error, 2)
	go func() {
		_, err := p.Compute(context.Background(), &game.Simulation{Schema: 3, RulesVersion: 5, Phase: "playing", Seed: 1}, 0, 60, nil)
		done <- err
	}()
	<-f.entered
	go func() { _, err := p.Compute(context.Background(), nil, 2, 0, nil); done <- err }()
	waitQueued(t, p, 1)
	close(f.release)
	for range 2 {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.calls) < 3 || f.calls[0].ticks > 12 || f.calls[1].seed != 2 {
		t.Fatalf("long board retained the Worker instead of letting the next room run: %+v", f.calls)
	}
}
