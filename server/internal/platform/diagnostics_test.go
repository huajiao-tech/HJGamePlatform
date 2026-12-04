package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"billiards.local/server/internal/diaglog"
)

func TestDiagnosticFailurePreservesStageAndOmitsSecrets(t *testing.T) {
	var out bytes.Buffer
	log := diaglog.New("platform", "test", "build", "pod", &out)
	ctx, d := diagnosticContext(context.Background(), log, "sdk_session")
	diagnosticScope(ctx, "10000001", "99", "gp-instance-1", "20000001", Platform("ios"), "0.3.0-ios-debug")
	diagnosticStep(ctx, "credential_exchange")
	d.result("", errors.New("Bearer credential_SENTINEL"), 502)
	if strings.Contains(out.String(), "credential_SENTINEL") {
		t.Fatal("arbitrary error leaked")
	}
	var last map[string]any
	for _, line := range strings.Split(strings.TrimSpace(out.String()), "\n") {
		if err := json.Unmarshal([]byte(line), &last); err != nil {
			t.Fatal(err)
		}
	}
	if last["stage"] != "credential_exchange" || last["outcome"] != "failed" || last["errorCode"] != "upstream_unavailable" || last["mgId"] != "20000001" || last["kind"] != "sdk_session" {
		t.Fatalf("missing safe correlation: %v", last)
	}
}
func TestDiagnosticHTTPRejectsWithoutLoggingEnvelope(t *testing.T) {
	var out bytes.Buffer
	h := &HTTPServer{Service: &Service{Log: diaglog.New("platform", "test", "build", "pod", &out)}}
	r := httptest.NewRequest("POST", "/v2/sdk/init?token=credential_SENTINEL", strings.NewReader(`{"code":"credential_SENTINEL"}`))
	r.Header.Set("Authorization", "Bearer credential_SENTINEL")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 400 || !strings.Contains(w.Body.String(), `"ret_code":2001`) {
		t.Fatal("wire result changed")
	}
	if strings.Contains(out.String(), "credential_SENTINEL") || !strings.Contains(out.String(), `"retCode":2001`) {
		t.Fatal("unsafe or absent diagnostic")
	}
}
func TestDiagnosticIdentifiersAreBounded(t *testing.T) {
	for _, v := range []string{"id\nsecret", "https://host/path?token=secret", strings.Repeat("x", 201)} {
		if safeDiagnosticID(v) != "" {
			t.Fatal("unsafe identifier admitted")
		}
	}
	ctx, d := diagnosticContext(context.Background(), nil, "test")
	diagnosticStep(ctx, "decode")
	d.result("", nil, 200) // Absent logging must remain safe.
}
