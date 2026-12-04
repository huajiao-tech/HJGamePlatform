// mockapp is an independently implemented application backend. It intentionally
// imports no production platform contracts, DTOs, authentication or signatures.
package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/go-sql-driver/mysql"
)

type configuration struct {
	DSN         string `json:"database_dsn"`
	Environment string `json:"environment"`
	AppID       string `json:"app_id"`
	Key         string `json:"callback_key"`
	AdminToken  string `json:"admin_token"`
	Password    string `json:"password"`
	Nickname    string `json:"nickname"`
	Certificate string `json:"certificate"`
	PrivateKey  string `json:"private_key"`
	Listen      string `json:"listen"`
}
type scenario struct {
	ID    string `json:"scenario_id"`
	Match struct {
		Method string `json:"method"`
		Path   string `json:"path"`
		Call   int    `json:"call_index"`
	} `json:"match"`
	Action struct {
		Type    string          `json:"type"`
		Barrier string          `json:"barrier"`
		Body    json.RawMessage `json:"body,omitempty"`
		Status  int             `json:"status,omitempty"`
	} `json:"action"`
	Otherwise string `json:"otherwise"`
}
type application struct {
	c        configuration
	db       *sql.DB
	key      []byte
	mu       sync.Mutex
	scenario scenario
	calls    map[string]int
	barriers map[string]chan struct{}
	active   atomic.Int64
}
type user struct {
	UID      string `json:"uid"`
	Nickname string `json:"nick_name"`
	Avatar   string `json:"avatar_url"`
	Gender   string `json:"gender"`
}

func hash(b []byte) string { v := sha256.Sum256(b); return hex.EncodeToString(v[:]) }
func random() string {
	b := make([]byte, 32)
	if _, e := rand.Read(b); e != nil {
		panic("test random source unavailable")
	}
	return base64.RawURLEncoding.EncodeToString(b)
}
func respond(w http.ResponseWriter, data any, code int) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ret_code": code, "ret_msg": map[bool]string{true: "success", false: "rejected"}[code == 0], "data": data})
}

var authRE = regexp.MustCompile(`^Game-Auth app_id="([A-Za-z0-9_-]{1,128})",timestamp="([0-9]{1,16})",nonce="([A-Za-z0-9_-]{22,128})",signature="([A-Za-z0-9+/]{43}=)"$`)

