package game

import (
	"billiards.local/server/internal/gamecontract"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"sync"
	"time"
)

type Store interface {
	Load(context.Context, string) (*Room, error)
	Revision(context.Context, string) (uint64, error)
	ByCode(context.Context, string) (*Room, error)
	ForUser(context.Context, string) (*Room, error)
	List(context.Context) ([]string, error)
	Operation(context.Context, string, string) (*Operation, error)
	Commit(context.Context, uint64, *Room, *Operation) error
}

// MemoryStore is an explicit test fixture, never selected by the executable.
type MemoryStore struct {
	mu      sync.Mutex
	rooms   map[string][]byte
	ops     map[string]*Operation
	Results map[string]RoomView
	Fail    bool
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{rooms: map[string][]byte{}, ops: map[string]*Operation{}, Results: map[string]RoomView{}}
}
func decodeRoom(b []byte) (*Room, error) {
	return decodeOwnedRoom(bytes.Clone(b))
}
func (s *MemoryStore) Load(_ context.Context, id string) (*Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return decodeRoom(s.rooms[id])
}
func (s *MemoryStore) Revision(_ context.Context, id string) (uint64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	data, ok := s.rooms[id]
	if !ok {
		return 0, ErrNotFound
	}
	var room struct {
		Revision uint64 `json:"revision"`
	}
	err := json.Unmarshal(data, &room)
	return room.Revision, err
}
func (s *MemoryStore) ByCode(_ context.Context, code string) (*Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, b := range s.rooms {
		r, _ := decodeRoom(b)
		if r.Code == code {
			return r, nil
		}
	}
	return nil, ErrNotFound
}
func (s *MemoryStore) ForUser(ctx context.Context, id string) (*Room, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, b := range s.rooms {
		r, _ := decodeRoom(b)
		if p := r.Player(id); r.Scope == scopeOf(ctx) && p != nil && !p.Left {
			return r, nil
		}
	}
	return nil, ErrNotFound
}
func (s *MemoryStore) List(_ context.Context) ([]string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ids := []string{}
	for id := range s.rooms {
		ids = append(ids, id)
	}
	return ids, nil
}
func (s *MemoryStore) Operation(ctx context.Context, user, id string) (*Operation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o := s.ops[storageUser(scopeOf(ctx), user)+"/"+id]
	if o == nil {
		return nil, ErrNotFound
	}
	copy := *o
	return &copy, nil
}
func (s *MemoryStore) Commit(_ context.Context, before uint64, r *Room, o *Operation) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.Fail {
		return fail("database_unavailable")
	}
	if old, err := decodeRoom(s.rooms[r.ID]); err == nil && old.Revision != before {
		return ErrConflict
	} else if err != nil && before != 0 {
		return ErrConflict
	}
	for id, b := range s.rooms {
		old, _ := decodeRoom(b)
		if id != r.ID && old.Code == r.Code {
			return ErrConflict
		}
		for _, p := range r.Players {
			if !p.Left && r.Scope == old.Scope {
				if q := old.Player(p.ID); id != r.ID && q != nil && !q.Left {
					return fail("already_in_room")
				}
			}
		}
	}
	b, err := json.Marshal(r)
	if err != nil {
		return err
	}
	s.rooms[r.ID] = b
	if o != nil {
		s.ops[storageUser(r.Scope, o.User)+"/"+o.ID] = o
	}
	if r.PreviousResult != nil {
		if _, exists := s.Results[r.PreviousResult.MatchID]; !exists {
			s.Results[r.PreviousResult.MatchID] = *r.PreviousResult
		}
	}
	if r.ResultSaved {
		if _, exists := s.Results[r.MatchID]; !exists {
			s.Results[r.MatchID] = r.Public()
		}
	}
	return nil
}

type SQLStore struct {
	ClientSimulation bool
	DB               *sql.DB
	Guard            gamecontract.CommitGuard
	Performance      *Performance
	statementMu      sync.Mutex
	statements       map[string]*sql.Stmt
	snapshots        committedSnapshots
}

