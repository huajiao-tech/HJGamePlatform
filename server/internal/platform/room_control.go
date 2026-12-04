package platform

import (
	"billiards.local/server/internal/gamecontract"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"time"
)

const closePath = "/v2/server/room_close"

type RoomControlRequest struct {
	GameID string `json:"mg_id"`
	RoomID string `json:"room_id"`
	Reason string `json:"reason,omitempty"`
}
type RoomControlResult struct {
	GameID      string   `json:"mg_id"`
	RoomID      string   `json:"room_id"`
	State       string   `json:"state"`
	OperationID string   `json:"close_operation_id,omitempty"`
	ClosedAt    int64    `json:"closed_at,omitempty"`
	Cancelled   []string `json:"cancelled_round_ids,omitempty"`
}

// Empty cancellation lists must be [] (not null or omitted) for Live's strict client.
func (r RoomControlResult) MarshalJSON() ([]byte, error) {
	type alias RoomControlResult
	if r.State != "closed" {
		return json.Marshal(alias(r))
	}
	if r.Cancelled == nil {
		r.Cancelled = []string{}
	}
	return json.Marshal(struct {
		alias
		Cancelled []string `json:"cancelled_round_ids"`
	}{alias(r), r.Cancelled})
}
func (r RoomControlResult) closedFor(q RoomControlRequest) bool {
	if r.State != "closed" || r.GameID != q.GameID || r.RoomID != q.RoomID || !ValidOpaque(r.OperationID, 200) || r.ClosedAt <= 0 || r.Cancelled == nil || len(r.Cancelled) > 1024 {
		return false
	}
	for _, id := range r.Cancelled {
		if !ValidOpaque(id, 200) {
			return false
		}
	}
	return true
}
func (q RoomControlRequest) valid(close bool) bool {
	if !ValidGame(q.GameID) || !ValidOpaque(q.RoomID, 128) {
		return false
	}
	if !close {
		return q.Reason == ""
	}
	switch q.Reason {
	case "host_ended", "empty_mic", "business_room_closed", "start_compensated", "release_drained":
		return true
	}
	return false
}

type admissionProof struct {
	RoomContext  json.RawMessage
	Platform     Platform
	SDK          string
	Scope        Scope
	Generation   uint64
	Module       string
	GameRevision uint64
}
type admissionKey struct{}
type controlProof struct {
	Scope  Scope
	Reason string
}
type controlKey struct{}
type controlAuthKey struct{}

func sameRoom(a, b Scope) bool {
	return a.Environment == b.Environment && a.AppID == b.AppID && a.GameID == b.GameID && a.RoomID == b.RoomID
}

// lockRoom is called BEFORE the authoritative room row is locked. All writers
// use runtime -> application -> lifecycle -> room -> session/result ordering.
func (s *Service) lockRoom(ctx context.Context, tx *sql.Tx, id string) error {
	var scope Scope
	if e := tx.QueryRowContext(ctx, "SELECT environment,app_id,mg_id,room_id FROM gp_rooms WHERE internal_id=? AND module<>''", id).Scan(&scope.Environment, &scope.AppID, &scope.GameID, &scope.RoomID); e != nil {
		return RoomDenied
	}
	return s.lockScope(ctx, tx, scope)
}
func (s *Service) lockScope(ctx context.Context, tx *sql.Tx, scope Scope) error {
	if scope.Environment != s.Environment {
		return RoomDenied
	}
	a, e := s.Store.controlApplication(ctx, tx, scope.Environment, scope.AppID, true)
	if e != nil {
		return e
	}
	l, e := s.Store.lockLifecycle(ctx, tx, scope)
	if e != nil {
		return e
	}
	if p, ok := ctx.Value(controlKey{}).(controlProof); ok {
		if !sameRoom(p.Scope, scope) {
			return RoomDenied
		}
		return nil
	}
	_, admitting := ctx.Value(appProofKey{}).(appProof)
	_, interactive := ctx.Value(sessionProofKey{}).(Session)
	if (admitting || interactive) && (!a.Enabled || !a.permitsGame(scope.GameID)) {
		return AppDisabled
	}
	if p, ok := ctx.Value(admissionKey{}).(admissionProof); ok {
		if !a.permitsSDK(scope.GameID, p.Platform, p.SDK) {
			return GameDenied
		}
		if !sameRoom(p.Scope, scope) || p.Generation != l.Generation {
			return RoomDenied
		}

	} else if l.State != "open" {
		return RoomDenied
	}
	if p, ok := ctx.Value(sessionProofKey{}).(Session); ok {
		if !sameRoom(p.Scope, scope) || p.RoomGeneration != l.Generation {
			return RoomDenied
		}
	}
	return nil
}

