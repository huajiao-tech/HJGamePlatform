package worker_test

import (
	workertest "billiards.local/server/internal/testutil/watermelonworker"
	"context"
	"encoding/json"
	"testing"

	"billiards.local/server/internal/watermelon/game"
)

func TestV5WorkerHammerCancelAndRestart(t *testing.T) {
	p := powerUpPool(t)
	ctx := context.Background()
	compute := func(state *game.Simulation, until int64, action *game.Action) *game.ComputeResult {
		t.Helper()
		q, err := p.Compute(ctx, state, 42, until, action)
		if err != nil {
			t.Fatal(err)
		}
		return q
	}
	initial := compute(nil, 0, nil)
	state := *initial.State
	state.Ticks, state.NextID, state.Drops = 60, 3, 2
	state.Fruits = []game.Fruit{{ID: 1, Level: 0, X: 200, Y: 200}, {ID: 2, Level: 0, X: 239, Y: 200}}
	id := 1
	reserved := compute(&state, 60, &game.Action{Kind: "remove_fruit", FruitID: &id, OperationID: "merged-target"})
	if !reserved.Accepted || reserved.State.PendingRemoval == nil || reserved.State.RemoveRemaining != 2 {
		t.Fatal("pending target not reserved")
	}
	cancelled := compute(reserved.State, 61, nil)
	if cancelled.State.PendingRemoval != nil || cancelled.State.RemoveRemaining != 3 || cancelled.State.Score != 1 {
		t.Fatal("merge did not refund reserved hammer")
	}
	count := 0
	for _, f := range cancelled.Frames {
		for _, e := range f.Events {
			if e.Type == "remove_cancel" {
				count++
				if e.OperationID != "merged-target" || e.Reason != "target_changed" {
					t.Fatal("target cancellation identity lost")
				}
			}
		}
	}
	if count != 1 {
		t.Fatal("wrong cancellation count", count)
	}
	after := compute(cancelled.State, 100, nil)
	if after.State.RemoveRemaining != 3 {
		t.Fatal("cancel repeated refund")
	}
	id = after.State.Fruits[0].ID
	reserved = compute(after.State, 100, &game.Action{Kind: "remove_fruit", FruitID: &id, OperationID: "restart-hammer"})
	continuous := compute(reserved.State, 148, nil)
	mid := compute(reserved.State, 124, nil)
	workertest.Kill(t, p)
	if _, err := p.Compute(ctx, mid.State, 0, 148, nil); err == nil {
		t.Fatal("dead Node accepted pending action")
	}
	workertest.Restart(t, p)
	restored := compute(mid.State, 148, nil)
	want, _ := json.Marshal(continuous.State)
	got, _ := json.Marshal(restored.State)
	if string(want) != string(got) || string(continuous.Events) != string(restored.Events) {
		t.Fatal("pending hammer diverged after Node restart")
	}
	for _, f := range restored.Frames {
		for _, e := range f.Events {
			if e.Type == "remove" && e.OperationID != "restart-hammer" {
				t.Fatal("restart impact lost original operation")
			}
		}
	}
	if _, err := p.Compute(ctx, initial.State, 0, 132, nil); err == nil {
		t.Fatal("132-tick shake enlarged adapter batch budget")
	}
	for _, action := range []*game.Action{{Kind: "remove_fruit", FruitID: &id}, {Kind: "remove_fruit", FruitID: &id, OperationID: "x", Reason: "left"}, {Kind: "finish", Reason: "spill"}, {Kind: "finish", Reason: "left", OperationID: "x"}} {
		if action.Valid() {
			t.Fatal("invalid internal action accepted", action)
		}
	}
}
