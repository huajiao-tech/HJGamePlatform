package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRuntimeIgnoresLegacyReleaseMetadata(t *testing.T) {
	store := &Store{Environment: "test"}
	for _, value := range []string{"", "historical-a", "historical-b"} {
		store.ReleaseID = value
		if _, err := store.Runtime(context.Background(), "test"); err != nil {
			t.Fatal("historical metadata selected runtime", err)
		}
	}
	if _, err := store.Runtime(context.Background(), "prod"); err != Upgrade {
		t.Fatal("environment boundary changed", err)
	}
}

func TestControlSQLLegacyReleaseMetadataDoesNotGateRegistration(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	f.store.ReleaseID = ""
	if err := f.store.Migrate(ctx, "test", "", "operator"); err != nil {
		t.Fatal("metadata required for schema command", err)
	}
	for i, value := range []string{"", "historical-app"} {
		a := f.apps["10000001"]
		a.ID = fmt.Sprintf("1000000%d", i+3)
		a.AppKey = ""
		a.ReleaseID = value
		registered, err := f.store.Register(ctx, a, "operator")
		if err != nil {
			t.Fatal("metadata required for registration", err)
		}
		loaded, err := f.store.GetApplication(ctx, "test", registered.ID)
		if err != nil || loaded.ReleaseID != value {
			t.Fatal("historical application document not readable", err)
		}
	}
	if _, err := f.db.Exec("UPDATE gp_applications SET document=JSON_REMOVE(CONVERT(document USING utf8mb4),'$.release_id') WHERE environment='test' AND app_id='10000001'"); err != nil {
		t.Fatal(err)
	}
	if _, err := f.store.Application(ctx, "test", "10000001"); err != nil {
		t.Fatal("missing historical JSON field blocked application", err)
	}
}

func TestControlSQLLegacyReleaseMetadataDoesNotGateSessions(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	loaded := f.load("10000001", "alice", "metadata-room")
	f.store.ReleaseID = "metadata-store"
	f.service.Release.ID = "metadata-service"
	if err := f.service.CheckConfiguration(); err != nil {
		t.Fatal("historical metadata blocked service assembly", err)
	}
	if _, err := f.store.Application(ctx, "test", "10000001"); err != nil {
		t.Fatal("historical metadata blocked application", err)
	}
	if _, err := f.db.Exec("UPDATE gp_sessions SET release_id=? WHERE session_id=?", "historical-column", loaded.ID); err != nil {
		t.Fatal(err)
	}
	v, err := f.service.Authenticate(ctx, loaded.ID, loaded.Ticket)
	if err != nil {
		t.Fatal("historical session metadata blocked authentication", err)
	}
	if _, err = f.store.sessionToken(ctx, v); err != nil {
		t.Fatal("historical SQL column filtered valid session token", err)
	}
	renewed, err := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
	if err != nil {
		t.Fatal("historical metadata blocked renewal", err)
	}
	if _, err = f.service.Authenticate(ctx, renewed.ID, renewed.Ticket); err != nil {
		t.Fatal("renewed session not usable", err)
	}
	f.load("10000001", "bob", "metadata-new-room")
}

func TestControlSQLLegacyReleaseMetadataDoesNotGateRoomControl(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	f.load("10000001", "alice", "metadata-room-control")
	f.store.ReleaseID = "metadata-store"
	f.service.Release.ID = "metadata-service"
	info, err := f.service.RoomInfo(ctx, "10000001", RoomControlRequest{GameID: "1001", RoomID: "metadata-room-control"})
	if err != nil || info.State != "open" {
		t.Fatal("historical metadata blocked room info", err)
	}
	closed, err := f.close("10000001", "metadata-room-control", "metadata-close")
	if err != nil || closed.State != "closed" {
		t.Fatal("historical metadata blocked room close", err)
	}
	again, err := f.close("10000001", "metadata-room-control", "metadata-close")
	if err != nil || again.OperationID != closed.OperationID {
		t.Fatal("room close lost idempotency", err)
	}
}

