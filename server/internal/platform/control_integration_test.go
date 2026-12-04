package platform

import (
	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/room"
	"bytes"
	"context"
	"encoding/json"
	"github.com/gorilla/websocket"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestControlSQLMigrationPreservesExistingGameAndExtensionObjects(t *testing.T) {
	db := controlDB(t)
	ctx := context.Background()
	if err := room.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	// An independently installed extension may share this MySQL schema.
	// Keep its fixture local to the test so a source archive is self-contained.
	for _, statement := range []string{
		"INSERT INTO billiards_rooms(room_id, revision) VALUES('migration-fixture', 17)",
		"CREATE TABLE extension_fixture(id INT PRIMARY KEY, revision INT NOT NULL)",
		"CREATE TRIGGER extension_fixture_revision BEFORE INSERT ON extension_fixture FOR EACH ROW SET NEW.revision = NEW.revision + 1",
		"CREATE PROCEDURE extension_fixture_read() SELECT revision FROM extension_fixture WHERE id=1",
		"INSERT INTO extension_fixture(id, revision) VALUES(1, 33)",
	} {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	beforeObjects := schemaObjectDigest(t, db)
	store := &Store{DB: db, Now: time.Now}
	execReviewed(t, db, "01-create-tables.sql")
	execReviewed(t, db, "02-register-billiards.sql")
	if game, err := store.Game(ctx, "20000001"); err != nil || game.Module != "billiards" || game.ID != "20000001" {
		t.Fatal("reviewed seed not readable", err)
	}
	var beforeTables int
	const tableCount = "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()"
	if err := db.QueryRowContext(ctx, tableCount).Scan(&beforeTables); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := store.Migrate(ctx, "test", "release-test", "test"); err != nil {
			t.Fatal(err)
		}
		if err := store.Validate(ctx); err != nil {
			t.Fatal(err)
		}
	}
	var tables, gameRevision, extensionRevision int
	if err := db.QueryRowContext(ctx, tableCount).Scan(&tables); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, "SELECT revision FROM billiards_rooms WHERE room_id='migration-fixture'").Scan(&gameRevision); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(ctx, "CALL extension_fixture_read()").Scan(&extensionRevision); err != nil {
		t.Fatal(err)
	}
	// The only added business table is gp_application_games.
	if tables != beforeTables+1 || gameRevision != 17 || extensionRevision != 34 || schemaObjectDigest(t, db) != beforeObjects {
		t.Fatalf("unexpected migration result: tables=%d (previous=%d) game revision=%d extension revision=%d", tables, beforeTables, gameRevision, extensionRevision)
	}
}
func TestControlSQLRejectsOldTargetSchemaBeforeWrites(t *testing.T) {
	db := controlDB(t)
	if _, e := db.Exec("CREATE TABLE gp_applications(environment VARBINARY(16) NOT NULL,app_id VARBINARY(64) NOT NULL,document BLOB NOT NULL,PRIMARY KEY(environment,app_id)) ENGINE=InnoDB"); e != nil {
		t.Fatal(e)
	}
	store := &Store{DB: db, Now: time.Now}
	if e := store.Migrate(context.Background(), "test", "release-test", "test"); e == nil {
		t.Fatal("incompatible schema accepted")
	}
	var n int
	if e := db.QueryRow("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()").Scan(&n); e != nil {
		t.Fatal(e)
	}
	if n != 1 {
		t.Fatal("migration wrote before validating existing targets")
	}
}
func TestControlSQLScopeRenewalRecoveryAndDestroy(t *testing.T) {
	f := newControlFixture(t)
	a := f.load("10000001", "用户/甲", "room/中文")
	b := f.load("10000002", "用户/甲", "room/中文")
	v := f.authenticated(a)
	other := f.authenticated(b)
	if v.Subject == other.Subject || v.InternalRoom == other.InternalRoom {
		t.Fatal("cross-app identity alias")
	}
	f.clock.Add(10000)
	next, e := f.service.Renew(context.Background(), a.ID, a.Ticket, "", false)
	if e != nil {
		t.Fatal(e)
	}
	if next.ID != a.ID || next.Ticket == a.Ticket {
		t.Fatal("session was replaced instead of rotated")
	}
	if _, e = f.service.Authenticate(context.Background(), a.ID, a.Ticket); e == nil {
		t.Fatal("old ticket accepted for game access")
	}
	recovered, e := f.service.Renew(context.Background(), a.ID, a.Ticket, "", false)
	if e != nil || recovered.Ticket != next.Ticket {
		t.Fatal("lost refresh response cannot recover")
	}
	if e = f.store.Revoke(context.Background(), next.ID, next.Ticket); e != nil {
		t.Fatal(e)
	}
	if _, e = f.service.Renew(context.Background(), next.ID, next.Ticket, f.request("10000001", "用户/甲", "room/中文").Code, true); e == nil {
		t.Fatal("new code resurrected revoked session")
	}
	f.authenticated(b)
	if _, e = f.close("10000001", "room/中文", "close-scope"); e != nil {
		t.Fatal(e)
	}
	f.authenticated(b)
}
func TestControlSQLRefreshUpdatesSSAndDenialFailsClosed(t *testing.T) {
	f := newControlFixture(t)
	f.tokenTTL.Store(50000)
	a := f.load("10000001", "alice", "room")
	f.clock.Add(10000)
	next, e := f.service.Renew(context.Background(), a.ID, a.Ticket, "", false)
	if e != nil {
		t.Fatal(e)
	}
	if f.updates.Load() != 1 {
		t.Fatal("near-expiry SS token not updated")
	}
	f.denied.Store(true)
	if _, e = f.service.Renew(context.Background(), next.ID, next.Ticket, "", false); e != RoomDenied {
		t.Fatal("room denial extended session")
	}
}
func TestControlSQLCloseBeforeCreationAndInFlightLoad(t *testing.T) {
	f := newControlFixture(t)
	q := f.request("10000001", "alice", "late-room")
	f.mu.Lock()
	f.blockCode = q.Code
	f.callbackStarted = make(chan struct{})
	f.callbackRelease = make(chan struct{})
	f.mu.Unlock()
	done := make(chan error, 1)
	go func() { _, e := f.service.Load(context.Background(), q); done <- e }()
	select {
	case <-f.callbackStarted:
	case <-time.After(time.Second):
		t.Fatal("load did not reach callback")
	}
	closed, e := f.close("10000001", "late-room", "close-before-load")
	if e != nil {
		t.Fatal(e)
	}
	close(f.callbackRelease)
	if e = <-done; e != RoomDenied {
		t.Fatalf("in-flight authorization reopened closed instance: %v", e)
	}
	again, e := f.close("10000001", "late-room", "close-before-load")
	if e != nil || again.OperationID != closed.OperationID {
		t.Fatal("close receipt unstable")
	}
	var n int
	if e = f.db.QueryRow("SELECT COUNT(*) FROM billiards_rooms").Scan(&n); e != nil {
		t.Fatal(e)
	}
	if n != 0 {
		t.Fatal("close created a game room")
	}
	// A genuinely fresh full authorization may start a generic application's new
	// lifecycle; the old authorization and receipt cannot authorize that lifecycle.
	f.mu.Lock()
	f.blockCode = ""
	f.mu.Unlock()
	next := f.load("10000001", "alice", "late-room")
	f.authenticated(next)
}
func TestControlSQLGameConfigurationFencesInFlightLoad(t *testing.T) {
	f := newControlFixture(t)
	q := f.request("10000001", "alice", "configuration-race")
	f.mu.Lock()
	f.blockCode = q.Code
	f.callbackStarted = make(chan struct{})
	f.callbackRelease = make(chan struct{})
	f.mu.Unlock()
	done := make(chan error, 1)
	go func() { _, e := f.service.Load(context.Background(), q); done <- e }()
	select {
	case <-f.callbackStarted:
	case <-time.After(time.Second):
		t.Fatal("callback not reached")
	}
	g, e := f.store.Game(context.Background(), "1001")
	if e != nil {
		t.Fatal(e)
	}
	g.Enabled = false
	if g, e = f.store.UpdateGame(context.Background(), g); e != nil {
		t.Fatal(e)
	}
	if repeated, err := f.store.RegisterGame(context.Background(), g); err != nil || repeated.Revision != g.Revision {
		t.Fatal("same binding registration after update lost idempotency")
	}
	close(f.callbackRelease)
	if e = <-done; e != GameDenied {
		t.Fatalf("old game authorization survived update: %v", e)
	}
}
func TestControlSQLSignedHTTPAndWSS(t *testing.T) {
	f := newControlFixture(t)
	a := f.apps["10000001"]
	body := []byte(`{"platform":"android"}`)
	req, _ := http.NewRequest("POST", f.server.URL+"/v2/server/mg_list", bytes.NewReader(body))
	key, _ := decodeSecret(a.CommunicationKey.SecretBase64)
	if e := Sign(req, body, "test", a.ID, "list-test", key, f.now()); e != nil {
		t.Fatal(e)
	}
	response, e := http.DefaultClient.Do(req)
	if e != nil {
		t.Fatal(e)
	}
	raw, _ := io.ReadAll(response.Body)
	response.Body.Close()
	var envelope Response
	if json.Unmarshal(raw, &envelope) != nil || envelope.Code != 0 {
		t.Fatal("signed catalog failed")
	}
	loaded := f.load("10000001", "alice", "socket-room")
	conn, _, e := websocket.DefaultDialer.Dial(strings.Replace(f.server.URL, "http", "ws", 1)+"/v2/ws", nil)
	if e != nil {
		t.Fatal(e)
	}
	defer conn.Close()
	if e = conn.WriteJSON(map[string]any{"type": "auth", "requestId": "auth-1", "hostContract": 2, "sessionId": loaded.ID, "token": loaded.Ticket}); e != nil {
		t.Fatal(e)
	}
	conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var authenticated map[string]any
	if e = conn.ReadJSON(&authenticated); e != nil || authenticated["type"] != "authenticated" {
		t.Fatal("WSS auth failed")
	}
	var state map[string]json.RawMessage
	if e = conn.ReadJSON(&state); e != nil || len(state["state"]) == 0 {
		t.Fatal("no initial state")
	}
	closed, e := f.close(a.ID, "socket-room", "close-socket")
	if e != nil || closed.State != "closed" {
		t.Fatal("close failed")
	}
	if _, e = f.service.Authenticate(context.Background(), loaded.ID, loaded.Ticket); e != RoomDenied {
		t.Fatal("closed session retains permission")
	}
	info, e := f.service.RoomInfo(context.Background(), a.ID, RoomControlRequest{GameID: "1001", RoomID: "socket-room"})
	if e != nil || info.OperationID != closed.OperationID {
		t.Fatal("close query lost stable result")
	}
}
func TestControlSQLRealBilliardsCloseFencesLateWorker(t *testing.T) {
	f := newControlFixture(t)
	f.computer.Computer = controlWorker(t)
	a := f.load("10000001", "alice", "billiards-room")
	b := f.load("10000001", "bob", "billiards-room")
	for _, step := range []struct {
		v    SessionResponse
		kind string
	}{{a, "join"}, {b, "join"}, {a, "ready"}, {b, "ready"}, {a, "start"}} {
		if e := f.command(step.v, step.kind, func(c *room.Command) {
			if step.kind == "ready" {
				yes := true
				c.Ready = &yes
			}
		}); e != nil {
			t.Fatalf("billiards %s: %v", step.kind, e)
		}
	}
	r := f.state(a)
	if r.Phase != room.Aiming || r.Seats[0] != "alice" || r.Seats[1] != "bob" {
		t.Fatal("business state projection failed")
	}
	f.computer.started = make(chan struct{})
	f.computer.release = make(chan struct{})
	f.computer.block.Store(true)
	done := make(chan error, 1)
	go func() {
		done <- f.command(a, "shot", func(c *room.Command) { c.Shot = &pb.Shot{Dx: 1, Dy: 0, Power: .5} })
	}()
	select {
	case <-f.computer.started:
	case <-time.After(5 * time.Second):
		t.Fatal("Worker did not reach commit boundary")
	}
	closed, e := f.close("10000001", "billiards-room", "close-worker-race")
	if e != nil {
		close(f.computer.release)
		t.Fatal(e)
	}
	close(f.computer.release)
	if e = <-done; e == nil {
		t.Fatal("late Worker result committed after close")
	}
	v := Session{}
	var document []byte
	if e = f.db.QueryRow("SELECT document FROM gp_sessions WHERE session_id=?", a.ID).Scan(&document); e != nil {
		t.Fatal(e)
	}
	json.Unmarshal(document, &v)
	if e = f.db.QueryRow("SELECT document FROM billiards_rooms WHERE room_id=?", v.InternalRoom).Scan(&document); e != nil {
		t.Fatal(e)
	}
	var actual room.Room
	json.Unmarshal(document, &actual)
	if !actual.Closed || actual.Phase != room.Waiting || len(closed.Cancelled) != 1 || closed.Cancelled[0] != r.MatchID {
		t.Fatal("business close failed")
	}
	if e = f.db.QueryRow("SELECT document FROM billiards_results WHERE room_id=? AND match_id=?", v.InternalRoom, r.MatchID).Scan(&document); e != nil {
		t.Fatal(e)
	}
	var result room.Result
	json.Unmarshal(document, &result)
	if result.Status != "cancelled" || result.Winner != "" {
		t.Fatal("cancelled game result not preserved")
	}
}

