package room

import (
	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/simulation"
)

// currentVersions is the only mode used for new or restarted matches. Older
// documents remain readable so a captain can explicitly end an old match.
func currentVersions() *pb.Versions {
	return &pb.Versions{Protocol: 2, Physics: simulation.Physics, Rules: 1, Table: simulation.Table, SimulationId: simulation.ActiveID}
}

func CurrentVersions() *pb.Versions { return currentVersions() }

func currentMode(v *pb.Versions) bool {
	return v != nil && v.Protocol == 2 && v.Physics == simulation.Physics && v.Rules == 1 && v.Table == simulation.Table && v.SimulationId == simulation.ActiveID
}

func CurrentMode(v *pb.Versions) bool { return currentMode(v) }
