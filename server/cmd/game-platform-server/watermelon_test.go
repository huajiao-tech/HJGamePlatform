package main

import (
	"context"
	"errors"
	"testing"
)

func TestPlatformReadinessDoesNotDependOnWatermelon(t *testing.T) {
	// There is deliberately no watermelon callback or RPC in the common probe.
	if err := platformReadiness(context.Background(), func(context.Context) error { return nil }, func() bool { return true }); err != nil {
		t.Fatal(err)
	}
	offline := errors.New("database offline")
	if err := platformReadiness(context.Background(), func(context.Context) error { return offline }, func() bool { return true }); !errors.Is(err, offline) {
		t.Fatal("shared database failure hidden")
	}
	if err := platformReadiness(context.Background(), func(context.Context) error { return nil }, func() bool { return false }); err == nil {
		t.Fatal("billiards dependency removed from existing readiness contract")
	}
}
