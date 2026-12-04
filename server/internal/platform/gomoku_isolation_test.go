package platform

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"billiards.local/server/internal/gamecontract"
	gomokumodule "billiards.local/server/internal/games/gomoku"
	"billiards.local/server/internal/gomoku"
)

// Each control fixture owns its schema and callback/Worker ports. This test may
// run in the ordinary package phase without mutating another test's database.
func TestGomokuPlatformApplicationsIsolatePlayersGrowthAndResults(t *testing.T) {
	f := newControlFixture(t)
	ctx := context.Background()
	if err := gomoku.Bootstrap(ctx, f.db); err != nil {
		t.Fatal(err)
	}
	rooms := gomoku.NewService(f.db, "example-tenant")
	rooms.Now = f.now
	module := gomokumodule.New(rooms, f.service, f.store.ExternalUsers)
	f.service.Modules["gomoku"] = module
	if _, err := f.store.RegisterGame(ctx, RegisteredGame{Game: Game{ID: "20000002", Name: "五子棋", Module: "gomoku", ModuleVersion: "1", Platforms: []Platform{"android"}}, Key: "gomoku", ContentGameID: "gomoku", Enabled: true}); err != nil {
		t.Fatal(err)
	}
	delivery := f.service.Release.SDKReleases["android"]["0.2.0"]
	delivery.Games = append(delivery.Games, "20000002")
	f.service.Release.SDKReleases["android"]["0.2.0"] = delivery
	request := func(app, uid string) SessionRequest {
		q := f.request(app, uid, "same-room")
		q.GameID = "20000002"
		raw, _ := json.Marshal(Scope{Environment: q.Environment, AppID: q.AppID, GameID: q.GameID, RoomID: q.RoomID, UID: q.UID})
		q.Code = base64.RawURLEncoding.EncodeToString(raw)
		return q
	}
	if _, err := f.service.Load(ctx, request("10000002", "player1")); err == nil {
		t.Fatal("an application without a game grant was admitted")
	}
	for _, id := range []string{"10000001", "10000002"} {
		app := f.apps[id]
		app.Games = append(app.Games, "20000002")
		if err := f.store.UpdateApplication(ctx, app, "fixture"); err != nil {
			t.Fatal(err)
		}
		app.Revision++
		f.apps[id] = app
		f.grant(id, "20000002", "android")
	}
	load := func(app, uid string) Session {
		t.Helper()
		response, err := f.service.Load(ctx, request(app, uid))
		if err != nil {
			t.Fatal("authorized application failed to load", app, err)
		}
		return f.authenticated(response)
	}
	snapshot := func(v Session) *gomoku.Room {
		t.Helper()
		snap, err := module.Snapshot(ctx, v.access())
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(snap.State), "gpu2-") || strings.Contains(string(snap.State), "gpr2-") {
			t.Fatal("internal identity leaked to the client")
		}
		var state gomoku.Room
		if err := json.Unmarshal(snap.State, &state); err != nil {
			t.Fatal(err)
		}
		return &state
	}
	send := func(v Session, kind string, modify func(*gomoku.Command)) gamecontract.Command {
		t.Helper()
		r := snapshot(v)
		n := f.sequence.Add(1)
		cmd := gomoku.Command{RoomID: r.RoomID, InstanceID: r.InstanceID, MatchID: r.MatchID, ExpectedRevision: r.Revision, OperationID: fmt.Sprintf("%s.%08x-0000-4000-8000-%012x", r.MatchID, n, n), Kind: kind}
		if modify != nil {
			modify(&cmd)
		}
		raw, _ := json.Marshal(cmd)
		var c gamecontract.Command
		_ = json.Unmarshal(raw, &c)
		if _, err := f.service.Command(ctx, v, c); err != nil {
			t.Fatal(kind, err)
		}
		return c
	}
	a, b := load("10000001", "player1"), load("10000002", "player1")
	if a.Subject == b.Subject || a.InternalRoom == b.InternalRoom {
		t.Fatal("application identities collided")
	}
	peer := load("10000002", "player2")
	send(b, "join", nil)
	send(peer, "join", nil)
	r := snapshot(b)
	if r.Seats[0].UserID != b.UID || r.Seats[1].UserID != peer.UID || snapshot(a).Seats[0] != nil {
		t.Fatal("room or external player projection is not isolated")
	}
	// Kick is supplied with the external UID, then fenced by membership in Apply.
	kick := send(b, "kick", func(c *gomoku.Command) {
		c.TargetUserID, c.TargetMembershipID = peer.UID, r.Seats[1].MembershipID
	})
	if snapshot(b).Seats[1] != nil {
		t.Fatal("external kick target was not resolved")
	}
	if _, err := f.service.Command(ctx, b, kick); err != nil {
		t.Fatal("kick retry lost its idempotent receipt", err)
	}
	send(peer, "join", nil)
	yes := true
	ready := func(c *gomoku.Command) { c.Ready = &yes }
	send(b, "ready", ready)
	send(peer, "ready", ready)
	send(b, "start", nil)
	if err := module.Touch(ctx, b.access(), false); err != nil {
		t.Fatal("subject-scoped presence failed", err)
	}
	send(b, "end_game", nil)
	match := snapshot(b).Result.MatchID
	stored, err := rooms.Get(ctx, b.InternalRoom, "1")
	if err != nil || stored.Result.Participants[0].UserID != b.Subject || stored.Seats[1].UserID != peer.Subject {
		t.Fatal("persistence used an external UID", err)
	}
	result, err := module.Result(ctx, b.access(), match)
	if err != nil || strings.Contains(string(result), "gpu2-") {
		t.Fatal("result projection", string(result), err)
	}
	production := Session{Scope: Scope{Environment: "prod", AppID: b.AppID, UID: b.UID}, Subject: actorKey(Scope{Environment: "prod", AppID: b.AppID, UID: b.UID})}
	for _, v := range []Session{a, production} {
		if _, err := module.Result(ctx, v.access(), match); err != gomoku.ErrForbidden {
			t.Fatal("cross-application/environment result was readable", err)
		}
		for _, kind := range []string{"settlement_get", "settlement_seen"} {
			if _, _, err := module.Message(ctx, v.access(), kind, match); err != gomoku.ErrForbidden {
				t.Fatal("private settlement escaped scope", kind, err)
			}
		}
	}
	_, pending, err := module.Message(ctx, b.access(), "settlement_get", match)
	if err != nil || pending["settlement"].(*gomoku.Settlement).Status != "pending" {
		t.Fatal("pending settlement missing", err)
	}
	// Two independent service instances consume the same durable jobs. A retry
	// must neither mix accounts nor award the same match twice.
	consumer := gomoku.NewService(f.db, "example-tenant")
	consumer.Now = f.now
	for i := 0; i < 3; i++ {
		done, err := consumer.SettleNext(ctx)
		if err != nil || done != (i < 2) {
			t.Fatal("durable settlement/retry", i, done, err)
		}
	}
	for _, tc := range []struct {
		v    Session
		want int64
	}{{a, 0}, {b, 2}, {peer, 2}, {production, 0}} {
		_, body, err := module.Message(ctx, tc.v.access(), "growth_get", "")
		if err != nil || body["growth"].(*gomoku.Growth).LifetimeTrophies != tc.want {
			t.Fatal("application growth mixed", tc.v.AppID, err)
		}
		_, body, err = module.Message(ctx, tc.v.access(), "settlements_get", "")
		if err != nil || len(body["matchIds"].([]string)) != int(tc.want/2) {
			t.Fatal("application settlement list mixed", tc.v.AppID, err)
		}
	}
	_, settled, err := module.Message(ctx, b.access(), "settlement_get", match)
	if err != nil || settled["settlement"].(*gomoku.Settlement).GrantedReward != 2 || settled["settlement"].(*gomoku.Settlement).Status != "settled" {
		t.Fatal("isolated reward was not paid", err)
	}
	if _, _, err := module.Message(ctx, b.access(), "settlement_seen", match); err != nil {
		t.Fatal(err)
	}
	_, body, err := module.Message(ctx, peer.access(), "settlements_get", "")
	if err != nil || len(body["matchIds"].([]string)) != 1 {
		t.Fatal("one account acknowledged another account's settlement", err)
	}
}
