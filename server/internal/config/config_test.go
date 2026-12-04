package config

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func fixture(t *testing.T) (string, map[string]any) {
	t.Helper()
	dir := t.TempDir()
	for _, name := range []string{"ca.crt", "client.crt", "client.key"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("synthetic fixture file"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	key := base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))
	return filepath.Join(dir, "config.yaml"), map[string]any{
		"environment": "test", "database": map[string]any{"dsn": "fixture:sensitive-fixture@tcp(127.0.0.1:3306)/billiards_ci"},
		"auth":             map[string]any{"signing_key_b64": key, "lifecycle_key_b64": key},
		"worker_discovery": map[string]any{"dns_name": "billiards-worker.example.test", "port": 50051, "refresh_interval": "5s", "lookup_timeout": "2s"},
		"worker_tls":       map[string]any{"server_name": "billiards-worker", "ca_file": "ca.crt", "client_cert_file": "client.crt", "client_key_file": "client.key"},
	}
}
func saveFixture(t *testing.T, path string, value map[string]any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
}
func TestStrictPrivateConfigurationAndEnvironment(t *testing.T) {
	path, value := fixture(t)
	saveFixture(t, path, value)
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(c.SigningKey, bytes.Repeat([]byte{7}, 32)) || len(c.LifecycleKey) != 32 {
		t.Fatal("key bytes were not decoded losslessly")
	}
	for _, tc := range []struct {
		build, business string
		local, want     bool
	}{
		{"test", "test", false, true}, {"", "", true, true}, {"", "", false, false}, {"prod", "prod", false, false}, {"test", "prod", false, false},
	} {
		if (c.ValidateEnvironment(tc.build, tc.business, tc.local) == nil) != tc.want {
			t.Fatal("environment validation accepted a mismatch")
		}
	}
}
func TestInvalidConfigurationDoesNotExposeContents(t *testing.T) {
	for _, name := range []string{"unknown", "bad-dns", "bad-port", "bad-refresh", "bad-timeout", "bad-server-name", "missing-discovery", "bad-environment", "missing-database", "unsafe-driver", "bad-key", "short-key", "escaping-reference", "absolute-reference", "symlink-reference", "configuration-permissions", "key-permissions", "multiple-documents", "duplicate-field", "invalid-syntax"} {
		t.Run(name, func(t *testing.T) {
			path, value := fixture(t)
			switch name {
			case "bad-dns":
				value["worker_discovery"].(map[string]any)["dns_name"] = "sensitive-fixture.example.test:50051"
			case "bad-port":
				value["worker_discovery"].(map[string]any)["port"] = 80
			case "bad-refresh":
				value["worker_discovery"].(map[string]any)["refresh_interval"] = "0s"
			case "bad-timeout":
				value["worker_discovery"].(map[string]any)["lookup_timeout"] = "30s"
			case "bad-server-name":
				value["worker_tls"].(map[string]any)["server_name"] = "sensitive-fixture"
			case "missing-discovery":
				delete(value, "worker_discovery")
			case "unknown":
				value["sensitive-fixture"] = true
			case "bad-environment":
				value["environment"] = "sensitive-fixture"
			case "missing-database":
				value["database"] = map[string]any{"dsn": "fixture:sensitive-fixture@tcp(127.0.0.1:3306)/"}
			case "unsafe-driver":
				value["database"] = map[string]any{"dsn": "fixture:sensitive-fixture@tcp(127.0.0.1:3306)/billiards_ci?multiStatements=true"}
			case "bad-key":
				value["auth"].(map[string]any)["signing_key_b64"] = "sensitive-fixture"
			case "short-key":
				value["auth"].(map[string]any)["lifecycle_key_b64"] = "eA=="
			case "escaping-reference":
				value["worker_tls"].(map[string]any)["ca_file"] = "../sensitive-fixture"
			case "absolute-reference":
				value["worker_tls"].(map[string]any)["ca_file"] = "/sensitive-fixture"
			case "symlink-reference":
				outside := filepath.Join(t.TempDir(), "ca.crt")
				os.WriteFile(outside, []byte("sensitive-fixture"), 0600)
				link := filepath.Join(filepath.Dir(path), "link.crt")
				if err := os.Symlink(outside, link); err != nil {
					t.Fatal(err)
				}
				value["worker_tls"].(map[string]any)["ca_file"] = "link.crt"
			}
			saveFixture(t, path, value)
			switch name {
			case "configuration-permissions":
				os.Chmod(path, 0644)
			case "key-permissions":
				os.Chmod(filepath.Join(filepath.Dir(path), "client.key"), 0644)
			case "multiple-documents":
				raw, _ := os.ReadFile(path)
				os.WriteFile(path, append(raw, []byte("\n---\nenvironment: sensitive-fixture\n")...), 0600)
			case "duplicate-field":
				os.WriteFile(path, []byte("environment: test\nenvironment: sensitive-fixture\n"), 0600)
			case "invalid-syntax":
				os.WriteFile(path, []byte("database: [sensitive-fixture"), 0600)
			}
			_, err := Load(path)
			if err == nil {
				t.Fatal("invalid configuration accepted")
			}
			if strings.Contains(err.Error(), "sensitive-fixture") {
				t.Fatal("configuration contents exposed in error")
			}
		})
	}
}

func TestBootstrapRefusesSharedDatabase(t *testing.T) {
	path, value := fixture(t)
	for _, dsn := range []string{"fixture:fixture@tcp(192.0.2.10:3306)/billiards_test", "fixture:fixture@tcp(127.0.0.1:3306)/shared_games"} {
		value["database"].(map[string]any)["dsn"] = dsn
		saveFixture(t, path, value)
		c, err := Load(path)
		if err != nil {
			t.Fatal(err)
		}
		if c.RequireIsolatedDatabase() == nil {
			t.Fatal("shared target accepted for bootstrap")
		}
	}
	value["database"].(map[string]any)["dsn"] = "fixture:fixture@tcp(127.0.0.1:3306)/billiards_test"
	saveFixture(t, path, value)
	c, err := Load(path)
	if err != nil || c.RequireIsolatedDatabase() != nil {
		t.Fatal("isolated fixture rejected")
	}
	c.Environment = "prod"
	if c.ValidateEnvironment("prod", "prod", true) == nil {
		t.Fatal("production accepted development authentication")
	}
}
