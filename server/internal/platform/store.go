package platform

import (
	"billiards.local/server/internal/gamecontract"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"github.com/go-sql-driver/mysql"
	"log/slog"
	"strings"
	"sync/atomic"
	"time"
)

// Historical migrations remain immutable assets, not startup requirements.
//
//go:embed schema.sql
var schema string

//go:embed control-schema.sql
var controlSchema string

type Store struct {
	DB          *sql.DB
	Now         func() time.Time
	Environment string
	// ReleaseID is optional historical storage metadata, never an authorization fence.
	ReleaseID      string
	authGeneration atomic.Uint64
	sessionChanges [256]atomic.Uint64
}
type Runtime struct {
	Maintenance      bool
	ControlNotBefore int64
}
type Scope = gamecontract.Scope
type Session struct {
	Launch      *Game           `json:"launch,omitempty"`
	RoomContext json.RawMessage `json:"room_context,omitempty"`
	Scope
	AppRevision    uint64 `json:"app_revision"`
	RoomGeneration uint64 `json:"room_generation"`
	ID             string `json:"session_id"`
	Subject        string `json:"subject_id"`
	InternalRoom   string `json:"internal_room"`
	Module         string `json:"module"`
	// ReleaseID preserves old session JSON without imposing a runtime pairing.
	ReleaseID string   `json:"release_id"`
	ClientID  string   `json:"client_id"`
	Platform  Platform `json:"platform"`
	Package   string   `json:"package_id"`
	Versions
	User               UserInfo `json:"user_info"`
	TokenExpires       int64    `json:"token_expires"`
	RoomExpires        int64    `json:"room_expires"`
	Token              string   `json:"-"`
	TicketHash         string   `json:"-"`
	PreviousTicketHash string   `json:"previous_ticket_hash,omitempty"`
	RecoveryUntil      int64    `json:"recovery_until,omitempty"`
	EncryptedTicket    []byte   `json:"encrypted_ticket,omitempty"`
	RecoveredTicket    bool     `json:"-"`
	State              string   `json:"-"`
	Version            uint64   `json:"-"`
	Expires            int64    `json:"-"`
}

func (v Session) access() gamecontract.Access {
	return gamecontract.Access{Scope: v.Scope, Subject: v.Subject, InternalRoom: v.InternalRoom, ClientID: v.ClientID, RoomGeneration: v.RoomGeneration, Nickname: v.User.Nickname, Avatar: v.User.Avatar, RoomContext: append(json.RawMessage(nil), v.RoomContext...)}
}
func (v Session) ref() gamecontract.RoomRef {
	return gamecontract.RoomRef{Scope: v.Scope, InternalRoom: v.InternalRoom, Generation: v.RoomGeneration}
}

// Migrate never initializes or alters a game's or content service's tables.
func (s *Store) Migrate(ctx context.Context, env, _ string, actor string) error {
	if env != "test" && env != "prod" || !ValidOpaque(actor, 128) {
		return Invalid
	}
	c, e := s.DB.Conn(ctx)
	if e != nil {
		return e
	}
	defer c.Close()
	var locked int
	if e = c.QueryRowContext(ctx, "SELECT GET_LOCK('game-control-schema',10)").Scan(&locked); e != nil || locked != 1 {
		return errors.New("control migration lock unavailable")
	}
	defer c.ExecContext(context.Background(), "SELECT RELEASE_LOCK('game-control-schema')")
	expected, e := expectedSchemaSource(controlSchema, 7)
	if e != nil {
		return e
	}
	// Validate every pre-existing target before creating anything else.
	for name, contract := range expected {
		var n int
		if e = c.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?", name).Scan(&n); e != nil {
			return e
		}
		if n > 0 {
			if e = validateTables(ctx, c, map[string]tableContract{name: contract}); e != nil {
				return e
			}
		}
	}
	for _, ddl := range strings.Split(controlSchema, ";") {
		if strings.TrimSpace(ddl) != "" {
			if _, e = c.ExecContext(ctx, ddl); e != nil {
				return e
			}
		}
	}
	return validateTables(ctx, c, expected)
}
func (s *Store) Validate(ctx context.Context) error {
	v, e := expectedSchemaSource(controlSchema, 7)
	if e != nil {
		return e
	}
	return validateTables(ctx, s.DB, v)
}
func (s *Store) Runtime(_ context.Context, env string) (Runtime, error) {
	if env != s.Environment {
		return Runtime{}, Upgrade
	}
	return Runtime{}, nil
}
func (s *Store) Register(ctx context.Context, a Application, actor string) (Application, error) {
	if !ValidOpaque(actor, 128) {
		return a, Invalid
	}
	var e error
	a, e = registrationIdentity(a)
	if e != nil {
		return a, e
	}
	a.Revision = 1
	if a.ReleaseID == "" {
		a.ReleaseID = s.ReleaseID
	}
	if e = a.validateInline(); e != nil {
		return a, e
	}
	body, e := marshalStored(a, catalogStorageLimit)
	if e != nil {
		return a, e
	}
	_, e = s.DB.ExecContext(ctx, "INSERT INTO gp_applications(environment,app_id,document) VALUES(?,?,?)", a.Environment, a.ID, body)
	var duplicate *mysql.MySQLError
	if errors.As(e, &duplicate) && duplicate.Number == 1062 {
		return a, Conflict
	}
	if e == nil {
		slog.Info("application_registered", "app_id", a.ID, "actor", actor)
	}
	return a, e
}
func (s *Store) Application(ctx context.Context, env, id string) (Application, error) {
	a, e := s.controlApplication(ctx, s.DB, env, id, false)
	if e == nil && !a.Enabled {
		e = AppDisabled
	}
	return a, e
}

