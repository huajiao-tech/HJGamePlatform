package platform

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-sql-driver/mysql"
)

// Uses only a job-owned loopback schema; does not require a game Worker or shared DB.
func TestControlSQLApplicationGamePhysicalIDPreservesGrantIdentity(t *testing.T) {
	db := controlDB(t)
	ctx := context.Background()
	store := &Store{DB: db, Now: time.Now}
	migration, err := os.ReadFile("../../migrations/20261027-platform-control-create.sql")
	if err != nil {
		t.Fatal(err)
	}
	// Execute the checked-in migration, not a separately maintained test DDL.
	for _, statement := range splitDDL(string(migration)) {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	// The historical create migration remains immutable. New servers also
	// require the reviewed room-context upgrade before schema validation.
	execReviewed(t, db, "07-room-initialization-context.sql")
	if err := store.Validate(ctx); err != nil {
		t.Fatal(err)
	}
	for _, grant := range []struct{ app, game, platform string }{
		{"10000001", "1001", "android"}, {"10000002", "1001", "android"},
		{"10000001", "1001", "ios"}, {"10000001", "1002", "android"},
	} {
		if _, err := db.Exec("INSERT INTO gp_application_games(app_id,mg_id,platform,enabled,min_sdk_version,updated_by) VALUES(?,?,?,1,'0.3.0','schema-test')", grant.app, grant.game, grant.platform); err != nil {
			t.Fatal(err)
		}
	}
	_, err = db.Exec("INSERT INTO gp_application_games(id,app_id,mg_id,platform) VALUES(999,'10000001',1001,'android')")
	var duplicate *mysql.MySQLError
	if !errors.As(err, &duplicate) || duplicate.Number != 1062 {
		t.Fatalf("physical id bypassed grant identity: %v", err)
	}
	grants, err := applicationGames(ctx, db, "10000001", false)
	if err != nil || len(grants) != 3 {
		t.Fatalf("business-key lookup changed: %v, %v", grants, err)
	}
	// Repeated creation must preserve every grant and its already-assigned physical id.
	var before string
	query := "SELECT GROUP_CONCAT(CONCAT(id,':',app_id,':',mg_id,':',platform) ORDER BY id) FROM gp_application_games"
	if err := db.QueryRow(query).Scan(&before); err != nil {
		t.Fatal(err)
	}
	for _, statement := range splitDDL(string(migration)) {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	execReviewed(t, db, "07-room-initialization-context.sql")
	var after string
	if err := db.QueryRow(query).Scan(&after); err != nil || before != after {
		t.Fatalf("repeat migration changed grants: %v", err)
	}
	if err := store.Validate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("ALTER TABLE gp_application_games DROP INDEX uniq_application_game_platform"); err != nil {
		t.Fatal(err)
	}
	if err := store.Validate(ctx); err == nil {
		t.Fatal("physical primary key alone granted schema readiness")
	}
}

func splitDDL(source string) []string {
	var lines, result []string
	for _, line := range strings.Split(source, "\n") {
		if !strings.HasPrefix(strings.TrimSpace(line), "--") {
			lines = append(lines, line)
		}
	}
	for _, statement := range strings.Split(strings.Join(lines, "\n"), ";") {
		if statement = strings.TrimSpace(statement); statement != "" {
			result = append(result, statement)
		}
	}
	return result
}
