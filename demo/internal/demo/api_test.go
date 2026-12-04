package demo

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const demoOrigin = "https://game.example.com"

func testHandler(t *testing.T) *Handler {
	t.Helper()
	cfg := Config{Environment: "test", AppID: "10000002", AppKey: "pk_fixture", PublicOrigin: demoOrigin, PlatformOrigin: demoOrigin, BuildSHA: "test"}
	h := NewHandler(cfg, bytes.Repeat([]byte{42}, 32), nil)
	return h
}
func perform(h http.Handler, method, path, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(method, demoOrigin+path, strings.NewReader(body)))
	return w
}

func TestHarmonyCatalogIsOptIn(t *testing.T) {
	h := testHandler(t)
	const path = "/demo/api/games?platform=harmony"
	if got := perform(h, http.MethodGet, path, ""); got.Code != http.StatusBadRequest {
		t.Fatalf("Harmony catalog was exposed while disabled: %d", got.Code)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input map[string]string
		raw, err := io.ReadAll(r.Body)
		if err != nil || json.Unmarshal(raw, &input) != nil || r.URL.Path != "/v2/server/mg_list" || input["platform"] != "harmony" || h.Signer.Verify(r, raw) != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		_, _ = w.Write([]byte(`{"ret_code":0,"data":{"mg_info_list":[{"mg_id":"20000001"},{"mg_id":"20000002"},{"mg_id":"20000003"}]}}`))
	}))
	defer upstream.Close()
	h.Platform.Origin = upstream.URL
	h.Platform.Standalone = true
	h.Harmony = true
	if got := perform(h, http.MethodGet, path, ""); got.Code != http.StatusOK || !strings.Contains(got.Body.String(), `"mg_id":"20000003"`) {
		t.Fatalf("signed platform request did not produce the Harmony catalog: %d %s", got.Code, got.Body)
	}
}
func TestAPIContractsAndCredentialSecrecy(t *testing.T) {
	h := testHandler(t)
	w := perform(h, "POST", "/demo/api/bootstrap", `{"user_id":"球🎱"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"app_id":"10000002"`) || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(w.Code, w.Body)
	}
	create := `{"user_id":"球🎱","mg_id":"20000001","request_id":"one"}`
	w = perform(h, "POST", "/demo/api/rooms", create)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	var room struct {
		Data Room `json:"data"`
	}
	if json.Unmarshal(w.Body.Bytes(), &room) != nil || room.Data.ID == "" {
		t.Fatal(w.Body)
	}
	w = perform(h, "POST", "/demo/api/codes", fmt.Sprintf(`{"user_id":"球🎱","room_id":%q}`, room.Data.ID))
	if w.Code != 200 || strings.Contains(w.Body.String(), "ss_token") || strings.Contains(w.Body.String(), "communication_key") {
		t.Fatal(w.Code, w.Body)
	}
	if got := perform(h, "GET", "/demo/api/rooms/"+room.Data.ID, ""); got.Code != 200 {
		t.Fatal(got.Code)
	}
	for _, body := range []string{`{"user_id":"a","user_id":"b"}`, `{"unexpected":1}`, `null`, `{} {}`, `{"user_id":"` + strings.Repeat("x", 65536) + `"}`} {
		w = perform(h, "POST", "/demo/api/bootstrap", body)
		if w.Code != 400 {
			t.Fatal("invalid body accepted", w.Code)
		}
	}
	for _, path := range []string{"/demox", "/demo/api/rooms/../bootstrap", "/demo/api/rooms//join", "/demo/callbacks/get_sstoken/"} {
		w = perform(h, "POST", path, `{}`)
		if w.Code < 400 || w.Code >= 500 || w.Header().Get("Location") != "" {
			t.Fatal("alias redirected or accepted", path, w.Code)
		}
	}
}

