//go:build legacy_platform_schema

package platformexternal

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/room"
	_ "github.com/go-sql-driver/mysql"
	"github.com/gorilla/websocket"
	"google.golang.org/protobuf/proto"
)

type fixture struct {
	PlatformURL    string                `json:"platform_url"`
	CA             string                `json:"ca_file"`
	Apps           map[string]appFixture `json:"apps"`
	Versions       map[string]any        `json:"versions"`
	PlatformConfig string                `json:"platform_config"`
	PlatformBinary string                `json:"platform_binary"`
	DSN            string                `json:"database_dsn"`
}
type appFixture struct {
	App        map[string]any `json:"app"`
	Public     string         `json:"public_url"`
	Admin      string         `json:"admin_url"`
	AdminToken string         `json:"admin_token"`
	Password   string         `json:"password"`
	Key        string         `json:"signing_key"`
}
type envelope struct {
	Code    int             `json:"ret_code"`
	Message string          `json:"ret_msg"`
	Data    json.RawMessage `json:"data"`
}
type session struct {
	ID     string `json:"session_id"`
	Ticket string `json:"ticket"`
	Room   string `json:"room_id"`
	Game   string `json:"mg_id"`
	User   struct {
		UID  string `json:"uid"`
		Name string `json:"nick_name"`
	} `json:"user_info"`
}
type harness struct {
	f      fixture
	client *http.Client
	tls    *tls.Config
	db     *sql.DB
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	p := os.Getenv("GP_EXTERNAL_CONFIG")
	info, e := os.Stat(p)
	if e != nil || info.Mode().Perm() != 0600 {
		t.Fatal("GP_EXTERNAL_CONFIG must identify the runner's private fixture; run scripts/test-platform-external.py")
	}
	raw, e := os.ReadFile(p)
	if e != nil {
		t.Fatal("fixture read failed")
	}
	var f fixture
	if json.Unmarshal(raw, &f) != nil || !strings.HasPrefix(f.PlatformURL, "https://127.0.0.1:") {
		t.Fatal("invalid isolated fixture")
	}
	ca, e := os.ReadFile(f.CA)
	if e != nil {
		t.Fatal("CA read failed")
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		t.Fatal("CA decode failed")
	}
	tlsConfig := &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	db, e := sql.Open("mysql", f.DSN)
	if e != nil {
		t.Fatal("fixture DB failed")
	}
	t.Cleanup(func() { db.Close() })
	transport := &http.Transport{TLSClientConfig: tlsConfig}
	t.Cleanup(transport.CloseIdleConnections)
	return &harness{f, &http.Client{Transport: transport, Timeout: 6 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, tlsConfig, db}
}
func (h *harness) post(t *testing.T, url string, body any, token string) envelope {
	t.Helper()
	raw, e := json.Marshal(body)
	if e != nil {
		t.Fatal("request encoding")
	}
	r, e := http.NewRequest("POST", url, bytes.NewReader(raw))
	if e != nil {
		t.Fatal("request")
	}
	r.Header.Set("Content-Type", "application/json")
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	var response *http.Response
	deadline := time.Now().Add(5 * time.Second)
	for {
		r.Body = io.NopCloser(bytes.NewReader(raw))
		response, e = h.client.Do(r)
		if e != nil {
			t.Fatalf("request failed: %T", e)
		}
		// A preceding async notify can still be finishing. The Mock correctly
		// refuses reset while requests are active; wait instead of leaking the
		// scenario into the next test or bypassing its active-request guard.
		if response.StatusCode != http.StatusConflict || !strings.HasSuffix(url, "/__test/reset") || time.Now().After(deadline) {
			break
		}
		_, _ = io.Copy(io.Discard, response.Body)
		response.Body.Close()
		time.Sleep(25 * time.Millisecond)
	}
	defer response.Body.Close()
	var result envelope
	if json.NewDecoder(response.Body).Decode(&result) != nil {
		t.Fatalf("response envelope invalid (HTTP %d)", response.StatusCode)
	}
	return result
}
func success(t *testing.T, r envelope) {
	t.Helper()
	if r.Code != 0 {
		t.Fatalf("expected success, code=%d message=%s", r.Code, r.Message)
	}
}
func (h *harness) code(t *testing.T, app, uid string) string {
	t.Helper()
	a := h.f.Apps[app]
	r := h.post(t, a.Public+"/app/login", map[string]string{"uid": uid, "password": a.Password}, "")
	success(t, r)
	var login struct {
		Token string `json:"access_token"`
	}
	if json.Unmarshal(r.Data, &login) != nil {
		t.Fatal("login decode")
	}
	r = h.post(t, a.Public+"/app/code", map[string]any{}, login.Token)
	success(t, r)
	var code struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(r.Data, &code)
	if code.Code == "" {
		t.Fatal("empty code")
	}
	return code.Code
}
func (h *harness) request(app, uid, roomID, game, code string) map[string]any {
	a := h.f.Apps[app].App
	q := map[string]any{"app_id": a["app_id"], "app_key": a["app_key"], "environment": "test", "uid": uid, "room_id": roomID, "mg_id": game, "code": code, "client_id": "client-" + uuid(), "platform": "android", "package_id": "local.fixture"}
	for k, v := range h.f.Versions {
		q[k] = v
	}
	return q
}
func (h *harness) load(t *testing.T, app, uid, roomID, game string) session {
	t.Helper()
	code := h.code(t, app, uid)
	r := h.post(t, h.f.PlatformURL+"/v2/sdk/session", h.request(app, uid, roomID, game, code), "")
	success(t, r)
	var v session
	if json.Unmarshal(r.Data, &v) != nil || v.Ticket == "" || v.ID == "" {
		t.Fatal("session incomplete")
	}
	if bytes.Contains(r.Data, []byte("ss_token")) || bytes.Contains(r.Data, []byte("internal_room")) {
		t.Fatal("private identity leaked")
	}
	return v
}
func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	s := hex.EncodeToString(b)
	return s[:8] + "-" + s[8:12] + "-" + s[12:16] + "-" + s[16:20] + "-" + s[20:]
}
func (h *harness) admin(t *testing.T, app, path string, body any) {
	t.Helper()
	a := h.f.Apps[app]
	success(t, h.post(t, a.Admin+path, body, a.AdminToken))
}
func (h *harness) adminData(t *testing.T, app, path string, target any) {
	t.Helper()
	a := h.f.Apps[app]
	r, e := http.NewRequest("GET", a.Admin+path, nil)
	if e != nil {
		t.Fatal("admin evidence request")
	}
	r.Header.Set("Authorization", "Bearer "+a.AdminToken)
	resp, e := h.client.Do(r)
	if e != nil {
		t.Fatal("admin evidence transport")
	}
	defer resp.Body.Close()
	var result envelope
	if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&result) != nil {
		t.Fatal("admin evidence envelope")
	}
	success(t, result)
	if json.Unmarshal(result.Data, target) != nil {
		t.Fatal("admin evidence data")
	}
}
func (h *harness) journal(t *testing.T, app string) []map[string]any {
	t.Helper()
	var rows []map[string]any
	h.adminData(t, app, "/__test/journal", &rows)
	return rows
}

