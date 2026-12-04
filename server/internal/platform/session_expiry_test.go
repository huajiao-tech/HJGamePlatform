package platform

import (
	"context"
	"testing"
	"time"
)

func TestControlSQLSessionExpiryAndRefresh(t *testing.T) {
	for _, tc := range []struct {
		name                      string
		tokenTTL, roomTTL         time.Duration
		loadTTL, renewTTL         time.Duration
		loadRefresh, renewRefresh time.Duration
	}{
		{"two_hours", 2 * time.Hour, 2 * time.Hour, 2 * time.Hour, 2*time.Hour - 10*time.Second, 119 * time.Minute, 119*time.Minute - 10*time.Second},
		{"platform_cap", 4 * time.Hour, 4 * time.Hour, 2 * time.Hour, 2 * time.Hour, 119 * time.Minute, 119 * time.Minute},
		{"token_expires_first", 45 * time.Minute, 2 * time.Hour, 45 * time.Minute, 45*time.Minute - 10*time.Second, 44 * time.Minute, 44*time.Minute - 10*time.Second},
		{"room_expires_first", 2 * time.Hour, 30 * time.Second, 30 * time.Second, 30 * time.Second, 20 * time.Second, 20 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newControlFixture(t)
			f.tokenTTL.Store(tc.tokenTTL.Milliseconds())
			f.roomTTL.Store(tc.roomTTL.Milliseconds())
			ctx := context.Background()
			loaded := f.load("10000001", "alice", "expiry-room")
			check := func(response SessionResponse, ttl, refresh time.Duration) {
				t.Helper()
				want := f.now().Add(ttl).UnixMilli()
				if response.Expires != want || response.Refresh != refresh.Milliseconds() {
					t.Fatalf("expires=%d refresh=%d, want expires=%d refresh=%d", response.Expires, response.Refresh, want, refresh.Milliseconds())
				}
				v, err := f.service.Authenticate(ctx, response.ID, response.Ticket)
				if err != nil || v.RoomExpires != want {
					t.Fatalf("room authorization expiry=%d, want %d; authentication error=%v", v.RoomExpires, want, err)
				}
			}
			check(loaded, tc.loadTTL, tc.loadRefresh)
			f.clock.Add((10 * time.Second).Milliseconds())
			renewed, err := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
			if err != nil {
				t.Fatal(err)
			}
			check(renewed, tc.renewTTL, tc.renewRefresh)
			if renewed.ID != loaded.ID || renewed.Ticket == loaded.Ticket {
				t.Fatal("refresh must rotate the ticket on the same session")
			}
			if _, err := f.service.Authenticate(ctx, loaded.ID, loaded.Ticket); err == nil {
				t.Fatal("old ticket still grants game access")
			}
		})
	}
}

func TestControlSQLAuthenticatedUserSessionCap(t *testing.T) {
	f := newControlFixture(t)
	f.tokenTTL.Store((4 * time.Hour).Milliseconds())
	ctx := context.Background()
	app := f.apps["10000001"]
	app.RoomPolicy = "authenticated_app_user"
	if err := f.store.UpdateApplication(ctx, app, "fixture"); err != nil {
		t.Fatal(err)
	}
	loaded := f.load(app.ID, "alice", "session-cap-room")
	check := func(response SessionResponse) {
		t.Helper()
		if response.Expires != f.now().Add(2*time.Hour).UnixMilli() || response.Refresh != (119*time.Minute).Milliseconds() {
			t.Fatalf("session exceeds the two-hour cap or refresh differs from 119 minutes: expires=%d refresh=%d", response.Expires, response.Refresh)
		}
	}
	check(loaded)
	f.clock.Add((10 * time.Second).Milliseconds())
	renewed, err := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
	if err != nil {
		t.Fatal(err)
	}
	check(renewed)
}
