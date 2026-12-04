package compute

import (
	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/simulation"
	"context"
	"encoding/json"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"math"
	"os"
	"testing"
)

func TestWorker200HzPoseContract(t *testing.T) {
	c := worker(t)
	ctx := context.Background()
	before, err := c.Initialize(ctx, &pb.Versions{Protocol: 2, Physics: 5, Rules: 1, Table: 4, SimulationId: simulation.ID})
	if err != nil {
		t.Fatal(err)
	}
	shot := &pb.Shot{Dx: .04, Dy: 1, Power: .75, Top: .2, Side: -.1}
	q := &pb.ExecuteRequest{MatchId: "worker-pose-contract", OperationId: "opening", TurnId: 1, ExpectedVersion: 1, Actor: 0, Before: before, Command: &pb.ExecuteRequest_Shot{Shot: shot}}
	r, err := c.Execute(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	if r.Frames[0].Kind != pb.FrameKind_SAMPLE || r.Frames[0].Balls[0].State != 0 || r.Frames[1].Kind != pb.FrameKind_CUE || r.Frames[1].Balls[0].State != 2 {
		t.Fatal("pre-strike and struck poses are not distinct")
	}
	for _, f := range r.Frames {
		if math.Abs(f.Time-float64(f.Tick)*.005) > 1e-9 || f.Strength < 0 || f.Strength > 1 {
			t.Fatal("clock or strength contract")
		}
	}
	again, err := c.Execute(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	if !proto.Equal(r, again) {
		t.Fatal("identical trusted input did not reproduce exact response")
	}
	encoded, err := (protojson.MarshalOptions{EmitUnpopulated: true}).Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(encoded) > 12*1024*1024 {
		t.Fatal("sample exceeds room JSON budget")
	}
	bad := proto.Clone(q).(*pb.ExecuteRequest)
	bad.Before.Balls[0].Rot.W = 20
	if _, err = c.Execute(ctx, bad); status.Code(err) != codes.InvalidArgument {
		t.Fatalf("invalid rotation accepted: %v", err)
	}
	if output := os.Getenv("BILLIARDS_WORKER_PARITY_FIXTURE"); output != "" {
		a, _ := (protojson.MarshalOptions{EmitUnpopulated: true}).Marshal(before)
		s, _ := (protojson.MarshalOptions{EmitUnpopulated: true}).Marshal(shot)
		body, _ := json.Marshal(map[string]json.RawMessage{"before": a, "shot": s, "result": encoded})
		if err = os.WriteFile(output, body, 0600); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("real Worker: ticks=%d frames=%d protobuf=%d JSON=%d", r.Frames[len(r.Frames)-1].Tick, len(r.Frames), proto.Size(r), len(encoded))
}

// This fixture is produced by billiards_native_demo_parity_tests, after that
// executable has matched the exact same frames against the Native predictor.
func TestWorkerNativeDemoPoseContract(t *testing.T) {
	c := worker(t)
	ctx := context.Background()
	before, err := c.Initialize(ctx, &pb.Versions{Protocol: 2, Physics: 4, Rules: 1, Table: 3, SimulationId: simulation.NativeDemoID})
	if err != nil {
		t.Fatal(err)
	}
	q := &pb.ExecuteRequest{MatchId: "native-demo-parity", OperationId: "opening", TurnId: 1, ExpectedVersion: 1,
		Actor: 0, Before: before, Command: &pb.ExecuteRequest_Shot{Shot: &pb.Shot{Dx: .04, Dy: 1, Power: .75, Top: .2, Side: -.1}}}
	result, err := c.Execute(ctx, q)
	if err != nil {
		t.Fatal(err)
	}
	repeated, err := c.Execute(ctx, q)
	if err != nil || !proto.Equal(result, repeated) {
		t.Fatal("native demo replay differed", err)
	}
	if fixturePath := os.Getenv("BILLIARDS_NATIVE_DEMO_PARITY_FIXTURE"); fixturePath != "" {
		body, err := os.ReadFile(fixturePath)
		if err != nil {
			t.Fatal(err)
		}
		var expected [][]float64
		if err := json.Unmarshal(body, &expected); err != nil {
			t.Fatal(err)
		}
		if len(expected) != len(result.Frames) {
			t.Fatalf("native prediction and Worker disagree on frame count: %d != %d", len(expected), len(result.Frames))
		}
		for i, f := range result.Frames {
			row := []float64{float64(f.Sequence), f.Time, float64(f.Kind), float64(f.Ball), float64(f.Other), f.Strength, float64(f.Tick)}
			for _, b := range f.Balls {
				active := 0.0
				if b.Active {
					active = 1
				}
				row = append(row, float64(b.Id), b.X, b.Y, b.Z, active, b.Rot.X, b.Rot.Y, b.Rot.Z, b.Rot.W,
					float64(b.State), float64(b.Pocket), float64(b.PocketPathIdx))
			}
			for j, got := range row {
				if len(expected[i]) != len(row) || got != expected[i][j] {
					t.Fatalf("frame %d column %d differed from Native prediction", i, j)
				}
			}
		}
	}
	t.Logf("native-demo Worker: %d frames; duration %.6fs", len(result.Frames), result.Duration)
}
