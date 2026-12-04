package platform

import (
	"errors"
	"net"
	"os"
	"strconv"
	"time"

	"billiards.local/server/internal/config"
)

type Config struct {
	WSSEndpoints    map[string]string
	Base            *config.Config
	WorkerWait      time.Duration
	ExpectedWorkers int
	ArchiveGrace    time.Duration
	Environment     string
	Listen          string
	DatabaseDSN     string
	TLSCertificate  string
	TLSKey          string
	CallbackCA      string
	WorkerAddress   string
	WorkerCA        string
	WorkerCert      string
	WorkerKey       string
	LocalWorker     bool
	Release         Release
	Origins         []string
	MaxConnections  int
}

func ReadPrivate(path string, target any) error {
	info, e := os.Lstat(path)
	if e != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() > MaxBodyBytes {
		return errors.New("configuration must be a private regular file (0600)")
	}
	raw, e := os.ReadFile(path)
	if e != nil || Decode(raw, target) != nil {
		return errors.New("invalid private configuration")
	}
	return nil
}
func LoadConfig(path string) (Config, error) {
	return loadConfig(path, config.LoadPlatform)
}

func LoadConfigWithoutWorker(path string) (Config, error) {
	return loadConfig(path, config.LoadPlatformWithoutWorker)
}

func loadConfig(path string, load func(string) (*config.Config, error)) (Config, error) {
	b, e := load(path)
	if e != nil {
		return Config{}, e
	}
	c := Config{
		WSSEndpoints: b.Platform.WSSEndpoints, Base: b, Environment: b.Environment, DatabaseDSN: b.Database.DSN,
		TLSCertificate: b.Development.TLSCertificate, TLSKey: b.Development.TLSKey,
		CallbackCA:    b.Platform.CallbackCAFile,
		WorkerAddress: net.JoinHostPort(b.WorkerDiscovery.DNSName, strconv.Itoa(b.WorkerDiscovery.Port)),
		WorkerCA:      b.WorkerTLS.CAFile, WorkerCert: b.WorkerTLS.ClientCertFile, WorkerKey: b.WorkerTLS.ClientKeyFile,
		LocalWorker: b.Development.LocalWorker,
	}
	c.Release.ID = b.Platform.Release.ID
	c.Release.SDKReleases = map[Platform]map[string]SDKDelivery{}
	for p, releases := range b.Platform.Release.SDKReleases {
		c.Release.SDKReleases[Platform(p)] = map[string]SDKDelivery{}
		for version, delivery := range releases {
			c.Release.SDKReleases[Platform(p)][version] = SDKDelivery{CatalogURL: delivery.CatalogURL, CatalogChannel: delivery.CatalogChannel, Games: append([]string(nil), delivery.Games...)}
		}
	}
	c.Release.Combinations = map[Platform][]Versions{}
	for p, versions := range b.Platform.Release.Combinations {
		for _, v := range versions {
			c.Release.Combinations[Platform(p)] = append(c.Release.Combinations[Platform(p)], Versions{SDK: v.SDK, Runtime: v.Runtime, Resource: v.Resource, HostContract: v.HostContract})
		}
	}
	return c, nil
}
