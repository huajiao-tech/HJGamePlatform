package compute

import (
	"billiards.local/server/internal/simulation"
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"testing"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

func worker(t *testing.T) *Client {
	t.Helper()
	binary := os.Getenv("BILLIARDS_WORKER_BINARY")
	if binary == "" {
		t.Skip("real C++ RPC not run: BILLIARDS_WORKER_BINARY unset")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, binary, "127.0.0.1:0")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	cmd.Stderr = os.Stderr
	if err = cmd.Start(); err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = cmd.Wait() })
	ready := make(chan string, 1)
	go func() {
		s := bufio.NewScanner(stdout)
		sent := false
		for s.Scan() {
			var entry struct {
				Event string `json:"event"`
				Port  int    `json:"port"`
			}
			if json.Unmarshal(s.Bytes(), &entry) == nil && entry.Event == "worker_start" && entry.Port > 0 && !sent {
				ready <- net.JoinHostPort("127.0.0.1", strconv.Itoa(entry.Port))
				sent = true
			}
		}
		if !sent {
			ready <- ""
		}
	}()
	var line string
	select {
	case line = <-ready:
	case <-time.After(10 * time.Second):
		t.Fatal("worker startup timeout")
	}
	if line == "" {
		t.Fatalf("worker startup: %q", line)
	}
	address := line
	client, err := New(address, insecure.NewCredentials())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	t.Logf("real Worker pid=%d address=%s", cmd.Process.Pid, address)
	return client
}

