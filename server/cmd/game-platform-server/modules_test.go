package main

import (
	"reflect"
	"testing"
)

func TestInstalledModuleDefinitions(t *testing.T) {
	if len(installedModules) != 3 {
		t.Fatal("expected billiards, gomoku and watermelon")
	}
	for _, name := range []string{"billiards", "gomoku", "watermelon"} {
		definition, ok := installedModules[name]
		if !ok || definition.descriptor.Name != name || definition.descriptor.Version != "1" || definition.build == nil {
			t.Fatalf("incomplete module %s", name)
		}
	}
	g := installedModules["gomoku"].descriptor
	if !reflect.DeepEqual(g.Platforms, []string{"android", "ios", "harmony"}) {
		t.Fatal("native clients must share the installed Gomoku module")
	}
	if _, ok := installedModules["unknown"]; ok {
		t.Fatal("unknown code must not be registerable")
	}
}

func TestRuntimeModuleIsolation(t *testing.T) {
	for _, tc := range []struct {
		environment, disabled string
		wantGomoku, wantError bool
	}{
		{"test", "", true, false},
		{"prod", "false", true, false},
		{"test", "true", false, false},
		{"prod", "true", false, true},
		{"test", "1", false, true},
	} {
		t.Run(tc.environment+"/"+tc.disabled, func(t *testing.T) {
			modules, err := runtimeModules(tc.environment, tc.disabled)
			if (err != nil) != tc.wantError {
				t.Fatalf("unexpected selection error: %v", err)
			}
			if tc.wantError {
				return
			}
			if _, ok := modules["gomoku"]; ok != tc.wantGomoku {
				t.Fatal("Gomoku runtime isolation failed")
			}
			if _, ok := modules["billiards"]; !ok {
				t.Fatal("billiards must remain available")
			}
			delete(modules, "billiards")
			if _, ok := installedModules["billiards"]; !ok {
				t.Fatal("runtime selection mutated installed definitions")
			}
		})
	}
}

func TestBilliardsRoleOnlyInstallsBilliards(t *testing.T) {
	modules, err := runtimeModules("test", "")
	if err != nil {
		t.Fatal(err)
	}
	unified, err := selectModulesForRole(modules, "unified")
	if err != nil || len(unified) != 3 {
		t.Fatal("unified role lost original modules", err)
	}
	isolated, err := selectModulesForRole(modules, "billiards")
	if err != nil || len(isolated) != 1 || isolated["billiards"].build == nil {
		t.Fatal("billiards role includes another game", err)
	}
	if _, err := selectModulesForRole(modules, "unknown"); err == nil {
		t.Fatal("unknown role accepted")
	}
}
