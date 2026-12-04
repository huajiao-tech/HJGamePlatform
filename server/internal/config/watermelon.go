package config

import (
	"errors"
	"net"
	"os"
	"path/filepath"
	"time"
)

// WatermelonWorkerSettings is independent of the billiards computation pool.
type WatermelonWorkerSettings struct {
	DNSName         string        `yaml:"dns_name" json:"dnsName"`
	Port            int           `yaml:"port" json:"port"`
	ServerName      string        `yaml:"server_name" json:"serverName"`
	CAFile          string        `yaml:"ca_file" json:"caFile"`
	ClientCertFile  string        `yaml:"client_cert_file" json:"clientCertFile"`
	ClientKeyFile   string        `yaml:"client_key_file" json:"clientKeyFile"`
	IdentityFile    string        `yaml:"identity_file" json:"identityFile"`
	RefreshInterval time.Duration `yaml:"refresh_interval" json:"-"`
	LookupTimeout   time.Duration `yaml:"lookup_timeout" json:"-"`
	QueueLimit      int           `yaml:"queue_limit" json:"queueLimit"`
	Wait            time.Duration `yaml:"wait" json:"-"`
	RPCTimeout      time.Duration `yaml:"rpc_timeout" json:"-"`
}

func (w *WatermelonWorkerSettings) Resolve(configPath, environment string, local bool) error {
	allowed := validWorkerHostname(w.DNSName)
	if local {
		ip := net.ParseIP(w.DNSName)
		allowed = environment == "test" && ip != nil && ip.IsLoopback()
	}
	if !allowed || w.Port < 1 || w.Port > 65535 || !local && w.Port != 50052 || w.ServerName != "watermelon-worker" ||
		w.RefreshInterval != 5*time.Second || w.LookupTimeout != 2*time.Second || w.QueueLimit < 1 || w.QueueLimit > 32 ||
		w.Wait <= 0 || w.Wait > time.Second || w.RPCTimeout <= 0 || w.RPCTimeout > 3*time.Second {
		return errors.New("invalid watermelon Worker configuration")
	}
	base, err := filepath.EvalSymlinks(filepath.Dir(configPath))
	if err != nil {
		return errors.New("configuration directory unavailable")
	}
	// The generated identity is a build artifact and may not exist during source
	// configuration checks. Serve reads and validates its actual contents.
	if !filepath.IsLocal(w.IdentityFile) {
		return errors.New("watermelon identity must stay inside configuration directory")
	}
	w.IdentityFile = filepath.Join(base, w.IdentityFile)
	for index, entry := range []*string{&w.CAFile, &w.ClientCertFile, &w.ClientKeyFile} {
		if !filepath.IsLocal(*entry) {
			return errors.New("watermelon TLS references must stay inside configuration directory")
		}
		resolved, err := filepath.EvalSymlinks(filepath.Join(base, *entry))
		if err != nil {
			return errors.New("watermelon TLS file unavailable")
		}
		relative, err := filepath.Rel(base, resolved)
		if err != nil || !filepath.IsLocal(relative) {
			return errors.New("watermelon TLS reference escapes configuration directory")
		}
		info, err := os.Stat(resolved)
		if err != nil || !info.Mode().IsRegular() || index == 2 && info.Mode().Perm() != 0600 {
			return errors.New("watermelon TLS file must be regular and keys private")
		}
		*entry = resolved
	}
	return nil
}
