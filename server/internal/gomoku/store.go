package gomoku

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"billiards.local/server/internal/gamecontract"
	"billiards.local/server/internal/player"
)

//go:embed schema.sql
var schemaSQL string

// The complete rules document is persisted and compared, not silently replaced
// on deployment. A rule change requires a new version and reviewed DDL/data.
const growthRules = `{"version":1,"initial":0,"win":3,"loss":1,"escape":0,"draw":2,"escapeOpponent":3,"dailyLimit":120,"timezone":"Asia/Shanghai","trophiesPerStar":20,"starsPerLevel":3,"levelsPerDan":10,"maxDisplayTrophies":5400}`

type Service struct {
	DB          *sql.DB
	Tenant      string
	Now         func() time.Time
	Random      RandomIndex
	commitGuard gamecontract.CommitGuard
	namespace   string
}

func NewService(db *sql.DB, tenant string) *Service {
	return &Service{DB: db, Tenant: tenant, Now: time.Now, Random: secureRandom}
}

// Bootstrap is only called by the executable's isolated loopback development
// gate, or by tests using their own database. It may add gomoku tables beside
// unrelated game tables, but never repairs a partial gomoku schema. Production
// never runs it.
func Bootstrap(ctx context.Context, db *sql.DB) error {
	var count int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND LEFT(table_name,7)='gomoku_'").Scan(&count); err != nil {
		return err
	}
	if count != 0 {
		return ValidateSchema(ctx, db)
	}
	for _, statement := range strings.Split(schemaSQL, ";") {
		if strings.TrimSpace(statement) != "" {
			if _, err := db.ExecContext(ctx, statement); err != nil {
				return err
			}
		}
	}
	return ValidateSchema(ctx, db)
}
func ValidateSchema(ctx context.Context, db *sql.DB) error {
	queries := []string{
		"SELECT room_id,revision,due_ms,document FROM gomoku_rooms LIMIT 0",
		"SELECT room_id,operation_id,match_id,user_id,request_hash,request_body,receipt,created_ms FROM gomoku_operations LIMIT 0",
		"SELECT match_id,room_id,document,created_ms FROM gomoku_results LIMIT 0",
		"SELECT account_key,lifetime_trophies,growth_version FROM gomoku_growth_accounts LIMIT 0",
		"SELECT account_key,business_date,earned,bucket_version FROM gomoku_daily_trophies LIMIT 0",
		"SELECT match_id,account_key,seat,status,retry_at_ms,displayed_ms FROM gomoku_settlement_jobs LIMIT 0",
		"SELECT match_id,account_key,document,created_ms FROM gomoku_settlements LIMIT 0",
	}
	for _, q := range queries {
		rows, err := db.QueryContext(ctx, q)
		if err != nil {
			return fmt.Errorf("gomoku schema unavailable: %w", err)
		}
		rows.Close()
	}
	var document []byte
	if err := db.QueryRowContext(ctx, "SELECT document FROM gomoku_growth_rules WHERE version=1").Scan(&document); err != nil {
		return err
	}
	if !bytes.Equal(document, []byte(growthRules)) {
		return errors.New("gomoku growth rules version 1 differs")
	}
	businessKeys := map[string]string{"gomoku_rooms": "room_id", "gomoku_operations": "room_id,operation_id", "gomoku_results": "match_id", "gomoku_growth_rules": "version", "gomoku_growth_accounts": "account_key", "gomoku_daily_trophies": "account_key,business_date", "gomoku_settlement_jobs": "match_id,account_key", "gomoku_settlements": "match_id,account_key"}
	for table, expectedKey := range businessKeys {
		var engine string
		if err := db.QueryRowContext(ctx, "SELECT ENGINE FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=?", table).Scan(&engine); err != nil || engine != "InnoDB" {
			return errors.New("gomoku requires InnoDB tables")
		}
		var key string
		if err := db.QueryRowContext(ctx, "SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index) FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name=? AND index_name='PRIMARY'", table).Scan(&key); err != nil || key != "id" {
			return fmt.Errorf("gomoku primary key differs: %s", table)
		}
		var dataType, columnType, nullable, extra string
		if err := db.QueryRowContext(ctx, "SELECT data_type,column_type,is_nullable,extra FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name='id'", table).Scan(&dataType, &columnType, &nullable, &extra); err != nil || dataType != "bigint" || !strings.Contains(columnType, "unsigned") || nullable != "NO" || !strings.Contains(extra, "auto_increment") {
			return fmt.Errorf("gomoku id must be an unsigned auto-increment bigint: %s", table)
		}
		// A surrogate id never replaces the business uniqueness used by upserts,
		// receipts and settlement retries. Prefix or nullable keys are insufficient.
		keyColumns := len(strings.Split(expectedKey, ","))
		var uniqueKeys, requiredColumns int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM (
			SELECT index_name FROM information_schema.statistics
			WHERE table_schema=DATABASE() AND table_name=? AND non_unique=0 AND index_name<>'PRIMARY'
			GROUP BY index_name
			HAVING GROUP_CONCAT(column_name ORDER BY seq_in_index)=? AND COUNT(*)=? AND MAX(sub_part) IS NULL
		) AS business_keys`, table, expectedKey, keyColumns).Scan(&uniqueKeys); err != nil || uniqueKeys == 0 {
			return fmt.Errorf("gomoku business unique key differs: %s", table)
		}
		if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND FIND_IN_SET(column_name,?)>0 AND is_nullable='NO'", table, expectedKey).Scan(&requiredColumns); err != nil || requiredColumns != keyColumns {
			return fmt.Errorf("gomoku business key must not be nullable: %s", table)
		}
	}
	return nil
}

// ValidateAutoIncrement is a read-only deployment gate. SHOW CREATE reads the
// current counter; information_schema.tables may retain pre-migration stats.
// Runtime game queries and startup validation keep their existing behavior.
func ValidateAutoIncrement(ctx context.Context, db *sql.DB) error {
	tables := []string{"gomoku_rooms", "gomoku_operations", "gomoku_results", "gomoku_growth_rules", "gomoku_growth_accounts", "gomoku_daily_trophies", "gomoku_settlement_jobs", "gomoku_settlements"}
	for _, table := range tables {
		var name, definition string
		if err := db.QueryRowContext(ctx, "SHOW CREATE TABLE "+table).Scan(&name, &definition); err != nil {
			return fmt.Errorf("cannot inspect Gomoku auto-increment counter: %s", table)
		}
		next := uint64(1)
		const marker = " AUTO_INCREMENT="
		if index := strings.Index(definition, marker); index >= 0 {
			value := strings.Fields(definition[index+len(marker):])
			if len(value) == 0 {
				return fmt.Errorf("missing Gomoku auto-increment value: %s", table)
			}
			var err error
			next, err = strconv.ParseUint(value[0], 10, 64)
			if err != nil {
				return fmt.Errorf("invalid Gomoku auto-increment value: %s", table)
			}
		}
		var maximum uint64
		if err := db.QueryRowContext(ctx, "SELECT COALESCE(MAX(id),0) FROM "+table).Scan(&maximum); err != nil {
			return fmt.Errorf("cannot inspect existing Gomoku ids: %s", table)
		}
		if next <= maximum {
			return fmt.Errorf("Gomoku auto-increment counter is behind existing ids: %s next=%d maximum=%d", table, next, maximum)
		}
	}
	return nil
}

func (s *Service) begin(ctx context.Context) (*sql.Tx, error) {
	return s.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
}
func readRoom(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, id string, lock bool) (*Room, error) {
	query := "SELECT revision,document FROM gomoku_rooms WHERE room_id=?"
	if lock {
		query += " FOR UPDATE"
	}
	var revision uint64
	var data []byte
	err := q.QueryRowContext(ctx, query, id).Scan(&revision, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var r Room
	if err = json.Unmarshal(data, &r); err != nil {
		return nil, err
	}
	if r.RoomID != id || r.Revision != revision {
		return nil, errors.New("gomoku room identity mismatch")
	}
	if err = r.Validate(); err != nil {
		return nil, err
	}
	return &r, nil
}
func (s *Service) Get(ctx context.Context, room, instance string) (*Room, error) {
	r, err := readRoom(ctx, s.DB, room, false)
	if err != nil {
		return nil, err
	}
	if r.InstanceID != instance || r.Phase == "closed" {
		return nil, ErrClosed
	}
	return r, nil
}
func (s *Service) save(ctx context.Context, tx *sql.Tx, r *Room) error {
	if s.commitGuard != nil {
		if err := s.commitGuard.Validate(ctx, tx, r.RoomID); err != nil {
			return err
		}
	}
	if err := r.Validate(); err != nil {
		return err
	}
	data, err := json.Marshal(r)
	if err != nil {
		return err
	}
	if len(data) > 128*1024 {
		return errors.New("gomoku room budget exceeded")
	}
	if _, err = tx.ExecContext(ctx, "UPDATE gomoku_rooms SET revision=?,due_ms=?,document=? WHERE room_id=?", r.Revision, r.Due(), data, r.RoomID); err != nil {
		return err
	}
	if r.Result == nil {
		return nil
	}
	resultData, err := json.Marshal(r.Result)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, "INSERT INTO gomoku_results(match_id,room_id,document,created_ms) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE match_id=match_id", r.Result.MatchID, r.RoomID, resultData, r.Result.EndedAtMS); err != nil {
		return err
	}
	var stored []byte
	if err = tx.QueryRowContext(ctx, "SELECT document FROM gomoku_results WHERE match_id=?", r.Result.MatchID).Scan(&stored); err != nil {
		return err
	}
	if !bytes.Equal(stored, resultData) {
		return errors.New("immutable gomoku result conflict")
	}
	if r.Result.Status == "completed" {
		for seat, p := range r.Result.Participants {
			if _, err = tx.ExecContext(ctx, "INSERT INTO gomoku_settlement_jobs(match_id,account_key,seat) VALUES(?,?,?) ON DUPLICATE KEY UPDATE match_id=match_id", r.Result.MatchID, account(s.Tenant, p.UserID), seat); err != nil {
				return err
			}
		}
	}
	return nil
}
func (s *Service) Activate(ctx context.Context, room, instance string) (*Room, error) {
	if !ValidID(room) || !validInstance(instance) {
		return nil, ErrInvalid
	}
	tx, err := s.begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, room); err != nil {
		return nil, err
	}
	// An INSERT takes the same unique room lock as lifecycle and player writes.
	r := NewRoom(room, instance)
	data, _ := json.Marshal(r)
	if _, err = tx.ExecContext(ctx, "INSERT INTO gomoku_rooms(room_id,revision,due_ms,document) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE room_id=room_id", room, r.Revision, r.Due(), data); err != nil {
		return nil, err
	}
	old, err := readRoom(ctx, tx, room, true)
	if err != nil {
		return nil, err
	}
	if old.InstanceID == instance {
		if old.Phase == "closed" {
			return nil, ErrClosed
		}
		return old, tx.Commit()
	}
	// Delayed operations cannot replace a newer room instance.
	if compareInstance(instance, old.InstanceID) <= 0 {
		return nil, ErrStale
	}
	if old.active() {
		old.finish("instance_replaced", -1, nil, s.Now().UnixMilli())
		if err = s.save(ctx, tx, old); err != nil {
			return nil, err
		}
	}
	r.Revision = old.Revision + 1
	if err = s.save(ctx, tx, r); err != nil {
		return nil, err
	}
	return r, tx.Commit()
}

func validInstance(v string) bool {
	if len(v) == 0 || len(v) > 64 || v[0] == '0' {
		return false
	}
	for _, c := range v {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}
func compareInstance(a, b string) int {
	if len(a) < len(b) {
		return -1
	}
	if len(a) > len(b) {
		return 1
	}
	return strings.Compare(a, b)
}
func (s *Service) CloseInstance(ctx context.Context, room, instance string) (*Room, error) {
	tx, err := s.begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, room); err != nil {
		return nil, err
	}
	r, err := readRoom(ctx, tx, room, true)
	if err != nil {
		return nil, err
	}
	if r.InstanceID != instance {
		return nil, ErrStale
	}
	if r.Phase != "closed" {
		now := s.Now().UnixMilli()
		if r.active() {
			r.finish("instance_closed", -1, nil, now)
		}
		r.Phase = "closed"
		r.Seats = [2]*Seat{}
		r.event("closed", -1, now, "")
		if err = s.save(ctx, tx, r); err != nil {
			return nil, err
		}
	}
	return r, tx.Commit()
}

func findReceipt(ctx context.Context, tx *sql.Tx, c Command, user string, hash [32]byte) (*Receipt, bool, error) {
	var owner string
	var digest, data []byte
	err := tx.QueryRowContext(ctx, "SELECT user_id,request_hash,receipt FROM gomoku_operations WHERE room_id=? AND operation_id=?", c.RoomID, c.OperationID).Scan(&owner, &digest, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if owner != user || !bytes.Equal(digest, hash[:]) {
		return nil, true, ErrConflict
	}
	var receipt Receipt
	if json.Unmarshal(data, &receipt) != nil || receipt.OperationID != c.OperationID || receipt.AcceptedRevision == 0 {
		return nil, true, errors.New("invalid gomoku receipt")
	}
	return &receipt, true, nil
}
func (s *Service) Apply(ctx context.Context, user string, profile *player.Profile, c Command) (*Receipt, *Room, error) {
	if err := c.Validate(); err != nil {
		return nil, nil, err
	}
	if !ValidID(user) || !profile.Valid() {
		return nil, nil, ErrInvalid
	}
	body, _ := json.Marshal(c)
	hash := sha256.Sum256(body)
	tx, err := s.begin(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, c.RoomID); err != nil {
		return nil, nil, err
	}
	r, err := readRoom(ctx, tx, c.RoomID, true)
	if err != nil {
		return nil, nil, err
	}
	if r.InstanceID != c.InstanceID || r.Phase == "closed" {
		return nil, nil, ErrClosed
	}
	if receipt, found, e := findReceipt(ctx, tx, c, user, hash); e != nil || found {
		return receipt, r, e
	}
	if r.MatchID != c.MatchID {
		return nil, r, ErrExpired
	}
	now := s.Now().UnixMilli()
	if r.Advance(now, s.Random) {
		if err = s.save(ctx, tx, r); err != nil {
			return nil, nil, err
		}
		if err = tx.Commit(); err != nil {
			return nil, nil, err
		}
		return nil, r, ErrStale
	}
	before := r.MatchID
	if err = r.Apply(user, profile, c, now); err != nil {
		return nil, r, err
	}
	if seat := r.SeatOf(user); seat >= 0 {
		r.Seats[seat].ExpiresAtMS = now + SeatLeaseMS
	}
	if err = s.save(ctx, tx, r); err != nil {
		return nil, nil, err
	}
	receipt := &Receipt{OperationID: c.OperationID, AcceptedRevision: r.Revision}
	if before != r.MatchID {
		receipt.NextMatchID = r.MatchID
	}
	data, _ := json.Marshal(receipt)
	_, err = tx.ExecContext(ctx, "INSERT INTO gomoku_operations(room_id,operation_id,match_id,user_id,request_hash,request_body,receipt,created_ms) VALUES(?,?,?,?,?,?,?,?)", c.RoomID, c.OperationID, c.MatchID, user, hash[:], body, data, now)
	if err != nil {
		return nil, nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, nil, err
	}
	return receipt, r, nil
}
func (s *Service) Advance(ctx context.Context, id string) (*Room, bool, error) {
	tx, err := s.begin(ctx)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, id); err != nil {
		return nil, false, err
	}
	r, err := readRoom(ctx, tx, id, true)
	if err != nil {
		return nil, false, err
	}
	changed := r.Advance(s.Now().UnixMilli(), s.Random)
	if changed {
		if err = s.save(ctx, tx, r); err != nil {
			return nil, false, err
		}
	}
	return r, changed, tx.Commit()
}
func (s *Service) Presence(ctx context.Context, room, instance, user string) error {
	tx, err := s.begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = s.lockExternal(ctx, tx, room); err != nil {
		return err
	}
	r, err := readRoom(ctx, tx, room, true)
	if err != nil {
		return err
	}
	if r.InstanceID != instance || r.Phase == "closed" {
		return ErrClosed
	}
	now := s.Now().UnixMilli()
	changed := false
	if i := r.SeatOf(user); i >= 0 {
		if r.Phase == "waiting" && r.Seats[i].ExpiresAtMS <= now {
			return ErrStale
		}
		r.Seats[i].ExpiresAtMS = now + SeatLeaseMS
		changed = true
	}
	if changed {
		if err = s.save(ctx, tx, r); err != nil {
			return err
		}
	}
	return tx.Commit()
}
func (s *Service) Result(ctx context.Context, user, match string) (*Result, error) {
	var data []byte
	if err := s.DB.QueryRowContext(ctx, "SELECT document FROM gomoku_results WHERE match_id=?", match).Scan(&data); errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	} else if err != nil {
		return nil, err
	}
	var result Result
	if json.Unmarshal(data, &result) != nil {
		return nil, errors.New("invalid result")
	}
	if result.Participants[0].UserID != user && result.Participants[1].UserID != user {
		return nil, ErrForbidden
	}
	return &result, nil
}
func (s *Service) dueRoomIDs(ctx context.Context) ([]string, error) {
	query := "SELECT room_id FROM gomoku_rooms WHERE due_ms>0 AND due_ms<=? AND room_id NOT LIKE 'gpr2-%' ORDER BY due_ms LIMIT 128"
	if s.namespace != "" {
		query = "SELECT room_id FROM gomoku_rooms WHERE due_ms>0 AND due_ms<=? AND room_id LIKE 'gpr2-%' ORDER BY due_ms LIMIT 128"
	}
	rows, err := s.DB.QueryContext(ctx, query, s.Now().UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *Service) Run(ctx context.Context, publish func(*Room), report func(error)) {
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		ids, err := s.dueRoomIDs(ctx)
		if err != nil {
			report(err)
			continue
		}
		for _, id := range ids {
			r, changed, e := s.Advance(ctx, id)
			if e != nil {
				report(e)
			} else if changed {
				publish(r)
			}
		}
		for i := 0; i < 16; i++ {
			done, e := s.SettleNext(ctx)
			if e != nil {
				report(e)
				break
			}
			if !done {
				break
			}
		}
	}
}
