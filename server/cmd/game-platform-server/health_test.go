package main

import (
	"encoding/json"
	"testing"

	"billiards.local/server/internal/compute"
)

func TestHealthSnapshotReportsWatermelonHandoff(t *testing.T) {
	encoded, err := json.Marshal(healthSnapshot(compute.ReleaseHealth{}, "release-test", []string{"gomoku"}, "unified", true))
	if err != nil {
		t.Fatal(err)
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(encoded, &body); err != nil {
		t.Fatal(err)
	}
	if _, present := body["watermelon"]; present || string(body["watermelon_split"]) != "true" || string(body["role"]) != `"unified"` {
		t.Fatalf("unexpected Watermelon health: %s", encoded)
	}
	if string(body["service"]) != `"game-platform-server"` || string(body["release_id"]) != `"release-test"` || string(body["disabled_modules"]) != `["gomoku"]` {
		t.Fatalf("original health identity changed: %s", encoded)
	}
}
