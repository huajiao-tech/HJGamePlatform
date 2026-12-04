package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"example.com/game-platform-demo/internal/demo"
	"example.com/game-platform-demo/standalone/internal/harmonyassets"
	"github.com/go-sql-driver/mysql"
)

const database = "game_platform_demo"

type dbPasswords struct {
	Init, Run string
}

type appCredentials struct {
	ID            string              `json:"app_id"`
	Key           string              `json:"app_key"`
	EncryptionKey string              `json:"token_encryption_key_base64"`
	Packages      map[string][]string `json:"packages"`
	Communication struct {
		Secret string `json:"secret_base64"`
	} `json:"communication_key"`
}

var games = map[string]struct {
	module, name string
	capabilities []string
}{
	"20000001": {"billiards", "桌球", []string{"game.billiards.core"}},
	"20000002": {"gomoku", "五子棋", []string{}},
	"20000003": {"watermelon", "合成大西瓜", []string{"game_stream"}},
}

func (i installation) releases() ([]demo.WebRelease, error) {
	root := filepath.Join(i.home, "web")
	releases, err := demo.ValidateReleases(root)
	if err != nil || len(releases) != len(games) {
		return nil, errors.New("expected three complete standalone Web releases in the app image")
	}
	seen := make(map[string]bool, len(games))
	for index := range releases {
		release := &releases[index]
		if release.GameID == "" {
			release.GameID = demo.GameID
		}
		if _, supported := games[release.GameID]; !supported || seen[release.GameID] {
			return nil, errors.New("expected one Web release per game")
		}
		seen[release.GameID] = true
		expectedURL := i.publicOrigin + "/demo/web/releases/" + release.ID + "/game.zip"
		if release.Resource.URL != expectedURL {
			return nil, errors.New("Web releases must be built for " + i.publicOrigin)
		}
		var manifest demo.WebManifest
		err = loadJSON(filepath.Join(root, "releases", release.ID, "manifest.json"), &manifest)
		if err != nil || !sourceRevision.MatchString(i.buildSHA) || manifest.SourceSHA != i.buildSHA {
			return nil, errors.New("Web releases and application image must share the same source revision")
		}
	}
	return releases, nil
}

var sourceRevision = regexp.MustCompile(`^[0-9a-f]{40}$`)

func (i installation) harmonyAssets() (*harmonyassets.Assets, error) {
	if i.harmonyDirectory == "" {
		return nil, nil
	}
	return harmonyassets.Load(i.harmonyDirectory, i.publicOrigin)
}

func (i installation) prepare() error {
	if _, err := i.releases(); err != nil {
		return err
	}
	native, err := i.harmonyAssets()
	if err != nil {
		return err
	}
	for _, dir := range []string{i.path("tls"), i.dbState, i.workerState} {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
	}
	if err := i.prepareApp(); err != nil {
		return err
	}
	if err := i.prepareDB(native); err != nil {
		return err
	}
	return i.prepareTLS()
}