type peer struct {
	conn    *websocket.Conn
	session session
	state   room.Room
}

func (h *harness) connect(t *testing.T, s session) *peer {
	t.Helper()
	dialer := websocket.Dialer{TLSClientConfig: h.tls, HandshakeTimeout: 5 * time.Second}
	c, _, e := dialer.Dial(strings.Replace(h.f.PlatformURL, "https:", "wss:", 1)+"/v2/ws", http.Header{"Origin": []string{h.f.PlatformURL}})
	if e != nil {
		t.Fatal("WSS connect")
	}
	t.Cleanup(func() { c.Close() })
	p := &peer{conn: c, session: s}
	p.send(t, map[string]any{"type": "auth", "requestId": uuid(), "sessionId": s.ID, "token": s.Ticket})
	authenticated := p.until(t, "authenticated", "")
	var mode pb.Versions
	if json.Unmarshal(authenticated["mode"], &mode) != nil || !proto.Equal(&mode, room.CurrentVersions()) {
		t.Fatal("first authentication mode differs from authoritative computation")
	}
	p.until(t, "state", "")
	return p
}
func (p *peer) send(t *testing.T, value map[string]any) {
	t.Helper()
	value["hostContract"] = 2
	if p.conn.WriteJSON(value) != nil {
		t.Fatal("WSS send")
	}
}
func (p *peer) until(t *testing.T, kind, request string) map[string]json.RawMessage {
	t.Helper()
	return p.untilBefore(t, kind, request, time.Now().Add(8*time.Second))
}
func (p *peer) untilBefore(t *testing.T, kind, request string, deadline time.Time) map[string]json.RawMessage {
	t.Helper()
	_ = p.conn.SetReadDeadline(deadline)
	for {
		_, raw, e := p.conn.ReadMessage()
		if e != nil {
			t.Fatal("WSS read timed out/closed")
		}
		var v map[string]json.RawMessage
		if json.Unmarshal(raw, &v) != nil {
			t.Fatal("WSS JSON")
		}
		var typ, rid string
		_ = json.Unmarshal(v["type"], &typ)
		_ = json.Unmarshal(v["requestId"], &rid)
		if typ == "error" {
			var code string
			_ = json.Unmarshal(v["code"], &code)
			t.Fatalf("unexpected WSS error %s", code)
		}
		if typ == "state" {
			if json.Unmarshal(v["state"], &p.state) != nil {
				t.Fatal("state decode")
			}
		}
		if typ == kind && (request == "" || request == rid) {
			return v
		}
	}
}
func (p *peer) sync(t *testing.T) {
	id := uuid()
	p.send(t, map[string]any{"type": "sync", "requestId": id, "roomId": p.session.Room})
	p.until(t, "state", id)
}
func (p *peer) prepareCommand(t *testing.T, kind string) map[string]any {
	t.Helper()
	p.sync(t)
	return map[string]any{"kind": kind, "roomId": p.session.Room, "matchId": p.state.MatchID, "operationId": p.state.MatchID + "." + uuid(), "expectedRevision": p.state.Revision, "turnId": p.state.TurnID}
}
func (p *peer) applyCommand(t *testing.T, q map[string]any) json.RawMessage {
	t.Helper()
	id := uuid()
	p.send(t, map[string]any{"type": "command", "requestId": id, "command": q})
	message := p.until(t, "ack", id)
	ack := append(json.RawMessage(nil), message["ack"]...)
	var receipt room.Acknowledgment
	if json.Unmarshal(ack, &receipt) != nil || receipt.OperationID != q["operationId"] || receipt.AcceptedRevision == 0 {
		t.Fatal("command receipt is incomplete")
	}
	p.until(t, "state", "")
	return ack
}
func (p *peer) command(t *testing.T, kind string, ready *bool) {
	t.Helper()
	q := p.prepareCommand(t, kind)
	if ready != nil {
		q["ready"] = *ready
	}
	p.applyCommand(t, q)
}
func (p *peer) awaitState(t *testing.T, deadline time.Time, accept func(room.Room) bool) {
	t.Helper()
	for !accept(p.state) {
		p.untilBefore(t, "state", "", deadline)
	}
}
func (p *peer) result(t *testing.T, match string) room.Result {
	t.Helper()
	id := uuid()
	p.send(t, map[string]any{"type": "result", "requestId": id, "roomId": p.session.Room, "matchId": match})
	message := p.until(t, "result", id)
	var result room.Result
	if json.Unmarshal(message["result"], &result) != nil || result.MatchID != match {
		t.Fatal("historical result decode or identity")
	}
	return result
}
func (h *harness) rejectWebSocketTicket(t *testing.T, s session) {
	t.Helper()
	dialer := websocket.Dialer{TLSClientConfig: h.tls, HandshakeTimeout: 5 * time.Second}
	c, _, e := dialer.Dial(strings.Replace(h.f.PlatformURL, "https:", "wss:", 1)+"/v2/ws", http.Header{"Origin": []string{h.f.PlatformURL}})
	if e != nil {
		t.Fatal("rejected-ticket WSS connect")
	}
	defer c.Close()
	id := uuid()
	if c.WriteJSON(map[string]any{"type": "auth", "requestId": id, "hostContract": 2, "sessionId": s.ID, "token": s.Ticket}) != nil {
		t.Fatal("rejected-ticket WSS send")
	}
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	var response struct {
		Type    string `json:"type"`
		Request string `json:"requestId"`
		Code    string `json:"code"`
	}
	if c.ReadJSON(&response) != nil || response.Type != "error" || response.Request != id || response.Code != "needs_auth" {
		t.Fatal("previous HTTPS recovery ticket was accepted by WSS")
	}
}