func TestControlSQLLegacyReleaseMetadataDoesNotGateCommit(t *testing.T) {
	for _, change := range []string{"active", "revoked", "expired", "stale-version", "wrong-room"} {
		t.Run(change, func(t *testing.T) {
			f := newControlFixture(t)
			ctx := context.Background()
			loaded := f.load("10000001", "alice", "metadata-commit")
			v := f.authenticated(loaded)
			actual := v.InternalRoom
			f.store.ReleaseID = "metadata-store"
			f.service.Release.ID = "metadata-service"
			var err error
			switch change {
			case "revoked":
				err = f.store.Revoke(ctx, loaded.ID, loaded.Ticket)
			case "expired":
				_, err = f.db.Exec("UPDATE gp_sessions SET expires_ms=? WHERE session_id=?", f.now().UnixMilli()-1, loaded.ID)
			case "stale-version":
				_, err = f.db.Exec("UPDATE gp_sessions SET version=version+1 WHERE session_id=?", loaded.ID)
			case "wrong-room":
				v.InternalRoom = "another-internal-room"
			}
			if err != nil {
				t.Fatal(err)
			}
			tx, err := f.db.BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			// Use the real owned room so the mismatched proof is tested as well.
			err = f.service.Validate(sessionContext(ctx, v), tx, actual)
			_ = tx.Rollback()
			want := error(nil)
			if change == "wrong-room" {
				want = RoomDenied
			} else if change != "active" {
				want = NeedsAuth
			}
			if err != want {
				t.Fatal("commit guard lost session protection", err)
			}
		})
	}
}

func TestControlSQLInitKeepsLegacyReleaseField(t *testing.T) {
	f := newControlFixture(t)
	f.store.ReleaseID = "metadata-store"
	q := f.request("10000001", "alice", "metadata-init")
	raw, err := json.Marshal(InitRequest{AppID: q.AppID, AppKey: q.AppKey,
		Environment: q.Environment, UID: q.UID, Platform: q.Platform, Package: q.Package, Versions: q.Versions})
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/v2/sdk/init", bytes.NewReader(raw)))
	var reply struct {
		Code int                        `json:"ret_code"`
		Data map[string]json.RawMessage `json:"data"`
	}
	if err = json.Unmarshal(recorder.Body.Bytes(), &reply); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusOK || reply.Code != 0 {
		t.Fatal("init rejected unchanged SDK request", recorder.Code, reply.Code)
	}
	var legacyValue string
	if err = json.Unmarshal(reply.Data["release_id"], &legacyValue); err != nil {
		t.Fatal(err)
	}
	if legacyValue != "control-test-v1" || len(reply.Data) != 5 {
		t.Fatal("legacy init contract changed")
	}
	var environment string
	if err = json.Unmarshal(reply.Data["environment"], &environment); err != nil || environment != f.service.Environment {
		t.Fatal("deployment environment missing from init response", err)
	}
	for _, key := range []string{"host_contract", "release_id", "sdk_version", "mg_info_list", "environment"} {
		if _, ok := reply.Data[key]; !ok {
			t.Fatal("missing init field", key)
		}
	}
}

func TestControlSQLDrainRevokesAllApplicationsWithoutReleasePairing(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	oldSessions := map[string]SessionResponse{}
	for _, app := range []string{"10000001", "10000002"} {
		oldSessions[app] = f.load(app, "alice", "drain-all")
	}
	f.store.ReleaseID = "metadata-store"
	f.service.Release.ID = "metadata-service"
	for _, app := range []string{"10000001", "10000002"} {
		if err := f.service.DrainApp(ctx, app, "operator"); err != nil {
			t.Fatal("historical metadata blocked drain", err)
		}
	}
	var remaining int
	if err := f.db.QueryRow("SELECT COUNT(*) FROM gp_sessions WHERE state<>'revoked'").Scan(&remaining); err != nil || remaining != 0 {
		t.Fatal("old sessions remain", err)
	}
	if err := f.db.QueryRow("SELECT COUNT(*) FROM gp_rooms WHERE state='open'").Scan(&remaining); err != nil || remaining != 0 {
		t.Fatal("open instances remain", err)
	}
	for _, app := range []string{"10000001", "10000002"} {
		if err := f.service.DrainApp(ctx, app, "operator"); err != nil {
			t.Fatal(err)
		}
		a, err := f.store.GetApplication(ctx, "test", app)
		if err != nil {
			t.Fatal(err)
		}
		if a.Enabled {
			t.Fatal("repeated drain reenabled application")
		}
		a.Enabled = true
		if err = f.store.UpdateApplication(ctx, a, "operator"); err != nil {
			t.Fatal(err)
		}
		old := oldSessions[app]
		if _, err = f.service.Authenticate(ctx, old.ID, old.Ticket); err == nil {
			t.Fatal("old session revived after reenable")
		}
		if _, err = f.service.Renew(ctx, old.ID, old.Ticket, "", false); err == nil {
			t.Fatal("old ticket renewed after reenable")
		}
		f.load(app, "bob", "after-drain")
	}
}
