package httpapi

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"billiards.local/server/internal/watermelon/game"
)

func applyActiveRoomIndexSQL(ctx context.Context, db *sql.DB, rollback bool) error {
	name := "12-watermelon-active-room-index.sql"
	if rollback {
		name = "rollback/" + name
	}
	raw, err := os.ReadFile("../../../db/game-control/" + name)
	if err != nil {
		return err
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	for _, statement := range strings.Split(string(raw), ";") {
		if strings.TrimSpace(statement) != "" {
			if _, err := conn.ExecContext(ctx, statement); err != nil {
				return err
			}
		}
	}
	return nil
}

// The existing lifecycle fixture owns this database and runs migration subtests
// sequentially before starting its Worker or WS clients.
func testActiveRoomIndex(t *testing.T, db *sql.DB) {
	ctx := context.Background()
	var database string
	if err := db.QueryRow("SELECT DATABASE()").Scan(&database); err != nil || !game.LocalDatabase(database) {
		t.Fatal("active-room migration requires an owned database", err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	apply := func(rollback bool) {
		t.Helper()
		if err := applyActiveRoomIndexSQL(ctx, db, rollback); err != nil {
			t.Fatal(err)
		}
	}
	checkSchema := func() {
		t.Helper()
		if err := game.CheckSchema(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	checkSchema() // Fresh install and the shared-platform fixture use the same SQL.
	store := &game.SQLStore{DB: db}
	waiting := &game.Room{ID: "list-waiting", Code: "LST001", Revision: 1, Phase: "waiting", Players: []*game.Player{
		{ID: "list-a", Status: "waiting", FrameSequence: 1, Frames: []game.PresentationFrame{{Sequence: 1, Ticks: 3}}},
		{ID: "list-b", Status: "waiting"},
	}}
	playing := &game.Room{ID: "list-playing", Code: "LST002", Revision: 1, Phase: "playing"}
	closed := &game.Room{ID: "list-closed", Code: "LST003", Revision: 1, Phase: "closed"}
	for _, r := range []*game.Room{waiting, playing, closed} {
		if err := store.Commit(ctx, 0, r, nil); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO watermelon_players(user_id,room_id) VALUES('list-dangling','missing-room')")
	exec("INSERT INTO watermelon_results(match_id,room_id,document) VALUES('list-match','list-closed','{}')")
	exec("INSERT INTO watermelon_operations(user_id,operation_id,request_hash,receipt) VALUES('list-a','list-op',REPEAT('x',32),'{}')")
	for n, body := range []string{`{}`, `{"phase":null}`, `{"phase":"unknown"}`} {
		exec("INSERT INTO watermelon_rooms(room_id,code,revision,document) VALUES(?,?,1,?)", fmt.Sprintf("list-unknown-%d", n), fmt.Sprintf("LST00%d", n+4), body)
	}
	assertList := func(want []string) {
		t.Helper()
		got, err := store.List(ctx)
		if err != nil || !slices.Equal(got, want) {
			t.Fatalf("candidate rooms: got %v want %v error %v", got, want, err)
		}
	}
	assertList([]string{"list-playing", "list-waiting"})
	snapshot := func() map[string][]string {
		t.Helper()
		out := map[string][]string{}
		for table, columns := range map[string]string{
			"watermelon_rooms": "id,room_id,code,revision,document", "watermelon_players": "id,user_id,room_id",
			"watermelon_operations": "id,user_id,operation_id,request_hash,receipt", "watermelon_results": "id,match_id,room_id,document",
			"watermelon_presentation_frames": "id,room_id,user_id,frame_sequence,document",
		} {
			rows, err := db.QueryContext(ctx, "SELECT "+columns+" FROM "+table+" ORDER BY id")
			if err != nil {
				t.Fatal(err)
			}
			for rows.Next() {
				values := make([][]byte, len(strings.Split(columns, ",")))
				args := make([]any, len(values))
				for i := range values {
					args[i] = &values[i]
				}
				if err := rows.Scan(args...); err != nil {
					rows.Close()
					t.Fatal(err)
				}
				out[table] = append(out[table], fmt.Sprintf("%q", values))
			}
			err = rows.Err()
			rows.Close()
			if err != nil {
				t.Fatal(err)
			}
		}
		return out
	}
	want := snapshot()
	for range 2 {
		apply(true)
		if game.CheckSchema(ctx, db) == nil {
			t.Fatal("new binary accepted pre-index schema")
		}
		if _, err := store.List(ctx); err == nil {
			t.Fatal("missing migration silently fell back to historical JSON scans")
		}
		if !reflect.DeepEqual(snapshot(), want) {
			t.Fatal("rollback changed authoritative data")
		}
	}
	for range 2 {
		apply(false)
		checkSchema()
		assertList([]string{"list-playing", "list-waiting"})
		if !reflect.DeepEqual(snapshot(), want) {
			t.Fatal("upgrade changed authoritative data")
		}
	}
	// Existing writers need no additional state column. A direct old-style JSON
	// update and a new SQLStore commit both maintain the derived index immediately.
	exec("UPDATE watermelon_rooms SET document=JSON_SET(CONVERT(document USING utf8mb4),'$.phase','playing'),revision=revision+1 WHERE room_id='list-closed'")
	assertList([]string{"list-closed", "list-playing", "list-waiting"})
	playing.Phase, playing.Revision = "finished", 2
	if err := store.Commit(ctx, 1, playing, nil); err != nil {
		t.Fatal(err)
	}
	assertList([]string{"list-closed", "list-waiting"})
	// A rejected duplicate receipt rolls back the room update and derived index
	// together, after the room CAS itself has succeeded.
	playing.Phase, playing.Revision = "playing", 3
	if err := store.Commit(ctx, 2, playing, &game.Operation{User: "list-a", ID: "list-op"}); err == nil {
		t.Fatal("duplicate receipt unexpectedly committed")
	}
	assertList([]string{"list-closed", "list-waiting"})
	if err := store.Commit(ctx, 1, playing, nil); !errors.Is(err, game.ErrConflict) {
		t.Fatal("stale revision did not fail", err)
	}
	assertList([]string{"list-closed", "list-waiting"})
	for _, phase := range []string{"playing", "finished"} {
		before := waiting.Revision
		waiting.Phase, waiting.Revision = phase, before+1
		if err := store.Commit(ctx, before, waiting, nil); err != nil {
			t.Fatal(err)
		}
		assertList([]string{"list-closed", "list-waiting"}) // Multiple seats still produce one room.
	}
	before := waiting.Revision
	waiting.Revision++
	for _, p := range waiting.Players {
		p.Left = true
	}
	if err := store.Commit(ctx, before, waiting, nil); err != nil {
		t.Fatal(err)
	}
	assertList([]string{"list-closed"})
	// Fail closed on a same-name object that no longer implements this index.
	for _, change := range []struct{ corrupt, restore string }{
		{"ALTER TABLE watermelon_rooms MODIFY is_playing TINYINT GENERATED ALWAYS AS (0) VIRTUAL", "ALTER TABLE watermelon_rooms MODIFY is_playing TINYINT GENERATED ALWAYS AS (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4),'$.phase'))='playing',0)) VIRTUAL"},
		{"ALTER TABLE watermelon_rooms ALTER INDEX idx_room_playing INVISIBLE", "ALTER TABLE watermelon_rooms ALTER INDEX idx_room_playing VISIBLE"},
		{"ALTER TABLE watermelon_rooms DROP INDEX idx_room_playing", "ALTER TABLE watermelon_rooms ADD KEY idx_room_playing(is_playing,room_id)"},
		{"ALTER TABLE watermelon_rooms DROP INDEX idx_room_playing, ADD KEY idx_room_playing(room_id,is_playing)", "ALTER TABLE watermelon_rooms DROP INDEX idx_room_playing, ADD KEY idx_room_playing(is_playing,room_id)"},
		{"ALTER TABLE watermelon_rooms DROP INDEX idx_room_playing, ADD KEY idx_room_playing(is_playing,room_id(8))", "ALTER TABLE watermelon_rooms DROP INDEX idx_room_playing, ADD KEY idx_room_playing(is_playing,room_id)"},
	} {
		exec(change.corrupt)
		if game.CheckSchema(ctx, db) == nil || applyActiveRoomIndexSQL(ctx, db, false) == nil || applyActiveRoomIndexSQL(ctx, db, true) == nil {
			t.Fatal("unknown generated-column/index shape accepted")
		}
		exec(change.restore)
		checkSchema()
	}
	for _, table := range []string{"watermelon_presentation_frames", "watermelon_operations", "watermelon_results", "watermelon_players", "watermelon_rooms"} {
		exec("DELETE FROM " + table) // Only this fixture's owned rows exist.
	}
}
