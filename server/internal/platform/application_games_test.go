package platform

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestApplicationGamesIsTheOnlyAuthorizationSource(t *testing.T) {
	a := Application{Games: []string{"20000001"}}
	if a.permitsGame("20000001") {
		t.Fatal("historical document.games granted business access")
	}
	a.grants = []ApplicationGame{{GameID: "20000001", Platform: "android", Enabled: true, MinSDKVersion: "0.3.0"}, {GameID: "20000002", Platform: "ios", Enabled: false, MinSDKVersion: "0.3.0"}}
	if !a.permitsSDK("20000001", "android", "0.3.0") || a.permitsSDK("20000001", "ios", "0.3.0") || a.permitsSDK("20000002", "ios", "0.3.0") || a.permitsSDK("20000001", "android", "0.2.999") {
		t.Fatal("relationship platform/state/minimum was bypassed")
	}
}
func TestSDKMinimumUsesThreeBoundedIntegers(t *testing.T) {
	g := ApplicationGame{Enabled: true, MinSDKVersion: "0.3.0"}
	for _, v := range []string{"0.3.0", "0.3.0-0123456789abcdef-android-debug", "0.3.1", "1.0.0", "999.999.999"} {
		if !g.accepts(v) {
			t.Fatalf("minimum rejected %s", v)
		}
	}
	for _, v := range []string{"0.2.999", "0.0.0", "0.03.0", "1000.0.0", "0.3", "unknown"} {
		if g.accepts(v) {
			t.Fatalf("minimum admitted %s", v)
		}
	}
	for _, v := range []string{"0.3.0", "0.3.1", "1.0.0"} {
		for _, p := range []Platform{"android", "ios"} {
			if !(Release{}).accepts(p, Versions{SDK: v, HostContract: 2}) {
				t.Fatal("new version was gated by a legacy catalog map")
			}
		}
	}
}
func TestFirstSessionResourceIsAdditiveAndRenewalPreservesOldFields(t *testing.T) {
	for _, p := range []Platform{"android", "ios"} {
		s := releaseFixture()
		s.Now = func() time.Time { return time.UnixMilli(1000) }
		old := Game{ID: "20000001", Name: "Billiards", Module: "billiards", ModuleVersion: "1", ContentGameID: "billiards", CatalogURL: "https://example.test/catalog", CatalogChannel: "old", SDKVersion: "0.3.0-0123456789abcdef-android-debug"}
		selected := old
		selected.Resource = &GameResource{URL: "https://example.test/billiards.zip", Size: 123, SHA256: strings.Repeat("a", 64), Platform: p}
		session := Session{ID: "s", Launch: &selected, Expires: 3000}
		stored, err := marshalSession(&session)
		if err != nil || strings.Contains(string(stored), `"resource":`) || session.Launch.Resource == nil {
			t.Fatal("stored document breaks rolling compatibility or mutates selection")
		}
		initial := s.response(session, "ticket")
		renewed := s.renewalResponse(session, "next")
		if initial.Game.Resource == nil || renewed.Game.Resource != nil || !reflect.DeepEqual(*renewed.Game, old) || session.Launch.Resource == nil {
			t.Fatal("renewal changed pinned identity or returned a new resource")
		}
		raw, _ := json.Marshal(initial.Game)
		// Installed SDKs select recognized keys and ignore added keys. Model that
		// decoder explicitly; strict stored-document decoding is a separate boundary.
		var legacy struct {
			ID      string `json:"mg_id"`
			Catalog string `json:"catalog_url"`
			Channel string `json:"catalog_channel"`
			SDK     string `json:"sdk_version"`
		}
		if json.Unmarshal(raw, &legacy) != nil || legacy.ID != old.ID || legacy.Catalog != old.CatalogURL || legacy.Channel != old.CatalogChannel || legacy.SDK != old.SDKVersion {
			t.Fatal("additive field changed old wire types or values")
		}
	}
}
func TestResourceContractRejectsInvalidTrustInputs(t *testing.T) {
	good := GameResource{URL: "https://example.test/a.zip", Size: 123, SHA256: strings.Repeat("a", 64), Platform: "ios"}
	if !good.valid() {
		t.Fatal("valid resource rejected")
	}
	for _, url := range []string{"http://example.test/a.zip", "https://u:p@example.test/a.zip", "https://example.test/a.zip#f"} {
		r := good
		r.URL = url
		if r.valid() {
			t.Fatal("invalid URL admitted")
		}
	}
	for _, size := range []int64{0, -1, 64*1024*1024 + 1} {
		r := good
		r.Size = size
		if r.valid() {
			t.Fatal("invalid size admitted")
		}
	}
}

