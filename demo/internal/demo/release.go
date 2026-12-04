package demo

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type FileDigest struct {
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}
type Resource struct {
	URL      string `json:"url"`
	Size     int64  `json:"size"`
	SHA256   string `json:"sha256"`
	Platform string `json:"platform"`
}
type WebRelease struct {
	ID       string   `json:"release_id"`
	Entry    string   `json:"entry"`
	Resource Resource `json:"resource"`
	GameID   string   `json:"mg_id,omitempty"`
}

func (r WebRelease) gameID() string {
	if r.GameID == "" {
		return GameID
	}
	return r.GameID
}

type WebManifest struct {
	Schema    int                   `json:"schema"`
	Game      string                `json:"mg_id"`
	SourceSHA string                `json:"source_sha"`
	Bridge    string                `json:"bridge_version"`
	Tools     map[string]string     `json:"tools"`
	Files     map[string]FileDigest `json:"files"`
}

func digestReader(r io.Reader) (FileDigest, error) {
	h := sha256.New()
	n, e := io.Copy(h, r)
	return FileDigest{n, hex.EncodeToString(h.Sum(nil))}, e
}
func digestFile(path string) (FileDigest, error) {
	f, e := os.Open(path)
	if e != nil {
		return FileDigest{}, e
	}
	defer f.Close()
	return digestReader(f)
}
func invalidRelease() error { return errors.New("invalid or inconsistent immutable Web release") }

var sha256Pattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func validEntry(name string) bool {
	return fs.ValidPath(name) && !strings.ContainsAny(name, "\\%\x00") && name != "."
}
func readMapping(root string) ([]WebRelease, error) {
	raw, e := os.ReadFile(filepath.Join(root, "web-releases.json"))
	if errors.Is(e, fs.ErrNotExist) {
		return []WebRelease{}, nil
	}
	if e != nil {
		return nil, e
	}
	var releases []WebRelease
	if len(raw) > 65536 || json.Unmarshal(raw, &releases) != nil || len(releases) > 8 {
		return nil, invalidRelease()
	}
	return releases, nil
}

func BuildRelease(source, root, sourceSHA, origin string) (WebRelease, error) {
	return BuildWebRelease(source, root, sourceSHA, origin, false)
}

// BuildWebRelease hashes files, creates the ZIP once and expands that exact ZIP.
func BuildWebRelease(source, root, sourceSHA, origin string, standalone bool) (WebRelease, error) {
	return BuildGameWebRelease(source, root, sourceSHA, origin, standalone, GameID)
}

