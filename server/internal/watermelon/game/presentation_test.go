package game

import (
	"context"
	"encoding/json"
	"math"
	"testing"
)

// A decoded Node prompt must survive Go's bounded frame storage and private
// projection; omitting effectType silently turns a valid prompt into no UI.
func TestComboPromptPresentationPersistsEffectType(t *testing.T) {
	ctx := context.Background()
	for _, effect := range []string{"cool", "sweet", "delicious", "fantastic"} {
		t.Run(effect, func(t *testing.T) {
			var frame PresentationFrame
			input := `{"ticks":121,"comboCount":0,"lastMergeTick":-181,"fruits":[],"events":[{"type":"combo_prompt","count":10,"effectType":"` + effect + `","tick":121}]}`
			if err := json.Unmarshal([]byte(input), &frame); err != nil {
				t.Fatal(err)
			}
			store := NewMemoryStore()
			service := New(store, nil)
			player := &Player{ID: "alice", Status: "playing", State: &Simulation{Schema: 3, RulesVersion: 5, Phase: "playing", Ticks: 121, LastMergeTick: -181}}
			room := &Room{ID: "prompt-room", MatchID: "prompt-match", Revision: 1, Phase: "playing", Players: []*Player{player}}
			service.presentation(room, player, []PresentationFrame{frame}, "")
			if err := store.Commit(ctx, 0, room, nil); err != nil {
				t.Fatal(err)
			}
			restored, err := store.Load(ctx, room.ID)
			if err != nil {
				t.Fatal(err)
			}
			encoded, err := json.Marshal(decodedFrame(t, restored.Private("alice").Frames[0]).Events[0])
			if err != nil {
				t.Fatal(err)
			}
			var event map[string]any
			if err := json.Unmarshal(encoded, &event); err != nil {
				t.Fatal(err)
			}
			if event["effectType"] != effect || event["count"] != float64(10) || event["tick"] != float64(121) || event["eventId"] != "prompt-match:alice:1:0" {
				t.Fatalf("prompt lost its committed payload: %s", encoded)
			}
			for _, absent := range []string{"x", "y", "operationId"} {
				if _, found := event[absent]; found {
					t.Fatalf("settled prompt gained %s: %s", absent, encoded)
				}
			}
			public, _ := json.Marshal(restored.Public())
			var publicFields map[string]any
			if err := json.Unmarshal(public, &publicFields); err != nil {
				t.Fatal(err)
			}
			if _, found := publicFields["frames"]; found {
				t.Fatal("prompt frames leaked through public room")
			}
		})
	}
}

func TestPresentationWindowBoundsEightFullBoards(t *testing.T) {
	s := New(NewMemoryStore(), nil)
	r := &Room{ID: "capacity", MatchID: "match", Mode: "multiplayer", Phase: "playing", Players: []*Player{}}
	for p := 0; p < 8; p++ {
		player := &Player{ID: string(rune('a' + p)), State: &Simulation{Fruits: []Fruit{}}}
		fruits := []VisibleFruit{}
		for i := 0; i < 160; i++ {
			f := VisibleFruit{ID: i + 1, Level: i % 11, X: math.Pi * float64(i), Y: math.E * float64(i), Angle: math.Pi / 7, BornAt: 123.456789012345}
			fruits = append(fruits, f)
			player.State.Fruits = append(player.State.Fruits, Fruit{ID: f.ID, Level: f.Level, X: f.X, Y: f.Y, Angle: f.Angle, VX: math.Pi, VY: -math.E, BornAt: f.BornAt})
		}
		for i := 0; i < 80; i++ {
			s.presentation(r, player, []PresentationFrame{{Ticks: int64(i), Fruits: fruits, Events: []PresentationEvent{}}}, "")
		}
		encoded, err := json.Marshal(player.Frames)
		if err != nil || len(encoded) > PresentationWindowBytes || len(player.Frames) > PresentationWindow || len(player.Frames) == 0 || player.Frames[len(player.Frames)-1].Sequence != 80 {
			t.Fatalf("unbounded full board: frames=%d bytes=%d error=%v", len(player.Frames), len(encoded), err)
		}
		if player.Frames[0].Sequence <= 16 {
			t.Fatal("byte budget did not trim older dense frames")
		}
		r.Players = append(r.Players, player)
	}
	encoded, err := json.Marshal(r)
	if err != nil || len(encoded) > 2*1024*1024 {
		t.Fatalf("eight-player document exceeds SQL commit budget: bytes=%d error=%v", len(encoded), err)
	}
	t.Logf("8 × 160 fruit boards and bounded windows serialize to %d bytes", len(encoded))
	// Sparse boards are governed by the count bound and still retain the latest pose.
	p := &Player{ID: "sparse"}
	for i := 0; i < 80; i++ {
		s.presentation(r, p, []PresentationFrame{{Ticks: int64(i), Fruits: []VisibleFruit{}, Events: []PresentationEvent{}}}, "")
	}
	if len(p.Frames) != 64 || p.Frames[0].Sequence != 17 || p.Frames[63].Sequence != 80 {
		t.Fatal("count window changed")
	}
}
