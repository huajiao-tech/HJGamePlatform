package config

import (
	"strings"
	"testing"
)

func platformFixture(t *testing.T) (string, map[string]any) {
	t.Helper()
	path, value := fixture(t)
	value["platform"] = map[string]any{"release": map[string]any{"release_id": "fixture-v2.1", "combinations": map[string]any{"android": []any{map[string]any{"sdk_version": "2.0.0", "runtime_version": "2.0.0", "resource_version": "2.0.0", "host_contract": 2}}}}}
	return path, value
}
func TestPlatformReusesInfrastructureWithoutLegacyKeys(t *testing.T) {
	path, value := platformFixture(t)
	saveFixture(t, path, value)
	c, e := LoadPlatform(path)
	if e != nil {
		t.Fatal(e)
	}
	if c.Database.DSN != value["database"].(map[string]any)["dsn"] || c.WorkerTLS.ServerName != "billiards-worker" || c.Platform.Release.ID != "fixture-v2.1" {
		t.Fatal("infrastructure not preserved")
	}
	if _, e = Load(path); e != nil {
		t.Fatal("extended YAML broke the legacy reader")
	}
	delete(value, "auth")
	saveFixture(t, path, value)
	if _, e = Load(path); e == nil {
		t.Fatal("legacy server no longer requires its keys")
	}
	if _, e = LoadPlatform(path); e != nil {
		t.Fatal("platform required legacy keys")
	}
	value["auth"] = map[string]any{"signing_key_b64": "invalid-legacy-key", "lifecycle_key_b64": "invalid-legacy-key"}
	saveFixture(t, path, value)
	if _, e = LoadPlatform(path); e != nil {
		t.Fatal("platform validated unused legacy keys")
	}
}
func TestPlatformRejectsInvalidCompatibilityAndDevelopment(t *testing.T) {
	for name, change := range map[string]func(map[string]any){
		"missing-policy":           func(v map[string]any) { delete(v, "platform") },
		"duplicate-game-directory": func(v map[string]any) { v["platform"].(map[string]any)["release"].(map[string]any)["games"] = []any{} },
		"wrong-contract": func(v map[string]any) {
			v["platform"].(map[string]any)["release"].(map[string]any)["combinations"] = map[string]any{"android": []any{map[string]any{"sdk_version": "2.0.0", "runtime_version": "2.0.0", "resource_version": "2.0.0", "host_contract": 1}}}
		},
		"callback-path-escape":    func(v map[string]any) { v["platform"].(map[string]any)["callback_ca_file"] = "../private-marker" },
		"production-local-worker": func(v map[string]any) { localDevelopment(v); v["environment"] = "prod" },
		"shared-local-database": func(v map[string]any) {
			localDevelopment(v)
			v["database"] = map[string]any{"dsn": "fixture:private-marker@tcp(192.0.2.10:3306)/shared_games"}
		},
	} {
		t.Run(name, func(t *testing.T) {
			path, value := platformFixture(t)
			change(value)
			saveFixture(t, path, value)
			_, e := LoadPlatform(path)
			if e == nil || strings.Contains(e.Error(), "private-marker") {
				t.Fatal("invalid configuration accepted or contents exposed")
			}
		})
	}
}

func TestPlatformReleaseMetadataIsOptional(t *testing.T) {
	for _, mode := range []string{"missing", "empty"} {
		t.Run(mode, func(t *testing.T) {
			path, value := platformFixture(t)
			release := value["platform"].(map[string]any)["release"].(map[string]any)
			if mode == "missing" {
				delete(release, "release_id")
			} else {
				release["release_id"] = ""
			}
			saveFixture(t, path, value)
			if _, err := LoadPlatform(path); err != nil {
				t.Fatal("historical release metadata blocked configuration", err)
			}
		})
	}
}

func TestPlatformWorkerPoolOverrideDoesNotAffectLegacyConfig(t *testing.T) {
	t.Setenv("BILLIARDS_WORKER_POOL_DNS", "v2-workers.example.test")
	path, value := platformFixture(t)
	saveFixture(t, path, value)
	if cfg, err := LoadPlatform(path); err != nil || cfg.WorkerDiscovery.DNSName != "v2-workers.example.test" {
		t.Fatalf("V2 Worker pool override not applied: %v", err)
	}
	if cfg, err := Load(path); err != nil || cfg.WorkerDiscovery.DNSName != "billiards-worker.example.test" {
		t.Fatalf("V2 Worker pool override affected legacy configuration: %v", err)
	}
}

