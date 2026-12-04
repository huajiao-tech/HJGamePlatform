//go:build legacy_platform_schema

package platformexternal

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"
)

type controlResult struct {
	Game      string   `json:"mg_id"`
	Room      string   `json:"room_id"`
	State     string   `json:"state"`
	ID        string   `json:"close_operation_id"`
	Closed    int64    `json:"closed_at"`
	Cancelled []string `json:"cancelled_round_ids"`
}

func controlCall(client *http.Client, call restartSignedCall) (int, envelope, error) {
	q, e := http.NewRequest("POST", call.URL, bytes.NewReader(call.Body))
	if e != nil {
		return 0, envelope{}, e
	}
	q.Header = call.Header.Clone()
	response, e := client.Do(q)
	if e != nil {
		return 0, envelope{}, e
	}
	defer response.Body.Close()
	raw, e := io.ReadAll(io.LimitReader(response.Body, 65537))
	if e != nil {
		return response.StatusCode, envelope{}, e
	}
	var result envelope
	e = json.Unmarshal(raw, &result)
	return response.StatusCode, result, e
}
func (h *harness) control(t *testing.T, app, path, id string, body any) (int, envelope) {
	t.Helper()
	raw, e := json.Marshal(body)
	if e != nil {
		t.Fatal(e)
	}
	call := h.restartSigned(t, app, "app_to_platform", path, id, raw, false)
	status, value, e := controlCall(h.client, call)
	if e != nil {
		t.Fatal("control transport/envelope", e)
	}
	return status, value
}
func closedResult(t *testing.T, status int, v envelope, game, room string) controlResult {
	t.Helper()
	success(t, v)
	var r controlResult
	if status != 200 || json.Unmarshal(v.Data, &r) != nil || r.Game != game || r.Room != room || r.State != "closed" || r.ID == "" || r.Closed <= 0 || r.Cancelled == nil {
		t.Fatalf("Live-incompatible closed result: HTTP %d %s", status, v.Data)
	}
	return r
}
func closeBody(game, room string) map[string]string {
	return map[string]string{"mg_id": game, "room_id": room, "reason": "host_ended"}
}
func (h *harness) closeGame(t *testing.T, app, game, room, id string) controlResult {
	t.Helper()
	status, v := h.control(t, app, "/v2/server/room_close", id, closeBody(game, room))
	return closedResult(t, status, v, game, room)
}
func (h *harness) info(t *testing.T, app, game, room string) controlResult {
	t.Helper()
	status, v := h.control(t, app, "/v2/server/room_info", uuid(), map[string]string{"mg_id": game, "room_id": room})
	success(t, v)
	var r controlResult
	if status != 200 || json.Unmarshal(v.Data, &r) != nil || r.Game != game || r.Room != room {
		t.Fatal("invalid room_info")
	}
	return r
}

