package demo

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type Fault struct {
	Status int
	Code   string
}

func (f *Fault) Error() string { return f.Code }

var (
	invalid     = &Fault{400, "demo_invalid_argument"}
	reset       = &Fault{409, "demo_reset"}
	notFound    = &Fault{404, "demo_room_not_found"}
	roomClosed  = &Fault{409, "demo_room_closed"}
	notMember   = &Fault{403, "demo_not_member"}
	capacity    = &Fault{429, "demo_capacity"}
	conflict    = &Fault{409, "demo_request_conflict"}
	expired     = &Fault{200, "code_expired"}
	unknownCode = &Fault{200, "code_invalid"}
)

var requestID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

func opaque(s string, n int) bool {
	return len(s) > 0 && len(s) <= n && utf8.ValidString(s) && !strings.ContainsAny(s, "\x00\r\n")
}
func randomID(prefix string, n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return prefix + base64.RawURLEncoding.EncodeToString(b)
}

type User struct {
	ID       string    `json:"user_id"`
	LastSeen time.Time `json:"-"`
}
type Member struct {
	ID      string
	Revoked bool
}
type Credential struct {
	Value        string `json:"code"`
	UID          string `json:"user_id"`
	RoomID       string `json:"room_id"`
	GameID       string `json:"mg_id"`
	MembershipID string `json:"membership_id"`
	Expires      int64  `json:"expire_date"`
	Token        string `json:"-"`
}
type CloseIntent struct {
	GameID    string `json:"-"`
	RequestID string
	Body      []byte
	Next      time.Time
	Attempts  int
	InFlight  bool
}
type Room struct {
	ID               string            `json:"room_id"`
	GameID           string            `json:"mg_id"`
	State            string            `json:"state"`
	CreatedBy        string            `json:"created_by"`
	CreatedAt        int64             `json:"created_at"`
	MembershipID     string            `json:"membership_id,omitempty"`
	InvitePath       string            `json:"invite_path"`
	Members          []string          `json:"members"`
	CloseOperationID string            `json:"close_operation_id,omitempty"`
	ClosedAt         int64             `json:"closed_at,omitempty"`
	LastSeen         time.Time         `json:"-"`
	Memberships      map[string]Member `json:"-"`
	Close            *CloseIntent      `json:"-"`
}
type receipt struct {
	Hash    [32]byte
	RoomID  string
	Expires time.Time
}

// Directory entries contain public room metadata, never membership credentials.
type RoomSummary struct {
	ID          string `json:"room_id"`
	GameID      string `json:"mg_id"`
	State       string `json:"state"`
	CreatedBy   string `json:"created_by"`
	CreatedAt   int64  `json:"created_at"`
	MemberCount int    `json:"member_count"`
}
type Store struct {
	mu            sync.Mutex
	BootID        string
	now           func() time.Time
	users         map[string]User
	rooms         map[string]*Room
	codes, tokens map[string]Credential
	receipts      map[string]receipt
	stopping      bool
	standalone    bool
}

func NewStore(now func() time.Time) *Store {
	return &Store{BootID: randomID("b", 9), now: now, users: map[string]User{}, rooms: map[string]*Room{}, codes: map[string]Credential{}, tokens: map[string]Credential{}, receipts: map[string]receipt{}}
}
func (s *Store) Bootstrap(uid string) (User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping {
		return User{}, roomClosed
	}
	if uid == "" {
		uid = randomID("u-"+s.BootID+"-", 12)
	}
	if !opaque(uid, 200) {
		return User{}, invalid
	}
	if _, ok := s.users[uid]; !ok && len(s.users) >= 512 {
		return User{}, capacity
	}
	u := User{uid, s.now()}
	s.users[uid] = u
	return u, nil
}
func (s *Store) user(uid string) bool {
	u, ok := s.users[uid]
	if ok {
		u.LastSeen = s.now()
		s.users[uid] = u
	}
	return ok
}
func (s *Store) room(id string) (*Room, error) {
	if !requestID.MatchString(id) {
		return nil, invalid
	}
	if !strings.HasPrefix(id, "d-"+s.BootID+"-") {
		return nil, reset
	}
	r, ok := s.rooms[id]
	if !ok {
		return nil, notFound
	}
	return r, nil
}
func snapshot(r *Room, uid string) Room {
	v := *r
	v.MembershipID = ""
	v.Members = []string{}
	for id, m := range r.Memberships {
		if !m.Revoked {
			v.Members = append(v.Members, id)
			if id == uid {
				v.MembershipID = m.ID
			}
		}
	}
	v.Memberships = nil
	v.Close = nil
	return v
}
func (s *Store) Create(uid, mg, rid string, body []byte) (Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.user(uid) || !supportsGame(mg, s.standalone) || !requestID.MatchString(rid) {
		return Room{}, invalid
	}
	hash := sha256.Sum256(body)
	if old, ok := s.receipts[rid]; ok && old.Expires.After(s.now()) {
		if old.Hash != hash {
			return Room{}, conflict
		}
		r, err := s.room(old.RoomID)
		if err != nil {
			return Room{}, err
		}
		return snapshot(r, uid), nil
	}
	if s.stopping {
		return Room{}, roomClosed
	}
	if len(s.rooms) >= 128 || len(s.receipts) >= 4096 {
		return Room{}, capacity
	}
	id := randomID("d-"+s.BootID+"-", 12)
	r := &Room{ID: id, GameID: mg, State: "open", CreatedBy: uid, CreatedAt: s.now().UnixMilli(), InvitePath: "/demo/?mg_id=" + mg + "&room_id=" + id, LastSeen: s.now(), Memberships: map[string]Member{uid: {ID: randomID("m-", 16)}}}
	s.rooms[id] = r
	s.receipts[rid] = receipt{hash, id, s.now().Add(10 * time.Minute)}
	return snapshot(r, uid), nil
}
func (s *Store) GetRoom(id string) (Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, e := s.room(id)
	if e != nil {
		return Room{}, e
	}
	return snapshot(r, ""), nil
}