func TestControlSQLRestartExpiryAndDrain(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	loaded := f.load("10000001", "alice", "restart-room")
	same := &Store{DB: f.db, Now: f.now, Environment: "test", ReleaseID: f.store.ReleaseID}
	if _, e := same.Session(ctx, loaded.ID, loaded.Ticket, false); e != nil {
		t.Fatal("restart lost valid session")
	}
	changed := &Store{DB: f.db, Now: f.now, Environment: "test", ReleaseID: "different-release"}
	if _, e := changed.Session(ctx, loaded.ID, loaded.Ticket, false); e != nil {
		t.Fatal("historical metadata invalidated session", e)
	}
	f.clock.Add(31000)
	if _, e := same.Session(ctx, loaded.ID, loaded.Ticket, false); e != NeedsAuth {
		t.Fatal("expired game access accepted")
	}
	renewed, e := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
	if e != nil {
		t.Fatal("bounded HTTPS refresh recovery failed")
	}
	if e = f.service.DrainApp(ctx, "10000001", "operator"); e != nil {
		t.Fatal(e)
	}
	if _, e = f.service.Authenticate(ctx, renewed.ID, renewed.Ticket); e == nil {
		t.Fatal("drained session active")
	}
	info, e := f.service.RoomInfo(ctx, "10000001", RoomControlRequest{GameID: "1001", RoomID: "restart-room"})
	if e != nil || info.State != "closed" {
		t.Fatal("disabled app cannot inspect its closed room")
	}
	if e = f.service.DrainApp(ctx, "10000001", "operator"); e != nil {
		t.Fatal("repeat drain failed")
	}
}
func TestControlSQLRevocationAndTransportFailure(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	loaded := f.load("10000001", "alice", "transport-room")
	f.offline.Store(true)
	if _, e := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false); e != Upstream {
		t.Fatal("transport failure was not reported")
	}
	f.offline.Store(false)
	f.authenticated(loaded)
	a, e := f.store.GetApplication(ctx, "test", "10000001")
	if e != nil {
		t.Fatal(e)
	}
	a.TokenEncryptionKey = f.apps["10000002"].TokenEncryptionKey
	if e = f.store.UpdateApplication(ctx, a, "operator"); e != Conflict {
		t.Fatal("active ciphertext key replaced")
	}
	a = f.apps["10000001"]
	a.Enabled = false
	if e = f.store.UpdateApplication(ctx, a, "operator"); e != nil {
		t.Fatal(e)
	}
	if _, e = f.service.Authenticate(ctx, loaded.ID, loaded.Ticket); e == nil {
		t.Fatal("application update did not revoke session")
	}
}
func TestControlSQLCloseIdempotencyConflictAndHistoricalIdentity(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	loaded := f.load("10000001", "用户甲", "history-room")
	v := f.authenticated(loaded)
	first, e := f.close(v.AppID, v.RoomID, "stable-id")
	if e != nil {
		t.Fatal(e)
	}
	q := RoomControlRequest{GameID: "1001", RoomID: "another-room", Reason: "host_ended"}
	raw, _ := json.Marshal(q)
	if _, e = f.service.CloseRoom(ctx, v.AppID, "stable-id", raw, q); e != Conflict {
		t.Fatal("request ID accepted different body")
	}
	second, e := f.close(v.AppID, v.RoomID, "another-request")
	if e != nil || second.OperationID != first.OperationID || second.ClosedAt != first.ClosedAt {
		t.Fatal("repeated close invented a new fact")
	}
	f.clock.Add(3600000)
	users, e := f.store.ExternalUsers(ctx, v.Environment, v.AppID, v.Subject)
	if e != nil || users[v.Subject] != v.UID {
		t.Fatal("expired session lost historical identity")
	}
	if _, e = f.service.Renew(ctx, loaded.ID, loaded.Ticket, f.request(v.AppID, v.UID, v.RoomID).Code, true); e == nil {
		t.Fatal("expired closed session revived")
	}
}

