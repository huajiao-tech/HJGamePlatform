package room

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

const archiveColumns = "room_id,operation_id,user_id,actor_type,kind,match_id,revision_before,revision_after,receipt_version,request_hash,request_body,response_body,created_ms"

// The match-first index excludes empty match IDs from the group scan.
// Aggregation materializes one row per match before the room document is read.
const archiveCandidateSQL = `SELECT old.room_id,old.match_id FROM (
	SELECT match_id,room_id,MAX(created_ms) AS newest_ms
	FROM billiards_operations FORCE INDEX (idx_operation_archive_match)
	WHERE match_id <> ''
	GROUP BY match_id,room_id
	HAVING newest_ms <= ?
) AS old
JOIN billiards_rooms r ON r.room_id=old.room_id
WHERE old.match_id <> CAST(JSON_UNQUOTE(JSON_EXTRACT(CONVERT(r.document USING utf8mb4),'$.matchId')) AS BINARY)
ORDER BY old.newest_ms LIMIT 1`

type archiveRow struct {
	roomID, operationID     string
	userID, kind, matchID   string
	actorType               string
	before, after           uint64
	version                 int
	hash, request, response []byte
	created                 int64
}

func scanArchiveRow(row *sql.Row) (archiveRow, error) {
	var record archiveRow
	err := row.Scan(&record.roomID, &record.operationID, &record.userID, &record.actorType,
		&record.kind, &record.matchID, &record.before, &record.after, &record.version,
		&record.hash, &record.request, &record.response, &record.created)
	if err == nil && (len(record.hash) != 32 || len(record.request) == 0 || len(record.response) == 0 || !json.Valid(record.request) || record.version == 2 && !json.Valid(record.response)) {
		err = errors.New("invalid stored archive payload")
	}
	if err == nil {
		hash := sha256.Sum256(record.request)
		if !bytes.Equal(record.hash, hash[:]) {
			err = errors.New("invalid stored archive request hash")
		}
	}
	return record, err
}

func (r archiveRow) equal(other archiveRow) bool {
	return r.roomID == other.roomID && r.operationID == other.operationID && r.userID == other.userID &&
		r.actorType == other.actorType && r.kind == other.kind && r.matchID == other.matchID &&
		r.before == other.before && r.after == other.after && r.version == other.version &&
		bytes.Equal(r.hash, other.hash) && bytes.Equal(r.request, other.request) &&
		bytes.Equal(r.response, other.response) && r.created == other.created
}

// ArchiveBatch moves at most 100 receipts from one completed, noncurrent match.
// The room lock is the same fence used by command commits and room lifecycle writes.
// Invalid empty match IDs are excluded; archival never invents missing metadata.
func (s *Service) ArchiveBatch(ctx context.Context, grace time.Duration) (int, error) {
	if grace <= 0 {
		return 0, ErrInvalid
	}
	cutoff := s.clock().Add(-grace).UnixMilli()
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	var roomID, matchID string
	// A match is eligible only after its newest receipt passes the grace period.
	// The locked document below remains the final fence against concurrent work.
	err := s.db.QueryRowContext(ctx, archiveCandidateSQL, cutoff).Scan(&roomID, &matchID)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return s.archiveMatchBatch(ctx, roomID, matchID, cutoff)
}

func (s *Service) archiveMatchBatch(ctx context.Context, roomID, matchID string, cutoff int64) (int, error) {
	tx, err := begin(ctx, s.db)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	current, err := load(ctx, tx, roomID)
	if err != nil {
		return 0, err
	}
	if current.MatchID == matchID {
		return 0, nil
	}
	var newest sql.NullInt64
	if err = tx.QueryRowContext(ctx, "SELECT MAX(created_ms) FROM billiards_operations WHERE room_id=? AND match_id=?", roomID, matchID).Scan(&newest); err != nil {
		return 0, err
	}
	if !newest.Valid || newest.Int64 > cutoff {
		return 0, nil
	}
	rows, err := tx.QueryContext(ctx, "SELECT operation_id FROM billiards_operations WHERE room_id=? AND match_id=? ORDER BY created_ms,operation_id LIMIT 100", roomID, matchID)
	if err != nil {
		return 0, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return 0, err
	}
	for _, id := range ids {
		hot, readErr := scanArchiveRow(tx.QueryRowContext(ctx, "SELECT "+archiveColumns+" FROM billiards_operations WHERE room_id=? AND operation_id=?", roomID, id))
		if readErr != nil {
			return 0, readErr
		}
		_, copyErr := tx.ExecContext(ctx, "INSERT INTO billiards_operations_archive("+archiveColumns+") SELECT "+archiveColumns+" FROM billiards_operations WHERE room_id=? AND operation_id=? ON DUPLICATE KEY UPDATE billiards_operations_archive.operation_id=billiards_operations_archive.operation_id", roomID, id)
		if copyErr != nil {
			return 0, copyErr
		}
		stored, verifyErr := scanArchiveRow(tx.QueryRowContext(ctx, "SELECT "+archiveColumns+" FROM billiards_operations_archive WHERE room_id=? AND operation_id=?", roomID, id))
		if verifyErr != nil {
			return 0, verifyErr
		}
		if !hot.equal(stored) {
			return 0, fmt.Errorf("archive verification failed for room %s operation %s", roomID, id)
		}
		result, deleteErr := tx.ExecContext(ctx, "DELETE FROM billiards_operations WHERE room_id=? AND operation_id=? AND match_id=?", roomID, id, matchID)
		if deleteErr != nil {
			return 0, deleteErr
		}
		count, countErr := result.RowsAffected()
		if countErr != nil || count != 1 {
			return 0, fmt.Errorf("archive delete count for %s: %d, %v", id, count, countErr)
		}
	}
	if err = tx.Commit(); err != nil {
		return 0, err
	}
	return len(ids), nil
}
