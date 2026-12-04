package platform

import (
	"context"
	"database/sql"
	"errors"
	"reflect"
)

type RegisteredGame struct {
	Game
	Key           string `json:"game_key"`
	ContentGameID string `json:"content_game_id"`
	Enabled       bool   `json:"enabled"`
	Revision      uint64 `json:"revision"`
}

func (g RegisteredGame) valid() bool {
	return g.Game.Resource == nil && ValidGame(g.ID) && safeID.MatchString(g.Key) && len(g.Key) <= 64 && safeID.MatchString(g.Module) && len(g.Module) <= 64 && safeID.MatchString(g.ModuleVersion) && safeID.MatchString(g.ContentGameID) && ValidOpaque(g.Name, 200) && len(g.Platforms) > 0
}
func (s *Store) Game(ctx context.Context, id string) (RegisteredGame, error) {
	var g RegisteredGame
	var raw []byte
	if !ValidGame(id) {
		return g, Invalid
	}
	e := s.DB.QueryRowContext(ctx, "SELECT document FROM gp_games WHERE mg_id=?", id).Scan(&raw)
	if errors.Is(e, sql.ErrNoRows) {
		return g, GameDenied
	}
	if e != nil {
		return g, e
	}
	if !storedBytes(raw, catalogStorageLimit, false) || Decode(raw, &g) != nil || g.ID != id || !g.valid() {
		return g, Upstream
	}
	return g, nil
}
func (s *Store) Games(ctx context.Context) ([]RegisteredGame, error) {
	rows, e := s.DB.QueryContext(ctx, "SELECT document FROM gp_games ORDER BY mg_id")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	result := []RegisteredGame{}
	for rows.Next() {
		var raw []byte
		var g RegisteredGame
		if e = rows.Scan(&raw); e != nil {
			return nil, e
		}
		if !storedBytes(raw, catalogStorageLimit, false) || Decode(raw, &g) != nil || !g.valid() {
			return nil, Upstream
		}
		result = append(result, g)
	}
	return result, rows.Err()
}
func (s *Store) RegisterGame(ctx context.Context, g RegisteredGame) (RegisteredGame, error) {
	if !g.valid() {
		return g, Invalid
	}
	g.Revision = 1
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return g, e
	}
	defer tx.Rollback()
	var raw []byte
	e = tx.QueryRowContext(ctx, "SELECT document FROM gp_games WHERE mg_id=? OR game_key=? FOR UPDATE", g.ID, g.Key).Scan(&raw)
	if e == nil {
		var old RegisteredGame
		if !storedBytes(raw, catalogStorageLimit, false) || Decode(raw, &old) != nil {
			return g, Upstream
		}
		// Registration retries compare the binding, not a server-assigned
		// revision which may have advanced through an explicit update.
		g.Revision = old.Revision
		if !reflect.DeepEqual(g, old) {
			return g, Conflict
		}
		return old, tx.Commit()
	}
	if !errors.Is(e, sql.ErrNoRows) {
		return g, e
	}
	raw, e = marshalStored(g, catalogStorageLimit)
	if e != nil {
		return g, e
	}
	if _, e = tx.ExecContext(ctx, "INSERT INTO gp_games(mg_id,game_key,document) VALUES(?,?,?)", g.ID, g.Key, raw); e != nil {
		return g, Conflict
	}
	return g, tx.Commit()
}

func (s *Store) UpdateGame(ctx context.Context, g RegisteredGame) (RegisteredGame, error) {
	if !g.valid() {
		return g, Invalid
	}
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return g, e
	}
	defer tx.Rollback()
	var raw []byte
	if e = tx.QueryRowContext(ctx, "SELECT document FROM gp_games WHERE mg_id=? FOR UPDATE", g.ID).Scan(&raw); e != nil {
		return g, e
	}
	var old RegisteredGame
	if !storedBytes(raw, catalogStorageLimit, false) || Decode(raw, &old) != nil {
		return g, Upstream
	}
	if old.Revision != g.Revision {
		return g, Conflict
	}
	if old.Key != g.Key {
		return g, Invalid
	}
	if old.Module != g.Module || old.ContentGameID != g.ContentGameID || old.ModuleVersion != g.ModuleVersion {
		var open int
		if e = tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM gp_rooms WHERE mg_id=? AND state='open'", g.ID).Scan(&open); e != nil {
			return g, e
		}
		if open != 0 {
			return g, Conflict
		}
	}
	g.Revision++
	raw, e = marshalStored(g, catalogStorageLimit)
	if e != nil {
		return g, e
	}
	if _, e = tx.ExecContext(ctx, "UPDATE gp_games SET document=? WHERE mg_id=?", raw, g.ID); e != nil {
		return g, e
	}
	return g, s.commitAuthorization(tx)
}

func (s *Service) game(ctx context.Context, id string) (RegisteredGame, error) {
	g, e := s.Store.Game(ctx, id)
	if e != nil {
		return g, e
	}
	module := s.Modules[g.Module]
	if !g.Enabled || module == nil {
		return g, GameDenied
	}
	installed := module.Descriptor()
	if installed.Name != g.Module || installed.Version != g.ModuleVersion {
		return g, GameDenied
	}
	platforms := make([]Platform, 0, len(installed.Platforms))
	for _, p := range installed.Platforms {
		platforms = append(platforms, Platform(p))
	}
	g.Platforms = intersect(g.Platforms, platforms)
	g.Capabilities = intersect(g.Capabilities, installed.Capabilities)
	return g, nil
}

func intersect[T comparable](left, right []T) []T {
	result := []T{}
	for _, a := range left {
		for _, b := range right {
			if a == b {
				result = append(result, a)
				break
			}
		}
	}
	return result
}

func (s *Store) gameTx(ctx context.Context, tx *sql.Tx, id string) (RegisteredGame, error) {
	var g RegisteredGame
	var raw []byte
	if e := tx.QueryRowContext(ctx, "SELECT document FROM gp_games WHERE mg_id=? FOR SHARE", id).Scan(&raw); e != nil {
		return g, GameDenied
	}
	if !storedBytes(raw, catalogStorageLimit, false) || Decode(raw, &g) != nil || g.ID != id || !g.valid() {
		return g, Upstream
	}
	return g, nil
}
