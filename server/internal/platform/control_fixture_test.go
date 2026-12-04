package platform

import (
	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/compute"
	"billiards.local/server/internal/gamecontract"
	billiards "billiards.local/server/internal/games/billiards"
	"billiards.local/server/internal/room"
	"billiards.local/server/internal/testutil"
	watermelongame "billiards.local/server/internal/watermelon/game"
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/go-sql-driver/mysql"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Destructive fixtures require a private DSN and an owned loopback database.
func controlDB(t *testing.T) *sql.DB {
	t.Helper()
	db, _ := controlDBWithDSN(t)
	return db
}

func controlDBWithDSN(t *testing.T) (*sql.DB, string) {
	t.Helper()
	file := os.Getenv("GAME_CONTROL_TEST_DSN_FILE")
	ciFile := os.Getenv("BILLIARDS_TEST_CONFIG_FILE")
	if file == "" && ciFile == "" {
		t.Skip("isolated MySQL not configured")
	}
	var c *mysql.Config
	var e error
	var baseName string
	if file == "" {
		// The standard CI config is independently restricted to the isolated
		// billiards_ci/billiards_test database and fixed local hosts.
		cfg, err := testutil.LoadConfig(ciFile)
		if err != nil {
			t.Fatal("isolated CI configuration required")
		}
		c, e = mysql.ParseDSN(cfg.Database.DSN)
		if e != nil {
			t.Fatal("invalid isolated CI DSN")
		}
		baseName = c.DBName
		c.DBName = "game_control_test_ci"
	} else {
		info, e := os.Lstat(file)
		if e != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 {
			t.Fatal("private test DSN file required")
		}
		raw, e := os.ReadFile(file)
		if e != nil {
			t.Fatal("test DSN unavailable")
		}
		c, e = mysql.ParseDSN(strings.TrimSpace(string(raw)))
		if e != nil {
			t.Fatal("invalid test DSN")
		}
		host, _, e := net.SplitHostPort(c.Addr)
		if e != nil || c.Net != "tcp" || host != "127.0.0.1" || !strings.HasPrefix(c.DBName, "game_control_test_") || c.MultiStatements || c.AllowAllFiles {
			t.Fatal("refusing non-isolated control database")
		}
	}
	// Connect to an existing isolated schema; CREATE/DROP are granted only for
	// this invocation's game_control_test_* schemas in the job-owned container.
	base := c.Clone()
	if file == "" {
		base.DBName = baseName
	}
	admin, e := sql.Open("mysql", base.FormatDSN())
	if e != nil {
		t.Fatal("test database open failed")
	}
	defer admin.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if e = admin.PingContext(ctx); e != nil {
		t.Fatal("test MySQL unavailable")
	}
	suffix, _ := RandomID("", 6)
	suffix = strings.NewReplacer("-", "a", "_", "b").Replace(suffix)
	name := c.DBName + "_" + suffix
	if _, e = admin.ExecContext(ctx, "CREATE DATABASE `"+name+"` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin"); e != nil {
		t.Fatal(e)
	}
	c.DBName = name
	db, e := room.Open(ctx, c.FormatDSN())
	if e != nil {
		t.Fatal("fixture database open failed")
	}
	t.Cleanup(func() {
		db.Close()
		cleanup, e := sql.Open("mysql", c.FormatDSN())
		if e != nil {
			t.Error("cleanup database unavailable")
			return
		}
		defer cleanup.Close()
		if _, e = cleanup.Exec("DROP DATABASE `" + name + "`"); e != nil {
			t.Error("fixture database cleanup failed")
		}
	})
	return db, c.FormatDSN()
}

type blockingComputer struct {
	room.Computer
	block            atomic.Bool
	started, release chan struct{}
}

func (c *blockingComputer) Execute(ctx context.Context, q *pb.ExecuteRequest) (*pb.ExecuteResponse, error) {
	r, e := c.Computer.Execute(ctx, q)
	if c.block.CompareAndSwap(true, false) {
		close(c.started)
		select {
		case <-c.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return r, e
}
func (c *blockingComputer) Initialize(ctx context.Context, v *pb.Versions) (*pb.Snapshot, error) {
	if c.Computer == nil {
		return nil, errors.New("real Worker not configured")
	}
	return c.Computer.Initialize(ctx, v)
}
func controlWorker(t *testing.T) room.Computer {
	t.Helper()
	binary := os.Getenv("BILLIARDS_WORKER_BINARY")
	if binary == "" {
		t.Skip("real C++ Worker not configured")
	}
	directory := os.Getenv("GAME_CONTROL_TEST_TLS_DIR")
	if directory == "" && os.Getenv("BILLIARDS_TEST_CONFIG_FILE") != "" {
		cfg, e := testutil.LoadConfig(os.Getenv("BILLIARDS_TEST_CONFIG_FILE"))
		if e != nil {
			t.Fatal("isolated Worker configuration required")
		}
		directory = filepath.Dir(cfg.WorkerTLS.CAFile)
	}
	if directory == "" {
		t.Fatal("private isolated Worker TLS directory required")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, binary, "127.0.0.1:0")
	cmd.Env = append(os.Environ(), "BILLIARDS_WORKER_TLS_CA="+filepath.Join(directory, "ca.crt"), "BILLIARDS_WORKER_TLS_CERT="+filepath.Join(directory, "server.crt"), "BILLIARDS_WORKER_TLS_KEY="+filepath.Join(directory, "server.key"))
	stdout, e := cmd.StdoutPipe()
	if e != nil {
		t.Fatal(e)
	}
	cmd.Stderr = io.Discard
	if e = cmd.Start(); e != nil {
		cancel()
		t.Fatal(e)
	}
	t.Cleanup(func() { cancel(); _ = cmd.Wait() })
	ready := make(chan int, 1)
	go func() {
		scan := bufio.NewScanner(stdout)
		sent := false
		for scan.Scan() {
			var row struct {
				Event string `json:"event"`
				Port  int    `json:"port"`
			}
			if !sent && json.Unmarshal(scan.Bytes(), &row) == nil && row.Event == "worker_start" {
				sent = true
				ready <- row.Port
			}
		}
		if !sent {
			ready <- 0
		}
	}()
	var port int
	select {
	case port = <-ready:
	case <-time.After(10 * time.Second):
		t.Fatal("real Worker startup timed out")
	}
	if port == 0 {
		t.Fatal("real Worker failed to start")
	}
	address := fmt.Sprintf("127.0.0.1:%d", port)
	transport, e := compute.Transport(address, filepath.Join(directory, "ca.crt"), filepath.Join(directory, "client.crt"), filepath.Join(directory, "client.key"))
	if e != nil {
		t.Fatal(e)
	}
	client, e := compute.New(address, transport)
	if e != nil {
		t.Fatal(e)
	}
	pool, e := compute.NewPool(compute.PoolConfig{Versions: room.CurrentVersions(), Wait: time.Second, InteractiveQueue: 45, DueQueue: 2, Factory: func(context.Context, compute.Endpoint) (compute.WorkerClient, error) { return client, nil }})
	if e != nil {
		client.Close()
		t.Fatal(e)
	}
	t.Cleanup(func() { pool.Close() })
	if e = pool.Reconcile(context.Background(), []compute.Endpoint{{ID: address, Address: address}}); e != nil {
		t.Fatal(e)
	}
	return pool
}

type controlFixture struct {
	roomContexts sync.Map

	t                                *testing.T
	db                               *sql.DB
	dsn                              string
	store                            *Store
	service                          *Service
	handler                          *HTTPServer
	server, callback                 *httptest.Server
	clock, tokenTTL, roomTTL         atomic.Int64
	denied, offline                  atomic.Bool
	updates                          atomic.Int64
	apps                             map[string]Application
	computer                         *blockingComputer
	sequence                         atomic.Int64
	roomContext                      atomic.Value
	blockCode                        string
	blockPath                        string
	callbackStarted, callbackRelease chan struct{}
	mu                               sync.Mutex
}

func (f *controlFixture) now() time.Time { return time.UnixMilli(f.clock.Load()) }
func newControlFixture(t *testing.T) *controlFixture {
	t.Helper()
	db, dsn := controlDBWithDSN(t)
	ctx := context.Background()
	if e := room.Migrate(ctx, db); e != nil {
		t.Fatal(e)
	}
	for _, statement := range strings.Split(watermelongame.Schema, ";") {
		if strings.TrimSpace(statement) != "" {
			if _, err := db.ExecContext(ctx, statement); err != nil {
				t.Fatal(err)
			}
		}
	}
	f := &controlFixture{t: t, db: db, dsn: dsn, apps: map[string]Application{}, computer: &blockingComputer{}}
	f.clock.Store(time.Now().UnixMilli())
	f.tokenTTL.Store(7200000)
	f.roomTTL.Store(30000)
	f.store = &Store{DB: db, Now: f.now, Environment: "test", ReleaseID: "control-test-v1"}
	if e := f.store.Migrate(ctx, "test", "control-test-v1", "test"); e != nil {
		t.Fatal(e)
	}
	f.callback = httptest.NewTLSServer(http.HandlerFunc(f.callbackHandler))
	t.Cleanup(f.callback.Close)
	root := x509.NewCertPool()
	root.AddCert(f.callback.Certificate())
	versions := Versions{SDK: "0.2.0", Runtime: "2.0.0", Resource: "1.3.2", HostContract: 2}
	game := Game{ID: "1001", Name: "Billiards", Module: "billiards", ModuleVersion: "1", Platforms: []Platform{"android"}, Capabilities: []string{"game.billiards.core"}}
	if _, e := f.store.RegisterGame(ctx, RegisteredGame{Game: game, Key: "billiards", ContentGameID: "billiards", Enabled: true}); e != nil {
		t.Fatal(e)
	}
	f.service = &Service{Store: f.store, Callbacks: NewCallbacks(&tls.Config{MinVersion: tls.VersionTLS12, RootCAs: root}), Environment: "test", Release: Release{ID: f.store.ReleaseID, Combinations: map[Platform][]Versions{"android": {versions}}, SDKReleases: map[Platform]map[string]SDKDelivery{"android": {versions.SDK: {CatalogURL: "https://content.example.test/catalog", CatalogChannel: "fixture", Games: []string{"1001"}}}}}, Now: f.now}
	module := billiards.New(room.New(db, f.computer, f.now), f.service, f.store.ExternalUsers)
	f.service.Modules = map[string]gamecontract.Module{module.Name(): module}
	u, _ := url.Parse(f.callback.URL)
	for i, id := range []string{"10000001", "10000002"} {
		encoded := func(value byte) string { return base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{value}, 32)) }
		a := Application{ID: id, Name: "Synthetic app", Environment: "test", Enabled: true, Packages: map[Platform][]string{"android": {"test.app"}}, Games: []string{"1001"}, Callbacks: Callbacks{GetToken: f.callback.URL + "/token", UpdateToken: f.callback.URL + "/update", UserInfo: f.callback.URL + "/user", AuthorizeRoom: f.callback.URL + "/authorize"}, CommunicationKey: CommunicationKey{SecretBase64: encoded(byte(1 + i*3))}, TokenEncryptionKeyID: "cipher", TokenEncryptionKey: encoded(byte(3 + i*3)), RoomPolicy: "callback", VerifiedHosts: []string{u.Hostname()}, AllowedCIDRs: []string{"127.0.0.0/8"}, CallbackConcurrency: 8}
		var e error
		a, e = f.store.Register(ctx, a, "fixture")
		if e != nil {
			t.Fatal(e)
		}
		f.apps[id] = a
		f.grant(id, "1001", "android")
	}
	var e error
	f.handler, e = NewHTTP(f.service, nil, 32)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(f.handler.Close)
	f.server = httptest.NewServer(f.handler)
	t.Cleanup(f.server.Close)
	return f
}
func (f *controlFixture) callbackHandler(w http.ResponseWriter, r *http.Request) {
	if f.offline.Load() {
		Reply(w, nil, Upstream)
		return
	}
	raw, _ := io.ReadAll(r.Body)
	sig, e := ParseSignature(r)
	if e != nil {
		Reply(w, nil, e)
		return
	}
	a, ok := f.apps[sig.AppID]
	if !ok {
		Reply(w, nil, AppDisabled)
		return
	}
	secret, e := decodeSecret(a.CommunicationKey.SecretBase64)
	if e != nil {
		Reply(w, nil, Upstream)
		return
	}
	if e = Verify(r.Context(), r, raw, "test", sig, secret, time.Now(), f.store); e != nil {
		Reply(w, nil, e)
		return
	}
	var body map[string]string
	if Decode(raw, &body) != nil {
		Reply(w, nil, Invalid)
		return
	}
	encoded := body["code"]
	if encoded == "" {
		encoded = strings.TrimPrefix(body["ss_token"], "ss.")
	}
	f.mu.Lock()
	block := encoded == f.blockCode && f.blockCode != ""
	path := f.blockPath
	if path == "" {
		path = "/token"
	}
	started, release := f.callbackStarted, f.callbackRelease
	f.mu.Unlock()
	if block && r.URL.Path == path {
		close(started)
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
	}
	var scope Scope
	decoded, e := base64.RawURLEncoding.DecodeString(encoded)
	if e != nil || json.Unmarshal(decoded, &scope) != nil || scope.AppID != sig.AppID {
		Reply(w, nil, CodeInvalid)
		return
	}
	user := UserInfo{UID: scope.UID, Nickname: "Player", Avatar: "", Gender: ""}
	switch r.URL.Path {
	case "/token":
		Reply(w, map[string]any{"ss_token": "ss." + encoded, "expire_date": f.now().UnixMilli() + f.tokenTTL.Load(), "user_info": user}, nil)
	case "/update":
		f.updates.Add(1)
		Reply(w, map[string]any{"ss_token": "ss." + encoded, "expire_date": f.now().Add(2 * time.Hour).UnixMilli()}, nil)
	case "/user":
		Reply(w, user, nil)
	case "/authorize":
		allow := !f.denied.Load() && body["uid"] == scope.UID && body["room_id"] == scope.RoomID && body["mg_id"] == scope.GameID
		data := map[string]any{"allow": allow, "expire_date": f.now().UnixMilli() + f.roomTTL.Load()}
		if value, ok := f.roomContexts.Load(scope.RoomID); ok {
			data["room_context"] = value
		} else if value := f.roomContext.Load(); value != nil {
			data["room_context"] = value
		}
		Reply(w, data, nil)
	default:
		Reply(w, nil, Unsupported)
	}
}
func (f *controlFixture) request(app, uid, external string) SessionRequest {
	a := f.apps[app]
	scope := Scope{Environment: "test", AppID: app, GameID: "1001", RoomID: external, UID: uid}
	raw, _ := json.Marshal(scope)
	return SessionRequest{AppID: app, AppKey: a.AppKey, Environment: "test", UID: uid, RoomID: external, GameID: "1001", Code: base64.RawURLEncoding.EncodeToString(raw), ClientID: "client-" + identity("", app, uid)[:16], Platform: "android", Package: "test.app", Versions: f.service.Release.Combinations["android"][0]}
}
func (f *controlFixture) load(app, uid, external string) SessionResponse {
	f.t.Helper()
	v, e := f.service.Load(context.Background(), f.request(app, uid, external))
	if e != nil {
		f.t.Fatalf("load failed: %v", e)
	}
	return v
}
func (f *controlFixture) authenticated(response SessionResponse) Session {
	f.t.Helper()
	v, e := f.service.Authenticate(context.Background(), response.ID, response.Ticket)
	if e != nil {
		f.t.Fatal(e)
	}
	return v
}
func (f *controlFixture) state(response SessionResponse) *room.Room {
	f.t.Helper()
	v := f.authenticated(response)
	m, e := f.service.module(v)
	if e != nil {
		f.t.Fatal(e)
	}
	snapshot, e := m.Snapshot(context.Background(), v.access())
	if e != nil {
		f.t.Fatal(e)
	}
	var r room.Room
	if e = json.Unmarshal(snapshot.State, &r); e != nil {
		f.t.Fatal(e)
	}
	return &r
}
func (f *controlFixture) command(response SessionResponse, kind string, modify func(*room.Command)) error {
	f.t.Helper()
	v := f.authenticated(response)
	r := f.state(response)
	n := f.sequence.Add(1)
	c := room.Command{RoomID: v.RoomID, MatchID: r.MatchID, OperationID: fmt.Sprintf("%s.%08x-0000-4000-8000-%012x", r.MatchID, n, n), ExpectedRevision: r.Revision, TurnID: r.TurnID, Kind: kind}
	if modify != nil {
		modify(&c)
	}
	raw, _ := json.Marshal(c)
	var generic gamecontract.Command
	if e := json.Unmarshal(raw, &generic); e != nil {
		return e
	}
	_, e := f.service.Command(context.Background(), v, generic)
	return e
}
func (f *controlFixture) close(app, external, request string) (RoomControlResult, error) {
	q := RoomControlRequest{GameID: "1001", RoomID: external, Reason: "host_ended"}
	raw, _ := json.Marshal(q)
	return f.service.CloseRoom(context.Background(), app, request, raw, q)
}

func (f *controlFixture) grant(app, game string, p Platform) {
	f.t.Helper()
	_, e := f.store.PutApplicationGame(context.Background(), ApplicationGame{AppID: app, GameID: game, Platform: p, Enabled: true, MinSDKVersion: "0.0.0", Resource: GameResource{URL: "https://content.example.test/" + game + ".zip", Size: 123, SHA256: strings.Repeat("a", 64), Platform: p}, UpdatedBy: "fixture"})
	if e != nil {
		f.t.Fatal(e)
	}
}
