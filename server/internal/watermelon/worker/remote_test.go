package worker

import (
	"context"
	"encoding/json"
	"net"
	"strings"
	"testing"
	"time"

	pb "billiards.local/server/gen/watermelon/v1"
	"billiards.local/server/internal/compute"
	"billiards.local/server/internal/watermelon/game"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

type remoteFixture struct {
	pb.UnimplementedWatermelonWorkerServer
	identity *pb.Identity
	block    chan struct{}
	entered  chan struct{}
}

func (f *remoteFixture) GetIdentity(context.Context, *pb.IdentityRequest) (*pb.Identity, error) {
	return f.identity, nil
}
func (f *remoteFixture) Compute(ctx context.Context, _ *pb.ComputeRequest) (*pb.ComputeResponse, error) {
	if f.entered != nil {
		select {
		case f.entered <- struct{}{}:
		default:
		}
	}
	if f.block != nil {
		select {
		case <-f.block:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	payload, _ := json.Marshal(game.ComputeResult{State: &game.Simulation{Schema: 3, RulesVersion: 5, Phase: "playing"}, Accepted: true})
	return &pb.ComputeResponse{Identity: f.identity, Payload: payload}, nil
}
func remotePool(t *testing.T, f pb.WatermelonWorkerServer) *Pool {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	pb.RegisterWatermelonWorkerServer(server, f)
	go server.Serve(listener)
	t.Cleanup(server.Stop)
	pool, err := NewRemote(Config{Identity: Identity{ProtocolVersion: 1, CoreID: strings.Repeat("a", 64), SimulationID: strings.Repeat("b", 64), NodeVersion: "20.20.2", Architecture: "arm64"},
		Endpoints: []compute.Endpoint{{ID: listener.Addr().String(), Address: listener.Addr().String()}},
		Transport: insecure.NewCredentials(), AllowLoopback: true, QueueLimit: 1, Wait: 100 * time.Millisecond, RPCTimeout: 3 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err = pool.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	return pool
}
func remoteIdentity() *pb.Identity {
	return &pb.Identity{ProtocolVersion: 1, CoreId: strings.Repeat("a", 64), SimulationId: strings.Repeat("b", 64), NodeVersion: "20.20.2", Architecture: "arm64"}
}

func TestRemotePoolIdentityFenceAndPureCompute(t *testing.T) {
	f := &remoteFixture{identity: remoteIdentity()}
	p := remotePool(t, f)
	got, err := p.Compute(context.Background(), nil, 42, 0, nil)
	if err != nil || got.State == nil || !got.Accepted {
		t.Fatalf("remote computation: %v", err)
	}
	f.identity = remoteIdentity()
	f.identity.SimulationId = strings.Repeat("f", 64)
	if err := p.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if p.Stats().Healthy != 0 {
		t.Fatal("incompatible endpoint admitted")
	}
	if _, err := p.Compute(context.Background(), nil, 42, 0, nil); err == nil {
		t.Fatal("incompatible worker used")
	}
}
func TestRemotePoolQueueAndCancellationAreBounded(t *testing.T) {
	f := &remoteFixture{identity: remoteIdentity(), block: make(chan struct{}), entered: make(chan struct{}, 1)}
	p := remotePool(t, f)
	done := make(chan error, 1)
	go func() { _, err := p.Compute(context.Background(), nil, 1, 0, nil); done <- err }()
	<-f.entered
	waiting := make(chan error, 1)
	go func() { _, err := p.Compute(context.Background(), nil, 1, 0, nil); waiting <- err }()
	deadline := time.Now().Add(time.Second)
	for p.Stats().Waiting != 1 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	start := time.Now()
	if _, err := p.Compute(context.Background(), nil, 1, 0, nil); err == nil || time.Since(start) > 50*time.Millisecond {
		t.Fatal("full queue did not reject immediately", err)
	}
	if err := <-waiting; err == nil {
		t.Fatal("queue wait exceeded without error")
	}
	close(f.block)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}
