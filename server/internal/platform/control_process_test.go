package platform

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	sharedconfig "billiards.local/server/internal/config"
	"billiards.local/server/internal/gomoku"
	"billiards.local/server/internal/testutil"
	"github.com/go-sql-driver/mysql"
	"gopkg.in/yaml.v3"
)

// Exercise the actual operator binary on a per-test database; no caller-supplied
// shared configuration or application credential is accepted by this fixture.
func TestControlSQLManagementProcesses(t *testing.T) {
	binary := os.Getenv("BILLIARDS_PLATFORM_BINARY")
	if binary == "" {
		t.Skip("built platform binary required")
	}
	f := newControlFixture(t)
	// The real server installs all game modules and validates their schemas. This
	// fixture owns a per-test database; never bootstrap a shared deployment DB.
	if err := gomoku.Bootstrap(context.Background(), f.db); err != nil {
		t.Fatal(err)
	}
	var source string
	if file := os.Getenv("GAME_CONTROL_TEST_DSN_FILE"); file != "" {
		raw, e := os.ReadFile(file)
		if e != nil {
			t.Fatal("private DSN unavailable")
		}
		source = strings.TrimSpace(string(raw))
	} else {
		cfg, e := testutil.LoadConfig(os.Getenv("BILLIARDS_TEST_CONFIG_FILE"))
		if e != nil {
			t.Fatal("isolated configuration required")
		}
		source = cfg.Database.DSN
	}
	dsn, e := mysql.ParseDSN(source)
	if e != nil {
		t.Fatal("invalid isolated DSN")
	}
	if e = f.db.QueryRow("SELECT DATABASE()").Scan(&dsn.DBName); e != nil {
		t.Fatal(e)
	}
	cfg := sharedconfig.Config{Environment: "test"}
	cfg.Database.DSN = dsn.FormatDSN()
	cfg.Development.LocalWorker = true
	cfg.WorkerDiscovery.DNSName = "127.0.0.1"
	cfg.WorkerDiscovery.Port = 50051
	cfg.WorkerDiscovery.RefreshInterval = 5 * time.Second
	cfg.WorkerDiscovery.LookupTimeout = 2 * time.Second
	cfg.Platform.Release.ID = f.service.Release.ID
	cfg.Platform.Release.Combinations = map[string][]sharedconfig.CompatibilityVersions{}
	for p, versions := range f.service.Release.Combinations {
		for _, v := range versions {
			cfg.Platform.Release.Combinations[string(p)] = append(cfg.Platform.Release.Combinations[string(p)], sharedconfig.CompatibilityVersions{SDK: v.SDK, Runtime: v.Runtime, Resource: v.Resource, HostContract: v.HostContract})
		}
	}
	cfg.Platform.Release.SDKReleases = map[string]map[string]sharedconfig.SDKDelivery{}
	for p, releases := range f.service.Release.SDKReleases {
		cfg.Platform.Release.SDKReleases[string(p)] = map[string]sharedconfig.SDKDelivery{}
		for version, policy := range releases {
			cfg.Platform.Release.SDKReleases[string(p)][version] = sharedconfig.SDKDelivery{CatalogURL: policy.CatalogURL, CatalogChannel: policy.CatalogChannel, Games: policy.Games}
		}
	}
	directory := t.TempDir()
	write := func(name string, v any) string {
		t.Helper()
		raw, e := json.Marshal(v)
		if e != nil {
			t.Fatal(e)
		}
		p := filepath.Join(directory, name)
		if e = os.WriteFile(p, raw, 0600); e != nil {
			t.Fatal(e)
		}
		return p
	}
	rawConfig, e := yaml.Marshal(cfg)
	if e != nil {
		t.Fatal(e)
	}
	config := filepath.Join(directory, "server.yaml")
	if e = os.WriteFile(config, rawConfig, 0600); e != nil {
		t.Fatal(e)
	}
	runWithEnvironment := func(ok bool, environment []string, args ...string) []byte {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, binary, append([]string{"--config", config}, args...)...)
		cmd.Env = append(os.Environ(), environment...)
		raw, e := cmd.CombinedOutput()
		if (e == nil) != ok {
			t.Fatalf("operator process result incorrect for %v", args[:min(2, len(args))])
		}
		for _, a := range f.apps {
			if strings.Contains(string(raw), a.CommunicationKey.SecretBase64) {
				t.Fatal("operator output leaked communication key")
			}
			if strings.Contains(string(raw), a.TokenEncryptionKey) {
				t.Fatal("operator output leaked cipher key")
			}
		}
		return raw
	}
	run := func(ok bool, args ...string) []byte { return runWithEnvironment(ok, nil, args...) }
	run(true, "--command", "migrate-control", "--actor", "fixture")
	run(true, "--command", "verify-schema")
	raw := run(true, "--command", "list-games")
	var games []RegisteredGame
	if json.Unmarshal(raw, &games) != nil || len(games) != 1 || games[0].ID != "1001" {
		t.Fatal("registered game catalog missing")
	}
	raw = run(true, "--command", "show-app", "--app-id", "10000001")
	var summary map[string]any
	if json.Unmarshal(raw, &summary) != nil || summary["app_id"] != "10000001" || summary["app_key"] != f.apps["10000001"].AppKey {
		t.Fatal("public application summary invalid")
	}
	gameInput := write("game.json", games[0])
	run(true, "--command", "register-game", "--actor", "fixture", "--input", gameInput)
	t.Run("put-application-game", func(t *testing.T) {
		// Catch a missing CLI adapter, a lost revision fence, or an operator
		// command that publishes resources beyond the selected authorization.
		game := RegisteredGame{Game: Game{ID: "20000003", Name: "Watermelon", Module: "watermelon", ModuleVersion: "1", Platforms: []Platform{"android", "ios", "harmony"}, Capabilities: []string{"game_stream"}}, Key: "watermelon", ContentGameID: "watermelon", Enabled: false}
		run(true, "--command", "register-game", "--actor", "fixture", "--input", write("watermelon.json", game))
		otherGrants := func() string {
			t.Helper()
			var value string
			if err := f.db.QueryRow("SELECT GROUP_CONCAT(CONCAT_WS('|',app_id,mg_id,platform,enabled,min_sdk_version,resource_url,resource_size,resource_sha256,revision,created_ms,updated_ms,updated_by) ORDER BY app_id,mg_id,platform) FROM gp_application_games WHERE mg_id <> '20000003'").Scan(&value); err != nil {
				t.Fatal(err)
			}
			return value
		}
		before := otherGrants()
		for _, p := range []Platform{"android", "ios", "harmony"} {
			t.Run(string(p), func(t *testing.T) {
				resource := GameResource{URL: "https://content.example.test/watermelon-" + string(p) + ".zip", Size: 321, SHA256: strings.Repeat("b", 64), Platform: p}
				input := map[string]any{"app_id": "10000001", "mg_id": "20000003", "platform": p, "enabled": false, "min_sdk_version": "0.3.0", "revision": 0, "resource": resource}
				call := func(ok bool) []byte {
					return run(ok, "--command", "put-application-game", "--actor", "operator-fixture", "--input", write("grant-"+string(p)+".json", input))
				}
				invalid := resource
				invalid.URL = "http://content.example.test/invalid.zip"
				input["resource"] = invalid
				call(false)
				input["resource"] = resource
				raw := call(true)
				var result struct {
					Revision uint64       `json:"revision"`
					Resource GameResource `json:"resource"`
				}
				if json.Unmarshal(raw, &result) != nil || result.Revision != 1 || result.Resource != resource {
					t.Fatal("first authorization did not report its actual resource and revision")
				}
				call(false) // Revision zero cannot overwrite the new authorization.
				if _, err := f.store.PutApplicationGame(context.Background(), ApplicationGame{AppID: "10000002", GameID: "20000003", Platform: p, Enabled: false, MinSDKVersion: "0.3.1", UpdatedBy: "other-app-fixture"}); err != nil {
					t.Fatal(err)
				}
				otherApp := func() string {
					t.Helper()
					var value string
					if err := f.db.QueryRow("SELECT JSON_ARRAY(enabled,min_sdk_version,revision,resource_url,resource_size,resource_sha256,created_ms,updated_ms,updated_by) FROM gp_application_games WHERE app_id='10000002' AND mg_id='20000003' AND platform=?", p).Scan(&value); err != nil {
						t.Fatal(err)
					}
					return value
				}
				otherBefore := otherApp()
				input["revision"], input["enabled"] = 1, true
				delete(input, "resource") // Updates retain the selected resource.
				delete(input, "enabled")
				call(false)
				input["enabled"] = true
				call(true)
				call(false)
				var enabled bool
				var minimum, actor, url string
				var revision uint64
				if err := f.db.QueryRow("SELECT enabled,min_sdk_version,updated_by,revision,resource_url FROM gp_application_games WHERE app_id='10000001' AND mg_id='20000003' AND platform=?", p).Scan(&enabled, &minimum, &actor, &revision, &url); err != nil || !enabled || minimum != "0.3.0" || actor != "operator-fixture" || revision != 2 || url != resource.URL {
					t.Fatal("authorization update lost its scope, resource or revision", err)
				}
				if otherApp() != otherBefore {
					t.Fatal("authorization command changed the same game/platform in another application")
				}
			})
		}
		if otherGrants() != before {
			t.Fatal("operator command changed another application/game authorization")
		}
	})
	t.Run("all-modules", func(t *testing.T) { exerciseYAMLServer(t, f, config) })
	loaded := f.load("10000001", "alice", "operator-room")
	app := f.apps["10000001"]
	input := write("application.json", app)
	run(false, "--command", "register", "--actor", "fixture", "--input", input)
	app.Enabled = false
	input = write("application.json", app)
	run(true, "--command", "update-app", "--actor", "fixture", "--input", input)
	run(false, "--command", "update-app", "--actor", "fixture", "--input", input)
	run(true, "--command", "drain-app", "--actor", "fixture", "--app-id", app.ID)
	info, e := f.service.RoomInfo(context.Background(), app.ID, RoomControlRequest{GameID: "1001", RoomID: "operator-room"})
	if e != nil || info.State != "closed" {
		t.Fatal("operator drain did not close business room")
	}
	if _, e = f.service.Authenticate(context.Background(), loaded.ID, loaded.Ticket); e == nil {
		t.Fatal("operator drain left active session")
	}
	run(false, "--command", "maintain", "--actor", "fixture")
	run(false, "--command", "resume", "--actor", "fixture")

	// Missing Gomoku tables must block the default runtime, but not an
	// explicitly isolated TEST runtime. Only this fixture's database is changed.
	run(true, "--command", "verify-runtime-schema")
	if _, e = f.db.Exec("DROP TABLE gomoku_rooms"); e != nil {
		t.Fatal(e)
	}
	if raw := run(false, "--command", "verify-runtime-schema"); !strings.Contains(string(raw), "gomoku") {
		t.Fatal("default runtime did not enforce Gomoku schema")
	}
	isolation := []string{"GAME_PLATFORM_GOMOKU_DISABLED=true"}
	runWithEnvironment(true, isolation, "--command", "verify-runtime-schema")
	// The preceding management checks disabled this application; re-enable it
	// only in this private fixture before exercising the real isolated runtime.
	app.Enabled = true
	app.Revision++
	run(true, "--command", "update-app", "--actor", "fixture", "--input", write("application.json", app))
	t.Run("without-gomoku", func(t *testing.T) {
		isolatedConfig := filepath.Join(t.TempDir(), "server.yaml")
		if err := os.WriteFile(isolatedConfig, rawConfig, 0600); err != nil {
			t.Fatal(err)
		}
		exerciseYAMLServer(t, f, isolatedConfig, isolation...)
	})
	if _, e = f.db.Exec("DROP TABLE billiards_rooms"); e != nil {
		t.Fatal(e)
	}
	runWithEnvironment(false, isolation, "--command", "verify-runtime-schema")
}
