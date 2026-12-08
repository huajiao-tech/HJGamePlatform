// Package platform implements the independent V2 application boundary.
package platform

import (
	"billiards.local/server/internal/player"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"unicode"
	"unicode/utf8"
)

const ContractVersion = 2
const MaxBodyBytes = 64 * 1024
const MaxCallbackBytes = 256 * 1024

type Fault struct {
	Code           string
	Number, Status int
}

func (f *Fault) Error() string { return f.Code }

var (
	Invalid             = &Fault{"invalid_argument", 2001, http.StatusBadRequest}
	AppDisabled         = &Fault{"app_disabled", 2002, http.StatusForbidden}
	GameDenied          = &Fault{"game_not_allowed", 2003, http.StatusForbidden}
	BadSignature        = &Fault{"signature_invalid", 2004, http.StatusUnauthorized}
	Expired             = &Fault{"request_expired", 2005, http.StatusUnauthorized}
	Replay              = &Fault{"replay_detected", 2006, http.StatusConflict}
	Conflict            = &Fault{"idempotency_conflict", 2007, http.StatusConflict}
	CodeInvalid         = &Fault{"code_invalid", 2008, http.StatusUnauthorized}
	CodeExpired         = &Fault{"code_expired", 2009, http.StatusUnauthorized}
	IdentityMismatch    = &Fault{"identity_mismatch", 2010, http.StatusUnauthorized}
	RoomDenied          = &Fault{"room_denied", 2011, http.StatusForbidden}
	PlatformUnsupported = &Fault{"platform_unsupported", 2012, http.StatusBadRequest}
	Upgrade             = &Fault{"upgrade_required", 2013, http.StatusUpgradeRequired}
	Unsupported         = &Fault{"capability_unsupported", 2014, http.StatusBadRequest}
	RateLimited         = &Fault{"rate_limited", 2015, http.StatusTooManyRequests}
	Upstream            = &Fault{"upstream_unavailable", 2016, http.StatusBadGateway}
	Maintenance         = &Fault{"maintenance", 2017, http.StatusServiceUnavailable}
	NeedsAuth           = &Fault{"needs_auth", 2018, http.StatusUnauthorized}
	OriginNotAllowed    = &Fault{"origin_not_allowed", 2019, http.StatusForbidden}
)

type Response struct {
	Code    int    `json:"ret_code"`
	Message string `json:"ret_msg"`
	SDKCode int    `json:"sdk_error_code,omitempty"`
	Data    any    `json:"data,omitempty"`
}

