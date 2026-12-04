package gomoku

import (
	"encoding/json"
	"fmt"
	"testing"
)

var serial int

func command(r *Room, kind string) Command {
	serial++
	c := Command{RoomID: r.RoomID, InstanceID: r.InstanceID, MatchID: r.MatchID, ExpectedRevision: r.Revision, OperationID: fmt.Sprintf("%s.%08x-0000-4000-8000-%012x", r.MatchID, serial, serial), Kind: kind}
	if r.Turn != nil {
		c.TurnID = r.Turn.ID
	}
	return c
}
func play(t *testing.T, r *Room, user string, c Command, now int64) {
	t.Helper()
	if e := r.Apply(user, nil, c, now); e != nil {
		t.Fatal(c.Kind, e)
	}
	if e := r.Validate(); e != nil {
		t.Fatal(c.Kind, e)
	}
}
func fixture(t *testing.T) *Room {
	t.Helper()
	r := NewRoom("test-room", "1")
	play(t, r, "white", command(r, "join"), 1000)
	play(t, r, "black", command(r, "join"), 1000)
	ready := true
	for _, u := range []string{"white", "black"} {
		c := command(r, "ready")
		c.Ready = &ready
		play(t, r, u, c, 1000)
	}
	play(t, r, "white", command(r, "start"), 1000)
	r.Advance(2200, nil)
	return r
}
func selectPoint(t *testing.T, r *Room, user string, p Point, now int64) {
	c := command(r, "select")
	c.Row = &p.Row
	c.Column = &p.Column
	play(t, r, user, c, now)
}
func TestAllDirectionsAndOverlines(t *testing.T) {
	for _, d := range [][2]int{{0, 1}, {1, 0}, {1, 1}, {1, -1}} {
		for _, color := range []uint8{1, 2} {
			var b [225]uint8
			p := Point{7, 7}
			for i := -2; i <= 3; i++ {
				b[(p.Row+i*d[0])*15+p.Column+i*d[1]] = color
			}
			if len(WinningLine(b, p)) != 5 {
				t.Fatal("overline/direction rejected", d, color)
			}
		}
	}
}
func TestCaptainEndsGameAsDraw(t *testing.T) {
	for _, opening := range []bool{false, true} {
		r := fixture(t)
		if opening {
			r.Phase, r.Turn, r.OpeningEndsAtMS = "starting", nil, 3400
		} else {
			selectPoint(t, r, "black", Point{7, 7}, 2300)
			r.Seats[0].Autoplay = Autoplay{Enabled: true, Count: 2}
		}
		before, _ := json.Marshal(r)
		for _, user := range []string{"black", "observer"} {
			if err := r.Apply(user, nil, command(r, "end_game"), 2400); err != ErrForbidden {
				t.Fatal("noncaptain ended game", user, err)
			}
		}
		after, _ := json.Marshal(r)
		if string(before) != string(after) {
			t.Fatal("rejected end changed state")
		}
		members := [2]string{r.Seats[0].MembershipID, r.Seats[1].MembershipID}
		play(t, r, "white", command(r, "end_game"), 2400)
		if r.Phase != "waiting" || r.Result.Reason != "captain_end_draw" || r.Result.Status != "completed" || r.Result.WinnerSeat != nil || r.Result.LoserSeat != nil || len(r.Result.WinningLine) != 0 || r.Turn != nil || r.Selection != nil || r.OpeningEndsAtMS != 0 || r.MoveCount != 0 {
			t.Fatal("wrong captain draw", r)
		}
		for i, s := range r.Seats {
			if s.MembershipID != members[i] || s.Ready || s.Autoplay != (Autoplay{}) || BaseReward(r.Result, i) != 2 {
				t.Fatal("draw changed seats or rewards", s)
			}
		}
		if r.Advance(3000, nil) {
			t.Fatal("old selection fired after draw")
		}
		if err := r.Apply("white", nil, command(r, "end_game"), 3000); err != ErrPhase {
			t.Fatal("ended twice", err)
		}
		ready := true
		for _, user := range []string{"white", "black"} {
			c := command(r, "ready")
			c.Ready = &ready
			play(t, r, user, c, 3000)
		}
		old := command(r, "end_game")
		play(t, r, "white", command(r, "start"), 3000)
		if err := r.Apply("white", nil, old, 3001); err != ErrExpired {
			t.Fatal("old match ended rematch", err)
		}
		if !r.Seats[1].Captain || r.Seats[1].UserID != "white" {
			t.Fatal("captain lost after rotation")
		}
		play(t, r, "white", command(r, "end_game"), 3001)
	}
}
func TestCaptainEndDoesNotReplaceDueWin(t *testing.T) {
	r := fixture(t)
	for col := 0; col < 4; col++ {
		r.Board[col] = 1
		r.MoveCount++
	}
	selectPoint(t, r, "black", Point{0, 4}, 2300)
	end := command(r, "end_game")
	r.Advance(5300, nil)
	if err := r.Apply("white", nil, end, 5300); err != ErrStale || r.Result.Reason != "five_in_row" {
		t.Fatal("due win overwritten", err)
	}
	if err := r.Apply("white", nil, command(r, "end_game"), 5301); err != ErrPhase {
		t.Fatal("completed win overwritten", err)
	}
}
func TestStartRejectsMissingOrUnreadyOpponentWithoutMutation(t *testing.T) {
	for _, opponent := range []bool{false, true} {
		t.Run(fmt.Sprintf("opponent_present_%v", opponent), func(t *testing.T) {
			r := NewRoom("test-room", "1")
			play(t, r, "white", command(r, "join"), 1000)
			if opponent {
				play(t, r, "black", command(r, "join"), 1000)
			}
			ready := true
			c := command(r, "ready")
			c.Ready = &ready
			play(t, r, "white", c, 1000)
			before, _ := json.Marshal(r)
			if err := r.Apply("white", nil, command(r, "start"), 1100); err != ErrPhase {
				t.Fatalf("start should reject an incomplete ready lobby: %v", err)
			}
			after, _ := json.Marshal(r)
			if string(before) != string(after) {
				t.Fatal("rejected start mutated the room/match")
			}
		})
	}
}
func TestSelectionResetsOnlyOneSecond(t *testing.T) {
	r := fixture(t)
	selectPoint(t, r, "black", Point{1, 1}, 6200)
	if r.Selection.CommitAtMS != 7200 {
		t.Fatal(r.Selection)
	}
	selectPoint(t, r, "black", Point{2, 2}, 6700)
	if r.Selection.CommitAtMS != 7700 || r.Turn.DeadlineAtMS != 17200 {
		t.Fatal("deadline extended")
	}
	if r.Advance(7200, nil) {
		t.Fatal("old selection fired")
	}
	if r.Advance(7699, nil) || r.MoveCount != 0 {
		t.Fatal("selection committed before one second")
	}
	if !r.Advance(7700, nil) || r.Board[32] != 1 || r.Board[16] != 0 || r.Seats[1].Autoplay.Enabled || r.MoveCount != 1 {
		t.Fatal("wrong automatic commit")
	}
	if r.Advance(7700, nil) || r.MoveCount != 1 {
		t.Fatal("selection committed twice")
	}
}
func TestLateSelectionAndCommitCompetition(t *testing.T) {
	r := fixture(t)
	selectPoint(t, r, "black", Point{1, 1}, 16200)
	selectPoint(t, r, "black", Point{2, 2}, 17000)
	if r.Selection.CommitAtMS != 17200 {
		t.Fatal("late selection")
	}
	c := command(r, "commit_move")
	c.Row = &r.Selection.Row
	c.Column = &r.Selection.Column
	c.SelectionID = r.Selection.ID
	r.Advance(17200, nil)
	if r.Apply("black", nil, c, 17200) != ErrStale || r.MoveCount != 1 || r.Seats[1].Autoplay.Enabled {
		t.Fatal("duplicate or random move")
	}
}
func TestAutoplayCancellationAndFreshTimeout(t *testing.T) {
	r := fixture(t)
	r.Advance(17200, func(int) int { return 0 })
	if r.Seats[1].Autoplay.Count != 1 || r.Turn.Seat != 0 {
		t.Fatal("first timeout")
	}
	selectPoint(t, r, "white", Point{1, 1}, 17201)
	r.Advance(20201, nil)
	old := r.Turn.ID
	c := command(r, "cancel_autoplay")
	play(t, r, "black", c, 22000)
	if r.Turn.ID <= old || r.Turn.DeadlineAtMS != 37000 || r.Seats[1].Autoplay.Count != 0 {
		t.Fatal("cancel did not reset")
	}
	if r.Advance(23201, nil) {
		t.Fatal("old robot task fired")
	}
	r.Advance(37000, func(int) int { return 0 })
	if r.Seats[1].Autoplay.Count != 1 {
		t.Fatal("old autoplay count retained")
	}
}
func TestCancelDuringOpponentTurnKeepsDeadline(t *testing.T) {
	r := fixture(t)
	r.Advance(17200, func(int) int { return 0 })
	deadline := r.Turn.DeadlineAtMS
	turn := r.Turn.ID
	play(t, r, "black", command(r, "cancel_autoplay"), 18000)
	if r.Turn.ID != turn || r.Turn.DeadlineAtMS != deadline || r.Seats[1].Autoplay.Enabled {
		t.Fatal("opponent turn changed")
	}
}
func TestThirdAutoplayPriorities(t *testing.T) {
	for _, which := range []string{"win", "draw", "forfeit"} {
		t.Run(which, func(t *testing.T) {
			r := fixture(t)
			r.Seats[1].Autoplay = Autoplay{true, 2}
			r.Turn.Mode = "autoplay"
			r.Turn.DeadlineAtMS = 5200
			wanted := Point{0, 4}
			if which == "win" {
				for i := 0; i < 4; i++ {
					r.Board[i] = 1
				}
				r.MoveCount = 4
			}
			if which == "draw" {
				for i := range r.Board {
					if (i/15+2*(i%15))%4 < 2 {
						r.Board[i] = 1
					} else {
						r.Board[i] = 2
					}
				}
				wanted = Point{0, 0}
				r.Board[0] = 0
				r.MoveCount = 224
			}
			r.Advance(5200, func(int) int {
				index := 0
				for i, v := range r.Board {
					if v == 0 {
						if i == wanted.Row*15+wanted.Column {
							return index
						}
						index++
					}
				}
				return 0
			})
			if r.Result == nil {
				t.Fatal("no result")
			}
			for _, seat := range r.Seats {
				if seat.Autoplay.Enabled || seat.Autoplay.Count != 0 {
					t.Fatal("autoplay leaked into waiting lobby")
				}
			}
			expect := map[string]string{"win": "five_in_row", "draw": "board_full_draw", "forfeit": "autoplay_forfeit"}[which]
			if r.Result.Reason != expect {
				t.Fatal(r.Result)
			}
			if which == "win" && *r.Result.WinnerSeat != 1 {
				t.Fatal("third move win overwritten")
			}
			if which == "draw" && (r.Result.WinnerSeat != nil || r.Result.LoserSeat != nil) {
				t.Fatal("draw has winner")
			}
		})
	}
}
func TestLobbyKickAndTransfer(t *testing.T) {
	r := fixture(t)
	play(t, r, "black", command(r, "leave"), 3000)
	if r.Result.Reason != "active_leave" || BaseReward(r.Result, 1) != 1 {
		t.Fatal("leave misclassified")
	}
	play(t, r, "black", command(r, "join"), 3001)
	old := r.Seats[1].MembershipID
	c := command(r, "kick")
	c.TargetUserID = "black"
	c.TargetMembershipID = old
	play(t, r, "white", c, 3002)
	play(t, r, "black", command(r, "join"), 3003)
	c = command(r, "kick")
	c.TargetUserID = "black"
	c.TargetMembershipID = old
	if r.Apply("white", nil, c, 3004) != ErrTarget {
		t.Fatal("stale target kicked replacement")
	}
	play(t, r, "white", command(r, "leave"), 3005)
	if !r.Seats[1].Captain || r.Seats[1].Color != "black" {
		t.Fatal("captain/color transfer")
	}
	play(t, r, "newwhite", command(r, "join"), 3006)
	if r.Seats[0].Captain || r.Seats[0].Color != "white" {
		t.Fatal("newcomer role")
	}
}
func TestRematchReadyKeepsMatchUntilStart(t *testing.T) {
	r := fixture(t)
	play(t, r, "black", command(r, "leave"), 3000)
	old := r.MatchID
	play(t, r, "black", command(r, "join"), 3001)
	ready := true
	for _, user := range []string{"white", "black"} {
		c := command(r, "ready")
		c.Ready = &ready
		play(t, r, user, c, 3100)
	}
	if r.MatchID != old || r.Phase != "waiting" {
		t.Fatal("ready created match")
	}
	play(t, r, "white", command(r, "start"), 3200)
	if r.MatchID == old || r.Result != nil || r.MoveCount != 0 {
		t.Fatal("start did not create clean match")
	}
}
func finishFive(t *testing.T, r *Room, now int64) {
	t.Helper()
	for i := 0; i < 9; i++ {
		p := Point{7, 5 + i/2}
		if i%2 == 1 {
			p = Point{12, i / 2 * 2}
		}
		r.move(p, "manual", now+int64(i))
	}
	if r.Result == nil || r.Result.Reason != "five_in_row" || r.Phase != "waiting" {
		t.Fatal("fixture did not complete a real five-in-row")
	}
}
func readyPair(t *testing.T, r *Room, now int64) {
	t.Helper()
	for _, user := range []string{r.Seats[0].UserID, r.Seats[1].UserID} {
		c := command(r, "ready")
		ready := true
		c.Ready = &ready
		play(t, r, user, c, now)
	}
}
func TestRematchAlternatesSidesAndKeepsCaptainAndHistory(t *testing.T) {
	r := fixture(t)
	members := map[string]string{"white": r.Seats[0].MembershipID, "black": r.Seats[1].MembershipID}
	for round := 0; round < 3; round++ {
		now := int64(3000 + round*5000)
		finishFive(t, r, now)
		history := r.Result
		before, _ := json.Marshal(history)
		previousBlack := r.Seats[1].UserID
		oldMatch := r.MatchID
		readyPair(t, r, now+20)
		if r.Seats[1].UserID != previousBlack || r.MatchID != oldMatch {
			t.Fatal("ready alone swapped sides or created a match")
		}
		// Membership proof must survive persistence/restart before the rematch.
		r = cloneRoom(r)
		start := command(r, "start")
		play(t, r, "white", start, now+30)
		if r.MatchID == oldMatch || r.Seats[0].UserID != previousBlack || r.Seats[1].UserID == previousBlack {
			t.Fatal("successive rematch did not alternate black and white")
		}
		for i, s := range r.Seats {
			if s.MembershipID != members[s.UserID] || s.Color != []string{"white", "black"}[i] || s.Captain != (s.UserID == "white") {
				t.Fatal("rotation replaced a member or transferred captaincy")
			}
			if r.Participants[i].MembershipID != s.MembershipID || r.Participants[i].Color != s.Color {
				t.Fatal("new match did not freeze the rotated participants")
			}
		}
		after, _ := json.Marshal(history)
		if string(before) != string(after) {
			t.Fatal("rotation rewrote the prior result")
		}
		state, _ := json.Marshal(r)
		if err := r.Apply("white", nil, start, now+31); err != ErrExpired {
			t.Fatal("old start should be fenced by its match", err)
		}
		unchanged, _ := json.Marshal(r)
		if string(state) != string(unchanged) {
			t.Fatal("replayed start rotated twice")
		}
		r.Advance(now+30+OpeningMS, nil)
		if r.Turn.Seat != 1 || r.Seats[1].UserID == previousBlack {
			t.Fatal("the prior second player did not get the next first turn")
		}
	}
}
func TestRematchChangedMembershipDoesNotRotate(t *testing.T) {
	for _, removal := range []string{"leave", "kick", "lease", "replacement"} {
		t.Run(removal, func(t *testing.T) {
			r := fixture(t)
			finishFive(t, r, 3000)
			oldMember := r.Seats[1].MembershipID
			if removal == "kick" {
				c := command(r, "kick")
				c.TargetUserID, c.TargetMembershipID = "black", oldMember
				play(t, r, "white", c, 3020)
			} else if removal == "lease" {
				r.Seats[1].ExpiresAtMS = 3020
				r.Advance(3020, nil)
			} else {
				play(t, r, "black", command(r, "leave"), 3020)
			}
			user := "black"
			if removal == "replacement" {
				user = "newblack"
			}
			play(t, r, user, command(r, "join"), 3030)
			readyPair(t, r, 3040)
			play(t, r, "white", command(r, "start"), 3050)
			if r.Seats[0].UserID != "white" || r.Seats[1].UserID != user || r.Seats[1].MembershipID == oldMember {
				t.Fatal("a new membership was treated as an uninterrupted rematch")
			}
		})
	}
}
func TestRematchStartRejectsUnreadyWithoutRotating(t *testing.T) {
	r := fixture(t)
	finishFive(t, r, 3000)
	c := command(r, "ready")
	ready := true
	c.Ready = &ready
	play(t, r, "white", c, 3020)
	before, _ := json.Marshal(r)
	if err := r.Apply("white", nil, command(r, "start"), 3030); err != ErrPhase {
		t.Fatal(err)
	}
	after, _ := json.Marshal(r)
	if string(before) != string(after) {
		t.Fatal("failed start changed sides or history")
	}
}
func TestRestartDoesNotBurstExpiredMoves(t *testing.T) {
	r := fixture(t)
	selectPoint(t, r, "black", Point{3, 3}, 5000)
	b, _ := json.Marshal(r)
	var restored Room
	if json.Unmarshal(b, &restored) != nil {
		t.Fatal("decode")
	}
	restored.Advance(1000000, nil)
	if restored.MoveCount != 1 || restored.Turn.DeadlineAtMS != 1015000 {
		t.Fatal("catch-up burst/deadline")
	}
}
func TestRankAndRewards(t *testing.T) {
	for _, v := range []int64{0, 19, 20, 59, 60, 599, 600, 5399, 5400, 9999} {
		g := Rank(v)
		if g.Level < 1 || g.Level > 10 || g.Stars < 0 || g.Stars > 3 || g.LifetimeTrophies != v {
			t.Fatal(g)
		}
		if v >= 5400 && (!g.MaxRank || g.Level != 1 || g.Stars != 3) {
			t.Fatal(g)
		}
	}
	if g := Rank(620); g.Rank != "二段" || g.Level != 10 || g.Stars != 1 {
		t.Fatal(g)
	}
}
