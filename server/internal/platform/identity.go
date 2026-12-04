package platform

import (
	"billiards.local/server/internal/gamecontract"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"strconv"
)

// Length framing preserves opaque UTF-8 identifiers without delimiter aliases.
func identity(prefix string, fields ...string) string {
	h := sha256.New()
	for _, field := range fields {
		var n [8]byte
		binary.BigEndian.PutUint64(n[:], uint64(len(field)))
		h.Write(n[:])
		h.Write([]byte(field))
	}
	return prefix + base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}
func actorKey(s Scope) string { return gamecontract.SubjectID(s.Environment, s.AppID, s.UID) }
func roomKey(s Scope, generation uint64) string {
	return identity("gpr2-", s.Environment, s.AppID, s.GameID, s.RoomID, strconv.FormatUint(generation, 10))
}
