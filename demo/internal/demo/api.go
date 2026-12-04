package demo

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"
)

type Handler struct {
	Config   Config
	Store    *Store
	Signer   *Signer
	Platform *PlatformClient
	Files    http.Handler
	Harmony  bool
	lobby    *lobbyStore
}

func NewHandler(cfg Config, key []byte, files http.Handler) *Handler {
	signer := NewSigner(cfg.AppID, key, time.Now)
	return &Handler{Config: cfg, Store: NewStore(time.Now), Signer: signer, Files: files, Platform: &PlatformClient{Origin: cfg.PlatformOrigin, Signer: signer, Client: &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}}
}
func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	p := r.URL.Path
	// Do not let a ServeMux clean or redirect signed/API aliases.
	if strings.ContainsAny(p, "%\\") || r.URL.RawPath != "" || strings.Contains(p, "//") || strings.Contains(p, "/../") || strings.Contains(p, "/./") {
		reply(w, 400, 1, invalid.Code, nil)
		return
	}
	switch {
	case r.Method == "GET" && (p == "/demo/healthz" || p == "/demo/readyz"):
		status := 200
		ready := h.Store.Ready()
		if p == "/demo/readyz" {
			ready = h.Ready(r.Context())
		}
		if p == "/demo/readyz" && !ready {
			status = 503
		}
		reply(w, status, 0, "success", map[string]any{"environment": "test", "build_sha": h.Config.BuildSHA, "boot_id": h.Store.BootID, "ready": ready})
		return
	case r.Method == "GET" && p == "/demo":
		http.Redirect(w, r, "/demo/", http.StatusTemporaryRedirect)
		return
	case strings.HasPrefix(p, "/demo/api/") || strings.HasPrefix(p, "/demo/callbacks/"):
		var data any
		var err error
		status := 200
		if strings.HasPrefix(p, "/demo/callbacks/") {
			h.callback(w, r)
			return
		}
		if r.URL.RawQuery != "" && p != "/demo/api/games" {
			h.fail(w, invalid)
			return
		}
		var closeRoom, guestUID string
		var raw []byte
		if r.Method == "POST" {
			raw, err = readBody(r)
			if err != nil {
				h.fail(w, err)
				return
			}
		}
		if r.Method == "GET" && p == "/demo/api/games" {
			platform := r.URL.Query().Get("platform")
			if platform != "android" && platform != "ios" && platform != "web" && !(platform == "harmony" && h.Harmony) {
				err = invalid
			} else {
				data, err = h.Platform.Games(r.Context(), platform)
			}
		} else {
			err = h.withStore(r.Context(), r.Method == "POST", func(store *Store) error {
				if r.Method == "GET" {
					switch {
					case p == "/demo/api/rooms":
						data = map[string]any{"boot_id": store.BootID, "rooms": store.ListRooms()}
					case strings.HasPrefix(p, "/demo/api/rooms/") && !strings.Contains(strings.TrimPrefix(p, "/demo/api/rooms/"), "/"):
						data, err = store.GetRoom(strings.TrimPrefix(p, "/demo/api/rooms/"))
					default:
						err = notFound
					}
				} else if r.Method == "POST" {
					switch p {
					case "/demo/api/bootstrap":
						var q struct {
							UID string `json:"user_id"`
						}
						err = decode(raw, &q)
						if err == nil {
							var u User
							if h.lobby != nil {
								guest := h.lobby.guest(r)
								if q.UID != "" && guest != q.UID {
									err = notMember
									break
								}
								q.UID = guest
							}
							u, err = store.Bootstrap(q.UID)
							if err == nil {
								guestUID = u.ID
								profile := map[string]any{"user_id": u.ID, "boot_id": store.BootID, "app_id": h.Config.AppID, "app_key": h.Config.AppKey, "environment": "test", "language": "zh-CN", "package_id": defaultWebPackage, "public_origin": h.Config.PublicOrigin, "platform_origin": h.Config.PlatformOrigin, "games": []map[string]string{{"mg_id": GameID, "name": "桌球"}}}
								if h.lobby != nil {
									profile["owner_only_close"] = true
									profile["package_id"] = "dev.gameplatform.demo.web"
									profile["games"] = demoGames
								}
								data = profile
							}
						}
					case "/demo/api/rooms":
						var q struct {
							UID     string `json:"user_id"`
							Game    string `json:"mg_id"`
							Request string `json:"request_id"`
						}
						err = decode(raw, &q)
						if err == nil {
							err = h.checkGuest(r, q.UID)
						}
						if err == nil {
							data, err = store.Create(q.UID, q.Game, q.Request, raw)
						}
					case "/demo/api/codes":
						var q struct {
							UID  string `json:"user_id"`
							Room string `json:"room_id"`
						}
						err = decode(raw, &q)
						if err == nil {
							err = h.checkGuest(r, q.UID)
						}
						if err == nil {
							data, err = store.IssueCode(q.UID, q.Room)
						}
					default:
						parts := strings.Split(strings.TrimPrefix(p, "/demo/api/rooms/"), "/")
						if !strings.HasPrefix(p, "/demo/api/rooms/") || len(parts) != 2 {
							err = notFound
							break
						}
						id, action := parts[0], parts[1]
						if action == "leave" {
							var q struct {
								UID        string `json:"user_id"`
								Membership string `json:"membership_id"`
							}
							err = decode(raw, &q)
							if err == nil {
								err = h.checkGuest(r, q.UID)
							}
							if err == nil {
								err = store.Leave(id, q.UID, q.Membership)
								data = map[string]bool{"left": err == nil}
							}
						} else {
							var q struct {
								UID string `json:"user_id"`
							}
							err = decode(raw, &q)
							if err == nil {
								err = h.checkGuest(r, q.UID)
							}
							if err != nil {
								break
							}
							switch action {
							case "join":
								data, err = store.Join(id, q.UID)
							case "close":
								_, err = store.beginCloseAs(id, q.UID, h.lobby != nil)
								if err == nil {
									closeRoom = id
								}
							default:
								err = notFound
							}
						}
					}
				} else {
					err = &Fault{405, "demo_method_not_allowed"}
				}
				return err
			})
		}
		if err == nil && closeRoom != "" {
			h.CloseOnce(r.Context(), closeRoom, false)
			err = h.withStore(r.Context(), false, func(store *Store) error {
				room, e := store.GetRoom(closeRoom)
				if e != nil {
					return e
				}
				data = room
				if room.State != "closed" {
					status = http.StatusAccepted
				}
				return nil
			})
		}
		if err == nil && guestUID != "" && h.lobby != nil {
			h.lobby.issueGuest(w, guestUID)
		}
		if err != nil {
			h.fail(w, err)
		} else {
			reply(w, status, 0, "success", data)
		}
		slog.Info("demo_api", "action", p, "duration_ms", time.Since(start).Milliseconds(), "success", err == nil, "boot_id", h.Store.BootID)
	default:
		if (r.Method == "GET" || r.Method == "HEAD") && h.Files != nil && (p == "/demo/" || strings.HasPrefix(p, "/demo/ui/") || strings.HasPrefix(p, "/demo/web/")) {
			h.Files.ServeHTTP(w, r)
			return
		}
		reply(w, 404, 1, notFound.Code, nil)
	}
}
func (h *Handler) fail(w http.ResponseWriter, err error) {
	f := &Fault{502, "demo_upstream_unavailable"}
	var known *Fault
	if errors.As(err, &known) {
		f = known
	}
	reply(w, f.Status, 1, f.Code, nil)
}
func readBody(r *http.Request) ([]byte, error) {
	defer r.Body.Close()
	b, e := io.ReadAll(io.LimitReader(r.Body, 65537))
	if e != nil || len(b) > 65536 {
		return nil, invalid
	}
	return b, nil
}

