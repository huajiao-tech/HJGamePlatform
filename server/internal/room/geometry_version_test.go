package room

import (
	"testing"

	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/simulation"
)

func TestRematchUsesOnlyCurrentGeometryVersion(t *testing.T) {
	for _, pair := range [][2]uint32{{3, 2}, {4, 3}} {
		r := &Room{MatchID: "previous", Phase: Finished, Versions: &pb.Versions{Protocol: 1, Physics: pair[0], Rules: 1, Table: pair[1]}}
		if err := r.resetMatch(); err != nil {
			t.Fatal(err)
		}
		if r.MatchID == "previous" || r.Phase != Waiting || !currentMode(r.Versions) {
			t.Fatal("rematch must change identity and use the only supported geometry")
		}
	}
}

func TestStoredGeometryVersionPairs(t *testing.T) {
	for _, pair := range [][2]uint32{{1, 1}, {2, 1}, {2, 2}, {3, 2}, {4, 3}, {3, 3}, {4, 2}, {5, 3}} {
		r := &Room{Schema: 1, ID: "room", MatchID: "match", Revision: 1, Phase: Waiting, Versions: &pb.Versions{Protocol: 1, Physics: pair[0], Rules: 1, Table: pair[1]}}
		want := pair[0] == 1 && pair[1] == 1 || pair[0] == 2 && (pair[1] == 1 || pair[1] == 2) || pair[0] == 3 && pair[1] == 2 || pair[0] == 4 && pair[1] == 3
		if err := validStored(r); (err == nil) != want {
			t.Fatalf("stored version pair %v: error=%v", pair, err)
		}
	}
}

func TestStoredNativeDemoRoomRequiresItsOwnSimulationIdentity(t *testing.T) {
	r := &Room{Schema: 1, ID: "room", MatchID: "match", Revision: 1, Phase: Waiting,
		Versions: &pb.Versions{Protocol: 2, Physics: 4, Table: 3, Rules: 1, SimulationId: simulation.NativeDemoID}}
	if err := validStored(r); err != nil {
		t.Fatalf("reopening a native Demo room: %v", err)
	}
	r.Versions.SimulationId = simulation.ID
	if err := validStored(r); err == nil {
		t.Fatal("native Demo room accepted with a different simulation identity")
	}
}
