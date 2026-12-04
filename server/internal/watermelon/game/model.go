package game

import (
	"encoding/json"
	"errors"
)

var ErrNotFound = errors.New("not_found")
var ErrConflict = errors.New("conflict")

type GameError string

func (e GameError) Error() string         { return string(e) }
func (e GameError) GameErrorCode() string { return string(e) }
func fail(code string) error              { return GameError(code) }

const LeaseMillis int64 = 90000
const IdleMillis int64 = 120000
const PresentationWindow = 64
const PresentationWindowBytes = 160 * 1024

type Fruit struct {
	ID              int     `json:"id"`
	Level           int     `json:"level"`
	X               float64 `json:"x"`
	Y               float64 `json:"y"`
	VX              float64 `json:"vx"`
	VY              float64 `json:"vy"`
	Angle           float64 `json:"angle"`
	AngularVelocity float64 `json:"angularVelocity"`
	BornAt          float64 `json:"bornAt"`
}
type PendingRemoval struct {
	ID          int    `json:"id"`
	OperationID string `json:"operationId"`
	StartedTick int64  `json:"startedTick"`
	ImpactTick  int64  `json:"impactTick"`
}

type Simulation struct {
	Schema          int             `json:"schema"`
	RulesVersion    int             `json:"rulesVersion"`
	Seed            uint32          `json:"seed"`
	Phase           string          `json:"phase"`
	Fruits          []Fruit         `json:"fruits"`
	Ticks           int64           `json:"ticks"`
	Score           int             `json:"score"`
	Drops           int             `json:"drops"`
	HighestLevel    int             `json:"highestLevel"`
	Watermelons     int             `json:"watermelons"`
	CurrentLevel    int             `json:"currentLevel"`
	NextLevel       int             `json:"nextLevel"`
	RandomState     uint32          `json:"randomState"`
	NextID          int             `json:"nextId"`
	NextDropTick    int64           `json:"nextDropTick"`
	ShakeRemaining  int             `json:"shakeRemaining"`
	RemoveRemaining int             `json:"removeRemaining"`
	ShakeUntilTick  int64           `json:"shakeUntilTick"`
	ComboCount      int             `json:"comboCount"`
	LastMergeTick   int64           `json:"lastMergeTick"`
	ShakeProtected  bool            `json:"shakeProtected"`
	PendingRemoval  *PendingRemoval `json:"pendingRemoval"`
	EndReason       *string         `json:"endReason"`
}
type Player struct {
	ActionSeq           uint64              `json:"actionSeq,omitempty"`
	Actions             []ClientAction      `json:"actions,omitempty"`
	StateSeq            uint64              `json:"stateSeq,omitempty"`
	IncludedActionSeq   uint64              `json:"includedActionSeq,omitempty"`
	NextClientDropTick  int64               `json:"nextClientDropTick,omitempty"`
	Final               *LockedScore        `json:"final,omitempty"`
	ID                  string              `json:"id"`
	Name                string              `json:"name"`
	AvatarURL           string              `json:"avatarUrl,omitempty"`
	Session             string              `json:"session"`
	Ready               bool                `json:"ready"`
	Left                bool                `json:"left"`
	Lease               int64               `json:"lease"`
	Status              string              `json:"status"`
	Reason              string              `json:"reason"`
	LastDrop            int64               `json:"lastDrop"`
	State               *Simulation         `json:"state"`
	Events              json.RawMessage     `json:"events,omitempty"`
	EventRevision       uint64              `json:"eventRevision"`
	FrameSequence       uint64              `json:"frameSequence"`
	Frames              []PresentationFrame `json:"frames"`
	LastDropOperationID string              `json:"lastDropOperationId"`
	LastDropTick        int64               `json:"lastDropTick"`
}
type Room struct {
	frameStorage   *frameStorageState
	PreviousResult *RoomView `json:"-"`
	Scope          string    `json:"scope,omitempty"`
	ID             string    `json:"id"`
	Code           string    `json:"code"`
	Mode           string    `json:"mode"`
	MatchID        string    `json:"matchId"`
	Revision       uint64    `json:"revision"`
	Phase          string    `json:"phase"`
	Host           string    `json:"host"`
	StartedAt      int64     `json:"startedAt"`
	Seed           uint32    `json:"seed"`
	SimulationID   string    `json:"simulationId"`
	Players        []*Player `json:"players"`
	ResultSaved    bool      `json:"resultSaved"`
}

func (r *Room) Player(id string) *Player {
	for _, p := range r.Players {
		if p.ID == id {
			return p
		}
	}
	return nil
}

