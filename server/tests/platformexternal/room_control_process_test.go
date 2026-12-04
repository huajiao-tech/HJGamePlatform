//go:build legacy_platform_schema

package platformexternal

import (
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
)

// Each secondary process, port, log and proxy belongs to this test. The main
// runner still supervises its original platform and both application callbacks.
func (h *harness) secondary(t *testing.T, worker string) *harness {
	t.Helper()
	raw, e := os.ReadFile(h.f.PlatformConfig)
	if e != nil {
		t.Fatal("read private config")
	}
	var cfg map[string]any
	if json.Unmarshal(raw, &cfg) != nil {
		t.Fatal("decode private config")
	}
	cfg["listen"] = "127.0.0.1:0"
	if worker != "" {
		cfg["worker_address"] = worker
	}
	dir := t.TempDir()
	config, ready := filepath.Join(dir, "platform.json"), filepath.Join(dir, "ready.json")
	raw, _ = json.Marshal(cfg)
	if os.WriteFile(config, raw, 0600) != nil {
		t.Fatal("write private config")
	}
	log, e := os.OpenFile(filepath.Join(dir, "process.log"), os.O_CREATE|os.O_WRONLY, 0600)
	if e != nil {
		t.Fatal(e)
	}
	cmd := exec.Command(h.f.PlatformBinary, "-config", config, "-ready-file", ready)
	cmd.Stdout, cmd.Stderr = log, log
	if e = cmd.Start(); e != nil {
		log.Close()
		t.Fatal(e)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	t.Cleanup(func() {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			_ = cmd.Process.Kill()
			<-done
		}
		log.Close()
	})
	end := time.Now().Add(10 * time.Second)
	for time.Now().Before(end) {
		if b, e := os.ReadFile(ready); e == nil {
			var endpoint struct {
				Address string `json:"address"`
			}
			if json.Unmarshal(b, &endpoint) == nil && endpoint.Address != "" {
				other := *h
				other.f.PlatformURL = "https://" + endpoint.Address
				return &other
			}
		}
		select {
		case e := <-done:
			done <- e
			t.Fatal("secondary platform exited before readiness; see private process log")
		default:
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("secondary platform readiness timed out")
	return nil
}

type controlWorker struct {
	pb.UnimplementedPhysicsWorkerServer
	upstream         pb.PhysicsWorkerClient
	block            atomic.Bool
	once             sync.Once
	entered, release chan struct{}
}

func (w *controlWorker) Initialize(ctx context.Context, q *pb.InitializeRequest) (*pb.Snapshot, error) {
	return w.upstream.Initialize(ctx, q)
}
func (w *controlWorker) Execute(ctx context.Context, q *pb.ExecuteRequest) (*pb.ExecuteResponse, error) {
	if w.block.Load() {
		w.once.Do(func() { close(w.entered) })
		select {
		case <-w.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return w.upstream.Execute(ctx, q)
}
func (h *harness) workerBarrier(t *testing.T) (*controlWorker, string) {
	t.Helper()
	raw, e := os.ReadFile(h.f.PlatformConfig)
	if e != nil {
		t.Fatal("private worker config")
	}
	var cfg struct {
		Address string `json:"worker_address"`
	}
	if json.Unmarshal(raw, &cfg) != nil {
		t.Fatal("worker config decode")
	}
	conn, e := grpc.NewClient(cfg.Address, grpc.WithTransportCredentials(insecure.NewCredentials()))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { conn.Close() })
	w := &controlWorker{upstream: pb.NewPhysicsWorkerClient(conn), entered: make(chan struct{}), release: make(chan struct{})}
	listener, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	server := grpc.NewServer()
	pb.RegisterPhysicsWorkerServer(server, w)
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() {
		select {
		case <-w.release:
		default:
			close(w.release)
		}
		server.Stop()
		listener.Close()
	})
	return w, listener.Addr().String()
}
func TestExternalRoomControlsProcesses(t *testing.T) {
	t.Run("CrossProcessInvalidation", func(t *testing.T) {
		h := newHarness(t)
		other := h.secondary(t, "")
		v := h.load(t, "a", "cross-process-user", uuid(), "1001")
		p := other.connect(t, v)
		p.command(t, "join", nil)
		first := h.closeGame(t, "a", v.Game, v.Room, uuid())
		if other.info(t, "a", v.Game, v.Room).ID != first.ID {
			t.Fatal("other process lost close fact")
		}
		r := other.post(t, other.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		if r.Code != 2011 {
			t.Fatal("other process accepted revoked generation")
		}
		id := uuid()
		p.send(t, map[string]any{"type": "sync", "requestId": id, "roomId": v.Room})
		_ = p.conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		for {
			var event map[string]json.RawMessage
			if p.conn.ReadJSON(&event) != nil {
				break
			}
			var kind string
			_ = json.Unmarshal(event["type"], &kind)
			if kind == "error" {
				break
			}
			if kind == "state" {
				t.Fatal("revoked socket received fresh state")
			}
		}
	})
	t.Run("WorkerCannotCommitAfterClose", func(t *testing.T) {
		h := newHarness(t)
		worker, address := h.workerBarrier(t)
		other := h.secondary(t, address)
		roomID := "worker-control-" + uuid()
		one := other.connect(t, other.load(t, "a", "worker-control-one", roomID, "1001"))
		two := other.connect(t, other.load(t, "a", "worker-control-two", roomID, "1001"))
		one.command(t, "join", nil)
		two.command(t, "join", nil)
		yes := true
		one.command(t, "ready", &yes)
		two.command(t, "ready", &yes)
		one.command(t, "start", nil)
		shooter := []*peer{one, two}[one.state.Snapshot.Rules.Turn]
		shot := shooter.prepareCommand(t, "shot")
		shot["shot"] = map[string]any{"dx": 0, "dy": 1, "power": .7, "top": 0, "side": 0}
		worker.block.Store(true)
		id := uuid()
		shooter.send(t, map[string]any{"type": "command", "requestId": id, "command": shot})
		select {
		case <-worker.entered:
		case <-time.After(2 * time.Second):
			t.Fatal("shot did not reach deterministic Worker barrier")
		}
		// Close on the SAME process while its room gate is held by the shot.
		closed := other.closeGame(t, "a", "1001", roomID, uuid())
		if len(closed.Cancelled) != 1 {
			t.Fatal("computing round not cancelled")
		}
		var internal string
		_ = h.db.QueryRow("SELECT internal_id FROM gp_rooms WHERE environment='test' AND app_id=? AND room_id=?", h.f.Apps["a"].App["app_id"], roomID).Scan(&internal)
		var before uint64
		if h.db.QueryRow("SELECT revision FROM billiards_rooms WHERE room_id=?", internal).Scan(&before) != nil {
			t.Fatal("close revision")
		}
		close(worker.release)
		_ = shooter.conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		sawError := false
		for !sawError {
			var event map[string]json.RawMessage
			if shooter.conn.ReadJSON(&event) != nil {
				break
			}
			var kind string
			_ = json.Unmarshal(event["type"], &kind)
			if kind == "ack" {
				t.Fatal("late Worker acknowledged a committed shot")
			}
			sawError = kind == "error"
		}
		var after uint64
		var count int
		_ = h.db.QueryRow("SELECT revision FROM billiards_rooms WHERE room_id=?", internal).Scan(&after)
		_ = h.db.QueryRow("SELECT COUNT(*) FROM billiards_operations WHERE room_id=? AND operation_id=?", internal, shot["operationId"]).Scan(&count)
		if !sawError || after != before || count != 0 {
			t.Fatal("late Worker committed after close")
		}
	})
}
