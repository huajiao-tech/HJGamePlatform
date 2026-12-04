package room

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/compute"
	"billiards.local/server/internal/testutil"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type countedComputer struct {
	Computer
	calls       atomic.Int64
	unavailable atomic.Bool
}

func (c *countedComputer) Execute(ctx context.Context, q *pb.ExecuteRequest) (*pb.ExecuteResponse, error) {
	c.calls.Add(1)
	if c.unavailable.Load() {
		return nil, status.Error(codes.Unavailable, "injected transport failure")
	}
	return c.Computer.Execute(ctx, q)
}

type harness struct {
	t        *testing.T
	db       *sql.DB
	service  *Service
	computer *countedComputer
	clock    atomic.Int64
	dsn      string
	sequence int
	prefix   string
}

func setup(t *testing.T) *harness {
	t.Helper()
	file := os.Getenv("BILLIARDS_TEST_CONFIG_FILE")
	binary := os.Getenv("BILLIARDS_WORKER_BINARY")
	if file == "" || binary == "" {
		t.Skip("real MySQL + C++ Worker not run: set BILLIARDS_TEST_CONFIG_FILE and BILLIARDS_WORKER_BINARY")
	}
	cfg, err := testutil.LoadConfig(file)
	if err != nil {
		t.Fatal(err)
	}
	h := &harness{t: t, dsn: cfg.Database.DSN, prefix: fmt.Sprintf("room-%x", time.Now().UnixNano())}
	h.clock.Store(time.Now().UnixMilli())
	db, err := Open(context.Background(), h.dsn)
	if err != nil {
		t.Fatal(err)
	}
	h.db = db
	t.Cleanup(func() { h.db.Close() })
	if err = Migrate(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := testutil.CleanupRooms(h.db, h.prefix); err != nil {
			t.Error(err)
		}
	})
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, binary, "127.0.0.1:0")
	cmd.Env = append(os.Environ(), testutil.WorkerEnvironment(cfg)...)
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
		scanner := bufio.NewScanner(stdout)
		sent := false
		for scanner.Scan() {
			var entry struct {
				Event string `json:"event"`
				Port  int    `json:"port"`
			}
			if json.Unmarshal(scanner.Bytes(), &entry) == nil && entry.Event == "worker_start" && entry.Port > 0 && !sent {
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
		t.Fatal("worker startup timed out")
	}
	if line == "" {
		t.Fatalf("worker startup: %q", line)
	}
	transport, err := compute.Transport(line, cfg.WorkerTLS.CAFile, cfg.WorkerTLS.ClientCertFile, cfg.WorkerTLS.ClientKeyFile)
	if err != nil {
		t.Fatal(err)
	}
	client, err := compute.New(line, transport)
	if err != nil {
		t.Fatal(err)
	}
	// The scheduler can advance several due rooms concurrently. Use the same
	// exclusive pool boundary as business deployments instead of racing one RPC
	// client against the C++ process mutex.
	pool, err := compute.NewPool(compute.PoolConfig{Versions: currentVersions(), Wait: 300 * time.Millisecond, InteractiveQueue: 45, DueQueue: 2,
		Factory: func(context.Context, compute.Endpoint) (compute.WorkerClient, error) { return client, nil },
	})
	if err != nil {
		_ = client.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	if err = pool.Reconcile(context.Background(), []compute.Endpoint{{ID: line, Address: line}}); err != nil {
		t.Fatal(err)
	}
	h.computer = &countedComputer{Computer: pool}
	h.service = New(db, h.computer, h.now)
	var version string
	if err = db.QueryRow("SELECT VERSION()").Scan(&version); err != nil {
		t.Fatal(err)
	}
	t.Logf("MySQL=%s; C++ Worker pid=%d; test prefix=%s", version, cmd.Process.Pid, h.prefix)
	return h
}
func (h *harness) now() time.Time { return time.UnixMilli(h.clock.Load()) }
func (h *harness) command(r *Room, kind string) Command {
	h.sequence++
	return Command{RoomID: r.ID, MatchID: r.MatchID, OperationID: fmt.Sprintf("%s.%08x-0000-4000-8000-%012x", r.MatchID, h.sequence, h.sequence), ExpectedRevision: r.Revision, TurnID: r.TurnID, Kind: kind}
}
func (h *harness) apply(user string, c Command) *Room {
	h.t.Helper()
	raw, err := h.service.Apply(context.Background(), user, c)
	if err != nil {
		h.t.Fatalf("%s by %s: %v", c.Kind, user, err)
	}
	var ack Acknowledgment
	if err = json.Unmarshal(raw, &ack); err != nil {
		h.t.Fatal(err)
	}
	r, err := h.service.Watch(context.Background(), user, c.RoomID)
	if err != nil {
		h.t.Fatal(err)
	}
	return r
}
type testRoomGuard struct{}

func (testRoomGuard) Lock(context.Context, *sql.Tx, string) error     { return nil }
func (testRoomGuard) Validate(context.Context, *sql.Tx, string) error { return nil }

func (h *harness) create(user, id string) *Room {
	h.t.Helper()
	h.service.SetCommitGuard(testRoomGuard{})
	r, err := h.service.EnsureExternalRoom(context.Background(), id, 1)
	if err != nil {
		h.t.Fatal(err)
	}
	return h.apply(user, h.command(r, "join"))
}
func (h *harness) started(name string) *Room {
	h.t.Helper()
	r := h.create("alice", h.prefix+"-"+name)
	if r.Versions.Physics != 5 || r.Versions.Table != 4 {
		h.t.Fatal("new rooms must select physics 5/table 4")
	}
	r = h.apply("bob", h.command(r, "join"))
	v := true
	c := h.command(r, "ready")
	c.Ready = &v
	r = h.apply("alice", c)
	c = h.command(r, "ready")
	c.Ready = &v
	r = h.apply("bob", c)
	return h.apply("alice", h.command(r, "start"))
}
func (h *harness) count(table, id string) int {
	h.t.Helper()
	var count int
	query := "SELECT COUNT(*) FROM " + table + " WHERE room_id=?" // table names below are test constants.
	if err := h.db.QueryRow(query, id).Scan(&count); err != nil {
		h.t.Fatal(err)
	}
	return count
}
func (h *harness) get(user, id string) *Room {
	h.t.Helper()
	r, err := h.service.Get(context.Background(), user, id)
	if err != nil {
		h.t.Fatal(err)
	}
	return r
}
func (h *harness) advance(r *Room, at int64) *Room {
	h.t.Helper()
	h.clock.Store(at)
	out, changed, err := h.service.Advance(context.Background(), r.ID)
	if err != nil || !changed {
		h.t.Fatalf("advance changed=%v err=%v", changed, err)
	}
	return out
}

func TestDurableRooms(t *testing.T) {
	h := setup(t)
	ctx := context.Background()
	t.Run("seats readiness and server authority", func(t *testing.T) {
		h.t = t
		r := h.create("alice", h.prefix+"-seats")
		var err error
		if _, err = h.service.Get(ctx, "bob", r.ID); !errors.Is(err, ErrForbidden) {
			t.Fatal("outsider could read room", err)
		}
		start := h.command(r, "start")
		if _, err = h.service.Apply(ctx, "alice", start); !errors.Is(err, ErrPhase) {
			t.Fatal("started without two ready users", err)
		}
		r = h.apply("bob", h.command(r, "join"))
		if _, err = h.service.Apply(ctx, "mallory", h.command(r, "join")); !errors.Is(err, ErrFull) {
			t.Fatal("third seat accepted", err)
		}
		v := true
		ready := h.command(r, "ready")
		ready.Ready = &v
		r = h.apply("alice", ready)
		stale := h.command(r, "ready")
		stale.Ready = &v
		stale.ExpectedRevision = ready.ExpectedRevision
		if _, err = h.service.Apply(ctx, "bob", stale); !errors.Is(err, ErrStale) {
			t.Fatal("stale ready accepted", err)
		}
		ready = h.command(r, "ready")
		ready.Ready = &v
		r = h.apply("bob", ready)
		if _, err = h.service.Apply(ctx, "bob", h.command(r, "start")); !errors.Is(err, ErrForbidden) {
			t.Fatal("non-captain started the match", err)
		}
		r = h.apply("alice", h.command(r, "start"))
		if r.Phase != Aiming || r.TurnID != 1 || r.DeadlineMS != h.clock.Load()+TurnMillis || r.Snapshot.StateVersion != 1 {
			t.Fatalf("bad start: %+v", r)
		}
		shot := h.command(r, "shot")
		shot.Shot = &pb.Shot{Dy: 1, Power: .8}
		if _, err = h.service.Apply(ctx, "bob", shot); !errors.Is(err, ErrForbidden) {
			t.Fatal("wrong player shot", err)
		}
		if _, err = h.service.Apply(ctx, "alice", h.command(r, "animation-done")); !errors.Is(err, ErrInvalid) {
			t.Fatal("client advanced server clock", err)
		}
	})
	t.Run("concurrent retry durable across reconnect", func(t *testing.T) {
		h.t = t
		r := h.started("retry")
		q := h.command(r, "shot")
		q.Shot = &pb.Shot{Dy: 1, Power: .95}
		calls := h.computer.calls.Load()
		var wg sync.WaitGroup
		responses := make(chan []byte, 8)
		failures := make(chan error, 8)
		start := make(chan struct{})
		for i := 0; i < 8; i++ {
			wg.Go(func() {
				<-start
				raw, err := h.service.Apply(ctx, "alice", q)
				if err != nil {
					failures <- err
				} else {
					responses <- raw
				}
			})
		}
		close(start)
		wg.Wait()
		close(responses)
		close(failures)
		for err := range failures {
			t.Fatal(err)
		}
		var first []byte
		for raw := range responses {
			if first == nil {
				first = raw
			} else if !bytes.Equal(first, raw) {
				t.Fatal("retry acknowledgment changed")
			}
		}
		if len(first) == 0 || h.computer.calls.Load() != calls+1 {
			t.Fatal("duplicate Worker calculation")
		}
		var ack Acknowledgment
		if err := json.Unmarshal(first, &ack); err != nil {
			t.Fatal(err)
		}
		r, watchErr := h.service.Watch(ctx, "alice", q.RoomID)
		if watchErr != nil {
			t.Fatal(watchErr)
		}
		if r.Phase != Playing || r.Trajectory == nil || r.PlaybackEndMS <= r.PlaybackStartMS {
			t.Fatal("playback missing")
		}
		changed := q
		changed.Shot = &pb.Shot{Dy: 1, Power: .9}
		if _, err := h.service.Apply(ctx, "alice", changed); !errors.Is(err, ErrConflict) {
			t.Fatal("same id changed parameters", err)
		}
		if _, err := h.service.Apply(ctx, "bob", q); !errors.Is(err, ErrConflict) {
			t.Fatal("same id other identity", err)
		}
		h.db.Close()
		var err error
		h.db, err = Open(ctx, h.dsn)
		if err != nil {
			t.Fatal(err)
		}
		h.service = New(h.db, h.computer, h.now)
		again, err := h.service.Apply(ctx, "alice", q)
		if err != nil || !bytes.Equal(first, again) || h.computer.calls.Load() != calls+1 {
			t.Fatal("durable retry failed after reopening DB", err)
		}
		recovered := h.get("bob", r.ID)
		if recovered.PlaybackEndMS != r.PlaybackEndMS || recovered.Revision != r.Revision {
			t.Fatal("restart lost timeline")
		}
		h.clock.Store(r.PlaybackEndMS - 1)
		if _, changed, err := h.service.Advance(ctx, r.ID); err != nil || changed {
			t.Fatal("advanced before server deadline", err)
		}
		r = h.advance(r, r.PlaybackEndMS)
		if r.Phase != Aiming || r.TurnID != 2 || r.Snapshot.Rules.Foul != 0 {
			t.Fatal("legal current-version break did not pass directly to aim")
		}
		previousDeadline := r.DeadlineMS
		h.clock.Store(previousDeadline + 300000)
		due, err := h.service.Due(ctx, 100)
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, id := range due {
			if id == r.ID {
				found = true
			}
		}
		if !found {
			t.Fatal("restart due index missing room")
		}
		r = h.advance(r, h.clock.Load())
		if r.Phase != Placing || r.Snapshot.Rules.Foul != 6 || r.DeadlineMS != h.clock.Load()+TurnMillis {
			t.Fatal("overdue recovery didn't grant a fresh bounded turn")
		}
	})
	t.Run("worker error and SQL rollback never accept shot", func(t *testing.T) {
		h.t = t
		r := h.started("failure")
		q := h.command(r, "shot")
		q.Shot = &pb.Shot{Dy: 1, Power: .9}
		operations := h.count("billiards_operations", r.ID)
		h.computer.unavailable.Store(true)
		if raw, err := h.service.Apply(ctx, "alice", q); raw != nil || status.Code(err) != codes.Unavailable {
			t.Fatal("worker failure became success", err)
		}
		h.computer.unavailable.Store(false)
		if h.get("alice", r.ID).Revision != r.Revision || h.count("billiards_operations", r.ID) != operations {
			t.Fatal("worker failure wrote state")
		}
		constraint := "billiards_fail_" + strings.ReplaceAll(h.prefix, "-", "_")
		// A real MySQL CHECK failure occurs after the snapshot UPDATE but before
		// operation INSERT/COMMIT. This needs no global server privilege.
		query := fmt.Sprintf("ALTER TABLE billiards_operations ADD CONSTRAINT %s CHECK (NOT (room_id = '%s' AND operation_id = '%s'))", constraint, r.ID, q.OperationID)
		if _, err := h.db.Exec(query); err != nil {
			t.Fatal(err)
		}
		defer h.db.Exec("ALTER TABLE billiards_operations DROP CHECK " + constraint)
		if raw, err := h.service.Apply(ctx, "alice", q); err == nil || raw != nil {
			t.Fatal("SQL failure became success")
		}
		if current := h.get("alice", r.ID); current.Revision != r.Revision || current.Phase != Aiming || h.count("billiards_operations", r.ID) != operations {
			t.Fatal("operation insert error did not roll back snapshot")
		}
		if _, err := h.db.Exec("ALTER TABLE billiards_operations DROP CHECK " + constraint); err != nil {
			t.Fatal(err)
		}
		r = h.apply("alice", q)
		if r.Phase != Playing {
			t.Fatal("cannot retry after rollback")
		}
	})
	t.Run("opening placement authority persistence and deadline", func(t *testing.T) {
		h.t = t
		r := h.started("opening-placement")
		deadline, turn := r.DeadlineMS, r.TurnID
		h.clock.Add(1000)
		place := h.command(r, "place")
		place.Placement = &pb.Placement{X: .2, Y: -.5509}
		r = h.apply("alice", place)
		if r.Phase != Aiming || !r.Snapshot.Rules.Breaking || r.DeadlineMS != deadline || r.TurnID != turn || r.Snapshot.Balls[0].X != .2 {
			t.Fatal("opening placement changed turn/deadline or failed to persist")
		}
		operations := h.count("billiards_operations", r.ID)
		duplicate := h.apply("alice", place)
		if duplicate.Revision != r.Revision || h.count("billiards_operations", r.ID) != operations {
			t.Fatal("duplicate placement applied twice")
		}
		repeat := h.command(r, "place")
		repeat.Placement = &pb.Placement{X: -.2, Y: -.7}
		if _, err := h.service.Apply(ctx, "bob", repeat); !errors.Is(err, ErrForbidden) {
			t.Fatal("opponent placement accepted", err)
		}
		invalid := h.command(r, "place")
		invalid.Placement = &pb.Placement{X: .2, Y: -.550899}
		if _, err := h.service.Apply(ctx, "alice", invalid); status.Code(err) != codes.InvalidArgument {
			t.Fatal("out-of-zone placement accepted", err)
		}
		if current := h.get("alice", r.ID); current.Revision != r.Revision || current.Snapshot.Balls[0].Y != -.5509 || current.DeadlineMS != deadline {
			t.Fatal("rejected placement mutated durable state")
		}
		r = h.apply("alice", repeat)
		if r.DeadlineMS != deadline || r.Snapshot.Balls[0].X != -.2 || r.Snapshot.Balls[0].Y != -.7 {
			t.Fatal("repeated placement lost position or extended deadline")
		}
		stale := h.command(r, "place")
		stale.ExpectedRevision--
		stale.Placement = &pb.Placement{X: .2, Y: -.6}
		if _, err := h.service.Apply(ctx, "alice", stale); !errors.Is(err, ErrStale) {
			t.Fatal("stale placement accepted", err)
		}
		// A late placement must advance the original deadline, rather than
		// keeping the opening player alive by moving the cue indefinitely.
		late := h.command(r, "place")
		late.Placement = &pb.Placement{X: .2, Y: -.6}
		h.clock.Store(deadline)
		if _, err := h.service.Apply(ctx, "alice", late); !errors.Is(err, ErrStale) {
			t.Fatal("expired opening placement accepted", err)
		}
		r = h.get("bob", r.ID)
		if r.Phase != Placing || r.Snapshot.Rules.Turn != 1 {
			t.Fatal("opening placement prevented timeout")
		}
		free := h.command(r, "place")
		free.Placement = &pb.Placement{X: .2, Y: .1}
		if r = h.apply("bob", free); r.Phase != Aiming || r.Snapshot.Balls[0].Y != .1 {
			t.Fatal("timeout free ball incorrectly restricted by head string")
		}
	})
	t.Run("placement deadline and late command", func(t *testing.T) {
		h.t = t
		r := h.started("placement")
		expired := h.command(r, "shot")
		expired.Shot = &pb.Shot{Dy: 1, Power: .5}
		h.clock.Store(r.DeadlineMS)
		if _, err := h.service.Apply(ctx, "alice", expired); !errors.Is(err, ErrStale) {
			t.Fatal("late shot accepted", err)
		}
		r = h.get("bob", r.ID)
		if r.Phase != Placing || r.Snapshot.Rules.Turn != 1 {
			t.Fatal("late command did not persist timeout")
		}
		deadline := r.DeadlineMS
		place := h.command(r, "place")
		place.Placement = &pb.Placement{X: .4, Y: .5}
		r = h.apply("bob", place)
		if r.Phase != Aiming || r.DeadlineMS != deadline {
			t.Fatal("placement extended aiming deadline")
		}
		wrongTurn := h.command(r, "shot")
		wrongTurn.TurnID--
		wrongTurn.Shot = &pb.Shot{Dy: 1, Power: .5}
		if _, err := h.service.Apply(ctx, "bob", wrongTurn); !errors.Is(err, ErrStale) {
			t.Fatal("old turn accepted", err)
		}
	})
	t.Run("result insert failure rolls back settlement", func(t *testing.T) {
		h.t = t
		r := h.started("result-failure")
		q := h.command(r, "resign")
		constraint := "result_fail_" + strings.ReplaceAll(h.prefix, "-", "_")
		query := fmt.Sprintf("ALTER TABLE billiards_results ADD CONSTRAINT %s CHECK (match_id <> '%s')", constraint, r.MatchID)
		if _, err := h.db.Exec(query); err != nil {
			t.Fatal(err)
		}
		defer h.db.Exec("ALTER TABLE billiards_results DROP CHECK " + constraint)
		if raw, err := h.service.Apply(ctx, "bob", q); err == nil || raw != nil {
			t.Fatal("failed result insert became success")
		}
		if current := h.get("alice", r.ID); current.Phase != Aiming || current.Revision != r.Revision || h.count("billiards_results", r.ID) != 0 {
			t.Fatal("failed result left partial settlement")
		}
		if _, err := h.db.Exec("ALTER TABLE billiards_results DROP CHECK " + constraint); err != nil {
			t.Fatal(err)
		}
		r = h.apply("bob", q)
		if r.Result.Winner != "alice" || h.count("billiards_results", r.ID) != 1 {
			t.Fatal("result retry failed")
		}
	})
	t.Run("leave during motion and exactly one result", func(t *testing.T) {
		h.t = t
		r := h.started("leave")
		q := h.command(r, "shot")
		q.Shot = &pb.Shot{Dy: 1, Power: .9}
		r = h.apply("alice", q)
		leave := h.command(r, "leave")
		r = h.apply("bob", leave)
		if r.Phase != Playing || r.PendingForfeit == nil || r.Result != nil {
			t.Fatal("leave rewrote accepted shot during playback")
		}
		r = h.advance(r, r.PlaybackEndMS)
		if r.Phase != Finished || r.Result.Winner != "alice" || r.Result.Reason != "leave" || h.count("billiards_results", r.ID) != 1 {
			t.Fatal("leave result missing")
		}
		if _, err := h.service.Apply(ctx, "bob", leave); err != nil {
			t.Fatal("leave retry failed", err)
		}
		if _, changed, err := h.service.Advance(ctx, r.ID); err != nil || changed || h.count("billiards_results", r.ID) != 1 {
			t.Fatal("duplicate settlement", err)
		}
	})
	t.Run("retired physics cannot play and captain can reset", func(t *testing.T) {
		h.t = t
		r := h.create("alice", h.prefix+"-retired")
		r.Versions = &pb.Versions{Protocol: 1, Physics: 2, Rules: 1, Table: 2}
		body, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = h.db.Exec("UPDATE billiards_rooms SET document=? WHERE room_id=?", body, r.ID); err != nil {
			t.Fatal(err)
		}
		if _, err = h.service.Apply(ctx, "bob", h.command(r, "join")); !errors.Is(err, ErrUnsupportedMode) {
			t.Fatalf("legacy join: %v", err)
		}
		before := h.computer.calls.Load()
		c := h.command(r, "end_match")
		c.MatchID = r.MatchID
		r = h.apply("alice", c)
		if !currentMode(r.Versions) || r.Phase != Waiting || r.MatchID == c.MatchID || h.computer.calls.Load() != before {
			t.Fatal("captain reset did not replace the legacy match without Worker")
		}
		result, err := h.service.Result(ctx, "alice", r.ID, c.MatchID)
		if err != nil || result.Status != "cancelled" || result.Reason != "manual_end" {
			t.Fatalf("cancellation history: %+v %v", result, err)
		}
	})
	t.Run("corrupt snapshot fails explicitly", func(t *testing.T) {
		h.t = t
		r := h.started("corruption")
		good, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		r.Snapshot = nil
		damaged, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = h.db.Exec("UPDATE billiards_rooms SET document=? WHERE room_id=?", damaged, r.ID); err != nil {
			t.Fatal(err)
		}
		if _, err = h.service.Get(ctx, "alice", r.ID); err == nil {
			t.Fatal("accepted incomplete active snapshot")
		}
		if _, err = h.db.Exec("UPDATE billiards_rooms SET document=? WHERE room_id=?", good, r.ID); err != nil {
			t.Fatal(err)
		}
		if h.get("alice", r.ID).Snapshot == nil {
			t.Fatal("restored checkpoint unavailable")
		}
	})
	t.Run("scheduler resumes without client completion", func(t *testing.T) {
		h.t = t
		r := h.started("scheduler")
		h.clock.Store(r.DeadlineMS + 1)
		resumed := New(h.db, h.computer, h.now)
		runContext, cancel := context.WithCancel(ctx)
		updates := make(chan *Room, 1)
		failures := make(chan error, 1)
		done := make(chan struct{})
		go func() {
			defer close(done)
			resumed.Run(runContext, func(update *Room) {
				if update.ID == r.ID {
					select {
					case updates <- update:
					default:
					}
				}
			}, func(err error) {
				select {
				case failures <- err:
				default:
				}
			})
		}()
		defer func() { cancel(); <-done }()
		select {
		case update := <-updates:
			if update.Phase != Placing || update.Snapshot.Rules.Foul != 6 {
				t.Fatal("scheduler update wrong")
			}
			stored := h.get("alice", r.ID)
			if stored.Revision != update.Revision {
				t.Fatal("broadcast before transaction commit")
			}
		case err := <-failures:
			t.Fatal(err)
		case <-time.After(20 * time.Second):
			t.Fatal("scheduler did not resume due room")
		}
	})

}
