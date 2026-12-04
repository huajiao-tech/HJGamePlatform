package gomoku

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

var beijing = time.FixedZone("Asia/Shanghai", 8*60*60)

type Growth struct {
	GrowthVersion     uint64 `json:"growthVersion"`
	LifetimeTrophies  int64  `json:"lifetimeTrophies"`
	Rank              string `json:"rank"`
	Level             int    `json:"level"`
	Stars             int    `json:"stars"`
	StarProgress      int64  `json:"starProgress"`
	StarRequired      int    `json:"starRequired"`
	MaxRank           bool   `json:"maxRank"`
	RankConfigVersion int    `json:"rankConfigVersion"`
	BusinessDate      string `json:"businessDate"`
	TodayEarned       int    `json:"todayEarned"`
	DailyLimit        int    `json:"dailyLimit"`
	BucketVersion     uint64 `json:"bucketVersion"`
}

func Rank(trophies int64) *Growth {
	g := &Growth{LifetimeTrophies: trophies, StarRequired: 20, DailyLimit: 120, RankConfigVersion: 1}
	if trophies >= 5400 {
		g.Rank = "九段"
		g.Level = 1
		g.Stars = 3
		g.MaxRank = true
		return g
	}
	ranks := []string{"初段", "二段", "三段", "四段", "五段", "六段", "七段", "八段", "九段"}
	g.Rank = ranks[trophies/600]
	g.Level = 10 - int(trophies%600/60)
	g.Stars = int(trophies % 60 / 20)
	g.StarProgress = trophies % 20
	return g
}

type Settlement struct {
	Status         string `json:"status"`
	SettlementID   string `json:"settlementId,omitempty"`
	MatchID        string `json:"matchId"`
	BaseReward     int    `json:"baseReward"`
	GrantedReward  int    `json:"grantedReward"`
	LimitedReward  int    `json:"limitedReward"`
	Reason         string `json:"reason"`
	BusinessDate   string `json:"businessDate"`
	BeforeTrophies int64  `json:"beforeTrophies"`
	AfterTrophies  int64  `json:"afterTrophies"`
	GrowthVersion  uint64 `json:"growthVersion"`
	RuleVersion    int    `json:"rankConfigVersion"`
}

func BaseReward(result *Result, seat int) int {
	if result.Status != "completed" {
		return 0
	}
	if result.Reason == "board_full_draw" || result.Reason == "captain_end_draw" {
		return 2
	}
	if result.WinnerSeat != nil && *result.WinnerSeat == seat {
		return 3
	}
	if result.Reason == "autoplay_forfeit" {
		return 0
	}
	return 1
}
func (s *Service) Growth(ctx context.Context, user string) (*Growth, error) {
	if !ValidID(user) {
		return nil, ErrInvalid
	}
	key := account(s.Tenant, user)
	if _, err := s.DB.ExecContext(ctx, "INSERT INTO gomoku_growth_accounts(account_key) VALUES(?) ON DUPLICATE KEY UPDATE account_key=account_key", key); err != nil {
		return nil, err
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var trophies int64
	var version uint64
	if err := tx.QueryRowContext(ctx, "SELECT lifetime_trophies,growth_version FROM gomoku_growth_accounts WHERE account_key=?", key).Scan(&trophies, &version); err != nil {
		return nil, err
	}
	if trophies < 0 {
		return nil, errors.New("invalid trophy account")
	}
	g := Rank(trophies)
	g.GrowthVersion = version
	g.BusinessDate = s.Now().In(beijing).Format("2006-01-02")
	err = tx.QueryRowContext(ctx, "SELECT earned,bucket_version FROM gomoku_daily_trophies WHERE account_key=? AND business_date=?", key, g.BusinessDate).Scan(&g.TodayEarned, &g.BucketVersion)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	return g, tx.Commit()
}
func (s *Service) Settlement(ctx context.Context, user, match string) (*Settlement, error) {
	if _, err := s.Result(ctx, user, match); err != nil {
		return nil, err
	}
	var data []byte
	err := s.DB.QueryRowContext(ctx, "SELECT document FROM gomoku_settlements WHERE match_id=? AND account_key=?", match, account(s.Tenant, user)).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return &Settlement{MatchID: match, Status: "pending"}, nil
	}
	if err != nil {
		return nil, err
	}
	var result Settlement
	if json.Unmarshal(data, &result) != nil {
		return nil, errors.New("invalid settlement")
	}
	return &result, nil
}

// RecentSettlements is account-private and independent of current membership.
// Re-entering or being kicked cannot lose the ability to query an old reward.
func (s *Service) RecentSettlements(ctx context.Context, user string) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT j.match_id FROM gomoku_settlement_jobs j JOIN gomoku_results r ON r.match_id=j.match_id WHERE j.account_key=? AND j.displayed_ms=0 ORDER BY r.created_ms,j.match_id LIMIT 50", account(s.Tenant, user))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// Presentation acknowledgment never updates money and cannot hide a pending job.
func (s *Service) SettlementSeen(ctx context.Context, user, match string) error {
	if _, err := s.Result(ctx, user, match); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, "UPDATE gomoku_settlement_jobs SET displayed_ms=? WHERE match_id=? AND account_key=? AND status='settled' AND displayed_ms=0", s.Now().UnixMilli(), match, account(s.Tenant, user))
	return err
}

