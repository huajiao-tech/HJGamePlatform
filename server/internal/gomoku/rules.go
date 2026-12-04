package gomoku

import (
	"crypto/rand"
	"math/big"

	"billiards.local/server/internal/player"
)

// RandomIndex is injectable for golden cases. Only the committed choice is
// published; SQL rollback discards speculative random choices entirely.
type RandomIndex func(int) int

func secureRandom(n int) int {
	v, e := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if e != nil {
		panic("secure random unavailable")
	}
	return int(v.Int64())
}

func WinningLine(board [225]uint8, p Point) []Point {
	if !validPoint(p) || board[p.Row*15+p.Column] == 0 {
		return nil
	}
	color := board[p.Row*15+p.Column]
	for _, d := range [][2]int{{0, 1}, {1, 0}, {1, 1}, {1, -1}} {
		before := []Point{}
		after := []Point{}
		for sign := -1; sign <= 1; sign += 2 {
			for k := 1; k < 15; k++ {
				q := Point{p.Row + sign*k*d[0], p.Column + sign*k*d[1]}
				if !validPoint(q) || board[q.Row*15+q.Column] != color {
					break
				}
				if sign < 0 {
					before = append(before, q)
				} else {
					after = append(after, q)
				}
			}
		}
		line := []Point{}
		for i := len(before) - 1; i >= 0; i-- {
			line = append(line, before[i])
		}
		line = append(line, p)
		line = append(line, after...)
		if len(line) >= 5 { // deterministic five containing the last move, even on an overline
			start := len(before) - 4
			if start < 0 {
				start = 0
			}
			if start+5 > len(line) {
				start = len(line) - 5
			}
			return line[start : start+5]
		}
	}
	return nil
}
func (r *Room) resetReady() {
	for _, s := range r.Seats {
		if s != nil {
			s.Ready = false
		}
	}
}

// Rotate only an uninterrupted pair from the completed match. User IDs alone
// are not enough: leaving and rejoining creates a different membership.
func (r *Room) rotateRematchSides() {
	if r.Result == nil || r.Result.Status != "completed" {
		return
	}
	for i, seat := range r.Seats {
		previous := r.Result.Participants[i]
		if seat == nil || previous.MembershipID == "" || seat.UserID != previous.UserID || seat.MembershipID != previous.MembershipID {
			return
		}
	}
	r.Seats[0], r.Seats[1] = r.Seats[1], r.Seats[0]
	r.Seats[0].Color, r.Seats[1].Color = "white", "black"
}
func (r *Room) remove(seat int, now int64, kind string) {
	member := r.Seats[seat].MembershipID
	r.Seats[seat] = nil
	r.resetReady()
	other := r.Seats[1-seat]
	if other != nil {
		other.Captain = true
	}
	r.event(kind, seat, now, member)
}
func (r *Room) nextTurn(seat int, now int64) {
	r.TurnSequence++
	duration, mode := ManualMS, "manual"
	if r.Seats[seat].Autoplay.Enabled {
		duration, mode = AutoplayMS, "autoplay"
	}
	r.Turn = &Turn{ID: r.TurnSequence, Seat: seat, Mode: mode, StartedAtMS: now, DeadlineAtMS: now + duration}
	r.Phase = "turn"
	r.Selection = nil
}
func (r *Room) finish(reason string, winner int, line []Point, now int64) {
	result := &Result{MatchID: r.MatchID, InstanceID: r.InstanceID, Participants: r.Participants, Status: "completed", Reason: reason, WinningLine: line, EndedAtMS: now, RuleVersion: r.RuleVersion, GrowthRuleVersion: r.GrowthRuleVersion}
	if winner >= 0 {
		loser := 1 - winner
		result.WinnerSeat = &winner
		result.LoserSeat = &loser
	}
	if reason == "instance_closed" || reason == "instance_replaced" {
		result.Status = "cancelled"
	}
	r.Result = result
	r.Phase = "waiting"
	r.Turn = nil
	r.Selection = nil
	r.OpeningEndsAtMS = 0
	r.resetReady()
	for _, s := range r.Seats {
		if s != nil {
			s.Autoplay = Autoplay{}
			s.ExpiresAtMS = now + SeatLeaseMS
		}
	}
	r.event("match_finished", winner, now, "")
}
func (r *Room) move(p Point, source string, now int64) {
	seat := r.Turn.Seat
	color := uint8(2)
	if seat == 1 {
		color = 1
	}
	r.Board[p.Row*15+p.Column] = color
	r.MoveCount++
	r.LastMove = &Move{Point: p, Number: r.MoveCount, Seat: seat, Source: source}
	r.Selection = nil
	r.event("move", seat, now, "")
	if line := WinningLine(r.Board, p); len(line) > 0 {
		r.finish("five_in_row", seat, line, now)
		return
	}
	if r.MoveCount == 225 {
		r.finish("board_full_draw", -1, nil, now)
		return
	}
	if r.Seats[seat].Autoplay.Enabled && r.Seats[seat].Autoplay.Count >= 3 {
		r.finish("autoplay_forfeit", 1-seat, nil, now)
		return
	}
	r.nextTurn(1-seat, now)
}

