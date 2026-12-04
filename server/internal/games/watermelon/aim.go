package watermelon

import "billiards.local/server/internal/gamecontract"

// Aiming is ephemeral presentation, never a durable operation or core input.
// One value per connected actor keeps it bounded across rooms and matches.
type aimState struct {
	room, match, client string
	x                   float64
}

func (m *Module) aim(v gamecontract.Access, target, match string) float64 {
	v.UID = target
	m.mu.Lock()
	defer m.mu.Unlock()
	value, ok := m.aims[actorKey(v)]
	if ok && value.room == v.InternalRoom && value.match == match && value.client == m.latest[actorKey(v)] {
		return value.x
	}
	return 292
}
