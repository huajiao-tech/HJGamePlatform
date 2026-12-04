//go:build legacy_platform_schema

package platformexternal

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func (h *harness) scenario(t *testing.T, path, action string, body any) {
	t.Helper()
	t.Cleanup(func() { h.admin(t, "a", "/__test/reset", map[string]any{}) })
	value := map[string]any{"type": action}
	if body != nil {
		value["body"] = body
	}
	h.admin(t, "a", "/__test/scenario", map[string]any{"scenario_id": t.Name(), "match": map[string]any{"method": "POST", "path": "/callbacks/" + path, "call_index": 0}, "action": value, "otherwise": "normal"})
}
func (h *harness) fixtureToken(t *testing.T, uid, kind string, ttl int64) (string, int64) {
	t.Helper()
	a := h.f.Apps["a"]
	r := h.post(t, a.Admin+"/__test/token", map[string]any{"uid": uid, "kind": kind, "ttl_ms": ttl}, a.AdminToken)
	success(t, r)
	var v struct {
		Token   string `json:"token"`
		Expires int64  `json:"expire_date"`
	}
	if json.Unmarshal(r.Data, &v) != nil {
		t.Fatal("fixture token")
	}
	return v.Token, v.Expires
}
func (h *harness) updateApp(t *testing.T, a map[string]any) {
	t.Helper()
	p := filepath.Join(t.TempDir(), "application.json")
	raw, _ := json.Marshal(a)
	if os.WriteFile(p, raw, 0600) != nil {
		t.Fatal("private app fixture")
	}
	cmd := exec.Command(h.f.PlatformBinary, "-config", h.f.PlatformConfig, "-command", "update-app", "-actor", "local-tests", "-input", p)
	if cmd.Run() != nil {
		t.Fatal("update application failed")
	}
}
func (h *harness) storedApp(t *testing.T) map[string]any {
	t.Helper()
	var raw []byte
	if h.db.QueryRow("SELECT document FROM gp_applications WHERE environment='test' AND app_id=?", h.f.Apps["a"].App["app_id"]).Scan(&raw) != nil {
		t.Fatal("app fixture query")
	}
	var a map[string]any
	if json.Unmarshal(raw, &a) != nil {
		t.Fatal("app fixture decode")
	}
	return a
}
func (h *harness) cli(t *testing.T, action string) error {
	t.Helper()
	cmd := exec.Command(h.f.PlatformBinary, "-config", h.f.PlatformConfig, "-command", action, "-actor", "local-tests")
	return cmd.Run()
}
func TestExternalBoundaries(t *testing.T) {
	h := newHarness(t)
	t.Run("AUTH-02_UserInfoFallback", func(t *testing.T) {
		h.scenario(t, "get_sstoken", "omit_user_info", nil)
		defer h.admin(t, "a", "/__test/reset", map[string]any{})
		before := len(h.journal(t, "a"))
		v := h.load(t, "a", "fallback-user", "fallback-"+uuid(), "1001")
		if v.User.UID != "fallback-user" {
			t.Fatal("profile fallback")
		}
		found := false
		for _, row := range h.journal(t, "a")[before:] {
			if row["path"] == "/callbacks/get_user_info" {
				found = true
			}
		}
		if !found {
			t.Fatal("missing profile was not fetched")
		}
	})
	t.Run("AUTH-04_UpdateTokenForcesProfile", func(t *testing.T) {
		uid := "renew-user"
		token, expires := h.fixtureToken(t, uid, "ss", 30000)
		h.scenario(t, "get_sstoken", "response", map[string]any{"ret_code": 0, "data": map[string]any{"ss_token": token, "expire_date": expires, "user_info": map[string]any{"uid": uid, "nick_name": "fresh", "avatar_url": "", "gender": ""}}})
		v := h.load(t, "a", uid, "renew-"+uuid(), "1001")
		h.admin(t, "a", "/__test/reset", map[string]any{})
		for _, code := range []int{2015, 50001} {
			h.scenario(t, "update_sstoken", "response", map[string]any{"ret_code": code})
			failed := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]any{"session_id": v.ID}, v.Ticket)
			var state string
			if failed.Code != 2015 && failed.Code != 2016 || h.db.QueryRow("SELECT state FROM gp_sessions WHERE session_id=?", v.ID).Scan(&state) != nil || state != "active" {
				t.Fatal("transient renewal failure invalidated active credentials")
			}
			h.admin(t, "a", "/__test/reset", map[string]any{})
		}
		before := len(h.journal(t, "a"))
		success(t, h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]any{"session_id": v.ID}, v.Ticket))
		seen := map[string]bool{}
		for _, row := range h.journal(t, "a")[before:] {
			seen[row["path"].(string)] = true
		}
		if !seen["/callbacks/update_sstoken"] || !seen["/callbacks/get_user_info"] {
			t.Fatal("update path did not refresh identity")
		}
	})
	t.Run("AUTH-05_RejectRenewedOtherIdentity", func(t *testing.T) {
		uid := "renew-reject"
		token, expires := h.fixtureToken(t, uid, "ss", 30000)
		h.scenario(t, "get_sstoken", "response", map[string]any{"ret_code": 0, "data": map[string]any{"ss_token": token, "expire_date": expires, "user_info": map[string]any{"uid": uid, "nick_name": "fresh", "avatar_url": "", "gender": ""}}})
		v := h.load(t, "a", uid, "reject-"+uuid(), "1001")
		h.admin(t, "a", "/__test/reset", map[string]any{})
		other, until := h.fixtureToken(t, "another-user", "ss", 3600000)
		h.scenario(t, "update_sstoken", "response", map[string]any{"ret_code": 0, "data": map[string]any{"ss_token": other, "expire_date": until}})
		defer h.admin(t, "a", "/__test/reset", map[string]any{})
		if r := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]any{"session_id": v.ID}, v.Ticket); r.Code == 0 {
			t.Fatal("identity switched")
		}
		var state string
		if h.db.QueryRow("SELECT state FROM gp_sessions WHERE session_id=?", v.ID).Scan(&state) != nil || state != "needs_auth" {
			t.Fatal("failed renewal still active")
		}
	})
	t.Run("AUTH-06_ReauthenticateSameScope", func(t *testing.T) {
		v := h.load(t, "a", "reauth-user", "reauth-"+uuid(), "1001")
		wrong := h.code(t, "a", "other")
		r := h.post(t, h.f.PlatformURL+"/v2/sdk/session/reauthenticate", map[string]any{"session_id": v.ID, "code": wrong}, v.Ticket)
		if r.Code == 0 {
			t.Fatal("cross identity reauthentication")
		}
		code := h.code(t, "a", "reauth-user")
		r = h.post(t, h.f.PlatformURL+"/v2/sdk/session/reauthenticate", map[string]any{"session_id": v.ID, "code": code}, v.Ticket)
		success(t, r)
		var next session
		_ = json.Unmarshal(r.Data, &next)
		if next.ID != v.ID || next.Ticket == v.Ticket {
			t.Fatal("reauthentication scope or rotation")
		}
	})
	t.Run("AUTH-07_RecoveryWindow", func(t *testing.T) {
		for _, elapsed := range []int64{1000, 61000} {
			v := h.load(t, "a", "expiry-user", "expiry-"+uuid(), "1001")
			if _, e := h.db.Exec("UPDATE gp_sessions SET expires_ms=? WHERE session_id=?", time.Now().UnixMilli()-elapsed, v.ID); e != nil {
				t.Fatal("expiry fixture")
			}
			r := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]any{"session_id": v.ID}, v.Ticket)
			if (elapsed < 60000) != (r.Code == 0) {
				t.Fatalf("recovery window elapsed=%d code=%d", elapsed, r.Code)
			}
		}
	})
	t.Run("AUTH-09_PrivateRoomPolicy", func(t *testing.T) {
		app := h.storedApp(t)
		app["room_policy"] = "callback"
		h.updateApp(t, app)
		defer func() { app = h.storedApp(t); app["room_policy"] = "authenticated_app_user"; h.updateApp(t, app) }()
		v := h.load(t, "a", "private-user", "private-"+uuid(), "1001")
		var expires int64
		if h.db.QueryRow("SELECT expires_ms FROM gp_sessions WHERE session_id=?", v.ID).Scan(&expires) != nil || expires > time.Now().Add(31*time.Second).UnixMilli() {
			t.Fatal("room grant longer than 30 seconds")
		}
		r := h.post(t, h.f.PlatformURL+"/v2/sdk/session", h.request("a", "private-user", "denied-room", "1001", h.code(t, "a", "private-user")), "")
		if r.Code != 2011 {
			t.Fatalf("private room denial code=%d", r.Code)
		}
	})
	t.Run("NET-02_03_07_StrictResponseAndTimeout", func(t *testing.T) {
		for _, action := range []string{"bad_json", "oversize", "block_headers", "block_body", "redirect"} {
			t.Run(action, func(t *testing.T) {
				h.scenario(t, "get_sstoken", action, nil)
				defer h.admin(t, "a", "/__test/reset", map[string]any{})
				start := time.Now()
				r := h.post(t, h.f.PlatformURL+"/v2/sdk/session", h.request("a", "fault-user", "fault-room", "1001", h.code(t, "a", "fault-user")), "")
				if r.Code != 2016 || time.Since(start) > 5*time.Second {
					t.Fatalf("fault %s code=%d elapsed=%v", action, r.Code, time.Since(start))
				}
			})
		}
	})
	t.Run("SCOPE-01_PlatformAndDirectory", func(t *testing.T) {
		a := h.f.Apps["a"].App
		for _, platform := range []any{"android", "ios", "web", "harmony", 1, 2, 3, "future-console"} {
			q := map[string]any{"app_id": a["app_id"], "app_key": a["app_key"], "environment": "test", "user_id": "catalog-user", "platform": platform, "package_id": "local.fixture"}
			for k, v := range h.f.Versions {
				q[k] = v
			}
			r := h.post(t, h.f.PlatformURL+"/v2/sdk/init", q, "")
			if platform == "future-console" {
				if r.Code != 2012 {
					t.Fatal("unknown platform accepted")
				}
			} else {
				success(t, r)
				if !bytes.Contains(r.Data, []byte(`"1002"`)) {
					t.Fatal("module catalog absent")
				}
			}
		}
	})
	t.Run("SCOPE-06_Revocation", func(t *testing.T) {
		v := h.load(t, "a", "revocation-user", "revoke-"+uuid(), "1001")
		other := h.load(t, "b", "revocation-user", "revoke-"+uuid(), "1001")
		app := h.storedApp(t)
		app["enabled"] = false
		h.updateApp(t, app)
		defer func() { app = h.storedApp(t); app["enabled"] = true; h.updateApp(t, app) }()
		r := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]any{"session_id": v.ID}, v.Ticket)
		if r.Code == 0 {
			t.Fatal("revoked ticket recovered")
		}
		success(t, h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]any{"session_id": other.ID}, other.Ticket))
	})
	t.Run("SCOPE-07_OpaqueInputBounds", func(t *testing.T) {
		for _, uid := range []string{"", "bad\nuid", string(bytes.Repeat([]byte("x"), 201))} {
			q := h.request("a", uid, "room", "1001", "unused-code")
			before := len(h.journal(t, "a"))
			r := h.post(t, h.f.PlatformURL+"/v2/sdk/session", q, "")
			if r.Code != 2001 || len(h.journal(t, "a")) != before {
				t.Fatal("invalid opaque ID reached callback")
			}
		}
	})
	t.Run("UPG-04_MigrationSemanticValidation", func(t *testing.T) {
		if e := h.cli(t, "migrate"); e != nil {
			t.Fatal("reentrant migration")
		}
		if _, e := h.db.Exec("ALTER TABLE gp_outbox ALTER COLUMN state SET DEFAULT 'delivered'"); e != nil {
			t.Fatal("schema fixture")
		}
		defer h.db.Exec("ALTER TABLE gp_outbox ALTER COLUMN state SET DEFAULT 'pending'")
		if h.cli(t, "migrate") == nil {
			t.Fatal("unsafe outbox default accepted")
		}
		if _, e := h.db.Exec("ALTER TABLE gp_outbox ALTER COLUMN state SET DEFAULT 'pending'"); e != nil {
			t.Fatal("schema restoration")
		}
		if e := h.cli(t, "migrate"); e != nil {
			t.Fatal("valid restored schema rejected")
		}
	})
}