// Advance handles at most one turn transition after downtime. The next player
// receives a complete turn from now; it never replays a burst of expired turns.
func (r *Room) Advance(now int64, random RandomIndex) bool {
	if random == nil {
		random = secureRandom
	}
	if r.Phase == "starting" && now >= r.OpeningEndsAtMS {
		r.OpeningEndsAtMS = 0
		r.nextTurn(1, now)
		r.event("turn_started", 1, now, "")
		return true
	}
	if r.Phase == "turn" {
		if r.Selection != nil && now >= r.Selection.CommitAtMS {
			r.move(r.Selection.Point, "selection_timeout", now)
			return true
		}
		if now >= r.Turn.DeadlineAtMS {
			seat := r.Turn.Seat
			empty := []Point{}
			for i, v := range r.Board {
				if v == 0 {
					empty = append(empty, Point{i / 15, i % 15})
				}
			}
			if len(empty) == 0 {
				r.finish("board_full_draw", -1, nil, now)
				return true
			}
			p := empty[random(len(empty))]
			s := r.Seats[seat]
			source := "autoplay"
			if !s.Autoplay.Enabled {
				source = "turn_timeout"
			}
			s.Autoplay.Enabled = true
			s.Autoplay.Count++
			r.move(p, source, now)
			return true
		}
	}
	changed := false
	if r.Phase == "waiting" {
		for i, s := range r.Seats {
			if s != nil && s.ExpiresAtMS > 0 && now >= s.ExpiresAtMS {
				r.remove(i, now, "lease_expired")
				changed = true
			}
		}
	}
	return changed
}

