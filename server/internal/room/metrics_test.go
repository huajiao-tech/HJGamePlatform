package room

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestRoomMetricsSeparateGateWaitAndDueLag(t *testing.T) {
	now := time.UnixMilli(10_000)
	s := New(nil, nil, func() time.Time { return now })
	release, err := s.acquireGate(context.Background(), "123")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if _, err = s.acquireGate(ctx, "123"); !errors.Is(err, ErrBusy) {
		t.Fatalf("same-room gate did not time out: %v", err)
	}
	release()
	s.recordDueBatch([]dueRoom{{id: "123", dueMS: 9_000}})
	s.recordDueResult(9_000, nil)
	stats := s.Stats()
	if stats.GateWait.Count != 2 || stats.GateTimeout != 1 || stats.DueLag.Count != 1 || stats.DueLag.SumMS != 1000 || stats.DueBatch != 1 || stats.DueOldestLagMS != 1000 {
		t.Fatalf("room latency segments not recorded: %+v", stats)
	}
}