// GetApplication is for authenticated operator commands. Callers must emit only
// ApplicationSummary; the returned document contains private server material.
func (s *Store) GetApplication(ctx context.Context, env, id string) (Application, error) {
	return s.controlApplication(ctx, s.DB, env, id, false)
}
func (s *Store) UpdateApplication(ctx context.Context, a Application, actor string) error {
	if !ValidOpaque(actor, 128) {
		return Invalid
	}
	if e := a.validateInline(); e != nil {
		return e
	}
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	// Configuration writers need an exclusive application lock before reading
	// the CAS revision. Admission/command readers retain their shared locks.
	var locked string
	if e = tx.QueryRowContext(ctx, "SELECT app_id FROM gp_applications WHERE environment=? AND app_id=? FOR UPDATE", a.Environment, a.ID).Scan(&locked); e != nil {
		return e
	}
	old, e := s.controlApplication(ctx, tx, a.Environment, a.ID, true)
	if e != nil {
		return e
	}
	if old.Revision != a.Revision {
		return Conflict
	}
	if old.AppKey != a.AppKey {
		return Invalid
	}
	if old.TokenEncryptionKey != a.TokenEncryptionKey {
		var active int
		if e = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM gp_sessions WHERE environment=? AND app_id=? AND state<>'revoked' AND expires_ms>?", a.Environment, a.ID, s.Now().Add(-time.Minute).UnixMilli()).Scan(&active); e != nil {
			return e
		}
		if active > 0 {
			return Conflict
		}
	}
	a.Games = old.legacyGames // Preserve old documents for rollback; never authorize from it.
	a.Revision++
	body, e := marshalStored(a, catalogStorageLimit)
	if e != nil {
		return e
	}
	if _, e = tx.ExecContext(ctx, "UPDATE gp_applications SET document=? WHERE environment=? AND app_id=?", body, a.Environment, a.ID); e != nil {
		return e
	}
	if _, e = tx.ExecContext(ctx, "UPDATE gp_sessions SET state='revoked',version=version+1 WHERE environment=? AND app_id=?", a.Environment, a.ID); e != nil {
		return e
	}
	e = s.commitAuthorization(tx)
	if e == nil {
		slog.Info("application_updated", "app_id", a.ID, "actor", actor)
	}
	return e
}
func (s *Store) ConsumeNonce(ctx context.Context, env, app, direction, nonce string, until int64) (bool, error) {
	_, e := s.DB.ExecContext(ctx, "INSERT INTO gp_nonces(environment,app_id,direction,nonce,expires_ms) VALUES(?,?,?,?,?)", env, app, direction, nonce, until)
	var duplicate *mysql.MySQLError
	if errors.As(e, &duplicate) && duplicate.Number == 1062 {
		return false, nil
	}
	return e == nil, e
}
func (s *Store) CleanupNonces(ctx context.Context) error {
	_, e := s.DB.ExecContext(ctx, "DELETE FROM gp_nonces WHERE expires_ms<? LIMIT 1000", s.Now().UnixMilli())
	return e
}
func (s *Store) Identities(ctx context.Context, scope Scope) (string, string, error) {
	proof, ok := ctx.Value(admissionKey{}).(admissionProof)
	if !ok || !sameRoom(scope, proof.Scope) || proof.Module == "" {
		return "", "", RoomDenied
	}
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return "", "", e
	}
	defer tx.Rollback()
	game, e := s.gameTx(ctx, tx, scope.GameID)
	if e != nil {
		return "", "", e
	}
	if !game.Enabled || game.Revision != proof.GameRevision || game.Module != proof.Module {
		return "", "", GameDenied
	}
	a, e := s.controlApplication(ctx, tx, scope.Environment, scope.AppID, true)
	if e != nil {
		return "", "", e
	}
	if !a.Enabled || !a.permitsSDK(scope.GameID, proof.Platform, proof.SDK) {
		return "", "", AppDisabled
	}
	app, ok := ctx.Value(appProofKey{}).(appProof)
	if !ok || app.ID != a.ID || app.Environment != a.Environment || app.Revision != a.Revision {
		return "", "", AppDisabled
	}
	l, e := s.lockLifecycle(ctx, tx, scope)
	if e != nil {
		return "", "", e
	}
	if proof.Generation != l.Generation {
		return "", "", RoomDenied
	}
	internal := roomKey(scope, l.Generation)
	if l.State == "open" && l.bound() && (l.Module != proof.Module || l.Internal != internal) {
		return "", "", Conflict
	}
	if l.State == "open" && l.bound() && !bytes.Equal(l.Context, proof.RoomContext) {
		return "", "", Conflict
	}
	roomContext := []byte(proof.RoomContext)
	if roomContext == nil {
		roomContext = []byte{}
	}
	if _, e = tx.ExecContext(ctx, "UPDATE gp_rooms SET internal_id=?,module=?,room_context=?,state='open',closed_response=?,updated_ms=? WHERE environment=? AND app_id=? AND mg_id=? AND room_id=?", internal, proof.Module, roomContext, []byte{}, s.Now().UnixMilli(), scope.Environment, scope.AppID, scope.GameID, scope.RoomID); e != nil {
		return "", "", e
	}
	return actorKey(scope), internal, tx.Commit()
}
func (s *Store) ExternalUsers(ctx context.Context, env, app string, subjects ...string) (map[string]string, error) {
	result := map[string]string{}
	seen := map[string]bool{}
	args := []any{env, app}
	marks := []string{}
	for _, id := range subjects {
		if id != "" && !seen[id] {
			seen[id] = true
			args = append(args, id)
			marks = append(marks, "?")
		}
	}
	if len(marks) == 0 {
		return result, nil
	}
	if len(marks) > 512 {
		return nil, Invalid
	}
	rows, e := s.DB.QueryContext(ctx, "SELECT DISTINCT actor_key,external_uid FROM gp_sessions WHERE environment=? AND app_id=? AND actor_key IN ("+strings.Join(marks, ",")+")", args...)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	for rows.Next() {
		var id, uid string
		if e = rows.Scan(&id, &uid); e != nil {
			return nil, e
		}
		if old, ok := result[id]; ok && old != uid {
			return nil, Conflict
		}
		result[id] = uid
	}
	return result, rows.Err()
}
func (s *Store) vault(ctx context.Context, env, app string) (*Vault, error) {
	a, e := s.controlApplication(ctx, s.DB, env, app, false)
	if e != nil {
		return nil, e
	}
	key, e := decodeSecret(a.TokenEncryptionKey)
	if e != nil {
		return nil, e
	}
	return NewVault(key)
}

