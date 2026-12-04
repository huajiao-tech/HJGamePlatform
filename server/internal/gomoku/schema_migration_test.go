package gomoku

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"
)

var migrationBusinessKeys = map[string]string{
	"gomoku_rooms":           "room_id",
	"gomoku_operations":      "room_id,operation_id",
	"gomoku_results":         "match_id",
	"gomoku_growth_rules":    "version",
	"gomoku_growth_accounts": "account_key",
	"gomoku_daily_trophies":  "account_key,business_date",
	"gomoku_settlement_jobs": "match_id,account_key",
	"gomoku_settlements":     "match_id,account_key",
}

func migrationSQL(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile("../../migrations/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func schemaStatements(source string) []string {
	var lines, statements []string
	for _, line := range strings.Split(source, "\n") {
		if !strings.HasPrefix(strings.TrimSpace(line), "--") {
			lines = append(lines, line)
		}
	}
	for _, part := range strings.Split(strings.Join(lines, "\n"), ";") {
		part = strings.TrimSpace(part)
		if strings.HasPrefix(part, "CREATE TABLE ") || strings.HasPrefix(part, "INSERT INTO ") || strings.HasPrefix(part, "ALTER TABLE ") {
			statements = append(statements, part)
		}
	}
	return statements
}

func runSchemaSQL(t *testing.T, db *sql.DB, source string) {
	t.Helper()
	for _, statement := range schemaStatements(source) {
		if _, err := db.Exec(statement); err != nil {
			t.Fatalf("schema statement failed (%s): %v", strings.Split(statement, "\n")[0], err)
		}
	}
}

func schemaRows(t *testing.T, db *sql.DB, query string, args ...any) [][]sql.NullString {
	t.Helper()
	rows, err := db.Query(query, args...)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		t.Fatal(err)
	}
	result := [][]sql.NullString{}
	for rows.Next() {
		values := make([]sql.NullString, len(columns))
		pointers := make([]any, len(values))
		for i := range values {
			pointers[i] = &values[i]
		}
		if err := rows.Scan(pointers...); err != nil {
			t.Fatal(err)
		}
		result = append(result, values)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return result
}

func businessColumns(t *testing.T, db *sql.DB, table string) string {
	t.Helper()
	var columns string
	if err := db.QueryRow("SELECT GROUP_CONCAT(column_name ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name<>'id'", table).Scan(&columns); err != nil {
		t.Fatal(err)
	}
	return columns
}

func businessSnapshot(t *testing.T, db *sql.DB) map[string][][]sql.NullString {
	t.Helper()
	result := map[string][][]sql.NullString{}
	for table, key := range migrationBusinessKeys {
		result[table] = schemaRows(t, db, "SELECT "+businessColumns(t, db, table)+" FROM "+table+" ORDER BY "+key)
		if len(result[table]) == 0 {
			t.Fatalf("migration fixture did not populate %s", table)
		}
	}
	result["unrelated"] = schemaRows(t, db, "SELECT id,value FROM billiards_schema_migration_probe ORDER BY id")
	return result
}

func schemaSnapshot(t *testing.T, db *sql.DB) map[string][][]sql.NullString {
	t.Helper()
	return map[string][][]sql.NullString{
		"columns": schemaRows(t, db, "SELECT table_name,column_name,column_type,is_nullable,column_default,extra,column_comment,collation_name FROM information_schema.columns WHERE table_schema=DATABASE() AND LEFT(table_name,7)='gomoku_' ORDER BY table_name,ordinal_position"),
		"indexes": schemaRows(t, db, "SELECT table_name,index_name,non_unique,seq_in_index,column_name,sub_part FROM information_schema.statistics WHERE table_schema=DATABASE() AND LEFT(table_name,7)='gomoku_' ORDER BY table_name,index_name,seq_in_index"),
		"tables":  schemaRows(t, db, "SELECT table_name,engine,table_collation,table_comment FROM information_schema.tables WHERE table_schema=DATABASE() AND LEFT(table_name,7)='gomoku_' ORDER BY table_name"),
	}
}

func seedMigrationFixture(t *testing.T, db *sql.DB) {
	t.Helper()
	s := NewService(db, "example-tenant")
	now := time.Date(2026, 10, 22, 12, 0, 0, 0, time.UTC).UnixMilli()
	s.Now = func() time.Time { return time.UnixMilli(now) }
	s.Random = func(int) int { return 0 }
	r, err := s.Activate(context.Background(), ID("schema-room-"), "100")
	if err != nil {
		t.Fatal(err)
	}
	applyDB(t, s, r, "schema-player", command(r, "join"))
	insertFinished(t, s, "schema-player", now, "board_full_draw")
	drain(t, s)
}

func assertBusinessUniqueKeys(t *testing.T, db *sql.DB) {
	t.Helper()
	for table := range migrationBusinessKeys {
		columns := businessColumns(t, db, table)
		_, err := db.Exec("INSERT INTO " + table + "(" + columns + ") SELECT " + columns + " FROM " + table + " LIMIT 1")
		var duplicate *mysql.MySQLError
		if !errors.As(err, &duplicate) || duplicate.Number != 1062 {
			t.Fatalf("business duplicate was not rejected by %s: %v", table, err)
		}
	}
}

func assertAutoIncrementInserts(t *testing.T, db *sql.DB) {
	t.Helper()
	if err := ValidateAutoIncrement(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	for table, key := range migrationBusinessKeys {
		columns := businessColumns(t, db, table)
		fields := strings.Split(columns, ",")
		businessKey := strings.Split(key, ",")[0]
		for index, field := range fields {
			if field == businessKey {
				if table == "gomoku_growth_rules" {
					fields[index] = field + "+1000000"
				} else {
					fields[index] = "CONCAT(" + field + ",'_auto_increment_probe')"
				}
			}
		}
		var maximum uint64
		if err := db.QueryRow("SELECT COALESCE(MAX(id),0) FROM " + table).Scan(&maximum); err != nil {
			t.Fatal(err)
		}
		result, err := db.Exec("INSERT INTO " + table + "(" + columns + ") SELECT " + strings.Join(fields, ",") + " FROM " + table + " LIMIT 1")
		if err != nil {
			t.Fatalf("auto-increment insert failed: %s: %v", table, err)
		}
		id, err := result.LastInsertId()
		if err != nil || id <= 0 || uint64(id) <= maximum {
			t.Fatalf("new auto-increment id did not exceed old ids: %s id=%d oldMax=%d err=%v", table, id, maximum, err)
		}
		if _, err := db.Exec("DELETE FROM "+table+" WHERE id=?", id); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSQLSchemaCreateUpgradeAndRollback(t *testing.T) {
	// No t.Parallel: all DDL below belongs to this dedicated, initially empty
	// schema, not the database shared by gameplay tests in this package.
	db := integrationDatabase(t, true)
	ctx := context.Background()
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()").Scan(&count); err != nil || count != 0 {
		t.Fatal("schema migration tests require their own empty database", err)
	}
	tables := make([]string, 0, len(migrationBusinessKeys))
	for table := range migrationBusinessKeys {
		tables = append(tables, table)
	}
	sort.Strings(tables)
	dropOwned := func() {
		for _, table := range tables {
			if _, err := db.Exec("DROP TABLE IF EXISTS " + table); err != nil {
				t.Error("isolated schema cleanup failed", err)
			}
		}
	}
	t.Cleanup(func() {
		dropOwned()
		if _, err := db.Exec("DROP TABLE IF EXISTS billiards_schema_migration_probe"); err != nil {
			t.Error(err)
		}
		if err := db.QueryRow("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()").Scan(&count); err != nil || count != 0 {
			t.Error("isolated schema was not restored to empty", err)
		}
	})
	if _, err := db.Exec("CREATE TABLE billiards_schema_migration_probe (id INT PRIMARY KEY,value VARBINARY(32) NOT NULL) ENGINE=InnoDB"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO billiards_schema_migration_probe VALUES(1,'unchanged')"); err != nil {
		t.Fatal(err)
	}
	create := migrationSQL(t, "20261022-gomoku-archery-create.sql")
	if !reflect.DeepEqual(schemaStatements(create), schemaStatements(schemaSQL)) {
		t.Fatal("bootstrap and reviewed fresh-create SQL differ")
	}
	runSchemaSQL(t, db, create)
	if err := Bootstrap(ctx, db); err != nil {
		t.Fatal("fresh schema did not pass startup validation", err)
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND constraint_type='CHECK'").Scan(&count); err != nil || count != 0 {
		t.Fatal("fresh schema unexpectedly requires CHECK", err)
	}
	seedMigrationFixture(t, db)
	assertAutoIncrementInserts(t, db)
	assertBusinessUniqueKeys(t, db)
	fresh := schemaSnapshot(t, db)
	for _, table := range tables {
		if _, err := db.Exec("ALTER TABLE " + table + " DROP INDEX uniq_" + table); err != nil {
			t.Fatal(err)
		}
		if err := ValidateSchema(ctx, db); err == nil {
			t.Fatalf("missing business unique key accepted: %s", table)
		}
		if _, err := db.Exec("ALTER TABLE " + table + " ADD UNIQUE KEY uniq_" + table + "(" + migrationBusinessKeys[table] + ")"); err != nil {
			t.Fatal(err)
		}
	}
	if err := ValidateSchema(ctx, db); err != nil {
		t.Fatal("business indexes were not restored", err)
	}
	dropOwned()
	runSchemaSQL(t, db, migrationSQL(t, "20261016-gomoku-shared-database.sql"))
	seedMigrationFixture(t, db)
	before := businessSnapshot(t, db)
	legacy := schemaSnapshot(t, db)
	if err := ValidateSchema(ctx, db); err == nil {
		t.Fatal("legacy primary keys unexpectedly accepted")
	}
	upgrade := migrationSQL(t, "20261022-gomoku-archery-upgrade.sql")
	runSchemaSQL(t, db, upgrade)
	if err := ValidateSchema(ctx, db); err != nil {
		t.Fatal("upgraded schema rejected", err)
	}
	if !reflect.DeepEqual(before, businessSnapshot(t, db)) {
		t.Fatal("upgrade changed existing business data or unrelated table")
	}
	if !reflect.DeepEqual(fresh, schemaSnapshot(t, db)) {
		t.Fatal("fresh-create and upgraded column/index/table definitions differ")
	}
	if err := db.QueryRow("SELECT COUNT(*) FROM information_schema.table_constraints WHERE constraint_schema=DATABASE() AND table_name='gomoku_daily_trophies' AND constraint_name='gomoku_daily_range' AND constraint_type='CHECK'").Scan(&count); err != nil || count != 1 {
		t.Fatal("upgrade removed the existing daily CHECK", err)
	}
	runSchemaSQL(t, db, migrationSQL(t, "20261023-gomoku-test-auto-increment.sql"))
	assertAutoIncrementInserts(t, db)
	if !reflect.DeepEqual(before, businessSnapshot(t, db)) {
		t.Fatal("counter repair or insertion probes changed original business data")
	}
	assertBusinessUniqueKeys(t, db)
	runSchemaSQL(t, db, migrationSQL(t, "20261022-gomoku-archery-rollback.sql"))
	if !reflect.DeepEqual(before, businessSnapshot(t, db)) || !reflect.DeepEqual(legacy, schemaSnapshot(t, db)) {
		t.Fatal("rollback did not restore legacy schema and business data")
	}
	if err := ValidateSchema(ctx, db); err == nil {
		t.Fatal("new server accepted rolled-back legacy schema")
	}
	runSchemaSQL(t, db, upgrade)
	if err := ValidateSchema(ctx, db); err != nil || !reflect.DeepEqual(before, businessSnapshot(t, db)) {
		t.Fatal("schema cannot be upgraded again after recovery", err)
	}
}