func verifySignature(r *http.Request, body []byte, app, env string, key []byte, now int64) (string, bool) {
	if len(r.Header.Values("Authorization")) != 1 || len(r.Header.Values("X-Game-Request-Id")) != 1 || r.Method != "POST" || r.URL.RawQuery != "" || r.URL.RawPath != "" || r.URL.Path == "" || path.Clean(r.URL.Path) != r.URL.Path || strings.ContainsAny(r.URL.Path, "\r\n%\\") {
		return "", false
	}
	m := authRE.FindStringSubmatch(r.Header.Get("Authorization"))
	if m == nil || m[1] != app {
		return "", false
	}
	stamp, e := strconv.ParseInt(m[2], 10, 64)
	if e != nil || strconv.FormatInt(stamp, 10) != m[2] || stamp < now-300000 || stamp > now+300000 {
		return "", false
	}
	request := r.Header.Get("X-Game-Request-Id")
	if !regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`).MatchString(request) {
		return "", false
	}
	nonce, e := base64.RawURLEncoding.Strict().DecodeString(m[3])
	if e != nil || len(nonce) < 16 || len(m[3]) > 128 {
		return "", false
	}
	input := strings.Join([]string{"GP2-HMAC-SHA256-SHARED-V1", app, env, m[2], m[3], "POST", r.URL.Path, request, hash(body)}, "\n")
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(input))
	sig, e := base64.StdEncoding.Strict().DecodeString(m[4])
	return m[3], e == nil && hmac.Equal(sig, mac.Sum(nil))
}
func (a *application) verify(r *http.Request, body []byte) (string, bool) {
	a.mu.Lock()
	app := a.c.AppID
	a.mu.Unlock()
	now := time.Now().UnixMilli()
	nonce, ok := verifySignature(r, body, app, a.c.Environment, a.key, now)
	if !ok {
		return "", false
	}
	_, e := a.db.ExecContext(r.Context(), "INSERT INTO mock_nonces(nonce,expires_ms) VALUES(?,?)", nonce, now+600000)
	// Evidence correlates fresh signatures without exposing Authorization or
	// the nonce itself. Keep this independent of production signing code.
	return hash([]byte(nonce)), e == nil
}
func (a *application) mint(ctx context.Context, kind, uid string, ttl time.Duration) (string, int64, error) {
	value := random()
	until := time.Now().Add(ttl).UnixMilli()
	_, e := a.db.ExecContext(ctx, "INSERT INTO mock_tokens(token_hash,kind,uid,expires_ms) VALUES(?,?,?,?)", hash([]byte(value)), kind, uid, until)
	return value, until, e
}
func (a *application) owner(ctx context.Context, kind, value string) (string, error) {
	var uid string
	e := a.db.QueryRowContext(ctx, "SELECT uid FROM mock_tokens WHERE token_hash=? AND kind=? AND expires_ms>?", hash([]byte(value)), kind, time.Now().UnixMilli()).Scan(&uid)
	return uid, e
}
func (a *application) profile(uid string) user {
	return user{uid, a.c.Nickname, "https://example.invalid/avatar.png", ""}
}
func (a *application) public(w http.ResponseWriter, r *http.Request) {
	a.active.Add(1)
	defer a.active.Add(-1)
	if r.Method != "POST" {
		http.Error(w, "method", 405)
		return
	}
	raw, e := io.ReadAll(io.LimitReader(r.Body, 65537))
	if e != nil || len(raw) > 65536 {
		http.Error(w, "body", 400)
		return
	}
	var q map[string]json.RawMessage
	if json.Unmarshal(raw, &q) != nil {
		http.Error(w, "JSON", 400)
		return
	}
	stringField := func(key string) string { var s string; _ = json.Unmarshal(q[key], &s); return s }
	if r.URL.Path == "/app/login" {
		if stringField("password") != a.c.Password || stringField("uid") == "" {
			respond(w, nil, 2008)
			return
		}
		v, _, e := a.mint(r.Context(), "login", stringField("uid"), time.Hour)
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		respond(w, map[string]any{"access_token": v}, 0)
		return
	}
	if r.URL.Path == "/app/code" {
		auth := r.Header.Get("Authorization")
		if !strings.HasPrefix(auth, "Bearer ") {
			respond(w, nil, 2008)
			return
		}
		uid, e := a.owner(r.Context(), "login", strings.TrimPrefix(auth, "Bearer "))
		if e != nil {
			respond(w, nil, 2008)
			return
		}
		v, until, e := a.mint(r.Context(), "code", uid, 5*time.Minute)
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		respond(w, map[string]any{"code": v, "expire_date": until}, 0)
		return
	}
	if !strings.HasPrefix(r.URL.Path, "/callbacks/") {
		http.NotFound(w, r)
		return
	}
	if _, e := validateCallback(r.URL.Path, raw); e != nil {
		respond(w, nil, 2001)
		return
	}
	nonceHash, valid := a.verify(r, raw)
	request := r.Header.Get("X-Game-Request-Id")
	a.mu.Lock()
	a.calls[r.URL.Path]++
	call := a.calls[r.URL.Path]
	rule := a.scenario
	a.mu.Unlock()
	hit := valid && rule.Match.Path == r.URL.Path && rule.Match.Method == r.Method && (rule.Match.Call == 0 || rule.Match.Call == call)
	action := "normal"
	if hit {
		action = rule.Action.Type
	}
	res, e := a.db.ExecContext(r.Context(), "INSERT INTO mock_journal(path,request_id,body_hash,nonce_hash,valid_signature,action,created_ms) VALUES(?,?,?,?,?,?,?)", r.URL.Path, request, hash(raw), nonceHash, valid, action, time.Now().UnixMilli())
	if e != nil {
		http.Error(w, "storage", 503)
		return
	}
	journal, _ := res.LastInsertId()
	if !valid {
		http.Error(w, "signature", 401)
		return
	}
	barrier := func() bool {
		if !hit || rule.Action.Barrier == "" {
			return true
		}
		a.mu.Lock()
		ch := a.barriers[rule.Action.Barrier]
		if ch == nil {
			ch = make(chan struct{})
			a.barriers[rule.Action.Barrier] = ch
		}
		a.mu.Unlock()
		select {
		case <-ch:
			return true
		case <-r.Context().Done():
			return false
		case <-time.After(10 * time.Second):
			return false
		}
	}
	if hit {
		switch action {
		case "status":
			status := rule.Action.Status
			if status < 400 {
				status = 503
			}
			http.Error(w, "injected", status)
			return
		case "response":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write(rule.Action.Body)
			return
		case "bad_json":
			_, _ = w.Write([]byte("{broken"))
			return
		case "oversize":
			_, _ = w.Write(bytes.Repeat([]byte("x"), 262145))
			return
		case "block_headers":
			_ = barrier()
			<-r.Context().Done()
			return
		case "block_body":
			_, _ = w.Write([]byte("{\"ret_code\":"))
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			<-r.Context().Done()
			return
		case "disconnect":
			disconnect(w)
			return
		case "redirect":
			w.Header().Set("Location", "https://127.0.0.1:1/never")
			w.WriteHeader(302)
			return
		case "pause":
			if !barrier() {
				return
			}
		}
	}
	ctx := r.Context()
	var data any
	switch r.URL.Path {
	case "/callbacks/get_sstoken", "/callbacks/update_sstoken":
		kind := "code"
		value := stringField("code")
		if strings.HasSuffix(r.URL.Path, "update_sstoken") {
			kind = "ss"
			value = stringField("ss_token")
		}
		// The reply itself is committed with the dedupe record, so a restart
		// after a lost response returns the same token rather than minting again.
		tx, e := a.db.BeginTx(ctx, nil)
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		defer tx.Rollback()
		if _, e = tx.ExecContext(ctx, "INSERT INTO mock_receipts(request_id,body_hash,reply) VALUES(?,?,?) ON DUPLICATE KEY UPDATE request_id=request_id", request, hash(raw), []byte{}); e != nil {
			http.Error(w, "storage", 503)
			return
		}
		var reply []byte
		var digest string
		e = tx.QueryRowContext(ctx, "SELECT body_hash,reply FROM mock_receipts WHERE request_id=? FOR UPDATE", request).Scan(&digest, &reply)
		if e == nil {
			if digest != hash(raw) {
				respond(w, nil, 2007)
				return
			}
			if len(reply) > 0 {
				_, _ = w.Write(reply)
				return
			}
		}
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		var uid string
		e = tx.QueryRowContext(ctx, "SELECT uid FROM mock_tokens WHERE token_hash=? AND kind=? AND expires_ms>?", hash([]byte(value)), kind, time.Now().UnixMilli()).Scan(&uid)
		if e != nil {
			respond(w, nil, 2008)
			return
		}
		token := random()
		until := time.Now().Add(2 * time.Hour).UnixMilli()
		if _, e = tx.ExecContext(ctx, "INSERT INTO mock_tokens(token_hash,kind,uid,expires_ms) VALUES(?,'ss',?,?)", hash([]byte(token)), uid, until); e != nil {
			http.Error(w, "storage", 503)
			return
		}
		body := map[string]any{"ss_token": token, "expire_date": until}
		if kind == "code" && !(hit && action == "omit_user_info") {
			body["user_info"] = a.profile(uid)
		}
		reply, _ = json.Marshal(map[string]any{"ret_code": 0, "ret_msg": "success", "data": body})
		if _, e = tx.ExecContext(ctx, "UPDATE mock_receipts SET reply=? WHERE request_id=?", reply, request); e != nil {
			http.Error(w, "storage", 503)
			return
		}
		if tx.Commit() != nil {
			http.Error(w, "storage", 503)
			return
		}
		if hit && action == "commit_then_disconnect" {
			if !barrier() {
				return
			}
			disconnect(w)
			return
		}
		_, _ = w.Write(reply)
		return
	case "/callbacks/get_user_info":
		uid, e := a.owner(ctx, "ss", stringField("ss_token"))
		if e != nil {
			respond(w, nil, 2008)
			return
		}
		data = a.profile(uid)
	case "/callbacks/authorize_room":
		uid, e := a.owner(ctx, "ss", stringField("ss_token"))
		data = map[string]any{"allow": e == nil && uid == stringField("uid") && !strings.HasPrefix(stringField("room_id"), "denied"), "expire_date": time.Now().Add(10 * time.Minute).UnixMilli()}
	case "/callbacks/report_game_info", "/callbacks/notify":
		id := stringField("event_id")
		if id == "" {
			id = stringField("notify_id")
		}
		if id == "" || id != r.Header.Get("X-Game-Event-Id") || id != r.Header.Get("X-Game-Request-Id") {
			respond(w, nil, 2001)
			return
		}
		tx, e := a.db.BeginTx(ctx, nil)
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		defer tx.Rollback()
		_, e = tx.ExecContext(ctx, "INSERT INTO mock_effects(event_id,body_hash,effect_count) VALUES(?,?,1) ON DUPLICATE KEY UPDATE event_id=event_id", id, hash(raw))
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		var digest string
		if e = tx.QueryRowContext(ctx, "SELECT body_hash FROM mock_effects WHERE event_id=? FOR UPDATE", id).Scan(&digest); e != nil {
			http.Error(w, "storage", 503)
			return
		}
		if digest != hash(raw) {
			respond(w, nil, 2007)
			return
		}
		if _, e = tx.ExecContext(ctx, "UPDATE mock_journal SET committed=1 WHERE id=?", journal); e != nil {
			http.Error(w, "storage", 503)
			return
		}
		if tx.Commit() != nil {
			http.Error(w, "storage", 503)
			return
		}
		if hit && action == "commit_then_disconnect" {
			if !barrier() {
				return
			}
			disconnect(w)
			return
		}
	default:
		http.NotFound(w, r)
		return
	}
	respond(w, data, 0)
}
func disconnect(w http.ResponseWriter) {
	h, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "hijack unavailable", 503)
		return
	}
	c, _, e := h.Hijack()
	if e == nil {
		_ = c.Close()
	}
}
func (a *application) admin(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer "+a.c.AdminToken {
		http.Error(w, "admin", 401)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 65536)
	switch r.URL.Path {
	case "/__test/token":
		var v struct {
			UID  string `json:"uid"`
			Kind string `json:"kind"`
			TTL  int64  `json:"ttl_ms"`
		}
		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&v) != nil || v.UID == "" || (v.Kind != "code" && v.Kind != "ss") || v.TTL > 7200000 || v.TTL < -7200000 {
			http.Error(w, "fixture", 400)
			return
		}
		token, expires, e := a.mint(r.Context(), v.Kind, v.UID, time.Duration(v.TTL)*time.Millisecond)
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		respond(w, map[string]any{"token": token, "expire_date": expires}, 0)
	case "/__test/identity":
		var v struct {
			App string `json:"app_id"`
		}
		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&v) != nil || v.App == "" || a.active.Load() != 0 {
			http.Error(w, "identity", 400)
			return
		}
		a.mu.Lock()
		a.c.AppID = v.App
		a.mu.Unlock()
		respond(w, nil, 0)
	case "/__test/scenario":
		var v scenario
		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&v) != nil || v.ID == "" || v.Match.Method != "POST" || !strings.HasPrefix(v.Match.Path, "/callbacks/") || v.Otherwise != "normal" {
			http.Error(w, "scenario", 400)
			return
		}
		switch v.Action.Type {
		case "status", "response", "bad_json", "oversize", "block_headers", "block_body", "disconnect", "redirect", "pause", "commit_then_disconnect", "omit_user_info":
		default:
			http.Error(w, "unknown fault", 400)
			return
		}
		a.mu.Lock()
		a.scenario = v
		a.calls = map[string]int{}
		if v.Action.Barrier != "" {
			a.barriers[v.Action.Barrier] = make(chan struct{})
		}
		a.mu.Unlock()
		respond(w, nil, 0)
	case "/__test/barrier/release":
		var v struct {
			Name string `json:"barrier"`
		}
		if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&v) != nil {
			http.Error(w, "barrier", 400)
			return
		}
		a.mu.Lock()
		ch, ok := a.barriers[v.Name]
		if ok {
			select {
			case <-ch:
			default:
				close(ch)
			}
		}
		a.mu.Unlock()
		if !ok {
			http.Error(w, "unknown barrier", 400)
			return
		}
		respond(w, nil, 0)
	case "/__test/reset":
		if r.Method != "POST" || a.active.Load() != 0 {
			http.Error(w, "requests active", 409)
			return
		}
		a.mu.Lock()
		a.scenario = scenario{}
		a.calls = map[string]int{}
		a.mu.Unlock()
		respond(w, nil, 0)
	case "/__test/journal":
		rows, e := a.db.QueryContext(r.Context(), "SELECT id,path,request_id,body_hash,nonce_hash,valid_signature,action,created_ms,committed FROM mock_journal ORDER BY id")
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		defer rows.Close()
		result := []map[string]any{}
		for rows.Next() {
			var id, stamp int64
			var path, request, digest, nonceHash, action string
			var valid, committed bool
			if rows.Scan(&id, &path, &request, &digest, &nonceHash, &valid, &action, &stamp, &committed) != nil {
				http.Error(w, "storage", 503)
				return
			}
			result = append(result, map[string]any{"id": id, "path": path, "request_id": request, "body_hash": digest, "nonce_hash": nonceHash, "valid_signature": valid, "action": action, "created_ms": stamp, "committed": committed})
		}
		respond(w, result, 0)
	case "/__test/effects":
		rows, e := a.db.QueryContext(r.Context(), "SELECT event_id,body_hash,effect_count FROM mock_effects ORDER BY event_id")
		if e != nil {
			http.Error(w, "storage", 503)
			return
		}
		defer rows.Close()
		result := []map[string]any{}
		for rows.Next() {
			var id, digest string
			var count int
			if rows.Scan(&id, &digest, &count) != nil {
				http.Error(w, "storage", 503)
				return
			}
			result = append(result, map[string]any{"event_id": id, "body_hash": digest, "effect_count": count})
		}
		respond(w, result, 0)
	default:
		http.NotFound(w, r)
	}
}
func (a *application) migrate(ctx context.Context) error {
	for _, q := range []string{
		"CREATE TABLE IF NOT EXISTS mock_tokens(token_hash CHAR(64) PRIMARY KEY,kind VARCHAR(16) NOT NULL,uid VARBINARY(200) NOT NULL,expires_ms BIGINT NOT NULL)",
		"CREATE TABLE IF NOT EXISTS mock_receipts(request_id VARBINARY(128) PRIMARY KEY,body_hash CHAR(64) NOT NULL,reply BLOB NOT NULL)",
		"CREATE TABLE IF NOT EXISTS mock_nonces(nonce VARBINARY(128) PRIMARY KEY,expires_ms BIGINT NOT NULL)",
		"CREATE TABLE IF NOT EXISTS mock_effects(event_id VARBINARY(128) PRIMARY KEY,body_hash CHAR(64) NOT NULL,effect_count INT NOT NULL)",
		"CREATE TABLE IF NOT EXISTS mock_journal(id BIGINT AUTO_INCREMENT PRIMARY KEY,path VARCHAR(256) NOT NULL,request_id VARBINARY(128) NOT NULL,body_hash CHAR(64) NOT NULL,nonce_hash CHAR(64) NOT NULL,valid_signature BOOLEAN NOT NULL,action VARCHAR(64) NOT NULL,created_ms BIGINT NOT NULL,committed BOOLEAN NOT NULL DEFAULT 0)",
	} {
		if _, e := a.db.ExecContext(ctx, q); e != nil {
			return e
		}
	}
	return nil
}
func run() error {
	path := flag.String("config", "", "private isolated mock configuration")
	ready := flag.String("ready-file", "", "private readiness output")
	flag.Parse()
	info, e := os.Lstat(*path)
	if e != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
		return errors.New("private mock config required")
	}
	raw, e := os.ReadFile(*path)
	if e != nil {
		return e
	}
	var c configuration
	if json.Unmarshal(raw, &c) != nil {
		return errors.New("invalid mock config")
	}
	dsn, e := mysql.ParseDSN(c.DSN)
	if e != nil || !strings.HasPrefix(dsn.DBName, "gp_mock_") || dsn.MultiStatements || dsn.AllowAllFiles {
		return errors.New("dedicated mock schema required")
	}
	key, e := base64.StdEncoding.Strict().DecodeString(c.Key)
	if e != nil || len(key) != 32 || len(c.AdminToken) < 32 || len(c.Password) < 16 || c.Environment != "test" {
		return errors.New("invalid mock security config")
	}
	db, e := sql.Open("mysql", c.DSN)
	if e != nil {
		return errors.New("mock database unavailable")
	}
	defer db.Close()
	db.SetMaxOpenConns(8)
	a := &application{c: c, db: db, key: key, calls: map[string]int{}, barriers: map[string]chan struct{}{}}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if e = a.migrate(ctx); e != nil {
		return e
	}
	public, e := net.Listen("tcp", c.Listen)
	if e != nil {
		return e
	}
	defer public.Close()
	admin, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		return e
	}
	defer admin.Close()
	p := &http.Server{Handler: http.HandlerFunc(a.public), ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 15 * time.Second, MaxHeaderBytes: 16384}
	m := &http.Server{Handler: http.HandlerFunc(a.admin), ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, WriteTimeout: 5 * time.Second, MaxHeaderBytes: 16384}
	done := make(chan error, 2)
	go func() { done <- p.ServeTLS(public, c.Certificate, c.PrivateKey) }()
	go func() { done <- m.Serve(admin) }()
	if *ready != "" {
		body, _ := json.Marshal(map[string]any{"address": public.Addr().String(), "admin_address": admin.Addr().String(), "pid": os.Getpid()})
		if e = os.WriteFile(*ready, body, 0600); e != nil {
			return e
		}
	}
	select {
	case <-ctx.Done():
		_ = p.Close()
		_ = m.Close()
		return nil
	case e := <-done:
		return e
	}
}
func main() {
	if e := run(); e != nil {
		fmt.Fprintln(os.Stderr, "mock application failed:", e)
		os.Exit(1)
	}
}
