package platform

import (
	"context"
	"testing"
)

func TestControlSQLCatalogUsesDatabaseAndInstalledDescriptor(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	original, e := f.store.Game(ctx, "1001")
	if e != nil {
		t.Fatal(e)
	}
	original.Name = "Database display name"
	if _, e = f.store.UpdateGame(ctx, original); e != nil {
		t.Fatal(e)
	}
	for _, g := range []RegisteredGame{
		{Game: Game{ID: "1002", Name: "Unknown module", Module: "not-installed", ModuleVersion: "1", Platforms: []Platform{"android"}}, Key: "missing", ContentGameID: "billiards", Enabled: true},
		{Game: Game{ID: "1003", Name: "Wrong version", Module: "billiards", ModuleVersion: "999", Platforms: []Platform{"android"}}, Key: "wrong-version", ContentGameID: "billiards", Enabled: true},
		{Game: Game{ID: "1004", Name: "Database-only registration", Module: "billiards", ModuleVersion: "1", Platforms: []Platform{"android"}, Capabilities: []string{"game.billiards.core", "not-implemented"}}, Key: "extra", ContentGameID: "billiards", Enabled: true},
	} {
		if _, e = f.store.RegisterGame(ctx, g); e != nil {
			t.Fatal(e)
		}
	}
	app := f.apps["10000001"]
	for _, id := range []string{"1002", "1003", "1004"} {
		f.grant(app.ID, id, "android")
	}
	app.Games = append(app.Games, "1002", "1003", "1004")
	if e = f.store.UpdateApplication(ctx, app, "fixture"); e != nil {
		t.Fatal(e)
	}
	app, e = f.store.Application(ctx, "test", app.ID)
	if e != nil {
		t.Fatal(e)
	}
	games, e := f.service.Catalog(ctx, app, "android")
	if e != nil {
		t.Fatal(e)
	}
	if len(games) != 2 || games[0].ID != "1001" || games[0].Name != "Database display name" || games[1].ID != "1004" {
		t.Fatal("catalog did not use database registration and installed module")
	}
	for _, c := range games[1].Capabilities {
		if c == "not-implemented" {
			t.Fatal("catalog advertised absent implementation")
		}
	}
	if _, e = f.service.game(ctx, "1002"); e != GameDenied {
		t.Fatal("missing module accepted")
	}
	if _, e = f.service.game(ctx, "1003"); e != GameDenied {
		t.Fatal("wrong module version accepted")
	}
}