func TestControlSQLConcurrentRefreshCAS(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	loaded := f.load("10000001", "alice", "refresh-race")
	original, e := f.store.Session(ctx, loaded.ID, loaded.Ticket, true)
	if e != nil {
		t.Fatal(e)
	}
	start := make(chan struct{})
	results := make(chan error, 8)
	for i := 0; i < 8; i++ {
		go func() {
			v := original
			<-start
			ticket, _ := RandomID("", 32)
			results <- f.store.RenewSession(ctx, &v, ticket)
		}()
	}
	close(start)
	successes := 0
	for i := 0; i < 8; i++ {
		e = <-results
		if e == nil {
			successes++
		} else if e != Conflict {
			t.Fatalf("unexpected concurrent refresh error: %v", e)
		}
	}
	var version int
	if e = f.db.QueryRow("SELECT version FROM gp_sessions WHERE session_id=?", loaded.ID).Scan(&version); e != nil {
		t.Fatal(e)
	}
	if successes != 1 || version != 2 {
		t.Fatalf("refresh CAS lost: successes=%d version=%d", successes, version)
	}
	recovered, e := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
	if e != nil || recovered.Ticket == loaded.Ticket {
		t.Fatal("concurrent winner cannot be recovered")
	}
	f.authenticated(recovered)
}

