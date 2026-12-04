package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// Each fixture owns its MySQL schema. Client labels never select storage or
// alter the signed external callback scope used by this deployment.
func TestControlSQLSDKUsesDeploymentEnvironment(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	for _, label := range []string{"test", "", "prod", "custom"} {
		t.Run("label="+label, func(t *testing.T) {
			q := f.request("10000001", "service-user", "service-room")
			q.Environment = label
			init := InitRequest{AppID: q.AppID, AppKey: q.AppKey, Environment: label, UID: q.UID, Platform: q.Platform, Package: q.Package, Versions: q.Versions}
			raw, err := json.Marshal(init)
			if err != nil {
				t.Fatal(err)
			}
			if label == "" {
				var body map[string]any
				_ = json.Unmarshal(raw, &body)
				delete(body, "environment")
				raw, _ = json.Marshal(body)
			}
			response := httptest.NewRecorder()
			f.handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v2/sdk/init", bytes.NewReader(raw)))
			var reply struct {
				Code int `json:"ret_code"`
				Data struct {
					Environment string `json:"environment"`
					Games       []Game `json:"mg_info_list"`
				} `json:"data"`
			}
			if err = json.Unmarshal(response.Body.Bytes(), &reply); err != nil || reply.Code != 0 || reply.Data.Environment != f.service.Environment || len(reply.Data.Games) != 1 {
				t.Fatalf("init label %q: %s (%v)", label, response.Body, err)
			}
			// Keep legacy request fields in DTOs: strict unknown-field decode still
			// rejects genuinely unknown keys, while old environment is accepted.
			raw, _ = json.Marshal(q)
			var decoded SessionRequest
			if err = Decode(raw, &decoded); err != nil {
				t.Fatal(err)
			}
			loaded, err := f.service.Load(ctx, decoded)
			if err != nil {
				t.Fatalf("session label %q: %v", label, err)
			}
			saved, err := f.store.Session(ctx, loaded.ID, loaded.Ticket, false)
			scope := Scope{Environment: f.service.Environment, AppID: q.AppID, GameID: q.GameID, RoomID: q.RoomID, UID: q.UID}
			if err != nil || saved.Environment != scope.Environment || saved.Subject != actorKey(scope) || saved.Scope != scope {
				t.Fatalf("client label changed identity: %#v (%v)", saved.Scope, err)
			}
			if _, err = f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false); err != nil {
				t.Fatal("renewal", err)
			}
			if err = f.store.Revoke(ctx, loaded.ID, loaded.Ticket); err != nil {
				t.Fatal("destroy", err)
			}
		})
	}
}
