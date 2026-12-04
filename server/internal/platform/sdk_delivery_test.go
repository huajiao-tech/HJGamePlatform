package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"
	"time"
)

func releaseFixture() *Service {
	return &Service{Release: Release{SDKReleases: map[Platform]map[string]SDKDelivery{
		"android": {"0.3.0-0123456789abcdef-android-debug": {CatalogURL: "https://content.example.test/catalog?channel=release-a", CatalogChannel: "release-a", Games: []string{"20000001"}}},
	}}}
}
func TestSDKReleasePolicyUsesExactVersionAndNeverFallsBack(t *testing.T) {
	s := releaseFixture()
	for _, version := range []string{"1000.0.0", "00.3.0", "0.3.0-0123456789abcdef-android-release", "unknown"} {
		if s.Release.accepts("android", Versions{SDK: version, HostContract: 2}) {
			t.Fatalf("unexpected compatible alias %q", version)
		}
	}
	if !s.Release.accepts("android", Versions{SDK: "0.3.0-0123456789abcdef-android-debug", HostContract: 2}) {
		t.Fatal("exact release rejected")
	}
}
func TestSDKReleaseLaunchDescriptorIsDynamicAndApplicationNeutral(t *testing.T) {
	s := releaseFixture()
	v := Versions{SDK: "0.3.0-0123456789abcdef-android-debug", HostContract: 2}
	game := Game{ID: "20000001", Name: "game", Module: "example-module", ModuleVersion: "7", ContentGameID: "content-from-registry"}
	got, err := s.launchGame("android", v, game)
	if err != nil || got.ContentGameID != "content-from-registry" || got.SDKVersion != v.SDK || got.CatalogChannel != "release-a" {
		t.Fatal("descriptor did not come from registration and release policy")
	}
	wire, err := json.Marshal(got)
	if err != nil || !bytes.Contains(wire, []byte(`"capabilities":[]`)) {
		t.Fatal("Android descriptor must satisfy the array wire schema")
	}
	// This is a contract fixture, not registration/publication or execution of a second game.
	game.ID = "99000001"
	game.ContentGameID = "unlisted-contract-fixture"
	if _, err = s.launchGame("android", v, game); err != nil {
		t.Fatal("legacy release.games must not be a second authorization gate")
	}
}
func TestSDKReleaseDescriptorRejectsMissingAndInvalidReleaseData(t *testing.T) {
	s := releaseFixture()
	v := Versions{SDK: "0.3.0-0123456789abcdef-android-debug", HostContract: 2}
	if _, err := s.launchGame("android", v, Game{ID: "20000001"}); err != Upstream {
		t.Fatal("missing content binding accepted")
	}
	v.SDK = "unknown"
	if _, err := s.launchGame("android", v, Game{ID: "20000001"}); err != Upgrade {
		t.Fatal("unknown release accepted")
	}
}
func TestSessionResponseCarriesThePersistedLaunchDescriptor(t *testing.T) {
	s := releaseFixture()
	s.Now = func() time.Time { return time.UnixMilli(1000) }
	game := &Game{ID: "20000001", SDKVersion: "release-a", ContentGameID: "billiards", CatalogChannel: "release-a"}
	session := Session{ID: "session", Platform: "android", User: UserInfo{UID: "user", Nickname: "User", Avatar: "https://avatar.example.test/user.png", Gender: ""}, Expires: 2000, Launch: game, Scope: Scope{GameID: "20000001", RoomID: "room"}}
	raw, err := json.Marshal(session)
	if err != nil {
		t.Fatal(err)
	}
	var saved Session
	if err = json.Unmarshal(raw, &saved); err != nil {
		t.Fatalf("fixture roundtrip: %v", err)
	}
	if s.response(saved, "ticket").Game.ContentGameID != "billiards" {
		t.Fatal("renewal lost its pinned content descriptor")
	}
}

// Uses only the invocation-owned MySQL fixture, never the shared TEST database.
func TestSDKReleaseSessionPinsAuthorizedContentAcrossRenewal(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	q := f.request("10000001", "alice", "owned-room")
	list, err := f.service.Init(ctx, InitRequest{AppID: q.AppID, AppKey: q.AppKey, Environment: q.Environment, UID: q.UID, Platform: q.Platform, Package: q.Package, Versions: q.Versions})
	if err != nil || len(list) != 1 || list[0].ContentGameID != "billiards" || list[0].SDKVersion != q.SDK {
		t.Fatal("application/version discovery failed", err)
	}
	loaded, err := f.service.Load(ctx, q)
	if err != nil || loaded.Game == nil || loaded.Game.CatalogChannel != "fixture" {
		t.Fatal("authenticated launch missing", err)
	}
	policy := f.service.Release.SDKReleases["android"][q.SDK]
	policy.CatalogChannel = "next-channel"
	f.service.Release.SDKReleases["android"][q.SDK] = policy
	renewed, err := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
	if err != nil || renewed.Game == nil || renewed.Game.CatalogChannel != "fixture" {
		t.Fatal("renewal changed its persisted launch source", err)
	}
	q.SDK = "unpublished"
	if _, err = f.service.Load(ctx, q); err != Upgrade {
		t.Fatal("unknown SDK release bypassed authorization")
	}
}