// SettleNext atomically owns one durable job. Account locking serializes every
// room/device using that account; zero rewards receive the same durable proof.
func (s *Service) SettleNext(ctx context.Context) (settled bool, retErr error) {
	var match, key string
	tx, err := s.begin(ctx)
	if err != nil {
		return false, err
	}
	defer func() {
		_ = tx.Rollback()
		if retErr != nil && match != "" && key != "" {
			// A failed/poisoned job must not starve every later account. This
			// changes scheduling only, after the reward transaction has rolled back.
			retryCtx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			_, _ = s.DB.ExecContext(retryCtx, "UPDATE gomoku_settlement_jobs SET retry_at_ms=? WHERE match_id=? AND account_key=? AND status='pending'", s.Now().UnixMilli()+5000, match, key)
		}
	}()
	var seat int
	err = tx.QueryRowContext(ctx, "SELECT match_id,account_key,seat FROM gomoku_settlement_jobs WHERE status='pending' AND retry_at_ms<=? ORDER BY retry_at_ms,match_id LIMIT 1 FOR UPDATE SKIP LOCKED", s.Now().UnixMilli()).Scan(&match, &key, &seat)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	var existing int
	err = tx.QueryRowContext(ctx, "SELECT 1 FROM gomoku_settlements WHERE match_id=? AND account_key=?", match, key).Scan(&existing)
	if errors.Is(err, sql.ErrNoRows) {
		var data []byte
		if err = tx.QueryRowContext(ctx, "SELECT document FROM gomoku_results WHERE match_id=?", match).Scan(&data); err != nil {
			return false, err
		}
		var result Result
		if json.Unmarshal(data, &result) != nil || result.Status != "completed" || result.GrowthRuleVersion != 1 || seat < 0 || seat > 1 || account(s.Tenant, result.Participants[seat].UserID) != key {
			return false, errors.New("invalid settlement source")
		}
		if _, err = tx.ExecContext(ctx, "INSERT INTO gomoku_growth_accounts(account_key) VALUES(?) ON DUPLICATE KEY UPDATE account_key=account_key", key); err != nil {
			return false, err
		}
		var before int64
		var version uint64
		if err = tx.QueryRowContext(ctx, "SELECT lifetime_trophies,growth_version FROM gomoku_growth_accounts WHERE account_key=? FOR UPDATE", key).Scan(&before, &version); err != nil {
			return false, err
		}
		day := time.UnixMilli(result.EndedAtMS).In(beijing).Format("2006-01-02")
		if _, err = tx.ExecContext(ctx, "INSERT INTO gomoku_daily_trophies(account_key,business_date) VALUES(?,?) ON DUPLICATE KEY UPDATE account_key=account_key", key, day); err != nil {
			return false, err
		}
		var earned int
		if err = tx.QueryRowContext(ctx, "SELECT earned FROM gomoku_daily_trophies WHERE account_key=? AND business_date=? FOR UPDATE", key, day).Scan(&earned); err != nil {
			return false, err
		}
		if before < 0 || before > 9007199254740000 || earned < 0 || earned > 120 {
			return false, errors.New("invalid growth counters")
		}
		base := BaseReward(&result, seat)
		grant := base
		if grant > 120-earned {
			grant = 120 - earned
		}
		version++
		settlement := Settlement{Status: "settled", SettlementID: ID("st-"), MatchID: match, BaseReward: base, GrantedReward: grant, LimitedReward: base - grant, Reason: result.Reason, BusinessDate: day, BeforeTrophies: before, AfterTrophies: before + int64(grant), GrowthVersion: version, RuleVersion: 1}
		data, _ = json.Marshal(settlement)
		if _, err = tx.ExecContext(ctx, "INSERT INTO gomoku_settlements(match_id,account_key,document,created_ms) VALUES(?,?,?,?)", match, key, data, s.Now().UnixMilli()); err != nil {
			return false, err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE gomoku_growth_accounts SET lifetime_trophies=?,growth_version=? WHERE account_key=?", settlement.AfterTrophies, version, key); err != nil {
			return false, err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE gomoku_daily_trophies SET earned=?,bucket_version=bucket_version+1 WHERE account_key=? AND business_date=?", earned+grant, key, day); err != nil {
			return false, err
		}
	} else if err != nil {
		return false, err
	}
	if _, err = tx.ExecContext(ctx, "UPDATE gomoku_settlement_jobs SET status='settled' WHERE match_id=? AND account_key=?", match, key); err != nil {
		return false, err
	}
	return true, tx.Commit()
}
