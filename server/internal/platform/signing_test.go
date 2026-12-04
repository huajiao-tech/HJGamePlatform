package platform

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type memoryNonces struct {
	mu   sync.Mutex
	seen map[string]bool
}

func (n *memoryNonces) ConsumeNonce(_ context.Context, env, app, direction, nonce string, _ int64) (bool, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	key := env + app + direction + nonce
	if n.seen[key] {
		return false, nil
	}
	n.seen[key] = true
	return true, nil
}
func nonceStore() *memoryNonces { return &memoryNonces{seen: map[string]bool{}} }

func TestSignatureBoundaries(t *testing.T) {
	now := time.UnixMilli(1800000000000)
	key := bytes.Repeat([]byte{0x47}, 32)
	body := []byte(`{"mg_id":"9223372036854775807","room_id":"房间"}`)
	makeRequest := func() *http.Request {
		r := httptest.NewRequest("POST", "https://example.invalid/v2/server/mg_info", bytes.NewReader(body))
		if e := Sign(r, body, "test", "app_example", "operation-1", key, now); e != nil {
			t.Fatal(e)
		}
		return r
	}
	t.Run("concurrent_nonce_one_success", func(t *testing.T) {
		r := makeRequest()
		a, e := ParseSignature(r)
		if e != nil {
			t.Fatal(e)
		}
		n := nonceStore()
		var success atomic.Int32
		var wg sync.WaitGroup
		for i := 0; i < 16; i++ {
			wg.Go(func() {
				if Verify(context.Background(), r, body, "test", a, key, now, n) == nil {
					success.Add(1)
				}
			})
		}
		wg.Wait()
		if success.Load() != 1 {
			t.Fatalf("success=%d", success.Load())
		}
	})
	t.Run("invalid_does_not_consume_nonce", func(t *testing.T) {
		r := makeRequest()
		a, _ := ParseSignature(r)
		n := nonceStore()
		if Verify(context.Background(), r, []byte("tampered"), "test", a, key, now, n) != BadSignature {
			t.Fatal("tamper accepted")
		}
		if e := Verify(context.Background(), r, body, "test", a, key, now, n); e != nil {
			t.Fatal(e)
		}
	})
	for _, delta := range []int64{-300001, -300000, 300000, 300001} {
		t.Run("clock_"+time.Duration(delta).String(), func(t *testing.T) {
			r := makeRequest()
			a, _ := ParseSignature(r)
			e := Verify(context.Background(), r, body, "test", a, key, now.Add(time.Duration(delta)*time.Millisecond), nonceStore())
			inside := delta >= -300000 && delta <= 300000
			if (e == nil) != inside {
				t.Fatalf("delta=%d err=%v", delta, e)
			}
		})
	}
	for _, change := range []string{"environment", "app", "body", "method", "path", "query", "request_id", "key", "duplicate_header", "duplicate_request_id", "old_key_id"} {
		t.Run(change, func(t *testing.T) {
			r := makeRequest()
			a, _ := ParseSignature(r)
			env := "test"
			b := body
			k := key
			switch change {
			case "environment":
				env = "prod"
			case "app":
				a.AppID = "other_app"
			case "body":
				b = append([]byte(" "), body...)
			case "method":
				r.Method = "GET"
			case "path":
				r.URL.Path += "/"
			case "query":
				r.URL.RawQuery = "x=1"
			case "request_id":
				r.Header.Set(RequestIDHeader, "changed")
			case "key":
				k = bytes.Repeat([]byte{1}, 32)
			case "duplicate_header", "duplicate_request_id":
				header := "Authorization"
				if change == "duplicate_request_id" {
					header = RequestIDHeader
				}
				r.Header.Add(header, r.Header.Get(header))
				if _, e := ParseSignature(r); e == nil {
					t.Fatal("duplicate accepted")
				}
				return
			case "old_key_id":
				r.Header.Set("Authorization", strings.Replace(r.Header.Get("Authorization"), `,timestamp=`, `,key_id="k1",timestamp=`, 1))
				if _, e := ParseSignature(r); e == nil {
					t.Fatal("legacy key_id accepted")
				}
				return
			}
			if Verify(context.Background(), r, b, env, a, k, now, nonceStore()) == nil {
				t.Fatal("tamper accepted")
			}
		})
	}
}
func TestDecodeAndIdentity(t *testing.T) {
	for _, raw := range []string{`{"a":1,"a":2}`, `{"a":1} {}`, `{"a":{"x":1,"x":2}}`, `{"a":1,"unknown":2}`, "{\"a\":\"\xff\"}"} {
		var v struct {
			A any `json:"a"`
		}
		if Decode([]byte(raw), &v) == nil {
			t.Fatalf("accepted %q", raw)
		}
	}
	for _, v := range []string{"用户", strings.Repeat("a", 200), "É", "e\u0301"} {
		if !ValidOpaque(v, 200) {
			t.Fatalf("rejected %q", v)
		}
	}
	for _, v := range []string{"", "uid\n", strings.Repeat("界", 67), string([]byte{255})} {
		if ValidOpaque(v, 200) {
			t.Fatal("invalid UID accepted")
		}
	}
	for _, raw := range []string{`1`, `"2"`, `"harmony"`, `"future-platform"`} {
		var p Platform
		if json.Unmarshal([]byte(raw), &p) != nil {
			t.Fatal(raw)
		}
	}
}
func TestVaultBindsSession(t *testing.T) {
	v, e := NewVault(bytes.Repeat([]byte{8}, 32))
	if e != nil {
		t.Fatal(e)
	}
	sealed, e := v.seal("secret application token", "session-a")
	if e != nil {
		t.Fatal(e)
	}
	if bytes.Contains(sealed, []byte("secret")) {
		t.Fatal("plaintext")
	}
	if _, e = v.open(sealed, "session-b"); e == nil {
		t.Fatal("cross session decryption")
	}
	got, e := v.open(sealed, "session-a")
	if e != nil || got != "secret application token" {
		t.Fatal(e)
	}
	sealed[len(sealed)-1] ^= 1
	if _, e = v.open(sealed, "session-a"); e == nil {
		t.Fatal("tamper")
	}
}
func TestCallbackNetworkFailures(t *testing.T) {
	for _, mode := range []string{"success", "retry", "business", "missing_code", "null_code", "bad_json", "redirect", "oversize", "identity_body", "credential", "expired", "limited"} {
		t.Run(mode, func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				n := calls.Add(1)
				switch mode {
				case "retry":
					if n == 1 {
						http.Error(w, "temporary", 503)
						return
					}
				case "credential":
					_, _ = w.Write([]byte(`{"ret_code":2008}`))
					return
				case "expired":
					_, _ = w.Write([]byte(`{"ret_code":2009,"sdk_error_code":1005}`))
					return
				case "limited":
					_, _ = w.Write([]byte(`{"ret_code":2015}`))
					return
				case "business":
					_, _ = w.Write([]byte(`{"ret_code":1,"ret_msg":"secret"}`))
					return
				case "missing_code":
					_, _ = w.Write([]byte(`{"data":{}}`))
					return
				case "null_code":
					_, _ = w.Write([]byte(`{"ret_code":null,"data":{}}`))
					return
				case "bad_json":
					_, _ = w.Write([]byte("{bad"))
					return
				case "redirect":
					http.Redirect(w, r, "https://127.0.0.1:1/no", 302)
					return
				case "oversize":
					_, _ = w.Write(bytes.Repeat([]byte{'x'}, MaxCallbackBytes+1))
					return
				case "identity_body":
					_, _ = w.Write([]byte(`{"ret_code":0,"data":{"unexpected":"secret"}}`))
					return
				}
				_, _ = w.Write([]byte(`{"ret_code":0,"ret_msg":"ok","data":{"ok":true}}`))
			}))
			defer server.Close()
			parsed, _ := url.Parse(server.URL)
			a := Application{ID: "app_fixture", Environment: "test", CallbackConcurrency: 2, VerifiedHosts: []string{parsed.Hostname()}, AllowedCIDRs: []string{"127.0.0.1/32"}, Callbacks: Callbacks{GetToken: server.URL + "/token"}, CommunicationKey: CommunicationKey{SecretBase64: base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{9}, 32))}}
			c := NewCallbacks(server.Client().Transport.(*http.Transport).TLSClientConfig)
			var result struct {
				OK bool `json:"ok"`
			}
			e := c.Call(context.Background(), a, a.Callbacks.GetToken, "auth-request", map[string]string{"code": "secret-code"}, &result)
			if mode == "success" || mode == "retry" {
				if e != nil || !result.OK {
					t.Fatal(e)
				}
			} else if e == nil {
				t.Fatal("invalid response accepted")
			}
			wantError := map[string]error{"business": Upstream, "credential": CodeInvalid, "expired": CodeExpired, "limited": RateLimited}[mode]
			if wantError != nil && e != wantError {
				t.Fatalf("callback error %v, want %v", e, wantError)
			}
			want := int32(1)
			if mode == "retry" {
				want = 2
			}
			if calls.Load() != want {
				t.Fatalf("attempts=%d want=%d", calls.Load(), want)
			}
		})
	}
}
func TestCallbackDestinationAndTLS(t *testing.T) {
	for _, addr := range []string{"127.0.0.1", "::1", "::ffff:127.0.0.1", "169.254.169.254", "10.1.2.3", "100.100.100.200", "fc00::1", "fe80::1"} {
		if allowedIP(net.ParseIP(addr), nil) {
			t.Fatalf("forbidden address accepted: %s", addr)
		}
	}
	var calls atomic.Int32
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); _, _ = w.Write([]byte(`{"ret_code":0}`)) }))
	defer s.Close()
	a := Application{ID: "app_test", Environment: "test", CallbackConcurrency: 1, Callbacks: Callbacks{GetToken: s.URL + "/x"}, CommunicationKey: CommunicationKey{SecretBase64: base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32))}}
	c := NewCallbacks(s.Client().Transport.(*http.Transport).TLSClientConfig)
	if c.Call(context.Background(), a, a.Callbacks.GetToken, "id", nil, nil) == nil || calls.Load() != 0 {
		t.Fatal("private destination accepted")
	}
	a.AllowedCIDRs = []string{"127.0.0.1/32"}
	c.TLS = &tls.Config{InsecureSkipVerify: true}
	if c.Call(context.Background(), a, a.Callbacks.GetToken, "id", nil, nil) == nil {
		t.Fatal("TLS verification bypass")
	}
}

