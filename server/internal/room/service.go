package room

import (
	"billiards.local/server/internal/gamecontract"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sync"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/compute"
	"billiards.local/server/internal/diaglog"
)

type Computer interface {
	Initialize(context.Context, *pb.Versions) (*pb.Snapshot, error)
	Execute(context.Context, *pb.ExecuteRequest) (*pb.ExecuteResponse, error)
}
type Service struct {
	db             *sql.DB
	log            *diaglog.Logger
	computer       Computer
	clock          func() time.Time
	gatesMu        sync.Mutex
	gates          map[string]*roomGate
	metricsMu      sync.Mutex
	metrics        ServiceStats
	commitGuard    gamecontract.CommitGuard
	namespace      string
	connectedMu    sync.RWMutex
	connectedRooms map[string]uint64
	connectedEpoch uint64
}

// SetLogger must be called before serving requests.
func (s *Service) SetLogger(logger *diaglog.Logger) { s.log = logger }

func New(db *sql.DB, computer Computer, clock func() time.Time) *Service {
	if clock == nil {
		clock = time.Now
	}
	return &Service{db: db, computer: computer, clock: clock, gates: make(map[string]*roomGate), metrics: ServiceStats{
		GateWait: compute.NewDurationHistogram(), DueLag: compute.NewDurationHistogram(),
	}}
}
func (s *Service) Get(ctx context.Context, user, id string) (*Room, error) {
	return s.get(ctx, user, id, false)
}

