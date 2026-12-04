package worker_test

import (
	workertest "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCrashAndTimeoutRecoverFromCheckpoint(t *testing.T) {
	node := os.Getenv("WATERMELON_NODE")
	if node == "" {
		node = "node"
	}
	script := os.Getenv("WATERMELON_TEST_WORKER")
	if script == "" {
		script, _ = filepath.Abs("../../../../watermelon-server/build/runtime/worker.cjs")
	}
	p, e := workertest.New(t, node, script, 1)
	if e != nil {
		t.Fatal(e)
	}
	defer p.Close()
	ctx := context.Background()
	first, e := p.Compute(ctx, nil, 42, 0, nil)
	if e != nil {
		t.Fatal(e)
	}
	x := 100.0
	d, e := p.Compute(ctx, first.State, 0, 0, &game.Action{Kind: "drop", X: &x})
	if e != nil {
		t.Fatal(e)
	}
	workertest.Kill(t, p)
	if _, e = p.Compute(ctx, d.State, 0, 30, nil); e == nil {
		t.Fatal("dead process accepted")
	}
	workertest.Restart(t, p)
	recovered, e := p.Compute(ctx, d.State, 0, 30, nil)
	if e != nil || recovered.State.Drops != 1 || recovered.State.Ticks != 30 {
		t.Fatal("checkpoint recovery", e)
	}
	workertest.Stop(t, p)
	deadline, cancel := context.WithTimeout(ctx, 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, e = p.Compute(deadline, recovered.State, 0, 31, nil); e == nil {
		t.Fatal("stopped Node accepted")
	}
	if time.Since(start) > time.Second {
		t.Fatal("Node timeout unbounded")
	}
	workertest.Restart(t, p)
	q, e := p.Compute(ctx, recovered.State, 0, 31, nil)
	if e != nil || q.State.Drops != 1 {
		t.Fatal("timeout recovery", e)
	}
}