func TestLegacyCanonicalRejected(t *testing.T) {
	now := time.UnixMilli(1800000000000)
	key := bytes.Repeat([]byte{0x47}, 32)
	body := []byte(`{}`)
	r := httptest.NewRequest("POST", "https://example.invalid/v2/server/mg_list", bytes.NewReader(body))
	if e := Sign(r, body, "test", "app_example", "operation-1", key, now); e != nil {
		t.Fatal(e)
	}
	a, _ := ParseSignature(r)
	old := strings.Join([]string{"GP2-HMAC-SHA256", "app_to_platform", a.AppID, "test", "k1", strconv.FormatInt(a.Timestamp, 10), a.Nonce, "POST", r.URL.Path, "operation-1", Digest(body)}, "\n")
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(old))
	a.Signature = base64.StdEncoding.EncodeToString(mac.Sum(nil))
	if Verify(context.Background(), r, body, "test", a, key, now, nonceStore()) != BadSignature {
		t.Fatal("old 11-line signature accepted")
	}
}

func TestCallbackLimitChangesCountInflight(t *testing.T) {
	c := NewCallbacks(nil)
	a := Application{ID: "a", Environment: "test", CallbackConcurrency: 3}
	first, e := c.reserve(context.Background(), a, true)
	if e != nil {
		t.Fatal(e)
	}
	second, e := c.reserve(context.Background(), a, true)
	if e != nil {
		t.Fatal(e)
	}
	a.CallbackConcurrency = 2
	if release, e := c.reserve(context.Background(), a, true); e == nil {
		release()
		t.Fatal("lowered quota ignored")
	}
	first()
	if release, e := c.reserve(context.Background(), a, true); e == nil {
		release()
		t.Fatal("old in-flight ignored")
	}
	// Existing notifications cannot consume the reserved interactive slot.
	interactive, e := c.reserve(context.Background(), a, false)
	if e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if release, e := c.reserve(ctx, a, false); e != RateLimited {
		if release != nil {
			release()
		}
		t.Fatal("full queue did not obey deadline")
	}
	interactive()
	second()
	final, e := c.reserve(context.Background(), a, true)
	if e != nil {
		t.Fatal(e)
	}
	final()
}
func TestCallbackInteractiveWaiterWakes(t *testing.T) {
	c := NewCallbacks(nil)
	a := Application{ID: "a", Environment: "test", CallbackConcurrency: 2}
	x, _ := c.reserve(context.Background(), a, false)
	y, _ := c.reserve(context.Background(), a, false)
	defer y()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		release, e := c.reserve(ctx, a, false)
		if e == nil {
			release()
		}
		done <- e
	}()
	x()
	if e := <-done; e != nil {
		t.Fatal(e)
	}
}
func TestRequiredProfileContract(t *testing.T) {
	for _, raw := range []string{`{"uid":"u"}`, `{"uid":"u","nick_name":null,"avatar_url":"","gender":""}`, `{"uid":"u","nick_name":"x","avatar_url":"http://invalid/avatar","gender":""}`} {
		var u UserInfo
		if Decode([]byte(raw), &u) == nil {
			t.Fatal("invalid callback profile accepted")
		}
	}
}

