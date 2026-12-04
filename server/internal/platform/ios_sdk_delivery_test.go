package platform

import (
	"context"
	"reflect"
	"testing"
)

const iosSDKFixtureVersion = "0.3.0-0123456789abcdef-ios-debug"

func TestIOSSDKReleaseIsExactAndPlatformScoped(t *testing.T) {
	s := releaseFixture()
	s.Release.SDKReleases["ios"] = map[string]SDKDelivery{iosSDKFixtureVersion: {
		CatalogURL: "https://content.example.test/catalog?channel=ios-a", CatalogChannel: "ios-a", Games: []string{"20000001"},
	}}
	s.Release.Combinations = map[Platform][]Versions{
		"ios":     {{SDK: "2.0.0", HostContract: 2}},
		"harmony": {{SDK: "2.0.0", HostContract: 2}},
	}
	for _, version := range []string{"1000.0.0", "00.3.0", "0.3.0-0123456789abcdef-ios-release", "0.3.0-0123456789abcdef-android-debug", "unknown"} {
		if s.Release.accepts("ios", Versions{SDK: version, HostContract: 2}) {
			t.Fatalf("iOS accepted an unregistered version %q", version)
		}
	}
	v := Versions{SDK: iosSDKFixtureVersion, HostContract: 2}
	if !s.Release.accepts("ios", v) || s.Release.accepts("android", v) || s.Release.accepts("ios", Versions{SDK: v.SDK, HostContract: 1}) {
		t.Fatal("SDK release bypassed platform or host-contract isolation")
	}
	game := Game{ID: "20000001", Module: "billiards", ModuleVersion: "1", ContentGameID: "billiards"}
	resolved, err := s.launchGame("ios", v, game)
	if err != nil || resolved == nil || resolved.SDKVersion != v.SDK || resolved.CatalogChannel != "ios-a" || resolved.CatalogURL != s.Release.SDKReleases["ios"][v.SDK].CatalogURL {
		t.Fatalf("iOS did not resolve the complete launch descriptor: %v", err)
	}
	if resolved.Capabilities == nil || len(resolved.Capabilities) != 0 {
		t.Fatal("iOS descriptor must expose an empty capability array")
	}
	game.ID = "20000002"
	if _, err = s.launchGame("ios", v, game); err != nil {
		t.Fatal("legacy catalog games incorrectly gated business access")
	}
	if !s.Release.accepts("harmony", Versions{SDK: "2.0.0", HostContract: 2}) {
		t.Fatal("iOS migration changed the Harmony version policy")
	}
	delete(s.Release.SDKReleases, "ios")
	if !s.Release.accepts("ios", Versions{SDK: "2.0.0", HostContract: 2}) {
		t.Fatal("new SDK admission must not depend on legacy catalog mappings")
	}
}

// Every database and callback belongs to this invocation's isolated fixture.
func TestIOSSDKSessionPinsContentAndRetainsApplicationAuthorization(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	registered, err := f.store.Game(ctx, "1001")
	if err != nil {
		t.Fatal(err)
	}
	registered.Platforms = append(registered.Platforms, "ios")
	if _, err = f.store.UpdateGame(ctx, registered); err != nil {
		t.Fatal(err)
	}
	app := f.apps["10000001"]
	app.Packages["ios"] = []string{"test.ios.app"}
	if err = f.store.UpdateApplication(ctx, app, "fixture"); err != nil {
		t.Fatal(err)
	}
	f.grant("10000001", "1001", "ios")
	f.service.Release.SDKReleases["ios"] = map[string]SDKDelivery{iosSDKFixtureVersion: {
		CatalogURL: "https://content.example.test/ios-catalog", CatalogChannel: "ios-fixture", Games: []string{"1001"},
	}}
	q := f.request("10000001", "alice", "ios-owned-room")
	q.Platform, q.Package, q.SDK = "ios", "test.ios.app", iosSDKFixtureVersion
	init := InitRequest{AppID: q.AppID, AppKey: q.AppKey, Environment: q.Environment, UID: q.UID, Platform: q.Platform, Package: q.Package, Versions: q.Versions}
	list, err := f.service.Init(ctx, init)
	if err != nil || len(list) != 1 || list[0].SDKVersion != q.SDK || list[0].CatalogChannel != "ios-fixture" {
		t.Fatalf("iOS discovery did not use the release policy: %v", err)
	}
	loaded, err := f.service.Load(ctx, q)
	if err != nil || loaded.Game == nil || loaded.Game.CatalogChannel != "ios-fixture" {
		t.Fatalf("iOS session did not persist the launch descriptor: %v", err)
	}
	policy := f.service.Release.SDKReleases["ios"][q.SDK]
	policy.CatalogURL, policy.CatalogChannel = "https://content.example.test/next", "next-ios"
	f.service.Release.SDKReleases["ios"][q.SDK] = policy
	expected := *loaded.Game
	expected.Resource = nil
	renewed, err := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
	if err != nil || !reflect.DeepEqual(renewed.Game, &expected) {
		t.Fatalf("iOS renewal changed its pinned content: %v", err)
	}
	reauthenticated, err := f.service.Renew(ctx, loaded.ID, renewed.Ticket, q.Code, true)
	if err != nil || !reflect.DeepEqual(reauthenticated.Game, &expected) {
		t.Fatalf("iOS reauthentication changed its pinned content: %v", err)
	}
	q.Package = "unregistered.ios.app"
	if _, err = f.service.Load(ctx, q); err != AppDisabled {
		t.Fatal("iOS bypassed application package authorization", err)
	}
	q.Package, q.SDK = "test.ios.app", "unpublished"
	if _, err = f.service.Load(ctx, q); err != Upgrade {
		t.Fatal("iOS accepted an unpublished SDK", err)
	}
	q.SDK, q.Platform = iosSDKFixtureVersion, "android"
	if _, err = f.service.Load(ctx, q); err != Upgrade {
		t.Fatal("Android accepted an iOS SDK release", err)
	}
	policy.Games = []string{"20000002"}
	f.service.Release.SDKReleases["ios"][iosSDKFixtureVersion] = policy
	if list, err = f.service.Init(ctx, init); err != nil || len(list) != 1 {
		t.Fatal("legacy catalog games incorrectly filtered discovery", err)
	}
	q.Platform = "ios"
	if _, err = f.service.Load(ctx, q); err != nil {
		t.Fatal("iOS load blocked by the release's allowed games", err)
	}
	ungranted := RegisteredGame{Game: Game{ID: "1002", Name: "Not granted", Module: "billiards", ModuleVersion: "1", Platforms: []Platform{"ios"}}, Key: "ios-not-granted", ContentGameID: "billiards", Enabled: true}
	if _, err = f.store.RegisterGame(ctx, ungranted); err != nil {
		t.Fatal(err)
	}
	policy.Games = []string{"1002"}
	f.service.Release.SDKReleases["ios"][q.SDK] = policy
	q.GameID = "1002"
	if _, err = f.service.Load(ctx, q); err != GameDenied {
		t.Fatal("SDK release policy granted a game outside the application's authorization", err)
	}
}