// Isolated fixture only; never connects to the shared TEST database.
func TestRelationshipPublicationAndNewGrantsStayOnOneResource(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	next := GameResource{URL: "https://example.test/new.zip", Size: 456, SHA256: strings.Repeat("b", 64), Platform: "android"}
	if e := f.store.PublishGameResource(ctx, "1001", next, "fixture"); e != nil {
		t.Fatal(e)
	}
	g, e := f.store.PutApplicationGame(ctx, ApplicationGame{AppID: "10000002", GameID: "1001", Platform: "android", Revision: 1, Enabled: false, MinSDKVersion: "0.3.0", Resource: next, UpdatedBy: "fixture"})
	// Publication advances every row's revision; stale authorizations are rejected.
	if e != Conflict {
		t.Fatal("publication did not advance authorization CAS", e, g)
	}
	g.Revision = 2
	if _, e = f.store.PutApplicationGame(ctx, g); e != nil {
		t.Fatal(e)
	}
	app := f.apps["10000001"]
	app.ID = "10000003"
	app.AppKey = ""
	if _, e = f.store.Register(ctx, app, "fixture"); e != nil {
		t.Fatal(e)
	}
	inherited, e := f.store.PutApplicationGame(ctx, ApplicationGame{AppID: app.ID, GameID: "1001", Platform: "android", Enabled: true, MinSDKVersion: "0.3.0", Resource: GameResource{URL: "https://example.test/stale.zip", Size: 123, SHA256: strings.Repeat("a", 64), Platform: "android"}, UpdatedBy: "fixture"})
	if e != nil || inherited.Resource != next {
		t.Fatal("new grant introduced divergent current resource", e)
	}
	for _, app := range []string{"10000001", "10000002", "10000003"} {
		var hash string
		if e = f.db.QueryRow("SELECT resource_sha256 FROM gp_application_games WHERE app_id=? AND mg_id=1001 AND platform='android'", app).Scan(&hash); e != nil || hash != next.SHA256 {
			t.Fatal("bulk publication diverged", e)
		}
	}
}

func TestApplicationGameSchemaHasOneGrantAndPublicationIndex(t *testing.T) {
	tables, e := expectedSchema()
	if e != nil {
		t.Fatal(e)
	}
	grant, ok := tables["gp_application_games"]
	if !ok || len(tables) != 7 {
		t.Fatal("authorization table missing")
	}
	if _, hasEnvironment := grant.columns["environment"]; hasEnvironment {
		t.Fatal("database-isolated grants must not duplicate environment")
	}
	if grant.indexes["PRIMARY"] != (indexContract{columns: "id", unique: true}) || grant.indexes["uniq_application_game_platform"] != (indexContract{columns: "app_id,mg_id,platform", unique: true}) || grant.indexes["idx_game_platform"] != (indexContract{columns: "mg_id,platform", unique: false}) {
		t.Fatal("grant uniqueness or bulk publication index missing")
	}
	if id := grant.columns["id"]; id.kind != "bigint unsigned" || id.nullable || id.extra != "auto_increment" {
		t.Fatal("grant physical primary key must be an unsigned auto-increment bigint")
	}
}

