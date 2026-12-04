package billiards

import (
	pb "billiards.local/server/gen/worker/v1"
	"billiards.local/server/internal/cue"
	"billiards.local/server/internal/room"
	"testing"
	"time"
)

func platformCueFixture(t *testing.T) (*cueHub, *room.Room, *cuePeer, *cuePeer, time.Time) {
	t.Helper()
	h := newCueHub()
	now := time.Now()
	s := &room.Room{MatchID: "match-1", Revision: 4, TurnID: 2, Phase: room.Aiming, Seats: [2]string{"internal-alice", "internal-bob"}, SeatSessions: [2]string{"client-a", "client-b"}, SeatExpiresMS: [2]int64{now.Add(time.Minute).UnixMilli(), now.Add(time.Minute).UnixMilli()}, DeadlineMS: now.Add(time.Second * 30).UnixMilli(), Snapshot: &pb.Snapshot{Rules: &pb.Rules{Turn: 0}}}
	makePeer := func(subject, uid, client string) *cuePeer {
		p := h.peer(client)
		h.bind(p, Session{Scope: Scope{UID: uid, RoomID: "external-room", AppID: "app-a"}, Subject: subject, ClientID: client, InternalRoom: "internal-room", RoomGeneration: 7})
		h.observed(p, s.Revision)
		return p
	}
	a := makePeer("internal-alice", "用户甲", "client-a")
	v := makePeer("internal-viewer", "旁观者", "client-v")
	h.remember(a.session, s)
	return h, s, a, v, now
}
func cueInput(s *room.Room, n uint64) cue.Input {
	return cue.Input{MatchID: s.MatchID, Revision: s.Revision, TurnID: s.TurnID, Seq: n, DX: 1, Visible: true}
}
func TestPlatformCueBoundaries(t *testing.T) {
	for _, kind := range []string{"valid", "revision", "match", "turn", "generation", "client", "actor", "closed", "deadline", "lease", "departed"} {
		t.Run(kind, func(t *testing.T) {
			h, s, a, v, now := platformCueFixture(t)
			q := cueInput(s, 1)
			auth := a.session
			switch kind {
			case "revision":
				q.Revision--
			case "match":
				q.MatchID = "other"
			case "turn":
				q.TurnID--
			case "generation":
				auth.RoomGeneration--
			case "client":
				auth.ClientID = "old"
			case "actor":
				auth.Subject = "other"
			case "closed":
				s.Closed = true
			case "deadline":
				s.DeadlineMS = 1
			case "lease":
				s.SeatExpiresMS[0] = 1
			case "departed":
				s.Departed[0] = true
			}
			h.remember(a.session, s)
			h.publish(a, auth, q, now)
			got := h.drain(v, now)
			if (got != nil) != (kind == "valid") {
				t.Fatalf("unexpected delivery: %v", kind)
			}
			if got != nil && (got.pose.UserID != "用户甲" || got.pose.UserID == auth.Subject) {
				t.Fatal("external identity projection")
			}
			if s.Revision != 4 {
				t.Fatal("cue changed authority")
			}
		})
	}
}
func TestPlatformCueCoalescingReplayExpiryAndReconnect(t *testing.T) {
	h, s, a, v, now := platformCueFixture(t)
	q := cueInput(s, 1)
	if !h.allow(a, q, now) || h.allow(a, q, now.Add(time.Second)) {
		t.Fatal("sequence gate")
	}
	q.Seq++
	if h.allow(a, q, now.Add(time.Millisecond)) {
		t.Fatal("rate gate")
	}
	if !h.allow(a, q, now.Add(time.Millisecond*60)) {
		t.Fatal("valid rate rejected")
	}
	h.publish(a, a.session, q, now)
	q.Pullback = .75
	h.publish(a, a.session, q, now)
	if got := h.drain(v, now); got == nil || got.pose.Pullback != .75 {
		t.Fatal("latest pose not delivered")
	}
	h.observed(v, 4)
	if h.drain(v, now) == nil {
		t.Fatal("fresh spectator replay missing")
	}
	h.publish(a, a.session, q, now)
	if h.drain(v, now.Add(1500*time.Millisecond)) != nil {
		t.Fatal("stale pose delivered")
	}
	newer := h.peer("new-stream")
	h.bind(newer, a.session)
	h.remember(a.session, s)
	h.publish(a, a.session, q, now)
	if h.drain(v, now) != nil {
		t.Fatal("old connection reclaimed publisher")
	}
	h.publish(newer, newer.session, q, now)
	if h.drain(v, now) == nil {
		t.Fatal("new publisher failed")
	}
	h.remove(newer)
	if got := h.drain(v, now); got == nil || got.pose.Visible {
		t.Fatal("disconnect failed to hide")
	}
	h.remember(a.session, s)
	h.publish(a, a.session, q, now)
	if h.drain(v, now) != nil {
		t.Fatal("disconnect lowered owner high water")
	}
	s.Revision++
	h.remember(a.session, s)
	if h.drain(v, now) != nil {
		t.Fatal("old revision survived")
	}
	h.remove(a)
	h.remove(v)
	if len(h.rooms) != 0 {
		t.Fatal("orphan room cache")
	}
}
