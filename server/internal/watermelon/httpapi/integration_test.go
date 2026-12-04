package httpapi

import (
	worker "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	_ "github.com/go-sql-driver/mysql"
	"github.com/gorilla/websocket"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type peer struct {
	c       *websocket.Conn
	t       *testing.T
	next    int
	room    *game.RoomView
	self    *game.SelfView
	selfAge *int64
}

func (p *peer) send(kind string, data map[string]any) string {
	p.t.Helper()
	p.next++
	id := fmt.Sprintf("request-%d", p.next)
	data["type"] = kind
	data["requestId"] = id
	if e := p.c.WriteJSON(data); e != nil {
		p.t.Fatal(e)
	}
	return id
}
func (p *peer) until(kind, id string) json.RawMessage {
	p.t.Helper()
	_ = p.c.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		var m struct {
			Type string          `json:"type"`
			ID   string          `json:"requestId"`
			Data json.RawMessage `json:"data"`
		}
		if e := p.c.ReadJSON(&m); e != nil {
			p.t.Fatal(e)
		}
		if m.Type == "room_state" {
			_ = json.Unmarshal(m.Data, &p.room)
		}
		if m.Type == "room_state" || m.Type == "result" {
			for _, field := range []string{`"checkpoint":`, `"fruits":`, `"stateAgeMs":`, `"simulationStartedAt":`, `"shakeRemaining":`, `"removeRemaining":`, `"shakeUntilTick":`, `"comboCount":`, `"lastMergeTick":`} {
				if strings.Contains(string(m.Data), field) {
					p.t.Fatalf("public WS message leaked private %s", field)
				}
			}
		}
		if m.Type == "self_state" {
			_ = json.Unmarshal(m.Data, &p.self)
			var sample struct {
				Age *int64 `json:"stateAgeMs"`
			}
			if e := json.Unmarshal(m.Data, &sample); e != nil {
				p.t.Fatal(e)
			}
			p.selfAge = sample.Age
			if p.self != nil && (p.selfAge == nil || *p.selfAge < 0 || (p.self.Status != "playing" && *p.selfAge != 0)) {
				p.t.Fatalf("invalid/missing private sample age: %s", m.Data)
			}
		}
		if m.Type == "error" {
			p.t.Fatalf("unexpected WS error %s", m.Data)
		}
		if m.Type == kind && (id == "" || id == m.ID) {
			return m.Data
		}
	}
}
func (p *peer) command(c game.Command) *game.Receipt {
	p.t.Helper()
	id := p.send("command", map[string]any{"command": c})
	b := p.until("ack", id)
	var receipt game.Receipt
	_ = json.Unmarshal(b, &receipt)
	return &receipt
}
func TestMySQLWebSocketLifecycle(t *testing.T) {
	file := os.Getenv("WATERMELON_TEST_DSN_FILE")
	if file == "" {
		if os.Getenv("WATERMELON_REQUIRE_MYSQL") == "1" {
			t.Fatal("dedicated DSN required")
		}
		t.Skip("real MySQL suite requires scripts/local-mysql-test.py or CI owned MySQL")
	}
	b, e := os.ReadFile(file)
	if e != nil {
		t.Fatal(e)
	}
	db, e := sql.Open("mysql", strings.TrimSpace(string(b)))
	if e != nil {
		t.Fatal(e)
	}
	defer db.Close()
	ctx := context.Background()
	if e = game.Bootstrap(ctx, db); e != nil {
		t.Fatal(e)
	}
	t.Run("operation-schema-migration", func(t *testing.T) { testOperationSchemaMigration(t, db) })
	if t.Failed() {
		return
	}
	t.Run("business-primary-key-migration", func(t *testing.T) { testBusinessPrimaryKeyMigration(t, db) })
	if t.Failed() {
		return
	}
	t.Run("incremental-frame-storage", func(t *testing.T) { testIncrementalFrameStorage(t, db) })
	if t.Failed() {
		return
	}
	t.Run("close-frame-cleanup", func(t *testing.T) { testCloseFrameCleanup(t, db) })
	if t.Failed() {
		return
	}
	t.Run("membership-delta", func(t *testing.T) { testMembershipDelta(t, db) })
	if t.Failed() {
		return
	}
	t.Run("active-room-index", func(t *testing.T) { testActiveRoomIndex(t, db) })
	if t.Failed() {
		return
	}
	node := os.Getenv("WATERMELON_NODE")
	if node == "" {
		node = "node"
	}
	script := os.Getenv("WATERMELON_TEST_WORKER")
	if script == "" {
		script, _ = filepath.Abs("../../../../watermelon-server/build/runtime/worker.cjs")
	}
	pool, e := worker.New(t, node, script, 2)
	if e != nil {
		t.Fatal(e)
	}
	defer pool.Close()
	store := &game.SQLStore{DB: db}
	service := game.New(store, pool)
	var millis atomic.Int64
	millis.Store(time.Now().UnixMilli())
	service.Clock = func() time.Time { return time.UnixMilli(millis.Load()) }
	key := []byte("01234567890123456789012345678901")
	api := &Server{Game: service, Signer: Signer{Key: key}}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	connect := func(user, room string) *peer {
		token, _ := api.Signer.Issue(user, user)
		c, _, e := websocket.DefaultDialer.Dial(strings.Replace(server.URL, "http:", "ws:", 1)+"/watermelon/v1/ws", nil)
		if e != nil {
			t.Fatal(e)
		}
		p := &peer{c: c, t: t}
		t.Cleanup(func() { c.Close() })
		id := p.send("auth", map[string]any{"token": token, "coreId": pool.CoreID(), "presentationVersion": 3, "roomId": room})
		var authenticated struct {
			PresentationVersion int `json:"presentationVersion"`
		}
		if e = json.Unmarshal(p.until("authenticated", id), &authenticated); e != nil || authenticated.PresentationVersion != 3 {
			t.Fatal("presentation handshake version mismatch", e)
		}
		return p
	}
	// Retired skin endpoints are absent; dev identity issuance remains loopback-only.
	for _, url := range []string{"/watermelon/v1/skins", "/watermelon/v1/skins/garden/1/manifest.json", "/watermelon/v1/skins/mint/1/fruit-10.png"} {
		res, e := http.Get(server.URL + url)
		if e != nil {
			t.Fatal(e)
		}
		_, _ = io.Copy(io.Discard, res.Body)
		res.Body.Close()
		if res.StatusCode != http.StatusNotFound {
			t.Fatal("skin", res.StatusCode)
		}
	}
	req := httptest.NewRequest("POST", "/watermelon/v1/dev/token", strings.NewReader(`{"userId":"x","nickname":"x"}`))
	req.RemoteAddr = "192.0.2.1:1234"
	response := httptest.NewRecorder()
	api.Handler().ServeHTTP(response, req)
	if response.Code != 403 {
		t.Fatal("remote issuer")
	}
	a, bp := connect("alice", ""), connect("bob", "")
	receipt := a.command(game.Command{Kind: "create", OperationID: "create", Mode: "multiplayer"})
	r, _ := store.Load(ctx, receipt.RoomID)
	if revision, err := store.Revision(ctx, r.ID); err != nil || revision != r.Revision {
		t.Fatalf("SQL revision differs from committed room: %d, %v", revision, err)
	}
	if _, err := store.Revision(ctx, "missing-room-for-revision"); err != game.ErrNotFound {
		t.Fatalf("missing SQL revision must return ErrNotFound: %v", err)
	}
	bp.command(game.Command{Kind: "join", OperationID: "join", Code: r.Code})
	yes := true
	for _, p := range []*peer{a, bp} {
		p.command(game.Command{Kind: "ready", OperationID: "ready", RoomID: r.ID, MatchID: r.MatchID, Ready: &yes})
	}
	a.command(game.Command{Kind: "start", OperationID: "start", RoomID: r.ID, MatchID: r.MatchID})
	baselineID := a.send("sync", map[string]any{})
	a.until("synced", baselineID)
	if a.self == nil || !a.self.PresentationReset || a.self.Checkpoint == nil || len(a.self.Frames) != 1 || len(decodedFrame(t, a.self.Frames[0]).Events) != 0 {
		t.Fatal("initial private presentation baseline missing")
	}
	if a.selfAge == nil || *a.selfAge != 0 {
		t.Fatal("new match should have zero sample age")
	}
	// No scheduler advancement: the same committed checkpoint must grow older
	// at send time rather than pretending the persisted tick is current.
	beforeAge, _ := store.Load(ctx, r.ID)
	beforeAgeJSON, _ := json.Marshal(beforeAge)
	millis.Add(125)
	ageSync := a.send("sync", map[string]any{})
	a.until("synced", ageSync)
	if a.selfAge == nil || *a.selfAge != 125 || a.self.Checkpoint.Ticks != 0 {
		t.Fatal("real MySQL checkpoint age was not measured at send")
	}
	afterAge, _ := store.Load(ctx, r.ID)
	afterAgeJSON, _ := json.Marshal(afterAge)
	if string(beforeAgeJSON) != string(afterAgeJSON) {
		t.Fatal("sending age changed persisted checkpoint")
	}
	x := 200.0
	drop := game.Command{Kind: "drop", OperationID: "drop-lost-ack", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	a.send("command", map[string]any{"command": drop})
	for i := 0; i < 100; i++ {
		if _, e = store.Operation(ctx, "alice", drop.OperationID); e == nil {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if e != nil {
		t.Fatal("operation never committed")
	}
	committedDrop, _ := store.Load(ctx, r.ID)
	if revision, err := store.Revision(ctx, r.ID); err != nil || revision != committedDrop.Revision || revision <= r.Revision {
		t.Fatalf("SQL revision did not follow the committed drop: %d, %v", revision, err)
	}
	committedSequence := committedDrop.Player("alice").FrameSequence
	committedFrames, _ := json.Marshal(committedDrop.Player("alice").Frames)
	a.c.Close()
	a = connect("alice", r.ID)
	a.command(drop)
	r, _ = store.Load(ctx, r.ID)
	if r.Player("alice").State.Drops != 1 || r.Player("bob").State.Drops != 0 {
		t.Fatal("duplicate or shared board")
	}
	framesAfterRetry, _ := json.Marshal(r.Player("alice").Frames)
	if r.Player("alice").FrameSequence != committedSequence || string(framesAfterRetry) != string(committedFrames) || a.self == nil || !a.self.PresentationReset || len(a.self.Frames) != 1 || len(decodedFrame(t, a.self.Frames[0]).Events) != 0 || a.self.LastDropOperationID != drop.OperationID {
		t.Fatal("lost ACK duplicated events or reconnect replayed history")
	}
	bobSync := bp.send("sync", map[string]any{})
	bp.until("synced", bobSync)
	if bp.self == nil || bp.self.Checkpoint == nil || bp.self.Checkpoint.Drops != 0 || len(bp.self.Checkpoint.Fruits) != 0 || bp.self.LastDropOperationID != "" {
		t.Fatal("another player's checkpoint leaked")
	}
	// SQL transaction fails after writing state: neither receipt nor world may commit.
	if _, e = db.ExecContext(ctx, `CREATE TRIGGER fail_receipt BEFORE INSERT ON watermelon_operations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected test failure'`); e != nil {
		t.Fatal(e)
	}
	millis.Add(1000)
	if e = service.Tick(ctx); e != nil {
		t.Fatal(e)
	}
	beforeFailed, _ := store.Load(ctx, r.ID)
	sequenceBeforeFailure := beforeFailed.Player("alice").FrameSequence
	// The scheduler was advanced directly above. Establish the socket's committed
	// baseline before injecting a new drop; otherwise its legitimate next delta
	// can contain all one-second catchup frames as well as that drop frame.
	beforeFailureSync := a.send("sync", map[string]any{})
	a.until("synced", beforeFailureSync)
	if a.self == nil || !a.self.PresentationReset || a.self.FrameSequence != sequenceBeforeFailure || len(a.self.Frames) != 1 || len(decodedFrame(t, a.self.Frames[0]).Events) != 0 {
		t.Fatal("failed-drop test did not establish the committed presentation baseline")
	}
	failed := drop
	failed.OperationID = "db-failed"
	id := a.send("command", map[string]any{"command": failed})
	_ = a.c.SetReadDeadline(time.Now().Add(5 * time.Second))
	for {
		var m struct {
			Type string `json:"type"`
			ID   string `json:"requestId"`
		}
		if e = a.c.ReadJSON(&m); e != nil {
			t.Fatal(e)
		}
		if m.ID == id {
			if m.Type != "error" {
				t.Fatal("ACK on failed transaction")
			}
			break
		}
	}
	if _, e = store.Operation(ctx, "alice", failed.OperationID); e != game.ErrNotFound {
		t.Fatal("receipt committed on failure")
	}
	afterFailed, _ := store.Load(ctx, r.ID)
	if afterFailed.Player("alice").FrameSequence != sequenceBeforeFailure || afterFailed.Player("alice").LastDropOperationID != drop.OperationID {
		t.Fatal("failed SQL transaction committed display state")
	}
	if _, e = db.ExecContext(ctx, "DROP TRIGGER fail_receipt"); e != nil {
		t.Fatal(e)
	}
	a.command(failed)
	a.until("self_state", "")
	if a.self.PresentationReset || len(a.self.Frames) != 1 || len(decodedFrame(t, a.self.Frames[0]).Events) != 1 || decodedFrame(t, a.self.Frames[0]).Events[0].OperationID != failed.OperationID {
		t.Fatal("normal committed drop did not deliver exactly its incremental frame")
	}
	r, _ = store.Load(ctx, r.ID)
	if r.Player("alice").State.Drops != 2 {
		t.Fatal("transaction rollback failed")
	}
	for i := 0; i < 122; i++ {
		millis.Add(1000)
		if i%20 == 0 {
			for _, p := range []*peer{a, bp} {
				id = p.send("heartbeat", map[string]any{})
				p.until("heartbeat", id)
			}
		}
		if e = service.Tick(ctx); e != nil {
			t.Fatal(e)
		}
	}
	a.until("result", "")
	bp.until("result", "")
	for _, p := range []*peer{a, bp} {
		if p.self == nil || p.self.Status == "playing" || p.selfAge == nil || *p.selfAge != 0 {
			t.Fatal("finished board retained an active sample age")
		}
	}
	r, _ = store.Load(ctx, r.ID)
	if r.Phase != "finished" {
		t.Fatal("not finished")
	}
	old := r.MatchID
	a.command(game.Command{Kind: "next_round", OperationID: "next", RoomID: r.ID, MatchID: old})
	r, _ = store.Load(ctx, r.ID)
	if r.MatchID == old || r.Player("bob").Ready || r.Player("alice").State != nil {
		t.Fatal("next round reset")
	}
	if r.Player("alice").FrameSequence != 0 || len(r.Player("alice").Frames) != 0 || r.Player("alice").LastDropOperationID != "" {
		t.Fatal("next round retained old private display state")
	}
	var count int
	if e = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM watermelon_results WHERE match_id=?", old).Scan(&count); e != nil || count != 1 {
		t.Fatal("history", e)
	}
	// A new Go service instance uses MySQL checkpoints; no client board is accepted.
	restarted := game.New(store, pool)
	restarted.Clock = service.Clock
	v, _, e := restarted.View(ctx, "alice", r.Player("alice").Session, r.ID)
	if e != nil || v.MatchID != r.MatchID {
		t.Fatal("Go restart", e)
	}
	// Eight actual sockets issue concurrent operations in another room; existing room remains isolated.
	peers := make([]*peer, 8)
	for i := range peers {
		peers[i] = connect(fmt.Sprintf("eight-%d", i), "")
	}
	eight := peers[0].command(game.Command{Kind: "create", OperationID: "create", Mode: "multiplayer"})
	r8, _ := store.Load(ctx, eight.RoomID)
	for _, p := range peers[1:] {
		p.command(game.Command{Kind: "join", OperationID: "join", Code: r8.Code})
	}
	for _, p := range peers {
		p.command(game.Command{Kind: "ready", OperationID: "ready", RoomID: r8.ID, MatchID: r8.MatchID, Ready: &yes})
	}
	peers[0].command(game.Command{Kind: "start", OperationID: "start", RoomID: r8.ID, MatchID: r8.MatchID})
	var wg sync.WaitGroup
	for i, p := range peers {
		wg.Add(1)
		go func(i int, p *peer) {
			defer wg.Done()
			x := float64(40 + i*65)
			p.command(game.Command{Kind: "drop", OperationID: "drop", RoomID: r8.ID, MatchID: r8.MatchID, X: &x})
		}(i, p)
	}
	wg.Wait()
	r8, _ = store.Load(ctx, r8.ID)
	for _, p := range r8.Players {
		if p.State.Drops != 1 {
			t.Fatal("concurrent board")
		}
	}
	r, _ = store.Load(ctx, r.ID)
	if r.Phase != "waiting" {
		t.Fatal("cross-room mutation")
	}
	// Restore a moving eight-player match into a new Go owner, then recover after a long outage.
	previousSequence := r8.Players[0].FrameSequence
	previousDropEvent := decodedFrame(t, r8.Players[0].Frames[len(r8.Players[0].Frames)-1]).Events[0].EventID
	recoveredService := game.New(store, pool)
	recoveredService.Clock = service.Clock
	millis.Add(100)
	if e = recoveredService.Tick(ctx); e != nil {
		t.Fatal(e)
	}
	moving, _ := store.Load(ctx, r8.ID)
	if moving.Players[0].State.Ticks != 6 || moving.Players[0].State.Drops != 1 {
		t.Fatal("moving Go restart")
	}
	retainedEvent := false
	for _, frame := range moving.Players[0].Frames {
		frame = decodedFrame(t, frame)
		for _, event := range frame.Events {
			if event.EventID == previousDropEvent {
				retainedEvent = true
			}
		}
	}
	if moving.Players[0].FrameSequence <= previousSequence || !retainedEvent {
		t.Fatal("Go restart lost committed presentation identity")
	}
	millis.Add(100000)
	for i := 0; i < 100; i++ {
		if e = recoveredService.Tick(ctx); e != nil {
			t.Fatal(e)
		}
	}
	ended, _ := store.Load(ctx, r8.ID)
	if ended.Phase != "finished" {
		t.Fatal("recovery stopped after expired memberships were removed")
	}
	if e = game.CheckSchema(ctx, db); e != nil {
		t.Fatal("schema restore check", e)
	}
	t.Run("powerup-actions", func(t *testing.T) { testMySQLPowerUpLifecycle(t, db, pool) })
}
