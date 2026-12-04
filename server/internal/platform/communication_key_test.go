package platform

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func communicationApplication() Application {
	encoded := func(b byte) string { return base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{b}, 32)) }
	return Application{ID: "10000001", AppKey: "pk_" + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{1}, 24)), Name: "Shared fixture", Environment: "test", ReleaseID: "fixture", Enabled: true, Packages: map[Platform][]string{"android": {"fixture.app"}}, Callbacks: Callbacks{GetToken: "https://app.example/token", UpdateToken: "https://app.example/update", UserInfo: "https://app.example/user"}, VerifiedHosts: []string{"app.example"}, RoomPolicy: "authenticated_app_user", CallbackConcurrency: 2, CommunicationKey: CommunicationKey{SecretBase64: encoded(2)}, TokenEncryptionKeyID: "cipher", TokenEncryptionKey: encoded(3)}
}

func TestCommunicationKeyConfiguration(t *testing.T) {
	a := communicationApplication()
	if e := a.validateInline(); e != nil {
		t.Fatal(e)
	}
	raw, _ := json.Marshal(a)
	var decoded Application
	if e := Decode(raw, &decoded); e != nil {
		t.Fatal(e)
	}
	for _, field := range []string{`"key_id":"old"`, `"direction":"app_to_platform"`, `"secret_ref":"old"`, `"not_before":0`, `"not_after":0`, `"unknown":true`} {
		t.Run(strings.Split(field, ":")[0], func(t *testing.T) {
			bad := strings.Replace(string(raw), `"communication_key":{`, `"communication_key":{`+field+`,`, 1)
			if Decode([]byte(bad), &decoded) == nil {
				t.Fatal("unknown communication field accepted")
			}
		})
	}
	for _, bad := range []string{
		strings.Replace(string(raw), `"communication_key":`, `"keys":`, 1),
		strings.Replace(string(raw), `"communication_key":{`, `"keys":[],"communication_key":{`, 1),
		strings.Replace(string(raw), `"communication_key":{`, `"unknown":true,"communication_key":{`, 1),
	} {
		if Decode([]byte(bad), &decoded) == nil {
			t.Fatal("old/unknown application field accepted")
		}
	}
	for _, shape := range []string{"null", "{}", `{"secret_base64":""}`} {
		var object map[string]json.RawMessage
		_ = json.Unmarshal(raw, &object)
		object["communication_key"] = json.RawMessage(shape)
		bad, _ := json.Marshal(object)
		var fresh Application
		if Decode(bad, &fresh) == nil && fresh.validateInline() == nil {
			t.Fatal("missing shared secret accepted")
		}
		delete(object, "communication_key")
		bad, _ = json.Marshal(object)
		fresh = Application{}
		if Decode(bad, &fresh) == nil && fresh.validateInline() == nil {
			t.Fatal("absent communication object accepted")
		}
	}
	for _, key := range []string{"", a.TokenEncryptionKey, base64.StdEncoding.EncodeToString(make([]byte, 31)), a.CommunicationKey.SecretBase64 + "\n"} {
		b := a
		b.CommunicationKey.SecretBase64 = key
		if b.validateInline() == nil {
			t.Fatal("invalid or reused communication secret accepted")
		}
	}
}

func TestControlSQLSharedCommunicationKey(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	a := f.apps["10000001"]
	// Existing ordinary configuration CAS uses the new object and preserves all
	// independent identity/token fields; no legacy-document upgrade path exists.
	beforeToken, beforeKey, beforePublic := a.TokenEncryptionKey, a.TokenEncryptionKeyID, a.AppKey
	a.Name = "Updated shared key application"
	if e := f.store.UpdateApplication(ctx, a, "shared-key-test"); e != nil {
		t.Fatal(e)
	}
	got, e := f.store.GetApplication(ctx, "test", a.ID)
	if e != nil || got.TokenEncryptionKey != beforeToken || got.TokenEncryptionKeyID != beforeKey || got.AppKey != beforePublic || got.CommunicationKey != a.CommunicationKey {
		t.Fatal("ordinary update changed independent credentials", e)
	}
	var raw []byte
	if e = f.db.QueryRow("SELECT document FROM gp_applications WHERE environment='test' AND app_id=?", a.ID).Scan(&raw); e != nil {
		t.Fatal(e)
	}
	// Runtime reads and ordinary updates reject old or unknown persisted fields.
	bad := strings.Replace(string(raw), `"communication_key":{`, `"keys":[],"communication_key":{`, 1)
	if _, e = f.db.Exec("UPDATE gp_applications SET document=? WHERE environment='test' AND app_id=?", []byte(bad), a.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = f.store.GetApplication(ctx, "test", a.ID); e != Upstream {
		t.Fatal("old application format accepted", e)
	}
	if e = f.store.UpdateApplication(ctx, got, "shared-key-test"); e != Upstream {
		t.Fatal("legacy update fallback accepted", e)
	}
	if _, e = f.db.Exec("UPDATE gp_applications SET document=? WHERE environment='test' AND app_id=?", raw, a.ID); e != nil {
		t.Fatal(e)
	}
	key, _ := decodeSecret(a.CommunicationKey.SecretBase64)
	body := []byte(`{}`)
	r := httptest.NewRequest("POST", "https://fixture.invalid/v2/server/mg_list", bytes.NewReader(body))
	now := time.Now()
	if e = Sign(r, body, "test", a.ID, "shared-nonce", key, now); e != nil {
		t.Fatal(e)
	}
	sig, e := ParseSignature(r)
	if e != nil {
		t.Fatal(e)
	}
	var successes atomic.Int32
	var wg sync.WaitGroup
	for range 16 {
		wg.Go(func() {
			if Verify(ctx, r, body, "test", sig, key, now, f.store) == nil {
				successes.Add(1)
			}
		})
	}
	wg.Wait()
	if successes.Load() != 1 {
		t.Fatal("persistent nonce race", successes.Load())
	}
	var scope string
	var expires int64
	if e = f.db.QueryRow("SELECT direction,expires_ms FROM gp_nonces WHERE environment='test' AND app_id=? AND nonce=?", a.ID, sig.Nonce).Scan(&scope, &expires); e != nil || scope != "server_auth" || expires != now.Add(10*time.Minute).UnixMilli() {
		t.Fatal("persistent nonce scope/TTL", e)
	}
	if e = Verify(ctx, r, body, "test", sig, key, now, f.store); e != Replay {
		t.Fatal("replay accepted", e)
	}
}
