package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestHarmonySDKAdmissionUsesDirectResourcesAndPlatformIsolation(t *testing.T) {
	s := releaseFixture()
	v := Versions{SDK: "0.3.0", Runtime: "2.0.0", Resource: "2.0.0", HostContract: 2}
	if !s.Release.accepts("harmony", v) {
		t.Fatal("Harmony required a legacy release or local game list")
	}
	for _, bad := range []Versions{{SDK: "0.3.0", HostContract: 1}, {SDK: "00.3.0", HostContract: 2}, {SDK: "unknown", HostContract: 2}, {SDK: "0.3.0-0123456789abcdef-android-debug", HostContract: 2}} {
		if s.Release.accepts("harmony", bad) {
			t.Fatalf("Harmony accepted an invalid or other-platform SDK: %q", bad.SDK)
		}
	}
	game := Game{ID: "99000001", Module: "future-module", ModuleVersion: "1", ContentGameID: "future-game"}
	resolved, err := s.launchGame("harmony", v, game)
	if err != nil || resolved == nil || resolved.ContentGameID != game.ContentGameID || resolved.SDKVersion != v.SDK || resolved.CatalogURL != "" || resolved.Capabilities == nil {
		t.Fatal("new Harmony game depended on a fixed SDK catalog", err)
	}
	resource := GameResource{URL: "https://content.example.test/future.zip", Size: 123, SHA256: strings.Repeat("a", 64), Platform: "harmony"}
	grant := ApplicationGame{AppID: "10000001", GameID: game.ID, Platform: "harmony", Enabled: true, MinSDKVersion: v.SDK, Resource: resource, UpdatedBy: "fixture"}
	if !resource.valid() || !grant.valid() {
		t.Fatal("Harmony resource or grant rejected")
	}
	grant.Resource.Platform = "android"
	if grant.valid() {
		t.Fatal("grant accepted a resource for another platform")
	}
	resource.Platform = "unknown"
	if resource.valid() {
		t.Fatal("unknown resource platform was enabled")
	}
	// Harmony uses the same bare M.F.B policy without registering legacy aliases.
	for _, p := range []Platform{"android", "ios", "web"} {
		if !s.Release.accepts(p, v) {
			t.Fatalf("existing %s direct SDK policy changed", p)
		}
	}
}

func TestHarmonyResourceWireContractMatchesDeliveryPlatforms(t *testing.T) {
	raw, err := os.ReadFile("../../../contracts/game-platform-v2/openapi.json")
	if err != nil {
		t.Fatal(err)
	}
	var contract struct {
		Components struct {
			Schemas map[string]json.RawMessage `json:"schemas"`
		} `json:"components"`
	}
	if err = json.Unmarshal(raw, &contract); err != nil {
		t.Fatal(err)
	}
	var resource struct {
		Properties struct {
			Platform struct {
				Enum []Platform `json:"enum"`
			} `json:"platform"`
		} `json:"properties"`
	}
	if err = json.Unmarshal(contract.Components.Schemas["GameResource"], &resource); err != nil {
		t.Fatal(err)
	}
	platforms := resource.Properties.Platform.Enum
	if !reflect.DeepEqual(platforms, []Platform{"android", "ios", "harmony", "web"}) {
		t.Fatal("resource wire contract does not expose the implemented mobile delivery platforms")
	}
	for _, platform := range platforms {
		if !usesSDKDelivery(platform) {
			t.Fatal("wire contract advertises an unimplemented resource platform", platform)
		}
	}
}