// Reject duplicate keys at every nesting level before decoding a strict DTO.
func decode(raw []byte, value any) error {
	if !utf8.Valid(raw) || len(raw) == 0 || len(raw) > 65536 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return invalid
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	if unique(d) != nil {
		return invalid
	}
	if _, e := d.Token(); e != io.EOF {
		return invalid
	}
	d = json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(value) != nil || d.Decode(new(any)) != io.EOF {
		return invalid
	}
	return nil
}
func unique(d *json.Decoder) error {
	t, e := d.Token()
	if e != nil {
		return e
	}
	if delim, ok := t.(json.Delim); ok {
		switch delim {
		case '{':
			seen := map[string]bool{}
			for d.More() {
				k, e := d.Token()
				if e != nil {
					return e
				}
				key, ok := k.(string)
				if !ok || seen[key] {
					return invalid
				}
				seen[key] = true
				if e = unique(d); e != nil {
					return e
				}
			}
			end, e := d.Token()
			if e != nil || end != json.Delim('}') {
				return invalid
			}
		case '[':
			for d.More() {
				if e = unique(d); e != nil {
					return e
				}
			}
			end, e := d.Token()
			if e != nil || end != json.Delim(']') {
				return invalid
			}
		default:
			return invalid
		}
	}
	return nil
}

