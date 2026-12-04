package httpapi

import (
	"strings"
	"testing"
	"time"
)

func TestShortCredentialBoundaries(t *testing.T) {
	now := time.Unix(1700000000, 0)
	s := Signer{Key: []byte(strings.Repeat("x", 32)), Now: func() time.Time { return now }}
	token, e := s.Issue("alice", "Alice")
	if e != nil {
		t.Fatal(e)
	}
	c, e := s.Verify(token)
	if e != nil || c.User != "alice" {
		t.Fatal("signed identity", e)
	}
	for _, invalid := range []string{token + "x", strings.Replace(token, "dev", "prod", 1), "", strings.Repeat("a", 2049)} {
		if _, e = s.Verify(invalid); e == nil {
			t.Fatal("tamper accepted")
		}
	}
	now = now.Add(300 * time.Second)
	if _, e = s.Verify(token); e == nil {
		t.Fatal("expired credential accepted")
	}
}
