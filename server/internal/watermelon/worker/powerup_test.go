package worker_test

import (
	workertest "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
	"billiards.local/server/internal/watermelon/worker"
	"bytes"
	"context"
	"encoding/json"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"os"
	"path/filepath"
	"testing"
)

func powerUpPool(t *testing.T) *worker.Pool {
	t.Helper()
	node, script := os.Getenv("WATERMELON_NODE"), os.Getenv("WATERMELON_TEST_WORKER")
	if node == "" {
		node = "node"
	}
	if script == "" {
		script, _ = filepath.Abs("../../../../watermelon-server/build/runtime/worker.cjs")
	}
	p, err := workertest.New(t, node, script, 1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}

func TestPowerUpWorkerCheckpointAndEvents(t *testing.T) {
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
	if initial.State.Schema != 3 || initial.State.RulesVersion != 5 || initial.State.ShakeRemaining != 3 || initial.State.RemoveRemaining != 3 || initial.State.LastMergeTick != -181 {
		t.Fatal("worker did not initialize rules 5/schema 3")
	}
	x := 200.0
	drop := compute(initial.State, 0, &game.Action{Kind: "drop", X: &x})
	shake := compute(drop.State, 0, &game.Action{Kind: "shake"})
	if !shake.Accepted || shake.State.ShakeRemaining != 2 || shake.State.ShakeUntilTick != 132 || len(shake.Frames) != 1 || shake.Frames[0].CanDrop || shake.Frames[0].ShakeRemaining != 2 || shake.Frames[0].RemoveRemaining != 3 || shake.Frames[0].ComboCount != 0 || shake.Frames[0].LastMergeTick != -181 || len(shake.Frames[0].Events) != 1 || shake.Frames[0].Events[0].UntilTick == nil || *shake.Frames[0].Events[0].UntilTick != 132 {
		t.Fatalf("worker shake contract: %+v", shake)
	}
	fruitID := shake.State.Fruits[0].ID
	for _, action := range []*game.Action{{Kind: "drop", X: &x}, {Kind: "shake"}, {Kind: "remove_fruit", FruitID: &fruitID, OperationID: "remove-original"}} {
		q := compute(shake.State, 0, action)
		before, _ := json.Marshal(shake.State)
		after, _ := json.Marshal(q.State)
		if q.Accepted || !bytes.Equal(before, after) || len(q.Frames) != 0 {
			t.Fatal("busy worker mutated or accepted action", action.Kind)
		}
	}
	continuous := compute(shake.State, 60, nil)
	mid := compute(shake.State, 24, nil)
	// Kill the old Node process during the shake; the next owner must resume
	// exclusively from the committed schema-3 state, including the active force.
	workertest.Kill(t, p)
	if _, err := p.Compute(ctx, mid.State, 0, 60, nil); err == nil {
		t.Fatal("killed worker accepted active shake")
	}
	workertest.Restart(t, p)
	restored := compute(mid.State, 60, nil)
	a, _ := json.Marshal(continuous.State)
	b, _ := json.Marshal(restored.State)
	if !bytes.Equal(a, b) {
		t.Fatal("active shake recovery diverged")
	}
	a, _ = json.Marshal(continuous.Frames)
	b, _ = json.Marshal(append(mid.Frames, restored.Frames...))
	if !bytes.Equal(a, b) {
		t.Fatal("active shake presentation recovery diverged")
	}
	// A full shake spans several batches; the 60-tick adapter budget remains.
	at120 := compute(restored.State, 120, nil)
	at132 := compute(at120.State, 132, nil)
	if !at132.State.ShakeProtected {
		t.Fatal("protection ended with shake motion")
	}
	removed := compute(at132.State, 132, &game.Action{Kind: "remove_fruit", FruitID: &fruitID, OperationID: "remove-original"})
	if !removed.Accepted || removed.State.RemoveRemaining != 2 || removed.State.PendingRemoval == nil || len(removed.State.Fruits) != 1 || removed.State.Score != 0 || len(removed.Frames) != 1 || removed.Frames[0].Events[0].Type != "remove_start" || removed.Frames[0].Events[0].OperationID != "remove-original" || removed.Frames[0].PendingRemoval == nil {
		t.Fatal("reserved removal contract")
	}
	beforeImpact := compute(removed.State, 179, nil)
	if len(beforeImpact.State.Fruits) != 1 || beforeImpact.State.PendingRemoval == nil {
		t.Fatal("target disappeared before hammer impact")
	}
	impact := compute(beforeImpact.State, 180, nil)
	if len(impact.State.Fruits) != 0 || impact.State.PendingRemoval != nil || impact.State.RemoveRemaining != 2 {
		t.Fatal("impact did not consume reservation")
	}
	foundImpact := false
	for _, frame := range impact.Frames {
		for _, event := range frame.Events {
			if event.Type == "remove" {
				foundImpact = event.OperationID == "remove-original" && event.ID != nil && *event.ID == fruitID && event.X != nil && event.Y != nil && event.Level != nil
			}
		}
	}
	if !foundImpact {
		t.Fatal("deferred hammer impact lost operation or geometry")
	}
	if q := compute(impact.State, 180, &game.Action{Kind: "remove_fruit", FruitID: &fruitID, OperationID: "remove-original"}); q.Accepted || q.State.RemoveRemaining != 2 {
		t.Fatal("vanished worker target consumed charge")
	}

	// Three independent pairs merge in the same tick, exercising Go's decoded
	// combo event fields as well as event-time frames.
	state := *initial.State
	state.Ticks, state.NextID, state.Drops = 60, 7, 6
	state.Fruits = []game.Fruit{
		{ID: 1, Level: 0, X: 60, Y: 200}, {ID: 2, Level: 0, X: 99, Y: 200},
		{ID: 3, Level: 0, X: 250, Y: 200}, {ID: 4, Level: 0, X: 289, Y: 200},
		{ID: 5, Level: 0, X: 440, Y: 200}, {ID: 6, Level: 0, X: 479, Y: 200},
	}
	combo := compute(&state, 61, nil)
	if combo.State.ComboCount != 3 || combo.State.LastMergeTick != 61 || combo.State.Score != 3 || len(combo.Frames) != 1 || combo.Frames[0].ComboCount != 3 || combo.Frames[0].LastMergeTick != 61 {
		t.Fatal("combo state omitted from checkpoint/frame")
	}
	found := false
	for _, event := range combo.Frames[0].Events {
		if event.Type == "combo" {
			found = event.Count != nil && *event.Count == 3 && event.X != nil && event.Y != nil && event.Tick == 61 && event.OperationID == ""
		}
	}
	if !found {
		t.Fatal("combo event payload or timing omitted")
	}
}

func TestPowerUpWorkerExhaustionAndStrictAction(t *testing.T) {
	p := powerUpPool(t)
	ctx := context.Background()
	q, err := p.Compute(ctx, nil, 42, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	state := q.State
	state.NextID, state.HighestLevel = 2, 10
	state.Fruits = []game.Fruit{{ID: 1, Level: 10, X: 280, Y: 1000}}
	for i := 0; i < 3; i++ {
		q, err = p.Compute(ctx, state, 0, state.Ticks, &game.Action{Kind: "shake"})
		if err != nil || !q.Accepted || q.State.ShakeRemaining != 2-i {
			t.Fatal("shake count", i, err)
		}
		for q.State.Ticks < q.State.ShakeUntilTick {
			target := q.State.Ticks + 60
			if target > q.State.ShakeUntilTick {
				target = q.State.ShakeUntilTick
			}
			q, err = p.Compute(ctx, q.State, 0, target, nil)
			if err != nil {
				t.Fatal(err)
			}
		}
		state = q.State
	}
	q, err = p.Compute(ctx, state, 0, state.Ticks, &game.Action{Kind: "shake"})
	if err != nil || q.Accepted || q.State.ShakeRemaining != 0 {
		t.Fatal("exhausted shake accepted", err)
	}
	// The highest fruit is removable without granting or subtracting points.
	fruitID := 1
	q, err = p.Compute(ctx, state, 0, state.Ticks, &game.Action{Kind: "remove_fruit", FruitID: &fruitID, OperationID: "remove-original"})
	if err != nil || !q.Accepted || q.State.Score != state.Score || q.State.PendingRemoval == nil || len(q.State.Fruits) != 1 {
		t.Fatal("level-10 removal", err)
	}
	// Exercise all three removals without granting score or reusing an ID.
	q, err = p.Compute(ctx, q.State, 0, q.State.PendingRemoval.ImpactTick, nil)
	if err != nil {
		t.Fatal(err)
	}
	state = q.State
	state.NextID = 5
	state.Fruits = []game.Fruit{{ID: 2, Level: 0, X: 80, Y: 200}, {ID: 3, Level: 1, X: 240, Y: 200}, {ID: 4, Level: 2, X: 440, Y: 200}}
	for _, target := range []int{2, 3} {
		q, err = p.Compute(ctx, state, 0, state.Ticks, &game.Action{Kind: "remove_fruit", FruitID: &target, OperationID: "remove-original"})
		if err != nil || !q.Accepted {
			t.Fatal("available remove rejected", err)
		}
		q, err = p.Compute(ctx, q.State, 0, q.State.PendingRemoval.ImpactTick, nil)
		if err != nil {
			t.Fatal(err)
		}
		state = q.State
	}
	fruitID = 4
	q, err = p.Compute(ctx, state, 0, state.Ticks, &game.Action{Kind: "remove_fruit", FruitID: &fruitID, OperationID: "remove-original"})
	if err != nil || q.Accepted || q.State.RemoveRemaining != 0 || len(q.State.Fruits) != 1 || q.State.Score != state.Score {
		t.Fatal("exhausted remove accepted or charged score", err)
	}
	for _, payload := range []string{
		`{"seed":42,"untilTick":0,"drop":200}`,
		`{"seed":42,"untilTick":0,"action":{"kind":"shake","x":1}}`,
		`{"seed":42,"untilTick":0,"action":{"kind":"remove_fruit","fruitId":1,"state":{}}}`,
		`{"seed":42,"untilTick":0,"action":{"kind":"remove_fruit","fruitId":1.5}}`,
		`{"seed":42,"untilTick":0,"action":null}`,
	} {
		line, err := workertest.Raw(t, p, []byte(payload))
		if status.Code(err) != codes.InvalidArgument {
			t.Fatalf("old/malformed action accepted: %s %s %v", payload, line, err)
		}
	}
	old := *state
	old.Schema, old.RulesVersion = 2, 3
	if _, err := p.Compute(ctx, &old, 0, old.Ticks, nil); err == nil {
		t.Fatal("old snapshot accepted without matching core identity")
	}
}
