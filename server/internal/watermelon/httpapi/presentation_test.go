package httpapi

import (
	"billiards.local/server/internal/watermelon/game"
	"encoding/json"
	"testing"
)

func TestPresentationCursorResetDeltaAndWindowGap(t *testing.T) {
	self := &game.SelfView{MatchID: "m", FrameSequence: 3, Checkpoint: &game.Simulation{Ticks: 9}, Events: json.RawMessage(`[{"type":"merge"}]`), Frames: []game.PresentationFrame{
		{Sequence: 1, Ticks: 3, Events: []game.PresentationEvent{{Type: "merge", EventID: "one", Tick: 3}}},
		{Sequence: 2, Ticks: 6, Events: []game.PresentationEvent{}},
		{Sequence: 3, Ticks: 9, Events: []game.PresentationEvent{{Type: "merge", EventID: "three", Tick: 9}}},
	}}
	first, cursor, _ := presentationView(self, presentationCursor{}, false)
	if !first.PresentationReset || len(first.Frames) != 1 || first.Frames[0].Sequence != 3 || len(first.Frames[0].Events) != 0 || string(first.Events) != "[]" || first.Checkpoint.Ticks != 9 {
		t.Fatalf("unsafe initial baseline: %+v", first)
	}
	if len(self.Frames[2].Events) != 1 || len(self.Events) == 2 {
		t.Fatal("reset mutated committed event history")
	}
	self.FrameSequence = 4
	self.Frames = append(self.Frames, game.PresentationFrame{Sequence: 4, Ticks: 12, Events: []game.PresentationEvent{{Type: "merge", EventID: "four", Tick: 12}}})
	delta, next, _ := presentationView(self, cursor, false)
	if delta.PresentationReset || len(delta.Frames) != 1 || delta.Frames[0].Events[0].EventID != "four" {
		t.Fatalf("bad incremental delivery: %+v", delta)
	}
	unchanged, _, _ := presentationView(self, next, false)
	if unchanged.PresentationReset || len(unchanged.Frames) != 0 {
		t.Fatal("duplicate frames replayed")
	}
	explicit, _, _ := presentationView(self, next, true)
	if !explicit.PresentationReset || len(explicit.Frames) != 1 || len(explicit.Frames[0].Events) != 0 {
		t.Fatal("sync replayed effects")
	}
	self.FrameSequence = 7
	self.Frames = []game.PresentationFrame{{Sequence: 6, Ticks: 18}, {Sequence: 7, Ticks: 21, Events: []game.PresentationEvent{{Type: "merge", EventID: "seven", Tick: 21}}}}
	gap, _, _ := presentationView(self, next, false)
	if !gap.PresentationReset || len(gap.Frames) != 1 || gap.Frames[0].Sequence != 7 || len(gap.Frames[0].Events) != 0 {
		t.Fatal("window gap did not reset safely")
	}
	self.MatchID = "next"
	self.FrameSequence = 1
	self.Frames = []game.PresentationFrame{{Sequence: 1}}
	changed, _, _ := presentationView(self, next, false)
	if !changed.PresentationReset || changed.Frames[0].Sequence != 1 {
		t.Fatal("new match retained previous cursor")
	}
	if got, cleared, _ := presentationView(nil, next, false); got != nil || cleared.Initialized {
		t.Fatal("waiting room retained private cursor")
	}
}

func TestPresentationClientCannotUploadCheckpoint(t *testing.T) {
	for _, field := range []string{`"checkpoint":{"score":999}`, `"score":999`, `"frames":[]`, `"frameSequence":1`, `"stateAgeMs":0`} {
		var q request
		data := []byte(`{"type":"command","requestId":"upload","command":{"kind":"drop","operationId":"upload","roomId":"room","matchId":"match","x":200,` + field + `}}`)
		if decode(data, &q) == nil {
			t.Fatal("accepted client authority", field)
		}
	}
}