func (s *Service) RoomInfo(ctx context.Context, app string, q RoomControlRequest) (RoomControlResult, error) {
	if !q.valid(false) {
		return RoomControlResult{}, Invalid
	}
	tx, e := s.Store.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if e != nil {
		return RoomControlResult{}, e
	}
	defer tx.Rollback()
	a, e := s.Store.controlApplication(ctx, tx, s.Environment, app, false)
	if e != nil {
		return RoomControlResult{}, e
	}
	if revision, ok := ctx.Value(controlAuthKey{}).(uint64); ok && revision != a.Revision {
		return RoomControlResult{}, BadSignature
	}
	scope := Scope{Environment: s.Environment, AppID: app, GameID: q.GameID, RoomID: q.RoomID}
	l, e := readLifecycle(ctx, tx, scope, false)
	if e != nil {
		return RoomControlResult{}, e
	}
	if l.State == "closed" {
		var result RoomControlResult
		if Decode(l.Closed, &result) != nil || !result.closedFor(q) {
			return result, Upstream
		}
		return result, nil
	}
	result := RoomControlResult{GameID: q.GameID, RoomID: q.RoomID, State: "not_found"}
	if l.bound() {
		m := s.Modules[l.Module]
		if m == nil {
			return result, Unsupported
		}
		_, err := m.Revision(ctx, gamecontract.RoomRef{Scope: scope, InternalRoom: l.Internal, Generation: l.Generation})
		if err == nil {
			result.State = "open"
		} else {
			var code interface{ GameErrorCode() string }
			if !errors.As(err, &code) || code.GameErrorCode() != "not_found" {
				return result, err
			}
		}
	}

	return result, nil
}

func (s *Service) CloseRoom(ctx context.Context, app, requestID string, raw []byte, q RoomControlRequest) (RoomControlResult, error) {
	if !q.valid(true) || !safeID.MatchString(requestID) {
		return RoomControlResult{}, Invalid
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	tx, e := s.Store.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if e != nil {
		return RoomControlResult{}, e
	}
	defer tx.Rollback()
	hash := Digest(raw)
	_, e = tx.ExecContext(ctx, `INSERT INTO gp_server_request_receipts(environment,app_id,path,request_id,body_hash,response,created_ms)
 VALUES(?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE request_id=request_id`, s.Environment, app, closePath, requestID, hash, []byte{}, s.Now().UnixMilli())
	if e != nil {
		return RoomControlResult{}, e
	}
	var stored string
	var response []byte
	e = tx.QueryRowContext(ctx, "SELECT body_hash,response FROM gp_server_request_receipts WHERE environment=? AND app_id=? AND path=? AND request_id=? FOR UPDATE", s.Environment, app, closePath, requestID).Scan(&stored, &response)
	if e != nil {
		return RoomControlResult{}, e
	}
	if stored != hash {
		return RoomControlResult{}, Conflict
	}
	a, e := s.Store.controlApplication(ctx, tx, s.Environment, app, true)
	if e != nil {
		return RoomControlResult{}, e
	}
	if revision, ok := ctx.Value(controlAuthKey{}).(uint64); ok && revision != a.Revision {
		return RoomControlResult{}, BadSignature
	}
	if !storedBytes(response, responseStorageLimit, true) || !validStoredDigest(stored) {
		return RoomControlResult{}, Upstream
	}
	if len(response) > 0 {
		var result RoomControlResult
		if Decode(response, &result) != nil || !result.closedFor(q) {
			return result, Upstream
		}
		return result, nil
	}
	scope := Scope{Environment: s.Environment, AppID: app, GameID: q.GameID, RoomID: q.RoomID}
	ctx = context.WithValue(ctx, controlKey{}, controlProof{scope, q.Reason})
	if e = s.lockScope(ctx, tx, scope); e != nil {
		return RoomControlResult{}, e
	}
	l, e := readLifecycle(ctx, tx, scope, true)
	if e != nil {
		return RoomControlResult{}, e
	}
	var result RoomControlResult
	if l.State == "closed" {
		if Decode(l.Closed, &result) != nil || !result.closedFor(q) {
			return result, Upstream
		}
	} else {
		if l.Generation == math.MaxUint64 {
			return result, Upstream
		}
		id, e := RandomID("close_", 24)
		if e != nil {
			return result, e
		}
		result = RoomControlResult{GameID: q.GameID, RoomID: q.RoomID, State: "closed", OperationID: id, ClosedAt: s.Now().UnixMilli(), Cancelled: []string{}}
		if l.bound() {
			m := s.Modules[l.Module]
			if m == nil {
				return result, Unsupported
			}
			result.Cancelled, e = m.CloseRoom(ctx, tx, gamecontract.RoomRef{Scope: scope, InternalRoom: l.Internal, Generation: l.Generation, Reason: q.Reason})
			if e != nil {
				return result, e
			}
		}
		response, e = marshalStored(result, responseStorageLimit)
		if e != nil {
			return result, e
		}
		_, e = tx.ExecContext(ctx, "UPDATE gp_rooms SET generation=generation+1,state='closed',closed_response=?,updated_ms=? WHERE environment=? AND app_id=? AND mg_id=? AND room_id=?", response, result.ClosedAt, s.Environment, app, q.GameID, q.RoomID)
		if e != nil {
			return result, e
		}
	}
	response, e = marshalStored(result, responseStorageLimit)
	if e != nil {
		return result, e
	}
	if _, e = tx.ExecContext(ctx, "UPDATE gp_server_request_receipts SET response=? WHERE environment=? AND app_id=? AND path=? AND request_id=?", response, s.Environment, app, closePath, requestID); e != nil {
		return result, e
	}
	if e = s.Store.commitAuthorization(tx); e != nil {
		return RoomControlResult{}, e
	}
	return result, nil
}