// This suite owns the runner's isolated platform database; it is intentionally
// sequential, including the rollback DDL and maintenance/application cases.
func TestExternalRoomControls(t *testing.T) {
	t.Run("AbsentAndIdempotency", func(t *testing.T) {
		h := newHarness(t)
		roomID := "never-loaded-" + uuid()
		var before int
		if h.db.QueryRow("SELECT COUNT(*) FROM gp_room_lifecycle").Scan(&before) != nil {
			t.Fatal("baseline")
		}
		if h.info(t, "a", "1001", roomID).State != "not_found" {
			t.Fatal("unknown query created room")
		}
		var after int
		_ = h.db.QueryRow("SELECT COUNT(*) FROM gp_room_lifecycle").Scan(&after)
		if before != after {
			t.Fatal("query mutated lifecycle")
		}
		id := uuid()
		first := h.closeGame(t, "a", "1001", roomID, id)
		if len(first.Cancelled) != 0 {
			t.Fatal("fabricated cancelled round")
		}
		for _, next := range []controlResult{h.closeGame(t, "a", "1001", roomID, id), h.closeGame(t, "a", "1001", roomID, uuid()), h.info(t, "a", "1001", roomID)} {
			if next.ID != first.ID || next.Closed != first.Closed {
				t.Fatal("unstable close fact")
			}
		}
		body := closeBody("1001", roomID)
		body["reason"] = "empty_mic"
		status, v := h.control(t, "a", "/v2/server/room_close", id, body)
		if status != 409 || v.Code != 2007 {
			t.Fatal("request ID body conflict accepted")
		}
		if h.info(t, "b", "1001", roomID).State != "not_found" || h.info(t, "a", "1002", roomID).State != "not_found" {
			t.Fatal("scope leaked")
		}
		// Generic integration reuse requires a NEW full admission. Old close retries
		// still identify their original operation; they cannot close the new admission.
		fresh := h.load(t, "a", "fresh-"+uuid(), roomID, "1001")
		h.connect(t, fresh).sync(t)
		if h.info(t, "a", "1001", roomID).State != "open" {
			t.Fatal("new admission did not open lifecycle")
		}
		replay := h.closeGame(t, "a", "1001", roomID, id)
		if replay.ID != first.ID || h.info(t, "a", "1001", roomID).State != "open" {
			t.Fatal("old retry closed new admission")
		}
		h.closeGame(t, "a", "1001", roomID, uuid())
	})
	t.Run("Protocol", func(t *testing.T) {
		h := newHarness(t)
		for _, reason := range []string{"host_ended", "empty_mic", "business_room_closed", "start_compensated", "release_drained"} {
			roomID := "理由-" + uuid()
			body := closeBody("9223372036854775807", roomID)
			body["reason"] = reason
			status, v := h.control(t, "a", "/v2/server/room_close", uuid(), body)
			closedResult(t, status, v, "9223372036854775807", roomID)
		}
		for _, raw := range []string{`{"mg_id":1,"room_id":"x","reason":"host_ended"}`, `{"mg_id":"1","mg_id":"2","room_id":"x","reason":"host_ended"}`, `{"mg_id":"1","room_id":"x","reason":"bad"}`, `{"mg_id":"1","room_id":"x","reason":"host_ended","extra":1}`} {
			status, v := h.invokeRestartSigned(t, h.restartSigned(t, "a", "app_to_platform", "/v2/server/room_close", uuid(), []byte(raw), false))
			if status != 400 || v.Code != 2001 {
				t.Fatal("invalid close accepted")
			}
		}
		call := h.restartSigned(t, "a", "app_to_platform", "/v2/server/room_close", uuid(), []byte(`{"mg_id":"1001","room_id":"nonce","reason":"host_ended"}`), false)
		status, v := h.invokeRestartSigned(t, call)
		closedResult(t, status, v, "1001", "nonce")
		status, v = h.invokeRestartSigned(t, call)
		if status != 409 || v.Code != 2006 {
			t.Fatal("nonce replay accepted")
		}
		call = h.restartSigned(t, "a", "app_to_platform", "/v2/server/room_info", uuid(), []byte(`{"mg_id":"1","room_id":"x","reason":""}`), false)
		status, v = h.invokeRestartSigned(t, call)
		if status != 400 || v.Code != 2001 {
			t.Fatal("info accepted extra reason")
		}
	})
	t.Run("CancelAndPreserveResults", func(t *testing.T) {
		h := newHarness(t)
		for _, finish := range []bool{false, true} {
			roomID := "control-game-" + uuid()
			one := h.connect(t, h.load(t, "a", "control-one", roomID, "1001"))
			two := h.connect(t, h.load(t, "a", "control-two", roomID, "1001"))
			one.command(t, "join", nil)
			two.command(t, "join", nil)
			yes := true
			one.command(t, "ready", &yes)
			two.command(t, "ready", &yes)
			one.command(t, "start", nil)
			match := one.state.MatchID
			if finish {
				two.command(t, "resign", nil)
			}
			result := h.closeGame(t, "a", "1001", roomID, uuid())
			if finish && len(result.Cancelled) != 0 || !finish && (len(result.Cancelled) != 1 || result.Cancelled[0] != match) {
				t.Fatal("wrong cancelled rounds")
			}
			var raw []byte
			if h.db.QueryRow("SELECT document FROM billiards_results WHERE match_id=?", match).Scan(&raw) != nil {
				t.Fatal("missing terminal result")
			}
			var terminal struct{ Status, Reason, Winner, Loser string }
			if json.Unmarshal(raw, &terminal) != nil {
				t.Fatal("result decode")
			}
			if !finish && (terminal.Status != "cancelled" || terminal.Reason != "host_ended" || terminal.Winner != "" || terminal.Loser != "") {
				t.Fatal("cancellation generated win/loss or wrong reason")
			}
			if finish && (terminal.Status == "cancelled" || terminal.Winner == "") {
				t.Fatal("normal result overwritten")
			}
			var due int64
			var internal string
			_ = h.db.QueryRow("SELECT internal_id FROM gp_rooms WHERE environment='test' AND app_id=? AND mg_id='1001' AND room_id=?", h.f.Apps["a"].App["app_id"], roomID).Scan(&internal)
			if h.db.QueryRow("SELECT due_ms FROM billiards_rooms WHERE room_id=?", internal).Scan(&due) != nil || due != 0 {
				t.Fatal("closed room still due")
			}
			v := h.post(t, h.f.PlatformURL+"/v2/sdk/session/refresh", map[string]string{"session_id": one.session.ID}, one.session.Ticket)
			if v.Code != 2011 {
				t.Fatal("closed session refreshed")
			}
		}
	})
	t.Run("CloseWinsLoad", func(t *testing.T) {
		h := newHarness(t)
		uid, roomID := "pending-"+uuid(), "pending-"+uuid()
		q := h.request("a", uid, roomID, "1001", h.code(t, "a", uid))
		gate := authRacePause(t, h, "get_sstoken", 1)
		pending := gate.start("/v2/sdk/session", q, "")
		gate.wait(t, 1)
		h.closeGame(t, "a", "1001", roomID, uuid())
		gate.release(t)
		authRaceWant(t, pending.await(t), 403, 2011, "room_denied")
		var n int
		_ = h.db.QueryRow("SELECT COUNT(*) FROM gp_rooms WHERE environment='test' AND app_id=? AND room_id=?", h.f.Apps["a"].App["app_id"], roomID).Scan(&n)
		if n != 0 {
			t.Fatal("late load created room mapping")
		}
	})
	t.Run("CloseWinsRefresh", func(t *testing.T) {
		h := newHarness(t)
		v := authRaceShortSession(t, h)
		gate := authRacePause(t, h, "get_user_info", 1)
		pending := gate.start("/v2/sdk/session/refresh", map[string]string{"session_id": v.ID}, v.Ticket)
		gate.wait(t, 1)
		h.closeGame(t, "a", v.Game, v.Room, uuid())
		gate.release(t)
		authRaceWant(t, pending.await(t), 403, 2011, "room_denied")
	})
	t.Run("RollbackAndRecovery", func(t *testing.T) {
		h := newHarness(t)
		roomID := "rollback-" + uuid()
		v := h.load(t, "a", "rollback-user", roomID, "1001")
		p := h.connect(t, v)
		p.command(t, "join", nil)
		if _, e := h.db.Exec("ALTER TABLE gp_room_lifecycle ADD CONSTRAINT rc_rollback CHECK (room_id<>'" + roomID + "' OR state<>'closed')"); e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { _, _ = h.db.Exec("ALTER TABLE gp_room_lifecycle DROP CHECK rc_rollback") })
		id := uuid()
		status, value := h.control(t, "a", "/v2/server/room_close", id, closeBody("1001", roomID))
		if status != 502 || value.Code != 2016 {
			t.Fatal("failed transaction reported closed")
		}
		if h.info(t, "a", "1001", roomID).State != "open" {
			t.Fatal("partial close committed")
		}
		p.sync(t)
		if _, e := h.db.Exec("ALTER TABLE gp_room_lifecycle DROP CHECK rc_rollback"); e != nil {
			t.Fatal(e)
		}
		first := h.closeGame(t, "a", "1001", roomID, id)
		h.restartOwned(t, "platform")
		after := h.closeGame(t, "a", "1001", roomID, id)
		if first.ID != after.ID || first.Closed != after.Closed {
			t.Fatal("close receipt lost across restart")
		}
	})
	t.Run("DisabledAndMaintenance", func(t *testing.T) {
		h := newHarness(t)
		v := h.load(t, "a", "disabled-control", uuid(), "1001")
		a := h.storedApp(t)
		a["enabled"] = false
		a["games"] = []string{"1002"}
		h.updateApp(t, a)
		t.Cleanup(func() {
			a := h.storedApp(t)
			a["enabled"] = true
			a["games"] = []string{"1001", "1002"}
			h.updateApp(t, a)
		})
		h.closeGame(t, "a", "1001", v.Room, uuid())
		if h.info(t, "a", "1001", v.Room).State != "closed" {
			t.Fatal("disabled application cannot drain")
		}
		a = h.storedApp(t)
		a["enabled"] = true
		a["games"] = []string{"1001", "1002"}
		h.updateApp(t, a)
		if e := h.cli(t, "maintain"); e != nil {
			t.Fatal("maintain", e)
		}
		h.closeGame(t, "a", "1001", "maintenance-absent-"+uuid(), uuid())
		if e := h.cli(t, "resume"); e != nil {
			t.Fatal("resume", e)
		}
	})
	t.Run("ConcurrentAndNoSubscriptions", func(t *testing.T) {
		h := newHarness(t)
		a := h.storedApp(t)
		subscriptions := a["subscriptions"]
		a["subscriptions"] = []string{}
		h.updateApp(t, a)
		t.Cleanup(func() { a := h.storedApp(t); a["subscriptions"] = subscriptions; h.updateApp(t, a) })
		roomID := "concurrent-" + uuid()
		v := h.load(t, "a", "no-sub-user", roomID, "1001")
		_ = v
		body, _ := json.Marshal(closeBody("1001", roomID))
		id := uuid()
		calls := []restartSignedCall{h.restartSigned(t, "a", "app_to_platform", "/v2/server/room_close", id, body, false), h.restartSigned(t, "a", "app_to_platform", "/v2/server/room_close", id, body, false)}
		type reply struct {
			status int
			value  envelope
			err    error
		}
		done := make(chan reply, 2)
		for _, call := range calls {
			go func(call restartSignedCall) { s, v, e := controlCall(h.client, call); done <- reply{s, v, e} }(call)
		}
		var first controlResult
		for range calls {
			select {
			case r := <-done:
				if r.err != nil {
					t.Fatal(r.err)
				}
				closed := closedResult(t, r.status, r.value, "1001", roomID)
				if first.ID != "" && closed.ID != first.ID {
					t.Fatal("concurrent close duplicated operation")
				}
				first = closed
			case <-time.After(5 * time.Second):
				t.Fatal("concurrent close deadlocked")
			}
		}
		var n int
		if h.db.QueryRow("SELECT COUNT(*) FROM gp_outbox o JOIN gp_rooms r ON r.internal_id=o.internal_room WHERE r.environment='test' AND r.app_id=? AND r.room_id=?", h.f.Apps["a"].App["app_id"], roomID).Scan(&n) != nil || n != 0 {
			t.Fatal("empty subscriptions generated callbacks")
		}
	})
}
