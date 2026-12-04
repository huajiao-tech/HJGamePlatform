//go:build legacy_platform_schema

package platformexternal

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"testing"
	"time"
)

// These cases share app configuration and the runtime epoch with the fixture.
// Keep them sequential, in the existing exclusive platform_external phase.
func TestExternalAuthRaces(t *testing.T) {
	t.Run("AUTH-08_ConcurrentRefresh", func(t *testing.T) {
		h := newHarness(t)
		v := authRaceShortSession(t, h)
		before := authRaceSessionRow(t, h, v.ID)
		gate := authRacePause(t, h, "get_user_info", 0)
		first := gate.start("/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		second := gate.start("/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		// Both callbacks imply both requests have already read the same version
		// and old ticket; neither can reach RenewSession before this release.
		gate.wait(t, 2)
		gate.release(t)
		results := []authRaceReply{first.await(t), second.await(t)}
		var winner session
		successes, conflicts := 0, 0
		for _, result := range results {
			if result.err == nil && result.value.Code == 0 {
				authRaceWant(t, result, http.StatusOK, 0, "success")
				winner = authRaceSession(t, result.value, v)
				successes++
			} else {
				authRaceWant(t, result, http.StatusConflict, 2007, "idempotency_conflict")
				conflicts++
			}
		}
		if successes != 1 || conflicts != 1 {
			t.Fatalf("concurrent refresh: successes=%d conflicts=%d", successes, conflicts)
		}
		after := authRaceSessionRow(t, h, v.ID)
		digest := sha256.Sum256([]byte(winner.Ticket))
		if after.state != "active" || after.version != before.version+1 || after.ticketHash != hex.EncodeToString(digest[:]) {
			t.Fatal("concurrent refresh did not commit exactly the winning ticket/version")
		}
		callbacks := authRaceIdentityCalls(t, h)
		replayed := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		success(t, replayed)
		var recovered session
		if json.Unmarshal(replayed.Data, &recovered) != nil || recovered.ID != winner.ID || recovered.Ticket != winner.Ticket || recovered.Room != v.Room || recovered.Game != v.Game {
			t.Fatal("previous ticket did not recover the winning scoped ticket")
		}
		authRaceSameRow(t, after, authRaceSessionRow(t, h, v.ID))
		if authRaceIdentityCalls(t, h) != callbacks {
			t.Fatal("previous-ticket recovery made another identity callback")
		}
		h.rejectWebSocketTicket(t, v)
		h.connect(t, winner).sync(t)
	})

	t.Run("AUTH-08_DestroyWinsRefresh", func(t *testing.T) {
		h := newHarness(t)
		v := authRaceShortSession(t, h)
		gate := authRacePause(t, h, "get_user_info", 1)
		pending := gate.start("/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		gate.wait(t, 1)
		success(t, h.post(t, h.f.PlatformURL+"/v2/sdk/session/destroy", map[string]string{"session_id": v.ID}, v.Ticket))
		revoked := authRaceSessionRow(t, h, v.ID)
		if revoked.state != "revoked" {
			t.Fatal("destroy did not commit revocation before releasing the callback")
		}
		gate.release(t)
		authRaceWant(t, pending.await(t), http.StatusConflict, 2007, "idempotency_conflict")
		authRaceSameRow(t, revoked, authRaceSessionRow(t, h, v.ID))
		closed := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		if closed.Code != 2018 || closed.Message != "needs_auth" {
			t.Fatal("destroyed session recovered after the late refresh")
		}
		h.rejectWebSocketTicket(t, v)
	})

	t.Run("AUTH-08_MaintenanceEpochWinsLoad", func(t *testing.T) {
		h := newHarness(t)
		uid, roomID := "auth-race-maintain-"+uuid(), "auth-race-maintain-"+uuid()
		code := h.code(t, "a", uid)
		var beforeEpoch uint64
		var maintenance bool
		if h.db.QueryRow("SELECT epoch,maintenance FROM gp_runtime WHERE environment='test'").Scan(&beforeEpoch, &maintenance) != nil || maintenance {
			t.Fatal("runtime was not ready before the maintenance race")
		}
		needResume := false
		t.Cleanup(func() {
			if needResume {
				if err := h.cli(t, "resume"); err != nil {
					t.Errorf("restore runtime after maintenance race: %v", err)
				}
			}
		})
		gate := authRacePause(t, h, "get_sstoken", 1)
		pending := gate.start("/v2/sdk/session", h.request("a", uid, roomID, "1001", code), "")
		gate.wait(t, 1)
		// Set this before the command: a command can commit maintenance and
		// subsequently fail while closing rooms. Cleanup must still resume it.
		needResume = true
		if err := h.cli(t, "maintain"); err != nil {
			t.Fatalf("maintenance command: %v", err)
		}
		if h.db.QueryRow("SELECT maintenance FROM gp_runtime WHERE environment='test'").Scan(&maintenance) != nil || !maintenance {
			t.Fatal("maintenance did not persist before resume")
		}
		if err := h.cli(t, "resume"); err != nil {
			t.Fatalf("resume command: %v", err)
		}
		needResume = false
		var afterEpoch uint64
		if h.db.QueryRow("SELECT epoch,maintenance FROM gp_runtime WHERE environment='test'").Scan(&afterEpoch, &maintenance) != nil || maintenance || afterEpoch != beforeEpoch+1 {
			t.Fatal("resume did not advance the epoch before releasing old authentication")
		}
		gate.release(t)
		// The callback succeeds in an available runtime, but its captured epoch
		// reaches EnsurePlatformRoom's fence and must be rejected, not time out.
		authRaceWant(t, pending.await(t), http.StatusUpgradeRequired, 2013, "upgrade_required")
		var sessions, rooms int
		appID := h.f.Apps["a"].App["app_id"]
		if h.db.QueryRow("SELECT COUNT(*) FROM gp_sessions WHERE environment='test' AND app_id=? AND JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4),'$.uid'))=?", appID, uid).Scan(&sessions) != nil || sessions != 0 {
			t.Fatal("old load created a session after maintenance/resume")
		}
		if h.db.QueryRow("SELECT COUNT(*) FROM billiards_rooms b JOIN gp_rooms g ON b.room_id=g.internal_id WHERE g.environment='test' AND g.app_id=? AND g.mg_id='1001' AND g.room_id=?", appID, roomID).Scan(&rooms) != nil || rooms != 0 {
			t.Fatal("old load created an authoritative room after maintenance/resume")
		}
		// Same app/user/room can load successfully with a newly captured epoch.
		fresh := h.load(t, "a", uid, roomID, "1001")
		authRaceCleanupSession(t, h, fresh)
		if authRaceSessionRow(t, h, fresh.ID).epoch != afterEpoch {
			t.Fatal("fresh load did not use the resumed epoch")
		}
		h.connect(t, fresh).sync(t)
	})

	t.Run("AUTH-08_ApplicationRevisionWinsRefresh", func(t *testing.T) {
		h := newHarness(t)
		v := authRaceShortSession(t, h)
		app := h.storedApp(t)
		if enabled, ok := app["enabled"].(bool); !ok || !enabled {
			t.Fatal("application was not enabled before the revocation race")
		}
		beforeRevision, ok := app["revision"].(float64)
		if !ok {
			t.Fatal("application revision is missing")
		}
		t.Cleanup(func() {
			current := h.storedApp(t)
			if enabled, _ := current["enabled"].(bool); !enabled {
				current["enabled"] = true
				h.updateApp(t, current)
			}
		})
		gate := authRacePause(t, h, "get_user_info", 1)
		pending := gate.start("/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		gate.wait(t, 1)
		app["enabled"] = false
		h.updateApp(t, app)
		app = h.storedApp(t)
		app["enabled"] = true
		h.updateApp(t, app)
		app = h.storedApp(t)
		if app["revision"] != beforeRevision+2 || app["enabled"] != true {
			t.Fatal("disable/enable did not persist two revision changes")
		}
		revoked := authRaceSessionRow(t, h, v.ID)
		if revoked.state != "revoked" {
			t.Fatal("application update did not revoke the paused session")
		}
		gate.release(t)
		// Enabled is true again, so app_disabled proves the old revision was
		// rejected in RenewSession, before its session compare-and-swap.
		authRaceWant(t, pending.await(t), http.StatusForbidden, 2002, "app_disabled")
		authRaceSameRow(t, revoked, authRaceSessionRow(t, h, v.ID))
		closed := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		if closed.Code != 2018 || closed.Message != "needs_auth" {
			t.Fatal("disabled/re-enabled application's old session recovered")
		}
		h.rejectWebSocketTicket(t, v)
		fresh := h.load(t, "a", v.User.UID, v.Room, v.Game)
		authRaceCleanupSession(t, h, fresh)
		h.connect(t, fresh).sync(t)
	})

	t.Run("AUTH-08_LateCredentialFailurePreservesNewSession", func(t *testing.T) {
		h := newHarness(t)
		uid := "auth-race-failure-" + uuid()
		v := h.load(t, "a", uid, "auth-race-failure-"+uuid(), "1001")
		authRaceCleanupSession(t, h, v)
		wrongCode, correctCode := h.code(t, "a", "other-"+uuid()), h.code(t, "a", uid)
		gate := authRacePause(t, h, "get_sstoken", 1)
		pending := gate.start("/v2/sdk/session/reauthenticate", map[string]string{"session_id": v.ID, "code": wrongCode}, v.Ticket)
		gate.wait(t, 1)
		// Only the first get_sstoken is paused. This newer, correct identity
		// completes using the same old session version before the failure arrives.
		r := h.post(t, h.f.PlatformURL+"/v2/sdk/session/reauthenticate", map[string]string{"session_id": v.ID, "code": correctCode}, v.Ticket)
		success(t, r)
		current := authRaceSession(t, r, v)
		committed := authRaceSessionRow(t, h, v.ID)
		gate.release(t)
		authRaceWant(t, pending.await(t), http.StatusUnauthorized, 2010, "identity_mismatch")
		authRaceSameRow(t, committed, authRaceSessionRow(t, h, v.ID))
		if committed.state != "active" {
			t.Fatal("new session was not active before the stale failure")
		}
		h.rejectWebSocketTicket(t, v)
		h.connect(t, current).sync(t)
	})
}

type authRaceReply struct {
	status int
	value  envelope
	err    error
}

// No testing.T method or helper is called by a request goroutine. Closing done
// publishes the result and allows both await and cleanup to wait without consuming
// a one-shot value. Cancellation and all waits are bounded.
type authRacePending struct {
	done   chan struct{}
	cancel context.CancelFunc
	result authRaceReply
}

type authRaceGate struct {
	h        *harness
	name     string
	path     string
	baseline int
	released bool
	pending  []*authRacePending
}

func authRacePost(ctx context.Context, h *harness, url string, body any, token string) authRaceReply {
	raw, err := json.Marshal(body)
	if err != nil {
		return authRaceReply{err: fmt.Errorf("encode request: %w", err)}
	}
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewReader(raw))
	if err != nil {
		return authRaceReply{err: err}
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		return authRaceReply{err: fmt.Errorf("request transport: %w", err)}
	}
	defer resp.Body.Close()
	result := authRaceReply{status: resp.StatusCode}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 65537))
	if err != nil || len(data) > 65536 {
		result.err = fmt.Errorf("response read failed or exceeded limit")
		return result
	}
	if err = json.Unmarshal(data, &result.value); err != nil {
		result.err = fmt.Errorf("invalid response envelope (HTTP %d)", resp.StatusCode)
	}
	return result
}

