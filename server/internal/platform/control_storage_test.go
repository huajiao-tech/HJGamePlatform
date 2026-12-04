package platform

import (
	"billiards.local/server/internal/gamecontract"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// Execute reviewed SQL only in the controlDB-owned fixture. USE/connection
// settings are omitted so the delivery database name cannot escape its scope.
func reviewedStatements(t *testing.T, name string) []string {
	t.Helper()
	raw, e := os.ReadFile(filepath.Join("../../db/game-control", name))
	if e != nil {
		t.Fatal(e)
	}
	var lines []string
	for _, line := range strings.Split(string(raw), "\n") {
		if !strings.HasPrefix(strings.TrimSpace(line), "--") {
			lines = append(lines, line)
		}
	}
	var statements []string
	for _, q := range strings.Split(strings.Join(lines, "\n"), ";") {
		q = strings.TrimSpace(q)
		if q != "" && !strings.HasPrefix(q, "USE ") && !strings.HasPrefix(q, "SET NAMES ") {
			statements = append(statements, q)
		}
	}
	return statements
}
func execReviewed(t *testing.T, db *sql.DB, name string) {
	t.Helper()
	for _, q := range reviewedStatements(t, name) {
		if _, e := db.Exec(q); e != nil {
			t.Fatal(name, e)
		}
	}
}
func TestControlSQLReservedIDsRequireModuleBinding(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	for i := 0; i < 3; i++ {
		external := fmt.Sprintf("reserved-%d", i)
		scope := Scope{Environment: "test", AppID: "10000001", GameID: "1001", RoomID: external}
		tx, e := f.db.BeginTx(ctx, nil)
		if e != nil {
			t.Fatal(e)
		}
		l, e := f.store.lockLifecycle(ctx, tx, scope)
		if e != nil {
			tx.Rollback()
			t.Fatal(e)
		}
		if !l.Exists || l.bound() || l.Internal != roomKey(scope, 0) {
			tx.Rollback()
			t.Fatal("reservation grants business binding")
		}
		if e = tx.Commit(); e != nil {
			t.Fatal(e)
		}
		tx, e = f.db.BeginTx(ctx, nil)
		if e != nil {
			t.Fatal(e)
		}
		if e = f.service.Lock(ctx, tx, l.Internal); e != RoomDenied {
			tx.Rollback()
			t.Fatal("reserved ID authorized a game write", e)
		}
		tx.Rollback()
		info, e := f.service.RoomInfo(ctx, scope.AppID, RoomControlRequest{GameID: scope.GameID, RoomID: external})
		if e != nil || info.State != "not_found" {
			t.Fatal("reservation reported a game", e)
		}
		closed, e := f.close(scope.AppID, external, fmt.Sprintf("close-reserved-%d", i))
		if e != nil || closed.State != "closed" {
			t.Fatal(e)
		}
	}
	var rooms int
	if e := f.db.QueryRow("SELECT COUNT(*) FROM billiards_rooms").Scan(&rooms); e != nil || rooms != 0 {
		t.Fatal("reservation/closure created a billiards room")
	}
	loaded := f.load("10000001", "alice", "reserved-0")
	v := f.authenticated(loaded)
	if v.RoomGeneration != 1 || v.InternalRoom == roomKey(v.Scope, 0) {
		t.Fatal("fresh load reused old reservation")
	}
	// A unique-ID conflict in another scope must not turn a missing scope into
	// an apparently locked lifecycle via ON DUPLICATE KEY UPDATE.
	target := Scope{Environment: "test", AppID: "10000001", GameID: "1001", RoomID: "collision-target"}
	if _, e := f.db.Exec("INSERT INTO gp_rooms(environment,app_id,mg_id,room_id,internal_id,generation,state,closed_response,updated_ms) VALUES('test','10000001','1001','corrupt-other',?,0,'open','',0)", roomKey(target, 0)); e != nil {
		t.Fatal(e)
	}
	tx, e := f.db.BeginTx(ctx, nil)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = f.store.lockLifecycle(ctx, tx, target); e != Upstream {
		tx.Rollback()
		t.Fatal("conflicting scope appeared locked", e)
	}
	tx.Rollback()
	t.Run("concurrent-existing-room-locks", func(t *testing.T) {
		var scopes []Scope
		for i := 0; i < 8; i++ {
			scope := Scope{Environment: "test", AppID: "10000001", GameID: "1001", RoomID: fmt.Sprintf("hot-room-%d", i)}
			tx, err := f.db.BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.store.lockLifecycle(ctx, tx, scope); err != nil {
				tx.Rollback()
				t.Fatal(err)
			}
			if err = tx.Commit(); err != nil {
				t.Fatal(err)
			}
			scopes = append(scopes, scope)
		}
		start := make(chan struct{})
		failures := make(chan error, len(scopes))
		var group sync.WaitGroup
		for _, scope := range scopes {
			group.Go(func() {
				<-start
				for i := 0; i < 30; i++ {
					tx, err := f.db.BeginTx(ctx, nil)
					if err != nil {
						failures <- err
						return
					}
					for range 2 {
						if _, err = f.store.lockLifecycle(ctx, tx, scope); err != nil {
							break
						}
					}
					if err != nil {
						tx.Rollback()
						failures <- err
						return
					}
					if err = tx.Commit(); err != nil {
						failures <- err
						return
					}
				}
			})
		}
		close(start)
		group.Wait()
		close(failures)
		for err := range failures {
			t.Error("existing-room lifecycle lock failed", err)
		}
	})

}

func TestControlSQLStorageBoundsAndRollback(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	loaded := f.load("10000001", "alice", "size-room")
	v := f.authenticated(loaded)
	original, e := f.store.GetApplication(ctx, "test", v.AppID)
	if e != nil {
		t.Fatal(e)
	}
	oversized := original
	oversized.Packages = map[Platform][]string{"android": {strings.Repeat("x", catalogStorageLimit)}}
	if e = f.store.UpdateApplication(ctx, oversized, "size-check"); e != Invalid {
		t.Fatal("oversized application not rejected", e)
	}
	after, e := f.store.GetApplication(ctx, "test", v.AppID)
	if e != nil || after.Revision != original.Revision {
		t.Fatal("failed app update changed revision", e)
	}
	f.authenticated(loaded)
	oversized.ID = "10000003"
	if _, e = f.store.Register(ctx, oversized, "size-check"); e != Invalid {
		t.Fatal("oversized registration accepted", e)
	}
	game, e := f.store.Game(ctx, "1001")
	if e != nil {
		t.Fatal(e)
	}
	game.Capabilities = []string{strings.Repeat("x", catalogStorageLimit)}
	if _, e = f.store.UpdateGame(ctx, game); e != Invalid {
		t.Fatal("oversized game update accepted", e)
	}
	game.ID = "1003"
	game.Key = "large-test"
	if _, e = f.store.RegisterGame(ctx, game); e != Invalid {
		t.Fatal("oversized game registration accepted", e)
	}
	// Direct store entry exercises limits even if a caller bypasses HTTP bounds.
	v, e = f.store.Session(ctx, loaded.ID, loaded.Ticket, false)
	if e != nil {
		t.Fatal(e)
	}
	before := v.Version
	huge := v
	huge.ClientID = strings.Repeat("x", sessionStorageLimit)
	if e = f.store.RenewSession(ctx, &huge, "new-ticket"); e != Invalid {
		t.Fatal("oversized session document accepted", e)
	}
	huge = v
	huge.Token = strings.Repeat("x", tokenStorageLimit)
	if e = f.store.RenewSession(ctx, &huge, "new-ticket"); e != Invalid {
		t.Fatal("oversized token accepted", e)
	}
	huge = v
	huge.ID = "oversized-create"
	huge.Token = strings.Repeat("x", tokenStorageLimit)
	if e = f.store.CreateSession(ctx, &huge, "other-ticket"); e != Invalid {
		t.Fatal("oversized session creation accepted", e)
	}
	current, e := f.store.Session(ctx, loaded.ID, loaded.Ticket, false)
	if e != nil || current.Version != before {
		t.Fatal("failed renewal changed live ticket", e)
	}
	if _, e = f.db.Exec("UPDATE gp_sessions SET encrypted_token='' WHERE session_id=?", loaded.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = f.store.Session(ctx, loaded.ID, loaded.Ticket, false); e != Upstream {
		t.Fatal("empty ciphertext accepted", e)
	}
	if _, e = f.db.Exec("UPDATE gp_sessions SET document='' WHERE session_id=?", loaded.ID); e != nil {
		t.Fatal(e)
	}
	if e = f.store.Revoke(ctx, loaded.ID, loaded.Ticket); e != Upstream {
		t.Fatal("destroy accepted malformed persisted document", e)
	}
	if _, e = f.db.Exec("UPDATE gp_games SET document='' WHERE mg_id=1001"); e != nil {
		t.Fatal(e)
	}
	if _, e = f.store.Game(ctx, "1001"); e != Upstream {
		t.Fatal("empty game document accepted", e)
	}
	if _, e = f.db.Exec("UPDATE gp_applications SET document='' WHERE environment='test' AND app_id='10000001'"); e != nil {
		t.Fatal(e)
	}
	if _, e = f.store.GetApplication(ctx, "test", "10000001"); e != Upstream {
		t.Fatal("default empty document accepted", e)
	}
}

func seedManualRelease(t *testing.T, f *controlFixture, enabled bool) {
	t.Helper()
	f.store.ReleaseID = "local-v2-1"
	f.service.Release.ID = "local-v2-1"
	for id, a := range f.apps {
		a.ReleaseID = "local-v2-1"
		if id == "10000001" {
			a.Enabled = enabled
		}
		raw, e := json.Marshal(a)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = f.db.Exec("UPDATE gp_applications SET document=? WHERE environment='test' AND app_id=?", raw, id); e != nil {
			t.Fatal(e)
		}
	}
}
func assertManualState(t *testing.T, f *controlFixture, revision uint64, enabled bool) {
	t.Helper()
	a, e := f.store.GetApplication(context.Background(), "test", "10000001")
	if e != nil || a.Revision != revision || a.Enabled != enabled {
		t.Fatal("manual SQL state mismatch", e)
	}
}
func TestControlSQLSchemaRejectsWeakBusinessKeys(t *testing.T) {
	f := newControlFixture(t)
	for _, item := range []struct{ table, index, columns string }{
		{"gp_applications", "uniq_application", "environment,app_id"}, {"gp_rooms", "uniq_room_scope", "environment,app_id,mg_id,room_id"}, {"gp_rooms", "uniq_internal", "internal_id"}, {"gp_sessions", "uniq_session_id", "session_id"}, {"gp_nonces", "uniq_nonce", "environment,app_id,direction,nonce"}, {"gp_server_request_receipts", "uniq_server_request", "environment,app_id,path,request_id"},
	} {
		if _, e := f.db.Exec("ALTER TABLE " + item.table + " DROP INDEX " + item.index); e != nil {
			t.Fatal(e)
		}
		if e := f.store.Validate(context.Background()); e == nil {
			t.Fatal("missing business uniqueness accepted", item.index)
		}
		if _, e := f.db.Exec("ALTER TABLE " + item.table + " ADD UNIQUE KEY " + item.index + "(" + item.columns + ")"); e != nil {
			t.Fatal(e)
		}
	}
	if e := f.store.Validate(context.Background()); e != nil {
		t.Fatal(e)
	}
}

// Oversized module output must roll back its own business mutation as well as
// control state/receipt. It must not become a successful truncated close.
type oversizedCloseModule struct{ *counterModule }

func (m *oversizedCloseModule) CloseRoom(ctx context.Context, tx *sql.Tx, r gamecontract.RoomRef) ([]string, error) {
	if _, e := m.counterModule.CloseRoom(ctx, tx, r); e != nil {
		return nil, e
	}
	ids := make([]string, responseStorageLimit/160+1)
	for i := range ids {
		ids[i] = fmt.Sprintf("%04d", i) + strings.Repeat("x", 156)
	}
	return ids, nil
}
func TestControlSQLCloseStorageOverflowRollsBack(t *testing.T) {
	f := newControlFixture(t)
	if _, e := f.db.Exec("CREATE TABLE control_test_counter(room_id VARBINARY(64) PRIMARY KEY,revision BIGINT NOT NULL,value INT NOT NULL,closed BOOLEAN NOT NULL) ENGINE=InnoDB"); e != nil {
		t.Fatal(e)
	}
	module := &oversizedCloseModule{&counterModule{f.db, f.service}}
	f.service.Modules[module.Name()] = module
	scope := Scope{Environment: "test", AppID: "10000001", GameID: "1001", RoomID: "oversized-close"}
	tx, e := f.db.BeginTx(context.Background(), nil)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = f.store.lockLifecycle(context.Background(), tx, scope); e != nil {
		t.Fatal(e)
	}
	internal := roomKey(scope, 0)
	if _, e = tx.Exec("UPDATE gp_rooms SET module=? WHERE internal_id=?", module.Name(), internal); e != nil {
		t.Fatal(e)
	}
	if _, e = tx.Exec("INSERT INTO control_test_counter VALUES(?,1,0,0)", internal); e != nil {
		t.Fatal(e)
	}
	if e = tx.Commit(); e != nil {
		t.Fatal(e)
	}
	if _, e = f.close(scope.AppID, scope.RoomID, "oversized-close-id"); e != Invalid {
		t.Fatal("oversized close did not fail", e)
	}
	var closed bool
	var receipts int
	if e = f.db.QueryRow("SELECT closed FROM control_test_counter WHERE room_id=?", internal).Scan(&closed); e != nil || closed {
		t.Fatal("business close escaped rollback", e)
	}
	if e = f.db.QueryRow("SELECT COUNT(*) FROM gp_server_request_receipts").Scan(&receipts); e != nil || receipts != 0 {
		t.Fatal("failed close receipt persisted", e)
	}
	l, e := readLifecycle(context.Background(), f.db, scope, false)
	if e != nil || l.State != "open" || !bytes.Equal(l.Closed, []byte{}) {
		t.Fatal("control close escaped rollback", e)
	}
}

func schemaObjectDigest(t *testing.T, db *sql.DB) string {
	t.Helper()
	var lines []string
	for _, q := range []string{
		"SELECT ROUTINE_NAME,ROUTINE_DEFINITION FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=DATABASE() ORDER BY ROUTINE_NAME",
		"SELECT TRIGGER_NAME,ACTION_STATEMENT FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() ORDER BY TRIGGER_NAME",
	} {
		rows, e := db.Query(q)
		if e != nil {
			t.Fatal(e)
		}
		for rows.Next() {
			var name, definition string
			if e = rows.Scan(&name, &definition); e != nil {
				rows.Close()
				t.Fatal(e)
			}
			lines = append(lines, name+":"+definition)
		}
		if e = rows.Err(); e != nil {
			rows.Close()
			t.Fatal(e)
		}
		rows.Close()
	}
	if len(lines) != 2 {
		t.Fatal("extension routine/trigger fixture incomplete")
	}
	return Digest([]byte(strings.Join(lines, "\n")))
}
