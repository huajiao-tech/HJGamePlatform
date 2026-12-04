package demo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"sync"
	"time"
)

type PlatformClient struct {
	Origin     string
	Signer     *Signer
	Client     *http.Client
	Standalone bool
}

func (p *PlatformClient) call(ctx context.Context, path, id string, body []byte, result any) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	r, e := http.NewRequestWithContext(ctx, "POST", p.Origin+path, bytes.NewReader(body))
	if e != nil {
		return e
	}
	if e = p.Signer.Sign(r, body, id, time.Now()); e != nil {
		return e
	}
	response, e := p.Client.Do(r)
	if e != nil {
		return errors.New("platform request failed")
	}
	defer response.Body.Close()
	raw, e := io.ReadAll(io.LimitReader(response.Body, 1024*1024+1))
	if e != nil || len(raw) > 1024*1024 {
		return errors.New("platform response unavailable")
	}
	var envelope struct {
		Code int             `json:"ret_code"`
		Data json.RawMessage `json:"data"`
	}
	if response.StatusCode != 200 || json.Unmarshal(raw, &envelope) != nil || envelope.Code != 0 || len(envelope.Data) == 0 {
		return errors.New("platform rejected request")
	}
	return json.Unmarshal(envelope.Data, result)
}
func (p *PlatformClient) Games(ctx context.Context, platform string) (any, error) {
	body, _ := json.Marshal(map[string]string{"platform": platform})
	var out struct {
		Games []json.RawMessage `json:"mg_info_list"`
	}
	if e := p.call(ctx, "/v2/server/mg_list", randomID("catalog-", 16), body, &out); e != nil {
		return nil, e
	}
	games := []json.RawMessage{}
	for _, raw := range out.Games {
		var g struct {
			ID string `json:"mg_id"`
		}
		if json.Unmarshal(raw, &g) != nil {
			return nil, errors.New("invalid platform catalog")
		}
		if supportsGame(g.ID, p.Standalone) {
			games = append(games, raw)
		}
	}
	return map[string]any{"mg_info_list": games}, nil
}

type closeResult struct {
	Game      string    `json:"mg_id"`
	Room      string    `json:"room_id"`
	State     string    `json:"state"`
	Operation string    `json:"close_operation_id"`
	ClosedAt  int64     `json:"closed_at"`
	Cancelled *[]string `json:"cancelled_round_ids"`
}

func (r closeResult) closed(game, id string) bool {
	return r.Game == game && r.Room == id && r.State == "closed" && opaque(r.Operation, 200) && r.ClosedAt > 0 && r.Cancelled != nil && len(*r.Cancelled) <= 1024
}
func (h *Handler) CloseOnce(ctx context.Context, id string, force bool) {
	var intent CloseIntent
	var ok bool
	err := h.withStore(ctx, true, func(s *Store) error {
		intent, ok = s.Claim(id, force)
		if ok && h.lobby != nil {
			// Both upstream calls together take at most ten seconds. A durable
			// deadline releases an interrupted claim after process restart.
			s.rooms[id].Close.InFlight = false
			s.rooms[id].Close.Next = s.now().Add(12 * time.Second)
		}
		return nil
	})
	if err != nil || !ok {
		return
	}
	var result closeResult
	e := h.Platform.call(ctx, "/v2/server/room_close", intent.RequestID, intent.Body, &result)
	if e != nil || !result.closed(intent.GameID, id) {
		body, _ := json.Marshal(map[string]string{"mg_id": intent.GameID, "room_id": id})
		result = closeResult{}
		_ = h.Platform.call(ctx, "/v2/server/room_info", randomID("info-", 16), body, &result)
	}
	confirmed := result.closed(intent.GameID, id)
	err = h.withStore(context.WithoutCancel(ctx), true, func(s *Store) error {
		if confirmed {
			s.FinishClose(id, result.Operation, result.ClosedAt)
		} else {
			s.FinishClose(id, "", 0)
		}
		return nil
	})
	if err != nil {
		slog.Error("demo_close_checkpoint_failed", "app_id", h.Config.AppID, "room_id", id)
		return
	}
	slog.Info("demo_room_close", "app_id", h.Config.AppID, "mg_id", intent.GameID, "room_id", id, "request_id", intent.RequestID, "confirmed", confirmed)
}
func (h *Handler) RunCleanup(ctx context.Context) {
	cleanup := time.NewTicker(time.Minute)
	retry := time.NewTicker(time.Second)
	defer cleanup.Stop()
	defer retry.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-cleanup.C:
			if err := h.withStore(ctx, true, func(s *Store) error { s.Cleanup(); return nil }); err != nil {
				slog.Error("demo_lobby_cleanup_failed")
			}
		case <-retry.C:
		}
		var pending []Room
		if err := h.withStore(ctx, false, func(s *Store) error { pending = s.Closing(); return nil }); err != nil {
			continue
		}
		for _, room := range pending {
			if ctx.Err() != nil {
				return
			}
			h.CloseOnce(ctx, room.ID, false)
		}
	}
}
func (h *Handler) Shutdown(ctx context.Context) {
	if h.lobby != nil {
		h.lobby.closed.Store(true)
		return
	}
	h.Store.Stop()
	for ctx.Err() == nil {
		rooms := h.Store.Closing()
		if len(rooms) == 0 {
			return
		}
		sem := make(chan struct{}, 4)
		var wg sync.WaitGroup
		for _, r := range rooms {
			if ctx.Err() != nil {
				break
			}
			sem <- struct{}{}
			wg.Go(func() { defer func() { <-sem }(); h.CloseOnce(ctx, r.ID, true) })
		}
		wg.Wait()
		select {
		case <-ctx.Done():
		case <-time.After(50 * time.Millisecond):
		}
	}
	for _, r := range h.Store.Closing() {
		slog.Error("demo_shutdown_unconfirmed", "app_id", h.Config.AppID, "mg_id", r.GameID, "room_id", r.ID)
	}
}
