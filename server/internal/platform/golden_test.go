package platform

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func TestFixedSignatureVectors(t *testing.T) {
	raw, e := os.ReadFile("../../../contracts/game-platform-v2/signature-vectors.json")
	if e != nil {
		t.Fatal(e)
	}
	var vectors []struct {
		Name        string
		App         string `json:"app_id"`
		Environment string
		Timestamp   int64
		Nonce       string
		Method      string
		Path        string
		Request     string `json:"request_id"`
		Body        string `json:"body_base64"`
		Key         string `json:"key_base64"`
		Digest      string `json:"body_sha256"`
		Canonical   string
		Signature   string
	}
	if json.Unmarshal(raw, &vectors) != nil || len(vectors) < 3 {
		t.Fatal("golden fixture")
	}
	for _, v := range vectors {
		t.Run(v.Name, func(t *testing.T) {
			body, _ := base64.StdEncoding.DecodeString(v.Body)
			key, _ := base64.StdEncoding.DecodeString(v.Key)
			r, _ := http.NewRequest(v.Method, "https://fixture.invalid"+v.Path, strings.NewReader(string(body)))
			r.Header.Set(RequestIDHeader, v.Request)
			a := Signature{v.App, v.Nonce, v.Signature, v.Timestamp}
			canonical, e := canonical(r, body, v.Environment, v.Request, a)
			if e != nil || canonical != v.Canonical || Digest(body) != v.Digest {
				t.Fatal("canonical bytes mismatch")
			}
			if e = Verify(context.Background(), r, body, v.Environment, a, key, time.UnixMilli(v.Timestamp), nonceStore()); e != nil {
				t.Fatal(e)
			}
		})
	}
}