func TestControlSQLCloseRollbackIsAtomic(t *testing.T) {
	f := newControlFixture(t)
	loaded := f.load("10000001", "alice", "rollback-room")
	v := f.authenticated(loaded)
	var before []byte
	if e := f.db.QueryRow("SELECT document FROM billiards_rooms WHERE room_id=?", v.InternalRoom).Scan(&before); e != nil {
		t.Fatal(e)
	}
	if _, e := f.db.Exec("ALTER TABLE gp_rooms ADD CONSTRAINT reject_close CHECK(state<>'closed')"); e != nil {
		t.Fatal(e)
	}
	if _, e := f.close(v.AppID, v.RoomID, "rollback-close"); e == nil {
		t.Fatal("injected commit failure ignored")
	}
	var after []byte
	var receipts int
	if e := f.db.QueryRow("SELECT document FROM billiards_rooms WHERE room_id=?", v.InternalRoom).Scan(&after); e != nil {
		t.Fatal(e)
	}
	if e := f.db.QueryRow("SELECT COUNT(*) FROM gp_server_request_receipts").Scan(&receipts); e != nil {
		t.Fatal(e)
	}
	if !bytes.Equal(before, after) || receipts != 0 {
		t.Fatal("failed close partially persisted game or receipt")
	}
	f.authenticated(loaded)
	if _, e := f.db.Exec("ALTER TABLE gp_rooms DROP CHECK reject_close"); e != nil {
		t.Fatal(e)
	}
	if _, e := f.close(v.AppID, v.RoomID, "rollback-close"); e != nil {
		t.Fatal("retry after rollback failed")
	}
}

