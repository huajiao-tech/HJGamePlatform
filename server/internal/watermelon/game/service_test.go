package game_test

import (
	worker "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// Account for real time passing while the Node subprocess computes each board,
// without sleeps or changing the shared physics implementation.
type elapsedComputer struct {
	game.Computer
	now     *time.Time
	clockMu *sync.Mutex
}

func (c elapsedComputer) Compute(ctx context.Context, state *game.Simulation, seed uint32, until int64, operation *game.Action) (*game.ComputeResult, error) {
	result, err := c.Computer.Compute(ctx, state, seed, until, operation)
	if state != nil && operation == nil {
		c.clockMu.Lock()
		*c.now = c.now.Add(20 * time.Millisecond)
		c.clockMu.Unlock()
	}
	return result, err
}

func TestDropUsesAdvanceCutoff(t *testing.T) {
	for _, count := range []int{1, 8} {
		t.Run(fmt.Sprintf("players-%d", count), func(t *testing.T) {
			s, db, now := fixture(t)
			r := setup(t, s, count)
			// One-player multiplayer cannot start; use the normal single entry.
			if count == 1 {
				action(t, s, r, "u0", "leave", "leave")
				a := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "single", Mode: "single"})
				r, _ = db.Load(context.Background(), a.RoomID)
			} else {
				readyStart(t, s, r)
			}
			*now = now.Add(time.Second)
			s.Computer = elapsedComputer{s.Computer, now, &sync.Mutex{}}
			x := 220.0
			c := game.Command{Kind: "drop", OperationID: "timed-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x}
			first := cmd(t, s, "u0", c)
			if retry := cmd(t, s, "u0", c); *retry != *first {
				t.Fatal("retry changed receipt")
			}
			r, _ = db.Load(context.Background(), r.ID)
			if r.Player("u0").State.Drops != 1 {
				t.Fatal("drop was lost or duplicated")
			}
			c.OperationID = "too-soon"
			if _, err := s.Execute(context.Background(), "u0", "u0", "session-u0", c); err == nil || err.Error() != "drop_cooldown" {
				t.Fatalf("cooldown must still apply: %v", err)
			}
		})
	}
}

func TestDropStillWaitsForBacklog(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	a := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "single", Mode: "single"})
	r, _ := db.Load(ctx, a.RoomID)
	*now = now.Add(3 * time.Second)
	s.Computer = elapsedComputer{s.Computer, now, &sync.Mutex{}}
	x := 220.0
	c := game.Command{Kind: "drop", OperationID: "catchup-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	if _, err := s.Execute(ctx, "u0", "u0", "session-u0", c); err == nil || err.Error() != "recovering" {
		t.Fatalf("backlog must reject new drop: %v", err)
	}
	if _, err := db.Operation(ctx, "u0", c.OperationID); err != game.ErrNotFound {
		t.Fatal("unaccepted operation acquired a receipt")
	}
	for i := 0; i < 4; i++ {
		if err := s.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	cmd(t, s, "u0", c)
	r, _ = db.Load(ctx, r.ID)
	if r.Player("u0").State.Drops != 1 {
		t.Fatal("replayed operation must drop exactly once after catchup")
	}
}

