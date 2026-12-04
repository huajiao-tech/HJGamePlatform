// Package compute owns the room-service boundary to the stateless C++ Worker.
// Inputs must come from trusted room storage, never from a client snapshot.
package compute

import (
	"billiards.local/server/internal/simulation"
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
	"google.golang.org/protobuf/proto"
)

const MaxResponseBytes = 8 * 1024 * 1024

var ErrContract = errors.New("worker returned an invalid result")

type Client struct {
	conn *grpc.ClientConn
	rpc  pb.PhysicsWorkerClient
}

// New opens a channel without waiting for connection. Every operation has a
// three-second deadline (or the caller's earlier deadline). Credentials are
// explicit; insecure credentials are only for a private development endpoint.
func New(address string, transport credentials.TransportCredentials) (*Client, error) {
	if address == "" || transport == nil {
		return nil, errors.New("worker endpoint and credentials are required")
	}
	conn, err := grpc.NewClient(address, grpc.WithTransportCredentials(transport), grpc.WithDisableRetry(),
		grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(MaxResponseBytes), grpc.MaxCallSendMsgSize(65536)))
	if err != nil {
		return nil, err
	}
	return &Client{conn: conn, rpc: pb.NewPhysicsWorkerClient(conn)}, nil
}
func (c *Client) Close() error { return c.conn.Close() }
func (c *Client) Initialize(ctx context.Context, versions *pb.Versions) (*pb.Snapshot, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	result, err := c.rpc.Initialize(ctx, &pb.InitializeRequest{Versions: versions})
	if err != nil {
		return nil, err
	}
	if err = validateSnapshot(result); err != nil {
		return nil, err
	}
	if !proto.Equal(result.Versions, versions) || result.StateVersion != 1 || result.Phase != pb.Phase_AIM || !result.Rules.Breaking || result.Rules.Winner != -1 {
		return nil, fmt.Errorf("%w: initialization", ErrContract)
	}
	for _, ball := range result.Balls {
		if !ball.Active {
			return nil, fmt.Errorf("%w: incomplete rack", ErrContract)
		}
	}
	return result, nil
}

