package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	"billiards.local/server/internal/watermelon/game"
	"github.com/go-sql-driver/mysql"
)

// This is a sequential subtest of the owned MySQL lifecycle fixture. Never run
// it in parallel with gameplay: the three business tables change shape here.
func testBusinessPrimaryKeyMigration(t *testing.T, db *sql.DB) {
	ctx := context.Background()
	var database string
	if err := db.QueryRow("SELECT DATABASE()").Scan(&database); err != nil || !game.LocalDatabase(database) {
		t.Fatal("migration requires an owned watermelon database", err)
	}
	tables := []struct{ name, key, columns string }{
		{"watermelon_rooms", "room_id", "room_id,code,revision,document"},
		{"watermelon_players", "user_id", "user_id,room_id"},
		{"watermelon_results", "match_id", "match_id,room_id,document"},
	}
	assertIDs := func() {
		t.Helper()
		for _, table := range tables {
			var extra, nullable string
			if err := db.QueryRow("SELECT extra,is_nullable FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name='id'", table.name).Scan(&extra, &nullable); err != nil || extra != "auto_increment" || nullable != "NO" {
				t.Fatalf("%s needs a non-null auto-increment primary key: %s %s %v", table.name, extra, nullable, err)
			}
		}
	}
	assertIDs() // Fresh-install SQL must create the final structure too.
	install, err := os.ReadFile("../../../db/game-control/08-watermelon-tables.sql")
	if err != nil {
		t.Fatal(err)
	}
	if start := strings.Index(string(install), "CREATE TABLE watermelon_rooms"); start < 0 || strings.TrimSpace(string(install)[start:]) != strings.TrimSpace(game.ClientSchema()) {
		t.Fatal("deployment and embedded first-install SQL differ")
	}
	// SQL10's frozen preconditions predate the derived SQL12 index. Exercise
	// SQL10 on that exact shape, adding/removing SQL12 only around the current
	// binary's validator. Historical migrations remain immutable.
	if err := applyActiveRoomIndexSQL(ctx, db, true); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := applyActiveRoomIndexSQL(ctx, db, false); err != nil {
			t.Error("restore active-room index", err)
		}
	}()
	checkSchema := func() error {
		if err := applyActiveRoomIndexSQL(ctx, db, false); err != nil {
			return err
		}
		err := game.CheckSchema(ctx, db)
		if rollbackErr := applyActiveRoomIndexSQL(ctx, db, true); rollbackErr != nil {
			t.Fatal("restore SQL10 fixture", rollbackErr)
		}
		return err
	}
	readSQL := func(name string) []string {
		t.Helper()
		raw, err := os.ReadFile("../../../db/game-control/" + name)
		if err != nil {
			t.Fatal(err)
		}
		return strings.Split(string(raw), ";")
	}
	upgrade := readSQL("10-watermelon-business-primary-keys.sql")
	rollback := readSQL("rollback/10-watermelon-business-primary-keys.sql")
	apply := func(statements []string) error {
		conn, err := db.Conn(ctx) // PREPARE and variables stay on one connection.
		if err != nil {
			return err
		}
		defer conn.Close()
		for _, statement := range statements {
			if strings.TrimSpace(statement) != "" {
				if _, err := conn.ExecContext(ctx, statement); err != nil {
					return err
				}
			}
		}
		return nil
	}
	mustApply := func(statements []string) {
		t.Helper()
		if err := apply(statements); err != nil {
			t.Fatal(err)
		}
	}
	applyFirstTable := func(statements []string, wantID int) {
		t.Helper()
		conn, err := db.Conn(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		for _, statement := range statements {
			if strings.TrimSpace(statement) == "" {
				continue
			}
			if _, err := conn.ExecContext(ctx, statement); err != nil {
				t.Fatal(err)
			}
			var count int
			if err := db.QueryRow("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='watermelon_rooms' AND column_name='id'").Scan(&count); err != nil {
				t.Fatal(err)
			}
			if count == wantID {
				// Discard this physical connection, including prepared statements and
				// user variables, before the next executor resumes the entire file.
				if err := conn.Raw(func(any) error { return driver.ErrBadConn }); err != driver.ErrBadConn {
					t.Fatal("failed to disconnect migration executor", err)
				}
				return
			}
		}
		t.Fatal("fixture did not stop after the first table's DDL")
	}
	legacy := func() {
		t.Helper()
		// Frozen pre-change CheckSchema contract, including full column and
		// index sets. The old binary must accept the restored physical schema.
		columns := map[string]string{
			"watermelon_rooms":   "room_id:varbinary(80):NO,code:varbinary(6):NO,revision:bigint unsigned:NO,document:longblob:NO",
			"watermelon_players": "user_id:varbinary(80):NO,room_id:varbinary(80):NO",
			"watermelon_results": "match_id:varbinary(80):NO,room_id:varbinary(80):NO,document:longblob:NO",
		}
		indexes := map[string]string{
			"watermelon_rooms":   "PRIMARY:0:room_id,uniq_room_code:0:code",
			"watermelon_players": "PRIMARY:0:user_id,idx_player_room:1:room_id",
			"watermelon_results": "PRIMARY:0:match_id,idx_result_room:1:room_id",
		}
		for _, table := range tables {
			var engine, gotColumns, gotIndexes string
			if err := db.QueryRow("SELECT engine FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=?", table.name).Scan(&engine); err != nil || engine != "InnoDB" {
				t.Fatal("legacy engine mismatch", table.name, engine, err)
			}
			if err := db.QueryRow("SELECT GROUP_CONCAT(CONCAT(column_name,':',column_type,':',is_nullable) ORDER BY ordinal_position SEPARATOR ',') FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=?", table.name).Scan(&gotColumns); err != nil || gotColumns != columns[table.name] {
				t.Fatal("legacy column set mismatch", table.name, gotColumns, err)
			}
			if err := db.QueryRow("SELECT GROUP_CONCAT(CONCAT(index_name,':',non_unique,':',column_name) ORDER BY BINARY index_name,seq_in_index SEPARATOR ',') FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name=?", table.name).Scan(&gotIndexes); err != nil || gotIndexes != indexes[table.name] {
				t.Fatal("legacy index set mismatch", table.name, gotIndexes, err)
			}
		}
		if checkSchema() == nil {
			t.Fatal("new binary accepted the legacy structure")
		}
	}
	mustApply(rollback)
	legacy()
	mustApply(rollback) // Already-legacy rollback is harmless.
	r := &game.Room{ID: "migration-room", Code: "938471", MatchID: "migration-match", Revision: 1, Mode: "multiplayer", Phase: "waiting", Host: "migration-alice", Players: []*game.Player{{ID: "migration-alice", Name: "迁移玩家", Status: "waiting"}}}
	body, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	result, err := json.Marshal(r.Public())
	if err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		query string
		args  []any
	}{
		{"INSERT INTO watermelon_rooms(room_id,code,revision,document) VALUES(?,?,?,?)", []any{r.ID, r.Code, r.Revision, body}},
		{"INSERT INTO watermelon_players(user_id,room_id) VALUES(?,?)", []any{"migration-alice", r.ID}},
		{"INSERT INTO watermelon_results(match_id,room_id,document) VALUES(?,?,?)", []any{r.MatchID, r.ID, result}},
		{"INSERT INTO watermelon_operations(user_id,operation_id,request_hash,receipt) VALUES(?,?,?,?)", []any{"migration-alice", "migration-operation", bytes.Repeat([]byte{9}, 32), []byte(`{"operationId":"migration-operation","acceptedRevision":1}`)}},
	} {
		if _, err := db.Exec(fixture.query, fixture.args...); err != nil {
			t.Fatal(err)
		}
	}
	snapshot := func() map[string][]string {
		t.Helper()
		out := map[string][]string{}
		for _, table := range append(tables, struct{ name, key, columns string }{"watermelon_operations", "user_id,operation_id", "id,user_id,operation_id,request_hash,receipt"}) {
			rows, err := db.Query("SELECT " + table.columns + " FROM " + table.name + " ORDER BY " + table.key)
			if err != nil {
				t.Fatal(err)
			}
			for rows.Next() {
				values := make([][]byte, len(strings.Split(table.columns, ",")))
				args := make([]any, len(values))
				for i := range values {
					args[i] = &values[i]
				}
				if err := rows.Scan(args...); err != nil {
					rows.Close()
					t.Fatal(err)
				}
				out[table.name] = append(out[table.name], fmt.Sprintf("%q", values))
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
	// An unknown shape must fail before the first table is changed.
	if _, err := db.Exec("CREATE INDEX unexpected_migration_index ON watermelon_results(room_id)"); err != nil {
		t.Fatal(err)
	}
	if apply(upgrade) == nil {
		t.Fatal("migration silently accepted an unknown index")
	}
	if _, err := db.Exec("DROP INDEX unexpected_migration_index ON watermelon_results"); err != nil {
		t.Fatal(err)
	}
	legacy()
	// Stop after the first table's DDL to simulate a disconnected executor, then
	// rerun the whole script: completed tables must be validated and preserved.
	applyFirstTable(upgrade, 1)
	if checkSchema() == nil {
		t.Fatal("fixture did not stop at a partial migration")
	}
	for range 2 {
		mustApply(upgrade)
		assertIDs()
		if err := checkSchema(); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(snapshot(), want) {
			t.Fatal("migration changed business data or committed receipts")
		}
	}
	store := &game.SQLStore{DB: db}
	for _, load := range []func() (*game.Room, error){
		func() (*game.Room, error) { return store.Load(ctx, r.ID) },
		func() (*game.Room, error) { return store.ByCode(ctx, r.Code) },
		func() (*game.Room, error) { return store.ForUser(ctx, "migration-alice") },
	} {
		got, err := load()
		if err != nil || got.ID != r.ID || got.Revision != r.Revision {
			t.Fatal("business lookup changed after migration", err)
		}
	}
	if op, err := store.Operation(ctx, "migration-alice", "migration-operation"); err != nil || op.Receipt.Revision != 1 {
		t.Fatal("idempotency receipt lost", err)
	}
	for _, query := range []string{
		"INSERT INTO watermelon_rooms(room_id,code,revision,document) SELECT room_id,'938472',revision,document FROM watermelon_rooms",
		"INSERT INTO watermelon_players(user_id,room_id) SELECT user_id,'another-room' FROM watermelon_players",
		"INSERT INTO watermelon_results(match_id,room_id,document) SELECT match_id,'another-room',document FROM watermelon_results",
	} {
		_, err := db.Exec(query)
		if sqlErr, ok := err.(*mysql.MySQLError); !ok || sqlErr.Number != 1062 {
			t.Fatalf("business uniqueness not preserved: %v", err)
		}
	}
	// A prefix index with the right name is not full business-key uniqueness.
	if _, err := db.Exec("ALTER TABLE watermelon_rooms DROP INDEX uniq_room_id, ADD UNIQUE KEY uniq_room_id(room_id(8))"); err != nil {
		t.Fatal(err)
	}
	if checkSchema() == nil || apply(upgrade) == nil || apply(rollback) == nil {
		t.Fatal("prefix-only business uniqueness was accepted")
	}
	if _, err := db.Exec("ALTER TABLE watermelon_rooms DROP INDEX uniq_room_id, ADD UNIQUE KEY uniq_room_id(room_id)"); err != nil {
		t.Fatal(err)
	}
	// Validate auto-increment on all three tables, not only the receipt ledger.
	for _, table := range tables {
		if _, err := db.Exec("ALTER TABLE " + table.name + " MODIFY id BIGINT UNSIGNED NOT NULL"); err != nil {
			t.Fatal(err)
		}
		if checkSchema() == nil || apply(upgrade) == nil || apply(rollback) == nil {
			t.Fatal("unknown non-auto-increment shape was accepted", table.name)
		}
		if _, err := db.Exec("ALTER TABLE " + table.name + " MODIFY id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT"); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec("ALTER TABLE " + table.name + " ALTER COLUMN " + table.key + " SET DEFAULT ''"); err != nil {
			t.Fatal(err)
		}
		if checkSchema() == nil || apply(upgrade) == nil || apply(rollback) == nil {
			t.Fatal("business identifier default was accepted", table.name)
		}
		if _, err := db.Exec("ALTER TABLE " + table.name + " ALTER COLUMN " + table.key + " DROP DEFAULT"); err != nil {
			t.Fatal(err)
		}
	}
	applyFirstTable(rollback, 0)
	if checkSchema() == nil {
		t.Fatal("new binary accepted partially rolled-back structure")
	}
	for range 2 {
		mustApply(rollback)
		legacy()
		if !reflect.DeepEqual(snapshot(), want) {
			t.Fatal("rollback changed business data or committed receipts")
		}
	}
	mustApply(upgrade)
	if err := checkSchema(); err != nil {
		t.Fatal(err)
	}
	// Leave the lifecycle fixture on its original, empty final structure.
	for _, table := range append(tables, struct{ name, key, columns string }{"watermelon_operations", "", ""}) {
		if _, err := db.Exec("DELETE FROM " + table.name); err != nil {
			t.Fatal(err)
		}
	}
}
