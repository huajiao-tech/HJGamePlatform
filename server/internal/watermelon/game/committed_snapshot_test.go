package game

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
)

func TestCommittedSnapshotOwnsMutableFieldsAndMatchesPersistence(t *testing.T) {
	reason := "left"
	x := 12.0
	r := &Room{ID: "room", Scope: "app", PreviousResult: &RoomView{MatchID: "old"}, Players: []*Player{
		{ID: "player", Events: json.RawMessage(`[ { "type":"merge" } ]`),
			State:  &Simulation{Fruits: []Fruit{{ID: 1, X: 12}}, PendingRemoval: &PendingRemoval{ID: 1}, EndReason: &reason},
			Frames: []PresentationFrame{{Sequence: 1, Ticks: 3, Fruits: []VisibleFruit{{ID: 1, X: 12}}, Events: []PresentationEvent{{Type: "merge", X: &x}}}},
		},
	}}
	frozen, err := freezeSnapshot(r)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := marshalStoredRoom(r)
	if err != nil {
		t.Fatal(err)
	}
	loaded, err := decodeOwnedRoom(wire)
	if err != nil {
		t.Fatal(err)
	}
	want, _ := json.Marshal(loaded)
	got, _ := json.Marshal(frozen)
	if !bytes.Equal(want, got) || frozen.PreviousResult != nil {
		t.Fatal("snapshot differs from persisted data")
	}
	r.Players[0].State.Fruits[0].X = 99
	r.Players[0].State.PendingRemoval.ID = 99
	*r.Players[0].State.EndReason = "changed"
	r.Players[0].Frames[0].Fruits[0].X = 99
	x = 99
	r.Players[0].Events[0] = 'x'
	a, b := cloneSnapshot(frozen), cloneSnapshot(frozen)
	a.Players[0].State.Fruits[0].X = 88
	a.Players[0].State.PendingRemoval.ID = 88
	*a.Players[0].State.EndReason = "other"
	a.Players[0].Events[0] = 'x'
	a.Players[0].Frames[0] = PresentationFrame{}
	actual, _ := json.Marshal(b)
	if !bytes.Equal(actual, want) {
		t.Fatal("caller mutation leaked into committed snapshot")
	}
}

func TestCommittedSnapshotEntriesAreBoundedAndIndependent(t *testing.T) {
	var c committedSnapshots
	var wg sync.WaitGroup
	for i := range 64 {
		wg.Go(func() { e := c.entry(fmt.Sprint(i)); e.mu.Lock(); e.room = &Room{ID: fmt.Sprint(i)}; e.mu.Unlock() })
	}
	wg.Wait()
	if len(c.entries) != committedSnapshotLimit || len(c.order) != committedSnapshotLimit {
		t.Fatal("unbounded snapshot retention")
	}
}
