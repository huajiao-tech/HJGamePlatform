package room

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	pb "billiards.local/server/gen/worker/v1"
)

func TestRematchKeepsHistoryAndRejectsOldCommands(t *testing.T) {
	h := setup(t)
	ctx := context.Background()
	r := h.started("rematch")
	oldMatch := r.MatchID
	oldCommand := h.command(r, "resign")
	oldCommand.MatchID = r.MatchID
	raw, err := h.service.Apply(ctx, "bob", oldCommand)
	if err != nil {
		t.Fatal(err)
	}
	r = h.get("alice", r.ID)
	oldRevision := r.Revision
	if _, err = h.service.Apply(ctx, "bob", h.command(r, "rematch")); !errors.Is(err, ErrForbidden) {
		t.Fatal("non-captain rematch", err)
	}
	r = h.apply("alice", h.command(r, "rematch"))
	if r.MatchID == oldMatch || r.Revision <= oldRevision || r.Phase != Waiting || r.Ready != [2]bool{} || r.Result != nil {
		t.Fatal("new match not reset")
	}
	retry, err := h.service.Apply(ctx, "bob", oldCommand)
	if err != nil || !bytes.Equal(raw, retry) {
		t.Fatal("historical ACK was not preserved", err)
	}
	delayed := h.command(r, "ready")
	yes := true
	delayed.Ready = &yes
	delayed.MatchID = oldMatch
	delayed.OperationID = strings.Replace(delayed.OperationID, r.MatchID, oldMatch, 1)
	if _, err = h.service.Apply(ctx, "alice", delayed); !errors.Is(err, ErrExpired) {
		t.Fatal("previous match instruction accepted", err)
	}
	q := h.command(r, "ready")
	q.Ready = &yes
	r = h.apply("alice", q)
	q = h.command(r, "ready")
	q.Ready = &yes
	r = h.apply("bob", q)
	r = h.apply("alice", h.command(r, "start"))
	r = h.apply("alice", h.command(r, "resign"))
	if h.count("billiards_results", r.ID) != 2 {
		t.Fatal("second match overwrote history")
	}
	result, err := h.service.Result(ctx, "viewer", r.ID, oldMatch)
	if err != nil || result.Winner != "alice" {
		t.Fatal("old result query", err)
	}
	if _, err = h.service.Result(ctx, "viewer", r.ID+"-other", oldMatch); !errors.Is(err, ErrNotFound) {
		t.Fatal("cross-room result leaked")
	}
	// Finished seats may leave without mutating either result.
	r = h.apply("alice", h.command(r, "leave"))
	r = h.apply("bob", h.command(r, "leave"))
	if r.Seats != [2]string{} || h.count("billiards_results", r.ID) != 2 {
		t.Fatal("finished leave corrupted result")
	}
	joined := h.apply("viewer", h.command(r, "join"))
	if joined.Phase != Waiting || joined.Seats[0] != "viewer" || joined.MatchID == r.MatchID {
		t.Fatal("existing observer cannot join after last seat departure")
	}
	r = h.apply("viewer", h.command(joined, "leave"))
	// A completely empty waiting room is retained on re-entry.
	entered, err := h.service.EnsureExternalRoom(ctx, r.ID, 1)
	if err != nil || entered.Phase != Waiting || entered.MatchID != r.MatchID || entered.Revision != r.Revision {
		t.Fatal("abandoned finished room not reopened", err)
	}
}

func TestPresenceKeepsSeatsDuringWorkerOutage(t *testing.T) {
	h := setup(t)
	ctx := context.Background()
	r := h.started("worker-outage-heartbeat")
	var err error
	r, err = h.service.Presence(ctx, "alice", r.ID, "alice-live", true)
	if err != nil {
		t.Fatal(err)
	}
	r, err = h.service.Presence(ctx, "bob", r.ID, "bob-live", true)
	if err != nil {
		t.Fatal(err)
	}
	h.computer.unavailable.Store(true)
	for i := 0; i < 4; i++ {
		h.clock.Add(30_000)
		for _, person := range []struct{ user, session string }{{"alice", "alice-live"}, {"bob", "bob-live"}} {
			r, err = h.service.Presence(ctx, person.user, r.ID, person.session, false)
			if err != nil || r.Seat("alice") < 0 || r.Seat("bob") < 0 {
				t.Fatalf("online player lost seat during Worker outage: %v", err)
			}
		}
	}
	if _, _, err = h.service.Advance(ctx, r.ID); err == nil {
		t.Fatal("injected Worker outage did not affect overdue computation")
	}
	h.computer.unavailable.Store(false)
	r, _, err = h.service.Advance(ctx, r.ID)
	if err != nil || r.Seat("alice") < 0 || r.Seat("bob") < 0 {
		t.Fatalf("Worker recovery forfeited connected players: %v", err)
	}
}

func TestPresenceDoesNotWaitForRoomComputationGate(t *testing.T) {
	h := setup(t)
	r := h.started("heartbeat-during-computation")
	var err error
	r, err = h.service.Presence(context.Background(), "alice", r.ID, "alice-live", true)
	if err != nil {
		t.Fatal(err)
	}
	expiry := r.SeatExpiresMS[0]
	h.clock.Add(30_000)
	release, err := h.service.acquireGate(context.Background(), r.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	r, err = h.service.Presence(ctx, "alice", r.ID, "alice-live", false)
	if err != nil || r.SeatExpiresMS[0] <= expiry {
		t.Fatalf("heartbeat queued behind room computation: %v", err)
	}
}

func TestExitDuringTrajectoryAndCaptainTransfer(t *testing.T) {
	h := setup(t)
	ctx := context.Background()
	r := h.started("depart-motion")
	var err error
	r, err = h.service.Presence(ctx, "alice", r.ID, "client-a", true)
	if err != nil {
		t.Fatal(err)
	}
	r, err = h.service.Presence(ctx, "bob", r.ID, "client-b", true)
	if err != nil {
		t.Fatal(err)
	}
	q := h.command(r, "shot")
	q.SessionID = "client-a"
	q.Shot = &pb.Shot{Dy: 1, Power: .7}
	r = h.apply("alice", q)
	shot := r.Trajectory.OperationId
	r, err = h.service.Exit(ctx, "alice", r.ID, r.MatchID, "client-a")
	if err != nil || r.Phase != Playing || r.Trajectory.OperationId != shot || !r.Departed[0] {
		t.Fatal("exit discarded accepted motion", err)
	}
	h.clock.Store(r.PlaybackEndMS + 1)
	r, _, err = h.service.Advance(ctx, r.ID)
	if err != nil || r.Phase != Finished || r.Result.Winner != "bob" || r.Result.Reason != "leave" || r.Seats[0] != "" {
		t.Fatal("departure result wrong", err)
	}
	q = h.command(r, "rematch")
	q.SessionID = "client-b"
	r = h.apply("bob", q)
	if r.Phase != Waiting || r.Seats[1] != "bob" {
		t.Fatal("remaining player cannot reopen")
	}
	// On the next round captainship follows the first occupied seat until a new player joins seat 0.
	if h.count("billiards_results", r.ID) != 1 {
		t.Fatal("result duplicate")
	}
}
