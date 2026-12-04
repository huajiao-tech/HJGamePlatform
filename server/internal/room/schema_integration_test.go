package room

import (
	"context"
	"crypto/sha256"
	"strings"
	"testing"
)

func TestFinalSchemaAllowsAdditionalIndexes(t *testing.T) {
	h := setup(t)
	ctx := context.Background()
	for _, tc := range []struct{ add, drop string }{
		{"ALTER TABLE billiards_operations ADD INDEX idx_created_ms(created_ms)", "ALTER TABLE billiards_operations DROP INDEX idx_created_ms"},
		{"ALTER TABLE billiards_operations_archive ADD INDEX idx_created_ms(created_ms)", "ALTER TABLE billiards_operations_archive DROP INDEX idx_created_ms"},
		{"ALTER TABLE billiards_operations ADD INDEX idx_actor_prefix(actor_type(4))", "ALTER TABLE billiards_operations DROP INDEX idx_actor_prefix"},
		{"ALTER TABLE billiards_operations ADD INDEX idx_created_expr ((created_ms + 1))", "ALTER TABLE billiards_operations DROP INDEX idx_created_expr"},
	} {
		if _, err := h.db.ExecContext(ctx, tc.add); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := h.db.ExecContext(context.Background(), tc.drop); err != nil {
				t.Error(err)
			}
		})
	}
	if err := ValidateSchema(ctx, h.db); err != nil {
		t.Fatal("additional indexes rejected:", err)
	}
	if err := Migrate(ctx, h.db); err != nil {
		t.Fatal("existing schema with additional indexes rejected:", err)
	}
}

func TestFinalSchemaRejectsDriftWithoutRepair(t *testing.T) {
	h := setup(t)
	ctx := context.Background()
	for _, tc := range []struct{ name, change, restore string }{
		{"receipt default", "ALTER TABLE billiards_operations ALTER receipt_version SET DEFAULT 1", "ALTER TABLE billiards_operations ALTER receipt_version SET DEFAULT 2"},
		{"nullable actor", "ALTER TABLE billiards_operations_archive MODIFY user_id VARBINARY(128) NULL DEFAULT ''", "ALTER TABLE billiards_operations_archive MODIFY user_id VARBINARY(128) NOT NULL DEFAULT ''"},
		{"missing archive scan", "ALTER TABLE billiards_operations DROP INDEX idx_operation_archive_match", "ALTER TABLE billiards_operations ADD INDEX idx_operation_archive_match(match_id,room_id,created_ms,operation_id)"},
		{"nonunique receipt", "ALTER TABLE billiards_operations DROP INDEX uniq_room_operation, ADD INDEX uniq_room_operation(room_id,operation_id)", "ALTER TABLE billiards_operations DROP INDEX uniq_room_operation, ADD UNIQUE INDEX uniq_room_operation(room_id,operation_id)"},
		{"wrong collation", "ALTER TABLE billiards_rooms DEFAULT COLLATE utf8mb4_bin", "ALTER TABLE billiards_rooms DEFAULT COLLATE utf8mb4_general_ci"},
		{"partial schema", "RENAME TABLE billiards_results TO isolated_hidden_results", "RENAME TABLE isolated_hidden_results TO billiards_results"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := h.db.ExecContext(ctx, tc.change); err != nil {
				t.Fatal(err)
			}
			defer func() {
				if _, err := h.db.ExecContext(ctx, tc.restore); err != nil {
					t.Fatal(err)
				}
			}()
			if ValidateSchema(ctx, h.db) == nil {
				t.Fatal("incompatible schema accepted")
			}
			if Migrate(ctx, h.db) == nil {
				t.Fatal("existing schema was silently repaired")
			}
			if ValidateSchema(ctx, h.db) == nil {
				t.Fatal("migration changed the incompatible schema")
			}
		})
	}
	if err := Migrate(ctx, h.db); err != nil {
		t.Fatal(err)
	}
}

