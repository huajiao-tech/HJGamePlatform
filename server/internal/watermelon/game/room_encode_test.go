package game

import (
	"bytes"
	"encoding/json"
	"math"
	"reflect"
	"testing"
)

func TestStoredRoomEncodingMatchesStandardJSON(t *testing.T) {
	for _, count := range []int{-1, 0, 1, 8} {
		r := &Room{ID: "room", Scope: "scope<>&\"", Revision: 17, Phase: "playing", ResultSaved: true}
		if count >= 0 {
			r.Players = []*Player{}
		}
		for i := 0; i < count; i++ {
			p := &Player{ID: "player", Name: "a<>&\"世界", State: &Simulation{Schema: 3, RulesVersion: 5, Fruits: []Fruit{{ID: 1, X: 1.23456789}}}, Events: json.RawMessage(`[{"type":"merge","id":1}]`)}
			if i%3 == 1 {
				p.Frames = []PresentationFrame{}
			}
			if i%3 == 2 {
				f := PresentationFrame{Sequence: 1, Ticks: 3, Fruits: []VisibleFruit{{ID: 1, X: 2}}, Events: []PresentationEvent{{Type: "merge", EventID: "event"}}}
				cached, err := cacheFrame(f)
				if err != nil {
					t.Fatal(err)
				}
				p.Frames = []PresentationFrame{f, cached}
			}
			r.Players = append(r.Players, p)
		}
		if count == 8 {
			r.Players[3] = nil
		}
		want, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		got, err := marshalStoredRoom(r)
		if err != nil {
			t.Fatal(err)
		}
		var a, b any
		if json.Unmarshal(want, &a) != nil || json.Unmarshal(got, &b) != nil || !reflect.DeepEqual(a, b) {
			t.Fatalf("persisted JSON changed\nwant %s\ngot  %s", want, got)
		}
		loaded, err := decodeOwnedRoom(got)
		if err != nil {
			t.Fatal(err)
		}
		again, err := marshalStoredRoom(loaded)
		if err != nil || !bytes.Equal(again, got) {
			t.Fatalf("SQL read/write encoding drift: %v", err)
		}
	}
}

func TestStoredRoomEncodingRejectsInvalidFreshFrames(t *testing.T) {
	r := &Room{Players: []*Player{{Frames: []PresentationFrame{{Fruits: []VisibleFruit{{X: math.NaN()}}}}}}}
	if _, err := marshalStoredRoom(r); err == nil {
		t.Fatal("invalid fresh frame accepted")
	}
	// Corrupt DB input is still validated before any frame bytes can be cached.
	if _, err := decodeOwnedRoom([]byte(`{"players":[{"frames":[{"sequence":1,"ticks":3,"fruits":[bad]}]}]}`)); err == nil {
		t.Fatal("corrupt historical frame accepted")
	}
}

func BenchmarkStoredRoomEncoding(b *testing.B) {
	frame := PresentationFrame{Sequence: 1, Ticks: 600, Events: []PresentationEvent{}}
	for i := range 40 {
		frame.Fruits = append(frame.Fruits, VisibleFruit{ID: i + 1, Level: i % 5, X: 30 + float64(i%10)*53, Y: 25 + float64(i/10)*48})
	}
	cached, err := cacheFrame(frame)
	if err != nil {
		b.Fatal(err)
	}
	r := &Room{ID: "room", Scope: "app", Phase: "playing", Revision: 37}
	for range 8 {
		p := &Player{ID: "player", State: &Simulation{Schema: 3, RulesVersion: 5, Phase: "playing", Ticks: 600}}
		for range 64 {
			p.Frames = append(p.Frames, cached)
		}
		r.Players = append(r.Players, p)
	}
	for _, mode := range []string{"standard", "retained"} {
		b.Run(mode, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				var err error
				if mode == "standard" {
					_, err = json.Marshal(r)
				} else {
					_, err = marshalStoredRoom(r)
				}
				if err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