// Requires only the invocation-owned DB/Worker fixture; shared TEST is forbidden.
func TestDirectSDKInitialSessionAndRenewalHaveSeparateResourceSelection(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	_, err := f.store.PutApplicationGame(ctx, ApplicationGame{AppID: "10000001", GameID: "1001", Platform: "android", Enabled: true, MinSDKVersion: "0.3.0", Revision: 1, UpdatedBy: "fixture"})
	if err != nil {
		t.Fatal(err)
	}
	q := f.request("10000001", "alice", "direct-room")
	q.SDK = "0.2.999"
	if _, err = f.service.Load(ctx, q); err != Upgrade {
		t.Fatal("minimum version was bypassed", err)
	}
	q.SDK = "0.3.0"
	list, err := f.service.Init(ctx, InitRequest{AppID: q.AppID, AppKey: q.AppKey, Environment: q.Environment, UID: q.UID, Platform: q.Platform, Package: q.Package, Versions: q.Versions})
	if err != nil || len(list) != 1 || list[0].SDKVersion != "0.3.0" || list[0].CatalogURL != "" || list[0].Resource != nil {
		t.Fatal("bare SDK initialization depends on legacy routes", err)
	}
	loaded, err := f.service.Load(ctx, q)
	if err != nil || loaded.Game == nil || loaded.Game.Resource == nil || loaded.Game.Resource.Platform != "android" {
		t.Fatal("first session omitted its authorized ZIP", err)
	}
	// A broken next publication must not affect this session's credential renewal.
	if _, err = f.db.Exec("UPDATE gp_application_games SET resource_url='invalid-current-resource' WHERE app_id='10000001' AND mg_id=1001 AND platform='android'"); err != nil {
		t.Fatal(err)
	}
	renewed, err := f.service.Renew(ctx, loaded.ID, loaded.Ticket, "", false)
	if err != nil || renewed.Game == nil || renewed.Game.Resource != nil {
		t.Fatal("renewal queried/reselected current ZIP metadata", err)
	}
	if _, err = f.service.Load(ctx, q); err != Upstream {
		t.Fatal("new session bypassed current resource validation", err)
	}
}

func TestRelationshipConcurrentNewGrantAndPublication(t *testing.T) {
	f := newControlFixture(t)
	app := f.apps["10000001"]
	app.ID = "10000003"
	app.AppKey = ""
	if _, e := f.store.Register(context.Background(), app, "fixture"); e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	next := GameResource{URL: "https://example.test/next.zip", Size: 456, SHA256: strings.Repeat("b", 64), Platform: "android"}
	start := make(chan struct{})
	done := make(chan error, 2)
	go func() { <-start; done <- f.store.PublishGameResource(ctx, "1001", next, "fixture") }()
	go func() {
		<-start
		_, e := f.store.PutApplicationGame(ctx, ApplicationGame{AppID: app.ID, GameID: "1001", Platform: "android", Enabled: true, MinSDKVersion: "0.3.0", Resource: GameResource{URL: "https://example.test/old.zip", Size: 123, SHA256: strings.Repeat("a", 64), Platform: "android"}, UpdatedBy: "fixture"})
		done <- e
	}()
	close(start)
	for i := 0; i < 2; i++ {
		if e := <-done; e != nil {
			t.Fatal("grant/publication failed to serialize", e)
		}
	}
	var count, resources int
	if e := f.db.QueryRow("SELECT COUNT(*),COUNT(DISTINCT resource_sha256) FROM gp_application_games WHERE mg_id=1001 AND platform='android'").Scan(&count, &resources); e != nil || count != 3 || resources != 1 {
		t.Fatal("concurrent grant caused divergent current resources", e)
	}
	r, e := f.store.gameResource(ctx, app.ID, "1001", "android")
	if e != nil || r != next {
		t.Fatal("new grant did not converge with publication", e)
	}
}