func TestNativeWebSocketOriginBoundary(t *testing.T) {
	h := &HTTPServer{Origins: map[string]bool{"https://app.example": true}}
	for _, sample := range []struct {
		origin       string
		secure, want bool
	}{
		{"", true, true}, {"https://platform.example:8443", true, true},
		{"https://platform.example:8443", false, false}, {"https://app.example", true, true},
		{"http://platform.example:8443", true, false}, {"https://platform.example:8443.evil.example", true, false},
		{"https://platform.example", true, false}, {"null", true, false},
	} {
		r := httptest.NewRequest("GET", "https://platform.example:8443/v2/ws", nil)
		if !sample.secure {
			r.TLS = nil
		}
		r.Header.Set("Origin", sample.origin)
		if h.originAllowed(r) != sample.want {
			t.Fatalf("origin policy mismatch for %q", sample.origin)
		}
	}
	r := httptest.NewRequest("GET", "https://platform.example:8443/v2/ws", nil)
	r.Header.Add("Origin", "https://platform.example:8443")
	r.Header.Add("Origin", "https://evil.example")
	if h.originAllowed(r) {
		t.Fatal("ambiguous origins accepted")
	}
}

func TestSignatureStrictEncodings(t *testing.T) {
	key := bytes.Repeat([]byte{0xff}, 32)
	now := time.UnixMilli(1800000000000)
	r := httptest.NewRequest("POST", "https://fixture.invalid/v2/server/mg_list", nil)
	if e := Sign(r, nil, "test", "app_fixture", "strict", key, now); e != nil {
		t.Fatal(e)
	}
	original := r.Header.Get("Authorization")
	a, _ := ParseSignature(r)
	for _, header := range []string{
		strings.Replace(original, `timestamp="`, `timestamp="0`, 1),
		strings.Replace(original, `nonce="`+a.Nonce+`"`, `nonce="AAECAwQFBgcICQoLDA0O"`, 1),
		strings.Replace(original, `nonce="`+a.Nonce+`"`, `nonce="`+a.Nonce+`="`, 1),
		strings.Replace(original, `nonce="`+a.Nonce+`"`, `nonce="AAECAwQFBgcICQoLDA0ODx"`, 1),
		strings.Replace(original, a.Signature, strings.TrimSuffix(a.Signature, "="), 1),
		strings.Replace(original, a.Signature, a.Signature[:42]+"B=", 1),
		original + `,direction="app_to_platform"`,
	} {
		r.Header.Set("Authorization", header)
		parsed, e := ParseSignature(r)
		if e == nil && Verify(context.Background(), r, nil, "test", parsed, key, now, nonceStore()) == nil {
			t.Fatal("invalid encoding accepted")
		}
	}
}

