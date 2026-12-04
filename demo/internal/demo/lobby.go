package demo

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

//go:embed lobby_state.sql
var lobbySchema string

const guestCookie = "__Host-game-demo-guest"

type lobbyStore struct {
	db     *sql.DB
	app    string
	key    []byte
	closed atomic.Bool
}

type savedRoom struct {
	Room
	LastSeen    time.Time         `json:"last_seen"`
	Memberships map[string]Member `json:"memberships"`
	Close       *CloseIntent      `json:"close,omitempty"`
}

type savedCredential struct {
	Credential
	Token string `json:"exchanged_token,omitempty"`
}

type savedLobby struct {
	Version  int
	BootID   string
	Users    map[string]time.Time
	Rooms    map[string]savedRoom
	Codes    map[string]savedCredential
	Tokens   map[string]Credential
	Receipts map[string]receipt
}

func marshalLobby(s *Store) ([]byte, error) {
	l := savedLobby{
		Version: 1, BootID: s.BootID,
		Users: make(map[string]time.Time, len(s.users)), Rooms: make(map[string]savedRoom, len(s.rooms)),
		Codes: make(map[string]savedCredential, len(s.codes)), Tokens: s.tokens, Receipts: s.receipts,
	}
	for id, u := range s.users {
		l.Users[id] = u.LastSeen
	}
	for id, r := range s.rooms {
		l.Rooms[id] = savedRoom{Room: *r, LastSeen: r.LastSeen, Memberships: r.Memberships, Close: r.Close}
	}
	for value, c := range s.codes {
		l.Codes[value] = savedCredential{Credential: c, Token: c.Token}
	}
	return json.Marshal(l)
}

func unmarshalLobby(raw []byte) (*Store, error) {
	var l savedLobby
	if json.Unmarshal(raw, &l) != nil || l.Version != 1 || l.BootID == "" || l.Users == nil || l.Rooms == nil ||
		l.Codes == nil || l.Tokens == nil || l.Receipts == nil {
		return nil, errors.New("invalid lobby state")
	}
	s := &Store{
		BootID: l.BootID, now: time.Now, standalone: true,
		users: make(map[string]User, len(l.Users)), rooms: make(map[string]*Room, len(l.Rooms)),
		codes: make(map[string]Credential, len(l.Codes)), tokens: l.Tokens, receipts: l.Receipts,
	}
	for id, seen := range l.Users {
		s.users[id] = User{ID: id, LastSeen: seen}
	}
	for id, r := range l.Rooms {
		r.Room.LastSeen, r.Room.Memberships, r.Room.Close = r.LastSeen, r.Memberships, r.Close
		s.rooms[id] = &r.Room
	}
	for value, c := range l.Codes {
		c.Credential.Token = c.Token
		s.codes[value] = c.Credential
	}
	return s, nil
}

// InitLobby runs explicitly, using the migration account for the operator's database.
func InitLobby(ctx context.Context, db *sql.DB, app string) error {
	if _, err := db.ExecContext(ctx, lobbySchema); err != nil {
		return errors.New("could not create lobby table")
	}
	raw, err := marshalLobby(NewStore(time.Now))
	if err != nil {
		return err
	}
	// Preserve the original lobby identity and all state on repeat initialization.
	if _, err := db.ExecContext(ctx, "INSERT INTO demo_lobby_state(app_id, document) VALUES(?, ?) ON DUPLICATE KEY UPDATE app_id=app_id", app, raw); err != nil {
		return errors.New("could not initialize lobby")
	}
	return nil
}

func NewStandaloneHandler(ctx context.Context, cfg Config, key []byte, files http.Handler, db *sql.DB) (*Handler, error) {
	h := NewHandler(cfg, key, files)
	h.Platform.Standalone = true
	h.lobby = &lobbyStore{db: db, app: cfg.AppID, key: key}
	if err := h.withStore(ctx, false, func(s *Store) error {
		h.Store.BootID = s.BootID
		return nil
	}); err != nil {
		return nil, errors.New("lobby state unavailable; initialize the lobby database first")
	}
	return h, nil
}

func (h *Handler) withStore(ctx context.Context, write bool, f func(*Store) error) error {
	l := h.lobby
	if l == nil {
		return f(h.Store)
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var raw []byte
	if !write {
		if err := l.db.QueryRowContext(ctx, "SELECT document FROM demo_lobby_state WHERE app_id=?", l.app).Scan(&raw); err != nil {
			return lobbyUnavailable
		}
		s, err := unmarshalLobby(raw)
		if err != nil {
			return lobbyUnavailable
		}
		return f(s)
	}

	// Lock one bounded lobby document per application through the local state
	// change. The caller performs platform requests only after this commits.
	tx, err := l.db.BeginTx(ctx, nil)
	if err != nil {
		return lobbyUnavailable
	}
	defer tx.Rollback()
	if err = tx.QueryRowContext(ctx, "SELECT document FROM demo_lobby_state WHERE app_id=? FOR UPDATE", l.app).Scan(&raw); err != nil {
		return lobbyUnavailable
	}
	s, err := unmarshalLobby(raw)
	if err != nil {
		return lobbyUnavailable
	}
	s.stopping = l.closed.Load()
	if err = f(s); err != nil {
		return err
	}
	next, err := marshalLobby(s)
	if err != nil {
		return lobbyUnavailable
	}
	if !bytes.Equal(raw, next) {
		if _, err = tx.ExecContext(ctx, "UPDATE demo_lobby_state SET document=? WHERE app_id=?", next, l.app); err != nil {
			return lobbyUnavailable
		}
	}
	if tx.Commit() != nil {
		return lobbyUnavailable
	}
	return nil
}

func (l *lobbyStore) signGuest(identity string) string {
	tag := hmac.New(sha256.New, l.key)
	tag.Write([]byte("demo-guest-v1\x00" + l.app + "\x00" + identity))
	return base64.RawURLEncoding.EncodeToString(tag.Sum(nil))
}

func (l *lobbyStore) guest(r *http.Request) string {
	cookie, err := r.Cookie(guestCookie)
	if err != nil {
		return ""
	}
	identity, signature, ok := strings.Cut(cookie.Value, ".")
	uid, expiry, hasExpiry := strings.Cut(identity, "~")
	deadline, parseErr := strconv.ParseInt(expiry, 10, 64)
	if !ok || !hasExpiry || parseErr != nil || time.Now().Unix() >= deadline ||
		!requestID.MatchString(uid) || !hmac.Equal([]byte(signature), []byte(l.signGuest(identity))) {
		return ""
	}
	return uid
}

func (l *lobbyStore) issueGuest(w http.ResponseWriter, uid string) {
	identity := uid + "~" + strconv.FormatInt(time.Now().Add(2*time.Hour).Unix(), 10)
	http.SetCookie(w, &http.Cookie{Name: guestCookie, Value: identity + "." + l.signGuest(identity),
		Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode, MaxAge: 7200})
}

func (h *Handler) checkGuest(r *http.Request, uid string) error {
	if h.lobby != nil && (uid == "" || h.lobby.guest(r) != uid) {
		return notMember
	}
	return nil
}

func (h *Handler) Ready(ctx context.Context) bool {
	if h.lobby == nil {
		return h.Store.Ready()
	}
	if h.lobby.closed.Load() {
		return false
	}
	return h.withStore(ctx, false, func(*Store) error { return nil }) == nil
}

var lobbyUnavailable = &Fault{503, "demo_lobby_unavailable"}
