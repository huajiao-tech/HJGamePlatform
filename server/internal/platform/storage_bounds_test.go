package platform

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestControlStorageEncodedBoundaries(t *testing.T) {
	for _, limit := range []int{catalogStorageLimit, responseStorageLimit, sessionStorageLimit} {
		// JSON quotes and escaping count towards storage, not only input length.
		if raw, e := marshalStored(strings.Repeat("x", limit-2), limit); e != nil || len(raw) != limit {
			t.Fatal("exact encoded boundary rejected")
		}
		if _, e := marshalStored(strings.Repeat("x", limit-1), limit); e != Invalid {
			t.Fatal("oversized encoded data accepted")
		}
		if _, e := marshalStored(strings.Repeat("<", limit/6+1), limit); e != Invalid {
			t.Fatal("JSON escape expansion ignored")
		}
	}
	if storedBytes(nil, 64, false) || !storedBytes(nil, 64, true) {
		t.Fatal("empty persisted document accepted")
	}
	if validStoredDigest(strings.Repeat("A", 64)) || validStoredDigest(strings.Repeat("a", 63)) || !validStoredDigest(Digest([]byte("ticket"))) {
		t.Fatal("digest storage format")
	}
	vault, e := NewVault(bytes.Repeat([]byte{1}, 32))
	if e != nil {
		t.Fatal(e)
	}
	if _, e := sealStoredToken(vault, "", "scope"); e != Invalid {
		t.Fatal("empty SS token accepted")
	}
	n := tokenStorageLimit - vault.aead.NonceSize() - vault.aead.Overhead()
	token := strings.Repeat("x", n)
	encrypted, e := sealStoredToken(vault, token, "scope")
	if e != nil || len(encrypted) != tokenStorageLimit {
		t.Fatal("cipher boundary rejected")
	}
	if plain, e := vault.open(encrypted, "scope"); e != nil || plain != token {
		t.Fatal("cipher was truncated")
	}
	if _, e := sealStoredToken(vault, token+"x", "scope"); e != Invalid {
		t.Fatal("cipher overhead ignored")
	}
	if _, e := marshalStored(json.RawMessage("{"), catalogStorageLimit); e == nil {
		t.Fatal("invalid encoding accepted")
	}
}
