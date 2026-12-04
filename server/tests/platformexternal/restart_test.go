//go:build legacy_platform_schema

package platformexternal

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

type restartFixture struct {
	Control struct {
		Socket string `json:"socket"`
		Token  string `json:"token"`
	} `json:"restart_control"`
	Apps map[string]struct {
		CallbackKey string `json:"callback_key"`
	} `json:"apps"`
}

func restartConfiguration(t *testing.T) restartFixture {
	t.Helper()
	raw, err := os.ReadFile(os.Getenv("GP_EXTERNAL_CONFIG"))
	var f restartFixture
	if err != nil || json.Unmarshal(raw, &f) != nil || f.Control.Socket == "" || len(f.Control.Token) < 32 {
		t.Fatal("runner-owned restart fixture is required; native serve is not a restart fixture")
	}
	return f
}

func (h *harness) restartOwned(t *testing.T, target string) {
	t.Helper()
	f := restartConfiguration(t)
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", f.Control.Socket)
	}}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 40 * time.Second}
	body, _ := json.Marshal(map[string]string{"target": target, "request_id": uuid()})
	request, _ := http.NewRequest("POST", "http://owned-fixture/restart", bytes.NewReader(body))
	request.Header.Set("Authorization", "Bearer "+f.Control.Token)
	request.Header.Set("Content-Type", "application/json")
	response, err := client.Do(request)
	if err != nil {
		t.Fatal("runner restart request failed")
	}
	defer response.Body.Close()
	var result struct {
		Target     string `json:"target"`
		Generation int    `json:"generation"`
		Address    string `json:"address"`
		Admin      string `json:"admin_address"`
	}
	if response.StatusCode != 200 || json.NewDecoder(response.Body).Decode(&result) != nil || result.Target != target || result.Generation < 1 {
		t.Fatal("runner did not confirm a fresh healthy process generation")
	}
	h.client.CloseIdleConnections()
	if target == "platform" {
		if "https://"+result.Address != h.f.PlatformURL {
			t.Fatal("ordinary restart changed platform address")
		}
	} else {
		name := strings.TrimPrefix(target, "mock-")
		app := h.f.Apps[name]
		if "https://"+result.Address != app.Public || !strings.HasPrefix(result.Admin, "127.0.0.1:") {
			t.Fatal("ordinary restart changed registered callback address")
		}
		app.Admin = "http://" + result.Admin
		h.f.Apps[name] = app
	}
}

type restartSignedCall struct {
	URL    string
	Body   []byte
	Header http.Header
}

func (h *harness) restartSigned(t *testing.T, app, direction, path, requestID string, body []byte, event bool) restartSignedCall {
	t.Helper()
	a := h.f.Apps[app]
	encodedKey, origin := a.Key, h.f.PlatformURL
	if direction == "platform_to_app" {
		encodedKey, origin = restartConfiguration(t).Apps[app].CallbackKey, a.Public
	}
	key, err := base64.StdEncoding.DecodeString(encodedKey)
	if err != nil || len(key) != 32 {
		t.Fatal("private shared signing fixture missing")
	}
	nonce := make([]byte, 16)
	if _, err = rand.Read(nonce); err != nil {
		t.Fatal("random fixture nonce")
	}
	n, stamp := base64.RawURLEncoding.EncodeToString(nonce), fmt.Sprint(time.Now().UnixMilli())
	digest := sha256.Sum256(body)
	canonical := strings.Join([]string{"GP2-HMAC-SHA256-SHARED-V1", a.App["app_id"].(string), "test", stamp, n, "POST", path, requestID, hex.EncodeToString(digest[:])}, "\n")
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(canonical))
	header := http.Header{"Content-Type": []string{"application/json"}, "X-Game-Request-Id": []string{requestID}}
	header.Set("Authorization", fmt.Sprintf(`Game-Auth app_id="%s",timestamp="%s",nonce="%s",signature="%s"`, a.App["app_id"], stamp, n, base64.StdEncoding.EncodeToString(mac.Sum(nil))))
	if event {
		header.Set("X-Game-Event-Id", requestID)
	}
	return restartSignedCall{origin + path, append([]byte(nil), body...), header}
}
func (h *harness) invokeRestartSigned(t *testing.T, call restartSignedCall) (int, envelope) {
	t.Helper()
	request, _ := http.NewRequest("POST", call.URL, bytes.NewReader(call.Body))
	request.Header = call.Header.Clone()
	response, err := h.client.Do(request)
	if err != nil {
		t.Fatal("signed restart probe failed")
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, 65537))
	if err != nil || len(raw) > 65536 {
		t.Fatal("restart probe response bounds")
	}
	var result envelope
	// The independent Mock rejects an already used nonce with HTTP 401/plain
	// text; all success replies must still conform to its JSON envelope.
	if response.StatusCode == 200 && json.Unmarshal(raw, &result) != nil {
		t.Fatal("restart probe response envelope")
	}
	_ = json.Unmarshal(raw, &result)
	if response.StatusCode != 200 && result.Code == 0 {
		result.Code = -1
		result.Message = "http_error"
	}
	return response.StatusCode, result
}

