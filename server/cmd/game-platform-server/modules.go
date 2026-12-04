package main

import (
	"billiards.local/server/internal/gamecontract"
	"billiards.local/server/internal/games/billiards"
	gomokumodule "billiards.local/server/internal/games/gomoku"
	watermelonmodule "billiards.local/server/internal/games/watermelon"
	"billiards.local/server/internal/gomoku"
	"billiards.local/server/internal/room"
	watermelongame "billiards.local/server/internal/watermelon/game"
	"database/sql"
	"errors"
)

type installedModule struct {
	descriptor gamecontract.Descriptor
	build      func(*sql.DB, *room.Service, gamecontract.CommitGuard, gamecontract.IdentityResolver) gamecontract.Module
}

var installedModules = map[string]installedModule{
	"billiards": {(&billiards.Module{}).Descriptor(), func(_ *sql.DB, r *room.Service, g gamecontract.CommitGuard, i gamecontract.IdentityResolver) gamecontract.Module {
		return billiards.New(r, g, i)
	}},
	"gomoku": {(&gomokumodule.Module{}).Descriptor(), func(db *sql.DB, _ *room.Service, g gamecontract.CommitGuard, i gamecontract.IdentityResolver) gamecontract.Module {
		return gomokumodule.New(gomoku.NewService(db, defaultGomokuTenant), g, i)
	}},
	"watermelon": {(&watermelonmodule.Module{}).Descriptor(), func(db *sql.DB, _ *room.Service, g gamecontract.CommitGuard, _ gamecontract.IdentityResolver) gamecontract.Module {
		return watermelonmodule.New(watermelongame.NewClientSimulation(&watermelongame.SQLStore{DB: db}), g)
	}},
}

// TEST can isolate the unfinished Gomoku integration without changing the
// shared catalog or allowing an unvalidated module to serve or run schedules.
func runtimeModules(environment, disableGomoku string) (map[string]installedModule, error) {
	if disableGomoku != "" && disableGomoku != "false" && disableGomoku != "true" {
		return nil, errors.New("GAME_PLATFORM_GOMOKU_DISABLED must be true or false")
	}
	if disableGomoku == "true" && environment != "test" {
		return nil, errors.New("disabling Gomoku is only permitted in TEST")
	}
	modules := make(map[string]installedModule, len(installedModules))
	for name, definition := range installedModules {
		if name != "gomoku" || disableGomoku != "true" {
			modules[name] = definition
		}
	}
	return modules, nil
}

func standaloneGomoku() installedModule {
	module := (&gomokumodule.Module{}).EnableWeb()
	return installedModule{module.Descriptor(), func(db *sql.DB, _ *room.Service, guard gamecontract.CommitGuard, identities gamecontract.IdentityResolver) gamecontract.Module {
		return gomokumodule.New(gomoku.NewService(db, "platform"), guard, identities).EnableWeb()
	}}
}

func selectModulesForRole(modules map[string]installedModule, role string) (map[string]installedModule, error) {
	switch role {
	case "unified":
		return modules, nil
	case "billiards", "watermelon":
		definition, ok := modules[role]
		if !ok {
			return nil, errors.New("deployment module unavailable")
		}
		return map[string]installedModule{role: definition}, nil
	default:
		return nil, errors.New("invalid game platform role")
	}
}
