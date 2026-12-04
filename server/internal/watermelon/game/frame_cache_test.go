package game

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestEncodedPresentationFrameRoundTripAndReset(t *testing.T) {
	original := PresentationFrame{Sequence: 7, Ticks: 21, Score: 3, Fruits: []VisibleFruit{{ID: 2, Level: 1, X: 123.456789012345, Y: 100}}, Events: []PresentationEvent{{Type: "merge", EventID: "stable", Tick: 21}}}
	wire, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	var stored PresentationFrame
	if err = json.Unmarshal(wire, &stored); err != nil {
		t.Fatal(err)
	}
	// A decoder owns its frame bytes even if a caller reuses the source buffer.
	frozen := bytes.Clone(wire)
	for i := range wire {
		wire[i] = ' '
	}
	again, err := json.Marshal(stored)
	if err != nil || !bytes.Equal(again, frozen) {
		t.Fatal("frame bytes changed after source reuse", err)
	}
	value, err := stored.Decoded()
	if err != nil || len(value.Fruits) != 1 || value.Fruits[0].X != original.Fruits[0].X {
		t.Fatal("fruit precision changed", err)
	}
	self := &SelfView{MatchID: "m", FrameSequence: 7, Frames: []PresentationFrame{stored}}
	view, _, err := PresentationView(self, PresentationCursor{}, true)
	if err != nil || len(view.Frames) != 1 || len(view.Frames[0].Events) != 0 {
		t.Fatal("reset did not strip historical events", err)
	}
	after, _ := json.Marshal(stored)
	if !bytes.Equal(after, frozen) {
		t.Fatal("reset mutated durable event history")
	}
}
func TestCorruptSelectedPresentationFrameFailsProjection(t *testing.T) {
	var stored PresentationFrame
	if err := json.Unmarshal([]byte(`{"sequence":1,"ticks":3,"fruits":"broken","events":[]}`), &stored); err != nil {
		t.Fatal(err)
	}
	if _, _, err := PresentationView(&SelfView{MatchID: "m", FrameSequence: 1, Frames: []PresentationFrame{stored}}, PresentationCursor{}, true); err == nil {
		t.Fatal("corrupt durable frame became an empty successful baseline")
	}
}

func TestFrameHeaderMatchesStoredJSONRepresentations(t *testing.T) {
	for _, wire := range []string{`{"sequence":7,"ticks":21,"fruits":[],"events":[]}`, `{"ticks":21,"events":[],"sequence":7,"fruits":[]}`, `{ "sequence" : 7, "ticks": 21, "events":[] }`, `{"sequence":18446744073709551615,"ticks":9223372036854775807,"events":[]}`} {
		var expected struct {
			Sequence uint64 `json:"sequence"`
			Ticks    int64  `json:"ticks"`
		}
		var f PresentationFrame
		if err := json.Unmarshal([]byte(wire), &expected); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(wire), &f); err != nil || f.Sequence != expected.Sequence || f.Ticks != expected.Ticks {
			t.Fatal("frame metadata changed", err)
		}
	}
	for _, wire := range []string{`{"sequence":1.5,"ticks":2}`, `{"sequence":1,"ticks":"two"}`, `{"sequence":-1,"ticks":2}`} {
		var f PresentationFrame
		if json.Unmarshal([]byte(wire), &f) == nil {
			t.Fatal("invalid header accepted", wire)
		}
	}
}

// A stored history must not require a fresh byte-buffer allocation for every
// frame on each room read. The DB already returns an owned document buffer.
func TestRoomHistoryDecodeAllocationBudget(t *testing.T) {
	fruits := make([]VisibleFruit, 40)
	for i := range fruits {
		fruits[i] = VisibleFruit{ID: i + 1, Level: i % 5, X: 123.456789012345, Y: float64(i) * 3.14}
	}
	room := Room{ID: "decode-budget", Players: []*Player{{ID: "a"}}}
	for i := range 64 {
		room.Players[0].Frames = append(room.Players[0].Frames, PresentationFrame{Sequence: uint64(i + 1), Ticks: int64(i * 3), Fruits: fruits, Events: []PresentationEvent{}})
	}
	wire, err := json.Marshal(room)
	if err != nil {
		t.Fatal(err)
	}
	allocations := testing.AllocsPerRun(10, func() {
		r, e := decodeRoom(wire)
		if e != nil || len(r.Players[0].Frames) != 64 {
			t.Fatal("room decode", e)
		}
	})
	t.Logf("history decode allocations: %.0f", allocations)
	if allocations > 50 {
		t.Fatalf("history decode allocated %.0f objects; budget is 50", allocations)
	}
	restored, err := decodeRoom(wire)
	if err != nil {
		t.Fatal(err)
	}
	// Store.Load must retain its own immutable document when a caller reuses input.
	for i := range wire {
		wire[i] = ' '
	}
	last, err := restored.Players[0].Frames[63].Decoded()
	if err != nil || len(last.Fruits) != 40 || last.Fruits[0].X != fruits[0].X {
		t.Fatal("history precision/ownership changed", err)
	}
}

func TestAppendingFrameWireCannotOverwriteNeighbor(t *testing.T) {
	room, err := decodeRoom([]byte(`{"players":[{"frames":[{"sequence":1,"ticks":3,"fruits":[],"events":[]},{"sequence":2,"ticks":6,"fruits":[],"events":[]}]}]}`))
	if err != nil {
		t.Fatal(err)
	}
	frames := room.Players[0].Frames
	first, _ := frames[0].MarshalJSON()
	second, _ := frames[1].MarshalJSON()
	expected := bytes.Clone(second)
	_ = append(first, []byte("12345678")...)
	actual, _ := frames[1].MarshalJSON()
	if !bytes.Equal(actual, expected) {
		t.Fatal("appending one frame changed the next historical frame")
	}
}