func (i installation) prepareDB(native *harmonyassets.Assets) error {
	passwordFile := i.path("database-passwords.json")
	var passwords dbPasswords
	if err := loadJSON(passwordFile, &passwords); errors.Is(err, os.ErrNotExist) {
		passwords = dbPasswords{Init: dbSecret(), Run: dbSecret()}
		if err = saveJSON(passwordFile, passwords); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if !dbPassword.MatchString(passwords.Init) || !dbPassword.MatchString(passwords.Run) {
		return errors.New("invalid persisted database credentials")
	}
	rootPath := filepath.Join(i.dbState, "root-password")
	if _, err := os.Stat(rootPath); errors.Is(err, os.ErrNotExist) {
		if err = save(rootPath, []byte(dbSecret()), 0600); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	// The MySQL image loads this once over its local socket during empty-volume
	// initialization. Only the init account may create tables.
	statements := fmt.Sprintf(`CREATE DATABASE game_platform_demo CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER 'demo_init'@'%%' IDENTIFIED BY '%s';
CREATE USER 'demo_run'@'%%' IDENTIFIED BY '%s';
GRANT ALL PRIVILEGES ON game_platform_demo.* TO 'demo_init'@'%%';
GRANT SELECT, INSERT, UPDATE, DELETE ON game_platform_demo.* TO 'demo_run'@'%%';
`, passwords.Init, passwords.Run)
	if err := save(filepath.Join(i.dbState, "010-demo.sql"), []byte(statements), 0444); err != nil {
		return err
	}
	template, err := os.ReadFile(filepath.Join(i.home, "platform.example.yaml"))
	if err != nil {
		return err
	}
	yaml := strings.Replace(string(template), "dns_name: localhost", "dns_name: "+i.workerDNS, 1)
	if native != nil {
		yaml = strings.ReplaceAll(yaml, "wss://127.0.0.1:8443/", "wss://"+strings.TrimPrefix(i.publicOrigin, "https://")+"/")
		yaml = strings.TrimRight(yaml, "\n") + fmt.Sprintf(`
      harmony:
        - sdk_version: %q
          runtime_version: "2.0.0"
          resource_version: "2.0.0"
          host_contract: 2
`, native.SDKVersion)
	}
	for _, account := range []struct{ user, password, config, dsn string }{
		{"demo_init", passwords.Init, "platform-init.yaml", "lobby-init.dsn"},
		{"demo_run", passwords.Run, "platform.yaml", "lobby.dsn"},
	} {
		cfg := mysql.NewConfig()
		cfg.User, cfg.Passwd, cfg.Addr, cfg.DBName = account.user, account.password, i.dbAddress, database
		cfg.Net, cfg.ParseTime = "tcp", true
		cfg.Params = map[string]string{"charset": "utf8mb4"}
		dsn := cfg.FormatDSN()
		encoded, _ := json.Marshal(dsn)
		rendered := strings.Replace(yaml, `"REPLACE_DB_DSN"`, string(encoded), 1)
		if err := save(i.path(account.config), []byte(rendered), 0600); err != nil {
			return err
		}
		if err := save(i.path(account.dsn), []byte(dsn+"\n"), 0600); err != nil {
			return err
		}
	}
	return nil
}

var dbPassword = regexp.MustCompile(`^[0-9a-f]{48}$`)

func dbSecret() string {
	var raw [24]byte
	rand.Read(raw[:])
	return hex.EncodeToString(raw[:])
}

func randomKey(size int, encoding *base64.Encoding) string {
	raw := make([]byte, size)
	rand.Read(raw)
	return encoding.EncodeToString(raw)
}

func (i installation) prepareApp() error {
	path := i.path("application.json")
	var saved appCredentials
	if err := loadJSON(path, &saved); err == nil {
		return i.checkHarmonyPackage(saved)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	var input map[string]any
	if err := loadJSON(filepath.Join(i.home, "application.example.json"), &input); err != nil {
		return err
	}
	if i.harmonyDirectory != "" {
		packages, ok := input["packages"].(map[string]any)
		if !ok {
			return errors.New("missing application package bindings")
		}
		packages["harmony"] = []string{harmonyassets.PackageID}
	}
	input["app_key"] = "pk_" + randomKey(24, base64.RawURLEncoding)
	input["communication_key"] = map[string]string{"secret_base64": randomKey(32, base64.StdEncoding)}
	input["token_encryption_key_base64"] = randomKey(32, base64.StdEncoding)
	return saveJSON(path, input)
}

func (i installation) checkHarmonyPackage(app appCredentials) error {
	packages := app.Packages["harmony"]
	if i.harmonyDirectory == "" && len(packages) == 0 || i.harmonyDirectory != "" && len(packages) == 1 && packages[0] == harmonyassets.PackageID {
		return nil
	}
	return errors.New("the saved application uses a different Harmony mode; use the same mode or an independent Compose project")
}

func (i installation) runPlatform(ctx context.Context, config, command, input string) error {
	args := append(i.platformArgs(config), "-command", command, "-actor", "compose-demo")
	if input != "" {
		args = append(args, "-input", input)
	}
	process := exec.CommandContext(ctx, filepath.Join(i.home, "bin", "game-platform-server"), args...)
	process.Stderr = os.Stderr
	if err := process.Run(); err != nil {
		return fmt.Errorf("platform %s: %w", command, err)
	}
	return nil
}

func (i installation) initialize(ctx context.Context) error {
	releases, err := i.releases()
	if err != nil {
		return err
	}
	native, err := i.harmonyAssets()
	if err != nil {
		return err
	}
	var app appCredentials
	if err = loadJSON(i.path("application.json"), &app); err != nil {
		return err
	}
	if err = i.checkHarmonyPackage(app); err != nil {
		return err
	}
	if err = i.runPlatform(ctx, "platform-init", "init-standalone-schema", ""); err != nil {
		return err
	}
	dsn, err := os.ReadFile(i.path("lobby.dsn"))
	if err != nil {
		return err
	}
	db, err := sql.Open("mysql", strings.TrimSpace(string(dsn)))
	if err != nil {
		return errors.New("invalid runtime database credentials")
	}
	defer db.Close()
	if err = i.registerApp(ctx, db, app); err != nil {
		return err
	}
	for _, release := range releases {
		if err = i.registerGame(ctx, db, app.ID, release, native); err != nil {
			return err
		}
	}
	process := i.lobbyCommand("-dsn-file", i.path("lobby-init.dsn"), "-init-lobby")
	process.Env, process.Stderr = i.lobbyEnv(app), os.Stderr
	if err = process.Run(); err != nil {
		return fmt.Errorf("initialize lobby: %w", err)
	}
	if err = i.runPlatform(ctx, "platform", "verify-runtime-schema", ""); err != nil {
		return err
	}
	if native != nil {
		fmt.Println("Standalone database, lobby and three grants per platform (Web and Harmony) are ready.")
	} else {
		fmt.Println("Standalone database, lobby and three Web grants are ready.")
	}
	return nil
}

func (i installation) registerApp(ctx context.Context, db *sql.DB, expected appCredentials) error {
	var raw []byte
	err := db.QueryRowContext(ctx, "SELECT document FROM gp_applications WHERE environment='test' AND app_id=?", expected.ID).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return i.runPlatform(ctx, "platform-init", "register", i.path("application.json"))
	}
	if err != nil {
		return fmt.Errorf("read registered application: %w", err)
	}
	var registered appCredentials
	if json.Unmarshal(raw, &registered) != nil || registered.ID != expected.ID || registered.Key != expected.Key ||
		registered.EncryptionKey != expected.EncryptionKey || registered.Communication != expected.Communication {
		return errors.New("database app credentials do not match this installation's saved credentials")
	}
	return i.checkHarmonyPackage(registered)
}

func (i installation) registerGame(ctx context.Context, db *sql.DB, appID string, release demo.WebRelease, native *harmonyassets.Assets) error {
	game := games[release.GameID]
	path := i.path("registration-input.json")
	defer os.Remove(path)
	platforms := []string{"web"}
	if native != nil {
		platforms = append(platforms, "harmony")
	}
	if err := saveJSON(path, map[string]any{
		"mg_id": release.GameID, "name": game.name, "game_key": game.module, "module": game.module,
		"content_game_id": game.module, "platforms": platforms, "capabilities": game.capabilities, "enabled": true,
	}); err != nil {
		return err
	}
	if err := i.runPlatform(ctx, "platform-init", "register-game", path); err != nil {
		return err
	}
	if err := i.registerGrant(ctx, db, path, appID, release.GameID, "0.1.0", release.Resource); err != nil {
		return err
	}
	if native != nil {
		return i.registerGrant(ctx, db, path, appID, release.GameID, native.SDKVersion, native.Resource(game.module))
	}
	return nil
}

func (i installation) registerGrant(ctx context.Context, db *sql.DB, path, appID, gameID, minimum string, resource demo.Resource) error {
	current := demo.Resource{Platform: resource.Platform}
	var enabled bool
	var storedMinimum string
	err := db.QueryRowContext(ctx, `SELECT enabled, min_sdk_version, resource_url, resource_size, resource_sha256
FROM gp_application_games WHERE app_id=? AND mg_id=? AND platform=?`, appID, gameID, resource.Platform).
		Scan(&enabled, &storedMinimum, &current.URL, &current.Size, &current.SHA256)
	if err == nil {
		if !enabled || current != resource || resource.Platform == "harmony" && storedMinimum != minimum {
			return fmt.Errorf("the saved %s grant for game %s differs from the local release; use the matching inputs", resource.Platform, gameID)
		}
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("read %s grant for game %s: %w", resource.Platform, gameID, err)
	}
	if err = saveJSON(path, map[string]any{
		"app_id": appID, "mg_id": gameID, "platform": resource.Platform, "enabled": true,
		"min_sdk_version": minimum, "revision": 0, "resource": resource,
	}); err != nil {
		return err
	}
	return i.runPlatform(ctx, "platform-init", "put-application-game", path)
}