func (s *Store) ListRooms() []RoomSummary {
	s.mu.Lock()
	defer s.mu.Unlock()
	rooms := make([]RoomSummary, 0, len(s.rooms))
	for _, r := range s.rooms {
		if r.State == "closed" {
			continue
		}
		count := 0
		for _, member := range r.Memberships {
			if !member.Revoked {
				count++
			}
		}
		rooms = append(rooms, RoomSummary{r.ID, r.GameID, r.State, r.CreatedBy, r.CreatedAt, count})
	}
	sort.Slice(rooms, func(i, j int) bool {
		if rooms[i].CreatedAt != rooms[j].CreatedAt {
			return rooms[i].CreatedAt > rooms[j].CreatedAt
		}
		return rooms[i].ID < rooms[j].ID
	})
	return rooms
}
func (s *Store) Join(id, uid string) (Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.user(uid) {
		return Room{}, invalid
	}
	r, e := s.room(id)
	if e != nil {
		return Room{}, e
	}
	if s.stopping || r.State != "open" {
		return Room{}, roomClosed
	}
	m, ok := r.Memberships[uid]
	if !ok || m.Revoked {
		r.Memberships[uid] = Member{ID: randomID("m-", 16)}
	}
	r.LastSeen = s.now()
	return snapshot(r, uid), nil
}
func (s *Store) validCredential(c Credential) bool {
	r := s.rooms[c.RoomID]
	if r == nil || r.State != "open" || c.GameID != r.GameID {
		return false
	}
	m, ok := r.Memberships[c.UID]
	return ok && !m.Revoked && m.ID == c.MembershipID
}
func (s *Store) IssueCode(uid, id string) (Credential, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, e := s.room(id)
	if e != nil {
		return Credential{}, e
	}
	if s.stopping || r.State != "open" {
		return Credential{}, roomClosed
	}
	m, ok := r.Memberships[uid]
	if !ok || m.Revoked {
		return Credential{}, notMember
	}
	if len(s.codes) >= 2048 {
		return Credential{}, capacity
	}
	c := Credential{Value: randomID("c-", 32), UID: uid, RoomID: id, GameID: r.GameID, MembershipID: m.ID, Expires: s.now().Add(time.Minute).UnixMilli()}
	s.codes[c.Value] = c
	r.LastSeen = s.now()
	return c, nil
}
func (s *Store) Exchange(code string) (Credential, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.codes[code]
	if !ok {
		return Credential{}, unknownCode
	}
	if c.Expires <= s.now().UnixMilli() || !s.validCredential(c) {
		return Credential{}, expired
	}
	if c.Token != "" {
		t, ok := s.tokens[c.Token]
		if !ok || t.Expires <= s.now().UnixMilli() {
			return Credential{}, expired
		}
		return t, nil
	}
	if len(s.tokens) >= 2048 {
		return Credential{}, capacity
	}
	t := c
	t.Value = randomID("s-", 32)
	t.Expires = s.now().Add(10 * time.Minute).UnixMilli()
	t.Token = ""
	c.Token = t.Value
	s.codes[code] = c
	s.tokens[t.Value] = t
	return t, nil
}
func (s *Store) token(value string) (Credential, error) {
	t, ok := s.tokens[value]
	if !ok || t.Expires <= s.now().UnixMilli() || !s.validCredential(t) {
		return Credential{}, expired
	}
	return t, nil
}
func (s *Store) Token(value string) (Credential, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.token(value)
}
func (s *Store) RefreshToken(value string) (Credential, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, e := s.token(value)
	if e != nil {
		return t, e
	}
	t.Expires = s.now().Add(10 * time.Minute).UnixMilli()
	s.tokens[value] = t
	s.rooms[t.RoomID].LastSeen = s.now()
	return t, nil
}
func (s *Store) Authorize(value, uid, mg, id string) int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stopping {
		return 0
	}
	t, e := s.token(value)
	if e != nil || t.UID != uid || t.GameID != mg || t.RoomID != id {
		return 0
	}
	s.rooms[id].LastSeen = s.now()
	return min(t.Expires, s.now().Add(120*time.Second).UnixMilli())
}
func (s *Store) Leave(id, uid, mid string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, e := s.room(id)
	if e != nil {
		return e
	}
	if !opaque(uid, 200) || !requestID.MatchString(mid) {
		return invalid
	}
	if m, ok := r.Memberships[uid]; ok && m.ID == mid {
		m.Revoked = true
		r.Memberships[uid] = m
	}
	return nil
}
func (s *Store) beginClose(r *Room) {
	if r.State != "open" {
		return
	}
	r.State = "closing"
	body, _ := json.Marshal(map[string]string{"mg_id": r.GameID, "room_id": r.ID, "reason": "business_room_closed"})
	r.Close = &CloseIntent{RequestID: randomID("close-", 16), Body: body, Next: s.now()}
}
func (s *Store) BeginClose(id, uid string) (Room, error) {
	return s.beginCloseAs(id, uid, false)
}

