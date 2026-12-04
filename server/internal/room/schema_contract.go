package room

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

type schemaQueryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}
type columnContract struct {
	name, kind    string
	nullable      bool
	defaultValue  *string
	collation     string
	autoIncrement bool
}
type indexContract struct {
	unique  bool
	columns []string
}
type tableContract struct {
	columns []columnContract
	indexes map[string]indexContract
}

func defaultString(value string) *string { return &value }

// Keep this final contract synchronized with schema.sql and the reviewed empty-
// database installation SQL. Checks compare semantic metadata, never credentials,
// persisted payloads or an AUTO_INCREMENT counter.
var finalSchema = map[string]tableContract{
	"billiards_rooms": {
		columns: []columnContract{
			{"id", "bigint unsigned", false, nil, "", true},
			{"room_id", "varbinary(128)", false, defaultString(""), "", false},
			{"revision", "bigint unsigned", false, defaultString("0"), "", false},
			{"due_ms", "bigint", false, defaultString("0"), "", false},
			{"document", "longblob", true, nil, "", false},
		},
		indexes: map[string]indexContract{
			"PRIMARY":      {true, []string{"id"}},
			"uniq_room_id": {true, []string{"room_id"}},
			"idx_room_due": {false, []string{"due_ms", "room_id"}},
		},
	},
	"billiards_operations": {
		columns: []columnContract{
			{"id", "bigint unsigned", false, nil, "", true},
			{"room_id", "varbinary(128)", false, defaultString(""), "", false},
			{"operation_id", "varbinary(128)", false, defaultString(""), "", false},
			{"user_id", "varbinary(128)", false, defaultString(""), "", false},
			{"actor_type", "varchar(16)", false, defaultString("user"), "utf8mb4_general_ci", false},
			{"kind", "varchar(32)", false, defaultString(""), "utf8mb4_general_ci", false},
			{"match_id", "varbinary(128)", false, defaultString(""), "", false},
			{"revision_before", "bigint unsigned", false, defaultString("0"), "", false},
			{"revision_after", "bigint unsigned", false, defaultString("0"), "", false},
			{"receipt_version", "tinyint unsigned", false, defaultString("2"), "", false},
			{"request_hash", "binary(32)", false, defaultString("0x0000000000000000000000000000000000000000000000000000000000000000"), "", false},
			{"request_body", "blob", true, nil, "", false},
			{"response_body", "longblob", true, nil, "", false},
			{"created_ms", "bigint", false, defaultString("0"), "", false},
		},
		indexes: map[string]indexContract{
			"PRIMARY":                     {true, []string{"id"}},
			"uniq_room_operation":         {true, []string{"room_id", "operation_id"}},
			"idx_operation_match":         {false, []string{"match_id", "created_ms", "operation_id"}},
			"idx_operation_archive_match": {false, []string{"match_id", "room_id", "created_ms", "operation_id"}},
		},
	},
	"billiards_operations_archive": {
		columns: []columnContract{
			{"id", "bigint unsigned", false, nil, "", true},
			{"room_id", "varbinary(128)", false, defaultString(""), "", false},
			{"operation_id", "varbinary(128)", false, defaultString(""), "", false},
			{"user_id", "varbinary(128)", false, defaultString(""), "", false},
			{"actor_type", "varchar(16)", false, defaultString("user"), "utf8mb4_general_ci", false},
			{"kind", "varchar(32)", false, defaultString(""), "utf8mb4_general_ci", false},
			{"match_id", "varbinary(128)", false, defaultString(""), "", false},
			{"revision_before", "bigint unsigned", false, defaultString("0"), "", false},
			{"revision_after", "bigint unsigned", false, defaultString("0"), "", false},
			{"receipt_version", "tinyint unsigned", false, defaultString("2"), "", false},
			{"request_hash", "binary(32)", false, defaultString("0x0000000000000000000000000000000000000000000000000000000000000000"), "", false},
			{"request_body", "blob", true, nil, "", false},
			{"response_body", "longblob", true, nil, "", false},
			{"created_ms", "bigint", false, defaultString("0"), "", false},
		},
		indexes: map[string]indexContract{
			"PRIMARY":             {true, []string{"id"}},
			"uniq_room_operation": {true, []string{"room_id", "operation_id"}},
			"idx_archive_match":   {false, []string{"match_id", "created_ms", "operation_id"}},
		},
	},
	"billiards_results": {
		columns: []columnContract{
			{"id", "bigint unsigned", false, nil, "", true},
			{"match_id", "varbinary(128)", false, defaultString(""), "", false},
			{"room_id", "varbinary(128)", false, defaultString(""), "", false},
			{"document", "blob", true, nil, "", false},
			{"created_ms", "bigint", false, defaultString("0"), "", false},
		},
		indexes: map[string]indexContract{
			"PRIMARY":         {true, []string{"id"}},
			"uniq_match_id":   {true, []string{"match_id"}},
			"idx_result_room": {false, []string{"room_id"}},
		},
	},
}

