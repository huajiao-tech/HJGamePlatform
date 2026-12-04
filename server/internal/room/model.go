// Package room implements durable authority. It only accepts authenticated user
// identities from its caller; network authentication is a separate boundary.
package room

import (
	"encoding/json"
	"errors"
	"math"
	"strings"

	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/player"
	"google.golang.org/protobuf/encoding/protojson"
)

type Phase string

const (
	Waiting  Phase = "waiting"
	Aiming   Phase = "aim"
	Placing  Phase = "placement"
	Playing  Phase = "playing"
	Finished Phase = "finished"
)

var (
	ErrInvalid         = errors.New("invalid command")
	ErrNotFound        = errors.New("room not found")
	ErrForbidden       = errors.New("room access or operation not permitted")
	ErrConflict        = errors.New("operation or room identity conflict")
	ErrExpired         = errors.New("operation receipt expired")
	ErrStale           = errors.New("room revision or turn expired")
	ErrPhase           = errors.New("command not allowed in current phase")
	ErrFull            = errors.New("room is full")
	ErrUnsupportedMode = errors.New("room physics mode is unsupported")
	ErrClosed          = errors.New("game instance is closed")
)

const TurnMillis int64 = 30000
const MaxDocumentBytes = 12 * 1024 * 1024

type Result struct {
	MatchID string `json:"matchId"`
	Winner  string `json:"winner"`
	Loser   string `json:"loser"`
	Reason  string `json:"reason"`
	Status  string `json:"status,omitempty"`
}
type Room struct {
	Versions              *pb.Versions        `json:"versions"`
	Schema                int                 `json:"schema"`
	ID                    string              `json:"id"`
	InstanceID            string              `json:"instanceId,omitempty"`
	Closed                bool                `json:"closed,omitempty"`
	AuthorityLeaseUntilMS int64               `json:"authorityLeaseUntilMs,omitempty"`
	MatchID               string              `json:"matchId"`
	Revision              uint64              `json:"revision"`
	TurnID                uint64              `json:"turnId"`
	Seats                 [2]string           `json:"seats"`
	Participants          [2]string           `json:"participants"`
	SeatSessions          [2]string           `json:"seatSessions"`
	SeatExpiresMS         [2]int64            `json:"seatExpiresMs"`
	Departed              [2]bool             `json:"departed"`
	Profiles              [2]*player.Profile  `json:"profiles"`
	Ready                 [2]bool             `json:"ready"`
	Phase                 Phase               `json:"phase"`
	Snapshot              *pb.Snapshot        `json:"snapshot"`
	Trajectory            *pb.ExecuteResponse `json:"trajectory"`
	PlaybackStartMS       int64               `json:"playbackStartMs"`
	PlaybackEndMS         int64               `json:"playbackEndMs"`
	DeadlineMS            int64               `json:"deadlineMs"`
	PendingForfeit        *uint32             `json:"pendingForfeit,omitempty"`
	ForfeitReason         string              `json:"forfeitReason,omitempty"`
	Result                *Result             `json:"result,omitempty"`
}

// Protocol messages use Protobuf JSON consistently in storage and on the wire,
// including explicit zero fields and uint64-as-string. Room counters are bounded
// to JavaScript's safe-integer range; all timestamps are Unix milliseconds.
type roomAlias Room

func (r Room) MarshalJSON() ([]byte, error) {
	s, t := json.RawMessage("null"), json.RawMessage("null")
	var err error
	marshal := protojson.MarshalOptions{EmitUnpopulated: true}
	if r.Snapshot != nil {
		s, err = marshal.Marshal(r.Snapshot)
		if err != nil {
			return nil, err
		}
	}
	if r.Trajectory != nil {
		t, err = marshal.Marshal(r.Trajectory)
		if err != nil {
			return nil, err
		}
	}
	return json.Marshal(struct {
		*roomAlias
		Snapshot   json.RawMessage `json:"snapshot"`
		Trajectory json.RawMessage `json:"trajectory"`
	}{(*roomAlias)(&r), s, t})
}
func (r *Room) UnmarshalJSON(data []byte) error {
	var decoded Room
	wire := struct {
		*roomAlias
		Snapshot   json.RawMessage `json:"snapshot"`
		Trajectory json.RawMessage `json:"trajectory"`
	}{roomAlias: (*roomAlias)(&decoded)}
	if err := json.Unmarshal(data, &wire); err != nil {
		return err
	}
	if len(wire.Snapshot) > 0 && string(wire.Snapshot) != "null" {
		decoded.Snapshot = &pb.Snapshot{}
		if err := protojson.Unmarshal(wire.Snapshot, decoded.Snapshot); err != nil {
			return err
		}
	}
	if len(wire.Trajectory) > 0 && string(wire.Trajectory) != "null" {
		decoded.Trajectory = &pb.ExecuteResponse{}
		if err := protojson.Unmarshal(wire.Trajectory, decoded.Trajectory); err != nil {
			return err
		}
	}
	*r = decoded
	return nil
}
func (r *Room) Seat(user string) int {
	for i, s := range r.Seats {
		if user != "" && s == user && !r.Departed[i] {
			return i
		}
	}
	return -1
}
func (r *Room) due() int64 {
	if r.Closed {
		return 0
	}
	var due int64
	if r.Phase == Playing {
		due = r.PlaybackEndMS
	}
	if r.Phase == Aiming || r.Phase == Placing {
		due = r.DeadlineMS
	}
	for _, expiry := range r.SeatExpiresMS {
		if expiry > 0 && (due == 0 || expiry < due) {
			due = expiry
		}
	}
	if r.AuthorityLeaseUntilMS > 0 && (due == 0 || r.AuthorityLeaseUntilMS < due) {
		due = r.AuthorityLeaseUntilMS
	}
	return due
}

