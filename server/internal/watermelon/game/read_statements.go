package game

import (
	"context"
	"database/sql"
)

const (
	listRoomsSQL       = "SELECT r.room_id FROM watermelon_players p JOIN watermelon_rooms r ON r.room_id=p.room_id UNION SELECT room_id FROM watermelon_rooms WHERE is_playing=1 ORDER BY room_id"
	readRoomSQL        = "SELECT document FROM watermelon_rooms WHERE room_id=?"
	readRevisionSQL    = "SELECT revision FROM watermelon_rooms WHERE room_id=?"
	readOperationSQL   = "SELECT request_hash,receipt FROM watermelon_operations WHERE user_id=? AND operation_id=?"
	updateRoomSQL      = "UPDATE watermelon_rooms SET revision=?,document=? WHERE room_id=? AND revision=?"
	readMembersSQL     = "SELECT user_id FROM watermelon_players WHERE room_id=?"
	insertOperationSQL = "INSERT INTO watermelon_operations(user_id,operation_id,request_hash,receipt) VALUES(?,?,?,?)"
)

// Fixed statements live for the SQLStore/DB lifetime and bind values on the
// server. Prepare transaction statements before BeginTx, then bind them to that
// transaction with StmtContext: never request a second pool connection while
// holding a transaction. Connection closure also closes its prepared statements.
func (s *SQLStore) statement(ctx context.Context, query string) (*sql.Stmt, error) {
	s.statementMu.Lock()
	stmt := s.statements[query]
	var err error
	if stmt == nil {
		stmt, err = s.DB.PrepareContext(ctx, query)
		if err == nil {
			if s.statements == nil {
				s.statements = make(map[string]*sql.Stmt, 6)
			}
			s.statements[query] = stmt
		}
	}
	s.statementMu.Unlock()
	if stmt == nil {
		return nil, err
	}
	return stmt, nil
}

func (s *SQLStore) readRow(ctx context.Context, query string, args ...any) (*sql.Row, error) {
	stmt, err := s.statement(ctx, query)
	if err != nil {
		return nil, err
	}
	return stmt.QueryRowContext(ctx, args...), nil
}
