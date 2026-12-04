// Package billiards adapts the existing billiards authority to the game-neutral
// control contract. Rules, physics and result persistence remain in room.
package billiards

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"time"

	"billiards.local/server/internal/gamecontract"
	"billiards.local/server/internal/player"
	"billiards.local/server/internal/room"
)

type Module struct {
	rooms      *room.Service
	identities gamecontract.IdentityResolver
	cues       *cueHub
}

func New(rooms *room.Service, guard gamecontract.CommitGuard, identities gamecontract.IdentityResolver) *Module {
	rooms.SetCommitGuard(guard)
	rooms.SetNamespace("gpr2-")
	return &Module{rooms: rooms, identities: identities, cues: newCueHub()}
}
func (*Module) Name() string { return "billiards" }
func (*Module) Descriptor() gamecontract.Descriptor {
	return gamecontract.Descriptor{Name: "billiards", Version: "1", Platforms: []string{"android", "ios", "harmony", "web"}, Capabilities: []string{"game.billiards.core"}}
}

// RunArchive keeps billiards persistence maintenance in the business module.
func (m *Module) RunArchive(ctx context.Context, grace time.Duration, onError func(error)) {
	if grace <= 0 {
		return
	}
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			for batch := 0; batch < 10; batch++ {
				n, err := m.rooms.ArchiveBatch(ctx, grace)
				if err != nil {
					onError(err)
					break
				}
				if n == 0 {
					break
				}
			}
		}
	}
}
func (m *Module) Ensure(ctx context.Context, v gamecontract.Access, epoch uint64) error {
	_, err := m.rooms.EnsureExternalRoom(ctx, v.InternalRoom, epoch)
	return fault(err)
}
func (m *Module) Hint(ctx context.Context, v gamecontract.Access) (gamecontract.Meta, error) {
	r, err := m.rooms.RoomHint(ctx, v.Subject, v.InternalRoom)
	if err != nil {
		return gamecontract.Meta{}, fault(err)
	}
	mode, err := json.Marshal(room.CurrentVersions())
	return gamecontract.Meta{MatchID: r.MatchID, Revision: r.Revision, Mode: mode}, err
}
func (m *Module) Snapshot(ctx context.Context, v gamecontract.Access) (gamecontract.Snapshot, error) {
	r, err := m.rooms.Watch(ctx, v.Subject, v.InternalRoom)
	if err != nil {
		return gamecontract.Snapshot{}, fault(err)
	}
	m.cues.remember(v, r)
	actors := append(append([]string{}, r.Seats[:]...), r.Participants[:]...)
	if r.Result != nil {
		actors = append(actors, r.Result.Winner, r.Result.Loser)
	}
	u, err := m.identities(ctx, v.Environment, v.AppID, actors...)
	if err != nil {
		return gamecontract.Snapshot{}, err
	}
	translate := func(id string) (string, error) {
		if id == "" {
			return "", nil
		}
		uid, ok := u[id]
		if !ok {
			return "", gamecontract.Error("temporarily_unavailable")
		}
		return uid, nil
	}
	out := *r
	out.ID = v.RoomID
	out.InstanceID = ""
	out.SeatSessions = [2]string{}
	for i := 0; i < 2; i++ {
		if out.Seats[i], err = translate(r.Seats[i]); err != nil {
			return gamecontract.Snapshot{}, err
		}
		if out.Participants[i], err = translate(r.Participants[i]); err != nil {
			return gamecontract.Snapshot{}, err
		}
	}
	if r.Result != nil {
		result := *r.Result
		if result.Winner, err = translate(result.Winner); err != nil {
			return gamecontract.Snapshot{}, err
		}
		if result.Loser, err = translate(result.Loser); err != nil {
			return gamecontract.Snapshot{}, err
		}
		out.Result = &result
	}
	raw, err := json.Marshal(out)
	return gamecontract.Snapshot{Meta: gamecontract.Meta{MatchID: r.MatchID, Revision: r.Revision}, State: raw}, err
}
func (m *Module) Execute(ctx context.Context, v gamecontract.Access, c gamecontract.Command) (json.RawMessage, error) {
	var command room.Command
	d := json.NewDecoder(bytes.NewReader(c.Raw))
	d.DisallowUnknownFields()
	if d.Decode(&command) != nil || d.Decode(new(any)) != io.EOF {
		return nil, gamecontract.Error("invalid_request")
	}
	if command.RoomID != v.RoomID {
		return nil, gamecontract.Error("forbidden")
	}
	command.RoomID = v.InternalRoom
	command.SessionID = v.ClientID
	command.Profile = &player.Profile{Nickname: v.Nickname, AvatarURL: v.Avatar}
	raw, err := m.rooms.Apply(ctx, v.Subject, command)
	return raw, fault(err)
}
func (m *Module) CloseRoom(ctx context.Context, tx *sql.Tx, r gamecontract.RoomRef) ([]string, error) {
	result, err := m.rooms.CloseExternalRoomTx(ctx, tx, r.InternalRoom, r.Reason)
	return result, fault(err)
}
func (m *Module) Revision(ctx context.Context, r gamecontract.RoomRef) (uint64, error) {
	v, e := m.rooms.Revision(ctx, r.InternalRoom)
	return v, fault(e)
}
func (m *Module) Touch(ctx context.Context, v gamecontract.Access, observing bool) error {
	_, e := m.rooms.Presence(ctx, v.Subject, v.InternalRoom, v.ClientID, observing)
	return fault(e)
}

// RegisterConnectedRoom is invoked only after a WS session is authenticated.
func (m *Module) RegisterConnectedRoom(v gamecontract.Access) {
	m.rooms.RegisterConnectedRoom(v.InternalRoom)
}
func (m *Module) Run(ctx context.Context, onError func(error)) {
	m.rooms.Run(ctx, func(*room.Room) {}, onError)
}
func (m *Module) Result(ctx context.Context, v gamecontract.Access, id string) (json.RawMessage, error) {
	r, e := m.rooms.Result(ctx, v.Subject, v.InternalRoom, id)
	if e != nil {
		return nil, fault(e)
	}
	u, e := m.identities(ctx, v.Environment, v.AppID, r.Winner, r.Loser)
	if e != nil {
		return nil, e
	}
	out := *r
	if r.Winner != "" {
		var ok bool
		out.Winner, ok = u[r.Winner]
		if !ok {
			return nil, gamecontract.Error("temporarily_unavailable")
		}
	}
	if r.Loser != "" {
		var ok bool
		out.Loser, ok = u[r.Loser]
		if !ok {
			return nil, gamecontract.Error("temporarily_unavailable")
		}
	}
	return json.Marshal(out)
}
func fault(err error) error {
	if err == nil {
		return nil
	}
	for _, pair := range []struct {
		err  error
		code string
	}{
		{room.ErrInvalid, "invalid_request"}, {room.ErrNotFound, "not_found"}, {room.ErrForbidden, "forbidden"},
		{room.ErrConflict, "conflict"}, {room.ErrExpired, "operation_expired"}, {room.ErrStale, "stale_state"},
		{room.ErrPhase, "invalid_phase"}, {room.ErrFull, "room_full"}, {room.ErrClosed, "game_closed"},
		{room.ErrBusy, "compute_busy"}, {room.ErrUnsupportedMode, "unsupported_game_version"},
	} {
		if errors.Is(err, pair.err) {
			return gamecontract.Error(pair.code)
		}
	}
	return err
}

func (*Module) AdmissionAction(c gamecontract.Command) string {
	if c.Kind == "join" {
		return "join"
	}
	return ""
}