// Every mutation is restricted to this invocation's disposable MySQL fixture.
func TestHarmonySDKSessionPinsResourceAndRequiresExactApplicationGrant(t *testing.T) {
	for _, platform := range []Platform{"harmony", "web"} {
		t.Run(string(platform), func(t *testing.T) {
			pkg := "com.example.demo." + string(platform)
			f := newControlFixture(t)
			ctx := context.Background()
			game, err := f.store.Game(ctx, "1001")
			if err != nil {
				t.Fatal(err)
			}
			game.Platforms = append(game.Platforms, platform)
			if _, err = f.store.UpdateGame(ctx, game); err != nil {
				t.Fatal(err)
			}
			app := f.apps["10000001"]
			app.Packages[platform] = []string{pkg}
			if err = f.store.UpdateApplication(ctx, app, "fixture"); err != nil {
				t.Fatal(err)
			}
			f.grant(app.ID, game.ID, platform)
			body, _ := json.Marshal(map[string]Platform{"platform": platform})
			req, _ := http.NewRequest("POST", f.server.URL+"/v2/server/mg_list", bytes.NewReader(body))
			key, _ := decodeSecret(app.CommunicationKey.SecretBase64)
			if err = Sign(req, body, "test", app.ID, "direct-catalog", key, f.now()); err != nil {
				t.Fatal(err)
			}
			response, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			raw, _ := io.ReadAll(response.Body)
			response.Body.Close()
			var catalog Response
			if json.Unmarshal(raw, &catalog) != nil || catalog.Code != 0 || response.StatusCode != 200 {
				t.Fatalf("signed %s catalog still requires a legacy combination: %s", platform, raw)
			}
			if _, err = f.store.PutApplicationGame(ctx, ApplicationGame{AppID: app.ID, GameID: game.ID, Platform: platform, Enabled: true, MinSDKVersion: "0.3.0", Revision: 1, UpdatedBy: "fixture"}); err != nil {
				t.Fatal(err)
			}
			q := f.request(app.ID, "alice", string(platform)+"-owned-room")
			q.Platform, q.Package, q.SDK = platform, pkg, "0.3.0"
			init := InitRequest{AppID: q.AppID, AppKey: q.AppKey, Environment: q.Environment, UID: q.UID, Platform: q.Platform, Package: q.Package, Versions: q.Versions}
			if platform == "harmony" {
				init.UID = ""
			}
			if _, err := f.service.Init(ctx, InitRequest{Platform: "android"}); err != Invalid {
				t.Fatalf("legacy Android initialization without a UID returned %v", err)
			}
			list, err := f.service.Init(ctx, init)
			if err != nil || len(list) != 1 || list[0].SDKVersion != q.SDK || list[0].CatalogURL != "" || list[0].Resource != nil {
				t.Fatal("Harmony discovery depended on an old catalog or exposed a resource before session authorization", err)
			}
			loaded, err := f.service.Load(ctx, q)
			if err != nil || loaded.Game == nil || loaded.Game.Resource == nil || loaded.Game.Resource.Platform != platform {
				t.Fatal("first Harmony session did not select its authorized resource", err)
			}
			expected := *loaded.Game
			expected.Resource = nil
			next := GameResource{URL: "https://content.example.test/next-harmony.zip", Size: 456, SHA256: strings.Repeat("b", 64), Platform: platform}
			if err = f.store.PublishGameResource(ctx, game.ID, next, "fixture"); err != nil {
				t.Fatal(err)
			}
			renewed, err := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
			if err != nil || !reflect.DeepEqual(renewed.Game, &expected) {
				t.Fatal("refresh selected another resource or changed game identity", err)
			}
			reauthenticated, err := f.service.Renew(ctx, loaded.ID, renewed.Ticket, q.Code, true)
			if err != nil || !reflect.DeepEqual(reauthenticated.Game, &expected) {
				t.Fatal("reauthentication selected another resource", err)
			}
			q = f.request(app.ID, "alice", string(platform)+"-next-room")
			q.Platform, q.Package, q.SDK = platform, pkg, "0.3.0"
			newSession, err := f.service.Load(ctx, q)
			if err != nil || newSession.Game == nil || newSession.Game.Resource == nil || *newSession.Game.Resource != next {
				t.Fatal("new session did not receive the newly published Harmony resource", err)
			}
			android, err := f.store.gameResource(ctx, app.ID, game.ID, "android")
			if err != nil || android.SHA256 != strings.Repeat("a", 64) {
				t.Fatal("Harmony publication changed Android's resource", err)
			}
			q.SDK = "0.2.999"
			if _, err = f.service.Load(ctx, q); err != Upgrade {
				t.Fatal("Harmony minimum SDK grant was bypassed", err)
			}
			q.SDK, q.Package = "0.3.0", "unregistered.app"
			if _, err = f.service.Load(ctx, q); err != AppDisabled {
				t.Fatal("Harmony package allowlist was bypassed", err)
			}
			ungranted := RegisteredGame{Game: Game{ID: "1002", Name: "Unlisted Harmony game", Module: "billiards", ModuleVersion: "1", Platforms: []Platform{platform}}, Key: "harmony-ungranted", ContentGameID: "billiards", Enabled: true}
			if _, err = f.store.RegisterGame(ctx, ungranted); err != nil {
				t.Fatal(err)
			}
			q.Package, q.GameID = pkg, ungranted.ID
			if _, err = f.service.Load(ctx, q); err != GameDenied {
				t.Fatal("Harmony loaded a game without an application grant")
			}
		})
	}
}