func (r *Room) closedAt(now int64) bool {
	return r.Closed || r.AuthorityLeaseUntilMS > 0 && now >= r.AuthorityLeaseUntilMS
}

type Command struct {
	RoomID           string        `json:"roomId"`
	MatchID          string        `json:"matchId,omitempty"`
	OperationID      string        `json:"operationId"`
	ExpectedRevision uint64        `json:"expectedRevision"`
	TurnID           uint64        `json:"turnId"`
	Kind             string        `json:"kind"`
	Ready            *bool         `json:"ready,omitempty"`
	Shot             *pb.Shot      `json:"shot,omitempty"`
	Placement        *pb.Placement `json:"placement,omitempty"`
	// Gateway supplies this only from verified claims; it is never a wire command field.
	Profile   *player.Profile `json:"-"`
	SessionID string          `json:"-"`
}
type Acknowledgment struct {
	OperationID      string `json:"operationId"`
	AcceptedRevision uint64 `json:"acceptedRevision"`
	PreviousMatchID  string `json:"previousMatchId,omitempty"`
	NextMatchID      string `json:"nextMatchId,omitempty"`
}

func validHex(s string) bool {
	for _, c := range s {
		if c < '0' || c > '9' && c < 'a' || c > 'f' {
			return false
		}
	}
	return true
}

func validMatchID(id string) bool {
	return len(id) == 34 && strings.HasPrefix(id, "m-") && validHex(id[2:])
}

func validUUID(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i, c := range id {
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
		} else if c < '0' || c > '9' && c < 'a' || c > 'f' {
			return false
		}
	}
	return true
}

func validClientOperationID(id, match string, firstCreate bool) bool {
	if !validID(id) || len(id) > 128 {
		return false
	}
	if firstCreate {
		return match == "" && strings.HasPrefix(id, "new.") && validUUID(id[4:])
	}
	return validMatchID(match) && strings.HasPrefix(id, match+".") && validUUID(id[len(match)+1:])
}

func validID(s string) bool {
	if len(s) == 0 || len(s) > 128 {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-' || c == '.') {
			return false
		}
	}
	return true
}
func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }
func (c Command) validate(user string) error {
	if !validID(user) || !validID(c.RoomID) || !validClientOperationID(c.OperationID, c.MatchID, false) || !c.Profile.Valid() || c.ExpectedRevision > 9007199254740991 || c.TurnID > 9007199254740991 {
		return ErrInvalid
	}
	if c.SessionID != "" && !validID(c.SessionID) {
		return ErrInvalid
	}
	if (c.Kind == "ready") != (c.Ready != nil) || (c.Kind == "shot") != (c.Shot != nil) || (c.Kind == "place") != (c.Placement != nil) {
		return ErrInvalid
	}
	switch c.Kind {
	case "join", "ready", "start", "resign", "leave", "rematch", "end_match":
	case "shot":
		s := c.Shot
		if !finite(s.Dx) || !finite(s.Dy) || !finite(s.Power) || !finite(s.Top) || !finite(s.Side) || s.Power <= 0 || s.Power > 1 || s.Top*s.Top+s.Side*s.Side > 1.000000001 {
			return ErrInvalid
		}
	case "place":
		if !finite(c.Placement.X) || !finite(c.Placement.Y) {
			return ErrInvalid
		}
	default:
		return ErrInvalid
	}
	return nil
}
