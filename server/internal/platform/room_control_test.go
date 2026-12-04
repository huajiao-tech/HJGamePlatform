package platform

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestRoomControlWireContract(t *testing.T) {
	for _, reason := range []string{"host_ended", "empty_mic", "business_room_closed", "start_compensated", "release_drained"} {
		q := RoomControlRequest{"9223372036854775807", "房间_α", reason}
		if !q.valid(true) {
			t.Fatal("valid close rejected")
		}
	}
	for _, q := range []RoomControlRequest{{"01", "room", "host_ended"}, {"9223372036854775808", "room", "host_ended"}, {"1", "x\n", "host_ended"}, {"1", strings.Repeat("界", 43), "host_ended"}, {"1", "room", "maintenance"}, {"1", "room", ""}} {
		if q.valid(true) {
			t.Fatal("invalid close accepted")
		}
	}
	r := RoomControlResult{GameID: "1", RoomID: "room", State: "closed", OperationID: "close_id", ClosedAt: 1792252800000}
	raw, e := json.Marshal(r)
	if e != nil {
		t.Fatal(e)
	}
	var decoded map[string]json.RawMessage
	if json.Unmarshal(raw, &decoded) != nil {
		t.Fatal("invalid response")
	}
	if string(decoded["cancelled_round_ids"]) != "[]" || string(decoded["closed_at"]) != "1792252800000" {
		t.Fatalf("Live-incompatible response: %s", raw)
	}
	var roundtrip RoomControlResult
	if Decode(raw, &roundtrip) != nil || roundtrip.OperationID != r.OperationID || roundtrip.Cancelled == nil || !roundtrip.closedFor(RoomControlRequest{GameID: "1", RoomID: "room"}) {
		t.Fatal("closed receipt cannot roundtrip")
	}
	bad := roundtrip
	bad.Cancelled = nil
	if bad.closedFor(RoomControlRequest{GameID: "1", RoomID: "room"}) {
		t.Fatal("corrupt stored receipt accepted")
	}
	r.State = "not_found"
	raw, _ = json.Marshal(r)
	var info map[string]any
	_ = json.Unmarshal(raw, &info)
	if _, ok := info["cancelled_round_ids"]; ok {
		t.Fatal("query fabricated cancellation data")
	}
	if _, e := expectedSchemaSource(roomControlSchema, 2); e != nil {
		t.Fatal(e)
	}
}
