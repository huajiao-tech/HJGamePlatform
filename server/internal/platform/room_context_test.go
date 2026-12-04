package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestRoomContextCanonicalAndStrict(t *testing.T) {
	a, err := canonicalRoomContext(json.RawMessage(` {"schema":1,"initial_owner_user_id":"开启者"} `))
	if err != nil {
		t.Fatal(err)
	}
	b, err := canonicalRoomContext(json.RawMessage(`{"initial_owner_user_id":"开启者","schema":1}`))
	if err != nil || !bytes.Equal(a, b) {
		t.Fatal("equivalent callback contexts differ", err)
	}
	for _, raw := range []string{`null`, `[]`, `"owner"`, `{"schema":1,"schema":2}`, `{}`, `{"x":"` + strings.Repeat("x", 4096) + `"}`} {
		if _, err := canonicalRoomContext(json.RawMessage(raw)); err == nil {
			t.Fatalf("accepted invalid context %q", raw[:min(len(raw), 80)])
		}
	}
	if value, err := canonicalRoomContext(nil); err != nil || len(value) != 0 {
		t.Fatal("legacy callback without context rejected", err)
	}
}

func TestControlSQLRoomContextImmutableAcrossUsersAndRenewal(t *testing.T) {
	f := newControlFixture(t)
	f.roomContext.Store(json.RawMessage(`{"schema":1,"initial_owner_user_id":"alice"}`))
	first := f.load("10000001", "bob", "trusted-owner")
	v := f.authenticated(first)
	if !bytes.Contains(v.access().RoomContext, []byte(`"alice"`)) {
		t.Fatal("module did not receive trusted owner context")
	}
	f.roomContext.Store(json.RawMessage(`{"initial_owner_user_id":"alice","schema":1}`))
	second := f.load("10000001", "alice", "trusted-owner")
	if !bytes.Equal(f.authenticated(second).RoomContext, v.RoomContext) {
		t.Fatal("second user's context changed initialization")
	}
	f.roomContext.Store(json.RawMessage(`{"schema":1,"initial_owner_user_id":"bob"}`))
	if _, err := f.service.Load(context.Background(), f.request("10000001", "eve", "trusted-owner")); err != Conflict {
		t.Fatal("conflicting owner accepted for same room", err)
	}
	if _, err := f.service.Renew(context.Background(), first.ID, first.Ticket, "", false); err != Conflict {
		t.Fatal("renewal replaced original room context", err)
	}
	if _, err := f.service.Authenticate(context.Background(), first.ID, first.Ticket); err != nil {
		t.Fatal("conflicting callback invalidated committed session", err)
	}
}

func TestControlSQLRoomContextMigrationPreservesLegacyRoom(t *testing.T) {
	db := controlDB(t)
	ctx := context.Background()
	var old []string
	for _, line := range strings.Split(controlSchema, "\n") {
		if !strings.HasPrefix(strings.TrimSpace(line), "room_context ") {
			old = append(old, line)
		}
	}
	for _, statement := range strings.Split(strings.Join(old, "\n"), ";") {
		if strings.TrimSpace(statement) != "" {
			if _, err := db.Exec(statement); err != nil {
				t.Fatal(err)
			}
		}
	}
	scope := Scope{Environment: "test", AppID: "10000001", GameID: "1001", RoomID: "legacy-room"}
	if _, err := db.Exec("INSERT INTO gp_rooms(environment,app_id,mg_id,room_id,internal_id,module,state,updated_ms) VALUES(?,?,?,?,?,'billiards','open',123)", scope.Environment, scope.AppID, scope.GameID, scope.RoomID, roomKey(scope, 0)); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		execReviewed(t, db, "07-room-initialization-context.sql")
		if err := validateSchema(ctx, db); err != nil {
			t.Fatal(err)
		}
		room, err := readLifecycle(ctx, db, scope, false)
		if err != nil || !room.bound() || room.State != "open" || len(room.Context) != 0 {
			t.Fatal("migration changed the existing room", room, err)
		}
	}
}
