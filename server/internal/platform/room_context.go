package platform

import (
	"bytes"
	"context"
	"encoding/json"
)

const roomContextLimit = 4096

// Room initialization is signed application data, never a client-supplied role.
// Canonical bytes make object-key order irrelevant to concurrent first loads.
func canonicalRoomContext(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	if len(raw) > roomContextLimit {
		return nil, Upstream
	}
	var fields map[string]json.RawMessage
	if Decode(raw, &fields) != nil || len(fields) == 0 {
		return nil, Upstream
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var value any
	if decoder.Decode(&value) != nil {
		return nil, Upstream
	}
	canonical, err := json.Marshal(value)
	if err != nil || len(canonical) > roomContextLimit {
		return nil, Upstream
	}
	return canonical, nil
}

type roomAuthorization struct {
	Expires int64
	Context json.RawMessage
}

// Renewal and admission must preserve the room's original initialization.
func (s *Service) authorize(ctx context.Context, a Application, v Session, action string) (int64, error) {
	grant, err := s.authorizeRoom(ctx, a, v, action)
	if err == nil && !bytes.Equal(grant.Context, v.RoomContext) {
		err = Conflict
	}
	return grant.Expires, err
}
