package demo

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestDirectorySummariesAndUnjoinedClosure(t *testing.T) {
	s, now := fixture(t)
	a, _ := s.Create("alice", GameID, "lobby-a", nil)
	*now = now.Add(time.Second)
	b, _ := s.Create("bob", GameID, "lobby-b", nil)
	m, _ := s.Join(a.ID, "charlie")
	s.IssueCode("charlie", a.ID)
	list := s.ListRooms()
	if len(list) != 2 || list[0].ID != b.ID || list[1].MemberCount != 2 || list[0].CreatedAt <= list[1].CreatedAt {
		t.Fatal("directory order/count/time", list)
	}
	list[1].State = "client mutation"
	if room, _ := s.GetRoom(a.ID); room.State != "open" {
		t.Fatal("directory exposed mutable store state")
	}
	s.Leave(a.ID, "charlie", m.MembershipID)
	if s.ListRooms()[1].MemberCount != 1 {
		t.Fatal("revoked memberships counted")
	}
	if _, err := s.BeginClose(a.ID, "not-a-demo-user"); err != notMember {
		t.Fatal("unregistered caller allowed", err)
	}
	if _, err := s.BeginClose(a.ID, "dana"); err != nil {
		t.Fatal("registered unjoined caller cannot close", err)
	}
	room, _ := s.GetRoom(a.ID)
	if len(room.Members) != 1 || room.Members[0] != "alice" || room.State != "closing" {
		t.Fatal("list close silently joined caller or lost scope", room)
	}
	if len(s.ListRooms()) != 2 || s.ListRooms()[1].State != "closing" {
		t.Fatal("pending close disappeared before confirmation")
	}
	s.FinishClose(a.ID, "confirmed-operation", now.UnixMilli())
	if rooms := s.ListRooms(); len(rooms) != 1 || rooms[0].ID != b.ID {
		t.Fatal("closed room still joinable or another room disappeared", rooms)
	}
	*now = now.Add(31 * time.Minute)
	s.ListRooms()
	s.Cleanup()
	if room, _ := s.GetRoom(b.ID); room.State != "closing" {
		t.Fatal("directory polling kept an abandoned room alive")
	}
}

func TestDirectoryHTTPAndCloseWithoutJoining(t *testing.T) {
	h := testHandler(t)
	w := perform(h, "GET", "/demo/api/rooms", "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"rooms":[]`) || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("empty directory contract", w.Code, w.Body)
	}
	h.Store.Bootstrap("owner")
	h.Store.Bootstrap("viewer")
	room, _ := h.Store.Create("owner", GameID, "http-list", nil)
	c, _ := h.Store.IssueCode("owner", room.ID)
	w = perform(h, "GET", "/demo/api/rooms", "")
	for _, secret := range []string{c.Value, c.MembershipID, "membership_id", "ss_token", "communication_key"} {
		if strings.Contains(w.Body.String(), secret) {
			t.Fatal("directory exposed credential/member detail", secret)
		}
	}
	if !strings.Contains(w.Body.String(), h.Store.BootID) || !strings.Contains(w.Body.String(), `"member_count":1`) {
		t.Fatal(w.Body)
	}
	if perform(h, "GET", "/demo/api/rooms?unexpected=1", "").Code != 400 {
		t.Fatal("unexpected directory query accepted")
	}
	up := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var q map[string]string
		json.NewDecoder(r.Body).Decode(&q)
		if q["room_id"] != room.ID || q["mg_id"] != GameID || r.URL.Path != "/v2/server/room_close" {
			t.Error("wrong close target", q, r.URL.Path)
		}
		json.NewEncoder(w).Encode(map[string]any{"ret_code": 0, "data": map[string]any{"room_id": room.ID, "mg_id": GameID, "state": "closed", "close_operation_id": "fact", "closed_at": time.Now().UnixMilli(), "cancelled_round_ids": []string{}}})
	}))
	defer up.Close()
	h.Platform = &PlatformClient{Origin: up.URL, Signer: h.Signer, Client: up.Client()}
	w = perform(h, "POST", "/demo/api/rooms/"+room.ID+"/close", `{"user_id":"viewer"}`)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"state":"closed"`) {
		t.Fatal("unjoined directory close failed", w.Code, w.Body)
	}
	if got := perform(h, "GET", "/demo/api/rooms", ""); !strings.Contains(got.Body.String(), `"rooms":[]`) {
		t.Fatal("confirmed close retained in directory", got.Body)
	}
}

func TestDirectoryConcurrentSnapshots(t *testing.T) {
	s := NewStore(time.Now)
	s.Bootstrap("owner")
	s.Bootstrap("viewer")
	var wg sync.WaitGroup
	for i := 0; i < 64; i++ {
		wg.Go(func() {
			room, err := s.Create("owner", GameID, fmt.Sprint("concurrent-", i), nil)
			if err != nil {
				t.Error(err)
				return
			}
			s.ListRooms()
			s.BeginClose(room.ID, "viewer")
			s.ListRooms()
			s.FinishClose(room.ID, "fact", time.Now().UnixMilli())
		})
	}
	wg.Wait()
	if len(s.ListRooms()) != 0 {
		t.Fatal("closed directory did not converge")
	}
}