// Execute never changes a room, stores a result, or retries a rejected operation.
// The caller must persist a successful result atomically before broadcasting it.
func (c *Client) Execute(ctx context.Context, request *pb.ExecuteRequest) (*pb.ExecuteResponse, error) {
	if request == nil || request.Before == nil {
		return nil, errors.New("missing compute request snapshot")
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	result, err := c.rpc.Execute(ctx, request)
	if err != nil {
		return nil, err
	}
	if err = validateResult(request, result); err != nil {
		return nil, err
	}
	return result, nil
}
func finite(x float64) bool { return !math.IsNaN(x) && !math.IsInf(x, 0) }

type pose interface {
	GetId() uint32
	GetX() float64
	GetY() float64
	GetZ() float64
	GetActive() bool
	GetRot() *pb.Quaternion
	GetState() uint32
	GetPocket() int32
	GetPocketPathIdx() uint32
}

func validateBalls[T pose](balls []T, settled bool) error {
	if len(balls) != 16 {
		return fmt.Errorf("%w: ball count", ErrContract)
	}
	for i, b := range balls {
		q := b.GetRot()
		state := b.GetState()
		if q == nil || b.GetId() != uint32(i) {
			return fmt.Errorf("%w: ball identity/rotation", ErrContract)
		}
		for _, v := range []float64{b.GetX(), b.GetY(), b.GetZ(), q.X, q.Y, q.Z, q.W} {
			if !finite(v) {
				return fmt.Errorf("%w: nonfinite pose", ErrContract)
			}
		}
		n := math.Sqrt(q.X*q.X + q.Y*q.Y + q.Z*q.Z + q.W*q.W)
		if math.Abs(b.GetX()) > 2 || math.Abs(b.GetY()) > 2 || b.GetZ() < -1 || b.GetZ() > .1 || math.Abs(n-1) > 1e-4 || state > 4 || b.GetActive() != (state <= 2) || settled && state != 0 && state != 4 || b.GetPocket() < -1 || b.GetPocket() > 5 || b.GetPocketPathIdx() > 3 {
			return fmt.Errorf("%w: invalid pose", ErrContract)
		}
		if state <= 2 && (b.GetZ() != 0 || b.GetPocket() != -1 || b.GetPocketPathIdx() != 0) || state >= 3 && b.GetPocket() < 0 {
			return fmt.Errorf("%w: pose state", ErrContract)
		}
	}
	return nil
}
func samePoses(a []*pb.BallPose, b []*pb.Ball) bool {
	if len(a) != len(b) {
		return false
	}
	quant := func(v float64) float64 { return math.Floor(v*1e5+.5) / 1e5 }
	for i, x := range a {
		y := b[i]
		if x == nil || y == nil || x.Rot == nil || y.Rot == nil || x.Id != y.Id || x.Active != y.Active || x.State != y.State || x.Pocket != y.Pocket || x.PocketPathIdx != y.PocketPathIdx {
			return false
		}
		u := []float64{x.X, x.Y, x.Z, x.Rot.X, x.Rot.Y, x.Rot.Z, x.Rot.W}
		v := []float64{y.X, y.Y, y.Z, y.Rot.X, y.Rot.Y, y.Rot.Z, y.Rot.W}
		for j := range u {
			if u[j] != quant(v[j]) {
				return false
			}
		}
	}
	return true
}
func supportedMode(v *pb.Versions) bool {
	return v.Physics == 5 && v.Table == 4 && v.SimulationId == simulation.ID ||
		v.Physics == 4 && v.Table == 3 && v.SimulationId == simulation.NativeDemoID
}

func validateSnapshot(s *pb.Snapshot) error {
	if s == nil || s.Versions == nil || s.Rules == nil || s.StateVersion == 0 || s.StateVersion > 9007199254740991 {
		return fmt.Errorf("%w: snapshot envelope", ErrContract)
	}
	v, r := s.Versions, s.Rules
	if v.Protocol != 2 || v.Rules != 1 || !supportedMode(v) {
		return fmt.Errorf("%w: versions", ErrContract)
	}
	if r.Turn > 1 || r.Group0 > 2 || r.Group1 > 2 || r.Winner < -1 || r.Winner > 1 || r.Foul > 6 || r.Outcome > 6 {
		return fmt.Errorf("%w: rules", ErrContract)
	}
	if !(r.Group0 == 0 && r.Group1 == 0 || r.Group0 > 0 && r.Group1 > 0 && r.Group0+r.Group1 == 3) {
		return fmt.Errorf("%w: groups", ErrContract)
	}
	if s.Phase < pb.Phase_AIM || s.Phase > pb.Phase_FINISHED || (r.Winner >= 0) != (s.Phase == pb.Phase_FINISHED) {
		return fmt.Errorf("%w: phase", ErrContract)
	}
	if err := validateBalls(s.Balls, true); err != nil {
		return err
	}
	if !s.Balls[0].Active || (s.Phase != pb.Phase_FINISHED && !s.Balls[8].Active) {
		return fmt.Errorf("%w: cue/eight missing", ErrContract)
	}
	return nil
}
func sameBalls(a, b []*pb.Ball) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if !proto.Equal(a[i], b[i]) {
			return false
		}
	}
	return true
}
func validateResult(q *pb.ExecuteRequest, r *pb.ExecuteResponse) error {
	bad := func(reason string) error { return fmt.Errorf("%w: %s", ErrContract, reason) }
	if r == nil || r.MatchId != q.MatchId || r.OperationId != q.OperationId || r.TurnId != q.TurnId || r.ExpectedVersion != q.ExpectedVersion {
		return bad("operation identity")
	}
	if err := validateSnapshot(r.After); err != nil {
		return err
	}
	if r.After.StateVersion != q.ExpectedVersion+1 || !proto.Equal(r.After.Versions, q.Before.Versions) {
		return bad("snapshot version")
	}
	if q.GetShot() == nil {
		if r.Duration != 0 || len(r.Frames) != 0 || r.Facts != nil || r.RespotEight {
			return bad("non-shot trajectory")
		}
		return nil
	}
	if !finite(r.Duration) || r.Duration <= 0 || r.Duration > 50 || len(r.Frames) < 2 || len(r.Frames) > 4096 || r.Facts == nil {
		return bad("trajectory bounds")
	}
	first, last := r.Frames[0], r.Frames[len(r.Frames)-1]
	if first == nil || first.Kind != pb.FrameKind_SAMPLE || first.Time != 0 || !samePoses(first.Balls, q.Before.Balls) || r.Frames[1] == nil || r.Frames[1].Kind != pb.FrameKind_CUE || r.Frames[1].Time != 0 {
		return bad("initial frame")
	}
	if last == nil {
		return bad("missing final frame")
	}
	if last.Time != r.Duration {
		return bad(fmt.Sprintf("final frame time %.17g differs from duration %.17g", last.Time, r.Duration))
	}
	if !samePoses(last.Balls, r.After.Balls) {
		return bad("final frame ball positions")
	}
	if r.RespotEight {
		if last.Kind != pb.FrameKind_RULE_RESPOT {
			return bad("missing respot")
		}
	} else if last.Kind != pb.FrameKind_SETTLED {
		return bad("missing settle")
	}
	previous := 0.0
	physicsHz, limit := 200.0, uint32(10000)
	isNativeDemo := r.After.Versions.Physics == 4
	if isNativeDemo {
		physicsHz, limit = 240, 12000
	}
	for i, f := range r.Frames {
		if f == nil || f.Sequence != uint32(i+1) || !finite(f.Time) || f.Time < previous || f.Time > r.Duration || f.Kind < pb.FrameKind_SAMPLE || f.Kind > pb.FrameKind_STATE_CHANGE || f.Ball < -1 || f.Ball > 15 || f.Other < -1 || f.Other > 17 {
			return bad("frame ordering or event")
		}
		tickMatch := math.Abs(float64(f.Tick)/physicsHz-f.Time) <= 1e-9
		if isNativeDemo {
			tickMatch = float64(f.Tick) == math.Ceil(f.Time*physicsHz-1e-9)
		}
		if !finite(f.Strength) || f.Strength < 0 || f.Strength > 1 || f.Tick > limit || !tickMatch {
			return bad("frame clock/strength")
		}
		if err := validateBalls(f.Balls, false); err != nil {
			return err
		}
		previous = f.Time
	}
	facts := r.Facts
	if facts.FirstContact < -1 || facts.FirstContact > 15 || facts.ObjectRails > 65535 || facts.PocketMask > 65535 || len(facts.PocketOrder) > 16 {
		return bad("shot facts")
	}
	var mask uint32
	for _, id := range facts.PocketOrder {
		if id > 15 || mask&(1<<id) != 0 {
			return bad("pocket order")
		}
		mask |= 1 << id
	}
	if mask != facts.PocketMask {
		return bad("pocket mask")
	}
	return nil
}