func TestPlatformPreservesConfiguredWorkerDNS(t *testing.T) {
	t.Setenv("BILLIARDS_WORKER_POOL_DNS", "")
	path, value := platformFixture(t)
	for _, name := range []string{"billiards-worker-pool", "Workers.Example.test."} {
		value["worker_discovery"].(map[string]any)["dns_name"] = name
		saveFixture(t, path, value)
		cfg, err := LoadPlatform(path)
		if err != nil || cfg.WorkerDiscovery.DNSName != name {
			t.Fatalf("configured V2 Worker pool %q was not preserved: %v", name, err)
		}
	}
}

func TestPlatformRejectsInvalidWorkerDNSNames(t *testing.T) {
	t.Setenv("BILLIARDS_WORKER_POOL_DNS", "")
	for _, name := range []string{"", "tcp://workers.example.test", "workers.example.test:50051", "  worker", "worker..example", "-worker", "worker_.example", "192.0.2.10", "127.0.0.1.", strings.Repeat("a", 64)} {
		path, value := platformFixture(t)
		value["worker_discovery"].(map[string]any)["dns_name"] = name
		saveFixture(t, path, value)
		if _, err := LoadPlatform(path); err == nil {
			t.Errorf("invalid Worker DNS name %q accepted", name)
		}
	}
}

func TestPlatformWorkerPoolOverrideMustSelectDistinctDNSForSplit(t *testing.T) {
	for _, tc := range []struct {
		override string
		distinct bool
	}{
		{override: ""},
		{override: "default-workers.example.test"},
		{override: "DEFAULT-workers.example.test."},
		{override: "split-workers.example.test", distinct: true},
	} {
		t.Setenv("BILLIARDS_WORKER_POOL_DNS", tc.override)
		path, value := platformFixture(t)
		const configured = "default-workers.example.test"
		value["worker_discovery"].(map[string]any)["dns_name"] = configured
		saveFixture(t, path, value)
		cfg, err := LoadPlatform(path)
		if err != nil {
			t.Fatal(err)
		}
		want := tc.override
		if want == "" {
			want = configured
		}
		if cfg.WorkerDiscovery.DNSName != want || cfg.UsesDistinctWorkerDNS() != tc.distinct {
			t.Fatalf("incorrect Worker pool selection with override %q", tc.override)
		}
	}
	t.Setenv("BILLIARDS_WORKER_POOL_DNS", "workers.example.test:50051")
	path, value := platformFixture(t)
	saveFixture(t, path, value)
	if _, err := LoadPlatform(path); err == nil {
		t.Fatal("invalid Worker override accepted")
	}
}
func localDevelopment(v map[string]any) {
	v["development"] = map[string]any{"local_worker": true}
	v["worker_discovery"].(map[string]any)["dns_name"] = "127.0.0.1"
	v["worker_tls"] = map[string]any{}
}

func TestAndroidSDKDeliveryPolicyIsExactAndValidated(t *testing.T) {
	for _, invalid := range []string{"", "http", "legacy", "empty-games", "duplicate-games", "other-platform"} {
		t.Run("case-"+invalid, func(t *testing.T) {
			path, value := platformFixture(t)
			release := value["platform"].(map[string]any)["release"].(map[string]any)
			delete(release, "combinations")
			policy := map[string]any{"catalog_url": "https://content.example.test/catalog", "catalog_channel": "release-a", "games": []string{"20000001"}}
			platform := "android"
			switch invalid {
			case "http":
				policy["catalog_url"] = "http://content.example.test/catalog"
			case "legacy":
				policy["catalog_channel"] = "legacy"
			case "empty-games":
				policy["games"] = []string{}
			case "duplicate-games":
				policy["games"] = []string{"20000001", "20000001"}
			case "other-platform":
				platform = "harmony"
			}
			release["sdk_releases"] = map[string]any{platform: map[string]any{"0.3.0-0123456789abcdef-android-debug": policy}}
			saveFixture(t, path, value)
			_, err := LoadPlatform(path)
			if (invalid == "" || invalid == "empty-games" || invalid == "duplicate-games") != (err == nil) {
				t.Fatal("incorrect SDK release policy result", err)
			}
		})
	}
}
