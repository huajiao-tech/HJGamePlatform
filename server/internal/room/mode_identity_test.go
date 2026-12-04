package room

import "testing"

func TestCurrentModeRequiresExactComputationIdentity(t *testing.T) {
	v := currentVersions()
	if !currentMode(v) {
		t.Fatal("current mode rejected")
	}
	v.SimulationId = ""
	if currentMode(v) {
		t.Fatal("missing computation identity accepted")
	}
	v.SimulationId = "sim-other"
	if currentMode(v) {
		t.Fatal("different computation identity accepted")
	}
	if currentMode(nil) {
		t.Fatal("nil mode accepted")
	}
}
