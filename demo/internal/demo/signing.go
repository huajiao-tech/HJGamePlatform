package demo

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const profile = "GP2-HMAC-SHA256-SHARED-V1"

var authPattern = regexp.MustCompile(`^Game-Auth app_id="([A-Za-z0-9_-]{1,128})",timestamp="([0-9]{1,16})",nonce="([A-Za-z0-9_-]{22,128})",signature="([A-Za-z0-9+/]{43}=)"$`)
var badSignature = &Fault{401, "bad_signature"}
var replay = &Fault{409, "nonce_replay"}
var signatureConflict = &Fault{409, "idempotency_conflict"}
var requestExpired = &Fault{401, "request_expired"}

type signedReceipt struct {
	Hash    [32]byte
	Expires time.Time
}

type Signer struct {
	app      string
	key      []byte
	now      func() time.Time
	mu       sync.Mutex
	nonces   map[string]time.Time
	receipts map[string]signedReceipt
}

func NewSigner(app string, key []byte, now func() time.Time) *Signer {
	return &Signer{app: app, key: append([]byte(nil), key...), now: now, nonces: map[string]time.Time{}, receipts: map[string]signedReceipt{}}
}
func signature(key []byte, app, env string, at int64, nonce, p, id string, body []byte) string {
	hash := sha256.Sum256(body)
	canonical := strings.Join([]string{profile, app, env, strconv.FormatInt(at, 10), nonce, "POST", p, id, fmt.Sprintf("%x", hash)}, "\n")
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(canonical))
	return base64.StdEncoding.EncodeToString(mac.Sum(nil))
}
func canonicalRequest(r *http.Request, id string) bool {
	return r.Method == "POST" && r.URL.RawQuery == "" && r.URL.Fragment == "" && r.URL.RawPath == "" && strings.HasPrefix(r.URL.Path, "/") && path.Clean(r.URL.Path) == r.URL.Path && !strings.ContainsAny(r.URL.Path, "\r\n%\\") && requestID.MatchString(id)
}
func (s *Signer) Sign(r *http.Request, body []byte, id string, at time.Time) error {
	if len(s.key) != 32 || !canonicalRequest(r, id) {
		return badSignature
	}
	nonce := randomID("", 16)
	stamp := at.UnixMilli()
	sig := signature(s.key, s.app, "test", stamp, nonce, r.URL.Path, id, body)
	r.Header.Set("Authorization", fmt.Sprintf(`Game-Auth app_id="%s",timestamp="%d",nonce="%s",signature="%s"`, s.app, stamp, nonce, sig))
	r.Header.Set("X-Game-Request-Id", id)
	r.Header.Set("Content-Type", "application/json")
	return nil
}
func (s *Signer) Verify(r *http.Request, body []byte) error {
	if len(s.key) != 32 || len(r.Header.Values("Authorization")) != 1 || len(r.Header.Values("X-Game-Request-Id")) != 1 || !canonicalRequest(r, r.Header.Get("X-Game-Request-Id")) {
		return badSignature
	}
	a := authPattern.FindStringSubmatch(r.Header.Get("Authorization"))
	if a == nil || a[1] != s.app {
		return badSignature
	}
	at, e := strconv.ParseInt(a[2], 10, 64)
	now := s.now()
	if e != nil || strconv.FormatInt(at, 10) != a[2] {
		return badSignature
	}
	if at < now.UnixMilli()-300000 || at > now.UnixMilli()+300000 {
		return requestExpired
	}
	nonce, e := base64.RawURLEncoding.Strict().DecodeString(a[3])
	if e != nil || len(nonce) < 16 || base64.RawURLEncoding.EncodeToString(nonce) != a[3] {
		return badSignature
	}
	want := signature(s.key, s.app, "test", at, a[3], r.URL.Path, r.Header.Get("X-Game-Request-Id"), body)
	if !hmac.Equal([]byte(want), []byte(a[4])) {
		return badSignature
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, expires := range s.nonces {
		if !expires.After(now) {
			delete(s.nonces, k)
		}
	}
	for k, old := range s.receipts {
		if !old.Expires.After(now) {
			delete(s.receipts, k)
		}
	}
	if _, used := s.nonces[a[3]]; used {
		return replay
	}
	if len(s.nonces) >= 8192 {
		return capacity
	}
	s.nonces[a[3]] = now.Add(10 * time.Minute)
	id := r.URL.Path + "\n" + r.Header.Get("X-Game-Request-Id")
	hash := sha256.Sum256(body)
	if old, ok := s.receipts[id]; ok {
		if old.Hash != hash {
			return signatureConflict
		}
	} else {
		if len(s.receipts) >= 4096 {
			return capacity
		}
		s.receipts[id] = signedReceipt{hash, now.Add(10 * time.Minute)}
	}
	// Only bind request identity. Always re-evaluate current membership/token
	// eligibility instead of replaying an old allow response after revocation.
	return nil
}
