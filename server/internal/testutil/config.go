// Package testutil refuses shared or production databases in destructive test fixtures.
package testutil

import (
	"path/filepath"

	"billiards.local/server/internal/config"
)

func LoadConfig(path string) (*config.Config, error) {
	c, err := config.Load(path)
	if err != nil {
		return nil, err
	}
	if err = c.RequireIsolatedDatabase(); err != nil {
		return nil, err
	}
	return c, nil
}

func WorkerEnvironment(c *config.Config) []string {
	directory := filepath.Dir(c.WorkerTLS.CAFile)
	return []string{
		"BILLIARDS_WORKER_TLS_CA=" + c.WorkerTLS.CAFile,
		"BILLIARDS_WORKER_TLS_CERT=" + filepath.Join(directory, "server.crt"),
		"BILLIARDS_WORKER_TLS_KEY=" + filepath.Join(directory, "server.key"),
	}
}
