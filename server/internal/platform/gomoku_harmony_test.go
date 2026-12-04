package platform

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"testing"

	"billiards.local/server/internal/gamecontract"
	gomokumodule "billiards.local/server/internal/games/gomoku"
	"billiards.local/server/internal/gomoku"
)

func TestGomokuHarmonyRequiresGrantAndUsesAuthoritativeRoom(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	if err := gomoku.Bootstrap(ctx, f.db); err != nil {
		t.Fatal(err)
	}
	rooms := gomoku.NewService(f.db, "example-tenant")
	rooms.Now = f.now
	module := gomokumodule.New(rooms, f.service, f.store.ExternalUsers)
	f.service.Modules["gomoku"] = module
	if _, err := f.store.RegisterGame(ctx, RegisteredGame{Game: Game{ID: "20000002", Name: "五子棋", Module: "gomoku", ModuleVersion: "1", Platforms: []Platform{"android", "ios", "harmony"}}, Key: "gomoku", ContentGameID: "gomoku", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	app := f.apps["10000001"]
	app.Packages["harmony"] = []string{"dev.gameplatform.example.harmony"}
	if err := f.store.UpdateApplication(ctx, app, "fixture"); err != nil {
		t.Fatal(err)
	}
	q := f.request(app.ID, "harmony-player", "5537")
	q.GameID, q.Platform, q.Package, q.SDK = "20000002", "harmony", "dev.gameplatform.example.harmony", "0.3.0"
	raw, _ := json.Marshal(Scope{Environment: q.Environment, AppID: q.AppID, GameID: q.GameID, UID: q.UID, RoomID: q.RoomID})
	q.Code = base64.RawURLEncoding.EncodeToString(raw)
	if _, err := f.service.Load(ctx, q); err != GameDenied {
		t.Fatal("missing Harmony grant was not rejected", err)
	}
	f.grant(app.ID, q.GameID, "android")
	if _, err := f.service.Load(ctx, q); err != GameDenied {
		t.Fatal("Android grant authorized Harmony", err)
	}
	f.grant(app.ID, q.GameID, "harmony")
	loaded, err := f.service.Load(ctx, q)
	if err != nil || loaded.Game == nil || loaded.Game.Module != "gomoku" || loaded.Game.Resource == nil || loaded.Game.Resource.Platform != "harmony" {
		t.Fatal("Harmony did not select its authorized Gomoku resource", err)
	}
	v := f.authenticated(loaded)
	snapshot, err := module.Snapshot(ctx, v.access())
	if err != nil {
		t.Fatal(err)
	}
	var state gomoku.Room
	if err = json.Unmarshal(snapshot.State, &state); err != nil || state.RoomID != q.RoomID || state.ControlVersion != 2 {
		t.Fatal("invalid authoritative projection", err)
	}
	command := gomoku.Command{RoomID: state.RoomID, InstanceID: state.InstanceID, MatchID: state.MatchID, ExpectedRevision: state.Revision, OperationID: state.MatchID + ".00000000-0000-4000-8000-000000000001", Kind: "join"}
	body, _ := json.Marshal(command)
	var c gamecontract.Command
	_ = json.Unmarshal(body, &c)
	if _, err = f.service.Command(ctx, v, c); err != nil {
		t.Fatal("Harmony join failed", err)
	}
	snapshot, err = module.Snapshot(ctx, v.access())
	if err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(snapshot.State, &state)
	if state.Seats[0] == nil || state.Seats[0].UserID != q.UID {
		t.Fatal("Harmony player was not projected back to the external UID")
	}
	q.Package = "unregistered.harmony.app"
	if _, err = f.service.Load(ctx, q); err != AppDisabled {
		t.Fatal("package check was bypassed", err)
	}
}