type Entry struct {
	Final     *LockedScore `json:"final,omitempty"`
	ID        string       `json:"id"`
	Name      string       `json:"name"`
	AvatarURL string       `json:"avatarUrl,omitempty"`
	Score     int          `json:"score"`
	Status    string       `json:"status"`
	Ready     bool         `json:"ready"`
	Rank      int          `json:"rank"`
	Reason    string       `json:"reason,omitempty"`
	Left      bool         `json:"left"`
}
type RoomView struct {
	ID       string  `json:"id"`
	Code     string  `json:"code"`
	Mode     string  `json:"mode"`
	MatchID  string  `json:"matchId"`
	Revision uint64  `json:"revision"`
	Phase    string  `json:"phase"`
	Host     string  `json:"host"`
	Players  []Entry `json:"players"`
}
type VisibleFruit struct {
	ID     int     `json:"id"`
	Level  int     `json:"level"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Angle  float64 `json:"angle"`
	BornAt float64 `json:"bornAt"`
}

// Presentation events retain the core's event fields and gain a stable delivery
// identity and the exact simulation tick at which the event occurred.
type PresentationEvent struct {
	Type        string   `json:"type"`
	EventID     string   `json:"eventId"`
	Tick        int64    `json:"tick"`
	OperationID string   `json:"operationId,omitempty"`
	ID          *int     `json:"id,omitempty"`
	X           *float64 `json:"x,omitempty"`
	Y           *float64 `json:"y,omitempty"`
	Level       *int     `json:"level,omitempty"`
	Points      *int     `json:"points,omitempty"`
	Score       *int     `json:"score,omitempty"`
	Reason      string   `json:"reason,omitempty"`
	UntilTick   *int64   `json:"untilTick,omitempty"`
	Count       *int     `json:"count,omitempty"`
	EffectType  string   `json:"effectType,omitempty"`
	StartedTick *int64   `json:"startedTick,omitempty"`
	ImpactTick  *int64   `json:"impactTick,omitempty"`
	NX          *float64 `json:"nx,omitempty"`
	NY          *float64 `json:"ny,omitempty"`
	Strength    *float64 `json:"strength,omitempty"`
}
type PresentationFrame struct {
	encoded         json.RawMessage
	Sequence        uint64              `json:"sequence"`
	Ticks           int64               `json:"ticks"`
	Score           int                 `json:"score"`
	Drops           int                 `json:"drops"`
	CurrentLevel    int                 `json:"currentLevel"`
	NextLevel       int                 `json:"nextLevel"`
	CanDrop         bool                `json:"canDrop"`
	ShakeRemaining  int                 `json:"shakeRemaining"`
	RemoveRemaining int                 `json:"removeRemaining"`
	ShakeUntilTick  int64               `json:"shakeUntilTick"`
	ComboCount      int                 `json:"comboCount"`
	LastMergeTick   int64               `json:"lastMergeTick"`
	ShakeProtected  bool                `json:"shakeProtected"`
	PendingRemoval  *PendingRemoval     `json:"pendingRemoval"`
	EndReason       *string             `json:"endReason"`
	Fruits          []VisibleFruit      `json:"fruits"`
	Events          []PresentationEvent `json:"events"`
}
type SelfView struct {
	MatchID             string              `json:"matchId"`
	Revision            uint64              `json:"revision"`
	Status              string              `json:"status"`
	Reason              string              `json:"reason"`
	Ticks               int64               `json:"ticks"`
	Score               int                 `json:"score"`
	CurrentLevel        int                 `json:"currentLevel"`
	NextLevel           int                 `json:"nextLevel"`
	CanDrop             bool                `json:"canDrop"`
	ShakeRemaining      int                 `json:"shakeRemaining"`
	RemoveRemaining     int                 `json:"removeRemaining"`
	ShakeUntilTick      int64               `json:"shakeUntilTick"`
	ComboCount          int                 `json:"comboCount"`
	LastMergeTick       int64               `json:"lastMergeTick"`
	ShakeProtected      bool                `json:"shakeProtected"`
	PendingRemoval      *PendingRemoval     `json:"pendingRemoval"`
	EndReason           *string             `json:"endReason"`
	Fruits              []VisibleFruit      `json:"fruits"`
	Events              json.RawMessage     `json:"events"`
	EventRevision       uint64              `json:"eventRevision"`
	Checkpoint          *Simulation         `json:"checkpoint"`
	StateAgeMs          int64               `json:"stateAgeMs"`
	SimulationStartedAt int64               `json:"-"`
	FrameSequence       uint64              `json:"frameSequence"`
	Frames              []PresentationFrame `json:"frames"`
	PresentationReset   bool                `json:"presentationReset"`
	LastDropOperationID string              `json:"lastDropOperationId"`
	LastDropTick        int64               `json:"lastDropTick"`
}

func (r *Room) Public() RoomView {
	v := RoomView{ID: r.ID, Code: r.Code, Mode: r.Mode, MatchID: r.MatchID, Revision: r.Revision, Phase: r.Phase, Host: r.Host, Players: []Entry{}}
	for _, p := range r.Players {
		score := 0
		if p.State != nil {
			score = p.State.Score
		}
		rank := 1
		for _, q := range r.Players {
			if q.State != nil && q.State.Score > score {
				rank++
			}
		}
		v.Players = append(v.Players, Entry{ID: p.ID, Name: p.Name, AvatarURL: p.AvatarURL, Score: score, Status: p.Status, Ready: p.Ready, Rank: rank, Reason: p.Reason, Left: p.Left, Final: p.Final})
	}
	return v
}
func (r *Room) Private(id string) *SelfView {
	p := r.Player(id)
	if p == nil || p.State == nil {
		return nil
	}
	s := p.State
	v := &SelfView{MatchID: r.MatchID, Revision: r.Revision, Status: p.Status, Reason: p.Reason, Ticks: s.Ticks, Score: s.Score,
		CurrentLevel: s.CurrentLevel, NextLevel: s.NextLevel, CanDrop: p.Status == "playing" && s.Phase == "playing" && s.Ticks >= s.NextDropTick && s.Ticks >= s.ShakeUntilTick && s.PendingRemoval == nil,
		ShakeRemaining: s.ShakeRemaining, RemoveRemaining: s.RemoveRemaining, ShakeUntilTick: s.ShakeUntilTick, ComboCount: s.ComboCount, LastMergeTick: s.LastMergeTick,
		ShakeProtected: s.ShakeProtected, PendingRemoval: s.PendingRemoval, EndReason: s.EndReason,
		Fruits: []VisibleFruit{}, Events: p.Events, EventRevision: p.EventRevision,
		Checkpoint: s, SimulationStartedAt: r.StartedAt, FrameSequence: p.FrameSequence, Frames: p.Frames,
		LastDropOperationID: p.LastDropOperationID, LastDropTick: p.LastDropTick}
	for _, f := range s.Fruits {
		v.Fruits = append(v.Fruits, VisibleFruit{f.ID, f.Level, f.X, f.Y, f.Angle, f.BornAt})
	}
	if len(v.Events) == 0 {
		v.Events = json.RawMessage("[]")
	}
	return v
}

type Command struct {
	ActionSeq   uint64   `json:"actionSeq,omitempty"`
	Tick        *int64   `json:"tick,omitempty"`
	Kind        string   `json:"kind"`
	OperationID string   `json:"operationId"`
	RoomID      string   `json:"roomId,omitempty"`
	MatchID     string   `json:"matchId,omitempty"`
	Mode        string   `json:"mode,omitempty"`
	Code        string   `json:"code,omitempty"`
	Ready       *bool    `json:"ready,omitempty"`
	X           *float64 `json:"x,omitempty"`
	FruitID     *int     `json:"fruitId,omitempty"`
}
type Receipt struct {
	ActionSeq   uint64 `json:"actionSeq,omitempty"`
	NextMatchID string `json:"nextMatchId,omitempty"`
	OperationID string `json:"operationId"`
	RoomID      string `json:"roomId"`
	MatchID     string `json:"matchId"`
	Revision    uint64 `json:"acceptedRevision"`
}
type Operation struct {
	User    string
	ID      string
	Hash    []byte
	Receipt Receipt
}

// Each command has one shape. Accepted fields cannot smuggle state or target another board.
func (c Command) Valid() bool {
	action := c.Kind == "drop" || c.Kind == "shake" || c.Kind == "remove_fruit"
	if (c.ActionSeq != 0 || c.Tick != nil) && (!action || c.ActionSeq == 0 || c.Tick == nil || *c.Tick < 0 || c.ActionSeq > maxClientInteger) {
		return false
	}
	switch c.Kind {
	case "create":
		return c.RoomID == "" && c.MatchID == "" && c.Code == "" && c.Ready == nil && c.X == nil && c.FruitID == nil
	case "join":
		return ((len(c.Code) == 6 && c.RoomID == "" && c.MatchID == "") || (c.Code == "" && ValidID(c.RoomID) && ValidID(c.MatchID))) && c.Mode == "" && c.Ready == nil && c.X == nil && c.FruitID == nil
	case "set_mode":
		return ValidID(c.RoomID) && ValidID(c.MatchID) && (c.Mode == "single" || c.Mode == "multiplayer") && c.Code == "" && c.Ready == nil && c.X == nil && c.FruitID == nil
	case "ready", "start", "drop", "shake", "remove_fruit", "leave", "next_round":
		if !ValidID(c.RoomID) || !ValidID(c.MatchID) || c.Mode != "" || c.Code != "" {
			return false
		}
		if c.Kind == "ready" {
			return c.Ready != nil && c.X == nil && c.FruitID == nil
		}
		if c.Kind == "drop" {
			return c.Ready == nil && c.X != nil && c.FruitID == nil
		}
		if c.Kind == "remove_fruit" {
			return c.Ready == nil && c.X == nil && c.FruitID != nil && *c.FruitID > 0 && int64(*c.FruitID) <= 9_007_199_254_740_991
		}
		return c.Ready == nil && c.X == nil && c.FruitID == nil
	}
	return false
}
