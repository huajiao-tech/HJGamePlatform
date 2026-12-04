package gomoku

import (
	"reflect"
	"testing"

	"billiards.local/server/internal/gamecontract"
)

func TestDescriptorSupportsStandardHarmonyRuntime(t *testing.T) {
	actual := (*Module)(nil).Descriptor()
	expected := gamecontract.Descriptor{Name: "gomoku", Version: "1", Platforms: []string{"android", "ios", "harmony"}}
	if !reflect.DeepEqual(actual, expected) {
		t.Fatalf("Gomoku platform descriptor differs: %#v", actual)
	}
}

func TestDescriptorSupportsWebWhenEnabled(t *testing.T) {
	actual := (&Module{}).EnableWeb().Descriptor()
	if !reflect.DeepEqual(actual.Platforms, []string{"android", "ios", "harmony", "web"}) {
		t.Fatalf("Standalone Gomoku platforms differ: %v", actual.Platforms)
	}
}
