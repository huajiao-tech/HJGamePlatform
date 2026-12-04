//go:build watermelon_load

package game

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"billiards.local/server/internal/room"
)

// Removing the indexed candidate lookup must fail this test even if the room
// IDs remain correct: a 100ms scheduler must not scan all historical documents.
// This SQL probe owns an empty database, separately from gameplay fixtures.
func TestMySQLActiveRoomListHistory(t *testing.T) {
	file := os.Getenv("WATERMELON_TEST_DSN_FILE")
	if file == "" {
		t.Skip("owned MySQL required")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	db, err := room.Open(ctx, strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Session handler counters below must measure the actual SQLStore query on
	// this connection, without concurrent queries or pool connection changes.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := Bootstrap(ctx, db); err != nil {
		t.Fatal(err)
	}
	store := &SQLStore{DB: db}
	for n, fixture := range []struct {
		id, phase string
		members   int
	}{
		{"waiting-member", "waiting", 2},
		{"finished-member", "finished", 1},
		{"closed-member", "closed", 1},
		{"playing-member", "playing", 8},
		{"playing-member-2", "playing", 8},
		{"playing-member-3", "playing", 8},
		{"playing-member-4", "playing", 8},
		{"playing-orphan", "playing", 0},
		{"waiting-orphan", "waiting", 0},
		{"closed-orphan", "closed", 0},
	} {
		r := &Room{ID: fixture.id, Code: fmt.Sprintf("%06d", n), Revision: 1, Phase: fixture.phase}
		for p := range fixture.members {
			r.Players = append(r.Players, &Player{ID: fmt.Sprintf("%s-%d", r.ID, p), Status: fixture.phase})
		}
		if err := store.Commit(ctx, 0, r, nil); err != nil {
			t.Fatal(err)
		}
	}
	// A stale membership without a corresponding room is not a candidate.
	if _, err := db.Exec("INSERT INTO watermelon_players(user_id,room_id) VALUES('orphan-seat','missing-room')"); err != nil {
		t.Fatal(err)
	}
	want := []string{"closed-member", "finished-member", "playing-member", "playing-member-2", "playing-member-3", "playing-member-4", "playing-orphan", "waiting-member"}
	const legacy = `SELECT room_id FROM watermelon_rooms WHERE room_id IN (SELECT room_id FROM watermelon_players) OR JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4),'$.phase'))='playing' ORDER BY room_id`
	handlerReads := func() uint64 {
		t.Helper()
		var name string
		var total uint64
		for _, counter := range []string{"Handler_read_rnd_next", "Handler_read_next"} {
			var count uint64
			if err := db.QueryRow("SHOW SESSION STATUS LIKE '"+counter+"'").Scan(&name, &count); err != nil {
				t.Fatal(err)
			}
			total += count
		}
		return total
	}
	readIDs := func(rows *sql.Rows, err error) []string {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		ids := []string{}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				t.Fatal(err)
			}
			ids = append(ids, id)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return ids
	}
	for _, history := range []int{0, 2000} {
		if history != 0 {
			// Valid historical room JSON with eight retired 40-fruit boards.
			r := &Room{Phase: "finished", Revision: 1}
			for p := range 8 {
				state := &Simulation{Phase: "over"}
				for f := range 40 {
					state.Fruits = append(state.Fruits, Fruit{ID: f + 1, Level: f % 5, X: float64(f * 7), Y: 50})
				}
				r.Players = append(r.Players, &Player{ID: fmt.Sprintf("retired-%d", p), Left: true, State: state})
			}
			body, err := json.Marshal(r)
			if err != nil {
				t.Fatal(err)
			}
			tx, err := db.BeginTx(ctx, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback()
			for n := range history {
				if _, err := tx.ExecContext(ctx, "INSERT INTO watermelon_rooms(room_id,code,revision,document) VALUES(?,?,1,?)", fmt.Sprintf("history-%06d", n), fmt.Sprintf("%06d", n+100), body); err != nil {
					t.Fatal(err)
				}
			}
			if err := tx.Commit(); err != nil {
				t.Fatal(err)
			}
			t.Logf("historical rooms=%d document_bytes=%d", history, len(body))
		}
		for _, query := range []struct{ name, sql string }{{"legacy", legacy}, {"store", listRoomsSQL}} {
			rows, err := db.QueryContext(ctx, "EXPLAIN ANALYZE "+query.sql)
			if err != nil {
				t.Fatal(err)
			}
			for rows.Next() {
				var plan string
				if err := rows.Scan(&plan); err != nil {
					rows.Close()
					t.Fatal(err)
				}
				t.Logf("%s history=%d EXPLAIN ANALYZE:\n%s", query.name, history, plan)
			}
			err = rows.Err()
			rows.Close()
			if err != nil {
				t.Fatal(err)
			}
		}
		for _, path := range []string{"legacy", "store", "store", "legacy"} {
			before := handlerReads()
			started := time.Now()
			for range 10 {
				var ids []string
				if path == "legacy" {
					ids = readIDs(db.QueryContext(ctx, legacy))
				} else {
					ids, err = store.List(ctx)
					if err != nil {
						t.Fatal(err)
					}
				}
				if !slices.Equal(ids, want) {
					t.Fatalf("%s history=%d: got %v want %v", path, history, ids, want)
				}
			}
			elapsed := time.Since(started)
			reads := handlerReads() - before
			t.Logf("%s history=%d queries=10 elapsed=%s sequential_handler_reads=%d", path, history, elapsed, reads)
			if path == "store" && history > 0 && reads > 1000 {
				t.Fatalf("candidate lookup still scans historical rooms: %d sequential handler reads for ten queries", reads)
			}
		}
	}
}

// Fixed-work ABBA comparison, without a timing assertion. Generated-index writes
// must be measured too, including phase changes rather than only steady play.
func TestMySQLActiveRoomIndexWrites(t *testing.T) {
	file := os.Getenv("WATERMELON_TEST_DSN_FILE")
	if file == "" {
		t.Skip("owned MySQL required")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	db, err := room.Open(ctx, strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := Bootstrap(ctx, db); err != nil {
		t.Fatal(err)
	}
	store := &SQLStore{DB: db}
	r := &Room{ID: "write-room", Code: "WRITE1", Phase: "playing", Revision: 1}
	for p := range 8 {
		state := &Simulation{Phase: "playing"}
		for f := range 40 {
			state.Fruits = append(state.Fruits, Fruit{ID: f + 1, Level: f % 5, X: float64(f * 7), Y: 50})
		}
		r.Players = append(r.Players, &Player{ID: fmt.Sprintf("write-player-%d", p), State: state})
	}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	for _, indexed := range []bool{false, true, true, false} {
		name := "12-watermelon-active-room-index.sql"
		if !indexed {
			name = "rollback/" + name
		}
		raw, err := readActiveRoomProbeSQL(name)
		if err != nil {
			t.Fatal(err)
		}
		conn, err := db.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, statement := range strings.Split(string(raw), ";") {
			if strings.TrimSpace(statement) != "" {
				if _, err := conn.ExecContext(ctx, statement); err != nil {
					conn.Close()
					t.Fatal(err)
				}
			}
		}
		conn.Close()
		for _, transition := range []bool{false, true} {
			started := time.Now()
			for n := range 110 {
				if n == 10 {
					started = time.Now() // Exclude prepare/reprepare and cache warmup.
				}
				before := r.Revision
				r.Revision++
				r.Phase = "playing"
				if transition && n%2 == 0 {
					r.Phase = "finished"
				}
				if err := store.Commit(ctx, before, r, nil); err != nil {
					t.Fatal(err)
				}
			}
			t.Logf("index=%t phase_transitions=%t commits=100 elapsed=%s", indexed, transition, time.Since(started))
		}
	}
	// Leave the development DB on the delivered schema, never on the baseline.
	raw, err = readActiveRoomProbeSQL("12-watermelon-active-room-index.sql")
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	for _, statement := range strings.Split(string(raw), ";") {
		if strings.TrimSpace(statement) != "" {
			if _, err := conn.ExecContext(ctx, statement); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := CheckSchema(ctx, db); err != nil {
		t.Fatal(err)
	}
}

// The replay script runs a compiled test binary from server/, whereas go test
// runs from this package. Resolve the SQL relative to this checked-out source.
func readActiveRoomProbeSQL(name string) ([]byte, error) {
	_, source, _, ok := runtime.Caller(0)
	if !ok {
		return nil, fmt.Errorf("cannot locate active-room probe source")
	}
	return os.ReadFile(filepath.Join(filepath.Dir(source), "../../../db/game-control", name))
}