func scanRoom(row *sql.Row) (*Room, error) {
	var b []byte
	err := row.Scan(&b)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	// Scanning into []byte gives this call ownership, unlike sql.RawBytes.
	return decodeOwnedRoom(b)
}
func (s *SQLStore) Load(ctx context.Context, id string) (*Room, error) {
	started := time.Now()
	defer func() { s.Performance.Observe("store_load", time.Since(started)) }()
	entry := s.snapshots.entry(id)
	entry.mu.Lock()
	defer entry.mu.Unlock()
	// A cache hit still checks the durable revision. CAS/CommitGuard remain
	// authoritative; another process, closure or DB failure cannot be hidden.
	revision, err := s.Revision(ctx, id)
	if err != nil {
		return nil, err
	}
	if entry.room != nil && entry.room.Revision == revision {
		s.snapshots.hits.Add(1)
		return cloneSnapshot(entry.room), nil
	}
	s.snapshots.misses.Add(1)
	r, err := s.loadStoredRoom(ctx, readRoomSQL, id)
	if err != nil {
		return nil, err
	}
	snapshot, err := freezeSnapshot(r)
	if err != nil {
		return nil, err
	}
	entry.room = snapshot
	return r, nil
}
func (s *SQLStore) Revision(ctx context.Context, id string) (uint64, error) {
	started := time.Now()
	defer func() { s.Performance.Observe("store_revision", time.Since(started)) }()
	// The row revision validates disposable read snapshots without transferring
	// and decoding every player's checkpoint and presentation history.
	var revision uint64
	row, err := s.readRow(ctx, readRevisionSQL, id)
	if err != nil {
		return 0, err
	}
	err = row.Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return revision, err
}
func (s *SQLStore) ByCode(ctx context.Context, id string) (*Room, error) {
	started := time.Now()
	defer func() { s.Performance.Observe("store_by_code", time.Since(started)) }()
	return s.loadStoredRoom(ctx, "SELECT document FROM watermelon_rooms WHERE code=?", id)
}
func (s *SQLStore) ForUser(ctx context.Context, id string) (*Room, error) {
	started := time.Now()
	defer func() { s.Performance.Observe("store_for_user", time.Since(started)) }()
	return s.loadStoredRoom(ctx, "SELECT r.document FROM watermelon_rooms r JOIN watermelon_players p ON p.room_id=r.room_id WHERE p.user_id=?", storageUser(scopeOf(ctx), id))
}
func (s *SQLStore) List(ctx context.Context) ([]string, error) {
	started := time.Now()
	defer func() { s.Performance.Observe("store_list", time.Since(started)) }()
	// Each branch starts from an indexed candidate set, without reading retired
	// room documents. UNION deduplicates occupied playing rooms and seats while
	// the join excludes dangling seats. Waiting/finished members and playing
	// orphans retain exactly the previous lifecycle eligibility.
	rows, err := s.DB.QueryContext(ctx, listRoomsSQL)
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
func (s *SQLStore) Operation(ctx context.Context, user, id string) (*Operation, error) {
	started := time.Now()
	defer func() { s.Performance.Observe("store_operation", time.Since(started)) }()
	o := &Operation{User: user, ID: id}
	var b []byte
	row, err := s.readRow(ctx, readOperationSQL, storageUser(scopeOf(ctx), user), id)
	if err != nil {
		return nil, err
	}
	err = row.Scan(&o.Hash, &b)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	err = json.Unmarshal(b, &o.Receipt)
	return o, err
}
func (s *SQLStore) Commit(ctx context.Context, before uint64, r *Room, o *Operation) error {
	started := time.Now()
	defer func() { s.Performance.Observe("store_commit", time.Since(started)) }()
	snapshot, err := freezeSnapshot(r)
	if err != nil {
		return err
	}
	var b []byte
	var frameState *frameStorageState
	if s.ClientSimulation {
		b, err = json.Marshal(snapshot)
	} else {
		b, frameState, err = marshalFrameRoom(snapshot)
	}
	if err != nil {
		return err
	}
	if len(b) > 2*1024*1024 {
		return fail("state_capacity")
	}
	var mutations []frameMutation
	if !s.ClientSimulation {
		mutations = frameMutations(snapshot, frameState, before)
	}
	for i := range mutations {
		mutations[i].statement, err = s.statement(ctx, mutations[i].query)
		if err != nil {
			return err
		}
	}
	s.Performance.Observe("store_encode", time.Since(started))
	members, err := s.statement(ctx, readMembersSQL)
	if err != nil {
		return err
	}
	var update, operation *sql.Stmt
	if before != 0 {
		update, err = s.statement(ctx, updateRoomSQL)
		if err != nil {
			return err
		}
	}
	if o != nil {
		operation, err = s.statement(ctx, insertOperationSQL)
		if err != nil {
			return err
		}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// The common lifecycle lock precedes all game rows, including initial room,
	// heartbeat, physics scheduler and operation receipts.
	if r.Scope != "" {
		if s.Guard == nil {
			return fail("missing_commit_guard")
		}
		// Validate acquires the lifecycle locks itself. No game row has been
		// read or written in this transaction, so a preceding Lock repeats the
		// same database round trips without adding a fence.
		if err = s.Guard.Validate(ctx, tx, r.ID); err != nil {
			return err
		}
	}
	rowStarted := time.Now()
	if before == 0 {
		_, err = tx.ExecContext(ctx, "INSERT INTO watermelon_rooms(room_id,code,revision,document) VALUES(?,?,?,?)", r.ID, r.Code, r.Revision, b)
	} else {
		var result sql.Result
		result, err = tx.StmtContext(ctx, update).ExecContext(ctx, r.Revision, b, r.ID, before)
		if err == nil {
			n, e := result.RowsAffected()
			if e != nil {
				return e
			}
			if n != 1 {
				return ErrConflict
			}
		}
	}
	if err != nil {
		return err
	}
	s.Performance.Observe("store_row_write", time.Since(rowStarted))
	frameStarted := time.Now()
	for _, mutation := range mutations {
		if _, err = tx.StmtContext(ctx, mutation.statement).ExecContext(ctx, mutation.args...); err != nil {
			return err
		}
	}
	s.Performance.Observe("store_frames_write", time.Since(frameStarted))
	if err = s.commitMembers(ctx, tx, members, r); err != nil {
		return err
	}
	if o != nil {
		receipt, _ := json.Marshal(o.Receipt)
		if _, err = tx.StmtContext(ctx, operation).ExecContext(ctx, storageUser(r.Scope, o.User), o.ID, o.Hash, receipt); err != nil {
			return err
		}
	}
	results := []RoomView{}
	if r.PreviousResult != nil {
		results = append(results, *r.PreviousResult)
	}
	if r.ResultSaved {
		results = append(results, r.Public())
	}
	for _, view := range results {
		result, _ := json.Marshal(view)
		var old []byte
		err = tx.QueryRowContext(ctx, "SELECT document FROM watermelon_results WHERE match_id=?", view.MatchID).Scan(&old)
		if errors.Is(err, sql.ErrNoRows) {
			_, err = tx.ExecContext(ctx, "INSERT INTO watermelon_results(match_id,room_id,document) VALUES(?,?,?)", view.MatchID, r.ID, result)
		}
		if err != nil {
			return err
		}
	}
	commitStarted := time.Now()
	if err := tx.Commit(); err != nil {
		return err
	}
	s.Performance.Observe("store_tx_commit", time.Since(commitStarted))
	r.frameStorage = frameState
	snapshot.frameStorage = frameState
	entry := s.snapshots.entry(r.ID)
	entry.mu.Lock()
	entry.room = snapshot
	entry.mu.Unlock()
	return nil
}

func (s *SQLStore) commitMembers(ctx context.Context, tx *sql.Tx, members *sql.Stmt, r *Room) error {
	// The room CAS above holds its row lock until commit, so the persisted
	// membership is a stable baseline. Physics/heartbeats must not delete and
	// reinsert unchanged seats; unique user_id still arbitrates competing rooms.
	rows, err := tx.StmtContext(ctx, members).QueryContext(ctx, r.ID)
	if err != nil {
		return err
	}
	previous := make(map[string]bool)
	for rows.Next() {
		var user string
		if err = rows.Scan(&user); err != nil {
			rows.Close()
			return err
		}
		previous[user] = true
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	current := make(map[string]bool)
	for _, p := range r.Players {
		if !p.Left {
			user := storageUser(r.Scope, p.ID)
			current[user] = true
			if !previous[user] {
				if _, err = tx.ExecContext(ctx, "INSERT INTO watermelon_players(user_id,room_id) VALUES(?,?)", user, r.ID); err != nil {
					return err
				}
			}
		}
	}
	for user := range previous {
		if !current[user] {
			if _, err = tx.ExecContext(ctx, "DELETE FROM watermelon_players WHERE user_id=? AND room_id=?", user, r.ID); err != nil {
				return err
			}
		}
	}
	return nil
}
