package platform

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"regexp"
)

// GameResource is a first-load selection; SHA-256 authorizes the complete ZIP,
// including its manifest. Renewal never reselects this resource.
type GameResource struct {
	URL      string   `json:"url"`
	Size     int64    `json:"size"`
	SHA256   string   `json:"sha256"`
	Platform Platform `json:"platform"`
}

var resourceHash = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (r GameResource) valid() bool {
	u, e := url.Parse(r.URL)
	return e == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == "" && len(r.URL) <= 2048 && r.Size > 0 && r.Size <= 64*1024*1024 && resourceHash.MatchString(r.SHA256) && usesSDKDelivery(r.Platform)
}

// ApplicationGame is the only source of business game authorization.
type ApplicationGame struct {
	AppID, GameID        string
	Platform             Platform
	Enabled              bool
	MinSDKVersion        string
	Resource             GameResource
	Revision             uint64
	CreatedMS, UpdatedMS int64
	UpdatedBy            string
}

func (g ApplicationGame) accepts(v string) bool {
	current, ok := sdkOrdinal(v)
	minimum, valid := sdkOrdinal(g.MinSDKVersion)
	return g.Enabled && ok && valid && current >= minimum
}
func (g ApplicationGame) metadataValid() bool {
	return validAssignedAppID(g.AppID) && ValidGame(g.GameID) && usesSDKDelivery(g.Platform) && directSDK(g.MinSDKVersion) && ValidOpaque(g.UpdatedBy, 128)
}
func (g ApplicationGame) valid() bool {
	return g.metadataValid() && g.Resource.Platform == g.Platform && g.Resource.valid()
}

func applicationGames(ctx context.Context, q rowQuery, app string, lock bool) ([]ApplicationGame, error) {
	query := "SELECT app_id,mg_id,platform,enabled,min_sdk_version,revision,created_ms,updated_ms,updated_by FROM gp_application_games WHERE app_id=? ORDER BY mg_id,platform"
	if lock {
		query += " FOR SHARE"
	}
	rows, e := q.QueryContext(ctx, query, app)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	result := []ApplicationGame{}
	for rows.Next() {
		var g ApplicationGame
		if e = rows.Scan(&g.AppID, &g.GameID, &g.Platform, &g.Enabled, &g.MinSDKVersion, &g.Revision, &g.CreatedMS, &g.UpdatedMS, &g.UpdatedBy); e != nil {
			return nil, e
		}
		g.Resource.Platform = g.Platform
		if !validAssignedAppID(g.AppID) || !ValidGame(g.GameID) || !usesSDKDelivery(g.Platform) || !directSDK(g.MinSDKVersion) || g.Revision == 0 {
			return nil, Upstream
		}
		result = append(result, g)
	}
	return result, rows.Err()
}

// PutApplicationGame serializes new grants with publication on gp_games(mg_id).
// New grants inherit the current game/platform ZIP, even when disabled.
// Historical gp_applications.document.games is never modified by this operation.
func (s *Store) PutApplicationGame(ctx context.Context, g ApplicationGame) (ApplicationGame, error) {
	if !g.metadataValid() {
		return g, Invalid
	}
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return g, e
	}
	defer tx.Rollback()
	var raw []byte
	if e = tx.QueryRowContext(ctx, "SELECT document FROM gp_games WHERE mg_id=? FOR UPDATE", g.GameID).Scan(&raw); e != nil {
		return g, GameDenied
	}
	var registered RegisteredGame
	if Decode(raw, &registered) != nil || !registered.valid() || !registered.supports(g.Platform) {
		return g, GameDenied
	}
	var app string
	if e = tx.QueryRowContext(ctx, "SELECT app_id FROM gp_applications WHERE app_id=? LIMIT 1", g.AppID).Scan(&app); e != nil {
		return g, AppDisabled
	}
	var rev uint64
	e = tx.QueryRowContext(ctx, "SELECT revision FROM gp_application_games WHERE app_id=? AND mg_id=? AND platform=? FOR UPDATE", g.AppID, g.GameID, g.Platform).Scan(&rev)
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		return g, e
	}
	if rev != g.Revision {
		return g, Conflict
	}
	var current GameResource
	current.Platform = g.Platform
	e = tx.QueryRowContext(ctx, "SELECT resource_url,resource_size,resource_sha256 FROM gp_application_games WHERE mg_id=? AND platform=? LIMIT 1 FOR UPDATE", g.GameID, g.Platform).Scan(&current.URL, &current.Size, &current.SHA256)
	if e == nil {
		if !current.valid() {
			return g, Upstream
		}
		g.Resource = current
	} else if !errors.Is(e, sql.ErrNoRows) {
		return g, e
	}
	if !g.valid() {
		return g, Invalid
	}
	now := s.Now().UnixMilli()
	g.Revision++
	g.UpdatedMS = now
	if rev == 0 {
		g.CreatedMS = now
		_, e = tx.ExecContext(ctx, "INSERT INTO gp_application_games(app_id,mg_id,platform,enabled,min_sdk_version,resource_url,resource_size,resource_sha256,revision,created_ms,updated_ms,updated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", g.AppID, g.GameID, g.Platform, g.Enabled, g.MinSDKVersion, g.Resource.URL, g.Resource.Size, g.Resource.SHA256, g.Revision, now, now, g.UpdatedBy)
	} else {
		_, e = tx.ExecContext(ctx, "UPDATE gp_application_games SET enabled=?,min_sdk_version=?,revision=?,updated_ms=?,updated_by=? WHERE app_id=? AND mg_id=? AND platform=?", g.Enabled, g.MinSDKVersion, g.Revision, now, g.UpdatedBy, g.AppID, g.GameID, g.Platform)
	}
	if e != nil {
		return g, e
	}
	return g, s.commitAuthorization(tx)
}

// PublishGameResource updates all applications atomically. The shared game lock
// prevents a concurrent grant from installing an older or divergent resource.
func (s *Store) PublishGameResource(ctx context.Context, game string, r GameResource, actor string) error {
	if !ValidGame(game) || !r.valid() || !ValidOpaque(actor, 128) {
		return Invalid
	}
	tx, e := s.DB.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var id string
	if e = tx.QueryRowContext(ctx, "SELECT mg_id FROM gp_games WHERE mg_id=? FOR UPDATE", game).Scan(&id); e != nil {
		return GameDenied
	}
	result, e := tx.ExecContext(ctx, "UPDATE gp_application_games SET resource_url=?,resource_size=?,resource_sha256=?,revision=revision+1,updated_ms=?,updated_by=? WHERE mg_id=? AND platform=?", r.URL, r.Size, r.SHA256, s.Now().UnixMilli(), actor, game, r.Platform)
	if e != nil {
		return e
	}
	n, e := result.RowsAffected()
	if e != nil {
		return e
	}
	if n == 0 {
		return GameDenied
	}
	return tx.Commit()
}

// Resource metadata is selected only on first load, never on credential renewal.
func (s *Store) gameResource(ctx context.Context, app, game string, p Platform) (GameResource, error) {
	r := GameResource{Platform: p}
	e := s.DB.QueryRowContext(ctx, "SELECT resource_url,resource_size,resource_sha256 FROM gp_application_games WHERE app_id=? AND mg_id=? AND platform=? AND enabled=1", app, game, p).Scan(&r.URL, &r.Size, &r.SHA256)
	if errors.Is(e, sql.ErrNoRows) {
		return r, GameDenied
	}
	if e != nil {
		return r, e
	}
	if !r.valid() {
		return r, Upstream
	}
	return r, nil
}
