package gomoku

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/gomoku"
)

func TestProjectionUsesApplicationAliasesAndFailsClosed(t *testing.T) {
	v := gamecontract.Access{Scope: gamecontract.Scope{Environment: "test", AppID: "10000002", UID: "用户甲"}, Subject: "gpu2-first"}
	if err := allowed(v); err != nil {
		t.Fatal("an authenticated subject from a standalone application must be accepted", err)
	}
	missing := false
	m := &Module{identities: func(_ context.Context, env, app string, _ ...string) (map[string]string, error) {
		if env != "test" || app != v.AppID {
			t.Fatal("alias lookup escaped the authenticated scope")
		}
		users := map[string]string{"gpu2-first": "用户甲", "gpu2-second": "用户乙"}
		if missing {
			delete(users, "gpu2-second")
		}
		return users, nil
	}}
	room := func() *game.Room {
		r := game.NewRoom("gpr2-internal", "1")
		r.Seats[0] = &game.Seat{UserID: "gpu2-first"}
		r.Participants = [2]game.Participant{{UserID: "gpu2-first"}, {UserID: "gpu2-second"}}
		r.Result = &game.Result{Participants: r.Participants}
		return r
	}
	r := room()
	if err := m.projectRoom(context.Background(), v, r); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(r)
	if strings.Contains(string(raw), "gpu2-") || r.Seats[0].UserID != v.UID || r.Participants[1].UserID != "用户乙" || r.Result.Participants[1].UserID != "用户乙" {
		t.Fatal("snapshot exposed internal identities", string(raw))
	}
	result := room().Result
	if err := m.projectResult(context.Background(), v, result); err != nil || result.Participants[0].UserID != v.UID {
		t.Fatal("historical result projection", err)
	}
	missing = true
	for _, err := range []error{m.projectRoom(context.Background(), v, room()), m.projectResult(context.Background(), v, room().Result)} {
		if !errors.Is(err, gamecontract.Error("temporarily_unavailable")) {
			t.Fatal("missing aliases must fail closed", err)
		}
	}
	v.Subject = ""
	if allowed(v) != game.ErrForbidden {
		t.Fatal("bare external UID must not authorize a player")
	}
}