// Each process has its own C++ mutex. The pool must treat them as five
// independent slots and never send two simultaneous operations to one.
func TestFiveRealWorkerProcessesThroughPool(t *testing.T) {
	if os.Getenv("BILLIARDS_WORKER_BINARY") == "" {
		t.Skip("real C++ RPC not run: BILLIARDS_WORKER_BINARY unset")
	}
	clients := make(map[string]*Client, 5)
	endpoints := make([]Endpoint, 5)
	for i := range endpoints {
		uid := fmt.Sprintf("real-worker-%d", i)
		clients[uid] = worker(t)
		endpoints[i] = Endpoint{ID: uid, Address: fmt.Sprintf("127.0.0.%d:50051", i+1)}
	}
	p, err := NewPool(PoolConfig{Versions: versions(), Wait: 300 * time.Millisecond, InteractiveQueue: 45, DueQueue: 2,
		Factory: func(_ context.Context, endpoint Endpoint) (WorkerClient, error) { return clients[endpoint.ID], nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = p.Close() })
	if err = p.Reconcile(context.Background(), endpoints); err != nil {
		t.Fatal(err)
	}
	leasing := make([]Lease, 5)
	for i := range leasing {
		leasing[i], err = p.Borrow(context.Background(), false)
		if err != nil {
			t.Fatal(err)
		}
	}
	if stats := p.Stats(); stats.Healthy != 5 || stats.Busy != 5 {
		t.Fatalf("five distinct Worker slots not leased: %+v", stats)
	}
	start := make(chan struct{})
	results := make(chan error, 5)
	var wg sync.WaitGroup
	for i, lease := range leasing {
		wg.Add(1)
		go func(i int, lease Lease) {
			defer wg.Done()
			<-start
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			snapshot, callErr := lease.Initialize(ctx, versions())
			if callErr == nil {
				q := shotRequest(snapshot)
				q.OperationId = fmt.Sprintf("five-process-shot-%d", i)
				_, callErr = lease.Execute(ctx, q)
			}
			results <- callErr
			lease.Release()
		}(i, lease)
	}
	close(start)
	wg.Wait()
	close(results)
	for result := range results {
		if result != nil {
			t.Fatalf("real Worker pool operation: %v", result)
		}
	}
	stats := p.Stats()
	if stats.Healthy != 5 || stats.Busy != 0 || stats.ExecuteRPC.Count != 5 || len(stats.Workers) != 5 {
		t.Fatalf("real Worker slots or metrics missing: %+v", stats)
	}
	for _, worker := range stats.Workers {
		if worker.ExecuteRPC.Count != 1 || worker.ExecuteErrors != 0 {
			t.Fatalf("Worker %s did not receive exactly one shot: %+v", worker.ID, worker)
		}
	}
}
func versions() *pb.Versions {
	return &pb.Versions{SimulationId: simulation.ID, Protocol: 2, Physics: 5, Rules: 1, Table: 4}
}
func initialize(t *testing.T, c *Client) *pb.Snapshot {
	t.Helper()
	s, err := c.Initialize(context.Background(), versions())
	if err != nil {
		t.Fatal(err)
	}
	return s
}
func shotRequest(s *pb.Snapshot) *pb.ExecuteRequest {
	return &pb.ExecuteRequest{MatchId: "rpc-test", OperationId: "shot-1", TurnId: 1, ExpectedVersion: s.StateVersion, Actor: s.Rules.Turn, Before: s, Command: &pb.ExecuteRequest_Shot{Shot: &pb.Shot{Dy: 1, Power: .95}}}
}

func TestWorkerExecuteEmitsOneResultForSuccessAndFailure(t *testing.T) {
	binary := os.Getenv("BILLIARDS_WORKER_BINARY")
	if binary == "" {
		t.Skip("real C++ RPC not run: BILLIARDS_WORKER_BINARY unset")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, binary, "127.0.0.1:0")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = cmd.Wait() })
	type event struct {
		Schema      int     `json:"schema"`
		Event       string  `json:"event"`
		Port        int     `json:"port"`
		OperationID string  `json:"operationId"`
		Outcome     string  `json:"outcome"`
		ComputeMS   float64 `json:"computeMs"`
		Frames      int     `json:"frames"`
		ErrorCode   string  `json:"errorCode"`
	}
	events := make(chan event, 4)
	go func() {
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			var entry event
			if json.Unmarshal(scanner.Bytes(), &entry) == nil && (entry.Event == "worker_start" || entry.Event == "execute_result") {
				select {
				case events <- entry:
				default:
				}
			}
		}
	}()
	read := func() event {
		t.Helper()
		select {
		case entry := <-events:
			return entry
		case <-time.After(10 * time.Second):
			t.Fatal("Worker diagnostic event timed out")
			return event{}
		}
	}
	start := read()
	if start.Event != "worker_start" || start.Port <= 0 || start.Schema != 1 {
		t.Fatalf("invalid Worker startup event: %+v", start)
	}
	client, err := New(net.JoinHostPort("127.0.0.1", strconv.Itoa(start.Port)), insecure.NewCredentials())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	snapshot := initialize(t, client)
	_, err = client.Execute(context.Background(), &pb.ExecuteRequest{MatchId: "rpc-test", OperationId: "invalid-1", Before: snapshot})
	if status.Code(err) != codes.InvalidArgument {
		t.Fatalf("expected invalid command: %v", err)
	}
	request := shotRequest(snapshot)
	if _, err = client.Execute(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	failed, succeeded := read(), read()
	if failed.Event != "execute_result" || failed.OperationID != "invalid-1" || failed.Outcome != "error" || failed.ErrorCode != "invalid_request" || failed.Schema != 1 {
		t.Fatalf("invalid failure event: %+v", failed)
	}
	if succeeded.Event != "execute_result" || succeeded.OperationID != request.OperationId || succeeded.Outcome != "ok" || succeeded.ComputeMS <= 0 || succeeded.Frames == 0 || succeeded.Schema != 1 {
		t.Fatalf("invalid success event: %+v", succeeded)
	}
	select {
	case extra := <-events:
		t.Fatalf("extra result event: %+v", extra)
	case <-time.After(20 * time.Millisecond):
	}
}

func exportEvidence(t *testing.T, name string, message proto.Message) {
	t.Helper()
	dir := os.Getenv("BILLIARDS_WORKER_EVIDENCE")
	if dir == "" {
		return
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	data, err := (protojson.MarshalOptions{Indent: "  ", EmitUnpopulated: true}).Marshal(message)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, name), data, 0644); err != nil {
		t.Fatal(err)
	}
}