func TestExternalCore(t *testing.T) {
	h := newHarness(t)
	t.Run("AUTH-01_ScopeAndFullGame", func(t *testing.T) {
		roomID := "房间-" + uuid()
		a := h.load(t, "a", "用户-一", roomID, "1001")
		b := h.load(t, "b", "用户-一", roomID, "1001")
		if a.User.Name == b.User.Name {
			t.Fatal("application profiles leaked")
		}
		first := h.connect(t, a)
		other := h.connect(t, b)
		first.command(t, "join", nil)
		if first.state.Seats[0] != "用户-一" || first.state.ID != roomID {
			t.Fatal("external identities not mapped")
		}
		other.sync(t)
		if other.state.Seats[0] != "" {
			t.Fatal("cross application seat")
		}
		second := h.connect(t, h.load(t, "a", "用户-二", roomID, "1001"))
		second.command(t, "join", nil)
		yes := true
		first.command(t, "ready", &yes)
		second.command(t, "ready", &yes)
		first.command(t, "start", nil)
		if first.state.Phase != room.Aiming {
			t.Fatal("real Worker did not start game")
		}
		match := first.state.MatchID
		observer := h.connect(t, h.load(t, "a", "旁观者", roomID, "1001"))
		if observer.state.Seat("旁观者") != -1 || observer.state.Seats != [2]string{"用户-一", "用户-二"} {
			t.Fatal("observer unexpectedly occupied a seat")
		}
		if first.state.Snapshot == nil || first.state.Snapshot.Rules == nil || first.state.Snapshot.Rules.Turn > 1 {
			t.Fatal("Worker initial snapshot incomplete")
		}
		shooter := []*peer{first, second}[first.state.Snapshot.Rules.Turn]
		shot := shooter.prepareCommand(t, "shot")
		beforeVersion := shooter.state.Snapshot.StateVersion
		// Same legal shot DTO as the existing real-Worker gateway integration:
		// server/proto/worker.proto Shot, not an angle/velocity client prediction.
		shot["shot"] = map[string]any{"dx": 0, "dy": 1, "power": .7, "top": 0, "side": 0}
		ack := shooter.applyCommand(t, shot)
		motion := shooter.state
		if motion.Phase != room.Playing || motion.Trajectory == nil || motion.Trajectory.After == nil ||
			motion.Trajectory.OperationId != shot["operationId"] || motion.Trajectory.MatchId != match ||
			len(motion.Trajectory.Frames) < 2 || motion.Trajectory.Duration <= 0 ||
			motion.PlaybackEndMS <= motion.PlaybackStartMS || motion.Snapshot.StateVersion <= beforeVersion ||
			!proto.Equal(motion.Snapshot, motion.Trajectory.After) {
			t.Fatal("real Worker shot/trajectory was not committed")
		}
		observer.awaitState(t, time.Now().Add(8*time.Second), func(r room.Room) bool { return r.Revision >= motion.Revision })
		if observer.state.MatchID != match || observer.state.PlaybackStartMS != motion.PlaybackStartMS ||
			observer.state.PlaybackEndMS != motion.PlaybackEndMS || !proto.Equal(observer.state.Trajectory, motion.Trajectory) ||
			!proto.Equal(observer.state.Snapshot, motion.Snapshot) {
			t.Fatal("observer did not receive the same authoritative Worker output")
		}
		if retry := shooter.applyCommand(t, shot); !bytes.Equal(ack, retry) {
			t.Fatal("duplicate shot changed its operation receipt")
		}
		if !proto.Equal(shooter.state.Trajectory, motion.Trajectory) || shooter.state.PlaybackEndMS != motion.PlaybackEndMS ||
			shooter.state.Snapshot.StateVersion != motion.Snapshot.StateVersion {
			t.Fatal("duplicate operation recomputed or extended the shot")
		}
		var shotCount, receiptCount int
		if e := h.db.QueryRow("SELECT COUNT(*),COALESCE(SUM(operation_id=?),0) FROM billiards_operations WHERE match_id=? AND kind='shot'", shot["operationId"], match).Scan(&shotCount, &receiptCount); e != nil || shotCount != 1 || receiptCount != 1 {
			t.Fatal("shot was not durable exactly once")
		}
		// Allow the real playback clock to finish. Do not advance SQL timestamps
		// or replace Worker physics to make this end-to-end step pass.
		deadline := time.UnixMilli(motion.PlaybackEndMS).Add(5 * time.Second)
		if time.Until(deadline) > time.Minute {
			t.Fatal("shot fixture exceeds bounded playback wait")
		}
		shooter.awaitState(t, deadline, func(r room.Room) bool { return r.Revision > motion.Revision && r.Phase != room.Playing })
		settled := shooter.state
		if settled.Phase == room.Finished || settled.TurnID != motion.TurnID+1 || !proto.Equal(settled.Snapshot, motion.Snapshot) {
			t.Fatal("unexpected shot settlement before explicit resignation")
		}
		observer.awaitState(t, time.Now().Add(8*time.Second), func(r room.Room) bool { return r.Revision >= settled.Revision })
		if observer.state.TurnID != settled.TurnID || observer.state.Phase != settled.Phase || !proto.Equal(observer.state.Snapshot, settled.Snapshot) {
			t.Fatal("observer settlement differs from authority")
		}
		resign := second.prepareCommand(t, "resign")
		resignAck := second.applyCommand(t, resign)
		if second.state.Phase != room.Finished || second.state.Result == nil || second.state.Result.Winner != "用户-一" {
			t.Fatal("authoritative result missing")
		}
		finished := second.state
		if retry := second.applyCommand(t, resign); !bytes.Equal(resignAck, retry) || second.state.Revision != finished.Revision {
			t.Fatal("duplicate resignation changed the result")
		}
		observer.awaitState(t, time.Now().Add(8*time.Second), func(r room.Room) bool { return r.Phase == room.Finished })
		if observer.state.Result == nil || *observer.state.Result != *finished.Result || observer.result(t, match) != *finished.Result {
			t.Fatal("observer result differs from immutable authority")
		}
		var count int
		if e := h.db.QueryRow("SELECT COUNT(*) FROM billiards_results WHERE match_id=?", match).Scan(&count); e != nil || count != 1 {
			t.Fatal("result not durable exactly once")
		}
		first.command(t, "rematch", nil)
		nextMatch := first.state.MatchID
		if nextMatch == match || nextMatch == "" || first.state.Phase != room.Waiting || first.state.Result != nil || first.state.Trajectory != nil || first.state.Ready != [2]bool{} {
			t.Fatal("rematch did not create a clean new round")
		}
		first.command(t, "ready", &yes)
		second.command(t, "ready", &yes)
		first.command(t, "start", nil)
		if first.state.MatchID != nextMatch || first.state.Phase != room.Aiming || first.state.TurnID != 1 || first.state.Snapshot == nil {
			t.Fatal("rematch could not start via the real Worker")
		}
		observer.sync(t)
		if observer.state.MatchID != nextMatch || observer.result(t, match) != *finished.Result {
			t.Fatal("rematch overwrote observer history")
		}
		second.command(t, "resign", nil)
		if e := h.db.QueryRow("SELECT COUNT(*) FROM billiards_results WHERE match_id IN (?,?)", match, nextMatch).Scan(&count); e != nil || count != 2 {
			t.Fatal("rematch results were not independently durable")
		}
	})
	t.Run("AUTH-03_RejectWithoutSessions", func(t *testing.T) {
		code := h.code(t, "a", "real-user")
		q := h.request("a", "wrong-user", "auth-negative-"+uuid(), "1001", code)
		r := h.post(t, h.f.PlatformURL+"/v2/sdk/session", q, "")
		if r.Message != "identity_mismatch" {
			t.Fatalf("unexpected rejection %s", r.Message)
		}
		q["uid"] = "real-user"
		q["code"] = "bad-code"
		r = h.post(t, h.f.PlatformURL+"/v2/sdk/session", q, "")
		if r.Message != "code_invalid" {
			t.Fatal("invalid code accepted")
		}
	})
	t.Run("AUTH-04_RefreshWithoutGetCode", func(t *testing.T) {
		v := h.load(t, "a", "refresh-user", "refresh-"+uuid(), "1001")
		authCalls := func() int {
			n := 0
			for _, row := range h.journal(t, "a") {
				if row["path"] == "/callbacks/get_sstoken" || row["path"] == "/callbacks/update_sstoken" || row["path"] == "/callbacks/get_user_info" {
					n++
				}
			}
			return n
		}
		before := authCalls()
		r := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		success(t, r)
		var next session
		_ = json.Unmarshal(r.Data, &next)
		if next.ID != v.ID || next.Ticket == "" || next.Ticket == v.Ticket {
			t.Fatal("ticket not rotated")
		}
		if authCalls() != before {
			t.Fatal("unnecessary application callback")
		}
		// Model a committed HTTPS response the SDK did not receive: retry with
		// the previous ticket and require the same current ticket, not rotation.
		var versionBefore, versionAfter uint64
		if h.db.QueryRow("SELECT version FROM gp_sessions WHERE session_id=?", v.ID).Scan(&versionBefore) != nil {
			t.Fatal("session version fixture")
		}
		replay := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		success(t, replay)
		var recovered session
		if json.Unmarshal(replay.Data, &recovered) != nil || recovered.ID != next.ID || recovered.Ticket != next.Ticket || recovered.Room != v.Room || recovered.Game != v.Game {
			t.Fatal("lost refresh response did not recover the same scoped ticket")
		}
		if h.db.QueryRow("SELECT version FROM gp_sessions WHERE session_id=?", v.ID).Scan(&versionAfter) != nil || versionAfter != versionBefore || authCalls() != before {
			t.Fatal("idempotent recovery changed session or called the application")
		}
		h.rejectWebSocketTicket(t, v)
		current := h.connect(t, recovered)
		current.sync(t)
		// Shorten only this isolated session's recovery window, without a
		// minute-long sleep or expiry of its valid current ticket.
		var document []byte
		if h.db.QueryRow("SELECT document FROM gp_sessions WHERE session_id=?", v.ID).Scan(&document) != nil {
			t.Fatal("recovery fixture read")
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(document, &fields) != nil {
			t.Fatal("recovery fixture decode")
		}
		fields["recovery_until"], _ = json.Marshal(time.Now().UnixMilli() - 1)
		document, _ = json.Marshal(fields)
		if _, e := h.db.Exec("UPDATE gp_sessions SET document=? WHERE session_id=?", document, v.ID); e != nil {
			t.Fatal("recovery window fixture")
		}
		bad := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		if bad.Message != "needs_auth" {
			t.Fatal("previous ticket survived its recovery window")
		}
		current.sync(t)
		// A host may close after the server rotated its ticket but before the
		// response arrived. The still-recoverable previous ticket must revoke
		// that session; a success response with zero affected rows is unsafe.
		closing := h.load(t, "a", "refresh-close-user", "refresh-close-"+uuid(), "1001")
		rotated := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": closing.ID}, closing.Ticket)
		success(t, rotated)
		var closingCurrent session
		if json.Unmarshal(rotated.Data, &closingCurrent) != nil || closingCurrent.ID != closing.ID || closingCurrent.Ticket == "" || closingCurrent.Ticket == closing.Ticket {
			t.Fatal("closing-session rotation")
		}
		success(t, h.post(t, h.f.PlatformURL+"/v2/sdk/session/destroy", map[string]string{"session_id": closing.ID}, closing.Ticket))
		for _, ticket := range []string{closing.Ticket, closingCurrent.Ticket} {
			closed := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": closing.ID}, ticket)
			if closed.Message != "needs_auth" {
				t.Fatal("destroy with previous ticket did not revoke the session")
			}
		}
		h.rejectWebSocketTicket(t, closingCurrent)
	})
	t.Run("SCOPE-04_NoAddressOverride", func(t *testing.T) {
		q := h.request("a", "x", "scope-"+uuid(), "1001", "unused")
		q["wsUrl"] = "wss://evil.invalid"
		r := h.post(t, h.f.PlatformURL+"/v2/sdk/session", q, "")
		if r.Message != "invalid_argument" {
			t.Fatal("address accepted")
		}
	})
	t.Run("SCOPE-05_OldVersionNoMutation", func(t *testing.T) {
		v := h.load(t, "a", "old-user", "version-"+uuid(), "1001")
		p := h.connect(t, v)
		before := p.state.Revision
		q := h.request("a", "old-user", v.Room, "1001", "unused")
		q["host_contract"] = 1
		r := h.post(t, h.f.PlatformURL+"/v2/sdk/session", q, "")
		if r.Message != "upgrade_required" {
			t.Fatal("old accepted")
		}
		p.sync(t)
		if p.state.Revision != before {
			t.Fatal("wrong version changed room")
		}
		r = h.post(t, h.f.PlatformURL+"/session/token", map[string]string{}, "")
		if r.Message != "upgrade_required" {
			t.Fatal("legacy issuer available")
		}
	})
	t.Run("NET-01_RetryStableIdentity", func(t *testing.T) {
		h.admin(t, "b", "/__test/scenario", map[string]any{"scenario_id": "NET-01", "match": map[string]any{"method": "POST", "path": "/callbacks/get_sstoken", "call_index": 1}, "action": map[string]any{"type": "status", "status": 503}, "otherwise": "normal"})
		defer h.admin(t, "b", "/__test/reset", map[string]any{})
		before := len(h.journal(t, "b"))
		_ = h.load(t, "b", "retry-user", "retry-"+uuid(), "1001")
		rows := h.journal(t, "b")[before:]
		var auth []map[string]any
		for _, row := range rows {
			if row["path"] == "/callbacks/get_sstoken" {
				auth = append(auth, row)
			}
		}
		if len(auth) != 2 || auth[0]["request_id"] != auth[1]["request_id"] || auth[0]["body_hash"] != auth[1]["body_hash"] {
			t.Fatal("retry identity mismatch")
		}
	})
	t.Run("SIG-02_DirectorySignatureIsolation", func(t *testing.T) {
		a := h.f.Apps["a"]
		raw := []byte(`{"platform":"android"}`)
		key, _ := base64.StdEncoding.DecodeString(a.Key)
		r, _ := http.NewRequest("POST", h.f.PlatformURL+"/v2/server/mg_list", bytes.NewReader(raw))
		nonceBytes := make([]byte, 16)
		_, _ = rand.Read(nonceBytes)
		nonce := base64.RawURLEncoding.EncodeToString(nonceBytes)
		stamp := fmt.Sprint(time.Now().UnixMilli())
		requestID := uuid()
		digest := sha256.Sum256(raw)
		canonical := strings.Join([]string{"GP2-HMAC-SHA256-SHARED-V1", a.App["app_id"].(string), "test", stamp, nonce, "POST", "/v2/server/mg_list", requestID, hex.EncodeToString(digest[:])}, "\n")
		mac := hmac.New(sha256.New, key)
		_, _ = mac.Write([]byte(canonical))
		r.Header.Set("Authorization", fmt.Sprintf(`Game-Auth app_id="%s",timestamp="%s",nonce="%s",signature="%s"`, a.App["app_id"], stamp, nonce, base64.StdEncoding.EncodeToString(mac.Sum(nil))))
		r.Header.Set("X-Game-Request-Id", requestID)
		response, e := h.client.Do(r)
		if e != nil {
			t.Fatal("signed directory request")
		}
		var result envelope
		_ = json.NewDecoder(response.Body).Decode(&result)
		response.Body.Close()
		success(t, result)
		r.Body = io.NopCloser(bytes.NewReader(raw))
		response, e = h.client.Do(r)
		if e != nil {
			t.Fatal("replay request")
		}
		_ = json.NewDecoder(response.Body).Decode(&result)
		response.Body.Close()
		if result.Message != "replay_detected" {
			t.Fatal("nonce replay accepted")
		}
	})
}

func TestExternalCallbacks(t *testing.T) {
	h := newHarness(t)
	// A prior core test can still have asynchronous callbacks queued. Drain
	// those first so call_index=1 injects the failure into this room's report.
	warmupDeadline := time.Now().Add(20 * time.Second)
	for {
		var pending int
		if h.db.QueryRow("SELECT COUNT(*) FROM gp_outbox WHERE environment='test' AND app_id=? AND state<>'delivered'", h.f.Apps["a"].App["app_id"]).Scan(&pending) != nil {
			t.Fatal("callback warmup query")
		}
		if pending == 0 {
			break
		}
		if time.Now().After(warmupDeadline) {
			t.Fatal("previous application callbacks did not drain")
		}
		time.Sleep(50 * time.Millisecond)
	}
	h.admin(t, "a", "/__test/scenario", map[string]any{"scenario_id": "EVT-02", "match": map[string]any{"method": "POST", "path": "/callbacks/report_game_info", "call_index": 1}, "action": map[string]any{"type": "commit_then_disconnect"}, "otherwise": "normal"})
	defer h.admin(t, "a", "/__test/reset", map[string]any{})
	roomID := "callback-" + uuid()
	first := h.connect(t, h.load(t, "a", "callback-one", roomID, "1001"))
	second := h.connect(t, h.load(t, "a", "callback-two", roomID, "1001"))
	first.command(t, "join", nil)
	second.command(t, "join", nil)
	yes := true
	first.command(t, "ready", &yes)
	second.command(t, "ready", &yes)
	first.command(t, "start", nil)
	match := first.state.MatchID
	second.command(t, "resign", nil)
	var internalRoom string
	if h.db.QueryRow("SELECT internal_id FROM gp_rooms WHERE environment='test' AND app_id=? AND mg_id='1001' AND room_id=?", h.f.Apps["a"].App["app_id"], roomID).Scan(&internalRoom) != nil {
		t.Fatal("callback room scope")
	}
	// Drain every callback for this room, including notifications that do not
	// carry a game_round_id. Waiting only on body LIKE match misses those.
	end := time.Now().Add(20 * time.Second)
	for {
		var pending int
		if h.db.QueryRow("SELECT COUNT(*) FROM gp_outbox WHERE internal_room=? AND state<>'delivered'", internalRoom).Scan(&pending) != nil {
			t.Fatal("outbox query")
		}
		if pending == 0 {
			break
		}
		if time.Now().After(end) {
			t.Fatal("room callbacks did not drain")
		}
		time.Sleep(50 * time.Millisecond)
	}
	type event struct {
		sequence     int64
		kind, digest string
	}
	expected := map[string]event{}
	counts := map[string]int{}
	rows, e := h.db.Query("SELECT sequence,event_id,kind,body,state FROM gp_outbox WHERE internal_room=? ORDER BY sequence", internalRoom)
	if e != nil {
		t.Fatal("outbox evidence")
	}
	for rows.Next() {
		var v event
		var id, state string
		var body []byte
		if rows.Scan(&v.sequence, &id, &v.kind, &body, &state) != nil || state != "delivered" {
			rows.Close()
			t.Fatal("outbox not fully delivered")
		}
		digest := sha256.Sum256(body)
		v.digest = hex.EncodeToString(digest[:])
		if _, duplicate := expected[id]; duplicate {
			rows.Close()
			t.Fatal("duplicate event identity")
		}
		expected[id] = v
		counts[v.kind]++
		if v.kind == "report_game_info" && !bytes.Contains(body, []byte(match)) {
			rows.Close()
			t.Fatal("report from another round")
		}
	}
	if rows.Err() != nil {
		rows.Close()
		t.Fatal("outbox iteration")
	}
	rows.Close()
	if counts["report_game_info"] != 2 || counts["room_state_changed"] == 0 || counts["room_users_changed"] == 0 {
		t.Fatal("report/notification families missing")
	}
	var effects []struct {
		ID     string `json:"event_id"`
		Digest string `json:"body_hash"`
		Count  int    `json:"effect_count"`
	}
	h.adminData(t, "a", "/__test/effects", &effects)
	seenEffects := map[string]bool{}
	for _, effect := range effects {
		want, relevant := expected[effect.ID]
		if !relevant {
			continue
		}
		if seenEffects[effect.ID] || effect.Count != 1 || effect.Digest != want.digest {
			t.Fatal("event produced a duplicate or different application effect")
		}
		seenEffects[effect.ID] = true
	}
	if len(seenEffects) != len(expected) {
		t.Fatal("delivered event has no application effect")
	}
	var journal []struct {
		ID        int64  `json:"id"`
		Path      string `json:"path"`
		Request   string `json:"request_id"`
		Digest    string `json:"body_hash"`
		NonceHash string `json:"nonce_hash"`
		Valid     bool   `json:"valid_signature"`
		Action    string `json:"action"`
		Committed bool   `json:"committed"`
	}
	h.adminData(t, "a", "/__test/journal", &journal)
	attempts := map[string]int{}
	nonces := map[string]bool{}
	lostResponse := ""
	var lastSequence, lastJournal int64
	for _, attempt := range journal {
		want, relevant := expected[attempt.Request]
		if !relevant {
			continue
		}
		path := "/callbacks/notify"
		if want.kind == "report_game_info" {
			path = "/callbacks/report_game_info"
		}
		if attempt.ID <= lastJournal || want.sequence < lastSequence {
			t.Fatal("callbacks overtook an earlier event in the same room")
		}
		lastJournal, lastSequence = attempt.ID, want.sequence
		if attempt.Path != path || !attempt.Valid || !attempt.Committed || attempt.Digest != want.digest || len(attempt.NonceHash) != 64 || nonces[attempt.NonceHash] {
			t.Fatal("callback retry changed body/identity or did not use a fresh valid nonce")
		}
		nonces[attempt.NonceHash] = true
		attempts[attempt.Request]++
		if attempt.Action == "commit_then_disconnect" {
			if lostResponse != "" || want.kind != "report_game_info" {
				t.Fatal("unexpected lost-response injection")
			}
			lostResponse = attempt.Request
		}
	}
	if len(attempts) != len(expected) || lostResponse == "" || attempts[lostResponse] < 2 {
		t.Fatal("lost response/retry and complete ordered journal not observed")
	}
	// Recreate only the delivery clock of a previously committed event. A remote
	// rate limit is a real delivery attempt and must reach the 24h replay queue.
	h.scenario(t, "report_game_info", "response", map[string]any{"ret_code": 2015})
	if _, e := h.db.Exec("UPDATE gp_outbox SET state='pending',created_ms=?,next_ms=0,attempts=0 WHERE event_id=?", time.Now().Add(-25*time.Hour).UnixMilli(), lostResponse); e != nil {
		t.Fatal("old delivery fixture")
	}
	waitState := func(want string) {
		t.Helper()
		deadline := time.Now().Add(10 * time.Second)
		for {
			var state string
			if h.db.QueryRow("SELECT state FROM gp_outbox WHERE event_id=?", lostResponse).Scan(&state) != nil {
				t.Fatal("delivery state query")
			}
			if state == want {
				return
			}
			if time.Now().After(deadline) {
				t.Fatalf("delivery state %s, want %s", state, want)
			}
			time.Sleep(25 * time.Millisecond)
		}
	}
	waitState("replay")
	var attemptsAfter int
	if h.db.QueryRow("SELECT attempts FROM gp_outbox WHERE event_id=?", lostResponse).Scan(&attemptsAfter) != nil || attemptsAfter < 1 {
		t.Fatal("remote rate limit treated as local capacity")
	}
	h.admin(t, "a", "/__test/reset", map[string]any{})
	operate := func(action, reason string) error {
		return exec.Command(h.f.PlatformBinary, "-config", h.f.PlatformConfig, "-command", action, "-event", lostResponse, "-actor", "external-tests", "-reason", reason).Run()
	}
	if operate("replay", "local-receiver-fixed") != nil {
		t.Fatal("manual replay failed")
	}
	waitState("delivered")
	if _, e := h.db.Exec("UPDATE gp_outbox SET state='replay' WHERE event_id=?", lostResponse); e != nil {
		t.Fatal("skip fixture")
	}
	if operate("skip", "") == nil {
		t.Fatal("skip without an audit reason accepted")
	}
	waitState("replay")
	if operate("skip", "local-business-approval-reference") != nil {
		t.Fatal("explicit skip failed")
	}
	waitState("skipped")
	var reason string
	if h.db.QueryRow("SELECT reason FROM gp_audit WHERE action='skip_event' AND target=? ORDER BY id DESC LIMIT 1", lostResponse).Scan(&reason) != nil || reason != "local-business-approval-reference" {
		t.Fatal("missing durable skip reason")
	}
	h.adminData(t, "a", "/__test/effects", &effects)
	for _, effect := range effects {
		if effect.ID == lostResponse && (effect.Count != 1 || effect.Digest != expected[lostResponse].digest) {
			t.Fatal("manual replay duplicated the business effect")
		}
	}
}

func TestExternalUpgrade(t *testing.T) {
	h := newHarness(t)
	v := h.load(t, "a", "maintenance-user", "maintenance-"+uuid(), "1001")
	p := h.connect(t, v)
	p.command(t, "join", nil)
	command := func(action string) error {
		cmd := exec.Command(h.f.PlatformBinary, "-config", h.f.PlatformConfig, "-command", action, "-actor", "external-tests")
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Logf("maintenance command %s: %s", action, output)
		}
		return err
	}
	if e := command("maintain"); e != nil {
		t.Fatal("maintenance failed")
	}
	r := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
	if r.Code == 0 {
		t.Fatal("old session recovered in maintenance")
	}
	if e := command("resume"); e != nil {
		t.Fatal("resume failed")
	}
	r = h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
	if r.Code == 0 {
		t.Fatal("old epoch accepted")
	}
	next := h.load(t, "a", "maintenance-user", v.Room, "1001")
	fresh := h.connect(t, next)
	if fresh.state.Phase != room.Waiting || fresh.state.Seats[0] != "" {
		t.Fatal("upgrade resurrected old seat")
	}
}