func fixture(t *testing.T) (*game.Service, *game.MemoryStore, *time.Time) {
	t.Helper()
	node := os.Getenv("WATERMELON_NODE")
	if node == "" {
		node = "node"
	}
	script := os.Getenv("WATERMELON_TEST_WORKER")
	if script == "" {
		script, _ = filepath.Abs("../../../../watermelon-server/build/runtime/worker.cjs")
	}
	p, e := worker.New(t, node, script, 2)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(p.Close)
	db := game.NewMemoryStore()
	s := game.New(db, p)
	now := time.UnixMilli(1700000000000)
	s.Clock = func() time.Time { return now }
	return s, db, &now
}
func cmd(t *testing.T, s *game.Service, u string, c game.Command) *game.Receipt {
	t.Helper()
	r, e := s.Execute(context.Background(), u, u, "session-"+u, c)
	if e != nil {
		t.Fatalf("%s %s: %v", u, c.Kind, e)
	}
	return r
}
func setup(t *testing.T, s *game.Service, n int) *game.Room {
	t.Helper()
	a := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "create", Mode: "multiplayer"})
	r, _ := s.Store.Load(context.Background(), a.RoomID)
	for i := 1; i < n; i++ {
		u := "u" + string(rune('0'+i))
		cmd(t, s, u, game.Command{Kind: "join", OperationID: "join", Code: r.Code})
	}
	r, _ = s.Store.Load(context.Background(), a.RoomID)
	return r
}
func action(t *testing.T, s *game.Service, r *game.Room, u, kind, op string) *game.Receipt {
	t.Helper()
	yes := true
	c := game.Command{Kind: kind, OperationID: op, RoomID: r.ID, MatchID: r.MatchID}
	if kind == "ready" {
		c.Ready = &yes
	}
	return cmd(t, s, u, c)
}
func readyStart(t *testing.T, s *game.Service, r *game.Room) {
	t.Helper()
	for _, p := range r.Players {
		action(t, s, r, p.ID, "ready", "ready")
	}
	action(t, s, r, "u0", "start", "start")
}
func TestRosterPrivacyAndFailure(t *testing.T) {
	s, db, _ := fixture(t)
	ctx := context.Background()
	r := setup(t, s, 8)
	if _, e := s.Execute(ctx, "u8", "u8", "session-u8", game.Command{Kind: "join", OperationID: "ninth", Code: r.Code}); e == nil {
		t.Fatal("ninth joined")
	}
	if _, e := s.Execute(ctx, "u0", "u0", "session-u0", game.Command{Kind: "start", OperationID: "early", RoomID: r.ID, MatchID: r.MatchID}); e == nil {
		t.Fatal("unready start")
	}
	for _, p := range r.Players {
		action(t, s, r, p.ID, "ready", "ready")
	}
	if _, e := s.Execute(ctx, "u1", "u1", "session-u1", game.Command{Kind: "start", OperationID: "foreign", RoomID: r.ID, MatchID: r.MatchID}); e == nil {
		t.Fatal("non-host start")
	}
	action(t, s, r, "u0", "start", "start")
	r, _ = db.Load(ctx, r.ID)
	for _, p := range r.Players {
		if p.State.CurrentLevel != r.Players[0].State.CurrentLevel || p.State.NextLevel != r.Players[0].State.NextLevel {
			t.Fatal("different sequence")
		}
	}
	x := 220.0
	c := game.Command{Kind: "drop", OperationID: "atomic", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	db.Fail = true
	if _, e := s.Execute(ctx, "u0", "u0", "session-u0", c); e == nil {
		t.Fatal("ACK despite DB failure")
	}
	db.Fail = false
	first := cmd(t, s, "u0", c)
	retry := cmd(t, s, "u0", c)
	if *first != *retry {
		t.Fatal("receipt changed")
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Player("u0").State.Drops != 1 || len(r.Player("u1").State.Fruits) != 0 {
		t.Fatal("duplicate or shared board")
	}
	public, _ := json.Marshal(r.Public())
	for _, secret := range []string{"fruits", "randomState", "seed", "nextDropTick"} {
		if strings.Contains(string(public), secret) {
			t.Fatal("public state leaked", secret)
		}
	}
	if _, e := s.Execute(ctx, "u9", "u9", "session-u9", game.Command{Kind: "join", OperationID: "late", Code: r.Code}); e == nil {
		t.Fatal("midgame join")
	}
	action(t, s, r, "u0", "leave", "leave")
	r, _ = db.Load(ctx, r.ID)
	if r.Host != "u1" || r.Phase != "playing" {
		t.Fatal("leave canceled others")
	}
	for _, p := range r.Players[1:] {
		action(t, s, r, p.ID, "leave", "leave")
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Phase != "finished" || len(db.Results[r.MatchID].Players) != 8 {
		t.Fatal("lost result")
	}
	for _, p := range r.Public().Players {
		if p.Rank != 1 {
			t.Fatal("ties must share rank")
		}
	}
}
func TestSingleNextRoundRestartAndSessions(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	a := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "single", Mode: "single"})
	r, _ := db.Load(ctx, a.RoomID)
	x := 300.0
	c := game.Command{Kind: "drop", OperationID: "drop", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	cmd(t, s, "u0", c)
	if e := s.Attach(ctx, "u0", "replacement", r.ID); e != nil {
		t.Fatal(e)
	}
	if _, e := s.Execute(ctx, "u0", "u0", "session-u0", c); e == nil {
		t.Fatal("old session accepted")
	}
	if e := s.Attach(ctx, "u0", "session-u0", r.ID); e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 121; i++ {
		*now = now.Add(time.Second)
		if i%20 == 0 {
			if e := s.Heartbeat(ctx, "u0", "session-u0"); e != nil {
				t.Fatal(e)
			}
		}
		if e := s.Tick(ctx); e != nil {
			t.Fatal(e)
		}
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Phase != "finished" || r.Player("u0").Reason != "idle" {
		t.Fatal("idle deadline", r.Phase, r.Player("u0").Reason)
	}
	old := r.MatchID
	action(t, s, r, "u0", "next_round", "next")
	next, _ := db.Load(ctx, r.ID)
	if next.MatchID == old || next.Player("u0").State.Score != 0 || len(db.Results) != 1 {
		t.Fatal("next round/history")
	}
	if _, e := s.Execute(ctx, "u0", "u0", "session-u0", game.Command{Kind: "drop", OperationID: "old-match", RoomID: r.ID, MatchID: old, X: &x}); e == nil {
		t.Fatal("stale match")
	}
	restarted := game.New(db, s.Computer)
	restarted.Clock = s.Clock
	v, self, e := restarted.View(ctx, "u0", "session-u0", r.ID)
	if e != nil || v.MatchID != next.MatchID || self.Score != 0 {
		t.Fatal("restart", e)
	}
}
func TestDisconnectRecoveryAndMinimum(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	r := setup(t, s, 1)
	action(t, s, r, "u0", "ready", "ready")
	if _, e := s.Execute(ctx, "u0", "u0", "session-u0", game.Command{Kind: "start", OperationID: "start", RoomID: r.ID, MatchID: r.MatchID}); e == nil {
		t.Fatal("one-player multiplayer started")
	}
	cmd(t, s, "u1", game.Command{Kind: "join", OperationID: "join", Code: r.Code})
	r, _ = db.Load(ctx, r.ID)
	action(t, s, r, "u1", "ready", "ready")
	action(t, s, r, "u0", "start", "start")
	for i := 0; i < 91; i++ {
		*now = now.Add(time.Second)
		if e := s.Tick(ctx); e != nil {
			t.Fatal(e)
		}
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Phase != "finished" || r.Player("u0").Reason != "disconnected" {
		t.Fatal("lease deadline")
	}
	if e := s.Attach(ctx, "u0", "new-session", r.ID); e != nil {
		t.Fatal(e)
	}
	v, _, e := s.View(ctx, "u0", "new-session", r.ID)
	if e != nil || v.Phase != "finished" {
		t.Fatal("lost terminal state", e)
	}
}

func TestHeartbeatShortDisconnectPreservesSessionFence(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	a := cmd(t, s, "u0", game.Command{Kind: "create", OperationID: "single", Mode: "single"})
	r, _ := db.Load(ctx, a.RoomID)
	x := 220.0
	drop := game.Command{Kind: "drop", OperationID: "drop-before-disconnect", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	cmd(t, s, "u0", drop)
	s.Disconnect("u0", "session-u0")
	for i := 0; i < 30; i++ {
		*now = now.Add(time.Second)
		if err := s.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	before, _ := db.Load(ctx, r.ID)
	state, _ := json.Marshal(before.Player("u0").State)
	if err := s.Attach(ctx, "u0", "replacement", r.ID); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	restored, _ := json.Marshal(r.Player("u0").State)
	if r.MatchID != before.MatchID || r.Player("u0").Left || r.Player("u0").Status != "playing" || !bytes.Equal(state, restored) {
		t.Fatal("short reconnect replaced or ended the original board")
	}
	if r.Player("u0").Lease != now.UnixMilli()+game.LeaseMillis {
		t.Fatal("short reconnect did not renew the live membership")
	}
	unchanged, _ := json.Marshal(r)
	if err := s.Heartbeat(ctx, "u0", "session-u0"); err == nil || err.Error() != "session_replaced" {
		t.Fatalf("old heartbeat lost its session fence: %v", err)
	}
	drop.OperationID = "old-connection-drop"
	if _, err := s.Execute(ctx, "u0", "u0", "session-u0", drop); err == nil || err.Error() != "not_member" {
		t.Fatalf("old connection accepted a new drop: %v", err)
	}
	r, _ = db.Load(ctx, r.ID)
	afterOldConnection, _ := json.Marshal(r)
	if !bytes.Equal(unchanged, afterOldConnection) {
		t.Fatal("rejected old connection changed the recovered room")
	}
	if err := s.Heartbeat(ctx, "u0", "replacement"); err != nil {
		t.Fatal("replacement heartbeat rejected", err)
	}
}

func TestExpiredHistoricalAttachCannotReviveMatch(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	r := setup(t, s, 2)
	readyStart(t, s, r)
	r, _ = db.Load(ctx, r.ID)
	before := r.Revision
	// Distinct nonzero committed scores make an accidental reset observable.
	r.Player("u0").State.Score = 17
	r.Player("u1").State.Score = 9
	r.Revision++
	if err := db.Commit(ctx, before, r, nil); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 91; i++ {
		*now = now.Add(time.Second)
		if err := s.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Phase != "finished" || r.Host != "" || !r.Player("u0").Left || !r.Player("u1").Left {
		t.Fatal("all expired members must leave a terminal room without a host")
	}
	result, _ := json.Marshal(db.Results[r.MatchID])
	states := make(map[string][]byte)
	leases := make(map[string]int64)
	for _, p := range r.Players {
		states[p.ID], _ = json.Marshal(p.State)
		leases[p.ID] = p.Lease
	}
	for _, user := range []string{"u0", "u1"} {
		session := "historical-" + user
		if err := s.Attach(ctx, user, session, r.ID); err != nil {
			t.Fatal(err)
		}
		view, self, err := s.View(ctx, user, session, r.ID)
		if err != nil || view.Phase != "finished" || view.Host != "" || self.Status != "finished" || self.CanDrop {
			t.Fatalf("historical recovery must remain read-only: %v", err)
		}
		if _, err = s.Execute(ctx, user, user, session, game.Command{Kind: "next_round", OperationID: "historical-next", RoomID: r.ID, MatchID: r.MatchID}); err == nil || err.Error() != "not_member" {
			t.Fatalf("expired member started another match: %v", err)
		}
		if err := s.Heartbeat(ctx, user, session); err != game.ErrNotFound {
			t.Fatalf("historical heartbeat changed membership: %v", err)
		}
	}
	newReceipt, err := s.Execute(ctx, "u0", "u0", "historical-u0", game.Command{Kind: "create", OperationID: "new-room", Mode: "multiplayer"})
	if err != nil || newReceipt.RoomID == r.ID || newReceipt.MatchID == r.MatchID {
		t.Fatalf("expired history prevented creating a fresh room: %v", err)
	}
	r, _ = db.Load(ctx, r.ID)
	for _, p := range r.Players {
		state, _ := json.Marshal(p.State)
		if !p.Left || p.Status != "finished" || p.Reason != "disconnected" || p.Lease != leases[p.ID] || !bytes.Equal(states[p.ID], state) {
			t.Fatal("historical attach revived or changed the expired board", p.ID)
		}
	}
	after, _ := json.Marshal(db.Results[r.MatchID])
	if r.Host != "" || r.Phase != "finished" || !bytes.Equal(result, after) || len(db.Results) != 1 {
		t.Fatal("fresh room creation changed the old immutable result")
	}
}

func TestHeartbeatLeaseExpiryCommitsTerminalState(t *testing.T) {
	for _, partial := range []bool{false, true} {
		t.Run(fmt.Sprintf("partial-%v", partial), func(t *testing.T) {
			s, db, now := fixture(t)
			ctx := context.Background()
			r := setup(t, s, 2)
			readyStart(t, s, r)
			for i := 0; i < 89; i++ {
				*now = now.Add(time.Second)
				if partial && i%20 == 0 {
					if err := s.Heartbeat(ctx, "u1", "session-u1"); err != nil {
						t.Fatal(err)
					}
				}
				if err := s.Tick(ctx); err != nil {
					t.Fatal(err)
				}
			}
			r, _ = db.Load(ctx, r.ID)
			before := r.Revision
			lease := r.Player("u0").Lease
			*now = now.Add(time.Second)
			// The same connection's heartbeat reaches the exact expiry before Tick.
			if err := s.Heartbeat(ctx, "u0", "session-u0"); err != game.ErrNotFound {
				t.Fatalf("own lease expiry was mistaken for a replaced session: %v", err)
			}
			r, _ = db.Load(ctx, r.ID)
			p := r.Player("u0")
			if r.Revision != before+1 || !p.Left || p.Status != "finished" || p.Reason != "disconnected" || p.Lease != lease {
				t.Fatal("expired heartbeat failed to commit without renewing the lease")
			}
			if _, err := db.ForUser(ctx, "u0"); err != game.ErrNotFound {
				t.Fatal("expired user remained an active member")
			}
			if partial {
				if r.Host != "u1" || r.Phase != "playing" || r.Player("u1").Left || r.Player("u1").Status != "playing" || len(db.Results) != 0 {
					t.Fatal("host expiry interrupted the online player or failed host transfer")
				}
			} else if r.Host != "" || r.Phase != "finished" || len(db.Results[r.MatchID].Players) != 2 {
				t.Fatal("all expired heartbeats failed to commit the terminal result")
			}
		})
	}
}

func TestHeartbeatExpiryCommitFailureRollsBack(t *testing.T) {
	s, db, now := fixture(t)
	ctx := context.Background()
	r := setup(t, s, 2)
	readyStart(t, s, r)
	for i := 0; i < 89; i++ {
		*now = now.Add(time.Second)
		if err := s.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	r, _ = db.Load(ctx, r.ID)
	before, _ := json.Marshal(r)
	*now = now.Add(time.Second)
	db.Fail = true
	err := s.Heartbeat(ctx, "u0", "session-u0")
	if err == nil || err == game.ErrNotFound || err.Error() == "session_replaced" {
		t.Fatalf("uncommitted expiry must return the database failure: %v", err)
	}
	r, _ = db.Load(ctx, r.ID)
	after, _ := json.Marshal(r)
	if !bytes.Equal(before, after) || len(db.Results) != 0 {
		t.Fatal("failed expiry partially committed membership, host or result")
	}
	db.Fail = false
	if err := s.Heartbeat(ctx, "u0", "session-u0"); err != game.ErrNotFound {
		t.Fatalf("retry did not commit the original expiry: %v", err)
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Phase != "finished" || r.Host != "" || len(db.Results[r.MatchID].Players) != 2 {
		t.Fatal("expiry retry lost terminal state or result")
	}
}

func TestOnlineMembershipForHostAndNextRound(t *testing.T) {
	s, db, _ := fixture(t)
	ctx := context.Background()
	r := setup(t, s, 3)
	s.Disconnect("u1", "session-u1")
	action(t, s, r, "u0", "leave", "leave")
	r, _ = db.Load(ctx, r.ID)
	if r.Host != "u2" {
		t.Fatal("host transferred to a closed socket")
	}
	s2, db2, _ := fixture(t)
	r = setup(t, s2, 3)
	readyStart(t, s2, r)
	s2.Disconnect("u1", "session-u1")
	r, _ = db2.Load(ctx, r.ID)
	before := r.Revision
	for _, p := range r.Players {
		p.State.Phase = "over"
		reason := "spill"
		p.State.EndReason = &reason
	}
	r.Revision++
	if e := db2.Commit(ctx, before, r, nil); e != nil {
		t.Fatal(e)
	}
	if e := s2.Tick(ctx); e != nil {
		t.Fatal(e)
	}
	r, _ = db2.Load(ctx, r.ID)
	old := r.MatchID
	action(t, s2, r, "u0", "next_round", "next")
	r, _ = db2.Load(ctx, r.ID)
	if len(r.Players) != 2 || r.Player("u1") != nil || r.MatchID == old || len(db2.Results[old].Players) != 3 {
		t.Fatal("next round did not retain only online users and old results")
	}
	if e := s2.Attach(ctx, "u0", "replacement", r.ID); e != nil {
		t.Fatal(e)
	}
	s2.Disconnect("u0", "session-u0")
	if _, e := s2.Execute(ctx, "u0", "u0", "replacement", game.Command{Kind: "leave", OperationID: "leave2", RoomID: r.ID, MatchID: r.MatchID}); e != nil {
		t.Fatal("old close removed replacement", e)
	}
}