func BuildGameWebRelease(source, root, sourceSHA, origin string, standalone bool, gameID string) (WebRelease, error) {
	if _, err := parseHTTPSOrigin(origin); err != nil || !supportsGame(gameID, standalone) || !regexp.MustCompile(`^[0-9a-f]{40}$`).MatchString(sourceSHA) {
		return WebRelease{}, invalidRelease()
	}
	m := WebManifest{Schema: 1, Game: gameID, SourceSHA: sourceSHA, Bridge: "0.1.0", Tools: map[string]string{"creator": "3.8.8", "node": "20", "clang": "22.1.8", "wasm_linker": "NDK28-LLD19", "host_contract": "2", "protocol": "2"}, Files: map[string]FileDigest{}}
	if standalone {
		delete(m.Tools, "clang")
		delete(m.Tools, "wasm_linker")
		if gameID == GameID {
			m.Tools["billiards_client_core"] = "bundle-typescript"
		}
	}
	e := filepath.WalkDir(source, func(path string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if d.IsDir() {
			return nil
		}
		name, e := filepath.Rel(source, path)
		name = filepath.ToSlash(name)
		if e != nil || !validEntry(name) || d.Type()&os.ModeSymlink != 0 || name == "manifest.json" || name == "game.zip" {
			return invalidRelease()
		}
		info, e := d.Info()
		if e != nil || !info.Mode().IsRegular() {
			return invalidRelease()
		}
		v, e := digestFile(path)
		if e != nil {
			return e
		}
		m.Files[name] = v
		return nil
	})
	if e != nil {
		return WebRelease{}, e
	}
	if _, ok := m.Files["index.html"]; !ok {
		return WebRelease{}, invalidRelease()
	}
	raw, _ := json.MarshalIndent(m, "", "  ")
	raw = append(raw, '\n')
	hash := sha256.Sum256(raw)
	id := hex.EncodeToString(hash[:])
	base := "/demo/web/releases/" + id + "/"
	release := WebRelease{ID: id, Entry: base + "index.html", Resource: Resource{URL: origin + base + "game.zip", Platform: "web"}}
	if standalone && gameID != GameID {
		release.GameID = gameID
	}
	if e = os.MkdirAll(root, 0755); e != nil {
		return release, e
	}
	existing, e := readMapping(root)
	if e != nil {
		return release, e
	}
	for _, old := range existing {
		if old.ID == id {
			if _, e = ValidateReleases(root); e != nil {
				return release, e
			}
			if old.Resource.URL != release.Resource.URL {
				return release, invalidRelease()
			}
			return old, nil
		}
	}
	temp, e := os.MkdirTemp(root, ".release-")
	if e != nil {
		return release, e
	}
	defer os.RemoveAll(temp)
	f, e := os.Create(filepath.Join(temp, "game.zip"))
	if e != nil {
		return release, e
	}
	z := zip.NewWriter(f)
	names := []string{}
	for name := range m.Files {
		names = append(names, name)
	}
	names = append(names, "manifest.json")
	sort.Strings(names)
	for _, name := range names {
		header := &zip.FileHeader{Name: name, Method: zip.Deflate}
		header.SetModTime(time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC))
		header.SetMode(0644)
		w, err := z.CreateHeader(header)
		if err != nil {
			e = err
			break
		}
		if name == "manifest.json" {
			_, e = w.Write(raw)
		} else {
			var input *os.File
			input, e = os.Open(filepath.Join(source, filepath.FromSlash(name)))
			if e == nil {
				_, e = io.Copy(w, input)
				input.Close()
			}
		}
		if e != nil {
			break
		}
	}
	ze := z.Close()
	fe := f.Close()
	if e != nil {
		return release, e
	}
	if ze != nil {
		return release, ze
	}
	if fe != nil {
		return release, fe
	}
	d, e := digestFile(filepath.Join(temp, "game.zip"))
	if e != nil || d.Size > 64*1024*1024 || d.Size <= 0 {
		return release, invalidRelease()
	}
	release.Resource.Size = d.Size
	release.Resource.SHA256 = d.SHA256
	archive, e := zip.OpenReader(filepath.Join(temp, "game.zip"))
	if e != nil {
		return release, e
	}
	for _, entry := range archive.File {
		path := filepath.Join(temp, filepath.FromSlash(entry.Name))
		if e = os.MkdirAll(filepath.Dir(path), 0755); e != nil {
			break
		}
		var input io.ReadCloser
		input, e = entry.Open()
		if e != nil {
			break
		}
		var output *os.File
		output, e = os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if e == nil {
			_, e = io.Copy(output, input)
			output.Close()
		}
		input.Close()
		if e != nil {
			break
		}
	}
	archive.Close()
	if e != nil {
		return release, e
	}
	final := filepath.Join(root, "releases", id)
	if _, e = os.Stat(final); !errors.Is(e, fs.ErrNotExist) {
		return release, invalidRelease()
	}
	if e = os.MkdirAll(filepath.Dir(final), 0755); e != nil {
		return release, e
	}
	if e = os.Rename(temp, final); e != nil {
		return release, e
	}
	existing = append([]WebRelease{release}, existing...)
	if len(existing) > 8 {
		return release, errors.New("Web release mapping capacity reached; retain reviewed current and previous releases")
	}
	mapping, _ := json.MarshalIndent(existing, "", "  ")
	if e = os.WriteFile(filepath.Join(root, "web-releases.json.tmp"), append(mapping, '\n'), 0644); e != nil {
		return release, e
	}
	if e = os.Rename(filepath.Join(root, "web-releases.json.tmp"), filepath.Join(root, "web-releases.json")); e != nil {
		return release, e
	}
	_, e = ValidateReleases(root)
	return release, e
}
func ValidateReleases(root string) ([]WebRelease, error) {
	releases, e := readMapping(root)
	if e != nil || len(releases) == 0 {
		return nil, invalidRelease()
	}
	seen := map[string]bool{}
	for _, r := range releases {
		base := "/demo/web/releases/" + r.ID + "/"
		if !sha256Pattern.MatchString(r.ID) || seen[r.ID] || r.Entry != base+"index.html" || r.Resource.Platform != "web" || !strings.HasPrefix(r.Resource.URL, "https://") || !strings.HasSuffix(r.Resource.URL, base+"game.zip") || r.Resource.Size <= 0 || r.Resource.Size > 64*1024*1024 || !sha256Pattern.MatchString(r.Resource.SHA256) {
			return nil, invalidRelease()
		}
		seen[r.ID] = true
		dir := filepath.Join(root, "releases", r.ID)
		raw, e := os.ReadFile(filepath.Join(dir, "manifest.json"))
		if e != nil || len(raw) > 4*1024*1024 {
			return nil, invalidRelease()
		}
		hash := sha256.Sum256(raw)
		if hex.EncodeToString(hash[:]) != r.ID {
			return nil, invalidRelease()
		}
		var manifest WebManifest
		if json.Unmarshal(raw, &manifest) != nil || manifest.Schema != 1 || !supportsGame(r.gameID(), true) || manifest.Game != r.gameID() || manifest.Bridge != "0.1.0" || len(manifest.Files) == 0 {
			return nil, invalidRelease()
		}
		d, e := digestFile(filepath.Join(dir, "game.zip"))
		if e != nil || d.Size != r.Resource.Size || d.SHA256 != r.Resource.SHA256 {
			return nil, invalidRelease()
		}
		archive, e := zip.OpenReader(filepath.Join(dir, "game.zip"))
		if e != nil {
			return nil, e
		}
		err := validateArchive(dir, archive, &manifest, raw)
		archive.Close()
		if err != nil {
			return nil, err
		}
	}
	return releases, nil
}
func validateArchive(dir string, archive *zip.ReadCloser, m *WebManifest, raw []byte) error {
	seen := map[string]bool{}
	var total uint64
	for _, entry := range archive.File {
		if !validEntry(entry.Name) || seen[entry.Name] || !entry.Mode().IsRegular() {
			return invalidRelease()
		}
		seen[entry.Name] = true
		total += entry.UncompressedSize64
		if total > 128*1024*1024 {
			return invalidRelease()
		}
		input, e := entry.Open()
		if e != nil {
			return e
		}
		if entry.Name == "manifest.json" {
			b, e := io.ReadAll(io.LimitReader(input, int64(len(raw)+1)))
			input.Close()
			if e != nil || !bytes.Equal(b, raw) {
				return invalidRelease()
			}
			continue
		}
		want, ok := m.Files[entry.Name]
		if !ok {
			input.Close()
			return invalidRelease()
		}
		got, e := digestReader(input)
		input.Close()
		if e != nil || got != want {
			return invalidRelease()
		}
		path := filepath.Join(dir, filepath.FromSlash(entry.Name))
		info, e := os.Lstat(path)
		if e != nil || !info.Mode().IsRegular() {
			return invalidRelease()
		}
		actual, e := digestFile(path)
		if e != nil || actual != want {
			return invalidRelease()
		}
	}
	if len(seen) != len(m.Files)+1 || !seen["index.html"] || !seen["manifest.json"] {
		return invalidRelease()
	}
	return nil
}