var integerDisplayWidth = regexp.MustCompile(`(bigint|tinyint)\([0-9]+\)`)

func normalizedColumnType(value string) string {
	return integerDisplayWidth.ReplaceAllString(strings.ToLower(value), "$1")
}
func matchingDefault(actual sql.NullString, expected *string, kind string) bool {
	if expected == nil {
		return !actual.Valid
	}
	if !actual.Valid {
		return false
	}
	if kind != "binary(32)" {
		return actual.String == *expected
	}
	// MySQL metadata can return a binary default as raw bytes or a hex literal.
	value := strings.ToLower(actual.String)
	return value == *expected || value == "0x" || value == "x'"+strings.TrimPrefix(*expected, "0x")+"'" ||
		value == strings.Repeat("\x00", 32)
}
func schemaError(table, detail string) error {
	return fmt.Errorf("final schema mismatch: %s: %s", table, detail)
}
func validateSchema(ctx context.Context, db schemaQueryer) error {
	rows, err := db.QueryContext(ctx, "SELECT TABLE_NAME,ENGINE,TABLE_COLLATION FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,10)='billiards_'")
	if err != nil {
		return errors.New("final schema metadata unavailable")
	}
	tables := map[string]bool{}
	for rows.Next() {
		var name, engine, collation string
		if err = rows.Scan(&name, &engine, &collation); err != nil {
			rows.Close()
			return err
		}
		if _, ok := finalSchema[name]; !ok || engine != "InnoDB" || collation != "utf8mb4_general_ci" {
			rows.Close()
			return schemaError(name, "unexpected table, engine or collation")
		}
		tables[name] = true
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	if len(tables) != len(finalSchema) {
		return errors.New("final schema incomplete: all four tables are required")
	}
	for name, contract := range finalSchema {
		if err = validateColumns(ctx, db, name, contract.columns); err != nil {
			return err
		}
		if err = validateIndexes(ctx, db, name, contract.indexes); err != nil {
			return err
		}
	}
	var foreignKeys int
	if err = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() AND TABLE_NAME IN ('billiards_rooms','billiards_operations','billiards_operations_archive','billiards_results')").Scan(&foreignKeys); err != nil {
		return err
	}
	if foreignKeys != 0 {
		return errors.New("final schema mismatch: foreign keys are not part of the contract")
	}
	return nil
}
func validateColumns(ctx context.Context, db schemaQueryer, table string, expected []columnContract) error {
	rows, err := db.QueryContext(ctx, "SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,COLLATION_NAME,EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION", table)
	if err != nil {
		return err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var name, kind, nullable, extra string
		var defaultValue, collation sql.NullString
		if err = rows.Scan(&name, &kind, &nullable, &defaultValue, &collation, &extra); err != nil {
			return err
		}
		if count >= len(expected) {
			return schemaError(table, "unexpected column")
		}
		want := expected[count]
		if name != want.name || normalizedColumnType(kind) != want.kind || (nullable == "YES") != want.nullable ||
			!matchingDefault(defaultValue, want.defaultValue, want.kind) || collation.String != want.collation ||
			strings.Contains(extra, "auto_increment") != want.autoIncrement || strings.Contains(extra, "GENERATED") {
			return schemaError(table, "column "+want.name+" has an incompatible definition")
		}
		count++
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if count != len(expected) {
		return schemaError(table, "missing column")
	}
	return nil
}
func validateIndexes(ctx context.Context, db schemaQueryer, table string, expected map[string]indexContract) error {
	rows, err := db.QueryContext(ctx, "SELECT INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,SUB_PART,INDEX_TYPE,IS_VISIBLE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY INDEX_NAME,SEQ_IN_INDEX", table)
	if err != nil {
		return err
	}
	defer rows.Close()
	actual := map[string]indexContract{}
	for rows.Next() {
		var name, kind, visible string
		var nonUnique, ordinal int
		var column sql.NullString
		var prefix sql.NullInt64
		if err = rows.Scan(&name, &nonUnique, &ordinal, &column, &prefix, &kind, &visible); err != nil {
			return err
		}
		if _, required := expected[name]; !required {
			continue
		}
		if !column.Valid || prefix.Valid || kind != "BTREE" || visible != "YES" {
			return schemaError(table, "index "+name+" must be visible, complete and BTREE")
		}
		entry := actual[name]
		if ordinal != len(entry.columns)+1 {
			return schemaError(table, "index "+name+" column order is invalid")
		}
		entry.unique = nonUnique == 0
		entry.columns = append(entry.columns, column.String)
		actual[name] = entry
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for name, want := range expected {
		got, ok := actual[name]
		if !ok || got.unique != want.unique || !slices.Equal(got.columns, want.columns) {
			return schemaError(table, "index "+name+" is incompatible")
		}
	}
	return nil
}
