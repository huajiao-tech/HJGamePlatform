package testutil

import (
	"context"
	"database/sql"
	"strings"
	"time"
)

// CleanupRooms removes only one fixture's IDs after all its processes stop.
// LoadConfig has already refused shared targets before the connection is opened.
func CleanupRooms(db *sql.DB, prefix string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, table := range []string{"billiards_operations_archive", "billiards_operations", "billiards_results", "billiards_rooms"} {
		if _, err := db.ExecContext(ctx, "DELETE FROM "+table+" WHERE LEFT(room_id,?) IN (?,?)", len(prefix), prefix, strings.ToUpper(prefix)); err != nil {
			return err
		}
	}
	return nil
}