// The additive response resource is client-pinned, not needed for renewal.
// Keep stored launch documents readable by old Go during rolling deployment.
func marshalSession(v *Session) ([]byte, error) {
	stored := *v
	if v.Launch != nil {
		launch := *v.Launch
		launch.Resource = nil
		stored.Launch = &launch
	}
	return marshalStored(&stored, sessionStorageLimit)
}
func (s *Store) CreateSession(ctx context.Context, v *Session, ticket string) error {
	v.ReleaseID = s.ReleaseID
	data, e := marshalSession(v)
	if e != nil {
		return e
	}
	vault, e := s.vault(ctx, v.Environment, v.AppID)
	if e != nil {
		return e
	}
	encrypted, e := sealStoredToken(vault, v.Token, v.ID)
	if e != nil {
		return e
	}
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if proof, ok := ctx.Value(admissionKey{}).(admissionProof); ok {
		game, err := s.gameTx(ctx, tx, v.GameID)
		if err != nil {
			return err
		}
		if !game.Enabled || game.Revision != proof.GameRevision || game.Module != v.Module {
			return GameDenied
		}
	}
	a, e := s.controlApplication(ctx, tx, v.Environment, v.AppID, true)
	if e != nil {
		return e
	}
	if !a.Enabled || a.Revision != v.AppRevision || !a.permitsSDK(v.GameID, v.Platform, v.SDK) {
		return AppDisabled
	}
	if _, e = s.lockLifecycle(ctx, tx, v.Scope); e != nil {
		return e
	}
	if e = s.validSessionRoom(ctx, tx, *v); e != nil {
		return e
	}
	var uid string
	e = tx.QueryRowContext(ctx, "SELECT external_uid FROM gp_sessions WHERE environment=? AND app_id=? AND actor_key=? LIMIT 1", v.Environment, v.AppID, v.Subject).Scan(&uid)
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return e
	}
	if e == nil && uid != v.UID {
		return Conflict
	}
	_, e = tx.ExecContext(ctx, "INSERT INTO gp_sessions(session_id,environment,app_id,actor_key,external_uid,ticket_hash,state,release_id,version,expires_ms,document,encrypted_token) VALUES(?,?,?,?,?,?,'active',?,1,?,?,?)", v.ID, v.Environment, v.AppID, v.Subject, v.UID, Digest([]byte(ticket)), v.ReleaseID, v.Expires, data, encrypted)
	if e != nil {
		return e
	}
	return tx.Commit()
}
func (s *Store) commitAuthorization(tx *sql.Tx) error {
	err := tx.Commit()
	if err == nil {
		s.authGeneration.Add(1)
	}
	return err
}

