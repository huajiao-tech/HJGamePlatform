package harmonyassets

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const fixtureOrigin = "https://demo.example.test:9443"
const fixtureEngine = "cocos-3.8.8-Harmony-fixture"

func archiveFixture(t *testing.T, game, minimum string, schema int, corrupt bool) []byte {
	t.Helper()
	var archive bytes.Buffer
	w := zip.NewWriter(&archive)
	var files []map[string]any
	for _, name := range []string{"bundle/index.js", "bundle/cc.config.json"} {
		raw := []byte(name)
		entry, err := w.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = entry.Write(raw); err != nil {
			t.Fatal(err)
		}
		digest := sha256.Sum256(raw)
		if corrupt {
			digest = sha256.Sum256([]byte("different"))
		}
		files = append(files, map[string]any{"path": name, "size": len(raw), "sha256": hex.EncodeToString(digest[:])})
	}
	entry, err := w.Create("manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	err = json.NewEncoder(entry).Encode(map[string]any{
		"schemaVersion": schema, "gameId": game, "bundleName": game, "minSdkVersion": minimum,
		"version": "0.4.2", "runtimeApiVersion": 1, "entryScene": "main", "files": files,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err = w.Close(); err != nil {
		t.Fatal(err)
	}
	return archive.Bytes()
}

func writeFixture(t *testing.T, directory, name string, data []byte) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(directory, name), data, 0600); err != nil {
		t.Fatal(err)
	}
}

func assetsDirectory(t *testing.T) string {
	t.Helper()
	directory := t.TempDir()
	writeFixture(t, directory, manifestName, []byte(`{"platform":"harmony","variant":"release","trackedSourceDirty":false,"sdkVersion":"0.4.2","engineBuildId":"`+fixtureEngine+`"}`))
	for _, game := range names {
		writeFixture(t, directory, game+".zip", archiveFixture(t, game, "0.4.1", 4, false))
	}
	return directory
}

func TestLoadsAndServesOnlyTheHashedHarmonyAssets(t *testing.T) {
	directory := assetsDirectory(t)
	assets, err := Load(directory, fixtureOrigin)
	if err != nil || assets.SDKVersion != "0.4.2" {
		t.Fatalf("valid Harmony assembly rejected: %v", err)
	}
	for _, game := range names {
		want, err := os.ReadFile(filepath.Join(directory, game+".zip"))
		if err != nil {
			t.Fatal(err)
		}
		resource := assets.Resource(game)
		sum := sha256.Sum256(want)
		wantHash := hex.EncodeToString(sum[:])
		if resource.Platform != "harmony" || resource.Size != int64(len(want)) || resource.SHA256 != wantHash ||
			resource.URL != fixtureOrigin+Prefix+game+"/"+wantHash+"/game.zip" {
			t.Fatalf("grant does not describe %s archive", game)
		}
		// A file replacement after startup never changes the bytes at the old hash URL.
		writeFixture(t, directory, game+".zip", []byte("replaced"))
		response := httptest.NewRecorder()
		assets.ServeHTTP(response, httptest.NewRequest(http.MethodGet, resource.URL, nil))
		if response.Code != 200 || response.Header().Get("Content-Type") != "application/zip" || !bytes.Equal(response.Body.Bytes(), want) {
			t.Fatalf("unexpected bytes or headers for %s", game)
		}
		response = httptest.NewRecorder()
		assets.ServeHTTP(response, httptest.NewRequest(http.MethodHead, resource.URL, nil))
		if response.Code != 200 || response.Body.Len() != 0 {
			t.Fatalf("unexpected HEAD for %s", game)
		}
		response = httptest.NewRecorder()
		assets.ServeHTTP(response, httptest.NewRequest(http.MethodGet, strings.Replace(resource.URL, wantHash, strings.Repeat("0", 64), 1), nil))
		if response.Code != http.StatusNotFound {
			t.Fatalf("served an unknown digest for %s", game)
		}
	}
}

func TestRefusesWrongGameVersionSchemaAndMalformedResources(t *testing.T) {
	for _, test := range []struct {
		name, game, minimum string
		schema              int
		corrupt             bool
	}{
		{"different game", "watermelon", "0.4.1", 4, false},
		{"newer SDK required", "gomoku", "0.4.3", 4, false},
		{"legacy manifest", "gomoku", "0.4.1", 3, false},
		{"different file digest", "gomoku", "0.4.1", 4, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			directory := assetsDirectory(t)
			writeFixture(t, directory, "gomoku.zip", archiveFixture(t, test.game, test.minimum, test.schema, test.corrupt))
			if _, err := Load(directory, fixtureOrigin); err == nil {
				t.Fatal("incompatible Harmony resource was accepted")
			}
		})
	}
	for _, origin := range []string{"http://example.test", "https://example.test/", "https://user@example.test", "https://example.test?query"} {
		if _, err := Load(t.TempDir(), origin); err == nil || !strings.Contains(err.Error(), "HTTPS origin") {
			t.Fatalf("unexpected origin validation for %q: %v", origin, err)
		}
	}
}
