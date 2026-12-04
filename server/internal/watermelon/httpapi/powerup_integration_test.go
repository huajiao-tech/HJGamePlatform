package httpapi

import (
	"billiards.local/server/internal/watermelon/game"
	"billiards.local/server/internal/watermelon/worker"
	"context"
	"database/sql"
	"encoding/json"
	"github.com/gorilla/websocket"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// This helper shares only the parent test's owned database/schema. It uses its
// own service, random HTTP port, identities, and clock, and is run sequentially
// after the parent's SQL failure trigger has been removed.
func testMySQLPowerUpLifecycle(t *testing.T, db *sql.DB, pool *worker.Pool) {
	ctx := context.Background()
	store := &game.SQLStore{DB: db}
	service := game.New(store, pool)
	var millis atomic.Int64
	millis.Store(time.Now().UnixMilli())
	service.Clock = func() time.Time { return time.UnixMilli(millis.Load()) }
	api := &Server{Game: service, Signer: Signer{Key: []byte("01234567890123456789012345678901")}}
	server := httptest.NewServer(api.Handler())
	defer server.Close()
	connect := func(user, room string) *peer {
		t.Helper()
		token, err := api.Signer.Issue(user, user)
		if err != nil {
			t.Fatal(err)
		}
		c, _, err := websocket.DefaultDialer.Dial(strings.Replace(server.URL, "http:", "ws:", 1)+"/watermelon/v1/ws", nil)
		if err != nil {
			t.Fatal(err)
		}
		p := &peer{c: c, t: t}
		t.Cleanup(func() { _ = c.Close() })
		id := p.send("auth", map[string]any{"token": token, "coreId": pool.CoreID(), "presentationVersion": 3, "roomId": room})
		p.until("authenticated", id)
		return p
	}
	expectError := func(p *peer, c game.Command, code string) {
		t.Helper()
		id := p.send("command", map[string]any{"command": c})
		_ = p.c.SetReadDeadline(time.Now().Add(10 * time.Second))
		for {
			var message struct {
				Type string          `json:"type"`
				ID   string          `json:"requestId"`
				Data json.RawMessage `json:"data"`
			}
			if err := p.c.ReadJSON(&message); err != nil {
				t.Fatal(err)
			}
			if message.ID != id {
				continue
			}
			var failure struct {
				Code string `json:"code"`
			}
			if message.Type != "error" || json.Unmarshal(message.Data, &failure) != nil || failure.Code != code {
				t.Fatalf("expected %s; got %s %s", code, message.Type, message.Data)
			}
			return
		}
	}
	a, b := connect("tools-owner", ""), connect("tools-other", "")
	receipt := a.command(game.Command{Kind: "create", OperationID: "create", Mode: "multiplayer"})
	r, err := store.Load(ctx, receipt.RoomID)
	if err != nil {
		t.Fatal(err)
	}
	b.command(game.Command{Kind: "join", OperationID: "join", Code: r.Code})
	yes := true
	for _, p := range []*peer{a, b} {
		p.command(game.Command{Kind: "ready", OperationID: "ready", RoomID: r.ID, MatchID: r.MatchID, Ready: &yes})
	}
	a.command(game.Command{Kind: "start", OperationID: "start", RoomID: r.ID, MatchID: r.MatchID})
	x := 200.0
	drop := game.Command{Kind: "drop", OperationID: "tools-drop", RoomID: r.ID, MatchID: r.MatchID, X: &x}
	a.command(drop)
	r, _ = store.Load(ctx, r.ID)
	lastDrop := r.Player("tools-owner").LastDrop
	fruitID := r.Player("tools-owner").State.Fruits[0].ID
	shake := game.Command{Kind: "shake", OperationID: "tools-shake-lost-ack", RoomID: r.ID, MatchID: r.MatchID}
	// Fail the real transaction after the candidate world has been written.
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER fail_powerup_receipt BEFORE INSERT ON watermelon_operations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected tool test failure'`); err != nil {
		t.Fatal(err)
	}
	defer db.ExecContext(ctx, "DROP TRIGGER IF EXISTS fail_powerup_receipt")
	before, _ := json.Marshal(r)
	expectError(a, shake, "temporarily_unavailable")
	r, _ = store.Load(ctx, r.ID)
	after, _ := json.Marshal(r)
	if string(before) != string(after) {
		t.Fatal("failed SQL shake committed state/counters/frames")
	}
	if _, err := store.Operation(ctx, "tools-owner", shake.OperationID); err != game.ErrNotFound {
		t.Fatal("failed SQL shake committed receipt", err)
	}
	if _, err := db.ExecContext(ctx, "DROP TRIGGER fail_powerup_receipt"); err != nil {
		t.Fatal(err)
	}
	// Commit but drop the ACK by closing the transport before reading it.
	a.send("command", map[string]any{"command": shake})
	var original *game.Operation
	for i := 0; i < 200; i++ {
		original, err = store.Operation(ctx, "tools-owner", shake.OperationID)
		if err == nil {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if err != nil {
		t.Fatal("shake did not commit", err)
	}
	r, _ = store.Load(ctx, r.ID)
	committed, _ := json.Marshal(r.Player("tools-owner"))
	a.c.Close()
	a = connect("tools-owner", r.ID)
	if replay := a.command(shake); *replay != original.Receipt {
		t.Fatal("lost tool ACK changed receipt")
	}
	r, _ = store.Load(ctx, r.ID)
	p := r.Player("tools-owner")
	// Attach changes only connection metadata. Its committed board, event IDs,
	// charges, and frame sequence must remain identical on replay.
	var beforePlayer game.Player
	_ = json.Unmarshal(committed, &beforePlayer)
	stateBefore, _ := json.Marshal(beforePlayer.State)
	stateAfter, _ := json.Marshal(p.State)
	framesBefore, _ := json.Marshal(beforePlayer.Frames)
	framesAfter, _ := json.Marshal(p.Frames)
	if string(stateBefore) != string(stateAfter) || string(framesBefore) != string(framesAfter) || p.FrameSequence != beforePlayer.FrameSequence || p.State.ShakeRemaining != 2 || p.LastDrop != lastDrop || p.LastDropOperationID != drop.OperationID {
		t.Fatal("replayed SQL shake duplicated charge/event or changed drop deadline")
	}
	last := decodedFrame(t, p.Frames[len(p.Frames)-1])
	if len(last.Events) != 1 || last.Events[0].Type != "shake" || last.Events[0].OperationID != shake.OperationID || last.Events[0].EventID == "" {
		t.Fatal("SQL shake event identity missing")
	}
	busy := game.Command{Kind: "remove_fruit", OperationID: "busy-remove", RoomID: r.ID, MatchID: r.MatchID, FruitID: &fruitID}
	expectError(a, busy, "shaking")
	busyDrop := drop
	busyDrop.OperationID = "busy-drop"
	expectError(a, busyDrop, "shaking")
	if _, err := store.Operation(ctx, "tools-owner", busy.OperationID); err != game.ErrNotFound {
		t.Fatal("busy target consumed operation", err)
	}
	// Another player receives only their own untouched charges and empty board.
	syncID := b.send("sync", map[string]any{})
	b.until("synced", syncID)
	if b.self == nil || b.self.Checkpoint == nil || b.self.ShakeRemaining != 3 || b.self.RemoveRemaining != 3 || b.self.Checkpoint.ShakeUntilTick != 0 || len(b.self.Checkpoint.Fruits) != 0 {
		t.Fatal("WS leaked another player's tools/checkpoint")
	}
	// Recreate the Go owner while shake remains active, without client state.
	restarted := game.New(store, pool)
	restarted.Clock = service.Clock
	_, own, err := restarted.View(ctx, "tools-owner", p.Session, r.ID)
	if err != nil || own.Checkpoint.ShakeUntilTick != 132 || own.Checkpoint.ShakeRemaining != 2 {
		t.Fatal("SQL active shake recovery failed", err)
	}
	millis.Add(2200)
	for i := 0; i < 3; i++ {
		if err := service.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	remove := busy
	remove.OperationID = "tools-remove"
	removeReceipt := a.command(remove)
	if retry := a.command(remove); *retry != *removeReceipt {
		t.Fatal("remove retry changed receipt")
	}
	r, _ = store.Load(ctx, r.ID)
	p = r.Player("tools-owner")
	if p.State.RemoveRemaining != 2 || p.State.PendingRemoval == nil || len(p.State.Fruits) != 1 || p.State.Score != 0 || p.LastDrop != lastDrop || p.LastDropOperationID != drop.OperationID {
		t.Fatal("SQL remove changed score/drop lease or consumed twice")
	}
	last = decodedFrame(t, p.Frames[len(p.Frames)-1])
	if len(last.Events) != 1 || last.Events[0].Type != "remove_start" || last.Events[0].OperationID != remove.OperationID || last.Events[0].ID == nil || *last.Events[0].ID != fruitID {
		t.Fatal("SQL remove event missing")
	}
	busyDrop.OperationID = "hammer-busy-drop"
	expectError(a, busyDrop, "removing")
	// A new Go owner reconstructs a pending hammer from MySQL, including its
	// original operation ID. Fail the impact commit after computation, then
	// retry from the same saved checkpoint without consuming another charge.
	restarted = game.New(store, pool)
	restarted.Clock = service.Clock
	_, own, err = restarted.View(ctx, "tools-owner", p.Session, r.ID)
	if err != nil || own.PendingRemoval == nil || own.PendingRemoval.OperationID != remove.OperationID {
		t.Fatal("pending hammer recovery lost intent", err)
	}
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER fail_hammer_impact BEFORE UPDATE ON watermelon_rooms FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected impact commit failure'`); err != nil {
		t.Fatal(err)
	}
	defer db.ExecContext(ctx, "DROP TRIGGER IF EXISTS fail_hammer_impact")
	before, _ = json.Marshal(p.State)
	millis.Add(800)
	if err := service.Tick(ctx); err == nil {
		t.Fatal("failed impact transaction acknowledged")
	}
	r, _ = store.Load(ctx, r.ID)
	after, _ = json.Marshal(r.Player("tools-owner").State)
	if string(before) != string(after) {
		t.Fatal("failed impact consumed pending target")
	}
	if _, err := db.ExecContext(ctx, "DROP TRIGGER fail_hammer_impact"); err != nil {
		t.Fatal(err)
	}
	if err := service.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	r, _ = store.Load(ctx, r.ID)
	p = r.Player("tools-owner")
	if p.State.PendingRemoval != nil || len(p.State.Fruits) != 0 || p.State.RemoveRemaining != 2 {
		t.Fatal("committed impact did not consume exactly one reservation")
	}
	impacts := 0
	for _, f := range p.Frames {
		f = decodedFrame(t, f)
		for _, e := range f.Events {
			if e.Type == "remove" {
				impacts++
				if e.OperationID != remove.OperationID {
					t.Fatal("SQL impact lost original operation identity")
				}
			}
		}
	}
	if impacts != 1 {
		t.Fatal("SQL impact duplicated or missing", impacts)
	}

	var count int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM watermelon_operations WHERE user_id=? AND operation_id IN (?,?)", "tools-owner", shake.OperationID, remove.OperationID).Scan(&count); err != nil || count != 2 {
		t.Fatal("tools receipts are not unique", count, err)
	}
	if err := game.CheckSchema(ctx, db); err != nil {
		t.Fatal("tool suite changed schema", err)
	}
}
