package game_test

import (
	"billiards.local/server/internal/watermelon/game"
	"context"
	"testing"
	"time"
)

func TestPlatformInitialOwnerAndExplicitSingleStart(t *testing.T) {
	s, db, _ := fixture(t)
	ctx := game.WithScope(context.Background(), "app-game-a")
	if err := s.EnsurePlatformRoom(ctx, "platform-room", "owner"); err != nil {
		t.Fatal(err)
	}
	// A spectator loading first cannot claim the trusted opener's seat.
	if err := s.Attach(ctx, "viewer", "viewer-session", "platform-room"); err != nil {
		t.Fatal(err)
	}
	r, _ := db.Load(ctx, "platform-room")
	if r.Host != "owner" || r.Phase != "waiting" || len(r.Players) != 1 {
		t.Fatalf("unexpected initialization: %+v", r)
	}
	if err := s.Attach(ctx, "owner", "owner-session", r.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Execute(ctx, "viewer", "viewer", "viewer-session", game.Command{Kind: "start", OperationID: "foreign", RoomID: r.ID, MatchID: r.MatchID}); err == nil {
		t.Fatal("spectator started")
	}
	if _, err := s.Execute(ctx, "owner", "owner", "owner-session", game.Command{Kind: "start", OperationID: "unselected", RoomID: r.ID, MatchID: r.MatchID}); err == nil {
		t.Fatal("unselected mode started")
	}
	if _, err := s.Execute(ctx, "owner", "owner", "owner-session", game.Command{Kind: "set_mode", OperationID: "single", RoomID: r.ID, MatchID: r.MatchID, Mode: "single"}); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	if _, err := s.Execute(ctx, "owner", "owner", "owner-session", game.Command{Kind: "start", OperationID: "start", RoomID: r.ID, MatchID: r.MatchID}); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	if r.Phase != "playing" || r.Player("owner").State == nil {
		t.Fatal("explicit single start missing")
	}
}

func TestPlatformMembershipChangesPreserveOtherReadiness(t *testing.T) {
	s, db, now := fixture(t)
	ctx := game.WithScope(context.Background(), "ready-isolation")
	if err := s.EnsurePlatformRoom(ctx, "ready-room", "owner"); err != nil {
		t.Fatal(err)
	}
	r, _ := db.Load(ctx, "ready-room")
	apply := func(user, kind, op string) {
		t.Helper()
		if err := s.Attach(ctx, user, "session-"+user, r.ID); err != nil {
			t.Fatal(err)
		}
		yes := true
		c := game.Command{Kind: kind, OperationID: op, RoomID: r.ID, MatchID: r.MatchID}
		if kind == "ready" {
			c.Ready = &yes
		}
		if _, err := s.Execute(ctx, user, user, "session-"+user, c); err != nil {
			t.Fatal(err)
		}
		r, _ = db.Load(ctx, r.ID)
	}
	apply("owner", "ready", "owner-ready")
	apply("bob", "join", "bob-join")
	if !r.Player("owner").Ready || r.Player("bob").Ready {
		t.Fatal("joining changed another player's readiness or inherited readiness")
	}
	apply("bob", "ready", "bob-ready")
	apply("carol", "join", "carol-join")
	apply("carol", "leave", "carol-leave")
	if !r.Player("owner").Ready || !r.Player("bob").Ready || r.Player("carol").Ready {
		t.Fatal("leaving reset other ready players")
	}
	*now = now.Add(60 * time.Second)
	if err := s.Heartbeat(ctx, "owner", "session-owner"); err != nil {
		t.Fatal(err)
	}
	*now = now.Add(31 * time.Second)
	if err := s.Heartbeat(ctx, "owner", "session-owner"); err != nil {
		t.Fatal(err)
	}
	r, _ = db.Load(ctx, r.ID)
	if !r.Player("owner").Ready || !r.Player("bob").Left || r.Player("bob").Ready {
		t.Fatal("expired participant reset another ready player")
	}
	apply("bob", "join", "bob-rejoin")
	if !r.Player("owner").Ready || r.Player("bob").Ready {
		t.Fatal("rejoin changed others or restored old readiness")
	}
	apply("bob", "ready", "bob-ready-again")
	apply("owner", "leave", "owner-leave")
	if r.Host != "bob" || !r.Player("bob").Ready {
		t.Fatal("host departure cleared successor readiness")
	}
}

func TestPlatformMembershipAndOperationsAreScoped(t *testing.T) {
	s, _, _ := fixture(t)
	for _, scope := range []string{"app-a-game-a", "app-b-game-a", "app-a-game-b"} {
		ctx := game.WithScope(context.Background(), scope)
		if err := s.EnsurePlatformRoom(ctx, scope, "owner"); err != nil {
			t.Fatal(err)
		}
		if err := s.Attach(ctx, "owner", "session", scope); err != nil {
			t.Fatal(err)
		}
		r, err := s.Store.ForUser(ctx, "owner")
		if err != nil || r.ID != scope {
			t.Fatalf("scope collision: %v %+v", err, r)
		}
		if _, err := s.Execute(ctx, "owner", "owner", "session", game.Command{Kind: "set_mode", OperationID: "single", RoomID: r.ID, MatchID: r.MatchID, Mode: "single"}); err != nil {
			t.Fatal(err)
		}
		r, _ = s.Store.Load(ctx, r.ID)
		if _, err := s.Execute(ctx, "owner", "owner", "session", game.Command{Kind: "start", OperationID: "same-operation", RoomID: r.ID, MatchID: r.MatchID}); err != nil {
			t.Fatal(err)
		}
	}
	ctx := game.WithScope(context.Background(), "app-a-game-a")
	if err := s.Attach(ctx, "owner", "session", "app-b-game-a"); err == nil {
		t.Fatal("cross-scope attach")
	}
}

func TestPlatformModeSwitchAndOwnerSuccession(t *testing.T) {
	s, db, _ := fixture(t)
	ctx := game.WithScope(context.Background(), "app-game")
	if err := s.EnsurePlatformRoom(ctx, "platform-room", "owner"); err != nil {
		t.Fatal(err)
	}
	if err := s.Attach(ctx, "owner", "session-owner", "platform-room"); err != nil {
		t.Fatal(err)
	}
	r, _ := db.Load(ctx, "platform-room")
	apply := func(user, kind, op, mode string) {
		t.Helper()
		yes := true
		c := game.Command{Kind: kind, OperationID: op, RoomID: r.ID, MatchID: r.MatchID, Mode: mode}
		if kind == "ready" {
			c.Ready = &yes
		}
		if _, err := s.Execute(ctx, user, user, "session-"+user, c); err != nil {
			t.Fatalf("%s %s: %v", user, kind, err)
		}
		r, _ = db.Load(ctx, r.ID)
	}
	if r.Mode != "multiplayer" {
		t.Fatal("public rooms must accept guests in the default multiplayer mode")
	}
	for _, user := range []string{"bob", "carol"} {
		if err := s.Attach(ctx, user, "session-"+user, r.ID); err != nil {
			t.Fatal(err)
		}
		apply(user, "join", "join-"+user, "")
		apply(user, "ready", "ready-"+user, "")
	}
	apply("owner", "set_mode", "single", "single")
	if len(r.Players) != 1 || r.Players[0].Ready {
		t.Fatal("single retained other seats/readiness")
	}
	if _, err := db.ForUser(ctx, "bob"); err != game.ErrNotFound {
		t.Fatal("removed seat remains occupied")
	}
	apply("owner", "set_mode", "multi-again", "multiplayer")
	if len(r.Players) != 1 || r.Players[0].ID != "owner" {
		t.Fatal("switching back restored removed seats without an explicit join")
	}
	apply("bob", "join", "join-again", "")
	apply("owner", "ready", "owner-ready", "")
	apply("bob", "ready", "bob-ready-again", "")
	apply("owner", "start", "start", "")
	match := r.MatchID
	apply("owner", "leave", "owner-left", "")
	if r.Host != "owner" || r.Phase != "playing" {
		t.Fatal("host transferred while another board is playing")
	}
	apply("bob", "leave", "bob-left", "")
	if r.Host != "" || r.Phase != "finished" {
		t.Fatal("completed room has ineligible owner")
	}
	if err := s.Attach(ctx, "carol", "session-carol", r.ID); err != nil {
		t.Fatal(err)
	}
	apply("carol", "join", "claim-owner", "")
	if r.Host != "carol" || r.Phase != "waiting" || r.MatchID == match || db.Results[match].Phase != "finished" {
		t.Fatal("explicit takeover lost previous result or reused match")
	}
}

func TestPlatformTakeoverAtomicallyKeepsNewlyFinishedResult(t *testing.T) {
	s, db, _ := fixture(t)
	ctx := game.WithScope(context.Background(), "app-game")
	reason := "overflow"
	r := &game.Room{ID: "claim-room", Scope: "app-game", Code: "CLAIM1", MatchID: "old-match", Mode: "single", Phase: "playing", Host: "old-owner", Revision: 1, SimulationID: s.Computer.Identity(), Players: []*game.Player{{ID: "old-owner", Left: true, Status: "playing", State: &game.Simulation{Phase: "over", Score: 88, EndReason: &reason}}}}
	if err := db.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.Attach(ctx, "viewer", "viewer-session", r.ID); err != nil {
		t.Fatal(err)
	}
	receipt, err := s.Execute(ctx, "viewer", "viewer", "viewer-session", game.Command{Kind: "join", OperationID: "claim", RoomID: r.ID, MatchID: r.MatchID})
	if err != nil {
		t.Fatal(err)
	}
	result, ok := db.Results[r.MatchID]
	if !ok || result.Phase != "finished" || result.Players[0].Score != 88 {
		t.Fatalf("lost result during claim: %+v", result)
	}
	next, _ := db.Load(ctx, r.ID)
	if receipt.NextMatchID != next.MatchID || receipt.MatchID != r.MatchID || next.Phase != "waiting" || next.Host != "viewer" {
		t.Fatalf("ambiguous takeover receipt: %+v", receipt)
	}
}
