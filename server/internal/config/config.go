// Package config loads the single private configuration selected during image build.
package config

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
	"gopkg.in/yaml.v3"
)

var workerDNSLabel = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)

type Config struct {
	WatermelonWorker *WatermelonWorkerSettings `yaml:"watermelon_worker,omitempty"`
	Platform         PlatformSettings          `yaml:"platform,omitempty"`
	Development      struct {
		LocalWorker    bool   `yaml:"local_worker"`
		TLSCertificate string `yaml:"tls_certificate"`
		TLSKey         string `yaml:"tls_key"`
	} `yaml:"development,omitempty"`
	Environment string `yaml:"environment"`
	Database    struct {
		DSN string `yaml:"dsn"`
	} `yaml:"database"`
	Auth struct {
		SigningKeyB64   string `yaml:"signing_key_b64"`
		LifecycleKeyB64 string `yaml:"lifecycle_key_b64"`
	} `yaml:"auth"`
	WorkerDiscovery struct {
		DNSName         string        `yaml:"dns_name"`
		Port            int           `yaml:"port"`
		RefreshInterval time.Duration `yaml:"refresh_interval"`
		LookupTimeout   time.Duration `yaml:"lookup_timeout"`
	} `yaml:"worker_discovery"`
	WorkerTLS struct {
		ServerName     string `yaml:"server_name"`
		CAFile         string `yaml:"ca_file"`
		ClientCertFile string `yaml:"client_cert_file"`
		ClientKeyFile  string `yaml:"client_key_file"`
	} `yaml:"worker_tls"`
	SigningKey        []byte `yaml:"-"`
	LifecycleKey      []byte `yaml:"-"`
	workerDNSFromFile string
}

// Load never includes configuration contents, credentials or parser excerpts in errors.
func Load(path string) (*Config, error) {
	return load(path, false, true)
}

// LoadPlatform shares infrastructure configuration but does not require legacy keys.
func LoadPlatform(path string) (*Config, error) {
	return load(path, true, true)
}

func LoadPlatformWithoutWorker(path string) (*Config, error) {
	return load(path, true, false)
}

type CompatibilityVersions struct {
	SDK          string `yaml:"sdk_version"`
	Runtime      string `yaml:"runtime_version"`
	Resource     string `yaml:"resource_version"`
	HostContract int    `yaml:"host_contract"`
}
type SDKDelivery struct {
	CatalogURL     string   `yaml:"catalog_url"`
	CatalogChannel string   `yaml:"catalog_channel"`
	Games          []string `yaml:"games"`
}
type PlatformSettings struct {
	WSSEndpoints map[string]string `yaml:"wss_endpoints,omitempty"`
	Release      struct {
		// ID is optional historical wire/storage metadata, not an admission policy.
		ID           string                             `yaml:"release_id"`
		Combinations map[string][]CompatibilityVersions `yaml:"combinations"`
		SDKReleases  map[string]map[string]SDKDelivery  `yaml:"sdk_releases,omitempty"`
	} `yaml:"release"`
	CallbackCAFile string `yaml:"callback_ca_file,omitempty"`
}

