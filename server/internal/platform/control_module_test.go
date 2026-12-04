package platform

import (
	"billiards.local/server/internal/gamecontract"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"testing"
)

// This is a test-only independent game: no seats, billiards state, physics or
// Worker. Its own SQL and module seam exercise real control routing/closure.
type counterModule struct {
	db    *sql.DB
	guard gamecontract.CommitGuard
}

func (*counterModule) Descriptor() gamecontract.Descriptor {
	return gamecontract.Descriptor{Name: "counter-test", Version: "1", Platforms: []string{"android"}}
}
func (*counterModule) Name() string { return "counter-test" }
func (m *counterModule) Ensure(ctx context.Context, v gamecontract.Access, _ uint64) error {
	tx, e := m.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if e = m.guard.Lock(ctx, tx, v.InternalRoom); e != nil {
		return e
	}
	if e = m.guard.Validate(ctx, tx, v.InternalRoom); e != nil {
		return e
	}
	if _, e = tx.ExecContext(ctx, "INSERT INTO control_test_counter(room_id,revision,value,closed) VALUES(?,1,0,0) ON DUPLICATE KEY UPDATE revision=revision", v.InternalRoom); e != nil {
		return e
	}
	return tx.Commit()
}
func (m *counterModule) Hint(ctx context.Context, v gamecontract.Access) (gamecontract.Meta, error) {
	revision, e := m.Revision(ctx, gamecontract.RoomRef{InternalRoom: v.InternalRoom})
	return gamecontract.Meta{Revision: revision, Mode: json.RawMessage(`{"protocol":"counter-test"}`)}, e
}
func (m *counterModule) Revision(ctx context.Context, r gamecontract.RoomRef) (uint64, error) {
	var n uint64
	e := m.db.QueryRowContext(ctx, "SELECT revision FROM control_test_counter WHERE room_id=?", r.InternalRoom).Scan(&n)
	return n, e
}
func (m *counterModule) Snapshot(ctx context.Context, v gamecontract.Access) (gamecontract.Snapshot, error) {
	var revision uint64
	var n int
	var closed bool
	e := m.db.QueryRowContext(ctx, "SELECT revision,value,closed FROM control_test_counter WHERE room_id=?", v.InternalRoom).Scan(&revision, &n, &closed)
	if e != nil {
		return gamecontract.Snapshot{}, e
	}
	raw, e := json.Marshal(map[string]any{"id": v.RoomID, "value": n, "closed": closed})
	return gamecontract.Snapshot{Meta: gamecontract.Meta{Revision: revision}, State: raw}, e
}
func (m *counterModule) Execute(ctx context.Context, v gamecontract.Access, c gamecontract.Command) (json.RawMessage, error) {
	var q struct {
		Room  string `json:"roomId"`
		Kind  string `json:"kind"`
		Delta int    `json:"delta"`
	}
	if Decode(c.Raw, &q) != nil || q.Room != v.RoomID || q.Kind != "increment" || q.Delta < 1 || q.Delta > 10 {
		return nil, Invalid
	}
	tx, e := m.db.BeginTx(ctx, nil)
	if e != nil {
		return nil, e
	}
	defer tx.Rollback()
	if e = m.guard.Lock(ctx, tx, v.InternalRoom); e != nil {
		return nil, e
	}
	if e = m.guard.Validate(ctx, tx, v.InternalRoom); e != nil {
		return nil, e
	}
	if _, e = tx.ExecContext(ctx, "UPDATE control_test_counter SET value=value+?,revision=revision+1 WHERE room_id=? AND closed=0", q.Delta, v.InternalRoom); e != nil {
		return nil, e
	}
	if e = tx.Commit(); e != nil {
		return nil, e
	}
	return json.RawMessage(`{"accepted":true}`), nil
}
func (m *counterModule) CloseRoom(ctx context.Context, tx *sql.Tx, r gamecontract.RoomRef) ([]string, error) {
	if e := m.guard.Validate(ctx, tx, r.InternalRoom); e != nil {
		return nil, e
	}
	_, e := tx.ExecContext(ctx, "UPDATE control_test_counter SET closed=1,revision=revision+1 WHERE room_id=? AND closed=0", r.InternalRoom)
	return []string{}, e
}
func TestControlSQLIndependentModuleAndGameScope(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	if _, e := f.db.Exec("CREATE TABLE control_test_counter(room_id VARBINARY(64) PRIMARY KEY,revision BIGINT NOT NULL,value INT NOT NULL,closed BOOLEAN NOT NULL) ENGINE=InnoDB"); e != nil {
		t.Fatal(e)
	}
	module := &counterModule{f.db, f.service}
	f.service.Modules[module.Name()] = module
	game := Game{ID: "1002", Name: "Counter test", Module: module.Name(), ModuleVersion: "1", Platforms: []Platform{"android"}}
	if _, e := f.store.RegisterGame(ctx, RegisteredGame{Game: game, Key: "counter-test", ContentGameID: "counter-test", Enabled: true}); e != nil {
		t.Fatal(e)
	}
	a := f.apps["10000001"]
	f.grant(a.ID, "1002", "android")
	a.Games = append(a.Games, "1002")
	policy := f.service.Release.SDKReleases["android"]["0.2.0"]
	policy.Games = append(policy.Games, "1002")
	f.service.Release.SDKReleases["android"]["0.2.0"] = policy
	if e := f.store.UpdateApplication(ctx, a, "fixture"); e != nil {
		t.Fatal(e)
	}
	original := f.load(a.ID, "alice", "same-external-room")
	billiardsAccess := f.authenticated(original)
	q := f.request(a.ID, "alice", "same-external-room")
	q.GameID = "1002"
	scope := Scope{Environment: q.Environment, AppID: q.AppID, GameID: q.GameID, RoomID: q.RoomID, UID: q.UID}
	raw, _ := json.Marshal(scope)
	q.Code = base64.RawURLEncoding.EncodeToString(raw)
	loaded, e := f.service.Load(ctx, q)
	if e != nil {
		t.Fatal(e)
	}
	v := f.authenticated(loaded)
	if v.Subject != billiardsAccess.Subject || v.InternalRoom == billiardsAccess.InternalRoom {
		t.Fatal("actor/game-room namespace incorrect")
	}
	var command gamecontract.Command
	json.Unmarshal([]byte(fmt.Sprintf(`{"roomId":%q,"kind":"increment","delta":3}`, q.RoomID)), &command)
	if _, e = f.service.Command(ctx, v, command); e != nil {
		t.Fatal(e)
	}
	state, e := f.handler.externalState(ctx, v)
	if e != nil {
		t.Fatal(e)
	}
	var payload map[string]any
	json.Unmarshal(state.State, &payload)
	if payload["value"] != float64(3) || payload["id"] != q.RoomID || payload["seats"] != nil {
		t.Fatal("control assumes billiards snapshot")
	}
	closeRequest := RoomControlRequest{GameID: q.GameID, RoomID: q.RoomID, Reason: "host_ended"}
	raw, _ = json.Marshal(closeRequest)
	if _, e = f.service.CloseRoom(ctx, a.ID, "counter-close", raw, closeRequest); e != nil {
		t.Fatal(e)
	}
	f.authenticated(original)
	var closed bool
	if e = f.db.QueryRow("SELECT closed FROM control_test_counter WHERE room_id=?", v.InternalRoom).Scan(&closed); e != nil || !closed {
		t.Fatal("independent business close not committed")
	}
}
