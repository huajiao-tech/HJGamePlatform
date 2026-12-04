//go:build legacy_platform_schema

package platformexternal

import (
	"encoding/json"
	"testing"
	"time"
)

func TestExternalRoomControlsBoundaries(t *testing.T) {
	t.Run("CloseWinsRoomAuthorization", func(t *testing.T) {
		h := newHarness(t)
		a := h.storedApp(t)
		policy := a["room_policy"]
		a["room_policy"] = "callback"
		h.updateApp(t, a)
		t.Cleanup(func() { a := h.storedApp(t); a["room_policy"] = policy; h.updateApp(t, a) })
		uid, roomID := "authz-close-"+uuid(), "authz-close-"+uuid()
		q := h.request("a", uid, roomID, "1001", h.code(t, "a", uid))
		gate := authRacePause(t, h, "authorize_room", 1)
		pending := gate.start("/v2/sdk/session", q, "")
		gate.wait(t, 1)
		first := h.closeGame(t, "a", "1001", roomID, uuid())
		gate.release(t)
		authRaceWant(t, pending.await(t), 403, 2011, "room_denied")
		if h.info(t, "a", "1001", roomID).ID != first.ID {
			t.Fatal("late allow reopened closed lifecycle")
		}
		// Model Live's ended-instance policy: even a fresh code must not reopen G1.
		h.admin(t, "a", "/__test/reset", map[string]any{})
		h.scenario(t, "authorize_room", "response", map[string]any{"ret_code": 0, "ret_msg": "success", "data": map[string]any{"allow": false, "expire_date": time.Now().Add(time.Minute).UnixMilli()}})
		reply := h.post(t, h.f.PlatformURL+"/v2/sdk/session", h.request("a", uid, roomID, "1001", h.code(t, "a", uid)), "")
		if reply.Code != 2011 || h.info(t, "a", "1001", roomID).ID != first.ID {
			t.Fatal("ended-instance authorization was bypassed")
		}
	})
	t.Run("PreviousTicketAndReauthentication", func(t *testing.T) {
		h := newHarness(t)
		v := h.load(t, "a", "old-ticket-user", uuid(), "1001")
		refreshed := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		success(t, refreshed)
		var current session
		if json.Unmarshal(refreshed.Data, &current) != nil {
			t.Fatal("refresh response")
		}
		h.closeGame(t, "a", "1001", v.Room, uuid())
		for _, ticket := range []string{v.Ticket, current.Ticket} {
			r := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, ticket)
			if r.Code != 2011 {
				t.Fatal("previous/current ticket recovered closed session")
			}
			r = h.post(t, h.f.PlatformURL+"/v2/sdk/session/reauthenticate", map[string]string{"session_id": v.ID, "code": h.code(t, "a", "old-ticket-user")}, ticket)
			if r.Code != 2011 {
				t.Fatal("new code restored an old closed session")
			}
		}
		// A different game room is independent and remains loadable.
		h.connect(t, h.load(t, "a", "old-ticket-user", uuid(), "1001")).sync(t)
	})
	t.Run("IncrementalMigration", func(t *testing.T) {
		h := newHarness(t)
		if e := h.cli(t, "maintain"); e != nil {
			t.Fatal("migration drain", e)
		}
		var v2, v3 string
		if h.db.QueryRow("SELECT digest FROM gp_schema WHERE version=2").Scan(&v2) != nil || h.db.QueryRow("SELECT digest FROM gp_schema WHERE version=3").Scan(&v3) != nil {
			t.Fatal("version digests")
		}
		// Recreate an interrupted additive migration marker, preserving all tables,
		// closure facts and the immutable v2 schema. Only this fixture database is used.
		if _, e := h.db.Exec("DELETE FROM gp_schema WHERE version=3"); e != nil {
			t.Fatal(e)
		}
		if e := h.cli(t, "migrate"); e != nil {
			t.Fatal("resume interrupted additive migration", e)
		}
		var digest string
		_ = h.db.QueryRow("SELECT digest FROM gp_schema WHERE version=2").Scan(&digest)
		if digest != v2 {
			t.Fatal("v2 migration was rewritten")
		}
		_ = h.db.QueryRow("SELECT digest FROM gp_schema WHERE version=3").Scan(&digest)
		if digest != v3 {
			t.Fatal("incremental digest changed")
		}
		if _, e := h.db.Exec("UPDATE gp_schema SET digest=REPEAT('0',64) WHERE version=3"); e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { _, _ = h.db.Exec("UPDATE gp_schema SET digest=? WHERE version=3", v3) })
		if h.cli(t, "migrate") == nil {
			t.Fatal("wrong incremental digest accepted")
		}
		if _, e := h.db.Exec("UPDATE gp_schema SET digest=? WHERE version=3", v3); e != nil {
			t.Fatal(e)
		}
		if e := h.cli(t, "resume"); e != nil {
			t.Fatal("resume", e)
		}
		if e := h.cli(t, "migrate"); e != nil {
			t.Fatal("already applied migration must remain reentrant", e)
		}
	})
}
