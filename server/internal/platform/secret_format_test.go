package platform

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"
)

func TestCommunicationSecretCanonicalRepresentation(t *testing.T) {
	raw := bytes.Repeat([]byte{0xff}, 32)
	encoded := base64.StdEncoding.EncodeToString(raw)
	got, err := decodeSecret(encoded)
	if err != nil || !bytes.Equal(got, raw) {
		t.Fatal("canonical key not decoded")
	}
	for _, invalid := range []string{
		string(raw), strings.TrimRight(encoded, "="), " " + encoded, encoded + "\r\n", encoded + "\n\n",
		encoded[:20] + "\n" + encoded[20:], base64.RawURLEncoding.EncodeToString(raw),
		base64.StdEncoding.EncodeToString(raw[:31]), base64.StdEncoding.EncodeToString(append(raw, 0)),
		encoded[:42] + "9=", // Non-zero padding bits must not be normalized.
	} {
		if _, err := decodeSecret(invalid); err == nil {
			t.Fatal("invalid secret representation accepted")
		}
	}
}
