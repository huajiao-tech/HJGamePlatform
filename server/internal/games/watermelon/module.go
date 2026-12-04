// Package watermelon adapts the Go room coordinator and client simulation streams to V2.
package watermelon

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"time"

	"billiards.local/server/internal/diaglog"
	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/watermelon/game"
)

type Module struct {
	rooms       *game.Service
	readCache   roomReadCache
	spectators  spectatorCache
	actors      game.KeyedLocks
	mu          sync.Mutex
	connections map[string]int
	latest      map[string]string
	aims        map[string]aimState
}

func (m *Module) SetPerformanceLog(log *diaglog.Logger) { m.rooms.SetPerformanceLog(log) }

func New(rooms *game.Service, guard gamecontract.CommitGuard) *Module {
	if store, ok := rooms.Store.(*game.SQLStore); ok {
		store.Guard = guard
	}
	return &Module{rooms: rooms, readCache: roomReadCache{store: rooms.Store, rooms: map[string]*decodedRoom{}}, connections: map[string]int{}, latest: map[string]string{}, aims: map[string]aimState{}}
}
func (*Module) Name() string { return "watermelon" }
func (*Module) Descriptor() gamecontract.Descriptor {
	return gamecontract.Descriptor{Name: "watermelon", Version: "1", Platforms: []string{"android", "ios", "harmony", "web"}, Capabilities: []string{"game_stream"}}
}

type roomContext struct {
	Schema int    `json:"schema"`
	Owner  string `json:"initial_owner_user_id"`
}

func strict(raw []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(v) != nil || d.Decode(new(any)) != io.EOF {
		return gamecontract.Error("invalid_request")
	}
	return nil
}
func (*Module) ValidateRoomContext(raw json.RawMessage) error {
	var c roomContext
	if strict(raw, &c) != nil || c.Schema != 1 || !game.ValidPlatformUser(c.Owner) {
		return gamecontract.Error("room_context_required")
	}
	return nil
}
func scopeFor(v gamecontract.Access) string {
	raw, _ := json.Marshal([]string{v.Environment, v.AppID, v.GameID})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}