func authRacePause(t *testing.T, h *harness, path string, call int) *authRaceGate {
	t.Helper()
	g := &authRaceGate{h: h, name: "auth-race-" + uuid(), path: "/callbacks/" + path, baseline: len(h.journal(t, "a"))}
	h.admin(t, "a", "/__test/scenario", map[string]any{"scenario_id": t.Name(), "match": map[string]any{"method": "POST", "path": g.path, "call_index": call}, "action": map[string]any{"type": "pause", "barrier": g.name}, "otherwise": "normal"})
	t.Cleanup(func() { g.cleanup(t) })
	return g
}

func (g *authRaceGate) start(path string, body any, ticket string) *authRacePending {
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	p := &authRacePending{done: make(chan struct{}), cancel: cancel}
	g.pending = append(g.pending, p)
	go func() {
		defer close(p.done)
		defer cancel()
		p.result = authRacePost(ctx, g.h, g.h.f.PlatformURL+path, body, ticket)
	}()
	return p
}

func (g *authRaceGate) wait(t *testing.T, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		rows := g.h.journal(t, "a")
		n := 0
		for _, row := range rows[g.baseline:] {
			if row["path"] == g.path && row["action"] == "pause" && row["valid_signature"] == true {
				n++
			}
		}
		if n == want {
			return
		}
		if n > want {
			t.Fatalf("callback barrier received %d requests, want %d", n, want)
		}
		for _, p := range g.pending {
			select {
			case <-p.done:
				t.Fatalf("request finished before callback barrier: HTTP=%d code=%d message=%s error=%v", p.result.status, p.result.value.Code, p.result.value.Message, p.result.err)
			default:
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("callback barrier received %d requests, want %d", n, want)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func (g *authRaceGate) release(t *testing.T) {
	t.Helper()
	g.h.admin(t, "a", "/__test/barrier/release", map[string]string{"barrier": g.name})
	g.released = true
}

func (p *authRacePending) await(t *testing.T) authRaceReply {
	t.Helper()
	select {
	case <-p.done:
		return p.result
	case <-time.After(7 * time.Second):
		p.cancel()
		t.Fatal("asynchronous race request did not complete within its bounded deadline")
		return authRaceReply{}
	}
}

func (g *authRaceGate) cleanup(t *testing.T) {
	t.Helper()
	a := g.h.f.Apps["a"]
	if !g.released {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		result := authRacePost(ctx, g.h, a.Admin+"/__test/barrier/release", map[string]string{"barrier": g.name}, a.AdminToken)
		cancel()
		if result.err != nil || result.status != http.StatusOK || result.value.Code != 0 {
			t.Errorf("release callback barrier during cleanup: HTTP=%d code=%d error=%v", result.status, result.value.Code, result.err)
		}
	}
	for _, p := range g.pending {
		p.cancel()
	}
	drain, stopDrain := context.WithTimeout(context.Background(), 2*time.Second)
	defer stopDrain()
	for _, p := range g.pending {
		select {
		case <-p.done:
		case <-drain.Done():
			t.Error("race request did not stop after cancellation")
		}
	}
	// The HTTP handler can finish a moment after the client result is ready.
	// Reset's active-request guard is kept intact, and its retry window is bounded.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		result := authRacePost(ctx, g.h, a.Admin+"/__test/reset", map[string]any{}, a.AdminToken)
		if result.err == nil && result.status == http.StatusOK && result.value.Code == 0 {
			return
		}
		if result.status != http.StatusConflict || ctx.Err() != nil {
			t.Errorf("reset callback scenario: HTTP=%d code=%d error=%v", result.status, result.value.Code, result.err)
			return
		}
		select {
		case <-ctx.Done():
			t.Error("callback scenario still active after request cleanup")
			return
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func authRaceWant(t *testing.T, result authRaceReply, status, code int, message string) {
	t.Helper()
	if result.err != nil || result.status != status || result.value.Code != code || result.value.Message != message {
		t.Fatalf("race response: HTTP=%d code=%d message=%s error=%v; want HTTP=%d code=%d message=%s", result.status, result.value.Code, result.value.Message, result.err, status, code, message)
	}
}

func authRaceSession(t *testing.T, r envelope, previous session) session {
	t.Helper()
	var v session
	if json.Unmarshal(r.Data, &v) != nil || v.ID != previous.ID || v.Ticket == "" || v.Ticket == previous.Ticket || v.Room != previous.Room || v.Game != previous.Game || v.User.UID != previous.User.UID {
		t.Fatal("rotated session changed scope or failed to rotate its ticket")
	}
	return v
}

type authRaceRow struct {
	state, ticketHash string
	version, epoch    uint64
	expires           int64
	document, token   []byte
}

func authRaceSessionRow(t *testing.T, h *harness, id string) authRaceRow {
	t.Helper()
	var row authRaceRow
	if h.db.QueryRow("SELECT state,ticket_hash,version,epoch,expires_ms,document,encrypted_token FROM gp_sessions WHERE session_id=?", id).Scan(&row.state, &row.ticketHash, &row.version, &row.epoch, &row.expires, &row.document, &row.token) != nil {
		t.Fatal("read race session row")
	}
	return row
}

func authRaceSameRow(t *testing.T, before, after authRaceRow) {
	t.Helper()
	if before.state != after.state || before.ticketHash != after.ticketHash || before.version != after.version || before.epoch != after.epoch || before.expires != after.expires || !bytes.Equal(before.document, after.document) || !bytes.Equal(before.token, after.token) {
		t.Fatal("late response or recovery changed the committed session row")
	}
}

func authRaceIdentityCalls(t *testing.T, h *harness) int {
	t.Helper()
	n := 0
	for _, row := range h.journal(t, "a") {
		switch row["path"] {
		case "/callbacks/get_sstoken", "/callbacks/update_sstoken", "/callbacks/get_user_info":
			n++
		}
	}
	return n
}

func authRaceShortSession(t *testing.T, h *harness) session {
	t.Helper()
	uid := "auth-race-refresh-" + uuid()
	token, expires := h.fixtureToken(t, uid, "ss", 45000)
	h.scenario(t, "get_sstoken", "response", map[string]any{"ret_code": 0, "data": map[string]any{"ss_token": token, "expire_date": expires, "user_info": map[string]any{"uid": uid, "nick_name": "race-user", "avatar_url": "", "gender": ""}}})
	v := h.load(t, "a", uid, "auth-race-room-"+uuid(), "1001")
	h.admin(t, "a", "/__test/reset", map[string]any{})
	authRaceCleanupSession(t, h, v)
	return v
}

func authRaceCleanupSession(t *testing.T, h *harness, v session) {
	t.Helper()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		result := authRacePost(ctx, h, h.f.PlatformURL+"/v2/sdk/session/destroy", map[string]string{"session_id": v.ID}, v.Ticket)
		// A pre-rotation ticket is still accepted by destroy in its bounded
		// recovery window, including an already revoked session.
		if result.err != nil || result.status != http.StatusOK || result.value.Code != 0 {
			t.Errorf("destroy race fixture session: HTTP=%d code=%d error=%v", result.status, result.value.Code, result.err)
		}
	})
}
