package platform

import (
	"billiards.local/server/internal/gamecontract"
	"encoding/base64"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestControlIdentityScopes(t *testing.T) {
	a := Scope{Environment: "test", AppID: "10000001", GameID: "9223372036854775807", RoomID: "room/中文", UID: "用户/甲"}
	b := a
	b.GameID = "1"
	b.RoomID = "other"
	if actorKey(a) != actorKey(b) {
		t.Fatal("user identity depends on game or room")
	}
	for _, change := range []func(*Scope){func(s *Scope) { s.AppID = "10000002" }, func(s *Scope) { s.Environment = "prod" }, func(s *Scope) { s.UID = "用户/乙" }} {
		b = a
		change(&b)
		if actorKey(a) == actorKey(b) {
			t.Fatal("user scope alias")
		}
	}
	if roomKey(a, 0) == roomKey(a, 1) {
		t.Fatal("room generation alias")
	}
	b = a
	b.GameID = "1"
	if roomKey(a, 0) == roomKey(b, 0) {
		t.Fatal("game alias")
	}
	if identity("x", "a/b", "c") == identity("x", "a", "b/c") {
		t.Fatal("delimiter alias")
	}
	if len(actorKey(a)) > 64 || !safeID.MatchString(actorKey(a)) || len(roomKey(a, 0)) > 64 || !safeID.MatchString(roomKey(a, 0)) {
		t.Fatal("module identity exceeds constraints")
	}
}

func TestInlineSecretsAndSummary(t *testing.T) {
	for _, raw := range [][]byte{make([]byte, 31), make([]byte, 33)} {
		if _, e := decodeSecret(base64.StdEncoding.EncodeToString(raw)); e == nil {
			t.Fatal("invalid length")
		}
	}
	valid := base64.StdEncoding.EncodeToString(make([]byte, 32))
	for _, value := range []string{valid + "\n", " " + valid, strings.TrimRight(valid, "="), valid[:42] + "B="} {
		if _, e := decodeSecret(value); e == nil {
			t.Fatal("noncanonical secret")
		}
	}
	a := Application{ID: "10000001", TokenEncryptionKey: "private-marker", CommunicationKey: CommunicationKey{SecretBase64: "other-marker"}}
	for _, value := range ApplicationSummary(a) {
		if value == "private-marker" || value == "other-marker" {
			t.Fatal("summary exposed material")
		}
	}
}

func TestControlBusinessDependencyBoundary(t *testing.T) {
	check := func(dir string, forbidImports bool) {
		entries, e := os.ReadDir(dir)
		if e != nil {
			t.Fatal(e)
		}
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
				continue
			}
			path := filepath.Join(dir, entry.Name())
			f, e := parser.ParseFile(token.NewFileSet(), path, nil, 0)
			if e != nil {
				t.Fatal(e)
			}
			if forbidImports {
				for _, imp := range f.Imports {
					value, _ := strconv.Unquote(imp.Path.Value)
					for _, name := range []string{"/internal/room", "/internal/compute", "/internal/cue"} {
						if strings.HasSuffix(value, name) {
							t.Fatalf("control imports business package: %s", path)
						}
					}
				}
			}
			if !forbidImports {
				ast.Inspect(f, func(n ast.Node) bool {
					literal, ok := n.(*ast.BasicLit)
					if ok && literal.Kind == token.STRING {
						value, _ := strconv.Unquote(literal.Value)
						if strings.Contains(value, "gp_") {
							t.Errorf("business contains control storage literal: %s", path)
						}
					}
					return true
				})
			}
		}
	}
	check(".", true)
	check("../room", false)
}

func TestControlAssemblyRejectsAmbiguousRelease(t *testing.T) {
	module := &counterModule{}
	s := &Service{Store: &Store{}, Callbacks: NewCallbacks(nil), Modules: map[string]gamecontract.Module{module.Name(): module}, Environment: "test", Now: time.Now, Release: Release{ID: "release-test", Combinations: map[Platform][]Versions{"android": {{SDK: "2.0.0", Runtime: "2.0.0", Resource: "2.0.0", HostContract: 2}}}}}
	if e := s.CheckConfiguration(); e != nil {
		t.Fatal(e)
	}
	s.Modules["wrong-name"] = module
	if s.CheckConfiguration() == nil {
		t.Fatal("ambiguous module accepted")
	}
	delete(s.Modules, "wrong-name")
	s.Release.Combinations = nil
	if s.CheckConfiguration() == nil {
		t.Fatal("empty compatibility policy accepted")
	}
}

type descriptorOverride struct {
	gamecontract.Module
	descriptor gamecontract.Descriptor
}

func (m descriptorOverride) Descriptor() gamecontract.Descriptor { return m.descriptor }
func TestControlRejectsInvalidInstalledDescriptor(t *testing.T) {
	module := &counterModule{}
	for _, d := range []gamecontract.Descriptor{
		{Name: "wrong", Version: "1", Platforms: []string{"android"}},
		{Name: module.Name(), Version: "", Platforms: []string{"android"}},
		{Name: module.Name(), Version: "1"},
	} {
		s := &Service{Store: &Store{}, Callbacks: NewCallbacks(nil), Modules: map[string]gamecontract.Module{module.Name(): descriptorOverride{module, d}}, Environment: "test", Now: time.Now, Release: Release{ID: "fixture", Combinations: map[Platform][]Versions{"android": {{SDK: "2.0.0", Runtime: "2.0.0", Resource: "2.0.0", HostContract: 2}}}}}
		if s.CheckConfiguration() == nil {
			t.Fatal("invalid installed descriptor accepted")
		}
	}
}
