package room

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"strings"
)

// EnableConnectedRoomScheduling is called before serving WS requests. Direct
// room tools retain their existing global scan unless explicitly enabled.
func (s *Service) EnableConnectedRoomScheduling() {
	s.connectedMu.Lock()
	defer s.connectedMu.Unlock()
	if s.connectedRooms == nil {
		s.connectedRooms = make(map[string]uint64)
	}
}

// The caller supplies only an authenticated internal room ID. A disconnect does
// not remove it; outstanding deadlines must still run while nobody is online.
func (s *Service) RegisterConnectedRoom(id string) {
	if !validID(id) {
		return
	}
	s.connectedMu.Lock()
	defer s.connectedMu.Unlock()
	if s.connectedRooms != nil {
		s.connectedEpoch++
		s.connectedRooms[id] = s.connectedEpoch
	}
}
func (s *Service) connectedRoomSnapshot() (map[string]uint64, bool) {
	s.connectedMu.RLock()
	defer s.connectedMu.RUnlock()
	if s.connectedRooms == nil {
		return nil, false
	}
	snapshot := make(map[string]uint64, len(s.connectedRooms))
	for id, epoch := range s.connectedRooms {
		if s.namespace == "" || strings.HasPrefix(id, s.namespace) {
			snapshot[id] = epoch
		}
	}
	return snapshot, true
}
func (s *Service) connectedRoomIDs() ([]string, bool) {
	snapshot, enabled := s.connectedRoomSnapshot()
	ids := make([]string, 0, len(snapshot))
	for id := range snapshot {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids, enabled
}
func (s *Service) forgetConnectedRoom(id string, epoch uint64) {
	s.connectedMu.Lock()
	defer s.connectedMu.Unlock()
	if s.connectedRooms[id] == epoch {
		delete(s.connectedRooms, id)
	}
}

// Restrict by the local set before applying a global deadline limit. Reading
// closed state also prunes rooms with due_ms=0; finished matches stay registered.
func (s *Service) connectedDueRooms(ctx context.Context, epochs map[string]uint64, limit int) ([]dueRoom, error) {
	ids := make([]string, 0, len(epochs))
	for id := range epochs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	result := make([]dueRoom, 0)
	now := s.clock().UnixMilli()
	for start := 0; start < len(ids); start += 256 {
		end := min(start+256, len(ids))
		batch := ids[start:end]
		marks := make([]string, len(batch))
		args := make([]any, len(batch))
		for i, id := range batch {
			marks[i] = "?"
			args[i] = id
		}
		rows, err := s.db.QueryContext(ctx, "SELECT room_id,due_ms,JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4),'$.closed')) FROM billiards_rooms WHERE room_id IN ("+strings.Join(marks, ",")+")", args...)
		if err != nil {
			return nil, err
		}
		closed := []string{}
		for rows.Next() {
			var entry dueRoom
			var state sql.NullString
			if err = rows.Scan(&entry.id, &entry.dueMS, &state); err != nil {
				rows.Close()
				return nil, err
			}
			if state.Valid && state.String != "true" && state.String != "false" {
				rows.Close()
				return nil, errors.New("invalid room closed state")
			}
			if state.String == "true" {
				closed = append(closed, entry.id)
			} else if entry.dueMS > 0 && entry.dueMS <= now {
				result = append(result, entry)
			}
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
		for _, id := range closed {
			s.forgetConnectedRoom(id, epochs[id])
		}
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].dueMS != result[j].dueMS {
			return result[i].dueMS < result[j].dueMS
		}
		return result[i].id < result[j].id
	})
	if len(result) > limit {
		result = result[:limit]
	}
	return result, nil
}