func TestCallbackRetryPreservesIntentAndRenewsNonce(t *testing.T) {
	key := bytes.Repeat([]byte{7}, 32)
	store := nonceStore()
	var calls atomic.Int32
	var intentMu sync.Mutex
	var firstBody []byte
	var firstNonce string
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		intentMu.Lock()
		defer intentMu.Unlock()
		body, e := io.ReadAll(r.Body)
		if e != nil {
			t.Error(e)
			http.Error(w, "read", 500)
			return
		}
		a, e := ParseSignature(r)
		if e != nil || r.Header.Get(RequestIDHeader) != "stable-intent" || Verify(r.Context(), r, body, "test", a, key, time.Now(), store) != nil {
			t.Error("retry signature invalid")
			http.Error(w, "signature", 400)
			return
		}
		if calls.Add(1) == 1 {
			firstBody = append([]byte(nil), body...)
			firstNonce = a.Nonce
			http.Error(w, "retry", 503)
			return
		}
		if !bytes.Equal(firstBody, body) || firstNonce == a.Nonce {
			t.Error("retry changed intent or reused nonce")
		}
		_, _ = w.Write([]byte(`{"ret_code":0,"data":{"ok":true}}`))
	}))
	defer server.Close()
	u, _ := url.Parse(server.URL)
	app := Application{ID: "app_fixture", Environment: "test", CallbackConcurrency: 2, VerifiedHosts: []string{u.Hostname()}, AllowedCIDRs: []string{"127.0.0.1/32"}, Callbacks: Callbacks{GetToken: server.URL + "/token"}, CommunicationKey: CommunicationKey{SecretBase64: base64.StdEncoding.EncodeToString(key)}}
	c := NewCallbacks(server.Client().Transport.(*http.Transport).TLSClientConfig)
	var out struct {
		OK bool `json:"ok"`
	}
	if e := c.Call(context.Background(), app, app.Callbacks.GetToken, "stable-intent", map[string]string{"code": "fixture"}, &out); e != nil || !out.OK || calls.Load() != 2 {
		t.Fatal("retry failed", e)
	}
}