func TestSignedCallbacksUseOriginalBodyAndRoomScope(t *testing.T) {
	h := testHandler(t)
	h.Store.Bootstrap("alice")
	room, _ := h.Store.Create("alice", GameID, "cb-room", nil)
	c, _ := h.Store.IssueCode("alice", room.ID)
	body := fmt.Sprintf("{ \"code\": %q }", c.Value)
	r := httptest.NewRequest("POST", demoOrigin+"/demo/callbacks/get_sstoken", strings.NewReader(body))
	h.Signer.Sign(r, []byte(body), "same-request", time.Now())
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 200 || !strings.Contains(w.Body.String(), "ss_token") {
		t.Fatal(w.Code, w.Body)
	}
	var response struct {
		Data struct {
			Token string `json:"ss_token"`
		} `json:"data"`
	}
	json.Unmarshal(w.Body.Bytes(), &response)
	w = httptest.NewRecorder()
	r.Body = http.NoBody
	h.ServeHTTP(w, r)
	if w.Code == 200 {
		t.Fatal("replay accepted")
	}
	for _, action := range []string{"get_user_info", "update_sstoken", "authorize_room"} {
		body = fmt.Sprintf(`{"ss_token":%q}`, response.Data.Token)
		if action == "authorize_room" {
			body = fmt.Sprintf(`{"uid":"alice","ss_token":%q,"mg_id":"20000001","room_id":%q,"action":"load"}`, response.Data.Token, room.ID)
		}
		r = httptest.NewRequest("POST", demoOrigin+"/demo/callbacks/"+action, strings.NewReader(body))
		h.Signer.Sign(r, []byte(body), "same-request", time.Now())
		w = httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"ret_code":0`) {
			t.Fatal(action, w.Code, w.Body)
		}
	}
	h.Store.BeginClose(room.ID, "alice")
	body = fmt.Sprintf(`{"uid":"alice","ss_token":%q,"mg_id":"20000001","room_id":%q,"action":"refresh"}`, response.Data.Token, room.ID)
	r = httptest.NewRequest("POST", demoOrigin+"/demo/callbacks/authorize_room", strings.NewReader(body))
	h.Signer.Sign(r, []byte(body), "denied", time.Now())
	w = httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if !strings.Contains(w.Body.String(), `"allow":false`) {
		t.Fatal("closed room authorized", w.Body)
	}
}

func TestUnknownCloseResultsRemainClosingAndRetrySameIntent(t *testing.T) {
	for _, state := range []string{"open", "not_found", "closing", "closed-incomplete", "closed-other", "closed"} {
		t.Run(state, func(t *testing.T) {
			var bodies, ids []string
			up := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/v2/server/room_close" {
					var raw json.RawMessage
					json.NewDecoder(r.Body).Decode(&raw)
					bodies = append(bodies, string(raw))
					ids = append(ids, r.Header.Get("X-Game-Request-Id"))
					w.WriteHeader(502)
					return
				}
				actual := state
				if strings.HasPrefix(state, "closed") {
					actual = "closed"
				}
				var q struct {
					Room string `json:"room_id"`
				}
				json.NewDecoder(r.Body).Decode(&q)
				data := map[string]any{"state": actual, "mg_id": GameID, "room_id": q.Room}
				if state != "closed-incomplete" {
					data["close_operation_id"] = "close-fact"
					data["closed_at"] = 1793535289000
					data["cancelled_round_ids"] = []string{}
				}
				if state == "closed-other" {
					data["room_id"] = "another-room"
				}
				json.NewEncoder(w).Encode(map[string]any{"ret_code": 0, "ret_msg": "success", "data": data})
			}))
			defer up.Close()
			h := testHandler(t)
			h.Platform = &PlatformClient{Origin: up.URL, Signer: h.Signer, Client: up.Client()}
			h.Store.Bootstrap("alice")
			room, _ := h.Store.Create("alice", GameID, "close-room", nil)
			h.Store.BeginClose(room.ID, "alice")
			h.CloseOnce(context.Background(), room.ID, true)
			got, _ := h.Store.GetRoom(room.ID)
			if state == "closed" {
				if got.State != "closed" || got.CloseOperationID != "close-fact" {
					t.Fatal(got)
				}
				return
			}
			if got.State != "closing" {
				t.Fatal("unknown outcome treated as success", got)
			}
			h.CloseOnce(context.Background(), room.ID, true)
			if len(bodies) != 2 || bodies[0] != bodies[1] || ids[0] != ids[1] {
				t.Fatal("retry changed close intent")
			}
		})
	}
}

func TestShutdownSharesOneDeadlineAcrossRooms(t *testing.T) {
	up := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		<-r.Context().Done()
	}))
	defer up.Close()
	h := testHandler(t)
	h.Platform = &PlatformClient{Origin: up.URL, Signer: h.Signer, Client: up.Client()}
	h.Store.Bootstrap("alice")
	for i := 0; i < 12; i++ {
		if _, err := h.Store.Create("alice", GameID, fmt.Sprint("shutdown-", i), nil); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	h.Shutdown(ctx)
	if time.Since(start) > time.Second {
		t.Fatal("shutdown used a budget per room")
	}
	if h.Store.Ready() || len(h.Store.Closing()) != 12 {
		t.Fatal("shutdown forgot unresolved rooms or stayed ready")
	}
}
