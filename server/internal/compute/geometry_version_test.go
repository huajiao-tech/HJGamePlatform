package compute

import (
	"billiards.local/server/internal/simulation"
	"testing"

	pb "billiards.local/server/gen/worker/v1"
)

func TestSnapshotGeometryVersionPairs(t *testing.T) {
	for _, pair := range [][3]uint32{{1, 1, 1}, {1, 2, 1}, {1, 2, 2}, {1, 3, 2}, {1, 4, 3}, {2, 5, 4}, {1, 5, 4}, {2, 4, 4}, {2, 5, 3}} {
		s := &pb.Snapshot{Versions: &pb.Versions{SimulationId: simulation.ID, Protocol: pair[0], Physics: pair[1], Rules: 1, Table: pair[2]}, StateVersion: 1, Phase: pb.Phase_AIM, Rules: &pb.Rules{Winner: -1}}
		for i := 0; i < 16; i++ {
			s.Balls = append(s.Balls, &pb.Ball{Id: uint32(i), X: .2 + .1*float64(i%4), Y: .2 + .1*float64(i/4), Active: true, Rot: &pb.Quaternion{W: 1}, Pocket: -1})
		}
		want := pair == [3]uint32{2, 5, 4}
		if err := validateSnapshot(s); (err == nil) != want {
			t.Fatalf("snapshot version pair %v: error=%v", pair, err)
		}
	}
}
