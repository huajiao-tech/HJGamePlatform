package demo

import (
	"fmt"
	"sync"
	"testing"
	"time"
)

func fixture(t *testing.T) (*Store, *time.Time) {
	t.Helper()
	now := time.UnixMilli(1793535289000)
	s := NewStore(func() time.Time { return now })
	for _, uid := range []string{"alice", "bob", "charlie", "dana"} {
		if _, err := s.Bootstrap(uid); err != nil {
			t.Fatal(err)
		}
	}
	return s, &now
}

// Reintroducing revoked membership, reusing credentials across rooms, or closing
// the other room must fail these observable credential checks.
func TestMembershipAndRoomIsolation(t *testing.T) {
	s, _ := fixture(t)
	a, err := s.Create("alice", GameID, "create-a", []byte(`{"user_id":"alice"}`))
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Create("bob", GameID, "create-b", []byte(`{"user_id":"bob"}`))
	if err != nil || a.ID == b.ID {
		t.Fatal(b, err)
	}
	member, err := s.Join(a.ID, "bob")
	if err != nil || member.ID != a.ID {
		t.Fatal(member, err)
	}
	credential, err := s.IssueCode("bob", a.ID)
	if err != nil {
		t.Fatal(err)
	}
	token, err := s.Exchange(credential.Value)
	if err != nil {
		t.Fatal(err)
	}
	again, err := s.Exchange(credential.Value)
	if err != nil || again.Value != token.Value {
		t.Fatal("code redemption is not retryable", err)
	}
	if s.Authorize(token.Value, "bob", GameID, b.ID) != 0 {
		t.Fatal("token crossed rooms")
	}
	if s.Authorize(token.Value, "alice", GameID, a.ID) != 0 {
		t.Fatal("token crossed users")
	}
	if s.Authorize(token.Value, "bob", GameID, a.ID) == 0 {
		t.Fatal("valid scope denied")
	}
	if err := s.Leave(a.ID, "bob", credential.MembershipID); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Exchange(credential.Value); err == nil {
		t.Fatal("revoked code redeemed")
	}
	rejoined, err := s.Join(a.ID, "bob")
	if err != nil || rejoined.MembershipID == credential.MembershipID {
		t.Fatal("membership resurrected")
	}
	if err := s.Leave(a.ID, "bob", credential.MembershipID); err != nil {
		t.Fatal(err)
	}
	newCode, err := s.IssueCode("bob", a.ID)
	if err != nil {
		t.Fatal("late leave revoked replacement", err)
	}
	newToken, err := s.Exchange(newCode.Value)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.BeginClose(a.ID, "alice"); err != nil {
		t.Fatal(err)
	}
	if s.Authorize(newToken.Value, "bob", GameID, a.ID) != 0 {
		t.Fatal("closing room authorized")
	}
	if _, err := s.IssueCode("bob", a.ID); err == nil {
		t.Fatal("closing room issued code")
	}
	if _, err := s.IssueCode("bob", b.ID); err != nil {
		t.Fatal("closing one room affected another", err)
	}
}

func TestCreateReceiptsAndMissingRooms(t *testing.T) {
	s, _ := fixture(t)
	a, err := s.Create("alice", GameID, "same", []byte("one"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Create("alice", GameID, "same", []byte("one"))
	if err != nil || a.ID != b.ID {
		t.Fatal("create not idempotent")
	}
	if _, err := s.Create("alice", GameID, "same", []byte("two")); err == nil {
		t.Fatal("request ID accepted different body")
	}
	if _, err := s.Create("alice", "20000002", "other", nil); err == nil {
		t.Fatal("out of scope game created")
	}
	if _, err := s.Join("d-previous-unknown", "alice"); err == nil || err.(*Fault).Code != "demo_reset" {
		t.Fatal("old boot room accepted", err)
	}
	if _, err := s.Join("d-"+s.BootID+"-unknown", "alice"); err == nil || err.(*Fault).Code != "demo_room_not_found" {
		t.Fatal("unknown room created", err)
	}
}

func TestCredentialExpirationAndRenewal(t *testing.T) {
	s, now := fixture(t)
	r, _ := s.Create("alice", GameID, "room", nil)
	c, _ := s.IssueCode("alice", r.ID)
	token, err := s.Exchange(c.Value)
	if err != nil {
		t.Fatal(err)
	}
	*now = now.Add(61 * time.Second)
	if _, err = s.Exchange(c.Value); err == nil {
		t.Fatal("expired code redeemed")
	}
	renewed, err := s.RefreshToken(token.Value)
	if err != nil || renewed.Value != token.Value || renewed.Expires <= token.Expires {
		t.Fatal("renewal did not extend original token", err)
	}
	if got := s.Authorize(token.Value, "alice", GameID, r.ID); got != now.Add(120*time.Second).UnixMilli() {
		t.Fatal("room authorization not bounded", got)
	}
	*now = now.Add(11 * time.Minute)
	if _, err = s.RefreshToken(token.Value); err == nil {
		t.Fatal("expired token renewed")
	}
}

func TestConcurrentCreateAndJoin(t *testing.T) {
	s, _ := fixture(t)
	var wg sync.WaitGroup
	ids := make(chan string, 20)
	for i := 0; i < 20; i++ {
		wg.Go(func() {
			r, err := s.Create("alice", GameID, "concurrent", []byte("same"))
			if err != nil {
				t.Error(err)
				return
			}
			ids <- r.ID
			if _, err = s.Join(r.ID, "bob"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	close(ids)
	first := ""
	for id := range ids {
		if first != "" && first != id {
			t.Fatal("multiple rooms for one request")
		}
		first = id
	}
}

func TestCapacityExpiryAndShutdown(t *testing.T) {
	s, now := fixture(t)
	for i := 0; i < 128; i++ {
		if _, err := s.Create("alice", GameID, fmt.Sprint("r", i), nil); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Create("alice", GameID, "overflow", nil); err == nil {
		t.Fatal("room capacity exceeded")
	}
	*now = now.Add(31 * time.Minute)
	s.Cleanup()
	for _, r := range s.Closing() {
		if r.State != "closing" {
			t.Fatal("idle room not scheduled for closure")
		}
	}
	if len(s.Closing()) != 128 {
		t.Fatal("cleanup forgot close intents")
	}
	s.Stop()
	if _, err := s.Create("alice", GameID, "stopped", nil); err == nil {
		t.Fatal("shutdown accepted room")
	}
}
