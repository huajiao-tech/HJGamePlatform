package watermelon

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	game "billiards.local/server/internal/watermelon/game"
)

func TestClientWatchReplaysCoveredDropBeforeCorrection(t *testing.T) {
	ctx := context.Background()
	db := game.NewMemoryStore()
	service := game.NewClientSimulation(db)
	start := time.UnixMilli(1700000000000)
	now := start
	service.Clock = func() time.Time { return now }
	execute := func(command game.Command) *game.Receipt {
		t.Helper()
		receipt, err := service.Execute(ctx, "player", "player", "connection", command)
		if err != nil {
			t.Fatal(err)
		}
		return receipt
	}
	created := execute(game.Command{Kind: "create", OperationID: "create", Mode: "single"})
	load := func() *game.Room {
		t.Helper()
		r, err := db.Load(ctx, created.RoomID)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	r := load()
	checkpoint := game.CheckpointReport{StateSeq: 1, State: game.Simulation{
		Schema: 3, RulesVersion: 5, Seed: r.Seed, Phase: "playing", Fruits: []game.Fruit{},
		NextID: 1, ShakeRemaining: 3, RemoveRemaining: 3, LastMergeTick: -181,
	}}
	submit := func() {
		t.Helper()
		if _, err := service.SubmitCheckpoint(ctx, r.ID, r.MatchID, "player", "connection", checkpoint); err != nil {
			t.Fatal(err)
		}
	}
	submit()
	watch := &stream{subscription: "viewer-subscription"}
	poll := func(watch *stream, read *game.Room) (bool, game.ClientBoard) {
		t.Helper()
		event, err := watch.clientNext(read, "player", "viewer", 292, now)
		if err != nil || event == nil {
			t.Fatalf("watch poll did not send a packet: %v", err)
		}
		var packet struct {
			Reset bool
			Board game.ClientBoard
		}
		if err := json.Unmarshal(event.Payload, &packet); err != nil {
			t.Fatal(err)
		}
		watch.Sent(event)
		return packet.Reset, packet.Board
	}
	if reset, _ := poll(watch, load()); !reset {
		t.Fatal("first watch must receive a baseline")
	}
	x := 200.0
	drop := func(id string, seq uint64, tick int64) {
		t.Helper()
		execute(game.Command{Kind: "drop", OperationID: id, RoomID: r.ID,
			MatchID: r.MatchID, ActionSeq: seq, Tick: &tick, X: &x})
	}
	now = start.Add(600 * time.Millisecond)
	drop("drop-1", 1, 36)
	now = start.Add(990 * time.Millisecond)
	if reset, board := poll(watch, load()); reset || len(board.Actions) != 1 || board.Actions[0].Sequence != 1 || board.CommittedTick != 36 {
		t.Fatalf("first action: reset=%v board=%+v", reset, board)
	}

	now = start.Add(1000 * time.Millisecond)
	drop("drop-2", 2, 60)
	now = start.Add(1025 * time.Millisecond)
	checkpoint.StateSeq, checkpoint.IncludedActionSeq, checkpoint.Tick = 2, 2, 61
	checkpoint.State.Ticks, checkpoint.State.NextDropTick, checkpoint.State.Drops = 61, 83, 2
	submit()
	// The next poll happens after both commits, so the second drop is already
	// covered by the checkpoint but has not yet been sent to this viewer.
	now = start.Add(1035 * time.Millisecond)
	correctionDue := *watch
	correctionDue.lastClientSnapshot = now.Add(-5 * time.Second)
	read := load()
	for _, viewer := range []*stream{watch, &correctionDue} {
		if reset, board := poll(viewer, read); reset || board.State != nil || len(board.Actions) != 1 || board.Actions[0].Sequence != 2 || board.CommittedTick != 61 {
			t.Fatalf("a checkpoint overtook a confirmed action: reset=%v board=%+v", reset, board)
		}
	}
	if reset, board := poll(&correctionDue, read); !reset || board.State == nil || board.IncludedActionSeq != 2 || len(board.Actions) != 0 || board.CommittedTick != 61 {
		t.Fatalf("expected a correction after action replay: reset=%v board=%+v", reset, board)
	}

	// A slow viewer outside the retained window still needs a full baseline.
	watch.cursor.Sequence = 0
	player := read.Player("player")
	player.Actions = player.Actions[1:]
	if reset, board := poll(watch, read); !reset || board.State == nil || board.IncludedActionSeq != 2 {
		t.Fatalf("expired action history did not rebuild: reset=%v board=%+v", reset, board)
	}
}
