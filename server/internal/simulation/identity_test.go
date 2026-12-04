package simulation

import (
	pb "billiards.local/server/gen/worker/v1"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestComputationIdentityDescribesBuildInputs(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	data, err := os.ReadFile(filepath.Join(root, "core/simulation-id.json"))
	if err != nil {
		t.Fatal(err)
	}
	var manifest struct {
		SimulationID string   `json:"simulationId"`
		Inputs       []string `json:"inputs"`
	}
	if err = json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	hash := sha256.New()
	for _, name := range manifest.Inputs {
		contents, e := os.ReadFile(filepath.Join(root, name))
		if e != nil {
			t.Fatal(e)
		}
		hash.Write([]byte(name))
		hash.Write([]byte{0})
		hash.Write(contents)
		hash.Write([]byte{0})
	}
	actual := "sim-" + hex.EncodeToString(hash.Sum(nil))
	if actual != ID || manifest.SimulationID != ID {
		t.Fatal("stale simulation identity; run scripts/generate-simulation-id.py")
	}
	for _, name := range []string{"core/include/billiards/simulation_id.h", "game/assets/scripts/SimulationIdentity.ts"} {
		contents, e := os.ReadFile(filepath.Join(root, name))
		if e != nil {
			t.Fatal(e)
		}
		if !bytes.Contains(contents, []byte(`"`+ID+`"`)) {
			t.Fatalf("stale identity in %s", name)
		}
	}
}
func TestVersionEnvelopeUsesProtoJSON(t *testing.T) {
	original := &pb.Versions{Protocol: 1, Physics: 4, Rules: 1, Table: 3, SimulationId: ID}
	data, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(data, []byte(`"simulationId"`)) || bytes.Contains(data, []byte(`"simulation_id"`)) {
		t.Fatal(string(data))
	}
	var restored pb.Versions
	if err = json.Unmarshal(data, &restored); err != nil {
		t.Fatal(err)
	}
	if restored.SimulationId != ID {
		t.Fatal("lost simulation identity")
	}
	if json.Unmarshal([]byte(`{"unknown":1}`), &restored) == nil {
		t.Fatal("unknown version field accepted")
	}
}