func Reply(w http.ResponseWriter, data any, err error) {
	if observed, ok := w.(*diagnosticResponse); ok {
		observed.fault = err
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	r := Response{Message: "success", Data: data}
	if err != nil {
		f := Upstream
		var known *Fault
		if errors.As(err, &known) {
			f = known
		}
		r = Response{Code: f.Number, Message: f.Code}
		if f == CodeExpired || f == NeedsAuth {
			r.SDKCode = 1005
		}
		w.WriteHeader(f.Status)
	}
	_ = json.NewEncoder(w).Encode(r)
}

// Decode rejects trailing documents, unknown fields and duplicate object keys.
// Signing always uses original bytes, never a re-encoded representation.
func Decode(raw []byte, value any) error {
	if len(raw) > MaxCallbackBytes || !utf8.Valid(raw) {
		return Invalid
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	if err := uniqueJSON(d); err != nil {
		return Invalid
	}
	if _, err := d.Token(); err != io.EOF {
		return Invalid
	}
	d = json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(value) != nil || d.Decode(new(any)) != io.EOF {
		return Invalid
	}
	return nil
}

func uniqueJSON(d *json.Decoder) error {
	t, err := d.Token()
	if err != nil {
		return err
	}
	if delim, ok := t.(json.Delim); ok {
		switch delim {
		case '{':
			keys := map[string]bool{}
			for d.More() {
				k, e := d.Token()
				if e != nil {
					return e
				}
				s, ok := k.(string)
				if !ok || keys[s] {
					return Invalid
				}
				keys[s] = true
				if e = uniqueJSON(d); e != nil {
					return e
				}
			}
			end, e := d.Token()
			if e != nil || end != json.Delim('}') {
				return Invalid
			}
		case '[':
			for d.More() {
				if e := uniqueJSON(d); e != nil {
					return e
				}
			}
			end, e := d.Token()
			if e != nil || end != json.Delim(']') {
				return Invalid
			}
		default:
			return Invalid
		}
	}
	return nil
}

func ValidOpaque(s string, max int) bool {
	if len(s) == 0 || len(s) > max || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}
func ValidGame(s string) bool {
	n, e := strconv.ParseInt(s, 10, 64)
	return e == nil && n > 0 && strconv.FormatInt(n, 10) == s
}

// Platform accepts historical numeric aliases without adding an alias for Harmony.
type Platform string

func (p *Platform) UnmarshalJSON(raw []byte) error {
	var s string
	if json.Unmarshal(raw, &s) != nil {
		s = string(raw)
	}
	switch s {
	case "1":
		s = "ios"
	case "2":
		s = "android"
	case "3":
		s = "web"
	}
	if !ValidOpaque(s, 32) {
		return Invalid
	}
	*p = Platform(s)
	return nil
}

type UserInfo struct {
	UID      string `json:"uid"`
	Nickname string `json:"nick_name"`
	Avatar   string `json:"avatar_url"`
	Gender   string `json:"gender"`
}

// Required callback fields may contain empty display values but cannot be
// missing or null. Profile bounds match the game's rendering contract.
func (u *UserInfo) UnmarshalJSON(raw []byte) error {
	var fields struct {
		UID      *string `json:"uid"`
		Nickname *string `json:"nick_name"`
		Avatar   *string `json:"avatar_url"`
		Gender   *string `json:"gender"`
	}
	if Decode(raw, &fields) != nil || fields.UID == nil || fields.Nickname == nil || fields.Avatar == nil || fields.Gender == nil {
		return Invalid
	}
	*u = UserInfo{*fields.UID, *fields.Nickname, *fields.Avatar, *fields.Gender}
	if !u.Valid() {
		return Invalid
	}
	return nil
}
func (u UserInfo) Valid() bool {
	profile := player.Profile{Nickname: u.Nickname, AvatarURL: u.Avatar}
	return ValidOpaque(u.UID, 200) && profile.Valid() && (u.Gender == "" || u.Gender == "male" || u.Gender == "female")
}

type Versions struct {
	SDK          string `json:"sdk_version"`
	Runtime      string `json:"runtime_version"`
	Resource     string `json:"resource_version"`
	HostContract int    `json:"host_contract"`
}
type InitRequest struct {
	AppID       string   `json:"app_id"`
	AppKey      string   `json:"app_key"`
	Environment string   `json:"environment"` // Legacy SDK input; admission and storage use Service.Environment.
	UID         string   `json:"user_id,omitempty"`
	Platform    Platform `json:"platform"`
	Package     string   `json:"package_id"`
	Versions
}
type SessionRequest struct {
	AppID       string   `json:"app_id"`
	AppKey      string   `json:"app_key"`
	Environment string   `json:"environment"` // Legacy SDK input; admission and storage use Service.Environment.
	UID         string   `json:"uid"`
	RoomID      string   `json:"room_id"`
	GameID      string   `json:"mg_id"`
	Code        string   `json:"code"`
	ClientID    string   `json:"client_id"`
	Platform    Platform `json:"platform"`
	Package     string   `json:"package_id"`
	Versions
}
type ConnectionRequest struct {
	Game string `json:"game"`
}
type RenewRequest struct {
	SessionID string `json:"session_id"`
	Code      string `json:"code,omitempty"`
}
type SessionResponse struct {
	Game    *Game    `json:"game,omitempty"`
	ID      string   `json:"session_id"`
	Ticket  string   `json:"ticket"`
	Expires int64    `json:"expire_date"`
	Refresh int64    `json:"refresh_after_ms"`
	User    UserInfo `json:"user_info"`
	RoomID  string   `json:"room_id"`
	GameID  string   `json:"mg_id"`
}
