package gomoku

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	store "billiards.local/server/internal/room"
	"github.com/go-sql-driver/mysql"
)

var bootstrapOnce sync.Once
var bootstrapErr error

// Schema mutation tests use a separately granted, invocation-local database.
// They never replace the tables used by gameplay tests or other packages.
func integrationDatabase(t *testing.T, schema bool) *sql.DB {
	t.Helper()
	path := os.Getenv("GOMOKU_TEST_CONFIG")
	if path == "" {
		if os.Getenv("BILLIARDS_CI_DB_PASSWORD") != "" {
			t.Fatal("CI must provide its dedicated gomoku database configuration")
		}
		t.Skip("GOMOKU_TEST_CONFIG must identify the isolated gomoku_dev_ database")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var cfg struct {
		DSN        string `json:"database_dsn"`
		CIInternal bool   `json:"ci_internal"`
	}
	if json.Unmarshal(data, &cfg) != nil || !strings.Contains(cfg.DSN, "/gomoku_dev_") ||
		!(strings.Contains(cfg.DSN, "@tcp(127.0.0.1:") || cfg.CIInternal && os.Getenv("BILLIARDS_CI_DB_PASSWORD") != "" && strings.Contains(cfg.DSN, "@tcp(mysql:3306)/gomoku_dev_ci?")) {
		t.Fatal("refusing nonisolated test database")
	}
	if schema {
		dsn, err := mysql.ParseDSN(cfg.DSN)
		if err != nil || !strings.HasPrefix(dsn.DBName, "gomoku_dev_") {
			t.Fatal("invalid isolated schema database configuration")
		}
		dsn.DBName += "_schema"
		cfg.DSN = dsn.FormatDSN()
	}
	db, err := store.Open(context.Background(), cfg.DSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func integration(t *testing.T) (*Service, *Room, *int64) {
	t.Helper()
	db := integrationDatabase(t, false)
	// Production adds gomoku_* beside existing billiards_* tables. Keep a
	// representative unrelated table in the isolated integration schema so a
	// fresh Bootstrap proves it does not require the whole database to be empty.
	if _, err := db.Exec("CREATE TABLE IF NOT EXISTS billiards_shared_database_probe (id TINYINT PRIMARY KEY) ENGINE=InnoDB"); err != nil {
		t.Fatal(err)
	}
	bootstrapOnce.Do(func() { bootstrapErr = Bootstrap(context.Background(), db) })
	if bootstrapErr != nil {
		t.Fatal(bootstrapErr)
	}
	var coexistenceProbe int
	if err := db.QueryRow("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='billiards_shared_database_probe'").Scan(&coexistenceProbe); err != nil || coexistenceProbe != 1 {
		t.Fatal("gomoku bootstrap changed unrelated tables", err)
	}
	s := NewService(db, "example-tenant")
	now := time.Date(2026, 10, 16, 15, 59, 59, 0, time.UTC).UnixMilli()
	s.Now = func() time.Time { return time.UnixMilli(now) }
	s.Random = func(int) int { return 0 }
	r, err := s.Activate(context.Background(), ID("room-"), "100")
	if err != nil {
		t.Fatal(err)
	}
	return s, r, &now
}
func TestSQLSchedulerNamespaceIsolation(t *testing.T) {
	s, _, _ := integration(t)
	legacy, platform := ID("scope-"), "gpr2-"+ID("scope-")
	for _, id := range []string{legacy, platform} {
		if _, err := s.DB.Exec("INSERT INTO gomoku_rooms(room_id,revision,due_ms,document) VALUES(?,1,?,?)", id, s.Now().UnixMilli()-1, []byte("{}")); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { _, _ = s.DB.Exec("DELETE FROM gomoku_rooms WHERE room_id IN (?,?)", legacy, platform) })
	check := func(service *Service, included, excluded string) {
		t.Helper()
		ids, err := service.dueRoomIDs(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		found := false
		for _, id := range ids {
			if id == excluded {
				t.Fatal("scheduler crossed its room namespace")
			}
			found = found || id == included
		}
		if !found {
			t.Fatal("scheduler omitted its own due room")
		}
	}
	check(s, legacy, platform)
	v2 := NewService(s.DB, "example-tenant")
	v2.Now, v2.namespace = s.Now, "gpr2-"
	check(v2, platform, legacy)
}

func applyDB(t *testing.T, s *Service, r *Room, user string, c Command) *Room {
	t.Helper()
	_, next, err := s.Apply(context.Background(), user, nil, c)
	if err != nil {
		t.Fatal(c.Kind, err)
	}
	return next
}
func startDB(t *testing.T, s *Service, r *Room, now *int64) *Room {
	return startDBAs(t, s, r, now, "white", "black")
}
func startDBAs(t *testing.T, s *Service, r *Room, now *int64, white, black string) *Room {
	t.Helper()
	for _, user := range []string{white, black} {
		r = applyDB(t, s, r, user, command(r, "join"))
	}
	ready := true
	for _, user := range []string{white, black} {
		c := command(r, "ready")
		c.Ready = &ready
		r = applyDB(t, s, r, user, c)
	}
	r = applyDB(t, s, r, white, command(r, "start"))
	*now += OpeningMS
	next, changed, err := s.Advance(context.Background(), r.RoomID)
	if err != nil || !changed {
		t.Fatal("opening", err)
	}
	return next
}
func TestSQLReceiptsSelectionAndRecovery(t *testing.T) {
	s, r, clock := integration(t)
	r = startDB(t, s, r, clock)
	row, col := 4, 4
	c := command(r, "select")
	c.Row = &row
	c.Column = &col
	receipt, next, e := s.Apply(context.Background(), "black", nil, c)
	if e != nil {
		t.Fatal(e)
	}
	original := *receipt
	// Lost ACK: another operation can advance revision before this exact retry.
	second, _, e := s.Apply(context.Background(), "black", nil, c)
	if e != nil || *second != original {
		t.Fatal("duplicate receipt", e)
	}
	conflict := c
	other := 5
	conflict.Column = &other
	if _, _, e = s.Apply(context.Background(), "black", nil, conflict); e != ErrConflict {
		t.Fatal("different body accepted", e)
	}
	restarted := NewService(s.DB, s.Tenant)
	restarted.Now = s.Now
	restarted.Random = s.Random
	*clock = next.Selection.CommitAtMS + 100000
	current, changed, e := restarted.Advance(context.Background(), r.RoomID)
	if e != nil || !changed || current.MoveCount != 1 || current.Board[64] != 1 || current.Turn.DeadlineAtMS != *clock+ManualMS {
		t.Fatal("restart recovery", e)
	}
	var count int
	if e = s.DB.QueryRow("SELECT COUNT(*) FROM gomoku_operations WHERE room_id=? AND operation_id=?", r.RoomID, c.OperationID).Scan(&count); e != nil || count != 1 {
		t.Fatal("operation count", count, e)
	}
}
func TestSQLRematchRotationRetryAndRecovery(t *testing.T) {
	s, r, clock := integration(t)
	r = startDB(t, s, r, clock)
	for i := 0; i < 9; i++ {
		user, row, col := "black", 7, 5+i/2
		if i%2 == 1 {
			user, row, col = "white", 12, i/2*2
		}
		c := command(r, "select")
		c.Row, c.Column = &row, &col
		r = applyDB(t, s, r, user, c)
		c = command(r, "commit_move")
		c.Row, c.Column, c.SelectionID = &row, &col, r.Selection.ID
		r = applyDB(t, s, r, user, c)
	}
	oldMatch := r.MatchID
	history, _ := json.Marshal(r.Result)
	for _, user := range []string{"white", "black"} {
		ready := true
		c := command(r, "ready")
		c.Ready = &ready
		r = applyDB(t, s, r, user, c)
	}
	c := command(r, "start")
	receipt, r, err := s.Apply(context.Background(), "white", nil, c)
	if err != nil || receipt == nil || receipt.NextMatchID != r.MatchID || r.Seats[1].UserID != "white" || !r.Seats[1].Captain {
		t.Fatal("rotation transaction", err)
	}
	second, same, err := s.Apply(context.Background(), "white", nil, c)
	if err != nil || *second != *receipt || same.MatchID != r.MatchID || same.Seats[1].UserID != "white" {
		t.Fatal("lost start ACK rotated the rematch twice", err)
	}
	restarted := NewService(s.DB, s.Tenant)
	restarted.Now, restarted.Random = s.Now, s.Random
	*clock += OpeningMS
	recovered, changed, err := restarted.Advance(context.Background(), r.RoomID)
	if err != nil || !changed || recovered.Turn.Seat != 1 || recovered.Seats[1].UserID != "white" {
		t.Fatal("rotated first turn did not survive recovery", err)
	}
	oldResult, err := restarted.Result(context.Background(), "white", oldMatch)
	encoded, _ := json.Marshal(oldResult)
	if err != nil || !bytes.Equal(history, encoded) {
		t.Fatal("new match changed historical participants or rewards", err)
	}
}
func TestSQLKickStartRaceAndInstanceFence(t *testing.T) {
	s, r, clock := integration(t)
	r = startDB(t, s, r, clock)
	r = applyDB(t, s, r, "black", command(r, "leave"))
	r = applyDB(t, s, r, "black", command(r, "join"))
	ready := true
	for _, u := range []string{"white", "black"} {
		c := command(r, "ready")
		c.Ready = &ready
		r = applyDB(t, s, r, u, c)
	}
	start := command(r, "start")
	kick := command(r, "kick")
	kick.TargetUserID = "black"
	kick.TargetMembershipID = r.Seats[1].MembershipID
	results := make(chan error, 2)
	for _, c := range []Command{start, kick} {
		go func(c Command) { _, _, err := s.Apply(context.Background(), "white", nil, c); results <- err }(c)
	}
	success := 0
	for range 2 {
		if <-results == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatal("kick/start did not serialize", success)
	}
	newer, e := s.Activate(context.Background(), r.RoomID, "101")
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.CloseInstance(context.Background(), r.RoomID, "100"); e != ErrStale {
		t.Fatal("old close affected new instance", e)
	}
	if _, e = s.Activate(context.Background(), r.RoomID, "100"); e != ErrStale {
		t.Fatal("old activation replaced new instance", e)
	}
	if newer.InstanceID != "101" {
		t.Fatal(newer)
	}
}
func insertFinished(t *testing.T, s *Service, user string, at int64, reason string) *Result {
	t.Helper()
	winner := 0
	loser := 1
	result := &Result{MatchID: ID("m-"), InstanceID: "100", Participants: [2]Participant{{UserID: user, Color: "white"}, {UserID: ID("opponent-"), Color: "black"}}, Status: "completed", Reason: reason, WinnerSeat: &winner, LoserSeat: &loser, EndedAtMS: at, RuleVersion: 1, GrowthRuleVersion: 1}
	if reason == "board_full_draw" {
		result.WinnerSeat = nil
		result.LoserSeat = nil
	}
	data, _ := json.Marshal(result)
	if _, e := s.DB.Exec("INSERT INTO gomoku_results(match_id,room_id,document,created_ms) VALUES(?,?,?,?)", result.MatchID, "synthetic-room", data, at); e != nil {
		t.Fatal(e)
	}
	if _, e := s.DB.Exec("INSERT INTO gomoku_settlement_jobs(match_id,account_key,seat) VALUES(?,?,0)", result.MatchID, account(s.Tenant, user)); e != nil {
		t.Fatal(e)
	}
	return result
}
func drain(t *testing.T, s *Service) {
	t.Helper()
	for i := 0; i < 1000; i++ {
		done, e := s.SettleNext(context.Background())
		if e != nil {
			t.Fatal(e)
		}
		if !done {
			return
		}
	}
	t.Fatal("settlement queue did not drain")
}
func TestSQLCaptainDrawIsAtomicAndIdempotent(t *testing.T) {
	s, r, clock := integration(t)
	white, black := ID("captain-"), ID("opponent-")
	r = startDBAs(t, s, r, clock, white, black)
	end := command(r, "end_game")
	if _, _, err := s.Apply(context.Background(), black, nil, end); err != ErrForbidden {
		t.Fatal("opponent ended game", err)
	}
	receipt, ended, err := s.Apply(context.Background(), white, nil, end)
	if err != nil || ended.Result.Reason != "captain_end_draw" {
		t.Fatal("captain draw", err)
	}
	retry, _, err := s.Apply(context.Background(), white, nil, end)
	if err != nil || *receipt != *retry {
		t.Fatal("lost ACK retry", err)
	}
	restarted := NewService(s.DB, s.Tenant)
	restarted.Now = s.Now
	read, err := restarted.Get(context.Background(), r.RoomID, r.InstanceID)
	if err != nil || read.Result.Reason != "captain_end_draw" || read.Phase != "waiting" {
		t.Fatal("draw recovery", err)
	}
	drain(t, restarted)
	for _, user := range []string{white, black} {
		settled, err := restarted.Settlement(context.Background(), user, r.MatchID)
		if err != nil || settled.BaseReward != 2 || settled.GrantedReward != 2 {
			t.Fatal("draw credit", settled, err)
		}
	}
	for table, want := range map[string]int{"gomoku_results": 1, "gomoku_settlement_jobs": 2, "gomoku_settlements": 2} {
		var count int
		if err := s.DB.QueryRow("SELECT COUNT(*) FROM "+table+" WHERE match_id=?", r.MatchID).Scan(&count); err != nil || count != want {
			t.Fatal("duplicate result/reward", table, count, err)
		}
	}
}
func TestSQLCaptainEndRacesAndDueWin(t *testing.T) {
	for _, dueWin := range []bool{false, true} {
		s, r, clock := integration(t)
		r = startDB(t, s, r, clock)
		// Four legal black stones, interleaved with nonwinning white moves.
		for i := 0; i < 8; i++ {
			user, row, col := "black", 0, i/2
			if i%2 == 1 {
				user, row, col = "white", 5, (i/2)*2
			}
			c := command(r, "select")
			c.Row, c.Column = &row, &col
			r = applyDB(t, s, r, user, c)
			c = command(r, "commit_move")
			c.Row, c.Column, c.SelectionID = &row, &col, r.Selection.ID
			r = applyDB(t, s, r, user, c)
		}
		row, col := 0, 4
		c := command(r, "select")
		c.Row, c.Column = &row, &col
		r = applyDB(t, s, r, "black", c)
		end := command(r, "end_game")
		if dueWin {
			*clock = r.Selection.CommitAtMS
			if _, next, err := s.Apply(context.Background(), "white", nil, end); err != ErrStale || next.Result == nil || next.Result.Reason != "five_in_row" {
				t.Fatal("due win lost to end", err)
			}
		} else {
			move := command(r, "commit_move")
			move.Row, move.Column, move.SelectionID = &row, &col, r.Selection.ID
			out := make(chan error, 2)
			go func() { _, _, err := s.Apply(context.Background(), "white", nil, end); out <- err }()
			go func() { _, _, err := s.Apply(context.Background(), "black", nil, move); out <- err }()
			success := 0
			for i := 0; i < 2; i++ {
				err := <-out
				if err == nil {
					success++
				} else if err != ErrStale {
					t.Fatal(err)
				}
			}
			if success != 1 {
				t.Fatal("race must have one accepted result", success)
			}
		}
		current, err := s.Get(context.Background(), r.RoomID, r.InstanceID)
		if err != nil || current.Result == nil || current.Result.Reason != "five_in_row" && current.Result.Reason != "captain_end_draw" {
			t.Fatal("race result", err)
		}
		var count int
		if err = s.DB.QueryRow("SELECT COUNT(*) FROM gomoku_results WHERE match_id=?", r.MatchID).Scan(&count); err != nil || count != 1 {
			t.Fatal("race result count", count, err)
		}
	}
}
func TestSQLDailyCapConcurrencyAndMidnight(t *testing.T) {
	s, _, clock := integration(t)
	drain(t, s)
	user := ID("account-")
	key := account(s.Tenant, user)
	day := time.UnixMilli(*clock).In(beijing).Format("2006-01-02")
	if _, e := s.DB.Exec("INSERT INTO gomoku_growth_accounts(account_key,lifetime_trophies) VALUES(?,119)", key); e != nil {
		t.Fatal(e)
	}
	if _, e := s.DB.Exec("INSERT INTO gomoku_daily_trophies(account_key,business_date,earned) VALUES(?,?,119)", key, day); e != nil {
		t.Fatal(e)
	}
	a := insertFinished(t, s, user, *clock, "five_in_row")
	b := insertFinished(t, s, user, *clock, "five_in_row")
	*clock += 2000
	var wg sync.WaitGroup
	errs := make(chan error, 4)
	for range 4 {
		wg.Go(func() {
			for range 8 {
				done, e := s.SettleNext(context.Background())
				if e != nil {
					errs <- e
					return
				}
				if !done {
					return
				}
			}
		})
	}
	wg.Wait()
	close(errs)
	for e := range errs {
		t.Fatal(e)
	}
	total := 0
	for _, r := range []*Result{a, b} {
		settled, e := s.Settlement(context.Background(), user, r.MatchID)
		if e != nil || settled.Status != "settled" || settled.BusinessDate != day || settled.BaseReward != 3 {
			t.Fatal(settled, e)
		}
		total += settled.GrantedReward
	}
	if total != 1 {
		t.Fatal("cap exceeded", total)
	}
	g, e := s.Growth(context.Background(), user)
	if e != nil || g.LifetimeTrophies != 120 || g.TodayEarned != 0 || g.BusinessDate == day {
		t.Fatal("midnight reset cleared growth or used retry date", g, e)
	}
	drain(t, s)
	var trophies int
	if e = s.DB.QueryRow("SELECT lifetime_trophies FROM gomoku_growth_accounts WHERE account_key=?", key).Scan(&trophies); e != nil || trophies != 120 {
		t.Fatal("retry awarded twice", e)
	}
}
func TestSQLSettlementRollback(t *testing.T) {
	s, _, clock := integration(t)
	drain(t, s)
	user := ID("fault-")
	result := insertFinished(t, s, user, *clock, "board_full_draw")
	name := "gomoku_fault_" + strings.TrimPrefix(ID(""), "")[:12]
	keys := "0x" + hex.EncodeToString([]byte(account(s.Tenant, user))) + ",0x" + hex.EncodeToString([]byte(account(s.Tenant, result.Participants[1].UserID)))
	_, err := s.DB.Exec("ALTER TABLE gomoku_daily_trophies ADD CONSTRAINT " + name + " CHECK(account_key NOT IN (" + keys + ") OR earned=0)")
	if err != nil {
		t.Fatal(err)
	}
	defer s.DB.Exec("ALTER TABLE gomoku_daily_trophies DROP CHECK " + name)
	if _, err = s.SettleNext(context.Background()); err == nil {
		t.Fatal("fault was not reached")
	}
	var count int
	if err = s.DB.QueryRow("SELECT COUNT(*) FROM gomoku_settlements WHERE match_id=?", result.MatchID).Scan(&count); err != nil || count != 0 {
		t.Fatal("partial ledger committed", count, err)
	}
	if _, err = s.DB.Exec("ALTER TABLE gomoku_daily_trophies DROP CHECK " + name); err != nil {
		t.Fatal(err)
	}
	*clock += 5000 // durable failed jobs back off without changing their business day
	drain(t, s)
	receipt, err := s.Settlement(context.Background(), user, result.MatchID)
	if err != nil || receipt.GrantedReward != 2 {
		t.Fatal(receipt, err)
	}
}
func TestSQLSettlementPresentationAndPermission(t *testing.T) {
	s, _, clock := integration(t)
	drain(t, s)
	user := ID("presentation-")
	result := insertFinished(t, s, user, *clock, "five_in_row")
	ids, err := s.RecentSettlements(context.Background(), user)
	if err != nil || len(ids) != 1 || ids[0] != result.MatchID {
		t.Fatal(ids, err)
	}
	if err = s.SettlementSeen(context.Background(), user, result.MatchID); err != nil {
		t.Fatal(err)
	}
	ids, _ = s.RecentSettlements(context.Background(), user)
	if len(ids) != 1 {
		t.Fatal("pending reward was hidden")
	}
	drain(t, s)
	if err = s.SettlementSeen(context.Background(), "unrelated", result.MatchID); err != ErrForbidden {
		t.Fatal("private reward visibility", err)
	}
	if err = s.SettlementSeen(context.Background(), user, result.MatchID); err != nil {
		t.Fatal(err)
	}
	ids, _ = s.RecentSettlements(context.Background(), user)
	if len(ids) != 0 {
		t.Fatal("presented reward remains queued")
	}
	if _, err = s.Settlement(context.Background(), user, result.MatchID); err != nil {
		t.Fatal("receipt lost after presentation", err)
	}
}

// Exercise the public wire path against real InnoDB storage, with two players
// and a spectator. The clock is controlled; no sleeps substitute for deadlines.
func TestSQLWaitingLeaseCannotBeRevivedByPresence(t *testing.T) {
	s, r, clock := integration(t)
	r = applyDB(t, s, r, "white", command(r, "join"))
	*clock = r.Seats[0].ExpiresAtMS
	if err := s.Presence(context.Background(), r.RoomID, r.InstanceID, "white"); err != ErrStale {
		t.Fatal("expired lease renewed", err)
	}
	r, changed, err := s.Advance(context.Background(), r.RoomID)
	if err != nil || !changed || r.Seats[0] != nil {
		t.Fatal("expired waiting seat survived", err)
	}
}
