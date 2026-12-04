package main

import (
	"context"
	"errors"

	"billiards.local/server/internal/compute"
)

type platformHealthSnapshot struct {
	compute.ReleaseHealth
	Service         string   `json:"service"`
	ReleaseID       string   `json:"release_id"`
	DisabledModules []string `json:"disabled_modules"`
	Role            string   `json:"role"`
	WatermelonSplit bool     `json:"watermelon_split"`
}

func healthSnapshot(workerHealth compute.ReleaseHealth, releaseID string, disabled []string, role string, watermelonSplit bool) platformHealthSnapshot {
	return platformHealthSnapshot{
		ReleaseHealth: workerHealth, Service: "game-platform-server", ReleaseID: releaseID,
		DisabledModules: disabled, Role: role, WatermelonSplit: watermelonSplit,
	}
}

func platformReadiness(ctx context.Context, database func(context.Context) error, billiards func() bool) error {
	if err := database(ctx); err != nil {
		return err
	}
	if !billiards() {
		return errors.New("no compatible Worker")
	}
	return nil
}
