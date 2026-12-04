package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"example.com/game-platform-demo/standalone/internal/harmonyassets"
)

const origin = "https://127.0.0.1:8443"
const platformURL = "http://127.0.0.1:8788"

type installation struct {
	home, state, dbState, workerState string
	dbAddress, workerDNS, listen      string
	buildSHA                          string
	publicOrigin, harmonyDirectory    string
}

func installConfig() installation {
	harmonyDirectory := os.Getenv("DEMO_HARMONY_RESOURCES")
	publicOrigin := origin
	if harmonyDirectory != "" {
		publicOrigin = env("DEMO_PUBLIC_ORIGIN", origin)
	}
	return installation{
		home:             env("DEMO_HOME", "/opt/demo"),
		state:            env("DEMO_STATE_DIR", "/state"),
		dbState:          env("DEMO_DB_STATE_DIR", "/db-state"),
		workerState:      env("DEMO_WORKER_STATE_DIR", "/worker-state"),
		dbAddress:        env("DEMO_DB_ADDRESS", "db:3306"),
		workerDNS:        env("DEMO_WORKER_DNS", "billiards-worker"),
		listen:           env("DEMO_LISTEN", ":8443"),
		buildSHA:         os.Getenv("DEMO_BUILD_SHA"),
		publicOrigin:     publicOrigin,
		harmonyDirectory: harmonyDirectory,
	}
}

func env(name, fallback string) string {
	if value := os.Getenv(name); value != "" {
		return value
	}
	return fallback
}

func (i installation) path(name string) string { return filepath.Join(i.state, name) }

func (i installation) platformArgs(kind string) []string {
	return []string{"-standalone", "-config", i.path(kind + ".yaml")}
}

func (i installation) lobbyCommand(args ...string) *exec.Cmd {
	return exec.Command(filepath.Join(i.home, "bin", "standalone-lobby"), args...)
}

func (i installation) lobbyEnv(app appCredentials) []string {
	return append(os.Environ(),
		"DEMO_ENV=test", "DEMO_LISTEN="+i.listen,
		"DEMO_PUBLIC_ORIGIN="+i.publicOrigin, "DEMO_PLATFORM_ORIGIN="+i.publicOrigin,
		"DEMO_WEB_ROOT="+filepath.Join(i.home, "web"),
		"DEMO_APP_ID="+app.ID, "DEMO_APP_KEY="+app.Key,
		"DEMO_COMMUNICATION_KEY_BASE64="+app.Communication.Secret,
	)
}

func (i installation) health(url string, useTLS bool) error {
	client := &http.Client{Timeout: 4 * time.Second}
	if useTLS {
		certificate, err := os.ReadFile(i.path("tls/ca.crt"))
		if err != nil {
			return errors.New("local HTTPS CA unavailable")
		}
		roots := x509.NewCertPool()
		if !roots.AppendCertsFromPEM(certificate) {
			return errors.New("invalid local HTTPS CA")
		}
		client.Transport = &http.Transport{TLSClientConfig: &tls.Config{
			RootCAs: roots, MinVersion: tls.VersionTLS12,
		}}
	}
	response, err := client.Get(url)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("readiness check returned %s", response.Status)
	}
	return nil
}

func replaceProcess(command *exec.Cmd) error {
	return syscall.Exec(command.Path, command.Args, command.Environ())
}

func run() error {
	if len(os.Args) != 2 {
		return errors.New("usage: compose-demo prepare|init|platform|lobby|platform-health|lobby-health")
	}
	i := installConfig()
	if !harmonyassets.ExactHTTPSOrigin(i.publicOrigin) {
		return errors.New("Harmony requires an exact public HTTPS origin")
	}
	switch os.Args[1] {
	case "prepare":
		return i.prepare()
	case "init":
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		return i.initialize(ctx)
	case "platform":
		args := append(i.platformArgs("platform"), "-listen", "127.0.0.1:8788", "-origins", i.publicOrigin, "-worker-pool-size", "1")
		command := exec.Command(filepath.Join(i.home, "bin", "game-platform-server"), args...)
		command.Env = append(os.Environ(), "BILLIARDS_BUILD_SHA="+i.buildSHA)
		return replaceProcess(command)
	case "lobby":
		var app appCredentials
		if err := loadJSON(i.path("application.json"), &app); err != nil {
			return err
		}
		if err := i.checkHarmonyPackage(app); err != nil {
			return err
		}
		command := i.lobbyCommand("-dsn-file", i.path("lobby.dsn"), "-platform-upstream", platformURL,
			"-tls-cert", i.path("tls/lobby.crt"), "-tls-key", i.path("tls/lobby.key"), "-ca-file", i.path("tls/ca.crt"))
		if i.harmonyDirectory != "" {
			command.Args = append(command.Args, "-harmony-resources", i.harmonyDirectory, "-platform-client-origin", origin)
		}
		command.Env = i.lobbyEnv(app)
		return replaceProcess(command)
	case "platform-health":
		return i.health(platformURL+"/v2/readyz", false)
	case "lobby-health":
		return i.health(origin+"/demo/readyz", true)
	default:
		return errors.New("unknown Compose Demo command")
	}
}

func loadJSON(path string, target any) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err = json.Unmarshal(raw, target); err != nil {
		return fmt.Errorf("invalid JSON in %s", filepath.Base(path))
	}
	return nil
}

func saveJSON(path string, value any) error {
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return save(path, raw, 0600)
}

func save(path string, raw []byte, mode os.FileMode) error {
	file, err := os.CreateTemp(filepath.Dir(path), ".demo-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err = file.Write(raw); err != nil {
		file.Close()
		return err
	}
	if err = file.Chmod(mode); err != nil {
		file.Close()
		return err
	}
	if err = file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
