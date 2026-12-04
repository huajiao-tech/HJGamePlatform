package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"os"
	"strings"
	"testing"

	"billiards.local/server/internal/watermelon/game"
)

func testOperationSchemaMigration(t *testing.T, db *sql.DB) {
	t.Helper()
	ctx := context.Background()
	var database string
	if err := db.QueryRowContext(ctx, "SELECT DATABASE()").Scan(&database); err != nil || !game.LocalDatabase(database) {
		t.Fatal("migration fixture requires the owned watermelon database", err)
	}
	// Replace only the empty ledger in the freshly bootstrapped owned fixture
	// with the previous installed shape, then migrate real committed receipts.
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM watermelon_operations").Scan(&count); err != nil || count != 0 {
		t.Fatal("migration fixture requires an empty ledger", err)
	}
	if _, err := db.Exec("DROP TABLE watermelon_operations"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE watermelon_operations (
 user_id VARBINARY(80) NOT NULL, operation_id VARBINARY(80) NOT NULL,
 request_hash BINARY(32) NOT NULL, receipt BLOB NOT NULL,
 PRIMARY KEY (user_id, operation_id)) ENGINE=InnoDB`); err != nil {
		t.Fatal(err)
	}
	hash, receipt := bytes.Repeat([]byte{7}, 32), []byte(`{"operationId":"legacy","revision":17}`)
	insert := "INSERT INTO watermelon_operations(user_id,operation_id,request_hash,receipt) VALUES(?,?,?,?)"
	if _, err := db.Exec(insert, "migration-alice", "legacy", hash, receipt); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../../../db/game-control/09-watermelon-operation-primary-key.sql")
	if err != nil {
		t.Fatal(err)
	}
	conn, err := db.Conn(ctx) // PREPARE and user variables must share a connection.
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	for range 2 {
		for _, statement := range strings.Split(string(raw), ";") {
			if strings.TrimSpace(statement) != "" {
				if _, err := conn.ExecContext(ctx, statement); err != nil {
					t.Fatal(err)
				}
			}
		}
		if err := game.CheckSchema(ctx, db); err != nil {
			t.Fatal(err)
		}
		var id uint64
		var gotHash, gotReceipt []byte
		if err := db.QueryRow("SELECT id,request_hash,receipt FROM watermelon_operations WHERE user_id=? AND operation_id=?", "migration-alice", "legacy").Scan(&id, &gotHash, &gotReceipt); err != nil || id == 0 || !bytes.Equal(gotHash, hash) || !bytes.Equal(gotReceipt, receipt) {
			t.Fatal("migration changed a committed receipt", err)
		}
	}
	if _, err := db.Exec(insert, "migration-alice", "legacy", hash, receipt); err == nil {
		t.Fatal("migration lost the player/operation uniqueness")
	}
	if _, err := db.Exec(insert, "migration-bob", "legacy", hash, receipt); err != nil {
		t.Fatal("operation IDs must remain independent across players", err)
	}
	if _, err := db.Exec("DELETE FROM watermelon_operations WHERE user_id IN (?,?)", "migration-alice", "migration-bob"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("ALTER TABLE watermelon_operations MODIFY id BIGINT UNSIGNED NOT NULL"); err != nil {
		t.Fatal(err)
	}
	if err := game.CheckSchema(ctx, db); err == nil {
		t.Fatal("a ledger without automatic row IDs must fail startup validation")
	}
	if _, err := db.Exec("ALTER TABLE watermelon_operations MODIFY id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT"); err != nil {
		t.Fatal(err)
	}
	if err := game.CheckSchema(ctx, db); err != nil {
		t.Fatal(err)
	}
}
