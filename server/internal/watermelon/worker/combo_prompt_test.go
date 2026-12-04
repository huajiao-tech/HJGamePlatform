package worker_test

import (
	workertest "billiards.local/server/internal/testutil/watermelonworker"
	"bytes"
	"context"
	"encoding/json"
	"strconv"
	"testing"

	"billiards.local/server/internal/watermelon/game"
)

// Catch prompts lost by Go's typed event decode, settling before the exact
// boundary, changing after Node recovery, or replaying the already settled wave.
func TestComboPromptWorkerBoundaryAndRestart(t *testing.T) {
	for _, count := range []int{4, 5, 9, 10, 16} {
		t.Run("count-"+strconv.Itoa(count), func(t *testing.T) {
			pool := powerUpPool(t)
			ctx := context.Background()
			compute := func(state *game.Simulation, tick int64) *game.ComputeResult {
				t.Helper()
				result, err := pool.Compute(ctx, state, 42, tick, nil)
				if err != nil {
					t.Fatal(err)
				}
				return result
			}
			initial := compute(nil, 0)
			state := *initial.State
			state.Ticks, state.Score, state.ComboCount, state.LastMergeTick = 60, 34, count, 60
			state.Fruits = []game.Fruit{}
			before := compute(&state, 119)
			if before.State.ComboCount != count || before.State.LastMergeTick != 60 || string(before.Events) != "[]" {
				t.Fatal("wave settled before 60 quiet ticks")
			}
			continuous := compute(&state, 120)
			if continuous.State.ComboCount != 0 || continuous.State.LastMergeTick != -181 || continuous.State.Score != 34 || continuous.State.RandomState != state.RandomState {
				t.Fatal("settlement changed score/RNG or retained an active wave")
			}
			prompts := []game.PresentationEvent{}
			for _, frame := range continuous.Frames {
				for _, event := range frame.Events {
					if event.Type == "combo_prompt" {
						prompts = append(prompts, event)
						if frame.Ticks != 120 || frame.ComboCount != 0 || frame.LastMergeTick != -181 {
							t.Fatal("prompt frame did not carry settled state at exact boundary")
						}
					}
				}
			}
			if count < 5 {
				if len(prompts) != 0 || string(continuous.Events) != "[]" {
					t.Fatal("a wave below five produced an English prompt")
				}
			} else {
				if len(prompts) != 1 {
					t.Fatalf("expected one settled prompt, got %d", len(prompts))
				}
				prompt := prompts[0]
				low := prompt.EffectType == "cool" || prompt.EffectType == "sweet"
				high := prompt.EffectType == "delicious" || prompt.EffectType == "fantastic"
				if prompt.Count == nil || *prompt.Count != count || prompt.Tick != 120 || prompt.X != nil || prompt.Y != nil || prompt.OperationID != "" || (count < 10 && !low) || (count >= 10 && !high) {
					t.Fatalf("settled prompt payload/type lost in Go: %+v", prompt)
				}
				var top []game.PresentationEvent
				if err := json.Unmarshal(continuous.Events, &top); err != nil || len(top) != 1 || top[0].EffectType != prompt.EffectType {
					t.Fatal("top-level and frame prompt payloads disagree", err)
				}
			}
			mid := compute(&state, 90)
			workertest.Kill(t, pool)
			if _, err := pool.Compute(ctx, mid.State, 0, 120, nil); err == nil {
				t.Fatal("killed worker acknowledged a pending-wave calculation")
			}
			workertest.Restart(t, pool)
			restored := compute(mid.State, 120)
			want, _ := json.Marshal(continuous.State)
			got, _ := json.Marshal(restored.State)
			if !bytes.Equal(want, got) || !bytes.Equal(continuous.Events, restored.Events) {
				t.Fatal("pending wave changed after Node restart")
			}
			want, _ = json.Marshal(continuous.Frames)
			got, _ = json.Marshal(append(mid.Frames, restored.Frames...))
			if !bytes.Equal(want, got) {
				t.Fatal("pending-wave frame/event timing changed after Node restart")
			}
			if after := compute(restored.State, 180); after.State.ComboCount != 0 || after.State.LastMergeTick != -181 || string(after.Events) != "[]" {
				t.Fatal("settled wave replayed its prompt")
			}
		})
	}
}

func TestComboPromptWorkerExactBoundaryMergeStartsNewWave(t *testing.T) {
	pool := powerUpPool(t)
	ctx := context.Background()
	initial, err := pool.Compute(ctx, nil, 42, 0, nil)
	if err != nil {
		t.Fatal(err)
	}
	state := *initial.State
	state.Ticks, state.Score, state.ComboCount, state.LastMergeTick, state.NextID = 119, 34, 5, 60, 3
	state.Fruits = []game.Fruit{{ID: 1, Level: 0, X: 250, Y: 200}, {ID: 2, Level: 0, X: 289, Y: 200}}
	result, err := pool.Compute(ctx, &state, 0, 120, nil)
	if err != nil {
		t.Fatal(err)
	}
	if result.State.ComboCount != 1 || result.State.LastMergeTick != 120 || result.State.Score != 35 {
		t.Fatal("an exact-boundary merge carried the prior wave into a new one")
	}
	var events []game.PresentationEvent
	if err := json.Unmarshal(result.Events, &events); err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 || events[0].Type != "combo_prompt" || events[0].Count == nil || *events[0].Count != 5 || events[1].Type != "merge" {
		t.Fatal("old prompt and new merge were not independently ordered")
	}
}
