package httpapi

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"billiards.local/server/internal/watermelon/game"
)

// Owned sequential fixture: it alone changes the frame table or installs
// failure triggers. All state, window rows and receipts must roll back together.
func testIncrementalFrameStorage(t *testing.T, db *sql.DB) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var database string
	if err := db.QueryRowContext(ctx, "SELECT DATABASE()").Scan(&database); err != nil || !game.LocalDatabase(database) {
		t.Fatal("owned database required", err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.ExecContext(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	var count int
	if err := db.QueryRowContext(ctx, "SELECT COUNT(*) FROM watermelon_presentation_frames").Scan(&count); err != nil || count != 0 {
		t.Fatal("frame migration fixture must start empty", err)
	}
	exec("DROP TABLE watermelon_presentation_frames")
	if game.CheckSchema(ctx, db) == nil {
		t.Fatal("startup accepted a missing frame table")
	}
	upgrade, err := os.ReadFile("../../../db/game-control/11-watermelon-presentation-frames.sql")
	if err != nil {
		t.Fatal(err)
	}
	apply := func() {
		t.Helper()
		for _, query := range strings.Split(string(upgrade), ";") {
			if strings.TrimSpace(query) != "" {
				exec(query)
			}
		}
		if err := game.CheckSchema(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	apply()
	frame := func(seq uint64) game.PresentationFrame {
		fruits := make([]game.VisibleFruit, 20)
		for i := range fruits {
			fruits[i] = game.VisibleFruit{ID: i + 1, Level: i % 5, X: float64(i * 7), Y: 40}
		}
		return game.PresentationFrame{Sequence: seq, Ticks: int64(seq * 3), Fruits: fruits, Events: []game.PresentationEvent{{EventID: fmt.Sprintf("match:player:%d:0", seq), Type: "merge"}}}
	}
	r := &game.Room{ID: "frame-room", Code: "FRM001", MatchID: "frame-match", Revision: 1, Phase: "playing"}
	for _, id := range []string{"frame-a", "frame-b"} {
		p := &game.Player{ID: id, Status: "playing", Session: "owned", State: &game.Simulation{Ticks: 192}, FrameSequence: 64}
		for seq := uint64(1); seq <= 64; seq++ {
			p.Frames = append(p.Frames, frame(seq))
		}
		r.Players = append(r.Players, p)
	}
	legacy, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	exec("INSERT INTO watermelon_rooms(room_id,code,revision,document) VALUES(?,?,?,?)", r.ID, r.Code, r.Revision, legacy)
	for _, p := range r.Players {
		exec("INSERT INTO watermelon_players(user_id,room_id) VALUES(?,?)", p.ID, r.ID)
	}
	store := &game.SQLStore{DB: db}
	assertRoom := func(want *game.Room) {
		t.Helper()
		cold := &game.SQLStore{DB: db}
		for name, load := range map[string]func() (*game.Room, error){
			"id":     func() (*game.Room, error) { return cold.Load(ctx, want.ID) },
			"code":   func() (*game.Room, error) { return cold.ByCode(ctx, want.Code) },
			"player": func() (*game.Room, error) { return cold.ForUser(ctx, want.Players[0].ID) },
		} {
			got, e := load()
			if e != nil {
				t.Fatal(name, e)
			}
			expected, _ := json.Marshal(want)
			actual, _ := json.Marshal(got)
			if !bytes.Equal(expected, actual) {
				t.Fatalf("%s cold restore differs", name)
			}
			for _, p := range want.Players {
				for _, cursor := range []game.PresentationCursor{{}, {MatchID: want.MatchID, Sequence: p.FrameSequence - 1, Initialized: true}, {MatchID: want.MatchID, Sequence: 1, Initialized: true}} {
					a, ac, ae := game.PresentationView(want.Private(p.ID), cursor, false)
					b, bc, be := game.PresentationView(got.Private(p.ID), cursor, false)
					aw, _ := json.Marshal(a)
					bw, _ := json.Marshal(b)
					if ae != nil || be != nil || ac != bc || !bytes.Equal(aw, bw) {
						t.Fatal("reconnect/watch cursor changed", name, ae, be)
					}
				}
			}
		}
	}
	assertRoom(r) // New code reads old embedded JSON before migration.
	r, err = store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	commit := func(candidate *game.Room, op string) error {
		return store.Commit(ctx, candidate.Revision-1, candidate, &game.Operation{User: candidate.Players[0].ID, ID: op, Hash: bytes.Repeat([]byte{1}, 32), Receipt: game.Receipt{Revision: candidate.Revision}})
	}
	r.Revision++
	exec("CREATE TRIGGER fail_legacy_frame_receipt BEFORE INSERT ON watermelon_operations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='owned legacy migration failure'")
	if err = commit(r, "frame-migration"); err == nil {
		t.Fatal("failed migration accepted")
	}
	var legacyAfter []byte
	if err = db.QueryRowContext(ctx, "SELECT document FROM watermelon_rooms WHERE room_id=?", r.ID).Scan(&legacyAfter); err != nil || !bytes.Equal(legacyAfter, legacy) {
		t.Fatal("failed migration changed legacy state", err)
	}
	if err = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM watermelon_presentation_frames WHERE room_id=?", r.ID).Scan(&count); err != nil || count != 0 {
		t.Fatal("failed migration left frames", count, err)
	}
	exec("DROP TRIGGER fail_legacy_frame_receipt")
	if err = commit(r, "frame-migration"); err != nil {
		t.Fatal(err)
	}
	assertRoom(r)
	var stateBytes int
	if err = db.QueryRowContext(ctx, "SELECT OCTET_LENGTH(document) FROM watermelon_rooms WHERE room_id=?", r.ID).Scan(&stateBytes); err != nil {
		t.Fatal(err)
	}
	if stateBytes*5 >= len(legacy) {
		t.Fatalf("history still embedded: legacy=%d state=%d", len(legacy), stateBytes)
	}
	t.Logf("legacy document=%d bytes, external state=%d bytes", len(legacy), stateBytes)
	frameID := func(seq uint64) int64 {
		t.Helper()
		var id int64
		if e := db.QueryRowContext(ctx, "SELECT id FROM watermelon_presentation_frames WHERE room_id=? AND user_id=? AND frame_sequence=?", r.ID, r.Players[0].ID, seq).Scan(&id); e != nil {
			t.Fatal(e)
		}
		return id
	}
	originalID := frameID(10)
	apply() // Repeating the additive migration must retain rows and state.
	if frameID(10) != originalID {
		t.Fatal("repeated migration replaced data")
	}
	appendFrames := func(candidate *game.Room, n int) {
		for _, p := range candidate.Players {
			for range n {
				p.FrameSequence++
				p.Frames = append(p.Frames, frame(p.FrameSequence))
			}
			if len(p.Frames) > game.PresentationWindow {
				p.Frames = p.Frames[len(p.Frames)-game.PresentationWindow:]
			}
		}
	}
	appendFrames(r, 2)
	r.Revision++
	if err = commit(r, "frame-delta"); err != nil {
		t.Fatal(err)
	}
	if frameID(10) != originalID {
		t.Fatal("unchanged frame was rewritten")
	}
	var deltaRows, deltaFrameBytes, deltaStateBytes int
	if err = db.QueryRowContext(ctx, "SELECT COUNT(*),SUM(OCTET_LENGTH(document)) FROM watermelon_presentation_frames WHERE room_id=? AND frame_sequence>64", r.ID).Scan(&deltaRows, &deltaFrameBytes); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRowContext(ctx, "SELECT OCTET_LENGTH(document) FROM watermelon_rooms WHERE room_id=?", r.ID).Scan(&deltaStateBytes); err != nil {
		t.Fatal(err)
	}
	if deltaRows != 4 || (deltaFrameBytes+deltaStateBytes)*8 >= len(legacy) {
		t.Fatal("two new frames per player did not reduce the BLOB write payload", deltaRows, deltaFrameBytes, deltaStateBytes)
	}
	t.Logf("delta BLOB payload: state=%d frames=%d total=%d bytes; old full document=%d bytes (SQL protocol/index/redo overhead excluded)", deltaStateBytes, deltaFrameBytes, deltaStateBytes+deltaFrameBytes, len(legacy))
	if err = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM watermelon_presentation_frames WHERE room_id=?", r.ID).Scan(&count); err != nil || count != 128 {
		t.Fatal("window did not stay at 64 per player", count, err)
	}
	assertRoom(r)
	exec("CREATE TRIGGER fail_frame_insert BEFORE INSERT ON watermelon_presentation_frames FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='owned frame insert failure'")
	r.Revision++
	if err = commit(r, "frame-heartbeat"); err != nil {
		t.Fatal("unchanged frame window wrote rows", err)
	}
	stable := r
	candidate, err := store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	appendFrames(candidate, 2)
	candidate.Revision++
	if err = commit(candidate, "frame-insert-failure"); err == nil {
		t.Fatal("frame insert failure accepted")
	}
	assertRoom(stable)
	if _, err = store.Operation(ctx, candidate.Players[0].ID, "frame-insert-failure"); !errors.Is(err, game.ErrNotFound) {
		t.Fatal("failed frame insert left a receipt", err)
	}
	exec("DROP TRIGGER fail_frame_insert")
	if err = commit(candidate, "frame-insert-failure"); err != nil {
		t.Fatal("same candidate cannot retry after rollback", err)
	}
	r = candidate
	stable = r
	exec("CREATE TRIGGER fail_frame_receipt BEFORE INSERT ON watermelon_operations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='owned receipt failure'")
	candidate, err = store.Load(ctx, r.ID)
	if err != nil {
		t.Fatal(err)
	}
	appendFrames(candidate, 2)
	candidate.Revision++
	if err = commit(candidate, "frame-receipt-failure"); err == nil {
		t.Fatal("receipt failure accepted")
	}
	assertRoom(stable)
	if frameID(10) != originalID {
		t.Fatal("rollback rewrote stable history")
	}
	exec("DROP TRIGGER fail_frame_receipt")
	if err = commit(candidate, "frame-receipt-failure"); err != nil {
		t.Fatal(err)
	}
	r = candidate

	// No read may mix a room revision with a later trimmed frame window.
	reader := &game.SQLStore{DB: db}
	var wg sync.WaitGroup
	failures := make(chan error, 1)
	wg.Go(func() {
		for range 40 {
			got, e := reader.ByCode(ctx, r.Code)
			if e != nil {
				failures <- e
				return
			}
			for _, p := range got.Players {
				if len(p.Frames) != 64 || p.Frames[63].Sequence != p.FrameSequence || p.Frames[0].Sequence+63 != p.FrameSequence {
					failures <- fmt.Errorf("mixed document/frame revisions")
					return
				}
			}
		}
	})
	for i := range 20 {
		appendFrames(r, 1)
		r.Revision++
		if err = commit(r, fmt.Sprintf("frame-concurrent-%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	wg.Wait()
	select {
	case e := <-failures:
		t.Fatal(e)
	default:
	}
	assertRoom(r)

	// A one-room table legitimately favors ALL. Use several room partitions
	// and fresh statistics to assess the existing composite identity index.
	for i := range 12 {
		exec("INSERT INTO watermelon_presentation_frames(room_id,user_id,frame_sequence,document) SELECT ?,user_id,frame_sequence,document FROM watermelon_presentation_frames WHERE room_id=?", fmt.Sprintf("frame-plan-%d", i), r.ID)
	}
	rows, err := db.QueryContext(ctx, "ANALYZE TABLE watermelon_presentation_frames")
	if err != nil {
		t.Fatal(err)
	}
	if err = rows.Close(); err != nil {
		t.Fatal(err)
	}
	for _, query := range []string{
		"SELECT user_id,frame_sequence,document FROM watermelon_presentation_frames WHERE room_id='frame-room' ORDER BY user_id,frame_sequence",
		"DELETE FROM watermelon_presentation_frames WHERE room_id='frame-room' AND ((user_id='frame-a' AND frame_sequence<40) OR (user_id='frame-b' AND frame_sequence<40))",
	} {
		var plan string
		if err = db.QueryRowContext(ctx, "EXPLAIN FORMAT=JSON "+query).Scan(&plan); err != nil {
			t.Fatal(err)
		}
		t.Log("frame SQL plan:", plan)
		if !regexp.MustCompile(`"key"\s*:\s*"uniq_room_player_frame"`).MatchString(plan) {
			t.Fatal("frame query cannot use the room/player/sequence index")
		}
	}
	for i := range 12 {
		exec("DELETE FROM watermelon_presentation_frames WHERE room_id=?", fmt.Sprintf("frame-plan-%d", i))
	}
	// A new match reuses sequence 1; all previous-match rows must disappear.
	r.MatchID = "frame-next-match"
	for _, p := range r.Players {
		p.Frames = []game.PresentationFrame{frame(1)}
		p.FrameSequence = 1
	}
	r.Revision++
	if err = commit(r, "frame-next-match"); err != nil {
		t.Fatal(err)
	}
	assertRoom(r)
	if err = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM watermelon_presentation_frames WHERE room_id=?", r.ID).Scan(&count); err != nil || count != 2 {
		t.Fatal("old-match frame rows survived", count, err)
	}
	r.Players = r.Players[:1]
	r.Revision++
	if err = commit(r, "frame-remove-player"); err != nil {
		t.Fatal(err)
	}
	if err = db.QueryRowContext(ctx, "SELECT COUNT(*) FROM watermelon_presentation_frames WHERE room_id=?", r.ID).Scan(&count); err != nil || count != 1 {
		t.Fatal("removed player's frames survived", count, err)
	}
	assertRoom(r)
	exec("DELETE FROM watermelon_players WHERE room_id=?", r.ID)
	exec("DELETE FROM watermelon_presentation_frames WHERE room_id=?", r.ID)
	exec("DELETE FROM watermelon_operations WHERE user_id IN ('frame-a','frame-b')")
	exec("DELETE FROM watermelon_rooms WHERE room_id=?", r.ID)
}