func TestBinaryIdentityAndInvalidNullablePayloads(t *testing.T) {
	h := setup(t)
	ctx := context.Background()
	lower := h.prefix + "-case"
	upper := strings.ToUpper(lower)
	for _, id := range []string{lower, upper} {
		h.create("alice", id)
	}
	var count int
	if err := h.db.QueryRow("SELECT COUNT(*) FROM billiards_rooms WHERE room_id IN (?,?)", lower, upper).Scan(&count); err != nil || count != 2 {
		t.Fatal("case-distinct room IDs collided")
	}
	if _, err := h.db.Exec("INSERT INTO billiards_rooms(room_id) VALUES(?)", lower); err == nil {
		t.Fatal("duplicate business room ID accepted")
	}
	for _, payload := range []any{nil, []byte{}, []byte("null")} {
		t.Run("room payload", func(t *testing.T) {
			var good []byte
			if err := h.db.QueryRow("SELECT document FROM billiards_rooms WHERE room_id=?", lower).Scan(&good); err != nil {
				t.Fatal(err)
			}
			defer h.db.Exec("UPDATE billiards_rooms SET document=? WHERE room_id=?", good, lower)
			if _, err := h.db.Exec("UPDATE billiards_rooms SET document=? WHERE room_id=?", payload, lower); err != nil {
				t.Fatal(err)
			}
			if _, err := h.service.Get(ctx, "alice", lower); err == nil {
				t.Fatal("invalid room payload accepted")
			}
		})
		t.Run("receipt payload", func(t *testing.T) {
			var op string
			var storedHash []byte
			err := h.db.QueryRow("SELECT operation_id,request_hash FROM billiards_operations WHERE room_id=? AND kind='join'", lower).Scan(&op, &storedHash)
			if err != nil || len(storedHash) != 32 {
				t.Fatal("missing join receipt", err)
			}
			var hash [32]byte
			copy(hash[:], storedHash)
			var good []byte
			if err = h.db.QueryRow("SELECT response_body FROM billiards_operations WHERE room_id=? AND operation_id=?", lower, op).Scan(&good); err != nil {
				t.Fatal(err)
			}
			defer h.db.Exec("UPDATE billiards_operations SET response_body=? WHERE room_id=? AND operation_id=?", good, lower, op)
			if _, err = h.db.Exec("UPDATE billiards_operations SET response_body=? WHERE room_id=? AND operation_id=?", payload, lower, op); err != nil {
				t.Fatal(err)
			}
			if response, found, err := findOperation(ctx, h.db, lower, op, "alice", hash); err == nil || !found || response != nil {
				t.Fatal("invalid receipt was acknowledged")
			}
		})
	}
	r, err := h.service.Get(ctx, "alice", lower)
	if err != nil {
		t.Fatal(err)
	}
	var before uint64
	if err = h.db.QueryRow("SELECT revision_before FROM billiards_operations WHERE room_id=?", lower).Scan(&before); err != nil || before != 1 {
		t.Fatal("first join must store the empty room revision")
	}
	tx, err := begin(ctx, h.db)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, match := range []string{r.MatchID, strings.ToUpper(r.MatchID)} {
		if err = recordCancellation(ctx, tx, lower, match, "manual_end", 1); err != nil {
			t.Fatal(err)
		}
	}
	if err = tx.QueryRow("SELECT COUNT(*) FROM billiards_results WHERE room_id=?", lower).Scan(&count); err != nil || count != 2 {
		t.Fatal("multiple case-distinct results must share one room")
	}
	for _, payload := range []any{nil, []byte{}} {
		if _, err = tx.Exec("UPDATE billiards_results SET document=? WHERE match_id=?", payload, r.MatchID); err != nil {
			t.Fatal(err)
		}
		if err = recordCancellation(ctx, tx, lower, r.MatchID, "manual_end", 1); err == nil {
			t.Fatal("missing immutable result accepted")
		}
	}
	// A nullable request body may not be copied and deleted by archival.
	var stored []byte
	op := "new.00000001-0000-4000-8000-000000000001"
	if err = h.db.QueryRow("SELECT request_body FROM billiards_operations WHERE room_id=?", upper).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if _, err = h.db.Exec("UPDATE billiards_operations SET request_body=NULL WHERE room_id=?", upper); err != nil {
		t.Fatal(err)
	}
	if _, err = scanArchiveRow(h.db.QueryRow("SELECT "+archiveColumns+" FROM billiards_operations WHERE room_id=? AND operation_id=?", upper, op)); err == nil {
		t.Fatal("NULL archive payload accepted")
	}
	hash := sha256.Sum256(stored)
	if _, err = h.db.Exec("UPDATE billiards_operations SET request_body=?,request_hash=? WHERE room_id=?", stored, hash[:], upper); err != nil {
		t.Fatal(err)
	}
}
