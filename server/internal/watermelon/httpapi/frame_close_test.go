package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"testing"

	"billiards.local/server/internal/watermelon/game"
)

// Runs sequentially in the existing owned MySQL lifecycle fixture. Failure
// triggers must never share a database with concurrent game tests.
func testCloseFrameCleanup(t *testing.T, db *sql.DB) {
	ctx := context.Background()
	store := &game.SQLStore{DB: db}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	room := &game.Room{ID: "frame-close-room", Code: "FCL001", MatchID: "frame-close-match", Revision: 1, Phase: "playing"}
	other := &game.Room{ID: "frame-close-other", Code: "FCL002", MatchID: "frame-close-other-match", Revision: 1, Phase: "playing"}
	t.Cleanup(func() {
		for _, name := range []string{"fail_close_frame_delete", "fail_close_member_delete"} {
			exec("DROP TRIGGER IF EXISTS " + name)
		}
		for _, r := range []*game.Room{room, other} {
			exec("DELETE FROM watermelon_players WHERE room_id=?", r.ID)
			exec("DELETE FROM watermelon_presentation_frames WHERE room_id=?", r.ID)
			exec("DELETE FROM watermelon_operations WHERE user_id=?", r.ID+"-player")
			exec("DELETE FROM watermelon_results WHERE room_id=?", r.ID)
			exec("DELETE FROM watermelon_rooms WHERE room_id=?", r.ID)
		}
	})
	for _, r := range []*game.Room{room, other} {
		p := &game.Player{ID: r.ID + "-player", Status: "playing", FrameSequence: 1,
			State: &game.Simulation{Ticks: 3}, Frames: []game.PresentationFrame{{Sequence: 1, Ticks: 3, Fruits: []game.VisibleFruit{}, Events: []game.PresentationEvent{}}}}
		r.Players, r.Host = []*game.Player{p}, p.ID
		op := &game.Operation{User: p.ID, ID: "preserved-operation", Hash: bytes.Repeat([]byte{1}, 32), Receipt: game.Receipt{Revision: 1, RoomID: r.ID, MatchID: r.MatchID}}
		if err := store.Commit(ctx, 0, r, op); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO watermelon_results(match_id,room_id,document) VALUES(?,?,?)", "frame-close-old-result", room.ID, []byte(`{"preserved":true}`))
	read := func(query string, args ...any) []byte {
		t.Helper()
		var data []byte
		if err := db.QueryRowContext(ctx, query, args...).Scan(&data); err != nil {
			t.Fatal(err)
		}
		return data
	}
	count := func(table, id string) int {
		t.Helper()
		var n int
		if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+table+" WHERE room_id=?", id).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	document := read("SELECT document FROM watermelon_rooms WHERE room_id=?", room.ID)
	receipt := read("SELECT receipt FROM watermelon_operations WHERE user_id=? AND operation_id=?", room.Players[0].ID, "preserved-operation")
	result := read("SELECT document FROM watermelon_results WHERE match_id=?", "frame-close-old-result")
	frame := read("SELECT document FROM watermelon_presentation_frames WHERE room_id=?", room.ID)
	assertPreserved := func() {
		t.Helper()
		if !bytes.Equal(receipt, read("SELECT receipt FROM watermelon_operations WHERE user_id=? AND operation_id=?", room.Players[0].ID, "preserved-operation")) ||
			!bytes.Equal(result, read("SELECT document FROM watermelon_results WHERE match_id=?", "frame-close-old-result")) || count("watermelon_results", room.ID) != 1 {
			t.Fatal("closing changed a receipt or a completed result")
		}
		if count("watermelon_presentation_frames", other.ID) != 1 || count("watermelon_players", other.ID) != 1 {
			t.Fatal("closing affected another room")
		}
		if r, err := store.Load(ctx, other.ID); err != nil || r.Phase != "playing" || len(r.Players[0].Frames) != 1 {
			t.Fatal("another room no longer restores", err)
		}
	}
	assertOpen := func() {
		t.Helper()
		if !bytes.Equal(document, read("SELECT document FROM watermelon_rooms WHERE room_id=?", room.ID)) ||
			count("watermelon_presentation_frames", room.ID) != 1 || count("watermelon_players", room.ID) != 1 {
			t.Fatal("failed/rolled-back close changed durable room state")
		}
		if r, err := store.Load(ctx, room.ID); err != nil || r.Phase != "playing" || len(r.Players[0].Frames) != 1 {
			t.Fatal("rolled-back room no longer restores", err)
		}
		assertPreserved()
	}
	closeRoom := func(commit bool) ([]string, error) {
		t.Helper()
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			return nil, err
		}
		defer tx.Rollback()
		cancelled, err := store.ClosePlatformRoomTx(ctx, tx, room.ID)
		if err != nil {
			return nil, err
		}
		if commit {
			err = tx.Commit()
		}
		return cancelled, err
	}
	var plan string
	if err := db.QueryRowContext(ctx, "EXPLAIN FORMAT=JSON DELETE FROM watermelon_presentation_frames WHERE room_id=?", room.ID).Scan(&plan); err != nil {
		t.Fatal(err)
	}
	t.Log("close frame delete plan:", plan)
	for _, failure := range []struct{ name, table string }{{"fail_close_frame_delete", "watermelon_presentation_frames"}, {"fail_close_member_delete", "watermelon_players"}} {
		exec("CREATE TRIGGER " + failure.name + " BEFORE DELETE ON " + failure.table + " FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='owned close cleanup failure'")
		_, err := closeRoom(true)
		exec("DROP TRIGGER " + failure.name)
		if err == nil {
			t.Fatal("close accepted a failed delete", failure.table)
		}
		assertOpen()
	}
	if _, err := closeRoom(false); err != nil {
		t.Fatal(err)
	}
	assertOpen()
	cancelled, err := closeRoom(true)
	if err != nil || len(cancelled) != 1 || cancelled[0] != room.MatchID {
		t.Fatal("close did not cancel the active match", cancelled, err)
	}
	closed, err := store.Load(ctx, room.ID)
	if err != nil || closed.Phase != "closed" || closed.Players[0].Status != "cancelled" || closed.Players[0].Reason != "instance_closed" ||
		len(closed.Players[0].Frames) != 0 || count("watermelon_presentation_frames", room.ID) != 0 || count("watermelon_players", room.ID) != 0 {
		t.Fatal("close left presentation frames or membership", err)
	}
	assertPreserved()
	// Reproduce an old already-closed room's leftover window. Repeated close
	// must remove it without inventing another cancellation or room revision.
	exec("INSERT INTO watermelon_presentation_frames(room_id,user_id,frame_sequence,document) VALUES(?,?,?,?)", room.ID, room.Players[0].ID, 1, frame)
	cancelled, err = closeRoom(true)
	if err != nil || len(cancelled) != 0 || count("watermelon_presentation_frames", room.ID) != 0 {
		t.Fatal("repeated close retained old presentation frames", cancelled, err)
	}
	again, err := store.Load(ctx, room.ID)
	if err != nil || again.Revision != closed.Revision {
		t.Fatal("repeated close changed the room revision", err)
	}
	assertPreserved()
}
