package httpapi

import (
	"context"
	"database/sql"
	"testing"

	"billiards.local/server/internal/watermelon/game"
)

// Real SQL triggers expose needless row churn, and also verify that failed
// membership/receipt writes roll back the room revision and roster together.
func testMembershipDelta(t *testing.T, db *sql.DB) {
	ctx := context.Background()
	for _, statement := range []string{
		"CREATE TABLE watermelon_membership_audit (kind VARBINARY(8) NOT NULL)",
		"CREATE TRIGGER watermelon_membership_insert AFTER INSERT ON watermelon_players FOR EACH ROW INSERT INTO watermelon_membership_audit VALUES ('insert')",
		"CREATE TRIGGER watermelon_membership_delete AFTER DELETE ON watermelon_players FOR EACH ROW INSERT INTO watermelon_membership_audit VALUES ('delete')",
	} {
		if _, err := db.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		for _, statement := range []string{
			"DROP TRIGGER watermelon_membership_insert", "DROP TRIGGER watermelon_membership_delete",
			"DROP TABLE watermelon_membership_audit",
			"DELETE FROM watermelon_players WHERE room_id IN ('membership-a','membership-b')",
			"DELETE FROM watermelon_rooms WHERE room_id IN ('membership-a','membership-b')",
		} {
			if _, err := db.ExecContext(ctx, statement); err != nil {
				t.Error(err)
			}
		}
	})
	store := &game.SQLStore{DB: db}
	r := &game.Room{ID: "membership-a", Code: "MEM001", Revision: 1, Phase: "waiting", Players: []*game.Player{
		{ID: "member-1", Status: "waiting"}, {ID: "member-2", Status: "waiting"},
	}}
	if err := store.Commit(ctx, 0, r, nil); err != nil {
		t.Fatal(err)
	}
	counts := func(wantInsert, wantDelete int) {
		t.Helper()
		var inserted, deleted int
		if err := db.QueryRowContext(ctx, "SELECT COALESCE(SUM(kind='insert'),0),COALESCE(SUM(kind='delete'),0) FROM watermelon_membership_audit").Scan(&inserted, &deleted); err != nil {
			t.Fatal(err)
		}
		if inserted != wantInsert || deleted != wantDelete {
			t.Fatalf("membership churn: insert=%d delete=%d, want %d/%d", inserted, deleted, wantInsert, wantDelete)
		}
	}
	counts(2, 0)
	r.Revision++
	r.Players[0].Ready = true // An ordinary state update must not rewrite seats.
	if err := store.Commit(ctx, 1, r, nil); err != nil {
		t.Fatal(err)
	}
	counts(2, 0)
	r.Revision++
	r.Players[0].Left = true
	r.Players = append(r.Players, &game.Player{ID: "member-3", Status: "waiting"})
	if err := store.Commit(ctx, 2, r, nil); err != nil {
		t.Fatal(err)
	}
	counts(3, 1)
	if _, err := store.ForUser(ctx, "member-1"); err != game.ErrNotFound {
		t.Fatalf("departed member retained its seat: %v", err)
	}
	r2 := &game.Room{ID: "membership-b", Code: "MEM002", Revision: 1, Phase: "waiting", Players: []*game.Player{{ID: "member-2", Status: "waiting"}}}
	if err := store.Commit(ctx, 0, r2, nil); err == nil {
		t.Fatal("one player acquired seats in two rooms")
	}
	if _, err := store.Load(ctx, r2.ID); err != game.ErrNotFound {
		t.Fatalf("conflicting membership committed a partial room: %v", err)
	}
	r.Revision++
	r.Players[1].Left = true
	if err := store.Commit(ctx, 2, r, nil); err != game.ErrConflict {
		t.Fatalf("stale room revision was accepted: %v", err)
	}
	counts(3, 1)
	current, err := store.Load(ctx, r.ID)
	if err != nil || current.Revision != 3 || current.Players[1].Left {
		t.Fatalf("conflict changed durable roster: %+v %v", current, err)
	}
}