func (h *Handler) callback(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		reply(w, 405, 2001, "invalid_argument", nil)
		return
	}
	paths := map[string]bool{"get_sstoken": true, "update_sstoken": true, "get_user_info": true, "authorize_room": true}
	action := strings.TrimPrefix(r.URL.Path, "/demo/callbacks/")
	if !paths[action] {
		reply(w, 404, 2001, "invalid_argument", nil)
		return
	}
	raw, e := readBody(r)
	if e != nil {
		reply(w, 400, 2001, "invalid_argument", nil)
		return
	}
	if e = h.Signer.Verify(r, raw); e != nil {
		code := 2004
		status := 401
		if e == replay {
			code = 2006
			status = 409
		}
		if e == signatureConflict {
			code, status = 2007, 409
		}
		if e == requestExpired {
			code, status = 2005, 401
		}
		if e == capacity {
			code = 2015
			status = 429
		}
		reply(w, status, code, e.Error(), nil)
		return
	}
	started := time.Now()
	defer func() {
		slog.Info("demo_callback", "app_id", h.Config.AppID, "boot_id", h.Store.BootID,
			"request_id", r.Header.Get("X-Game-Request-Id"), "action", action,
			"duration_ms", time.Since(started).Milliseconds(), "success", e == nil)
	}()
	var data any
	e = h.withStore(r.Context(), action != "get_user_info", func(store *Store) error {
		switch action {
		case "get_sstoken":
			var q struct {
				Code string `json:"code"`
			}
			e = decode(raw, &q)
			if e == nil {
				var t Credential
				t, e = store.Exchange(q.Code)
				if e == nil {
					data = map[string]any{"ss_token": t.Value, "expire_date": t.Expires, "user_info": userInfo(t.UID)}
				}
			}
		case "update_sstoken", "get_user_info":
			var q struct {
				Token string `json:"ss_token"`
			}
			e = decode(raw, &q)
			if e == nil {
				var t Credential
				if action == "update_sstoken" {
					t, e = store.RefreshToken(q.Token)
					data = map[string]any{"ss_token": t.Value, "expire_date": t.Expires}
				} else {
					t, e = store.Token(q.Token)
					data = userInfo(t.UID)
				}
			}
		case "authorize_room":
			var q struct {
				UID    string `json:"uid"`
				Token  string `json:"ss_token"`
				Game   string `json:"mg_id"`
				Room   string `json:"room_id"`
				Action string `json:"action"`
			}
			e = decode(raw, &q)
			if e == nil {
				if q.Action != "load" && q.Action != "refresh" && q.Action != "join" {
					e = invalid
				} else {
					expires := store.Authorize(q.Token, q.UID, q.Game, q.Room)
					grant := map[string]any{"allow": expires > 0, "expire_date": expires}
					if expires > 0 && q.Game == WatermelonGameID {
						room, err := store.GetRoom(q.Room)
						if err != nil {
							return err
						}
						grant["room_context"] = map[string]any{"schema": 1, "initial_owner_user_id": room.CreatedBy}
					}
					data = grant
				}
			}
		}
		return e
	})
	if e == nil {
		reply(w, 200, 0, "success", data)
		return
	}
	code, status := 2016, 500
	switch e {
	case expired:
		code, status = 2009, 200
	case unknownCode:
		code, status = 2008, 200
	case invalid:
		code, status = 2001, 400
	case capacity:
		code, status = 2015, 429
	}
	reply(w, status, code, e.Error(), nil)
}
func userInfo(uid string) map[string]string {
	return map[string]string{"uid": uid, "nick_name": uid, "avatar_url": "", "gender": ""}
}
