package platform

import (
	"context"
	"database/sql"
	"encoding/json"
)

type sessionProofKey struct{}
type appProofKey struct{}
type appProof struct {
	ID, Environment string
	Revision        uint64
}

func appContext(ctx context.Context, a Application) context.Context {
	return context.WithValue(ctx, appProofKey{}, appProof{ID: a.ID, Environment: a.Environment, Revision: a.Revision})
}
func sessionContext(ctx context.Context, v Session) context.Context {
	v.Token = ""
	v.TicketHash = ""
	v.PreviousTicketHash = ""
	v.EncryptedTicket = nil
	return context.WithValue(ctx, sessionProofKey{}, v)
}

// Service is the injected commit guard. Game code sees only the generic port,
// never these tables or the application/token representations.
func (s *Service) Lock(ctx context.Context, tx *sql.Tx, id string) error {
	return s.lockRoom(ctx, tx, id)
}
func (s *Service) Validate(ctx context.Context, tx *sql.Tx, id string) error {
	if e := s.lockRoom(ctx, tx, id); e != nil {
		return e
	}
	if _, ok := ctx.Value(controlKey{}).(controlProof); ok {
		return nil
	}
	if proof, ok := ctx.Value(sessionProofKey{}).(Session); ok {
		if proof.InternalRoom != id {
			return RoomDenied
		}
		a, e := s.Store.controlApplication(ctx, tx, proof.Environment, proof.AppID, true)
		if e != nil {
			return e
		}
		if !a.Enabled || a.Revision != proof.AppRevision || !a.permitsSDK(proof.GameID, proof.Platform, proof.SDK) {
			return AppDisabled
		}
		var version uint64
		var state string
		var expires int64
		if e = tx.QueryRowContext(ctx, "SELECT version,state,expires_ms FROM gp_sessions WHERE session_id=? FOR SHARE", proof.ID).Scan(&version, &state, &expires); e != nil {
			return NeedsAuth
		}
		if version != proof.Version || state != "active" || expires <= s.Now().UnixMilli() {
			return NeedsAuth
		}
	}
	if proof, ok := ctx.Value(appProofKey{}).(appProof); ok {
		a, e := s.Store.controlApplication(ctx, tx, proof.Environment, proof.ID, true)
		if e != nil {
			return e
		}
		if !a.Enabled || a.Revision != proof.Revision {
			return AppDisabled
		}
	}
	return nil
}

// DrainApp persists admission revocation before closing each instance. Repeating
// after a partial failure converges; it never silently re-enables an application.
func (s *Service) DrainApp(ctx context.Context, app, actor string) error {
	a, e := s.Store.controlApplication(ctx, s.Store.DB, s.Environment, app, false)
	if e != nil {
		return e
	}
	if a.Enabled {
		a.Enabled = false
		if e = s.Store.UpdateApplication(ctx, a, actor); e != nil {
			return e
		}
	}
	rows, e := s.Store.DB.QueryContext(ctx, "SELECT mg_id,room_id FROM gp_rooms WHERE environment=? AND app_id=? AND state='open' ORDER BY mg_id,room_id", s.Environment, app)
	if e != nil {
		return e
	}
	var rooms []RoomControlRequest
	for rows.Next() {
		q := RoomControlRequest{Reason: "release_drained"}
		if e = rows.Scan(&q.GameID, &q.RoomID); e != nil {
			rows.Close()
			return e
		}
		rooms = append(rooms, q)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return e
	}
	for _, q := range rooms {
		request, e := RandomID("drain-", 24)
		if e != nil {
			return e
		}
		raw, e := json.Marshal(q)
		if e != nil {
			return e
		}
		if _, e = s.CloseRoom(ctx, app, request, raw, q); e != nil {
			return e
		}
	}
	return nil
}
