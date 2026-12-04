package game

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"unicode"
	"unicode/utf8"
)

type scopeKey struct{}
type avatarKey struct{}

// Avatar comes from the V2 authenticated profile, never a client game command.
func WithAvatar(ctx context.Context, url string) context.Context {
	return context.WithValue(ctx, avatarKey{}, url)
}
func avatarOf(ctx context.Context) string { v, _ := ctx.Value(avatarKey{}).(string); return v }

// Scope is supplied by the platform adapter, never by a game command. SQL
// membership/receipt keys include application and game; public IDs stay intact.
func WithScope(ctx context.Context, scope string) context.Context {
	return context.WithValue(ctx, scopeKey{}, scope)
}
func scopeOf(ctx context.Context) string { v, _ := ctx.Value(scopeKey{}).(string); return v }
func storageUser(scope, user string) string {
	if scope == "" {
		return user
	}
	sum := sha256.Sum256([]byte(scope + "\x00" + user))
	return "v2-" + hex.EncodeToString(sum[:])
}

func (s *Service) EnsurePlatformRoom(ctx context.Context, id, owner string) error {
	if scopeOf(ctx) == "" || !ValidID(id) || !ValidPlatformUser(owner) {
		return fail("invalid_request")
	}
	defer s.lockRoom(id, "ensure_lock_wait")()
	r, err := s.Store.Load(ctx, id)
	if err == nil {
		if r.Scope != scopeOf(ctx) || r.Phase == "closed" {
			return fail("game_closed")
		}
		return nil
	}
	if !errors.Is(err, ErrNotFound) {
		return err
	}
	r = &Room{ID: id, Scope: scopeOf(ctx), Code: stringsCode(), Mode: "multiplayer", MatchID: randomID(), Phase: "waiting", Host: owner,
		Revision: 1, Players: []*Player{{ID: owner, Name: owner, Status: "waiting", Lease: s.now() + LeaseMillis}}}
	return s.Store.Commit(ctx, 0, r, nil)
}

// Closing uses the platform's already locked transaction. It cancels unfinished
// rounds without running physics or writing a fabricated competitive result.
func (s *SQLStore) ClosePlatformRoomTx(ctx context.Context, tx *sql.Tx, id string) ([]string, error) {
	r, err := scanRoom(tx.QueryRowContext(ctx, "SELECT document FROM watermelon_rooms WHERE room_id=? FOR UPDATE", id))
	if errors.Is(err, ErrNotFound) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	cancelled := []string{}
	// Older closes can leave a frame window behind. Clean it even on an
	// idempotent close, within the caller's lifecycle transaction.
	if !s.ClientSimulation {
		if _, err = tx.ExecContext(ctx, "DELETE FROM watermelon_presentation_frames WHERE room_id=?", id); err != nil {
			return nil, err
		}
	}
	closed := r.Phase == "closed"
	staleFrames := r.frameStorage != nil
	for _, player := range r.Players {
		if player == nil {
			continue
		}
		staleFrames = staleFrames || len(player.Frames) > 0 || player.FrameSequence != 0
		player.Frames, player.FrameSequence = nil, 0
	}
	if closed && !staleFrames {
		return cancelled, nil
	}
	if !closed {
		if r.Phase == "playing" {
			cancelled = append(cancelled, r.MatchID)
		}
		for _, p := range r.Players {
			if p == nil {
				continue
			}
			p.Left = true
			p.Ready = false
			if p.Status == "playing" {
				p.Status = "cancelled"
				p.Reason = "instance_closed"
			}
		}
		r.Phase = "closed"
		r.Host = ""
	}
	r.Revision++
	body, err := json.Marshal(r)
	if err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE watermelon_rooms SET revision=?,document=? WHERE room_id=?", r.Revision, body, id); err != nil {
		return nil, err
	}
	if closed {
		return cancelled, nil
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM watermelon_players WHERE room_id=?", id)
	return cancelled, err
}

func (s *Service) DisconnectScoped(scope, user, session string) {
	defer s.lockActor(scope, user)()
	s.onlineMu.Lock()
	defer s.onlineMu.Unlock()
	key := storageUser(scope, user)
	if s.online[key] == session {
		delete(s.online, key)
	}
}

func ValidPlatformUser(user string) bool {
	if len(user) == 0 || len(user) > 200 || !utf8.ValidString(user) {
		return false
	}
	for _, r := range user {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}
func validActor(ctx context.Context, user string) bool {
	if scopeOf(ctx) != "" {
		return ValidPlatformUser(user)
	}
	return ValidID(user)
}
