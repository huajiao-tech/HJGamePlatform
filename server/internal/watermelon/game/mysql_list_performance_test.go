//go:build watermelon_load

package game_test

import (
	"context"
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"billiards.local/server/internal/room"
	"billiards.local/server/internal/watermelon/game"
)

func TestMySQLRoomListPredicateOrder(t *testing.T) {
	file := os.Getenv("WATERMELON_TEST_DSN_FILE")
	if file == "" {
		t.Skip("owned MySQL required")
	}
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	db, err := room.Open(ctx, strings.TrimSpace(string(raw)))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := game.Bootstrap(ctx, db); err != nil {
		t.Fatal(err)
	}
	store := &game.SQLStore{DB: db}
	frame := game.PresentationFrame{Sequence: 1, Ticks: 600, Events: []game.PresentationEvent{}}
	for i := range 40 {
		frame.Fruits = append(frame.Fruits, game.VisibleFruit{ID: i + 1, Level: i % 5, X: float64(i * 10), Y: 50})
	}
	for _, id := range []string{"member", "playing-orphan", "closed-orphan"} {
		r := &game.Room{ID: id, Code: id[:6], Revision: 1, Phase: "playing", Players: []*game.Player{}}
		if id == "closed-orphan" {
			r.Phase = "closed"
		}
		if id == "member" {
			for i := range 8 {
				p := &game.Player{ID: string(rune('a' + i)), State: &game.Simulation{}}
				for range 64 {
					p.Frames = append(p.Frames, frame)
				}
				r.Players = append(r.Players, p)
			}
		}
		if err := store.Commit(ctx, 0, r, nil); err != nil {
			t.Fatal(err)
		}
	}
	queries := []struct{ name, sql string }{
		{"document-first", `SELECT room_id FROM watermelon_rooms WHERE JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4),'$.phase'))='playing' OR room_id IN (SELECT room_id FROM watermelon_players) ORDER BY room_id`},
		{"membership-first", `SELECT room_id FROM watermelon_rooms WHERE room_id IN (SELECT room_id FROM watermelon_players) OR JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4),'$.phase'))='playing' ORDER BY room_id`},
	}
	for _, q := range queries {
		started := time.Now()
		for range 100 {
			rows, err := db.QueryContext(ctx, q.sql)
			if err != nil {
				t.Fatal(err)
			}
			var ids []string
			for rows.Next() {
				var id string
				if err := rows.Scan(&id); err != nil {
					t.Fatal(err)
				}
				ids = append(ids, id)
			}
			err = rows.Err()
			rows.Close()
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Equal(ids, []string{"member", "playing-orphan"}) {
				t.Fatal(ids)
			}
		}
		t.Log(q.name, "100queries", time.Since(started))
		rows, err := db.QueryContext(ctx, "EXPLAIN ANALYZE "+q.sql)
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var plan string
			if err := rows.Scan(&plan); err != nil {
				t.Fatal(err)
			}
			data, _ := json.Marshal(plan)
			t.Log(q.name, string(data))
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, query := range []string{
		"SELECT revision FROM watermelon_rooms WHERE room_id=?",
		"SELECT document FROM watermelon_rooms WHERE room_id=?",
	} {
		rows, err := db.QueryContext(ctx, "EXPLAIN ANALYZE "+query, "member")
		if err != nil {
			t.Fatal(err)
		}
		for rows.Next() {
			var plan string
			if err := rows.Scan(&plan); err != nil {
				t.Fatal(err)
			}
			t.Log(query, plan)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
}