// Revision is the small heartbeat read. Every visible room change increments
// revision, including room closure; lease-only renewals do not need a broadcast.
func (s *Service) Revision(ctx context.Context, id string) (uint64, error) {
	if !validID(id) {
		return 0, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	var revision uint64
	err := s.db.QueryRowContext(ctx, "SELECT revision FROM billiards_rooms WHERE room_id=?", id).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return revision, err
}

// RoomHint reads only the scalars needed for authentication. The caller must
// first verify a credential scoped to this room; the hint grants no access.
type RoomHint struct {
	MatchID               string
	Revision              uint64
	InstanceID            string
	AuthorityLeaseUntilMS int64
}

func (s *Service) RoomHint(ctx context.Context, user, id string) (*RoomHint, error) {
	if !validID(user) || !validID(id) {
		return nil, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	var hint RoomHint
	var matchID, closed, instanceID sql.NullString
	var lease sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT revision,
		JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4), '$.matchId')),
		JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4), '$.closed')),
		JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4), '$.instanceId')),
		JSON_EXTRACT(CONVERT(document USING utf8mb4), '$.authorityLeaseUntilMs')
		FROM billiards_rooms WHERE room_id=?`, id).Scan(&hint.Revision, &matchID, &closed, &instanceID, &lease)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if !matchID.Valid || !validMatchID(matchID.String) || hint.Revision == 0 || closed.Valid && closed.String != "true" && closed.String != "false" {
		return nil, errors.New("room hint invariant failed")
	}
	hint.MatchID = matchID.String
	hint.InstanceID, hint.AuthorityLeaseUntilMS = instanceID.String, lease.Int64
	if lease.Int64 < 0 {
		return nil, errors.New("room hint invariant failed")
	}
	if closed.Valid && closed.String == "true" || lease.Valid && lease.Int64 > 0 && lease.Int64 <= s.clock().UnixMilli() {
		// Authentication still needs the match fence so clients can send enter
		// and receive the authoritative game_closed error.
		return &hint, ErrClosed
	}
	return &hint, nil
}

// Watch is read-only and does not grant command permissions. Only invoke after
// verifying a room-scoped credential; user supplied room IDs are not authority.
func (s *Service) Watch(ctx context.Context, user, id string) (*Room, error) {
	return s.get(ctx, user, id, true)
}

func (s *Service) get(ctx context.Context, user, id string, observing bool) (*Room, error) {
	if !validID(user) || !validID(id) {
		return nil, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	snapshot, err := readSnapshot(ctx, s.db, id)
	if err != nil {
		return nil, err
	}
	r := snapshot.room
	if r.closedAt(s.clock().UnixMilli()) {
		return nil, ErrClosed
	}
	if !observing && r.Seat(user) < 0 {
		return nil, ErrForbidden
	}
	return r, nil
}

// Apply returns exactly the persisted acknowledgment bytes. The authentication
// boundary passes user separately; commands have no actor, ball-state or winner.
func (s *Service) Apply(ctx context.Context, user string, c Command) (result json.RawMessage, resultErr error) {
	started := time.Now()
	gateWaitMS := 0.0
	outcome := "rejected"
	defer func() {
		if outcome == "accepted" && resultErr == nil {
			return
		}
		roomID, operationID, actorID := c.RoomID, c.OperationID, user
		if !validID(roomID) {
			roomID = ""
		}
		if !validID(operationID) {
			operationID = ""
		}
		if !validID(actorID) {
			actorID = ""
		}
		event := diaglog.Event{Event: "operation_result", Label: diaglog.OperationLabel, GameRoomID: roomID, OperationID: operationID, ActorUserID: actorID, Kind: diagnosticKind(c.Kind), Outcome: outcome, DurationMS: time.Since(started).Seconds() * 1000, GateWaitMS: gateWaitMS}
		if resultErr != nil {
			event.Level = "WARN"
			event.ErrorCode = "operation_failed"
		}
		s.log.Emit(event)
	}()
	if err := c.validate(user); err != nil {
		return nil, err
	}
	body, err := json.Marshal(c)
	if err != nil {
		return nil, ErrInvalid
	}
	if len(body) > 8192 {
		return nil, ErrInvalid
	}
	hash := sha256.Sum256(body)
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	gateStarted := time.Now()
	release, err := s.acquireGate(ctx, c.RoomID)
	gateWaitMS = time.Since(gateStarted).Seconds() * 1000
	if err != nil {
		return nil, err
	}
	defer release()
	for attempt := 0; attempt < 3; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if response, found, err := findOperation(ctx, s.db, c.RoomID, c.OperationID, user, hash); err != nil || found {
			if found && err == nil {
				outcome = "duplicate"
			}
			return response, err
		}
		original, err := readSnapshot(ctx, s.db, c.RoomID)
		if err != nil {
			return nil, err
		}
		prepared, err := s.prepareApply(ctx, user, c, original)
		if err != nil {
			return nil, err
		}
		response, latest, conflict, err := s.commitApply(ctx, user, c, body, hash, original, prepared)
		if conflict {
			if latest.closedAt(s.clock().UnixMilli()) {
				return nil, ErrClosed
			}
			if latest.MatchID != prepared.matchID || latest.InstanceID != prepared.instanceID {
				return nil, ErrStale
			}
			continue
		}
		if err != nil {
			if errors.Is(err, ErrConflict) {
				return nil, err
			}
			// A failed COMMIT may already have reached MySQL. Recover only from
			// the durable operation ledger, using a fresh context and row lock.
			if !prepared.autoAdvance {
				if recovered, found, recoveryErr := s.recoverOperation(c, user, hash); recoveryErr == nil && found {
					outcome = "committed_recovered"
					return recovered, nil
				} else if recoveryErr != nil {
					outcome = "unknown"
					return nil, fmt.Errorf("operation outcome unknown; retry the same operation ID: %w", recoveryErr)
				}
			} else if recoveryErr := s.confirmRoomReadable(c.RoomID); recoveryErr != nil {
				outcome = "unknown"
				return nil, fmt.Errorf("automatic advance outcome unknown: %w", recoveryErr)
			} else {
				return nil, ErrStale
			}
			return nil, err
		}
		if prepared.autoAdvance && response == nil {
			return nil, ErrStale // Fetch the committed timer transition before a new action.
		}
		outcome = "accepted"
		return response, nil
	}
	return nil, ErrStale
}

func diagnosticKind(kind string) string {
	switch kind {
	case "join", "ready", "start", "shot", "place", "leave", "resign", "rematch", "end_match":
		return kind
	default:
		return "unknown"
	}
}

type operationQueryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func findOperation(ctx context.Context, queryer operationQueryer, roomID, operationID, user string, hash [32]byte) ([]byte, bool, error) {
	var owner string
	var storedHash []byte
	var receiptVersion uint8
	err := queryer.QueryRowContext(ctx, "SELECT user_id,request_hash,receipt_version FROM billiards_operations WHERE room_id=? AND operation_id=?", roomID, operationID).Scan(&owner, &storedHash, &receiptVersion)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if owner != user || len(storedHash) != sha256.Size || !bytes.Equal(storedHash, hash[:]) {
		return nil, false, ErrConflict
	}
	if receiptVersion != 2 {
		return nil, true, ErrExpired
	}
	var response []byte
	if err := queryer.QueryRowContext(ctx, "SELECT response_body FROM billiards_operations WHERE room_id=? AND operation_id=?", roomID, operationID).Scan(&response); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, true, ErrExpired
		}
		return nil, true, err
	}
	var receipt Acknowledgment
	if len(response) == 0 || json.Unmarshal(response, &receipt) != nil || receipt.OperationID != operationID || receipt.AcceptedRevision == 0 || receipt.AcceptedRevision >= 9007199254740991 {
		return nil, true, errors.New("invalid stored operation receipt")
	}
	return response, true, nil
}

type preparedCommand struct {
	room             *Room
	response         []byte
	matchID          string
	operationMatchID string
	revisionBefore   uint64
	instanceID       string
	changed          bool
	autoAdvance      bool
	cancelMatch      bool
}

func (s *Service) prepareApply(ctx context.Context, user string, c Command, original *roomSnapshot) (*preparedCommand, error) {
	r := original.room
	if r.closedAt(s.clock().UnixMilli()) {
		return nil, ErrClosed
	}
	if c.MatchID != "" && c.MatchID != r.MatchID {
		return nil, ErrExpired
	}
	prepared := &preparedCommand{room: r, matchID: r.MatchID, operationMatchID: r.MatchID, revisionBefore: r.Revision, instanceID: r.InstanceID}
	actor := r.Seat(user)
	if c.Kind != "end_match" && actor >= 0 && r.SeatSessions[actor] != "" && r.SeatSessions[actor] != c.SessionID {
		return nil, ErrForbidden
	}
	if actor < 0 && c.Kind != "join" {
		return nil, ErrForbidden
	}
	if c.Kind != "end_match" && !currentMode(r.Versions) {
		return nil, ErrUnsupportedMode
	}
	if c.Kind == "end_match" {
		if c.MatchID == "" || actor != r.captain() {
			return nil, ErrForbidden
		}
		if c.ExpectedRevision != r.Revision {
			return nil, ErrStale
		}
		prepared.cancelMatch = r.Phase != Finished
		if err := r.resetMatch(); err != nil {
			return nil, err
		}
		r.Revision++
		prepared.changed = true
	} else {
		// Observers may already be watching when the last player's lease expires.
		if c.Kind == "join" && r.Phase == Finished && r.captain() < 0 {
			if err := r.resetMatch(); err != nil {
				return nil, err
			}
		}
		if actor < 0 && r.Phase != Waiting {
			return nil, ErrPhase
		}
		stage := s.stage(ctx, false)
		defer stage.Close() // The lease is returned before opening the commit transaction.
		changed, err := s.advance(ctx, stage, r)
		if err != nil {
			return nil, err
		}
		if changed {
			prepared.autoAdvance = true
			prepared.changed = true
		} else {
			if c.ExpectedRevision != r.Revision || c.Kind != "join" && c.TurnID != r.TurnID {
				return nil, ErrStale
			}
			prepared.changed, err = s.apply(ctx, stage, r, actor, user, c)
			if err != nil {
				return nil, err
			}
			if prepared.changed {
				r.Revision++
			}
		}
	}
	if !prepared.autoAdvance {
		var err error
		ack := Acknowledgment{OperationID: c.OperationID, AcceptedRevision: r.Revision}
		if r.MatchID != prepared.matchID {
			if c.Kind == "join" {
				prepared.operationMatchID = r.MatchID
				ack.PreviousMatchID = prepared.matchID
			} else {
				ack.NextMatchID = r.MatchID
			}
		}
		prepared.response, err = json.Marshal(ack)
		if err != nil {
			return nil, err
		}
		if len(prepared.response) > MaxDocumentBytes {
			return nil, errors.New("acknowledgment size budget exceeded")
		}
	}
	return prepared, nil
}

func (s *Service) commitApply(ctx context.Context, user string, c Command, body []byte, hash [32]byte, original *roomSnapshot, prepared *preparedCommand) ([]byte, *Room, bool, error) {
	started := time.Now()
	tx, err := begin(ctx, s.db)
	if err != nil {
		return nil, nil, false, err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, c.RoomID); err != nil {
		return nil, nil, false, err
	}
	latest, err := lockedSnapshot(ctx, tx, c.RoomID)
	if err != nil {
		return nil, nil, false, err
	}
	if s.commitGuard != nil {
		if err = s.commitGuard.Validate(ctx, tx, latest.room.ID); err != nil {
			return nil, nil, false, err
		}
	}
	if response, found, err := findOperation(ctx, tx, c.RoomID, c.OperationID, user, hash); err != nil || found {
		return response, nil, false, err
	}
	if !original.same(latest) {
		return nil, latest.room, true, nil
	}
	if latest.room.closedAt(s.clock().UnixMilli()) {
		return nil, nil, false, ErrClosed
	}
	if prepared.cancelMatch {
		if err = recordCancellation(ctx, tx, c.RoomID, prepared.matchID, "manual_end", s.clock().UnixMilli()); err != nil {
			return nil, nil, false, err
		}
	}
	if prepared.changed {
		if err = s.save(ctx, tx, prepared.room, s.clock().UnixMilli()); err != nil {
			return nil, nil, false, err
		}
	}
	if !prepared.autoAdvance {
		_, err = tx.ExecContext(ctx, "INSERT INTO billiards_operations(room_id,operation_id,user_id,actor_type,kind,match_id,revision_before,revision_after,receipt_version,request_hash,request_body,response_body,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", c.RoomID, c.OperationID, user, "user", c.Kind, prepared.operationMatchID, prepared.revisionBefore, prepared.room.Revision, 2, hash[:], body, prepared.response, s.clock().UnixMilli())
		if err != nil {
			return nil, nil, false, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, nil, false, err
	}
	event := "operation_committed"
	operationID, stepID, source := c.OperationID, "", "player"
	if prepared.autoAdvance {
		event = "automatic_advance_committed"
		operationID = ""
		stepID = fmt.Sprintf("room-%s-revision-%d", c.RoomID, prepared.room.Revision)
		source = "command_recheck"
	}
	var actorSeat *int
	if seat := prepared.room.Seat(user); seat >= 0 {
		actorSeat = &seat
	}
	s.log.Emit(diaglog.Event{Event: event, GameRoomID: c.RoomID, InstanceID: prepared.room.InstanceID, MatchID: prepared.room.MatchID, OperationID: operationID, StepID: stepID, Source: source, ActorUserID: user, ActorSeat: actorSeat, Kind: c.Kind, Phase: string(prepared.room.Phase), Revision: prepared.room.Revision, TurnID: prepared.room.TurnID, Outcome: "committed", DBMS: time.Since(started).Seconds() * 1000})
	if !prepared.autoAdvance && c.Kind == "start" {
		s.log.Emit(diaglog.Event{Event: "match_start", GameRoomID: c.RoomID, InstanceID: prepared.room.InstanceID, MatchID: prepared.room.MatchID, OperationID: c.OperationID, Revision: prepared.room.Revision})
	} else if prepared.room.Phase == Finished && original.room.Phase != Finished {
		s.log.Emit(diaglog.Event{Event: "match_finish", GameRoomID: c.RoomID, InstanceID: prepared.room.InstanceID, MatchID: prepared.room.MatchID, OperationID: operationID, StepID: stepID, Revision: prepared.room.Revision})
	}
	return prepared.response, nil, false, nil
}

func (s *Service) recoverOperation(c Command, user string, hash [32]byte) ([]byte, bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	tx, err := begin(ctx, s.db)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	if _, err = lockedSnapshot(ctx, tx, c.RoomID); err != nil {
		return nil, false, err
	}
	return findOperation(ctx, tx, c.RoomID, c.OperationID, user, hash)
}

func (s *Service) confirmRoomReadable(id string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	tx, err := begin(ctx, s.db)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = lockedSnapshot(ctx, tx, id)
	return err
}
func request(r *Room, actor int, operation string) *pb.ExecuteRequest {
	return &pb.ExecuteRequest{MatchId: r.MatchID, OperationId: operation, TurnId: r.TurnID, ExpectedVersion: r.Snapshot.StateVersion, Actor: uint32(actor), Before: r.Snapshot}
}
func (s *Service) apply(ctx context.Context, computer Computer, r *Room, actor int, user string, c Command) (bool, error) {
	switch c.Kind {
	case "join":
		if actor >= 0 {
			return false, nil
		}
		if r.Phase != Waiting {
			return false, ErrPhase
		}
		for i, v := range r.Seats {
			if v == "" {
				r.Seats[i] = user
				r.Profiles[i] = c.Profile
				r.Ready[i] = false
				r.SeatSessions[i] = c.SessionID
				if c.SessionID != "" {
					r.SeatExpiresMS[i] = s.clock().UnixMilli() + SeatLeaseMillis
				}
				return true, nil
			}
		}
		return false, ErrFull
	case "rematch":
		if r.Phase != Finished {
			return false, ErrPhase
		}
		if actor != r.captain() {
			return false, ErrForbidden
		}
		if err := r.resetMatch(); err != nil {
			return false, err
		}
		return true, nil
	case "ready":
		if r.Phase != Waiting {
			return false, ErrPhase
		}
		if r.Ready[actor] == *c.Ready {
			return false, nil
		}
		r.Ready[actor] = *c.Ready
		return true, nil
	case "start":
		if actor != 0 {
			return false, ErrForbidden
		}
		if r.Phase != Waiting || r.Seats[0] == "" || r.Seats[1] == "" || !r.Ready[0] || !r.Ready[1] {
			return false, ErrPhase
		}
		snap, err := computer.Initialize(ctx, r.Versions)
		if err != nil {
			return false, err
		}
		r.Snapshot = snap
		r.Participants = r.Seats
		r.TurnID = 1
		r.Phase = Aiming
		r.DeadlineMS = s.clock().UnixMilli() + TurnMillis
		return true, nil
	case "shot", "place":
		openingPlacement := r.Phase == Aiming && r.Snapshot.Rules.Breaking && r.Snapshot.Rules.Foul == 0
		if c.Kind == "shot" && r.Phase != Aiming || c.Kind == "place" && r.Phase != Placing && !openingPlacement {
			return false, ErrPhase
		}
		if int(r.Snapshot.Rules.Turn) != actor {
			return false, ErrForbidden
		}
		q := request(r, actor, c.OperationID)
		if c.Kind == "shot" {
			q.Command = &pb.ExecuteRequest_Shot{Shot: c.Shot}
		} else {
			q.Command = &pb.ExecuteRequest_Placement{Placement: c.Placement}
		}
		out, err := computer.Execute(ctx, q)
		if err != nil {
			return false, err
		}
		r.Snapshot = out.After
		if c.Kind == "shot" {
			r.Phase = Playing
			r.Trajectory = out
			r.PlaybackStartMS = s.clock().UnixMilli() + 200
			r.PlaybackEndMS = r.PlaybackStartMS + int64(math.Ceil(out.Duration*1000))
			r.DeadlineMS = 0
		} else {
			r.Phase = Aiming
		} // Placement consumes the existing turn deadline; cannot buy extra aiming time.
		return true, nil
	case "leave", "resign":
		if c.Kind == "leave" {
			return true, s.depart(ctx, computer, r, actor, "leave")
		}
		if r.Phase == Waiting {
			return false, ErrPhase
		}
		if r.Phase == Finished || r.PendingForfeit != nil {
			return false, ErrPhase
		}
		r.ForfeitReason = c.Kind
		if r.Phase == Playing {
			v := uint32(actor)
			r.PendingForfeit = &v
			return true, nil
		}
		q := request(r, actor, c.OperationID)
		q.Command = &pb.ExecuteRequest_Resignation{Resignation: &pb.Resignation{}}
		out, err := computer.Execute(ctx, q)
		if err != nil {
			return false, err
		}
		r.Snapshot = out.After
		s.finish(r)
		return true, nil
	}
	return false, ErrInvalid
}
func (s *Service) finish(r *Room) {
	r.Phase = Finished
	r.DeadlineMS = 0
	r.PendingForfeit = nil
	reason := "legal-eight"
	if r.Snapshot.Rules.Outcome == 5 {
		reason = "illegal-eight"
	}
	if r.Snapshot.Rules.Outcome == 6 {
		reason = r.ForfeitReason
		if reason == "" {
			reason = "resign"
		}
	}
	winner := r.Snapshot.Rules.Winner
	if r.Participants == [2]string{} {
		r.Participants = r.Seats
	}
	r.Result = &Result{MatchID: r.MatchID, Winner: r.Participants[winner], Loser: r.Participants[1-winner], Reason: reason}
	for i, departed := range r.Departed {
		if departed {
			r.clearSeat(i)
		}
	}
}
func (s *Service) advance(ctx context.Context, computer Computer, r *Room) (bool, error) {
	changed := false
	now := s.clock().UnixMilli()
	if !r.Closed && r.closedAt(now) {
		return true, expireAuthority(r)
	}
	if r.Phase == Playing && now >= r.PlaybackEndMS {
		if r.Snapshot.Rules.Winner < 0 && r.PendingForfeit != nil {
			q := request(r, int(*r.PendingForfeit), fmt.Sprintf("sys-forfeit-%d", r.Revision))
			q.Command = &pb.ExecuteRequest_Resignation{Resignation: &pb.Resignation{}}
			out, err := computer.Execute(ctx, q)
			if err != nil {
				return false, err
			}
			r.Snapshot = out.After
		}
		r.Revision++
		changed = true
		if r.Snapshot.Rules.Winner >= 0 {
			s.finish(r)
			return true, nil
		}
		r.Phase = Aiming
		if r.Snapshot.Phase == pb.Phase_BALL_IN_HAND {
			r.Phase = Placing
		}
		r.TurnID++
		r.DeadlineMS = r.PlaybackEndMS + TurnMillis
	}
	if (r.Phase == Aiming || r.Phase == Placing) && now >= r.DeadlineMS {
		q := request(r, int(r.Snapshot.Rules.Turn), fmt.Sprintf("sys-timeout-%d", r.Revision))
		q.Command = &pb.ExecuteRequest_Timeout{Timeout: &pb.TurnTimeout{}}
		out, err := computer.Execute(ctx, q)
		if err != nil {
			return false, err
		}
		r.Snapshot = out.After
		r.Phase = Placing
		r.TurnID++
		r.Revision++
		r.DeadlineMS = s.clock().UnixMilli() + TurnMillis
		changed = true
	}
	for i, expiry := range r.SeatExpiresMS {
		if expiry > 0 && now >= expiry {
			if err := s.depart(ctx, computer, r, i, "disconnect"); err != nil {
				return false, err
			}
			r.Revision++
			changed = true
		}
	}
	return changed, nil
}

// Advance is called by the server scheduler, not by a client's "animation done".
func (s *Service) Advance(ctx context.Context, id string) (*Room, bool, error) {
	if !validID(id) {
		return nil, false, ErrInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	return s.mutate(ctx, id, true, func(r *Room, computer Computer) (bool, bool, error) {
		if r.Closed {
			return false, false, nil
		}
		if !currentMode(r.Versions) {
			// Retired modes are suppressed in the due index without invoking Worker.
			return false, true, nil
		}
		changed, err := s.advance(ctx, computer, r)
		return changed, false, err
	})
}

// Due returns a bounded batch for the single-instance scheduler, including rooms
// recovered after service restart. Failed jobs remain due for a later retry.
func (s *Service) Due(ctx context.Context, limit int) ([]string, error) {
	entries, err := s.dueRooms(ctx, limit)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(entries))
	for _, entry := range entries {
		ids = append(ids, entry.id)
	}
	return ids, nil
}

type dueRoom struct {
	id    string
	dueMS int64
}

func (s *Service) dueRooms(ctx context.Context, limit int) ([]dueRoom, error) {
	if limit < 1 || limit > 1000 {
		return nil, ErrInvalid
	}
	if snapshot, enabled := s.connectedRoomSnapshot(); enabled {
		return s.connectedDueRooms(ctx, snapshot, limit)
	}
	query := "SELECT room_id,due_ms FROM billiards_rooms WHERE due_ms>0 AND due_ms<=? ORDER BY due_ms,room_id LIMIT ?"
	if s.namespace != "" {
		query = "SELECT room_id,due_ms FROM billiards_rooms WHERE room_id LIKE ? AND due_ms>0 AND due_ms<=? ORDER BY due_ms,room_id LIMIT ?"
	}
	args := []any{s.clock().UnixMilli(), limit}
	if s.namespace != "" {
		args = append([]any{s.namespace + "%"}, args...)
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var entries []dueRoom
	for rows.Next() {
		var entry dueRoom
		if err = rows.Scan(&entry.id, &entry.dueMS); err != nil {
			return nil, err
		}
		entries = append(entries, entry)
	}
	return entries, rows.Err()
}
