package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestMockIndependentGoldenSignatures(t *testing.T) {
	raw, e := os.ReadFile("../../../../contracts/game-platform-v2/signature-vectors.json")
	if e != nil {
		t.Fatal(e)
	}
	var vectors []map[string]json.RawMessage
	if json.Unmarshal(raw, &vectors) != nil {
		t.Fatal("vectors")
	}
	tested := 0
	for _, v := range vectors {
		get := func(k string) string { var s string; _ = json.Unmarshal(v[k], &s); return s }
		if !strings.HasPrefix(get("path"), "/callbacks/") {
			continue
		}
		tested++
		t.Run(get("name"), func(t *testing.T) {
			body, _ := base64.StdEncoding.DecodeString(get("body_base64"))
			key, _ := base64.StdEncoding.DecodeString(get("key_base64"))
			var now int64
			_ = json.Unmarshal(v["timestamp"], &now)
			r := httptest.NewRequest("POST", "https://fixture.invalid"+get("path"), strings.NewReader(string(body)))
			r.Header.Set("X-Game-Request-Id", get("request_id"))
			r.Header.Set("Authorization", fmt.Sprintf(`Game-Auth app_id="%s",timestamp="%d",nonce="%s",signature="%s"`, get("app_id"), now, get("nonce"), get("signature")))
			verify := func() bool {
				_, ok := verifySignature(r, body, get("app_id"), get("environment"), key, now)
				return ok
			}
			if !verify() {
				t.Fatal("independent verifier rejected fixed vector")
			}
			r.URL.RawPath = "/callbacks/%67et_sstoken"
			if verify() {
				t.Fatal("encoded path accepted")
			}
			r.URL.RawPath = ""
			r.Header.Set("X-Game-Request-Id", "bad id")
			if verify() {
				t.Fatal("invalid request id accepted")
			}
			r.Header.Set("X-Game-Request-Id", get("request_id"))
			r.Header.Set("Authorization", strings.Replace(r.Header.Get("Authorization"), `timestamp="`, `timestamp="0`, 1))
			if verify() {
				t.Fatal("noncanonical timestamp accepted")
			}
		})
	}
	if tested != 2 {
		t.Fatal("callback golden set missing")
	}
}
func TestMockRejectsMalformedCallbackContracts(t *testing.T) {
	for _, body := range []string{`{"event_id":"e"}`, `{"event_id":"e","event_id":"e","report_type":"game_start","report_msg":{}}`, `{"event_id":"e","report_type":"game_start","report_msg":null}`, `{"event_id":"e","report_type":5,"report_msg":{}}`, `{"event_id":"e","report_type":"game_start","report_msg":{},"future":1}`} {
		if _, e := validateCallback("/callbacks/report_game_info", []byte(body)); e == nil {
			t.Fatal("invalid report accepted")
		}
	}
	for _, body := range []string{`{"code":null}`, `{"code":"a","code":"b"}`, `{"code":42}`, `{"code":"a","extra":true}`, `{"code":"a"} {}`} {
		if _, e := validateCallback("/callbacks/get_sstoken", []byte(body)); e == nil {
			t.Fatal("invalid exchange accepted")
		}
	}
	if _, e := validateCallback("/callbacks/get_sstoken", []byte(`{"code":"合法🎱"}`)); e != nil {
		t.Fatal(e)
	}
}
