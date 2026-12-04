package worker_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"testing"

	fixture "billiards.local/server/internal/testutil/watermelonworker"
	"billiards.local/server/internal/watermelon/game"
)

func TestCatchupSlicesPreserveWholeCheckpointEventsAndFrames(t *testing.T) {
	p, err := fixture.New(t, os.Getenv("WATERMELON_NODE"), os.Getenv("WATERMELON_TEST_WORKER"), 2)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	initial, err := p.Compute(ctx, nil, 71, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Run("seed-without-checkpoint", func(t *testing.T) {
		raw, err := fixture.Raw(t, p, []byte(`{"seed":71,"untilTick":60}`))
		if err != nil {
			t.Fatal(err)
		}
		want, err := game.DecodeComputeResult(raw)
		if err != nil {
			t.Fatal(err)
		}
		got, err := p.Compute(ctx, nil, 71, 60, nil)
		if err != nil {
			t.Fatal(err)
		}
		a, _ := json.Marshal(want)
		b, _ := json.Marshal(got)
		if !bytes.Equal(a, b) {
			t.Fatal("seed-only slices changed complete result")
		}
	})
	t.Run("already-finished", func(t *testing.T) {
		terminal, err := p.Compute(ctx, initial.State, 0, 0, &game.Action{Kind: "finish", Reason: "left"})
		if err != nil {
			t.Fatal(err)
		}
		input, _ := json.Marshal(map[string]any{"state": terminal.State, "seed": 0, "untilTick": 60})
		raw, err := fixture.Raw(t, p, input)
		if err != nil {
			t.Fatal(err)
		}
		want, err := game.DecodeComputeResult(raw)
		if err != nil {
			t.Fatal(err)
		}
		got, err := p.Compute(ctx, terminal.State, 0, 60, nil)
		if err != nil {
			t.Fatal(err)
		}
		a, _ := json.Marshal(want)
		b, _ := json.Marshal(got)
		if !bytes.Equal(a, b) {
			t.Fatal("finished slices changed complete result")
		}
	})
	for _, count := range []int{0, 20, 40, 100, 160} {
		for _, offset := range []int64{0, 1, 2} {
			for _, kind := range []string{"advance", "drop", "finish"} {
				t.Run(fmt.Sprintf("fruits%d/offset%d/%s", count, offset, kind), func(t *testing.T) {
					state := *initial.State
					state.Ticks = 600 + offset
					state.NextDropTick = state.Ticks
					state.NextID, state.Drops = count+1, count
					for i := range count {
						state.Fruits = append(state.Fruits, game.Fruit{ID: i + 1, Level: i % 5, X: 30 + float64(i%10)*53, Y: 25 + float64(i/10)*48})
					}
					var action *game.Action
					if kind == "drop" {
						x := 292.0
						action = &game.Action{Kind: "drop", X: &x}
					}
					if kind == "finish" {
						action = &game.Action{Kind: "finish", Reason: "left"}
					}
					input, _ := json.Marshal(map[string]any{"state": &state, "seed": 0, "untilTick": state.Ticks + 60})
					if action != nil {
						input, _ = json.Marshal(map[string]any{"state": &state, "seed": 0, "untilTick": state.Ticks + 60, "action": action})
					}
					raw, err := fixture.Raw(t, p, input)
					if err != nil {
						t.Fatal(err)
					}
					want, err := game.DecodeComputeResult(raw)
					if err != nil {
						t.Fatal(err)
					}
					got, err := p.Compute(ctx, &state, 0, state.Ticks+60, action)
					if err != nil {
						t.Fatal(err)
					}
					a, _ := json.Marshal(want)
					b, _ := json.Marshal(got)
					if !bytes.Equal(a, b) {
						t.Fatalf("chunk boundary changed complete result\nwant %s\ngot %s", a, b)
					}
				})
			}
		}
	}
}
