// Package gamecontract defines the seam between access control and a game.
// It contains no game rules, credentials, or storage queries.
package gamecontract

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

type Scope struct {
	Environment string `json:"environment"`
	AppID       string `json:"app_id"`
	GameID      string `json:"mg_id"`
	RoomID      string `json:"room_id"`
	UID         string `json:"uid"`
}

type Access struct {
	Scope
	Subject, InternalRoom, ClientID string
	RoomGeneration                  uint64
	Nickname, Avatar                string
	RoomContext                     json.RawMessage
}

type RoomRef struct {
	Scope
	InternalRoom string
	Generation   uint64
	Reason       string
}

// Command preserves the existing wire object without teaching the control
// layer each game's command fields. The selected module strictly decodes Raw.
type Command struct {
	RoomID string
	Kind   string
	Raw    json.RawMessage
}

func (c *Command) UnmarshalJSON(raw []byte) error {
	var header struct {
		RoomID string `json:"roomId"`
		Kind   string `json:"kind"`
	}
	if err := json.Unmarshal(raw, &header); err != nil {
		return err
	}
	c.RoomID, c.Kind, c.Raw = header.RoomID, header.Kind, append(c.Raw[:0], raw...)
	return nil
}
func (c Command) MarshalJSON() ([]byte, error) { return c.Raw, nil }

type Meta struct {
	MatchID  string
	Revision uint64
	Mode     json.RawMessage
}
type Snapshot struct {
	Meta
	State json.RawMessage
}
type Error string

func (e Error) Error() string         { return string(e) }
func (e Error) GameErrorCode() string { return string(e) }

// CommitGuard is injected by the control layer. All authoritative writers,
// including scheduled writes, use the same lock order and commit-time fence.
type CommitGuard interface {
	Lock(context.Context, *sql.Tx, string) error
	// Validate acquires the same lifecycle locks as Lock, then checks the
	// current access proof. Writers that have not touched game rows yet can
	// call it directly; earlier Lock calls establish order before game reads.
	Validate(context.Context, *sql.Tx, string) error
}

type IdentityResolver func(context.Context, string, string, ...string) (map[string]string, error)

// Descriptor describes installed code, independently of business game IDs.
type Descriptor struct {
	Name, Version           string
	Platforms, Capabilities []string
}

type Module interface {
	Name() string
	Descriptor() Descriptor
	Ensure(context.Context, Access, uint64) error
	Hint(context.Context, Access) (Meta, error)
	Snapshot(context.Context, Access) (Snapshot, error)
	Execute(context.Context, Access, Command) (json.RawMessage, error)
	CloseRoom(context.Context, *sql.Tx, RoomRef) ([]string, error)
	Revision(context.Context, RoomRef) (uint64, error)
}

type Presence interface {
	Touch(context.Context, Access, bool) error
}
type Results interface {
	Result(context.Context, Access, string) (json.RawMessage, error)
}
type Scheduled interface {
	Run(context.Context, func(error))
}
type Event struct {
	Kind string
	Data any
	At   int64
}
type RealtimePeer interface {
	Wake() <-chan struct{}
	Bind(Access)
	Observed(uint64)
	Allow(string, json.RawMessage, time.Time) bool
	Publish(Access, string, json.RawMessage, time.Time)
	Drain(time.Time) (Event, bool)
	Close()
}
type Realtime interface{ NewPeer(string) RealtimePeer }

type Admission interface{ AdmissionAction(Command) string }

// Initializer validates trusted, immutable application room metadata before
// the control layer binds a new room. Ordinary games need no such metadata.
type Initializer interface{ ValidateRoomContext(json.RawMessage) error }

// Streams provides connection-local, authenticated module messages and directed
// events. Sent advances cursors only after the gateway's successful wire write.
// No stream state grants membership or replaces durable game authority.
type StreamEvent struct{ Payload json.RawMessage }

// StreamMetrics is optional process telemetry, independent of the wire protocol.
type StreamMetrics interface{ ObserveStream(string, time.Duration) }
type Stream interface {
	Message(context.Context, Access, json.RawMessage) error
	Next(context.Context, Access, time.Time) (*StreamEvent, error)
	Sent(*StreamEvent)
	Reset()
	Close()
}
type Streams interface {
	NewStream(Access, string) (Stream, error)
}

// Messages preserves module-specific account messages behind the common ticket.
// Implementations allowlist kinds and never accept an identity from the payload.
type Messages interface {
	Message(context.Context, Access, string, string) (string, map[string]any, error)
}