func TestControlSQLReadOnlyInfoAndOldReceiptNewLife(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	info, e := f.service.RoomInfo(ctx, "10000001", RoomControlRequest{GameID: "1001", RoomID: "absent"})
	if e != nil || info.State != "not_found" {
		t.Fatal("absent room query failed")
	}
	var count int
	if e = f.db.QueryRow("SELECT COUNT(*) FROM gp_rooms").Scan(&count); e != nil || count != 0 {
		t.Fatal("query wrote room state")
	}
	old := f.load("10000001", "alice", "repeat-room")
	first, e := f.close("10000001", "repeat-room", "old-close")
	if e != nil {
		t.Fatal(e)
	}
	fresh := f.load("10000001", "alice", "repeat-room")
	v := f.authenticated(fresh)
	replay, e := f.close("10000001", "repeat-room", "old-close")
	if e != nil || replay.OperationID != first.OperationID {
		t.Fatal("old receipt changed")
	}
	f.authenticated(fresh)
	if _, e = f.service.Authenticate(ctx, old.ID, old.Ticket); e == nil {
		t.Fatal("old life regained authorization")
	}
	if v.RoomGeneration != 1 {
		t.Fatal("fresh life failed to advance generation")
	}
}

func TestControlSQLApplicationUpdateRevokesWithoutReleasePairing(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	loaded := f.load("10000001", "alice", "release-room")
	newer := &Store{DB: f.db, Now: f.now, Environment: "test", ReleaseID: "control-test-v2"}
	app, e := f.store.GetApplication(ctx, "test", "10000001")
	if e != nil {
		t.Fatal(e)
	}
	app.ReleaseID = newer.ReleaseID
	if e = newer.UpdateApplication(ctx, app, "operator"); e != nil {
		t.Fatal("historical metadata required a closed room", e)
	}
	if e = newer.UpdateApplication(ctx, app, "operator"); e != Conflict {
		t.Fatal("application update lost revision CAS", e)
	}
	if _, e = f.store.Application(ctx, "test", app.ID); e != nil {
		t.Fatal("metadata selected a different process", e)
	}
	if _, e = newer.Session(ctx, loaded.ID, loaded.Ticket, false); e != NeedsAuth {
		t.Fatal("application update failed to revoke old session", e)
	}
	if _, e = f.service.Load(ctx, f.request(app.ID, "alice", "new-room")); e != nil {
		t.Fatal("metadata blocked new session", e)
	}
	if _, e = f.close(app.ID, "release-room", "metadata-close"); e != nil {
		t.Fatal("metadata blocked existing room close", e)
	}
}