func load(path string, platform, needsWorker bool) (*Config, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() > 64*1024 {
		return nil, errors.New("config-file must be a private regular file (0600, at most 64 KiB)")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("config-file unreadable")
	}
	decoder := yaml.NewDecoder(bytes.NewReader(raw))
	decoder.KnownFields(true)
	var c Config
	if decoder.Decode(&c) != nil {
		return nil, errors.New("invalid configuration syntax or unknown field")
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		return nil, errors.New("exactly one configuration document is required")
	}
	if c.Environment != "test" && c.Environment != "prod" {
		return nil, errors.New("configuration environment must be test or prod")
	}
	if platform {
		c.workerDNSFromFile = c.WorkerDiscovery.DNSName
		if dns := os.Getenv("BILLIARDS_WORKER_POOL_DNS"); dns != "" {
			c.WorkerDiscovery.DNSName = dns
		}
	}
	local := platform && c.Development.LocalWorker
	validWorker := validWorkerHostname(c.WorkerDiscovery.DNSName) && c.WorkerDiscovery.Port == 50051 && c.WorkerTLS.ServerName == "billiards-worker"
	if local {
		ip := net.ParseIP(c.WorkerDiscovery.DNSName)
		validWorker = c.Environment == "test" && ip != nil && ip.IsLoopback() && c.WorkerDiscovery.Port > 0 && c.WorkerDiscovery.Port <= 65535 && c.WorkerTLS.CAFile == "" && c.WorkerTLS.ClientCertFile == "" && c.WorkerTLS.ClientKeyFile == ""
	}
	if needsWorker && (!validWorker || c.WorkerDiscovery.RefreshInterval != 5*time.Second || c.WorkerDiscovery.LookupTimeout != 2*time.Second) {
		return nil, errors.New("invalid Worker DNS discovery or TLS server identity configuration")
	}
	dsn, err := mysql.ParseDSN(c.Database.DSN)
	if err != nil || dsn.DBName == "" || dsn.User == "" || dsn.MultiStatements || dsn.AllowAllFiles {
		return nil, errors.New("invalid dedicated database configuration")
	}
	if local {
		host, _, err := net.SplitHostPort(dsn.Addr)
		if err != nil || dsn.Net != "tcp" || (host != "127.0.0.1" && host != "localhost" && host != "mysql") || (!strings.HasPrefix(dsn.DBName, "game_control_test_") && dsn.DBName != "billiards_ci" && dsn.DBName != "billiards_test") {
			return nil, errors.New("local Worker requires an isolated database")
		}
	}
	decode := func(value string) ([]byte, error) {
		key, err := base64.StdEncoding.Strict().DecodeString(value)
		if err != nil || len(key) < 32 {
			return nil, errors.New("invalid configuration key encoding or length")
		}
		return key, nil
	}
	if !platform {
		if c.SigningKey, err = decode(c.Auth.SigningKeyB64); err != nil {
			return nil, err
		}
		if c.LifecycleKey, err = decode(c.Auth.LifecycleKeyB64); err != nil {
			return nil, err
		}
	}
	if platform {
		if c.Platform.Release.ID != "" && !regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`).MatchString(c.Platform.Release.ID) {
			return nil, errors.New("invalid historical release metadata")
		}
		if len(c.Platform.Release.Combinations) == 0 && len(c.Platform.Release.SDKReleases) == 0 {
			return nil, errors.New("invalid platform compatibility policy")
		}
		for p, releases := range c.Platform.Release.SDKReleases {
			if (p != "android" && p != "ios") || len(releases) == 0 {
				return nil, errors.New("invalid SDK release policy")
			}
			for version, delivery := range releases {
				u, err := url.Parse(delivery.CatalogURL)
				if !regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`).MatchString(version) || err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || delivery.CatalogChannel == "legacy" || !regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`).MatchString(delivery.CatalogChannel) {
					return nil, errors.New("invalid SDK release policy")
				}

			}
		}
		for p, versions := range c.Platform.Release.Combinations {
			if p != "android" && p != "ios" && p != "harmony" && p != "web" || len(versions) == 0 {
				return nil, errors.New("invalid platform compatibility policy")
			}
			seen := map[CompatibilityVersions]bool{}
			for _, v := range versions {
				if v.SDK == "" || v.Runtime == "" || v.Resource == "" || v.HostContract != 2 || seen[v] {
					return nil, errors.New("invalid platform compatibility policy")
				}
				seen[v] = true
			}
		}
	}
	for _, entry := range []struct {
		path     *string
		private  bool
		optional bool
	}{
		{&c.WorkerTLS.CAFile, false, local}, {&c.WorkerTLS.ClientCertFile, false, local}, {&c.WorkerTLS.ClientKeyFile, true, local},
		{&c.Platform.CallbackCAFile, false, true}, {&c.Development.TLSCertificate, false, true}, {&c.Development.TLSKey, true, true},
	} {
		if !needsWorker && (entry.path == &c.WorkerTLS.CAFile || entry.path == &c.WorkerTLS.ClientCertFile || entry.path == &c.WorkerTLS.ClientKeyFile) {
			continue
		}
		if entry.optional && *entry.path == "" {
			continue
		}
		if *entry.path == "" || !filepath.IsLocal(*entry.path) {
			return nil, errors.New("TLS references must stay inside the configuration directory")
		}
		base, err := filepath.EvalSymlinks(filepath.Dir(path))
		if err != nil {
			return nil, errors.New("configuration directory unavailable")
		}
		resolved, err := filepath.EvalSymlinks(filepath.Join(base, *entry.path))
		if err != nil {
			return nil, errors.New("referenced TLS file unavailable")
		}
		relative, err := filepath.Rel(base, resolved)
		if err != nil || !filepath.IsLocal(relative) {
			return nil, errors.New("TLS reference escapes configuration directory")
		}
		info, err := os.Stat(resolved)
		if err != nil || !info.Mode().IsRegular() || entry.private && info.Mode().Perm() != 0600 {
			return nil, errors.New("referenced TLS file must be regular and private keys must have mode 0600")
		}
		*entry.path = resolved
	}
	if (c.Development.TLSCertificate == "") != (c.Development.TLSKey == "") || (c.Development.TLSCertificate != "" && (!local || c.Environment != "test")) {
		return nil, errors.New("direct test TLS requires isolated development configuration")
	}
	if c.WatermelonWorker != nil {
		if err := c.WatermelonWorker.Resolve(path, c.Environment, local); err != nil {
			return nil, err
		}
	}
	return &c, nil
}

func validWorkerHostname(name string) bool {
	name = strings.TrimSuffix(name, ".")
	if len(name) == 0 || len(name) > 253 || net.ParseIP(name) != nil {
		return false
	}
	for _, label := range strings.Split(name, ".") {
		if !workerDNSLabel.MatchString(label) {
			return false
		}
	}
	return true
}

// UsesDistinctWorkerDNS reports whether the platform override selects a
// different DNS name than the pool configured for the unified service.
func (c *Config) UsesDistinctWorkerDNS() bool {
	return validWorkerHostname(c.workerDNSFromFile) &&
		!strings.EqualFold(strings.TrimSuffix(c.workerDNSFromFile, "."), strings.TrimSuffix(c.WorkerDiscovery.DNSName, "."))
}

// ValidateEnvironment allows absent image metadata only for explicit loopback
// development. Remote business servers always use the image's fixed environment.
func (c *Config) ValidateEnvironment(build, business string, local bool) error {
	if local && c.Environment != "test" {
		return errors.New("development authentication requires a test configuration")
	}
	if local && build == "" && business == "" && c.Environment == "test" {
		return nil
	}
	if build != c.Environment || business != c.Environment {
		return errors.New("configuration and image environments must match")
	}
	return nil
}

// RequireIsolatedDatabase protects explicit local bootstrap from shared targets.
func (c *Config) RequireIsolatedDatabase() error {
	dsn, err := mysql.ParseDSN(c.Database.DSN)
	if err != nil {
		return errors.New("isolated test database required")
	}
	host, _, err := net.SplitHostPort(dsn.Addr)
	if err != nil || dsn.Net != "tcp" || (dsn.DBName != "billiards_test" && dsn.DBName != "billiards_ci") || (host != "127.0.0.1" && host != "localhost" && host != "mysql") || c.Environment != "test" {
		return errors.New("bootstrap requires an isolated loopback/per-job test database")
	}
	return nil
}
