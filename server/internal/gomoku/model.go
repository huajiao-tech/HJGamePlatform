// Package gomoku owns the authoritative freestyle game. It has no Worker or
// Cocos dependency. Absolute deadlines and selections survive process restart.
package gomoku

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"

	"billiards.local/server/internal/player"
)

const (
	BoardSize               = 15
	RuleVersion             = 1
	GrowthRuleVersion       = 1
	ManualMS          int64 = 15000
	SelectionMS       int64 = 1000
	AutoplayMS        int64 = 3000
	OpeningMS         int64 = 1200
	SeatLeaseMS       int64 = 90000
)

type Error string

func (e Error) Error() string         { return string(e) }
func (e Error) GameErrorCode() string { return string(e) }

const (
	ErrInvalid   Error = "invalid_request"
	ErrNotFound  Error = "not_found"
	ErrForbidden Error = "forbidden"
	ErrStale     Error = "stale_state"
	ErrExpired   Error = "operation_expired"
	ErrConflict  Error = "conflict"
	ErrPhase     Error = "invalid_phase"
	ErrClosed    Error = "game_closed"
	ErrFull      Error = "room_full"
	ErrTarget    Error = "target_changed"
)

type Point struct {
	Row    int `json:"row"`
	Column int `json:"column"`
}
type Autoplay struct {
	Enabled bool `json:"enabled"`
	Count   int  `json:"count"`
}
type Seat struct {
	UserID       string          `json:"userId"`
	MembershipID string          `json:"membershipId"`
	Color        string          `json:"color"`
	Captain      bool            `json:"captain"`
	Ready        bool            `json:"ready"`
	Profile      *player.Profile `json:"profile,omitempty"`
	Autoplay     Autoplay        `json:"autoplay"`
	ExpiresAtMS  int64           `json:"expiresAtMs"`
}
type Turn struct {
	ID           uint64 `json:"turnId"`
	Seat         int    `json:"seat"`
	Mode         string `json:"mode"`
	StartedAtMS  int64  `json:"startedAtMs"`
	DeadlineAtMS int64  `json:"deadlineAtMs"`
}
type Selection struct {
	Point
	ID           string `json:"selectionId"`
	Seat         int    `json:"seat"`
	SelectedAtMS int64  `json:"selectedAtMs"`
	CommitAtMS   int64  `json:"commitAtMs"`
}
type Move struct {
	Point
	Number int    `json:"number"`
	Seat   int    `json:"seat"`
	Source string `json:"source"`
}
type Participant struct {
	UserID       string          `json:"userId"`
	MembershipID string          `json:"membershipId,omitempty"`
	Color        string          `json:"color"`
	Profile      *player.Profile `json:"profile,omitempty"`
}
type Result struct {
	MatchID           string         `json:"matchId"`
	InstanceID        string         `json:"instanceId"`
	Participants      [2]Participant `json:"participants"`
	Status            string         `json:"status"`
	Reason            string         `json:"reason"`
	WinnerSeat        *int           `json:"winnerSeat,omitempty"`
	LoserSeat         *int           `json:"loserSeat,omitempty"`
	WinningLine       []Point        `json:"winningLine,omitempty"`
	EndedAtMS         int64          `json:"matchEndedAtMs"`
	RuleVersion       int            `json:"gameRuleVersion"`
	GrowthRuleVersion int            `json:"growthRuleVersion"`
}
type Event struct {
	ID           uint64 `json:"id"`
	Kind         string `json:"kind"`
	Seat         int    `json:"seat"`
	AtMS         int64  `json:"atMs"`
	MembershipID string `json:"membershipId,omitempty"`
}
type Room struct {
	Schema            int            `json:"schema"`
	GameID            string         `json:"gameId"`
	RoomID            string         `json:"roomId"`
	InstanceID        string         `json:"instanceId"`
	ControlVersion    int            `json:"controlVersion,omitempty"`
	MatchID           string         `json:"matchId"`
	Revision          uint64         `json:"revision"`
	Phase             string         `json:"phase"`
	RuleVersion       int            `json:"gameRuleVersion"`
	GrowthRuleVersion int            `json:"growthRuleVersion"`
	Seats             [2]*Seat       `json:"seats"`
	Participants      [2]Participant `json:"participants"`
	Board             [225]uint8     `json:"board"`
	MoveCount         int            `json:"moveCount"`
	LastMove          *Move          `json:"lastMove"`
	Turn              *Turn          `json:"turn"`
	TurnSequence      uint64         `json:"turnSequence"`
	Selection         *Selection     `json:"selection"`
	OpeningEndsAtMS   int64          `json:"openingEndsAtMs"`
	Result            *Result        `json:"result"`
	Events            []Event        `json:"events"`
}
type Command struct {
	RoomID             string `json:"roomId"`
	InstanceID         string `json:"instanceId"`
	MatchID            string `json:"matchId"`
	OperationID        string `json:"operationId"`
	ExpectedRevision   uint64 `json:"expectedRevision"`
	TurnID             uint64 `json:"turnId"`
	Kind               string `json:"kind"`
	Ready              *bool  `json:"ready,omitempty"`
	Row                *int   `json:"row,omitempty"`
	Column             *int   `json:"column,omitempty"`
	SelectionID        string `json:"selectionId,omitempty"`
	TargetUserID       string `json:"targetUserId,omitempty"`
	TargetMembershipID string `json:"targetMembershipId,omitempty"`
}
type Receipt struct {
	OperationID      string `json:"operationId"`
	AcceptedRevision uint64 `json:"acceptedRevision"`
	NextMatchID      string `json:"nextMatchId,omitempty"`
}

