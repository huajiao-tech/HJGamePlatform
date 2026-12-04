package platform

import (
	"bytes"
	"context"
	"database/sql"
	_ "embed"
	"errors"
)

// Retained only as an immutable historical migration asset.
//
//go:embed schema-v3.sql
var roomControlSchema string

type lifecycle struct {
	Exists           bool
	Generation       uint64
	State            string
	Closed           []byte
	Internal, Module string
	Context          []byte
}

// A reserved internal ID is not a business-room binding until module is set.
func (v lifecycle) bound() bool { return v.Exists && v.Module != "" && v.Internal != "" }

type rowQuery interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func readLifecycle(ctx context.Context, q rowQuery, scope Scope, lock bool) (lifecycle, error) {
	var v lifecycle
	query := "SELECT generation,state,closed_response,internal_id,module,room_context FROM gp_rooms WHERE environment=? AND app_id=? AND mg_id=? AND room_id=?"
	if lock {
		query += " FOR UPDATE"
	}
	e := q.QueryRowContext(ctx, query, scope.Environment, scope.AppID, scope.GameID, scope.RoomID).Scan(&v.Generation, &v.State, &v.Closed, &v.Internal, &v.Module, &v.Context)
	if errors.Is(e, sql.ErrNoRows) {
		return lifecycle{State: "open"}, nil
	}
	if e != nil {
		return v, e
	}
	v.Exists = true
	canonical, contextErr := canonicalRoomContext(v.Context)
	if contextErr != nil || !bytes.Equal(canonical, v.Context) {
		return v, Upstream
	}
	generation := v.Generation
	if v.State == "closed" {
		if generation == 0 || !storedBytes(v.Closed, responseStorageLimit, false) {
			return v, Upstream
		}
		generation--
	} else if v.State != "open" || len(v.Closed) != 0 {
		return v, Upstream
	}
	if v.Internal != roomKey(scope, generation) || v.Module != "" && (!safeID.MatchString(v.Module) || len(v.Module) > 64) {
		return v, Upstream
	}
	return v, nil
}
func (s *Store) lockLifecycle(ctx context.Context, tx *sql.Tx, scope Scope) (lifecycle, error) {
	// Existing rooms only need a current row lock. Repeated no-op UPSERTs
	// acquire insert-intention/next-key locks and deadlock across hot rooms.
	// The first read is nonlocking so a missing row does not gain a gap lock
	// before the existing creation path. Always re-read existing rows FOR UPDATE.
	existing, e := readLifecycle(ctx, tx, scope, false)
	if e != nil {
		return existing, e
	}
	if existing.Exists {
		locked, err := readLifecycle(ctx, tx, scope, true)
		if err == nil && !locked.Exists {
			err = Upstream
		}
		return locked, err
	}
	_, e = tx.ExecContext(ctx, "INSERT INTO gp_rooms(environment,app_id,mg_id,room_id,internal_id,generation,state,closed_response,updated_ms) VALUES(?,?,?,?,?,0,'open',?,?) ON DUPLICATE KEY UPDATE generation=generation", scope.Environment, scope.AppID, scope.GameID, scope.RoomID, roomKey(scope, 0), []byte{}, s.Now().UnixMilli())
	if e != nil {
		return lifecycle{}, e
	}
	v, e := readLifecycle(ctx, tx, scope, true)
	if e == nil && !v.Exists {
		return v, Upstream
	}
	return v, e
}
func (s *Store) validSessionRoom(ctx context.Context, q rowQuery, v Session) error {
	l, e := readLifecycle(ctx, q, v.Scope, false)
	if e != nil {
		return e
	}
	if !l.bound() || l.State != "open" || l.Generation != v.RoomGeneration || l.Internal != v.InternalRoom || l.Module != v.Module || !bytes.Equal(l.Context, v.RoomContext) {
		return RoomDenied
	}
	return nil
}
func (s *Store) controlApplication(ctx context.Context, q rowQuery, env, id string, lock bool) (Application, error) {
	var raw []byte
	var a Application
	query := "SELECT document FROM gp_applications WHERE environment=? AND app_id=?"
	if lock {
		query += " FOR SHARE"
	}
	e := q.QueryRowContext(ctx, query, env, id).Scan(&raw)
	if errors.Is(e, sql.ErrNoRows) {
		return a, AppDisabled
	}
	if e != nil {
		return a, e
	}
	if !storedBytes(raw, catalogStorageLimit, false) || Decode(raw, &a) != nil || a.ID != id || a.Environment != env || a.AppKey == "" || a.validateInline() != nil {
		return a, Upstream
	}
	a.legacyGames = a.Games
	a.grants, e = applicationGames(ctx, q, id, lock)
	if e != nil {
		return a, e
	}
	// Expose a derived list for historical operator summaries only.
	a.Games = nil
	for _, grant := range a.grants {
		if grant.Enabled {
			found := false
			for _, id := range a.Games {
				if id == grant.GameID {
					found = true
				}
			}
			if !found {
				a.Games = append(a.Games, grant.GameID)
			}
		}
	}
	return a, nil
}