func (s *Store) beginCloseAs(id, uid string, ownerOnly bool) (Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, e := s.room(id)
	if e != nil {
		return Room{}, e
	}
	// This TEST Demo is a shared debug lobby. A bootstrapped Demo user can
	// close a listed room without joining it or starting a game Runtime.
	if !s.user(uid) || (ownerOnly && r.CreatedBy != uid) {
		return Room{}, notMember
	}
	s.beginClose(r)
	return snapshot(r, uid), nil
}

// Claim copies an intent under the lock. All HTTP work happens after release.
func (s *Store) Claim(id string, force bool) (CloseIntent, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.rooms[id]
	if r == nil || r.State != "closing" || r.Close == nil || r.Close.InFlight || !force && r.Close.Next.After(s.now()) {
		return CloseIntent{}, false
	}
	r.Close.InFlight = true
	v := *r.Close
	v.GameID = r.GameID
	v.Body = append([]byte(nil), v.Body...)
	return v, true
}
func (s *Store) FinishClose(id, operation string, closedAt int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.rooms[id]
	if r == nil || r.Close == nil {
		return
	}
	r.Close.InFlight = false
	if operation != "" && closedAt > 0 {
		r.State = "closed"
		r.CloseOperationID = operation
		r.ClosedAt = closedAt
		r.LastSeen = s.now()
		return
	}
	delays := []time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second}
	i := min(r.Close.Attempts, len(delays)-1)
	r.Close.Next = s.now().Add(delays[i])
	r.Close.Attempts++
}
func (s *Store) Closing() []Room {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []Room{}
	for _, r := range s.rooms {
		if r.State == "closing" {
			out = append(out, snapshot(r, ""))
		}
	}
	return out
}
func (s *Store) Stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.stopping = true
	for _, r := range s.rooms {
		s.beginClose(r)
	}
}
func (s *Store) Ready() bool { s.mu.Lock(); defer s.mu.Unlock(); return !s.stopping }
func (s *Store) Cleanup() {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	for k, c := range s.codes {
		if c.Expires <= now.UnixMilli() {
			delete(s.codes, k)
		}
	}
	for k, c := range s.tokens {
		if c.Expires <= now.UnixMilli() {
			delete(s.tokens, k)
		}
	}
	for k, r := range s.receipts {
		if !r.Expires.After(now) {
			delete(s.receipts, k)
		}
	}
	for k, r := range s.rooms {
		if r.State == "open" && now.Sub(r.LastSeen) >= 30*time.Minute {
			s.beginClose(r)
		} else if r.State == "closed" && now.Sub(r.LastSeen) >= 10*time.Minute {
			delete(s.rooms, k)
		}
	}
	for k, u := range s.users {
		if now.Sub(u.LastSeen) < 2*time.Hour {
			continue
		}
		used := false
		for _, r := range s.rooms {
			if m, ok := r.Memberships[k]; ok && !m.Revoked {
				used = true
				break
			}
		}
		if !used {
			for _, c := range s.tokens {
				if c.UID == k {
					used = true
					break
				}
			}
		}
		if !used {
			for _, c := range s.codes {
				if c.UID == k {
					used = true
					break
				}
			}
		}
		if !used {
			delete(s.users, k)
		}
	}
}

func reply(w http.ResponseWriter, status, code int, message string, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(struct {
		Code    int    `json:"ret_code"`
		Message string `json:"ret_msg"`
		Data    any    `json:"data"`
	}{code, message, data})
}