func waitRestart(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for !condition() {
		if time.Now().After(deadline) {
			t.Fatal("restart persistence condition not reached")
		}
		time.Sleep(50 * time.Millisecond)
	}
}
func (h *harness) oneRestartEffect(t *testing.T, id string, body []byte) {
	t.Helper()
	var effects []struct {
		ID    string `json:"event_id"`
		Hash  string `json:"body_hash"`
		Count int    `json:"effect_count"`
	}
	h.adminData(t, "a", "/__test/effects", &effects)
	digest := sha256.Sum256(body)
	count := 0
	for _, effect := range effects {
		if effect.ID == id {
			count++
			if effect.Count != 1 || effect.Hash != hex.EncodeToString(digest[:]) {
				t.Fatal("restarted receiver repeated or changed business effect")
			}
		}
	}
	if count != 1 {
		t.Fatal("persistent application effect missing")
	}
}

func TestExternalRestart(t *testing.T) {
	t.Run("PlatformSameRelease", func(t *testing.T) {
		h := newHarness(t)
		t.Cleanup(func() { h.admin(t, "a", "/__test/reset", map[string]any{}) })
		v := h.load(t, "a", "restart-platform-"+uuid(), "restart-room-"+uuid(), "1001")
		p := h.connect(t, v)
		directory := h.restartSigned(t, "a", "app_to_platform", "/v2/server/mg_list", "restart-directory-"+uuid(), []byte(`{}`), false)
		status, result := h.invokeRestartSigned(t, directory)
		if status != 200 {
			t.Fatal("directory setup")
		}
		success(t, result)
		var epoch int64
		var application []byte
		var release string
		var maintenance bool
		if h.db.QueryRow("SELECT epoch,release_id,maintenance FROM gp_runtime WHERE environment='test'").Scan(&epoch, &release, &maintenance) != nil || maintenance {
			t.Fatal("runtime setup")
		}
		if h.db.QueryRow("SELECT document FROM gp_applications WHERE environment='test' AND app_id=?", h.f.Apps["a"].App["app_id"]).Scan(&application) != nil {
			t.Fatal("application setup")
		}
		h.admin(t, "a", "/__test/scenario", map[string]any{"scenario_id": "restart-pending", "match": map[string]any{"method": "POST", "path": "/callbacks/notify", "call_index": 0}, "action": map[string]any{"type": "status", "status": 503}, "otherwise": "normal"})
		command := p.prepareCommand(t, "join")
		ack := p.applyCommand(t, command)
		var internal, id string
		var body []byte
		if h.db.QueryRow("SELECT internal_id FROM gp_rooms WHERE environment='test' AND app_id=? AND mg_id='1001' AND room_id=?", h.f.Apps["a"].App["app_id"], v.Room).Scan(&internal) != nil {
			t.Fatal("room setup")
		}
		waitRestart(t, func() bool {
			return h.db.QueryRow("SELECT event_id,body FROM gp_outbox WHERE internal_room=? AND state='pending' AND attempts>0 ORDER BY sequence LIMIT 1", internal).Scan(&id, &body) == nil
		})
		previous := v
		rotated := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		success(t, rotated)
		if json.Unmarshal(rotated.Data, &v) != nil || v.ID != previous.ID || v.Ticket == previous.Ticket {
			t.Fatal("restart recovery setup")
		}
		h.restartOwned(t, "platform")
		recovered := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, previous.Ticket)
		success(t, recovered)
		var current session
		if json.Unmarshal(recovered.Data, &current) != nil || current.Ticket != v.Ticket {
			t.Fatal("encrypted current ticket recovery was lost on process restart")
		}
		h.rejectWebSocketTicket(t, previous)
		h.admin(t, "a", "/__test/reset", map[string]any{})
		var nextEpoch int64
		var nextApplication []byte
		var nextRelease string
		if h.db.QueryRow("SELECT epoch,release_id,maintenance FROM gp_runtime WHERE environment='test'").Scan(&nextEpoch, &nextRelease, &maintenance) != nil || maintenance || nextEpoch != epoch || nextRelease != release {
			t.Fatal("ordinary process restart altered maintenance/epoch/release")
		}
		if h.db.QueryRow("SELECT document FROM gp_applications WHERE environment='test' AND app_id=?", h.f.Apps["a"].App["app_id"]).Scan(&nextApplication) != nil || !bytes.Equal(application, nextApplication) {
			t.Fatal("application registration lost or rewritten")
		}
		q := h.connect(t, v)
		if nextAck := q.applyCommand(t, command); !bytes.Equal(ack, nextAck) {
			t.Fatal("operation receipt changed after process restart")
		}
		var count int
		if h.db.QueryRow("SELECT COUNT(*) FROM billiards_operations WHERE room_id=? AND operation_id=?", internal, command["operationId"]).Scan(&count) != nil || count != 1 {
			t.Fatal("restarted platform duplicated committed operation")
		}
		_, result = h.invokeRestartSigned(t, directory)
		if result.Message != "replay_detected" {
			t.Fatal("platform forgot persisted nonce")
		}
		waitRestart(t, func() bool {
			var state string
			return h.db.QueryRow("SELECT state FROM gp_outbox WHERE event_id=?", id).Scan(&state) == nil && state == "delivered"
		})
		h.oneRestartEffect(t, id, body)
		q.command(t, "leave", nil)
	})
	t.Run("MockReceiptsAndEffects", func(t *testing.T) {
		h := newHarness(t)
		unredeemed := h.code(t, "a", "restart-unredeemed-"+uuid())
		uid := "restart-token-" + uuid()
		code := h.code(t, "a", uid)
		raw, _ := json.Marshal(map[string]string{"code": code})
		requestID := "restart-exchange-" + uuid()
		exchange := h.restartSigned(t, "a", "platform_to_app", "/callbacks/get_sstoken", requestID, raw, false)
		status, before := h.invokeRestartSigned(t, exchange)
		if status != 200 {
			t.Fatal("exchange setup")
		}
		success(t, before)
		var token struct {
			Token string `json:"ss_token"`
		}
		if json.Unmarshal(before.Data, &token) != nil || token.Token == "" {
			t.Fatal("exchange token missing")
		}
		v := h.load(t, "a", "restart-effect-"+uuid(), "restart-effect-room-"+uuid(), "1001")
		p := h.connect(t, v)
		p.command(t, "join", nil)
		var id string
		var body []byte
		waitRestart(t, func() bool {
			return h.db.QueryRow("SELECT o.event_id,o.body FROM gp_outbox o JOIN gp_rooms r ON o.internal_room=r.internal_id WHERE r.environment='test' AND r.app_id=? AND r.mg_id='1001' AND r.room_id=? AND o.kind<>'report_game_info' AND o.state='delivered' ORDER BY o.sequence LIMIT 1", h.f.Apps["a"].App["app_id"], v.Room).Scan(&id, &body) == nil
		})
		h.oneRestartEffect(t, id, body)
		h.restartOwned(t, "mock-a")
		fresh := newHarness(t)
		if fresh.f.Apps["a"].Admin != h.f.Apps["a"].Admin {
			t.Fatal("new harness did not receive restarted Mock admin endpoint")
		}
		if status, _ = h.invokeRestartSigned(t, exchange); status != 401 {
			t.Fatal("Mock forgot persisted callback nonce")
		}
		_, after := h.invokeRestartSigned(t, h.restartSigned(t, "a", "platform_to_app", "/callbacks/get_sstoken", requestID, raw, false))
		success(t, after)
		if !bytes.Equal(before.Data, after.Data) {
			t.Fatal("Mock exchange receipt minted a different token after restart")
		}
		profile, _ := json.Marshal(map[string]string{"ss_token": token.Token})
		_, user := h.invokeRestartSigned(t, h.restartSigned(t, "a", "platform_to_app", "/callbacks/get_user_info", "restart-profile-"+uuid(), profile, false))
		success(t, user)
		var identity struct {
			UID string `json:"uid"`
		}
		if json.Unmarshal(user.Data, &identity) != nil || identity.UID != uid {
			t.Fatal("Mock token binding lost after restart")
		}
		// A code which had no receipt before the crash must remain redeemable.
		unusedBody, _ := json.Marshal(map[string]string{"code": unredeemed})
		_, unused := h.invokeRestartSigned(t, h.restartSigned(t, "a", "platform_to_app", "/callbacks/get_sstoken", "restart-unused-"+uuid(), unusedBody, false))
		success(t, unused)
		_, effect := h.invokeRestartSigned(t, h.restartSigned(t, "a", "platform_to_app", "/callbacks/notify", id, body, true))
		success(t, effect)
		h.oneRestartEffect(t, id, body)
		// Production callbacks still authenticate against the same registered
		// public address and durable app identity after the Mock restart.
		again := h.load(t, "a", "restart-after-"+uuid(), "restart-after-room-"+uuid(), "1001")
		h.connect(t, again)
		p.command(t, "leave", nil)
	})
}