// ImportRelease admits only the reviewed uploaded ZIP, expands that same ZIP,
// validates its manifest and every byte before publishing an immutable mapping.
func ImportRelease(path, root string, release WebRelease) error {
	if !sha256Pattern.MatchString(release.ID) || release.Resource.Size <= 0 || release.Resource.Size > 64*1024*1024 {
		return invalidRelease()
	}
	got, e := digestFile(path)
	if e != nil || got.Size != release.Resource.Size || got.SHA256 != release.Resource.SHA256 {
		return invalidRelease()
	}
	existing, e := readMapping(root)
	if e != nil {
		return e
	}
	if len(existing) > 0 {
		if _, e = ValidateReleases(root); e != nil {
			return e
		}
	}
	for _, old := range existing {
		if old.ID == release.ID {
			if old != release {
				return invalidRelease()
			}
			return nil
		}
	}
	if len(existing) >= 8 {
		return invalidRelease()
	}
	if e = os.MkdirAll(root, 0755); e != nil {
		return e
	}
	stage, e := os.MkdirTemp(root, ".import-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(stage)
	dir := filepath.Join(stage, "releases", release.ID)
	if e = os.MkdirAll(dir, 0755); e != nil {
		return e
	}
	archive, e := zip.OpenReader(path)
	if e != nil {
		return e
	}
	defer archive.Close()
	seen := map[string]bool{}
	var total uint64
	for _, entry := range archive.File {
		if !validEntry(entry.Name) || entry.Name == "game.zip" || !entry.Mode().IsRegular() || seen[entry.Name] {
			return invalidRelease()
		}
		seen[entry.Name] = true
		if entry.UncompressedSize64 > 128*1024*1024-total {
			return invalidRelease()
		}
		total += entry.UncompressedSize64
		dest := filepath.Join(dir, filepath.FromSlash(entry.Name))
		if e = os.MkdirAll(filepath.Dir(dest), 0755); e != nil {
			return e
		}
		input, err := entry.Open()
		if err != nil {
			return err
		}
		output, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if err != nil {
			input.Close()
			return err
		}
		n, copyErr := io.Copy(output, io.LimitReader(input, int64(entry.UncompressedSize64)+1))
		closeErr := output.Close()
		input.Close()
		if copyErr != nil || closeErr != nil || n != int64(entry.UncompressedSize64) {
			return invalidRelease()
		}
	}
	input, e := os.Open(path)
	if e != nil {
		return e
	}
	defer input.Close()
	output, e := os.Create(filepath.Join(dir, "game.zip"))
	if e != nil {
		return e
	}
	_, e = io.Copy(output, input)
	closeErr := output.Close()
	if e != nil {
		return e
	}
	if closeErr != nil {
		return closeErr
	}
	raw, _ := json.Marshal([]WebRelease{release})
	if e = os.WriteFile(filepath.Join(stage, "web-releases.json"), raw, 0644); e != nil {
		return e
	}
	if _, e = ValidateReleases(stage); e != nil {
		return e
	}
	final := filepath.Join(root, "releases", release.ID)
	if _, e = os.Lstat(final); !errors.Is(e, fs.ErrNotExist) {
		return invalidRelease()
	}
	if e = os.MkdirAll(filepath.Dir(final), 0755); e != nil {
		return e
	}
	if e = os.Rename(dir, final); e != nil {
		return e
	}
	existing = append([]WebRelease{release}, existing...)
	raw, _ = json.MarshalIndent(existing, "", "  ")
	if e = os.WriteFile(filepath.Join(root, "web-releases.json.tmp"), append(raw, '\n'), 0644); e != nil {
		return e
	}
	return os.Rename(filepath.Join(root, "web-releases.json.tmp"), filepath.Join(root, "web-releases.json"))
}

// DeriveRelease rebuilds only release metadata from an already validated upload.
// The target must reproduce the independently reviewed complete ZIP byte-for-byte.
func DeriveRelease(root, sourceID, sourceSHA string, expected WebRelease) error {
	targetBase := "/demo/web/releases/" + expected.ID + "/"
	if !sha256Pattern.MatchString(sourceID) || !sha256Pattern.MatchString(expected.ID) || expected.Entry != targetBase+"index.html" {
		return invalidRelease()
	}
	releases, e := ValidateReleases(root)
	if e != nil {
		return e
	}
	origin := ""
	for _, r := range releases {
		if r.ID == sourceID {
			origin = strings.TrimSuffix(r.Resource.URL, "/demo/web/releases/"+r.ID+"/game.zip")
			break
		}
	}
	if _, err := parseHTTPSOrigin(origin); err != nil || expected.Resource.URL != origin+targetBase+"game.zip" {
		return invalidRelease()
	}
	raw, e := os.ReadFile(filepath.Join(root, "releases", sourceID, "manifest.json"))
	if e != nil {
		return e
	}
	var manifest WebManifest
	if json.Unmarshal(raw, &manifest) != nil {
		return invalidRelease()
	}
	source, e := os.MkdirTemp("", "demo-derived-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(source)
	for name := range manifest.Files {
		if !validEntry(name) {
			return invalidRelease()
		}
		target := filepath.Join(source, filepath.FromSlash(name))
		if e = os.MkdirAll(filepath.Dir(target), 0755); e != nil {
			return e
		}
		input, err := os.Open(filepath.Join(root, "releases", sourceID, filepath.FromSlash(name)))
		if err != nil {
			return err
		}
		output, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
		if err != nil {
			input.Close()
			return err
		}
		_, err = io.Copy(output, input)
		closeError := output.Close()
		input.Close()
		if err != nil {
			return err
		}
		if closeError != nil {
			return closeError
		}
	}
	got, e := BuildRelease(source, root, sourceSHA, origin)
	if e != nil {
		return e
	}
	if got != expected {
		return invalidRelease()
	}
	return nil
}
