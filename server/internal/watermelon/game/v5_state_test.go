package game

import (
	"encoding/json"
	"testing"
)

func TestV5StateRoundTripAndPrivateProjection(t *testing.T) {
	var state Simulation
	raw := []byte(`{"schema":3,"rulesVersion":5,"phase":"playing","ticks":24,"nextDropTick":0,"shakeUntilTick":0,"shakeProtected":true,"pendingRemoval":{"id":7,"operationId":"hammer-original","startedTick":12,"impactTick":60},"endReason":null,"fruits":[{"id":7,"level":2,"x":100,"y":80,"vx":0,"vy":0,"angle":0,"angularVelocity":0,"bornAt":0}]}`)
	if err := json.Unmarshal(raw, &state); err != nil {
		t.Fatal(err)
	}
	encoded, _ := json.Marshal(state)
	var roundTrip map[string]json.RawMessage
	_ = json.Unmarshal(encoded, &roundTrip)
	for _, key := range []string{"shakeProtected", "pendingRemoval", "endReason"} {
		if _, ok := roundTrip[key]; !ok {
			t.Fatalf("persisted v5 state dropped %s", key)
		}
	}
	room := &Room{MatchID: "match", Players: []*Player{{ID: "u0", Status: "playing", State: &state}}}
	view := room.Private("u0")
	if !view.ShakeProtected || view.PendingRemoval == nil || view.PendingRemoval.OperationID != "hammer-original" || view.PendingRemoval.ImpactTick != 60 || view.EndReason != nil {
		t.Fatal("private recovery fields lost their values")
	}
	if view.CanDrop {
		t.Fatal("pending authoritative hammer allowed a drop")
	}
	private, _ := json.Marshal(view)
	var projection map[string]json.RawMessage
	_ = json.Unmarshal(private, &projection)
	for _, key := range []string{"shakeProtected", "pendingRemoval", "endReason"} {
		if _, ok := projection[key]; !ok {
			t.Fatalf("private recovery projection dropped %s", key)
		}
	}
	if _, ok := projection["dangerProgress"]; ok {
		t.Fatal("legacy overflow progress survived v5")
	}
}

func TestV5PresentationPreservesDeferredOperationID(t *testing.T) {
	service := &Service{}
	player := &Player{ID: "u0"}
	room := &Room{MatchID: "match"}
	service.presentation(room, player, []PresentationFrame{{Ticks: 48, Events: []PresentationEvent{{Type: "remove_cancel", OperationID: "hammer-original"}}}}, "leave-current")
	if got := decodedFrame(t, player.Frames[0]).Events[0].OperationID; got != "hammer-original" {
		t.Fatalf("deferred event operation overwritten: %q", got)
	}
}
