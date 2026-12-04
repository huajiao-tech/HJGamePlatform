package game

import (
	"context"
	"database/sql"
	_ "embed"
	"fmt"
	"regexp"
	"strings"
)

// Schema is the reviewed first-install SQL. Startup never performs ALTER.
//
//go:embed schema.sql
var Schema string

// ClientSchema is the fresh-install subset. Legacy fixtures and rollback
// tooling still use Schema, which includes the pre-cutover frame table.
func ClientSchema() string {
	before, _, _ := strings.Cut(Schema, "CREATE TABLE watermelon_presentation_frames")
	return before
}

var localDB = regexp.MustCompile(`^watermelon_(local|test)(_[a-z0-9]+)?$`)

// MySQL renders generated expressions with identifier quotes, charset introducers
// and (on some 8.0 builds) escaped string quotes. Ignore only that formatting.
var generatedExpressionFormat = strings.NewReplacer("`", "", "\\", "", " ", "", "_utf8mb4", "")

const playingExpression = "coalesce((json_unquote(json_extract(convert(documentusingutf8mb4),'$.phase'))='playing'),0)"

func LocalDatabase(name string) bool { return localDB.MatchString(name) }
func Bootstrap(ctx context.Context, db *sql.DB) error {
	return bootstrap(ctx, db, false)
}
func BootstrapClient(ctx context.Context, db *sql.DB) error {
	return bootstrap(ctx, db, true)
}
func bootstrap(ctx context.Context, db *sql.DB, client bool) error {
	var name string
	if err := db.QueryRowContext(ctx, "SELECT DATABASE()").Scan(&name); err != nil {
		return err
	}
	if !LocalDatabase(name) {
		return fail("bootstrap_requires_disposable_database")
	}
	var count int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()").Scan(&count); err != nil {
		return err
	}
	if count != 0 {
		return fail("bootstrap_requires_empty_database")
	}
	schema := Schema
	if client {
		schema = ClientSchema()
	}
	for _, statement := range strings.Split(schema, ";") {
		if strings.TrimSpace(statement) != "" {
			if _, err := db.ExecContext(ctx, statement); err != nil {
				return err
			}
		}
	}
	return checkSchema(ctx, db, client)
}
func CheckSchema(ctx context.Context, db *sql.DB) error       { return checkSchema(ctx, db, false) }
func CheckClientSchema(ctx context.Context, db *sql.DB) error { return checkSchema(ctx, db, true) }
func checkSchema(ctx context.Context, db *sql.DB, client bool) error {
	expected := map[string]string{
		"watermelon_rooms":               "room_id:varbinary(80),code:varbinary(6),revision:bigint unsigned,document:longblob,id:bigint unsigned,is_playing:tinyint",
		"watermelon_players":             "user_id:varbinary(80),room_id:varbinary(80),id:bigint unsigned",
		"watermelon_operations":          "id:bigint unsigned,user_id:varbinary(80),operation_id:varbinary(80),request_hash:binary(32),receipt:blob",
		"watermelon_presentation_frames": "id:bigint unsigned,room_id:varbinary(80),user_id:varbinary(80),frame_sequence:bigint unsigned,document:mediumblob",
		"watermelon_results":             "match_id:varbinary(80),room_id:varbinary(80),document:longblob,id:bigint unsigned",
	}
	if client {
		delete(expected, "watermelon_presentation_frames")
	}
	tableList := "('watermelon_rooms','watermelon_players','watermelon_operations','watermelon_results','watermelon_presentation_frames')"
	if client {
		tableList = "('watermelon_rooms','watermelon_players','watermelon_operations','watermelon_results')"
	}
	var count int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN "+tableList).Scan(&count); err != nil {
		return err
	}
	if count != len(expected) {
		return fail("database_table_set_mismatch")
	}
	indexes := map[string]string{"watermelon_presentation_frames": "PRIMARY:0:id,uniq_room_player_frame:0:room_id,uniq_room_player_frame:0:user_id,uniq_room_player_frame:0:frame_sequence", "watermelon_rooms": "PRIMARY:0:id,idx_room_playing:1:is_playing,idx_room_playing:1:room_id,uniq_room_code:0:code,uniq_room_id:0:room_id", "watermelon_players": "PRIMARY:0:id,idx_player_room:1:room_id,uniq_user_id:0:user_id", "watermelon_operations": "PRIMARY:0:id,uniq_player_operation:0:user_id,uniq_player_operation:0:operation_id", "watermelon_results": "PRIMARY:0:id,idx_result_room:1:room_id,uniq_match_id:0:match_id"}
	businessKeys := map[string]string{"watermelon_rooms": "room_id", "watermelon_players": "user_id", "watermelon_results": "match_id"}
	for table, want := range expected {
		var engine string
		if err := db.QueryRowContext(ctx, "SELECT engine FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name=?", table).Scan(&engine); err != nil {
			return err
		}
		if engine != "InnoDB" {
			return fail("transaction_engine_mismatch")
		}
		rows, err := db.QueryContext(ctx, "SELECT column_name,column_type,is_nullable,extra,column_default,generation_expression FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? ORDER BY ordinal_position", table)
		if err != nil {
			return err
		}
		got := []string{}
		for rows.Next() {
			var name, kind, nullable, extra, expression string
			var defaultValue sql.NullString
			if err = rows.Scan(&name, &kind, &nullable, &extra, &defaultValue, &expression); err != nil {
				rows.Close()
				return err
			}
			generated := table == "watermelon_rooms" && name == "is_playing"
			if generated && (nullable != "YES" || extra != "VIRTUAL GENERATED" || defaultValue.Valid || generatedExpressionFormat.Replace(expression) != playingExpression) {
				rows.Close()
				return fail("playing_expression_schema_mismatch")
			}
			if !generated && nullable != "NO" {
				rows.Close()
				return fail("nullable_schema_mismatch")
			}
			if name == "id" && extra != "auto_increment" {
				rows.Close()
				return fail("sequence_schema_mismatch")
			}
			if name == businessKeys[table] && defaultValue.Valid {
				rows.Close()
				return fail("business_key_default_schema_mismatch")
			}
			got = append(got, name+":"+kind)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
		if strings.Join(got, ",") != want {
			return fmt.Errorf("schema mismatch: %s", table)
		}
		rows, err = db.QueryContext(ctx, "SELECT index_name,non_unique,column_name,sub_part,index_type,collation,is_visible FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name=? ORDER BY BINARY index_name,seq_in_index", table)
		if err != nil {
			return err
		}
		got = nil
		for rows.Next() {
			var name, col, kind, direction, visible string
			var unique int
			var prefix sql.NullInt64
			if err = rows.Scan(&name, &unique, &col, &prefix, &kind, &direction, &visible); err != nil {
				rows.Close()
				return err
			}
			if prefix.Valid {
				rows.Close()
				return fail("index_prefix_schema_mismatch")
			}
			if table == "watermelon_rooms" && name == "idx_room_playing" && (kind != "BTREE" || direction != "A" || visible != "YES") {
				rows.Close()
				return fail("playing_index_schema_mismatch")
			}
			got = append(got, fmt.Sprintf("%s:%d:%s", name, unique, col))
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return err
		}
		if strings.Join(got, ",") != indexes[table] {
			return fmt.Errorf("index mismatch: %s", table)
		}
	}
	return nil
}