// Apply assumes due transitions have already been committed by the service.
func (r *Room) Apply(user string, profile *player.Profile, c Command, now int64) error {
	if err := c.Validate(); err != nil {
		return err
	}
	if !ValidID(user) || !profile.Valid() {
		return ErrInvalid
	}
	if r.Phase == "closed" {
		return ErrClosed
	}
	if c.InstanceID != r.InstanceID {
		return ErrClosed
	}
	if c.MatchID != r.MatchID {
		return ErrExpired
	}
	if c.ExpectedRevision != r.Revision {
		return ErrStale
	}
	actor := r.SeatOf(user)
	if c.Kind == "join" {
		if r.Phase != "waiting" {
			return ErrPhase
		}
		if actor >= 0 {
			return nil
		}
		seat := -1
		for i, s := range r.Seats {
			if s == nil {
				seat = i
				break
			}
		}
		if seat < 0 {
			return ErrFull
		}
		captain := r.Seats[1-seat] == nil
		r.Seats[seat] = &Seat{UserID: user, MembershipID: ID("member-"), Color: []string{"white", "black"}[seat], Captain: captain, Profile: profile, ExpiresAtMS: now + SeatLeaseMS}
		r.resetReady()
		r.event("joined", seat, now, r.Seats[seat].MembershipID)
		return nil
	}
	if actor < 0 {
		return ErrForbidden
	}
	s := r.Seats[actor]
	switch c.Kind {
	case "ready":
		if r.Phase != "waiting" {
			return ErrPhase
		}
		if s.Ready != *c.Ready {
			s.Ready = *c.Ready
			r.event("ready", actor, now, "")
		}
	case "start":
		if r.Phase != "waiting" {
			return ErrPhase
		}
		if !s.Captain {
			return ErrForbidden
		}
		if r.Seats[0] == nil || r.Seats[1] == nil || !r.Seats[0].Ready || !r.Seats[1].Ready {
			return ErrPhase
		}
		r.rotateRematchSides()
		actor = r.SeatOf(user) // Captain moves with the membership, not color.
		if r.Result != nil {
			r.MatchID = ID("m-")
		}
		r.Result = nil
		r.Board = [225]uint8{}
		r.LastMove = nil
		r.MoveCount = 0
		r.Turn = nil
		r.Selection = nil
		r.TurnSequence = 0
		for i, p := range r.Seats {
			r.Participants[i] = Participant{UserID: p.UserID, MembershipID: p.MembershipID, Color: p.Color, Profile: p.Profile}
			p.Autoplay = Autoplay{}
			p.Ready = false
		}
		r.Phase = "starting"
		r.OpeningEndsAtMS = now + OpeningMS
		r.event("started", actor, now, "")
	case "end_game":
		if !r.active() {
			return ErrPhase
		}
		if !s.Captain {
			return ErrForbidden
		}
		// No seat removal or synthetic move. Freeze the same participants and
		// settle through the ordinary result/job transaction, exactly once.
		r.finish("captain_end_draw", -1, nil, now)
	case "kick":
		if r.Phase != "waiting" {
			return ErrPhase
		}
		if !s.Captain {
			return ErrForbidden
		}
		target := r.Seats[1-actor]
		if target == nil || target.UserID != c.TargetUserID || target.MembershipID != c.TargetMembershipID {
			return ErrTarget
		}
		r.remove(1-actor, now, "kicked")
	case "leave":
		if r.active() {
			r.finish("active_leave", 1-actor, nil, now)
		}
		r.remove(actor, now, "left")
	case "cancel_autoplay":
		if r.Phase != "turn" {
			return ErrPhase
		}
		if !s.Autoplay.Enabled {
			return nil
		}
		if r.Turn.Seat == actor && c.TurnID != r.Turn.ID {
			return ErrStale
		}
		s.Autoplay = Autoplay{}
		if r.Turn.Seat == actor {
			r.nextTurn(actor, now)
		}
		r.event("autoplay_cancelled", actor, now, "")
	case "select", "commit_move":
		if r.Phase != "turn" {
			return ErrPhase
		}
		if r.Turn.Seat != actor {
			return ErrForbidden
		}
		if c.TurnID != r.Turn.ID {
			return ErrStale
		}
		if r.Turn.Mode != "manual" {
			return ErrPhase
		}
		p := Point{*c.Row, *c.Column}
		if r.Board[p.Row*15+p.Column] != 0 {
			return ErrInvalid
		}
		if c.Kind == "select" {
			if r.Selection != nil && r.Selection.Point == p {
				return nil
			}
			deadline := now + SelectionMS
			if deadline > r.Turn.DeadlineAtMS {
				deadline = r.Turn.DeadlineAtMS
			}
			r.Selection = &Selection{Point: p, ID: c.OperationID, Seat: actor, SelectedAtMS: now, CommitAtMS: deadline}
			r.event("selected", actor, now, "")
		} else {
			if r.Selection == nil || r.Selection.ID != c.SelectionID || r.Selection.Point != p {
				return ErrStale
			}
			r.move(p, "manual", now)
		}
	default:
		return ErrInvalid
	}
	return nil
}
