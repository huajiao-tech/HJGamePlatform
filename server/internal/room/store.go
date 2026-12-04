package room

import (
	"bytes"
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/simulation"
	"github.com/go-sql-driver/mysql"
	"google.golang.org/protobuf/proto"
)

//go:embed schema.sql
var schema string

// Open never logs the DSN or changes another database. The caller supplies a
// dedicated database/user. Multi-statements and local-file access stay disabled.
func Open(ctx context.Context, dsn string) (*sql.DB, error) {
	config, err := mysql.ParseDSN(dsn)
	if err != nil {
		return nil, errors.New("invalid MySQL configuration")
	}
	if config.DBName == "" || config.MultiStatements || config.AllowAllFiles {
		return nil, errors.New("dedicated database and safe driver settings required")
	}
	config.Timeout = 3 * time.Second
	config.ReadTimeout = 8 * time.Second
	config.WriteTimeout = 8 * time.Second
	connector, err := mysql.NewConnector(config)
	if err != nil {
		return nil, err
	}
	db := sql.OpenDB(connector)
	db.SetMaxOpenConns(8)
	// Keep the bounded active pool warm between scheduler/command bursts.
	// Closing half after each burst causes repeated TCP/auth/prepare work.
	db.SetMaxIdleConns(8)
	db.SetConnMaxLifetime(3 * time.Minute)
	if err = db.PingContext(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

// Migrate initializes a dedicated local/CI empty database. Existing final schemas
// are only validated; old or partial schemas are rejected without ALTER or reset.
func Migrate(ctx context.Context, db *sql.DB) error {
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	var locked int
	if err = conn.QueryRowContext(ctx, "SELECT GET_LOCK('billiards-room-schema',10)").Scan(&locked); err != nil {
		return err
	}
	if locked != 1 {
		return errors.New("schema initialization lock unavailable")
	}
	defer conn.ExecContext(context.Background(), "SELECT RELEASE_LOCK('billiards-room-schema')")
	var count int
	if err = conn.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()").Scan(&count); err != nil {
		return err
	}
	if count == 0 {
		for _, statement := range strings.Split(schema, ";") {
			if strings.TrimSpace(statement) == "" {
				continue
			}
			if _, err = conn.ExecContext(ctx, statement); err != nil {
				return err
			}
		}
	}
	return validateSchema(ctx, conn)
}

// ValidateSchema checks the final persistence contract before any request is served.
// It never creates tables, repairs indexes or changes data in shared environments.
func ValidateSchema(ctx context.Context, db *sql.DB) error {
	return validateSchema(ctx, db)
}
func begin(ctx context.Context, db *sql.DB) (*sql.Tx, error) {
	return db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
}

type roomSnapshot struct {
	revision uint64
	dueMS    int64
	data     []byte
	room     *Room
}

func scanSnapshot(id string, row *sql.Row) (*roomSnapshot, error) {
	var snapshot roomSnapshot
	err := row.Scan(&snapshot.revision, &snapshot.dueMS, &snapshot.data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var r Room
	if err = json.Unmarshal(snapshot.data, &r); err != nil {
		return nil, fmt.Errorf("corrupt room document: %w", err)
	}
	if r.Schema != 1 || r.ID != id || r.Revision != snapshot.revision || r.Revision == 0 {
		return nil, errors.New("room invariant failed")
	}
	if err = validStored(&r); err != nil {
		return nil, err
	}
	snapshot.room = &r
	return &snapshot, nil
}

func readSnapshot(ctx context.Context, db *sql.DB, id string) (*roomSnapshot, error) {
	return scanSnapshot(id, db.QueryRowContext(ctx, "SELECT revision,due_ms,document FROM billiards_rooms WHERE room_id=?", id))
}

func lockedSnapshot(ctx context.Context, tx *sql.Tx, id string) (*roomSnapshot, error) {
	return scanSnapshot(id, tx.QueryRowContext(ctx, "SELECT revision,due_ms,document FROM billiards_rooms WHERE room_id=? FOR UPDATE", id))
}

func (snapshot *roomSnapshot) same(other *roomSnapshot) bool {
	return snapshot.revision == other.revision && snapshot.dueMS == other.dueMS && bytes.Equal(snapshot.data, other.data)
}

func load(ctx context.Context, tx *sql.Tx, id string) (*Room, error) {
	snapshot, err := lockedSnapshot(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	return snapshot.room, nil
}
func save(ctx context.Context, tx *sql.Tx, r *Room, now int64) error {
	if !currentMode(r.Versions) {
		return ErrUnsupportedMode
	}
	if err := validStored(r); err != nil {
		return err
	}
	if r.Revision >= 9007199254740991 || r.TurnID >= 9007199254740991 {
		return errors.New("room counter exhausted")
	}
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	if len(data) > MaxDocumentBytes {
		return errors.New("room size budget exceeded")
	}
	result, err := tx.ExecContext(ctx, "UPDATE billiards_rooms SET revision=?, due_ms=?, document=? WHERE room_id=?", r.Revision, r.due(), data, r.ID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != 1 {
		return errors.New("room update failed")
	}
	if r.Result != nil {
		body, err := json.Marshal(r.Result)
		if err != nil {
			return err
		}
		// Seat release and presence may update a finished room; the immutable result remains unique.
		_, err = tx.ExecContext(ctx, "INSERT INTO billiards_results(match_id,room_id,document,created_ms) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE match_id=match_id", r.MatchID, r.ID, body, now)
		if err != nil {
			return err
		}
		var stored []byte
		if err = tx.QueryRowContext(ctx, "SELECT document FROM billiards_results WHERE match_id=? AND room_id=?", r.MatchID, r.ID).Scan(&stored); err != nil {
			return err
		}
		if !bytes.Equal(stored, body) {
			return errors.New("immutable result conflict")
		}
	}
	return nil
}

func recordCancellation(ctx context.Context, tx *sql.Tx, roomID, matchID, reason string, now int64) error {
	result := Result{MatchID: matchID, Reason: reason, Status: "cancelled"}
	body, err := json.Marshal(result)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO billiards_results(match_id,room_id,document,created_ms) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE match_id=match_id", matchID, roomID, body, now)
	if err != nil {
		return err
	}
	var stored []byte
	if err = tx.QueryRowContext(ctx, "SELECT document FROM billiards_results WHERE match_id=? AND room_id=?", matchID, roomID).Scan(&stored); err != nil {
		return err
	}
	if !bytes.Equal(stored, body) {
		return errors.New("immutable cancellation conflict")
	}
	return nil
}

// Reject inconsistent persisted documents before indexing seats/balls or invoking
// the Worker. Database corruption is an explicit error, never a synthetic win.
func validStored(r *Room) error {
	bad := errors.New("stored room invariant failed")
	if r != nil && (r.AuthorityLeaseUntilMS < 0 || r.AuthorityLeaseUntilMS > 0 && r.InstanceID == "") {
		return bad
	}
	if r == nil || r.Schema != 1 || !validID(r.ID) || !validID(r.MatchID) || r.Revision == 0 || r.Revision >= 9007199254740991 || r.TurnID >= 9007199254740991 || r.Versions == nil || r.InstanceID != "" && !validInstanceID(r.InstanceID) || r.Closed && r.Phase != Waiting {
		return bad
	}
	v := r.Versions
	mobileDemo := v.Physics == 4 && v.Table == 3 && v.SimulationId == simulation.NativeDemoID
	currentProtocol := v.Protocol == 2 && (v.Physics == 5 && v.Table == 4 || mobileDemo)
	historicalProtocol := v.Protocol == 1 && (v.Table == 1 && (v.Physics == 1 || v.Physics == 2) ||
		v.Table == 2 && (v.Physics == 2 || v.Physics == 3) || v.Table == 3 && v.Physics == 4)
	if v.Rules != 1 || !(currentProtocol || historicalProtocol) {
		return bad
	}
	for i, user := range r.Seats {
		if !r.Profiles[i].Valid() || (user == "" && (r.Profiles[i] != nil || r.SeatSessions[i] != "" || r.SeatExpiresMS[i] != 0 || r.Departed[i])) || r.SeatExpiresMS[i] < 0 || (r.SeatSessions[i] != "" && (!validID(r.SeatSessions[i]) || r.SeatExpiresMS[i] == 0)) || (r.SeatSessions[i] == "" && r.SeatExpiresMS[i] != 0) {
			return bad
		}
		if user != "" && !validID(user) || user == "" && r.Ready[i] {
			return bad
		}
	}
	if r.Seats[0] != "" && r.Seats[0] == r.Seats[1] {
		return bad
	}
	if r.Phase == Waiting {
		if r.Snapshot != nil || r.TurnID != 0 || r.DeadlineMS != 0 || r.Trajectory != nil || r.Result != nil || r.PendingForfeit != nil {
			return bad
		}
		return nil
	}
	s := r.Snapshot
	if (r.Phase != Finished && (r.Seats[0] == "" || r.Seats[1] == "")) || r.TurnID == 0 || s == nil || s.Rules == nil || !proto.Equal(s.Versions, r.Versions) || s.StateVersion == 0 || len(s.Balls) != 16 || s.Rules.Turn > 1 || s.Rules.Winner < -1 || s.Rules.Winner > 1 {
		return bad
	}
	for i, b := range s.Balls {
		if b == nil || b.Id != uint32(i) || !finite(b.X) || !finite(b.Y) {
			return bad
		}
	}
	if r.PendingForfeit != nil && (r.Phase != Playing || *r.PendingForfeit > 1) {
		return bad
	}
	switch r.Phase {
	case Aiming, Placing:
		wanted := pb.Phase_AIM
		if r.Phase == Placing {
			wanted = pb.Phase_BALL_IN_HAND
		}
		if s.Phase != wanted || s.Rules.Winner != -1 || r.DeadlineMS <= 0 || r.Result != nil {
			return bad
		}
	case Playing:
		if r.Trajectory == nil || len(r.Trajectory.Frames) < 2 || !proto.Equal(r.Trajectory.After, s) || r.PlaybackStartMS <= 0 || r.PlaybackEndMS <= r.PlaybackStartMS || r.DeadlineMS != 0 || r.Result != nil {
			return bad
		}
	case Finished:
		participants := r.Participants
		if participants == [2]string{} {
			participants = r.Seats
		}
		if s.Phase != pb.Phase_FINISHED || s.Rules.Winner < 0 || r.DeadlineMS != 0 || r.Result == nil || r.Result.MatchID != r.MatchID || r.Result.Winner != participants[s.Rules.Winner] || r.Result.Loser != participants[1-s.Rules.Winner] || !validID(participants[0]) || !validID(participants[1]) || participants[0] == participants[1] {
			return bad
		}
	default:
		return bad
	}
	return nil
}
