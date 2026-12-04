package platform

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const Profile = "GP2-HMAC-SHA256-SHARED-V1"

// nonceScope preserves the existing storage schema without a wire direction.
const nonceScope = "server_auth"
const RequestIDHeader = "X-Game-Request-Id"

var authPattern = regexp.MustCompile(`^Game-Auth app_id="([A-Za-z0-9_-]{1,128})",timestamp="([0-9]{1,16})",nonce="([A-Za-z0-9_-]{22,128})",signature="([A-Za-z0-9+/]{43}=)"$`)
var appIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
var safeID = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)

type Signature struct {
	AppID, Nonce, Signature string
	Timestamp               int64
}
type Nonces interface {
	ConsumeNonce(context.Context, string, string, string, string, int64) (bool, error)
}

func RandomID(prefix string, size int) (string, error) {
	b := make([]byte, size)
	if _, e := rand.Read(b); e != nil {
		return "", e
	}
	return prefix + base64.RawURLEncoding.EncodeToString(b), nil
}
func Digest(b []byte) string { sum := sha256.Sum256(b); return hex.EncodeToString(sum[:]) }

func canonical(r *http.Request, body []byte, env, requestID string, a Signature) (string, error) {
	if (env != "test" && env != "prod") || r.Method != "POST" || r.URL.RawQuery != "" || r.URL.Fragment != "" || r.URL.RawPath != "" || r.URL.Path == "" || path.Clean(r.URL.Path) != r.URL.Path || strings.ContainsAny(r.URL.Path, "\r\n%\\") || !safeID.MatchString(requestID) {
		return "", BadSignature
	}
	return strings.Join([]string{Profile, a.AppID, env, strconv.FormatInt(a.Timestamp, 10), a.Nonce, r.Method, r.URL.Path, requestID, Digest(body)}, "\n"), nil
}
func Sign(r *http.Request, body []byte, env, appID, requestID string, key []byte, now time.Time) error {
	if len(key) != 32 || !appIDPattern.MatchString(appID) {
		return BadSignature
	}
	nonce, err := RandomID("", 16)
	if err != nil {
		return err
	}
	a := Signature{AppID: appID, Timestamp: now.UnixMilli(), Nonce: nonce}
	input, err := canonical(r, body, env, requestID, a)
	if err != nil {
		return err
	}
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(input))
	r.Header.Set("Authorization", fmt.Sprintf(`Game-Auth app_id="%s",timestamp="%d",nonce="%s",signature="%s"`, appID, a.Timestamp, nonce, base64.StdEncoding.EncodeToString(mac.Sum(nil))))
	r.Header.Set(RequestIDHeader, requestID)
	r.Header.Set("Content-Type", "application/json")
	return nil
}
func ParseSignature(r *http.Request) (Signature, error) {
	if len(r.Header.Values("Authorization")) != 1 || len(r.Header.Values(RequestIDHeader)) != 1 {
		return Signature{}, BadSignature
	}
	m := authPattern.FindStringSubmatch(r.Header.Get("Authorization"))
	if m == nil {
		return Signature{}, BadSignature
	}
	t, err := strconv.ParseInt(m[2], 10, 64)
	if err != nil {
		return Signature{}, BadSignature
	}
	if strconv.FormatInt(t, 10) != m[2] {
		return Signature{}, BadSignature
	}
	nonce, err := base64.RawURLEncoding.Strict().DecodeString(m[3])
	if err != nil || len(nonce) < 16 {
		return Signature{}, BadSignature
	}
	return Signature{m[1], m[3], m[4], t}, nil
}
func Verify(ctx context.Context, r *http.Request, body []byte, env string, a Signature, key []byte, now time.Time, nonces Nonces) error {
	if len(key) != 32 || nonces == nil {
		return BadSignature
	}
	delta := now.UnixMilli() - a.Timestamp
	if delta < -300000 || delta > 300000 {
		return Expired
	}
	input, err := canonical(r, body, env, r.Header.Get(RequestIDHeader), a)
	if err != nil {
		return err
	}
	got, err := base64.StdEncoding.Strict().DecodeString(a.Signature)
	if err != nil {
		return BadSignature
	}
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write([]byte(input))
	if !hmac.Equal(got, mac.Sum(nil)) {
		return BadSignature
	}
	ok, err := nonces.ConsumeNonce(ctx, env, a.AppID, nonceScope, a.Nonce, now.Add(10*time.Minute).UnixMilli())
	if err != nil {
		return Upstream
	}
	if !ok {
		return Replay
	}
	return nil
}
