package game

import "context"

type computeRoomKey struct{}

// WithComputeRoom groups disposable calculation requests by their authoritative
// room. Scope and room come from the loaded Room, never from a worker payload.
// It affects admission order only, not the RPC protocol or simulation output.
func WithComputeRoom(ctx context.Context, scope, room string) context.Context {
	return context.WithValue(ctx, computeRoomKey{}, scope+"\x00"+room)
}

func ComputeRoom(ctx context.Context) string {
	room, _ := ctx.Value(computeRoomKey{}).(string)
	return room
}

func (s *Service) compute(ctx context.Context, room *Room, state *Simulation, seed uint32, until int64, action *Action) (*ComputeResult, error) {
	return s.Computer.Compute(WithComputeRoom(ctx, room.Scope, room.ID), state, seed, until, action)
}

func computeParallelism(c Computer) int {
	if hint, ok := c.(interface{ ComputeParallelism() int }); ok {
		return max(1, hint.ComputeParallelism())
	}
	return 8 // Other Computers still receive at most the room's eight boards.
}
