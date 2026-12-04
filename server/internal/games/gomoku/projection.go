package gomoku

import (
	"context"

	"billiards.local/server/internal/gamecontract"
	game "billiards.local/server/internal/gomoku"
)

// Only authenticated, application-scoped aliases may leave the module. Missing
// aliases fail closed rather than exposing a gpu2- subject or an empty player.
func (m *Module) translator(ctx context.Context, v gamecontract.Access, actors []string) (func(string) (string, error), error) {
	users, err := m.identities(ctx, v.Environment, v.AppID, actors...)
	if err != nil {
		return nil, err
	}
	return func(actor string) (string, error) {
		if actor == "" {
			return "", nil
		}
		uid, ok := users[actor]
		if !ok || uid == "" {
			return "", gamecontract.Error("temporarily_unavailable")
		}
		return uid, nil
	}, nil
}

func (m *Module) projectRoom(ctx context.Context, v gamecontract.Access, r *game.Room) error {
	actors := []string{}
	for i, seat := range r.Seats {
		if seat != nil {
			actors = append(actors, seat.UserID)
		}
		actors = append(actors, r.Participants[i].UserID)
		if r.Result != nil {
			actors = append(actors, r.Result.Participants[i].UserID)
		}
	}
	translate, err := m.translator(ctx, v, actors)
	if err != nil {
		return err
	}
	for i, seat := range r.Seats {
		if seat != nil {
			if seat.UserID, err = translate(seat.UserID); err != nil {
				return err
			}
		}
		if r.Participants[i].UserID, err = translate(r.Participants[i].UserID); err != nil {
			return err
		}
		if r.Result != nil {
			if r.Result.Participants[i].UserID, err = translate(r.Result.Participants[i].UserID); err != nil {
				return err
			}
		}
	}
	return nil
}

func (m *Module) projectResult(ctx context.Context, v gamecontract.Access, r *game.Result) error {
	translate, err := m.translator(ctx, v, []string{r.Participants[0].UserID, r.Participants[1].UserID})
	if err != nil {
		return err
	}
	for i := range r.Participants {
		if r.Participants[i].UserID, err = translate(r.Participants[i].UserID); err != nil {
			return err
		}
	}
	return nil
}
