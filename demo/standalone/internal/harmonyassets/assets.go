package harmonyassets

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"example.com/game-platform-demo/internal/demo"
)

const PackageID = "dev.gameplatform.demo.harmony"
const Prefix = "/demo/web/harmony/"
const maxArchive = 64 << 20
const maxManifest = 512 << 10
const manifestName = "sdk-manifest.json"

var names = []string{"billiards", "gomoku", "watermelon"}
var version = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
var sceneName = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

type Assets struct {
	SDKVersion string
	resources  map[string]demo.Resource
	payloads   map[string][]byte
}

func (a *Assets) Resource(game string) demo.Resource { return a.resources[game] }

func ExactHTTPSOrigin(value string) bool {
	u, err := url.Parse(value)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && value == "https://"+u.Host && !strings.ContainsAny(u.Host, ";\\")
}

func Load(directory, origin string) (*Assets, error) {
	if !filepath.IsAbs(directory) || !ExactHTTPSOrigin(origin) {
		return nil, errors.New("Harmony assets require an absolute directory and exact public HTTPS origin")
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, fmt.Errorf("open Harmony assets: %w", err)
	}
	defer root.Close()
	raw, err := readRegular(root, manifestName, maxManifest)
	if err != nil {
		return nil, fmt.Errorf("read Harmony SDK manifest: %w", err)
	}
	var sdk struct {
		Platform    string `json:"platform"`
		Variant     string `json:"variant"`
		Version     string `json:"sdkVersion"`
		Engine      string `json:"engineBuildId"`
		SourceDirty *bool  `json:"trackedSourceDirty"`
	}
	if json.Unmarshal(raw, &sdk) != nil || sdk.Platform != "harmony" || sdk.Variant != "release" || sdk.SourceDirty == nil || *sdk.SourceDirty ||
		!version.MatchString(sdk.Version) || sdk.Engine == "" || len(sdk.Engine) > 256 {
		return nil, errors.New("expected a clean Harmony Release SDK manifest")
	}
	a := &Assets{SDKVersion: sdk.Version, resources: make(map[string]demo.Resource), payloads: make(map[string][]byte)}
	for _, name := range names {
		archive, err := readRegular(root, name+".zip", maxArchive)
		if err != nil {
			return nil, fmt.Errorf("read Harmony %s ZIP: %w", name, err)
		}
		if err := verifyArchive(archive, name, sdk.Version); err != nil {
			return nil, fmt.Errorf("Harmony %s ZIP: %w", name, err)
		}
		sum := sha256.Sum256(archive)
		hash := hex.EncodeToString(sum[:])
		route := Prefix + name + "/" + hash + "/game.zip"
		a.resources[name] = demo.Resource{URL: origin + route, Size: int64(len(archive)), SHA256: hash, Platform: "harmony"}
		a.payloads[route] = archive
	}
	return a, nil
}

func readRegular(root *os.Root, name string, limit int64) ([]byte, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > limit {
		return nil, errors.New("expected a bounded regular file")
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil || int64(len(raw)) != info.Size() {
		return nil, errors.New("resource changed or could not be read")
	}
	return raw, nil
}

func sdkMeetsMinimum(actual, minimum string) bool {
	if !version.MatchString(actual) || !version.MatchString(minimum) {
		return false
	}
	score := func(value string) (int, bool) {
		result := 0
		for _, part := range strings.Split(value, ".") {
			component, err := strconv.Atoi(part)
			if err != nil || component > 999 {
				return 0, false
			}
			result = result*1000 + component
		}
		return result, true
	}
	sdk, sdkValid := score(actual)
	floor, floorValid := score(minimum)
	return sdkValid && floorValid && sdk >= floor
}

func verifyArchive(raw []byte, game, sdkVersion string) error {
	archive, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil || len(archive.File) > 1024 {
		return errors.New("invalid resource ZIP")
	}
	files := make(map[string]*zip.File, len(archive.File))
	var size uint64
	for _, file := range archive.File {
		name := file.Name
		if !file.Mode().IsRegular() || !fs.ValidPath(name) || strings.ContainsAny(name, "\\:%") || files[name] != nil ||
			file.UncompressedSize64 > 16<<20 || (name != "manifest.json" && !strings.HasPrefix(name, "bundle/")) {
			return errors.New("invalid resource entry")
		}
		files[name] = file
		size += file.UncompressedSize64
		if size > maxArchive {
			return errors.New("expanded resource ZIP is oversized")
		}
	}
	descriptor := files["manifest.json"]
	if descriptor == nil || descriptor.UncompressedSize64 > maxManifest || files["bundle/index.js"] == nil || files["bundle/cc.config.json"] == nil {
		return errors.New("missing resource manifest or Bundle entry")
	}
	stream, err := descriptor.Open()
	if err != nil {
		return err
	}
	manifest, err := io.ReadAll(io.LimitReader(stream, maxManifest+1))
	stream.Close()
	var content struct {
		Schema   int             `json:"schemaVersion"`
		Game     string          `json:"gameId"`
		Bundle   string          `json:"bundleName"`
		Platform json.RawMessage `json:"platform"`
		Engine   json.RawMessage `json:"engineBuildId"`
		Minimum  string          `json:"minSdkVersion"`
		Version  string          `json:"version"`
		Entry    string          `json:"entryScene"`
		Runtime  int             `json:"runtimeApiVersion"`
		Files    []struct {
			Path string `json:"path"`
			Size uint64 `json:"size"`
			Hash string `json:"sha256"`
		} `json:"files"`
	}
	if err != nil || len(manifest) > maxManifest || json.Unmarshal(manifest, &content) != nil || content.Schema != 4 || content.Game != game ||
		content.Bundle != game || content.Platform != nil || content.Engine != nil || !version.MatchString(content.Version) ||
		!sdkMeetsMinimum(sdkVersion, content.Minimum) || !sceneName.MatchString(content.Entry) || content.Runtime != 1 || len(content.Files)+1 != len(files) {
		return errors.New("expected an independent schema 4 resource within the Harmony SDK version range")
	}
	delete(files, "manifest.json")
	for _, entry := range content.Files {
		file := files[entry.Path]
		if file == nil || file.UncompressedSize64 != entry.Size {
			return errors.New("resource entry missing or size mismatch")
		}
		stream, err := file.Open()
		if err != nil {
			return err
		}
		hash := sha256.New()
		n, err := io.Copy(hash, io.LimitReader(stream, int64(entry.Size)+1))
		stream.Close()
		if err != nil || uint64(n) != entry.Size || hex.EncodeToString(hash.Sum(nil)) != entry.Hash {
			return errors.New("resource file digest mismatch")
		}
		delete(files, entry.Path)
	}
	return nil
}

func (a *Assets) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	archive, ok := a.payloads[r.URL.Path]
	if !ok || r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.RawPath != "" || (r.Method != http.MethodGet && r.Method != http.MethodHead) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	http.ServeContent(w, r, "game.zip", time.Time{}, bytes.NewReader(archive))
}