func TestWorkerIntegration(t *testing.T) {
	c := worker(t)
	var measured []time.Duration
	var maxBytes int
	t.Run("complete current-mode match", func(t *testing.T) {
		s := initialize(t, c)
		shots := 0
		execute := func(q *pb.ExecuteRequest) *pb.Snapshot {
			t.Helper()
			start := time.Now()
			out, err := c.Execute(context.Background(), q)
			if err != nil {
				t.Fatal(err)
			}
			if q.GetShot() != nil {
				measured = append(measured, time.Since(start))
				maxBytes = max(maxBytes, proto.Size(out))
				shots++
				if shots == 1 {
					exportEvidence(t, "opening-shot.json", out)
				}
			}
			retry, err := c.Execute(context.Background(), q)
			if err != nil || !proto.Equal(out, retry) {
				t.Fatalf("pure retry differs: %v", err)
			}
			return out.After
		}
		for i := 0; i < 19 && s.Phase != pb.Phase_FINISHED; i++ {
			if s.Phase == pb.Phase_BALL_IN_HAND {
				placed := false
				for y := -.7; y <= .7 && !placed; y += .2 {
					for x := -.3; x <= .3 && !placed; x += .15 {
						q := shotRequest(s)
						q.Command = &pb.ExecuteRequest_Placement{Placement: &pb.Placement{X: x, Y: y}}
						out, err := c.Execute(context.Background(), q)
						if err == nil {
							s = out.After
							placed = true
						} else if status.Code(err) != codes.InvalidArgument {
							t.Fatal(err)
						}
					}
				}
				if !placed {
					t.Fatal("no legal free-ball position in candidate grid")
				}
			}
			q := shotRequest(s)
			q.OperationId = fmt.Sprintf("continuous-shot-%d", i)
			angle := .04 + float64(i)*2.399963229728653
			q.GetShot().Dx = math.Sin(angle)
			q.GetShot().Dy = math.Cos(angle)
			q.GetShot().Power = .2 + .55*float64(i%5)/4
			s = execute(q)
		}
		if s.Phase != pb.Phase_FINISHED {
			q := shotRequest(s)
			q.Command = &pb.ExecuteRequest_Resignation{Resignation: &pb.Resignation{}}
			actor := q.Actor
			s = execute(q)
			if s.Rules.Winner != int32(1-actor) || s.Rules.Outcome != 6 {
				t.Fatal("resignation result")
			}
		}
		if shots == 0 || s.Phase != pb.Phase_FINISHED || s.Rules.Winner < 0 {
			t.Fatal("match did not finish")
		}
		exportEvidence(t, "completed-match.json", s)
		t.Logf("%d chained current-mode shots completed; winner=%d", shots, s.Rules.Winner)
	})
	t.Run("varied spin and supported versions", func(t *testing.T) {
		for _, v := range []*pb.Versions{versions()} {
			s, err := c.Initialize(context.Background(), v)
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 32; i++ {
				angle := float64(i) * 2.399963229728653
				q := shotRequest(s)
				q.OperationId = fmt.Sprintf("varied-%d", i)
				q.Command = &pb.ExecuteRequest_Shot{Shot: &pb.Shot{
					Dx: math.Cos(angle), Dy: math.Sin(angle), Power: .05 + .95*float64(i+1)/32,
					Top: .7 * math.Sin(angle), Side: .7 * math.Cos(angle),
				}}
				if v.Physics == 1 {
					q.GetShot().Top = 0
					q.GetShot().Side = 0
				}
				if _, err := c.Execute(context.Background(), q); err != nil {
					t.Fatalf("versions=%v case=%d: %v", v, i, err)
				}
			}
		}
		t.Log("32 real RPC shots across current-mode directions, powers and tip positions")
	})
	t.Run("errors and cancellation preserve reusable worker", func(t *testing.T) {
		q := shotRequest(initialize(t, c))
		bad := proto.Clone(q).(*pb.ExecuteRequest)
		bad.ExpectedVersion++
		if r, err := c.Execute(context.Background(), bad); r != nil || status.Code(err) != codes.FailedPrecondition {
			t.Fatalf("stale: %v %v", r, err)
		}
		bad = proto.Clone(q).(*pb.ExecuteRequest)
		bad.Actor = 1
		if _, err := c.Execute(context.Background(), bad); status.Code(err) != codes.FailedPrecondition {
			t.Fatalf("actor: %v", err)
		}
		bad = proto.Clone(q).(*pb.ExecuteRequest)
		bad.GetShot().Dx = math.NaN()
		if _, err := c.Execute(context.Background(), bad); status.Code(err) != codes.InvalidArgument {
			t.Fatalf("NaN: %v", err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if r, err := c.Execute(ctx, q); r != nil || status.Code(err) != codes.Canceled {
			t.Fatalf("canceled: %v %v", r, err)
		}
		ctx, cancel = context.WithTimeout(context.Background(), time.Microsecond)
		defer cancel()
		if r, err := c.Execute(ctx, q); r != nil || status.Code(err) != codes.DeadlineExceeded {
			t.Fatalf("deadline: %v %v", r, err)
		}
		if _, err := c.Execute(context.Background(), q); err != nil {
			t.Fatalf("worker did not recover: %v", err)
		}
	})
	t.Run("response corruption rejected before commit", func(t *testing.T) {
		q := shotRequest(initialize(t, c))
		out, err := c.Execute(context.Background(), q)
		if err != nil {
			t.Fatal(err)
		}
		cases := map[string]func(*pb.ExecuteResponse){
			"operation":                  func(r *pb.ExecuteResponse) { r.OperationId = "other" },
			"version":                    func(r *pb.ExecuteResponse) { r.After.StateVersion++ },
			"missing collision interval": func(r *pb.ExecuteResponse) { r.Frames = append(r.Frames[:1], r.Frames[2:]...) },
			"nonfinite":                  func(r *pb.ExecuteResponse) { r.Frames[1].Balls[0].X = math.NaN() },
			"wrong endpoint":             func(r *pb.ExecuteResponse) { r.After.Balls[0].X += .01 },
			"backward time":              func(r *pb.ExecuteResponse) { r.Frames[1].Time = -1 },
			"absent settle":              func(r *pb.ExecuteResponse) { r.Frames[len(r.Frames)-1].Kind = pb.FrameKind_SAMPLE },
			"unknown ball":               func(r *pb.ExecuteResponse) { r.Frames[1].Balls[1].Id = 99 },
		}
		for name, mutate := range cases {
			t.Run(name, func(t *testing.T) {
				broken := proto.Clone(out).(*pb.ExecuteResponse)
				mutate(broken)
				if !errors.Is(validateResult(q, broken), ErrContract) {
					t.Fatal("accepted corrupted trajectory")
				}
			})
		}
	})
	t.Run("concurrent requests isolated or explicitly busy", func(t *testing.T) {
		q := shotRequest(initialize(t, c))
		baseline, err := c.Execute(context.Background(), q)
		if err != nil {
			t.Fatal(err)
		}
		var wg sync.WaitGroup
		start := make(chan struct{})
		results := make(chan error, 12)
		for i := 0; i < 12; i++ {
			wg.Go(func() {
				<-start
				out, err := c.Execute(context.Background(), q)
				if err != nil && status.Code(err) != codes.Aborted {
					results <- err
					return
				}
				if err == nil && !proto.Equal(out, baseline) {
					results <- errors.New("concurrent result changed")
					return
				}
				results <- err
			})
		}
		close(start)
		wg.Wait()
		close(results)
		success, busy := 0, 0
		for err := range results {
			if err == nil {
				success++
			} else if status.Code(err) == codes.Aborted {
				busy++
			} else {
				t.Fatal(err)
			}
		}
		if success == 0 {
			t.Fatal("no operation accepted")
		}
		t.Logf("success=%d explicitly busy=%d", success, busy)
	})
	if len(measured) == 0 {
		t.Fatal("no measured shots completed")
	}
	sort.Slice(measured, func(i, j int) bool { return measured[i] < measured[j] })
	t.Logf("local serial RPC, chained current-mode shots, P50=%s P95=%s max protobuf bytes=%d (not a production load test)", measured[len(measured)/2], measured[int(math.Ceil(.95*float64(len(measured))))-1], maxBytes)
}
