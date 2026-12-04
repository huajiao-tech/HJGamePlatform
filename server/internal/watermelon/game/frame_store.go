package game

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
)

const readFramesSQL = "SELECT user_id,frame_sequence,document FROM watermelon_presentation_frames WHERE room_id=? ORDER BY user_id,frame_sequence"

// The windows are immutable commit metadata, reconstructed from durable state
// on a cold read. They are never a process-local source of correctness.
type frameRange struct {
	First, Last uint64
	Count       int
}
type frameStorageState struct {
	MatchID string
	Windows map[string]frameRange
}
type externalPlayer struct {
	*playerFields
	Frames     []struct{} `json:"frames"`
	FrameStart uint64     `json:"frameStart,omitempty"`
	FrameCount int        `json:"frameCount,omitempty"`
}
type externalRoom struct {
	*roomFields
	Players             []*externalPlayer `json:"players"`
	FrameStorageVersion int               `json:"frameStorageVersion"`
}
type frameMutation struct {
	query     string
	args      []any
	statement *sql.Stmt
}

func marshalFrameRoom(r *Room) ([]byte, *frameStorageState, error) {
	state := &frameStorageState{MatchID: r.MatchID, Windows: make(map[string]frameRange)}
	wire := externalRoom{roomFields: (*roomFields)(r), FrameStorageVersion: 1}
	if r.Players != nil {
		wire.Players = make([]*externalPlayer, len(r.Players))
	}
	for i, p := range r.Players {
		if p == nil {
			continue
		}
		window := frameRange{Last: p.FrameSequence, Count: len(p.Frames)}
		if len(p.Frames) > 0 {
			window.First = p.Frames[0].Sequence
			if window.Count > PresentationWindow || window.First == 0 || window.Last < window.First || window.Last-window.First+1 != uint64(window.Count) {
				return nil, nil, fail("frame_window_mismatch")
			}
			for j, frame := range p.Frames {
				if frame.Sequence != window.First+uint64(j) {
					return nil, nil, fail("frame_window_mismatch")
				}
			}
		}
		state.Windows[p.ID] = window
		player := &externalPlayer{playerFields: (*playerFields)(p), FrameStart: window.First, FrameCount: window.Count}
		if p.Frames != nil {
			player.Frames = []struct{}{}
		}
		wire.Players[i] = player
	}
	data, err := json.Marshal(wire)
	return data, state, err
}

// Read the document and its frame rows from one repeatable-read snapshot.
// Separate autocommit SELECTs can mix revisions when a window is trimmed or a
// match restarts between the two reads. Prepare before BeginTx (also safe with
// a one-connection pool).
func (s *SQLStore) loadStoredRoom(ctx context.Context, query string, args ...any) (*Room, error) {
	document, err := s.statement(ctx, query)
	if err != nil {
		return nil, err
	}
	if s.ClientSimulation {
		return scanRoom(document.QueryRowContext(ctx, args...))
	}
	frames, err := s.statement(ctx, readFramesSQL)
	if err != nil {
		return nil, err
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	r, err := scanRoom(tx.StmtContext(ctx, document).QueryRowContext(ctx, args...))
	if err != nil {
		return nil, err
	}
	if r.frameStorage != nil {
		if err = loadFrameRows(ctx, tx, frames, r); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return r, nil
}

func loadFrameRows(ctx context.Context, tx *sql.Tx, statement *sql.Stmt, r *Room) error {
	players := make(map[string]*Player, len(r.Players))
	for _, p := range r.Players {
		if p == nil {
			continue
		}
		window := r.frameStorage.Windows[p.ID]
		if window.Count < 0 || window.Count > PresentationWindow || (window.Count > 0 && (window.First == 0 || window.Last < window.First || window.Last-window.First+1 != uint64(window.Count))) {
			return fail("frame_window_mismatch")
		}
		if window.Count > 0 {
			p.Frames = make([]PresentationFrame, 0, window.Count)
		}
		players[p.ID] = p
	}
	rows, err := tx.StmtContext(ctx, statement).QueryContext(ctx, r.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var user string
		var sequence uint64
		var data []byte
		if err = rows.Scan(&user, &sequence, &data); err != nil {
			return err
		}
		p := players[user]
		if p == nil {
			return fail("frame_window_mismatch")
		}
		window := r.frameStorage.Windows[user]
		if len(p.Frames) >= window.Count || sequence != window.First+uint64(len(p.Frames)) || !json.Valid(data) {
			return fail("frame_window_mismatch")
		}
		var frame PresentationFrame
		if err = frame.readJSON(data); err != nil {
			return err
		}
		if frame.Sequence != sequence {
			return fail("frame_window_mismatch")
		}
		p.Frames = append(p.Frames, frame)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for id, p := range players {
		if len(p.Frames) != r.frameStorage.Windows[id].Count {
			return fail("frame_window_mismatch")
		}
	}
	return nil
}

// Frame identities are immutable within a match. Only append new identities
// and prune rows outside the exact service-selected 64-frame/160KiB window.
// A legacy room migrates its currently retained frames on its first commit.
func frameMutations(r *Room, current *frameStorageState, before uint64) []frameMutation {
	var mutations []frameMutation
	previous := r.frameStorage
	reset := previous == nil || previous.MatchID != r.MatchID
	if reset && before != 0 {
		mutations = append(mutations, frameMutation{query: "DELETE FROM watermelon_presentation_frames WHERE room_id=?", args: []any{r.ID}})
	} else if !reset {
		var clauses []string
		args := []any{r.ID}
		for _, p := range r.Players {
			if p == nil {
				continue
			}
			old, ok := previous.Windows[p.ID]
			next := current.Windows[p.ID]
			if !ok || old.Count == 0 {
				continue
			}
			if next.Count == 0 {
				clauses = append(clauses, "user_id=?")
				args = append(args, p.ID)
			} else if next.First > old.First {
				clauses = append(clauses, "(user_id=? AND frame_sequence<?)")
				args = append(args, p.ID, next.First)
			}
		}
		for id, old := range previous.Windows {
			if _, ok := current.Windows[id]; !ok && old.Count > 0 {
				clauses = append(clauses, "user_id=?")
				args = append(args, id)
			}
		}
		if len(clauses) > 0 {
			mutations = append(mutations, frameMutation{query: "DELETE FROM watermelon_presentation_frames WHERE room_id=? AND (" + strings.Join(clauses, " OR ") + ")", args: args})
		}
	}
	var values []string
	var args []any
	for _, p := range r.Players {
		if p == nil {
			continue
		}
		var after uint64
		if !reset {
			after = previous.Windows[p.ID].Last
		}
		for _, frame := range p.Frames {
			if frame.Sequence <= after {
				continue
			}
			values = append(values, "(?,?,?,?)")
			args = append(args, r.ID, p.ID, frame.Sequence, []byte(frame.encoded))
		}
	}
	if len(values) > 0 {
		mutations = append(mutations, frameMutation{query: "INSERT INTO watermelon_presentation_frames(room_id,user_id,frame_sequence,document) VALUES " + strings.Join(values, ","), args: args})
	}
	return mutations
}
