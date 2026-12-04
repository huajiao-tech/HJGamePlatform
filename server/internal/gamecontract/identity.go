package gamecontract

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
)

// SubjectID is the stable platform player identity. Length framing keeps opaque
// external UIDs unambiguous; games also use it for targets so command retries
// resolve to the same actor after that player has left the current room.
func SubjectID(environment, appID, uid string) string {
	h := sha256.New()
	for _, field := range []string{environment, appID, uid} {
		var n [8]byte
		binary.BigEndian.PutUint64(n[:], uint64(len(field)))
		h.Write(n[:])
		h.Write([]byte(field))
	}
	return "gpu2-" + base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}