func TestControlSQLRemoteInvalidationAndCredentialBoundary(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	loaded := f.load("10000001", "alice", "cached-room")
	v := f.authenticated(loaded)
	if v.Token != "" || len(v.EncryptedTicket) != 0 {
		t.Fatal("game authentication contains private credential")
	}
	proof := sessionContext(ctx, v).Value(sessionProofKey{}).(Session)
	if proof.Token != "" || proof.TicketHash != "" || proof.PreviousTicketHash != "" {
		t.Fatal("module context retained credential")
	}
	// A separate Store models another process; no local cache generations change.
	remoteStore := &Store{DB: f.db, Now: f.now, Environment: "test", ReleaseID: f.store.ReleaseID}
	remoteService := *f.service
	remoteService.Store = remoteStore
	idle := newIdleChecks(&remoteService)
	if _, e := idle.authenticate(ctx, loaded.ID, loaded.Ticket); e != nil {
		t.Fatal(e)
	}
	if _, e := f.close(v.AppID, v.RoomID, "invalidate-cache"); e != nil {
		t.Fatal(e)
	}
	deadline := time.Now().Add(idleTTL + 500*time.Millisecond)
	for {
		_, e := idle.authenticate(ctx, loaded.ID, loaded.Ticket)
		if e != nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("remote close exceeded bounded cache invalidation")
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestControlSQLConcurrentFirstLoad(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	type outcome struct {
		v SessionResponse
		e error
	}
	start := make(chan struct{})
	done := make(chan outcome, 4)
	for i := 0; i < 4; i++ {
		go func() {
			<-start
			v, e := f.service.Load(ctx, f.request("10000001", "alice", "shared-room"))
			done <- outcome{v, e}
		}()
	}
	close(start)
	internal := ""
	for i := 0; i < 4; i++ {
		r := <-done
		if r.e != nil {
			t.Fatal(r.e)
		}
		v := f.authenticated(r.v)
		if internal != "" && internal != v.InternalRoom {
			t.Fatal("concurrent load split room mapping")
		}
		internal = v.InternalRoom
	}
	var rooms, sessions int
	if e := f.db.QueryRow("SELECT COUNT(*) FROM billiards_rooms").Scan(&rooms); e != nil {
		t.Fatal(e)
	}
	if e := f.db.QueryRow("SELECT COUNT(*) FROM gp_sessions").Scan(&sessions); e != nil {
		t.Fatal(e)
	}
	if rooms != 1 || sessions != 4 {
		t.Fatal("concurrent initialization did not converge")
	}
}

func TestControlSQLCloseFencesInFlightRefresh(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	q := f.request("10000001", "alice", "renew-close-room")
	loaded, e := f.service.Load(ctx, q)
	if e != nil {
		t.Fatal(e)
	}
	f.mu.Lock()
	f.blockCode = q.Code
	f.blockPath = "/authorize"
	f.callbackStarted = make(chan struct{})
	f.callbackRelease = make(chan struct{})
	f.mu.Unlock()
	done := make(chan error, 1)
	go func() { _, e := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false); done <- e }()
	select {
	case <-f.callbackStarted:
	case <-time.After(time.Second):
		t.Fatal("refresh callback not reached")
	}
	if _, e = f.close(q.AppID, q.RoomID, "close-during-refresh"); e != nil {
		t.Fatal(e)
	}
	close(f.callbackRelease)
	if e = <-done; e != RoomDenied {
		t.Fatalf("refresh survived close: %v", e)
	}
	var version int
	if e = f.db.QueryRow("SELECT version FROM gp_sessions WHERE session_id=?", loaded.ID).Scan(&version); e != nil || version != 1 {
		t.Fatal("closed refresh changed session")
	}
}
