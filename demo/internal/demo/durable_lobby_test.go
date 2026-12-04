package demo

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestLobbyDocumentsPreserveMembershipAndCloseIntent(t *testing.T) {
	s := NewStore(time.Now)
	host, _ := s.Bootstrap("")
	guest, _ := s.Bootstrap("")
	open, err := s.Create(host.ID, GameID, "create", []byte("original"))
	if err != nil {
		t.Fatal(err)
	}
	member, err := s.Join(open.ID, guest.ID)
	if err != nil {
		t.Fatal(err)
	}
	tokenCode, err := s.IssueCode(guest.ID, open.ID)
	if err != nil {
		t.Fatal(err)
	}
	token, err := s.Exchange(tokenCode.Value)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := marshalLobby(s)
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := unmarshalLobby(raw)
	if err != nil {
		t.Fatal(err)
	}
	joined, err := reopened.Join(open.ID, guest.ID)
	if err != nil || reopened.BootID != s.BootID || joined.MembershipID != member.MembershipID {
		t.Fatal("room identity or membership changed after restore", err)
	}
	replay, err := reopened.Exchange(tokenCode.Value)
	if err != nil || replay.Value != token.Value {
		t.Fatal("existing code exchange lost its token", err)
	}
	if _, err = reopened.beginCloseAs(open.ID, guest.ID, true); err != notMember {
		t.Fatal("guest could close another user's room")
	}
	if _, err = reopened.beginCloseAs(open.ID, host.ID, true); err != nil {
		t.Fatal(err)
	}
	raw, err = marshalLobby(reopened)
	if err != nil {
		t.Fatal(err)
	}
	recovered, err := unmarshalLobby(raw)
	if err != nil {
		t.Fatal(err)
	}
	original := reopened.rooms[open.ID].Close
	intent, ok := recovered.Claim(open.ID, false)
	if !ok || intent.RequestID != original.RequestID || !bytes.Equal(intent.Body, original.Body) {
		t.Fatal("close recovery changed request identity or original body")
	}
	if _, err = recovered.IssueCode(host.ID, open.ID); err != roomClosed {
		t.Fatal("closing room accepted a new code")
	}
}

func TestLobbyGuestCookieRejectsTamperedOrExpiredIdentity(t *testing.T) {
	store := &lobbyStore{app: "10000002", key: bytes.Repeat([]byte{12}, 32)}
	w := httptest.NewRecorder()
	store.issueGuest(w, "guest")
	cookie := w.Result().Cookies()[0]
	if cookie.Name != guestCookie || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteStrictMode {
		t.Fatal("guest cookie attributes changed")
	}
	for _, tc := range []struct {
		value string
		want  string
	}{
		{cookie.Value, "guest"},
		{"other" + cookie.Value[len("guest"):], ""},
		{"guest~1." + store.signGuest("guest~1"), ""},
	} {
		r := httptest.NewRequest(http.MethodPost, "https://games.example.test/demo/api/bootstrap", nil)
		r.AddCookie(&http.Cookie{Name: guestCookie, Value: tc.value})
		if actual := store.guest(r); actual != tc.want {
			t.Fatal("unexpected verified guest identity", actual)
		}
	}
}