func contextFor(ctx context.Context, v gamecontract.Access) context.Context {
	return game.WithAvatar(game.WithScope(ctx, scopeFor(v)), v.Avatar)
}
func actorKey(v gamecontract.Access) string      { return scopeFor(v) + "/" + v.UID }
func connectionKey(v gamecontract.Access) string { return actorKey(v) + "/" + v.ClientID }
func (m *Module) lockActor(v gamecontract.Access) func() {
	started := time.Now()
	unlock := m.actors.Lock(actorKey(v))
	m.rooms.Performance.Observe("module_actor_wait", time.Since(started))
	return unlock
}
func (m *Module) connected(v gamecontract.Access) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.latest[actorKey(v)] == v.ClientID && m.connections[connectionKey(v)] > 0
}
func allowed(v gamecontract.Access) error {
	if !game.ValidID(v.InternalRoom) || !game.ValidPlatformUser(v.UID) || v.ClientID == "" {
		return gamecontract.Error("invalid_request")
	}
	return nil
}
func (m *Module) Ensure(ctx context.Context, v gamecontract.Access, _ uint64) error {
	if err := allowed(v); err != nil {
		return err
	}
	if err := m.ValidateRoomContext(v.RoomContext); err != nil {
		return err
	}
	var c roomContext
	_ = json.Unmarshal(v.RoomContext, &c)
	return mapped(m.rooms.EnsurePlatformRoom(contextFor(ctx, v), v.InternalRoom, c.Owner))
}
func mapped(err error) error {
	if errors.Is(err, game.ErrNotFound) {
		return gamecontract.Error("not_found")
	}
	if errors.Is(err, game.ErrConflict) {
		return gamecontract.Error("conflict")
	}
	return err
}
func (m *Module) read(ctx context.Context, v gamecontract.Access) (*game.Room, error) {
	if err := allowed(v); err != nil {
		return nil, err
	}
	r, err := m.readCache.load(ctx, v.InternalRoom)
	if err != nil {
		return nil, mapped(err)
	}
	if r.Scope != scopeFor(v) || r.Phase == "closed" {
		return nil, gamecontract.Error("game_closed")
	}
	return r, nil
}
func (m *Module) meta(r *game.Room) gamecontract.Meta {
	values := map[string]any{"mode": r.Mode, "gameRuleVersion": 5, "checkpointSchema": 3, "presentationVersion": 3}
	if m.rooms.ClientSimulation {
		values["coreId"], values["presentationVersion"], values["authority"] = game.ClientCoreID, 4, "client"
		values["startedAt"] = r.StartedAt
	} else if m.rooms.Computer != nil {
		values["coreId"] = m.rooms.Computer.CoreID()
		values["simulationId"] = m.rooms.Computer.Identity()
	}
	mode, _ := json.Marshal(values)
	return gamecontract.Meta{MatchID: r.MatchID, Revision: r.Revision, Mode: mode}
}
func (m *Module) Hint(ctx context.Context, v gamecontract.Access) (gamecontract.Meta, error) {
	r, err := m.read(ctx, v)
	if err != nil {
		return gamecontract.Meta{}, err
	}
	return m.meta(r), nil
}
func (m *Module) Snapshot(ctx context.Context, v gamecontract.Access) (gamecontract.Snapshot, error) {
	r, err := m.read(ctx, v)
	if err != nil {
		return gamecontract.Snapshot{}, err
	}
	public := r.Public()
	public.ID = v.RoomID
	public.Code = ""
	raw, err := json.Marshal(map[string]any{"room": public, "userId": v.UID})
	return gamecontract.Snapshot{Meta: m.meta(r), State: raw}, err
}
func (m *Module) Execute(ctx context.Context, v gamecontract.Access, c gamecontract.Command) (json.RawMessage, error) {
	if err := allowed(v); err != nil {
		return nil, err
	}
	var q game.Command
	if strict(c.Raw, &q) != nil || q.RoomID != v.RoomID || q.Code != "" || q.Kind == "create" || !q.Valid() {
		return nil, gamecontract.Error("invalid_request")
	}
	defer m.lockActor(v)()
	if !m.connected(v) {
		return nil, gamecontract.Error("session_replaced")
	}
	q.RoomID = v.InternalRoom
	receipt, err := m.rooms.Execute(contextFor(ctx, v), v.UID, v.Nickname, clientFor(v), q)
	if err != nil {
		return nil, mapped(err)
	}
	receipt.RoomID = v.RoomID
	return json.Marshal(receipt)
}
func (*Module) AdmissionAction(c gamecontract.Command) string {
	if c.Kind == "join" {
		return "join"
	}
	return ""
}
func (m *Module) Touch(ctx context.Context, v gamecontract.Access, _ bool) error {
	defer m.lockActor(v)()
	if !m.connected(v) {
		return gamecontract.Error("session_replaced")
	}
	return mapped(m.rooms.Attach(contextFor(ctx, v), v.UID, clientFor(v), v.InternalRoom, v.Nickname))
}
func (m *Module) CloseRoom(ctx context.Context, tx *sql.Tx, r gamecontract.RoomRef) ([]string, error) {
	store, ok := m.rooms.Store.(*game.SQLStore)
	if !ok {
		return nil, errors.New("SQL transaction required")
	}
	return store.ClosePlatformRoomTx(ctx, tx, r.InternalRoom)
}
func (m *Module) Revision(ctx context.Context, r gamecontract.RoomRef) (uint64, error) {
	revision, err := m.rooms.Store.Revision(ctx, r.InternalRoom)
	return revision, mapped(err)
}
func (m *Module) Run(ctx context.Context, report func(error)) {
	m.rooms.Run(ctx, report)
}

var _ gamecontract.Module = (*Module)(nil)
var _ gamecontract.Initializer = (*Module)(nil)
var _ gamecontract.Presence = (*Module)(nil)
var _ gamecontract.Streams = (*Module)(nil)

func clientFor(v gamecontract.Access) string {
	return gamecontract.SubjectID("watermelon-client", scopeFor(v), v.ClientID)
}
