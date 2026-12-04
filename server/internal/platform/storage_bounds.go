package platform

import "encoding/json"

// Keep limits aligned with the reviewed VARBINARY columns. Validate actual
// encoded bytes, including JSON escaping and AES-GCM nonce/tag overhead.
const (
	catalogStorageLimit  = 64000
	responseStorageLimit = 64000
	sessionStorageLimit  = 49152
	tokenStorageLimit    = 12288
)

func storedBytes(raw []byte, limit int, empty bool) bool {
	return len(raw) <= limit && (empty || len(raw) > 0)
}

func marshalStored(value any, limit int) ([]byte, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	if !storedBytes(raw, limit, false) {
		return nil, Invalid
	}
	return raw, nil
}

func sealStoredToken(vault *Vault, token, scope string) ([]byte, error) {
	if len(token) == 0 || len(token) > tokenStorageLimit-vault.aead.NonceSize()-vault.aead.Overhead() {
		return nil, Invalid
	}
	raw, err := vault.seal(token, scope)
	if err != nil {
		return nil, err
	}
	if !storedBytes(raw, tokenStorageLimit, false) {
		return nil, Invalid
	}
	return raw, nil
}

func validStoredDigest(raw string) bool {
	if len(raw) != 64 {
		return false
	}
	for _, c := range []byte(raw) {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}
