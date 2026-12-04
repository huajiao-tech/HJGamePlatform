package demo

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestIndependentSigningVectors(t *testing.T) {
	raw, e := os.ReadFile("../../../contracts/game-platform-v2/signature-vectors.json")
	if e != nil {
		t.Fatal(e)
	}
	var vectors []struct {
		App       string `json:"app_id"`
		Env       string `json:"environment"`
		Time      int64  `json:"timestamp"`
		Nonce     string `json:"nonce"`
		Path      string `json:"path"`
		ID        string `json:"request_id"`
		Body      string `json:"body_base64"`
		Key       string `json:"key_base64"`
		Signature string `json:"signature"`
	}
	if e = json.Unmarshal(raw, &vectors); e != nil {
		t.Fatal(e)
	}
	for _, v := range vectors {
		key, _ := base64.StdEncoding.DecodeString(v.Key)
		body, _ := base64.StdEncoding.DecodeString(v.Body)
		if got := signature(key, v.App, v.Env, v.Time, v.Nonce, v.Path, v.ID, body); got != v.Signature {
			t.Fatal("frozen signature vector mismatch", got)
		}
	}
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i)
	}
	body, _ := base64.StdEncoding.DecodeString("eyAiY29kZSI6ICLmqKHmi58t8J+OsSIgfQ==")
	if got := signature(key, "app_fixture", "test", 1792051200123, "AAECAwQFBgcICQoLDA0ODw", "/demo/callbacks/get_sstoken", "golden-callback-unicode", body); got != "YjMgiCgyv8Xxt/oO+NQM0nz4o54zPqxAxM7oL2w7xiI=" {
		t.Fatal("full /demo path vector mismatch", got)
	}
}

func TestSignatureHeadersPathsWindowAndReplay(t *testing.T) {
	now := time.UnixMilli(1792051200123)
	key := bytes.Repeat([]byte{42}, 32)
	for _, delta := range []time.Duration{-300000 * time.Millisecond, 300000 * time.Millisecond, 0} {
		s := NewSigner("10000002", key, func() time.Time { return now })
		body := []byte("{\"code\":\"球🎱\"}")
		r := httptest.NewRequest("POST", "https://demo.example.test/demo/callbacks/get_sstoken", bytes.NewReader(body))
		s.Sign(r, body, "request-1", now.Add(delta))
		if e := s.Verify(r, body); e != nil {
			t.Fatal("inclusive timestamp boundary rejected", delta, e)
		}
		if e := s.Verify(r, body); e == nil {
			t.Fatal("nonce replay accepted")
		}
	}
	for _, kind := range []string{"stale", "future", "body", "duplicate-auth", "duplicate-id", "query", "encoded", "relative", "unknown-app", "leading-zero", "wrong-path"} {
		t.Run(kind, func(t *testing.T) {
			s := NewSigner("10000002", key, func() time.Time { return now })
			body := []byte(`{"code":"a"}`)
			r := httptest.NewRequest("POST", "https://demo.example.test/demo/callbacks/get_sstoken", bytes.NewReader(body))
			at := now
			if kind == "stale" {
				at = at.Add(-300001 * time.Millisecond)
			}
			if kind == "future" {
				at = at.Add(300001 * time.Millisecond)
			}
			s.Sign(r, body, "request-1", at)
			switch kind {
			case "body":
				body = []byte(`{ "code":"a"}`)
			case "duplicate-auth":
				r.Header.Add("Authorization", r.Header.Get("Authorization"))
			case "duplicate-id":
				r.Header.Add("X-Game-Request-Id", "request-1")
			case "query":
				r.URL.RawQuery = "x=1"
			case "encoded":
				r.URL.RawPath = "/demo/callbacks/%67et_sstoken"
			case "relative":
				r.URL.Path = "/demo/../demo/callbacks/get_sstoken"
			case "unknown-app":
				r.Header.Set("Authorization", strings.Replace(r.Header.Get("Authorization"), "10000002", "10000003", 1))
			case "leading-zero":
				r.Header.Set("Authorization", strings.Replace(r.Header.Get("Authorization"), fmt.Sprint(now.UnixMilli()), "0"+fmt.Sprint(now.UnixMilli()), 1))
			case "wrong-path":
				r.URL.Path = "/callbacks/get_sstoken"
			}
			if e := s.Verify(r, body); e == nil {
				t.Fatal("invalid signature accepted", kind)
			}
		})
	}
	// Failed verification must not consume a nonce, otherwise forged bodies can
	// prevent delivery of the real platform callback.
	s := NewSigner("10000002", key, func() time.Time { return now })
	body := []byte("one")
	r := httptest.NewRequest("POST", "https://demo.example.test/demo/callbacks/get_sstoken", nil)
	s.Sign(r, body, "retry", now)
	if s.Verify(r, []byte("forged")) == nil || s.Verify(r, body) != nil {
		t.Fatal("invalid HMAC occupied nonce")
	}
}

func TestSignedRequestIdentityCannotChangeBody(t *testing.T) {
	now := time.UnixMilli(1792051200123)
	s := NewSigner("10000002", bytes.Repeat([]byte{42}, 32), func() time.Time { return now })
	check := func(body string) error {
		r := httptest.NewRequest("POST", "https://demo.example.test/demo/callbacks/get_sstoken", strings.NewReader(body))
		s.Sign(r, []byte(body), "stable-request", now)
		return s.Verify(r, []byte(body))
	}
	if err := check(`{"code":"one"}`); err != nil {
		t.Fatal(err)
	}
	if err := check(`{"code":"two"}`); err == nil {
		t.Fatal("same logical callback ID accepted a different body")
	}
	if err := check(`{"code":"one"}`); err != nil {
		t.Fatal("same-body transport retry rejected", err)
	}
}