// Fixed shards bound invalidation bookkeeping. A collision causes only an
// extra metadata read; it cannot preserve permission or affect policy caches.
func (s *Store) sessionGeneration(id string) uint64 {
	bucket := sha256.Sum256([]byte(id))
	return s.sessionChanges[bucket[0]].Load()
}
func (s *Store) invalidateSession(id string) {
	bucket := sha256.Sum256([]byte(id))
	s.sessionChanges[bucket[0]].Add(1)
}
func (s *Store) commitSessionAuthorization(tx *sql.Tx, id string) error {
	err := tx.Commit()
	if err == nil {
		s.invalidateSession(id)
	}
	return err
}
func (s *Store) Session(ctx context.Context, id, ticket string, recover bool) (Session, error) {
	return s.session(ctx, id, ticket, recover, true, s.Runtime)
}
func (s *Store) sessionToken(ctx context.Context, v Session) (string, error) {
	var encrypted []byte
	if e := s.DB.QueryRowContext(ctx, "SELECT encrypted_token FROM gp_sessions WHERE session_id=? AND version=? AND state='active' AND expires_ms>?", v.ID, v.Version, s.Now().UnixMilli()).Scan(&encrypted); e != nil {
		return "", NeedsAuth
	}
	vault, e := s.vault(ctx, v.Environment, v.AppID)
	if e != nil {
		return "", e
	}
	if !storedBytes(encrypted, tokenStorageLimit, false) {
		return "", Upstream
	}
	return vault.open(encrypted, v.ID)
}
func (s *Store) session(ctx context.Context, id, ticket string, recover, decrypt bool, runtime func(context.Context, string) (Runtime, error)) (Session, error) {
	var v Session
	var raw, encrypted []byte
	var actor, uid string
	columns := "ticket_hash,state,version,expires_ms,document,actor_key,external_uid"
	dest := []any{&v.TicketHash, &v.State, &v.Version, &v.Expires, &raw, &actor, &uid}
	if decrypt {
		columns += ",encrypted_token"
		dest = append(dest, &encrypted)
	}
	if e := s.DB.QueryRowContext(ctx, "SELECT "+columns+" FROM gp_sessions WHERE session_id=?", id).Scan(dest...); e != nil {
		return v, NeedsAuth
	}
	if !storedBytes(raw, sessionStorageLimit, false) || !validStoredDigest(v.TicketHash) || Decode(raw, &v) != nil || v.ID != id || v.Subject != actor || v.UID != uid {
		return v, Upstream
	}
	if v.State != "active" && v.State != "needs_auth" && v.State != "revoked" {
		return v, Upstream
	}
	if v.TicketHash != Digest([]byte(ticket)) {
		if !recover || v.PreviousTicketHash != Digest([]byte(ticket)) || v.RecoveryUntil <= s.Now().UnixMilli() {
			return v, NeedsAuth
		}
		v.RecoveredTicket = true
	}
	grace := int64(0)
	if recover {
		grace = 60000
	}
	if v.State == "revoked" || v.Expires+grace <= s.Now().UnixMilli() || !recover && v.State != "active" {
		return v, NeedsAuth
	}
	if _, e := runtime(ctx, v.Environment); e != nil {
		return v, e
	}
	if e := s.validSessionRoom(ctx, s.DB, v); e != nil {
		return v, e
	}
	if decrypt {
		if !storedBytes(encrypted, tokenStorageLimit, false) {
			return v, Upstream
		}
		vault, e := s.vault(ctx, v.Environment, v.AppID)
		if e != nil {
			return v, e
		}
		v.Token, e = vault.open(encrypted, v.ID)
		return v, e
	}
	v.EncryptedTicket = nil
	v.PreviousTicketHash = ""
	v.RecoveryUntil = 0
	return v, nil
}
func (s *Store) RenewSession(ctx context.Context, v *Session, ticket string) error {
	vault, e := s.vault(ctx, v.Environment, v.AppID)
	if e != nil {
		return e
	}
	v.PreviousTicketHash = v.TicketHash
	v.RecoveryUntil = min(s.Now().Add(time.Minute).UnixMilli(), v.Expires)
	v.EncryptedTicket, e = vault.seal(ticket, v.ID+"/ticket")
	if e != nil {
		return e
	}
	raw, e := marshalSession(v)
	if e != nil {
		return e
	}
	encrypted, e := sealStoredToken(vault, v.Token, v.ID)
	if e != nil {
		return e
	}
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	a, e := s.controlApplication(ctx, tx, v.Environment, v.AppID, true)
	if e != nil {
		return e
	}
	if !a.Enabled || a.Revision != v.AppRevision || !a.permitsSDK(v.GameID, v.Platform, v.SDK) {
		return AppDisabled
	}
	if _, e = s.lockLifecycle(ctx, tx, v.Scope); e != nil {
		return e
	}
	if e = s.validSessionRoom(ctx, tx, *v); e != nil {
		return e
	}
	res, e := tx.ExecContext(ctx, "UPDATE gp_sessions SET ticket_hash=?,state='active',version=version+1,expires_ms=?,document=?,encrypted_token=? WHERE session_id=? AND version=? AND state<>'revoked'", Digest([]byte(ticket)), v.Expires, raw, encrypted, v.ID, v.Version)
	if e != nil {
		return e
	}
	n, e := res.RowsAffected()
	if e != nil {
		return e
	}
	if n != 1 {
		return Conflict
	}
	return s.commitSessionAuthorization(tx, v.ID)
}
func (s *Store) NeedsAuthentication(ctx context.Context, v Session) error {
	_, e := s.DB.ExecContext(ctx, "UPDATE gp_sessions SET state='needs_auth',version=version+1 WHERE session_id=? AND version=? AND state='active'", v.ID, v.Version)
	if e == nil {
		s.invalidateSession(v.ID)
	}
	return e
}
func (s *Store) LimitGrant(ctx context.Context, v Session, until int64) error {
	_, e := s.DB.ExecContext(ctx, "UPDATE gp_sessions SET expires_ms=LEAST(expires_ms,?) WHERE session_id=? AND version=? AND state='active'", until, v.ID, v.Version)
	if e != nil {
		return e
	}
	var version uint64
	var state string
	if e = s.DB.QueryRowContext(ctx, "SELECT version,state FROM gp_sessions WHERE session_id=?", v.ID).Scan(&version, &state); e != nil || version != v.Version || state != "active" {
		return NeedsAuth
	}
	s.invalidateSession(v.ID)
	return nil
}
func (s *Store) Revoke(ctx context.Context, id, ticket string) error {
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var current, state string
	var raw []byte
	e = tx.QueryRowContext(ctx, "SELECT ticket_hash,state,document FROM gp_sessions WHERE session_id=? FOR UPDATE", id).Scan(&current, &state, &raw)
	if errors.Is(e, sql.ErrNoRows) {
		return NeedsAuth
	}
	if e != nil {
		return e
	}
	var v Session
	if !storedBytes(raw, sessionStorageLimit, false) || Decode(raw, &v) != nil || v.ID != id {
		return Upstream
	}
	hash := Digest([]byte(ticket))
	if hash != current && (hash != v.PreviousTicketHash || v.RecoveryUntil <= s.Now().UnixMilli()) {
		return NeedsAuth
	}
	if state != "revoked" {
		if _, e = tx.ExecContext(ctx, "UPDATE gp_sessions SET state='revoked',version=version+1 WHERE session_id=?", id); e != nil {
			return e
		}
	}
	return s.commitSessionAuthorization(tx, id)
}