func ID(prefix string) string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("secure identity source unavailable")
	}
	return prefix + hex.EncodeToString(b[:])
}
func ValidID(s string) bool {
	if len(s) < 1 || len(s) > 128 {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.') {
			return false
		}
	}
	return true
}
func ValidOperation(id, match string) bool {
	if len(match) != 34 || !strings.HasPrefix(match, "m-") || !strings.HasPrefix(id, match+".") {
		return false
	}
	if _, err := hex.DecodeString(match[2:]); err != nil || strings.ToLower(match) != match {
		return false
	}
	u := strings.TrimPrefix(id, match+".")
	if len(u) != 36 || u[8] != '-' || u[13] != '-' || u[18] != '-' || u[23] != '-' {
		return false
	}
	_, err := hex.DecodeString(strings.ReplaceAll(u, "-", ""))
	return err == nil && strings.ToLower(u) == u
}
func NewRoom(room, instance string) *Room {
	return &Room{Schema: 1, GameID: "gomoku", RoomID: room, InstanceID: instance, MatchID: ID("m-"), Revision: 1, Phase: "waiting", RuleVersion: RuleVersion, GrowthRuleVersion: GrowthRuleVersion, Events: []Event{}}
}
func (r *Room) SeatOf(user string) int {
	for i, s := range r.Seats {
		if s != nil && s.UserID == user {
			return i
		}
	}
	return -1
}
func (r *Room) active() bool { return r.Phase == "starting" || r.Phase == "turn" }
func (r *Room) event(kind string, seat int, now int64, member string) {
	r.Revision++
	r.Events = append(r.Events, Event{ID: r.Revision, Kind: kind, Seat: seat, AtMS: now, MembershipID: member})
	if len(r.Events) > 32 {
		r.Events = append([]Event(nil), r.Events[len(r.Events)-32:]...)
	}
}
func (r *Room) Due() int64 {
	if r.Phase == "closed" {
		return 0
	}
	due := int64(0)
	add := func(t int64) {
		if t > 0 && (due == 0 || t < due) {
			due = t
		}
	}
	add(r.OpeningEndsAtMS)
	if r.Turn != nil {
		add(r.Turn.DeadlineAtMS)
	}
	if r.Selection != nil {
		add(r.Selection.CommitAtMS)
	}
	if r.Phase == "waiting" {
		for _, s := range r.Seats {
			if s != nil {
				add(s.ExpiresAtMS)
			}
		}
	}
	return due
}
func (r *Room) Validate() error {
	if r.ControlVersion != 0 && (r.ControlVersion != 2 || !strings.HasPrefix(r.RoomID, "gpr2-")) {
		return ErrInvalid
	}
	bad := errors.New("invalid persisted gomoku room")
	if r.Schema != 1 || r.GameID != "gomoku" || !ValidID(r.RoomID) || !ValidID(r.InstanceID) || !ValidID(r.MatchID) || r.Revision == 0 || r.Revision > 9007199254740000 || r.RuleVersion != 1 || r.GrowthRuleVersion != 1 {
		return bad
	}
	if r.Phase != "waiting" && r.Phase != "starting" && r.Phase != "turn" && r.Phase != "closed" {
		return bad
	}
	count := 0
	captains := 0
	for i, s := range r.Seats {
		if s != nil {
			if !ValidID(s.UserID) || !ValidID(s.MembershipID) || !s.Profile.Valid() || s.Color != []string{"white", "black"}[i] || s.Autoplay.Count < 0 || s.Autoplay.Count > 3 {
				return bad
			}
			if s.Captain {
				captains++
			}
		} else if r.active() {
			return bad
		}
	}
	if captains > 1 || r.Seats[0] != nil && r.Seats[1] != nil && r.Seats[0].UserID == r.Seats[1].UserID {
		return bad
	}
	for _, v := range r.Board {
		if v > 2 {
			return bad
		}
		if v != 0 {
			count++
		}
	}
	if count != r.MoveCount {
		return bad
	}
	if r.Phase == "turn" {
		if r.Turn == nil || r.Turn.ID == 0 || r.Turn.ID != r.TurnSequence || r.Turn.Seat < 0 || r.Turn.Seat > 1 || r.Turn.DeadlineAtMS <= r.Turn.StartedAtMS {
			return bad
		}
	}
	if r.Selection != nil {
		s := r.Selection
		if r.Turn == nil || r.Turn.Mode != "manual" || s.Seat != r.Turn.Seat || !validPoint(s.Point) || r.Board[s.Row*15+s.Column] != 0 || s.CommitAtMS > r.Turn.DeadlineAtMS {
			return bad
		}
	}
	if !r.active() && (r.Turn != nil || r.Selection != nil || r.OpeningEndsAtMS != 0) {
		return bad
	}
	return nil
}
func (c Command) Validate() error {
	if !ValidID(c.RoomID) || !ValidID(c.InstanceID) || !ValidOperation(c.OperationID, c.MatchID) || c.ExpectedRevision == 0 || c.ExpectedRevision > 9007199254740000 {
		return ErrInvalid
	}
	point := c.Kind == "select" || c.Kind == "commit_move"
	if (c.Row != nil) != point || (c.Column != nil) != point || (c.Ready != nil) != (c.Kind == "ready") || (c.SelectionID != "") != (c.Kind == "commit_move") {
		return ErrInvalid
	}
	if (c.TargetUserID != "") != (c.Kind == "kick") || (c.TargetMembershipID != "") != (c.Kind == "kick") {
		return ErrInvalid
	}
	if point && !validPoint(Point{*c.Row, *c.Column}) {
		return ErrInvalid
	}
	switch c.Kind {
	case "join", "ready", "start", "kick", "select", "commit_move", "cancel_autoplay", "leave", "end_game":
		return nil
	}
	return ErrInvalid
}
func validPoint(p Point) bool { return p.Row >= 0 && p.Row < 15 && p.Column >= 0 && p.Column < 15 }
func cloneRoom(r *Room) *Room {
	b, _ := json.Marshal(r)
	var v Room
	if json.Unmarshal(b, &v) != nil {
		panic("room clone failed")
	}
	return &v
}
func account(tenant, user string) string {
	key := sha256.Sum256([]byte(tenant + ":" + user))
	return hex.EncodeToString(key[:])
}
