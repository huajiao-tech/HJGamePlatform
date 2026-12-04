package platform

import (
	"billiards.local/server/internal/gamecontract"
	"context"
)

// No generic presence/counter tables are required when report subscriptions are
// disabled. Seat/connection leases remain the corresponding game's business.
func (s *Service) touch(ctx context.Context, v Session, observing bool) error {
	m, e := s.module(v)
	if e != nil {
		return e
	}
	if p, ok := m.(gamecontract.Presence); ok {
		return p.Touch(sessionContext(ctx, v), v.access(), observing)
	}
	return nil
}
func (s *Service) connection(ctx context.Context, v Session, _ string, active bool) error {
	if !active {
		return nil
	}
	return s.touch(ctx, v, false)
}
