// Package gomoku adapts the existing authority without changing game or growth rules.
package gomoku

import (
	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/gomoku"
	"billiards.local/server/internal/player"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"strconv"
)

type Module struct {
	rooms      *game.Service
	identities gamecontract.IdentityResolver
	web        bool
}

func (m *Module) EnableWeb() *Module {
	m.web = true
	return m
}

func New(rooms *game.Service, guard gamecontract.CommitGuard, identities gamecontract.IdentityResolver) *Module {
	rooms.SetCommitGuard(guard)
	return &Module{rooms: rooms, identities: identities}
}
func (*Module) Name() string { return "gomoku" }
func (m *Module) Descriptor() gamecontract.Descriptor {
	platforms := []string{"android", "ios", "harmony"}
	if m != nil && m.web {
		platforms = append(platforms, "web")
	}
	return gamecontract.Descriptor{Name: "gomoku", Version: "1", Platforms: platforms}
}

// The platform owns application authorization. Its subject binds environment,
// application and external UID; game persistence must never use the bare UID.
func allowed(v gamecontract.Access) error {
	if !game.ValidID(v.Subject) {
		return game.ErrForbidden
	}
	return nil
}
func (m *Module) Ensure(ctx context.Context, v gamecontract.Access, epoch uint64) error {
	if err := allowed(v); err != nil {
		return err
	}
	return m.rooms.EnsureExternalRoom(ctx, v.InternalRoom, v.RoomGeneration+1)
}
func (m *Module) read(ctx context.Context, v gamecontract.Access) (*game.Room, error) {
	if err := allowed(v); err != nil {
		return nil, err
	}
	return m.rooms.Get(ctx, v.InternalRoom, strconv.FormatUint(v.RoomGeneration+1, 10))
}
func (m *Module) Hint(ctx context.Context, v gamecontract.Access) (gamecontract.Meta, error) {
	r, err := m.read(ctx, v)
	if err != nil {
		return gamecontract.Meta{}, err
	}
	return gamecontract.Meta{MatchID: r.MatchID, Revision: r.Revision, Mode: json.RawMessage(`{"gameRuleVersion":1}`)}, nil
}
func (m *Module) Snapshot(ctx context.Context, v gamecontract.Access) (gamecontract.Snapshot, error) {
	r, err := m.read(ctx, v)
	if err != nil {
		return gamecontract.Snapshot{}, err
	}
	r.RoomID = v.RoomID
	if err = m.projectRoom(ctx, v, r); err != nil {
		return gamecontract.Snapshot{}, err
	}
	raw, err := json.Marshal(r)
	return gamecontract.Snapshot{Meta: gamecontract.Meta{MatchID: r.MatchID, Revision: r.Revision}, State: raw}, err
}
func (m *Module) Execute(ctx context.Context, v gamecontract.Access, c gamecontract.Command) (json.RawMessage, error) {
	if err := allowed(v); err != nil {
		return nil, err
	}
	var q game.Command
	d := json.NewDecoder(bytes.NewReader(c.Raw))
	d.DisallowUnknownFields()
	if d.Decode(&q) != nil || d.Decode(new(any)) != io.EOF {
		return nil, game.ErrInvalid
	}
	if q.RoomID != v.RoomID || q.InstanceID != strconv.FormatUint(v.RoomGeneration+1, 10) {
		return nil, game.ErrForbidden
	}
	q.RoomID = v.InternalRoom
	if q.TargetUserID != "" {
		// Apply checks the target membership under the room lock. The mapping
		// stays stable after a kick, preserving replay of the original receipt.
		q.TargetUserID = gamecontract.SubjectID(v.Environment, v.AppID, q.TargetUserID)
	}
	receipt, _, err := m.rooms.Apply(ctx, v.Subject, &player.Profile{Nickname: v.Nickname, AvatarURL: v.Avatar}, q)
	if err != nil {
		return nil, err
	}
	return json.Marshal(receipt)
}
func (m *Module) CloseRoom(ctx context.Context, tx *sql.Tx, r gamecontract.RoomRef) ([]string, error) {
	return m.rooms.CloseExternalRoomTx(ctx, tx, r.InternalRoom)
}
func (m *Module) Revision(ctx context.Context, r gamecontract.RoomRef) (uint64, error) {
	return m.rooms.Revision(ctx, r.InternalRoom)
}
func (m *Module) Touch(ctx context.Context, v gamecontract.Access, _ bool) error {
	if err := allowed(v); err != nil {
		return err
	}
	return m.rooms.Presence(ctx, v.InternalRoom, strconv.FormatUint(v.RoomGeneration+1, 10), v.Subject)
}
func (m *Module) Run(ctx context.Context, report func(error)) {
	m.rooms.Run(ctx, func(*game.Room) {}, report)
}
func (m *Module) Result(ctx context.Context, v gamecontract.Access, id string) (json.RawMessage, error) {
	if err := allowed(v); err != nil {
		return nil, err
	}
	r, err := m.rooms.Result(ctx, v.Subject, id)
	if err != nil {
		return nil, err
	}
	if err = m.projectResult(ctx, v, r); err != nil {
		return nil, err
	}
	return json.Marshal(r)
}
func (*Module) AdmissionAction(c gamecontract.Command) string {
	if c.Kind == "join" {
		return "join"
	}
	return ""
}
func (m *Module) Message(ctx context.Context, v gamecontract.Access, kind, match string) (string, map[string]any, error) {
	if err := allowed(v); err != nil {
		return "", nil, err
	}
	if (kind == "growth_get" || kind == "settlements_get") && match != "" {
		return "", nil, game.ErrInvalid
	}
	switch kind {
	case "growth_get":
		g, e := m.rooms.Growth(ctx, v.Subject)
		return "growth", map[string]any{"growth": g}, e
	case "settlements_get":
		ids, e := m.rooms.RecentSettlements(ctx, v.Subject)
		return "settlements", map[string]any{"matchIds": ids}, e
	case "settlement_get", "settlement_seen":
		if !game.ValidID(match) {
			return "", nil, game.ErrInvalid
		}
		if kind == "settlement_get" {
			s, e := m.rooms.Settlement(ctx, v.Subject, match)
			return "settlement", map[string]any{"settlement": s}, e
		}
		e := m.rooms.SettlementSeen(ctx, v.Subject, match)
		return "settlement_seen", map[string]any{"matchId": match}, e
	default:
		return "", nil, gamecontract.Error("unsupported_game_version")
	}
}
