package demo

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestImmutableWebReleaseAndStartupIntegrity(t *testing.T) {
	source := t.TempDir()
	root := t.TempDir()
	for name, body := range map[string]string{"index.html": "<html>game</html>", "billiards-core.wasm": "\x00asmfixture"} {
		if e := os.WriteFile(filepath.Join(source, name), []byte(body), 0644); e != nil {
			t.Fatal(e)
		}
	}
	r, e := BuildRelease(source, root, strings.Repeat("a", 40), demoOrigin)
	if e != nil {
		t.Fatal(e)
	}
	if r.Resource.Size <= 0 || len(r.ID) != 64 || !strings.Contains(r.Entry, r.ID) {
		t.Fatal("incomplete release identity", r)
	}
	if _, e = ValidateReleases(root); e != nil {
		t.Fatal(e)
	}
	again, e := BuildRelease(source, root, strings.Repeat("a", 40), demoOrigin)
	if e != nil || again.Resource != r.Resource {
		t.Fatal("same source changed immutable ZIP", e)
	}
	if e = os.WriteFile(filepath.Join(root, "releases", r.ID, "index.html"), []byte("tampered"), 0644); e != nil {
		t.Fatal(e)
	}
	if _, e = ValidateReleases(root); e == nil {
		t.Fatal("tampered expanded content accepted")
	}
}

func TestWebReleaseRejectsSymlinkAndPreservesPrevious(t *testing.T) {
	source := t.TempDir()
	root := t.TempDir()
	os.WriteFile(filepath.Join(source, "index.html"), []byte("one"), 0644)
	a, e := BuildRelease(source, root, strings.Repeat("a", 40), demoOrigin)
	if e != nil {
		t.Fatal(e)
	}
	os.WriteFile(filepath.Join(source, "index.html"), []byte("two"), 0644)
	b, e := BuildRelease(source, root, strings.Repeat("b", 40), demoOrigin)
	if e != nil || a.ID == b.ID {
		t.Fatal(e)
	}
	releases, e := ValidateReleases(root)
	if e != nil || len(releases) != 2 {
		t.Fatal("previous release was lost", e)
	}
	os.Symlink("/etc/hosts", filepath.Join(source, "escape"))
	if _, e = BuildRelease(source, root, strings.Repeat("c", 40), demoOrigin); e == nil {
		t.Fatal("external symlink packaged")
	}
}

func TestUploadedArchiveImportRetainsExactBytesAndRejectsTampering(t *testing.T) {
	source, built, imported := t.TempDir(), t.TempDir(), t.TempDir()
	os.WriteFile(filepath.Join(source, "index.html"), []byte("actual export"), 0644)
	r, e := BuildRelease(source, built, strings.Repeat("c", 40), demoOrigin)
	if e != nil {
		t.Fatal(e)
	}
	path := filepath.Join(built, "releases", r.ID, "game.zip")
	if e = ImportRelease(path, imported, r); e != nil {
		t.Fatal(e)
	}
	if e = ImportRelease(path, imported, r); e != nil {
		t.Fatal("idempotent import", e)
	}
	raw, _ := os.ReadFile(path)
	raw[len(raw)/2] ^= 1
	corrupt := filepath.Join(t.TempDir(), "corrupt.zip")
	os.WriteFile(corrupt, raw, 0644)
	if e = ImportRelease(corrupt, t.TempDir(), r); e == nil {
		t.Fatal("corrupted upload accepted")
	}
	releases, e := ValidateReleases(imported)
	if e != nil || len(releases) != 1 || releases[0] != r {
		t.Fatal("exact release changed", e)
	}
}

func TestDeriveUploadedReleaseReproducesReviewedBuild(t *testing.T) {
	source := t.TempDir()
	root := t.TempDir()
	expectedRoot := t.TempDir()
	os.WriteFile(filepath.Join(source, "index.html"), []byte("unchanged Cocos export"), 0644)
	os.WriteFile(filepath.Join(source, "billiards-core.wasm"), []byte("same wasm"), 0644)
	original, e := BuildRelease(source, root, strings.Repeat("d", 40), demoOrigin)
	if e != nil {
		t.Fatal(e)
	}
	expected, e := BuildRelease(source, expectedRoot, strings.Repeat("e", 40), demoOrigin)
	if e != nil {
		t.Fatal(e)
	}
	foreign := expected
	foreign.Resource.URL = strings.Replace(expected.Resource.URL, demoOrigin, "https://other.example.com", 1)
	if err := DeriveRelease(root, original.ID, strings.Repeat("e", 40), foreign); err == nil {
		t.Fatal("derived release origin differs from its reviewed source")
	}
	if e = DeriveRelease(root, original.ID, strings.Repeat("e", 40), expected); e != nil {
		t.Fatal(e)
	}
	r, e := ValidateReleases(root)
	if e != nil || len(r) != 2 || r[0] != expected || r[1] != original {
		t.Fatal("exact reviewed ZIP or previous release changed", e)
	}
	expected.Resource.SHA256 = strings.Repeat("0", 64)
	if e = DeriveRelease(root, original.ID, strings.Repeat("e", 40), expected); e == nil {
		t.Fatal("wrong expected ZIP digest accepted")
	}
}
