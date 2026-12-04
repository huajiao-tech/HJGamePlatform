package main

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"billiards.local/server/internal/gomoku"
	"billiards.local/server/internal/platform"
	"billiards.local/server/internal/room"
	watermelongame "billiards.local/server/internal/watermelon/game"
)

func initializeStandaloneSchema(ctx context.Context, db *sql.DB, control *platform.Store, actor string) error {
	// Serialize explicit initialization of the same database across processes.
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	var locked int
	const lockName = "CONCAT('game-platform-init-', LEFT(SHA2(DATABASE(), 256), 32))"
	if err = conn.QueryRowContext(ctx, "SELECT GET_LOCK("+lockName+", 5)").Scan(&locked); err != nil || locked != 1 {
		return errors.New("standalone schema initialization lock unavailable")
	}
	defer conn.ExecContext(context.Background(), "SELECT RELEASE_LOCK("+lockName+")")

	var count int
	if err = conn.QueryRowContext(ctx, "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()").Scan(&count); err != nil {
		return err
	}
	if count != 0 && (control.Validate(ctx) != nil || room.ValidateSchema(ctx, db) != nil ||
		gomoku.ValidateSchema(ctx, db) != nil || watermelongame.CheckClientSchema(ctx, db) != nil) {
		return errors.New("use an empty dedicated database; partial or unrelated schemas are left intact")
	}
	if count != 0 {
		return nil
	}
	var collation string
	if err = conn.QueryRowContext(ctx, "SELECT @@collation_database").Scan(&collation); err != nil || collation != "utf8mb4_general_ci" {
		return errors.New("standalone database requires utf8mb4_general_ci")
	}
	if err = room.Migrate(ctx, db); err != nil {
		return err
	}
	if err = gomoku.Bootstrap(ctx, db); err != nil {
		return err
	}
	for statement := range strings.SplitSeq(watermelongame.ClientSchema(), ";") {
		if strings.TrimSpace(statement) != "" {
			if _, err = conn.ExecContext(ctx, statement); err != nil {
				return err
			}
		}
	}
	if err = watermelongame.CheckClientSchema(ctx, db); err != nil {
		return err
	}
	return control.Migrate(ctx, control.Environment, control.ReleaseID, actor)
}
