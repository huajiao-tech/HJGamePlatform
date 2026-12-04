package platform

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"net"
	"net/url"
	"regexp"
	"strings"
)

var tokenEncryptionKeyIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// CommunicationKey is the single shared V2 server-authentication secret.
// Key selection, direction, references and validity windows are not supported.
type CommunicationKey struct {
	SecretBase64 string `json:"secret_base64"`
}
type Callbacks struct {
	GetToken      string `json:"get_sstoken"`
	UpdateToken   string `json:"update_sstoken"`
	UserInfo      string `json:"get_user_info"`
	AuthorizeRoom string `json:"authorize_room,omitempty"`
	Report        string `json:"report_game_info,omitempty"`
	Notify        string `json:"notify,omitempty"`
}
type Application struct {
	// ReleaseID is retained for historical JSON; it never selects a service generation.
	ReleaseID            string                `json:"release_id"`
	TokenEncryptionKeyID string                `json:"token_encryption_key_id,omitempty"`
	TokenEncryptionKey   string                `json:"token_encryption_key_base64,omitempty"`
	Revision             uint64                `json:"revision"`
	ID                   string                `json:"app_id"`
	Name                 string                `json:"name"`
	Environment          string                `json:"environment"`
	AppKey               string                `json:"app_key"`
	Enabled              bool                  `json:"enabled"`
	Packages             map[Platform][]string `json:"packages"`
	Games                []string              `json:"games,omitempty"` // Historical document field; never read for authorization.
	legacyGames          []string
	grants               []ApplicationGame
	Callbacks            Callbacks        `json:"callbacks"`
	CommunicationKey     CommunicationKey `json:"communication_key"`
	RoomPolicy           string           `json:"room_policy"`
	Subscriptions        []string         `json:"subscriptions"`
	VerifiedHosts        []string         `json:"verified_hosts"`
	AllowedCIDRs         []string         `json:"allowed_cidrs,omitempty"`
	CallbackConcurrency  int              `json:"callback_concurrency"`
}

// App numbers are assigned by the operator, independently of the public client
// key. Keep them as strings on the wire and in the registry.
func validAssignedAppID(id string) bool {
	if len(id) != 8 || id[0] < '1' || id[0] > '9' {
		return false
	}
	for i := 1; i < len(id); i++ {
		if id[i] < '0' || id[i] > '9' {
			return false
		}
	}
	return true
}

func registrationIdentity(a Application) (Application, error) {
	if !validAssignedAppID(a.ID) {
		return a, Invalid
	}
	if a.AppKey == "" {
		key, err := RandomID("pk_", 24)
		if err != nil {
			return a, err
		}
		a.AppKey = key
	}
	if !strings.HasPrefix(a.AppKey, "pk_") {
		return a, Invalid
	}
	encoded := strings.TrimPrefix(a.AppKey, "pk_")
	raw, err := base64.RawURLEncoding.Strict().DecodeString(encoded)
	if err != nil || len(raw) != 24 || base64.RawURLEncoding.EncodeToString(raw) != encoded {
		return a, Invalid
	}
	return a, nil
}

type Game struct {
	ID             string        `json:"mg_id"`
	Name           string        `json:"name"`
	Module         string        `json:"module"`
	ModuleVersion  string        `json:"module_version"`
	Platforms      []Platform    `json:"platforms"`
	Capabilities   []string      `json:"capabilities"`
	ContentGameID  string        `json:"content_game_id,omitempty"`
	CatalogURL     string        `json:"catalog_url,omitempty"`
	CatalogChannel string        `json:"catalog_channel,omitempty"`
	SDKVersion     string        `json:"sdk_version,omitempty"`
	Resource       *GameResource `json:"resource,omitempty"`
}

// SDKDelivery is a legacy exact catalog route. Games is decoded for old files only.
type SDKDelivery struct {
	CatalogURL     string   `json:"catalog_url" yaml:"catalog_url"`
	CatalogChannel string   `json:"catalog_channel" yaml:"catalog_channel"`
	Games          []string `json:"games,omitempty" yaml:"games,omitempty"`
}

type Release struct {
	// ID is optional historical init/health metadata, independent of SDK policy.
	ID           string                              `json:"release_id"`
	Combinations map[Platform][]Versions             `json:"combinations"`
	SDKReleases  map[Platform]map[string]SDKDelivery `json:"sdk_releases,omitempty"`
}

// Grants are hydrated from gp_application_games; historical document.games is ignored.
func (a Application) permitsGame(id string) bool {
	for _, grant := range a.grants {
		if grant.GameID == id && grant.Enabled {
			return true
		}
	}
	return false
}
func (a Application) grant(id string, p Platform) (ApplicationGame, error) {
	for _, grant := range a.grants {
		if grant.GameID == id && grant.Platform == p && grant.Enabled {
			return grant, nil
		}
	}
	return ApplicationGame{}, GameDenied
}
func (a Application) permitsSDK(id string, p Platform, sdk string) bool {
	grant, err := a.grant(id, p)
	return err == nil && grant.accepts(sdk)
}
func (a Application) permitsPackage(p Platform, name string) bool {
	for _, v := range a.Packages[p] {
		if v == name {
			return true
		}
	}
	return false
}
func (r Release) accepts(p Platform, v Versions) bool {
	if usesSDKDelivery(p) {
		_, legacy := r.SDKReleases[p][v.SDK]
		return (directSDK(v.SDK) || legacy) && v.HostContract == 2
	}
	for _, candidate := range r.Combinations[p] {
		if candidate == v && v.HostContract == 2 {
			return true
		}
	}
	return false
}
func (g Game) supports(p Platform) bool {
	for _, v := range g.Platforms {
		if v == p {
			return true
		}
	}
	return false
}
func (a Application) validate() error {
	if a.Environment != "test" && a.Environment != "prod" || !ValidOpaque(a.Name, 200) || len(a.Packages) == 0 || a.CallbackConcurrency < 2 || a.CallbackConcurrency > 64 {
		return Invalid
	}
	if a.RoomPolicy != "authenticated_app_user" && a.RoomPolicy != "callback" {
		return Invalid
	}
	if a.RoomPolicy == "callback" && a.Callbacks.AuthorizeRoom == "" {
		return Invalid
	}
	for _, id := range a.Games {
		if !ValidGame(id) {
			return Invalid
		}
	}
	for _, s := range a.Subscriptions {
		if s != "report_game_info" && s != "room_users_changed" && s != "room_state_changed" {
			return Unsupported
		}
		if s == "report_game_info" && a.Callbacks.Report == "" || s != "report_game_info" && a.Callbacks.Notify == "" {
			return Invalid
		}
	}
	for _, cidr := range a.AllowedCIDRs {
		if _, _, e := net.ParseCIDR(cidr); e != nil {
			return Invalid
		}
	}
	for i, raw := range []string{a.Callbacks.GetToken, a.Callbacks.UpdateToken, a.Callbacks.UserInfo, a.Callbacks.AuthorizeRoom, a.Callbacks.Report, a.Callbacks.Notify} {
		if raw == "" && i >= 3 {
			continue
		}
		u, e := url.Parse(raw)
		if e != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.RawPath != "" || !strings.HasPrefix(u.Path, "/") {
			return Invalid
		}
		verified := false
		for _, h := range a.VerifiedHosts {
			if h == u.Hostname() {
				verified = true
			}
		}
		if !verified {
			return Invalid
		}
	}
	if _, e := decodeSecret(a.CommunicationKey.SecretBase64); e != nil {
		return Invalid
	}
	return nil
}

type Vault struct{ aead cipher.AEAD }

func NewVault(key []byte) (*Vault, error) {
	if len(key) != 32 {
		return nil, errors.New("encryption key must contain 32 bytes")
	}
	c, e := aes.NewCipher(key)
	if e != nil {
		return nil, e
	}
	a, e := cipher.NewGCM(c)
	return &Vault{a}, e
}
func (v *Vault) seal(value, scope string) ([]byte, error) {
	n := make([]byte, v.aead.NonceSize())
	if _, e := rand.Read(n); e != nil {
		return nil, e
	}
	return v.aead.Seal(n, n, []byte(value), []byte(scope)), nil
}
func (v *Vault) open(value []byte, scope string) (string, error) {
	n := v.aead.NonceSize()
	if len(value) < n {
		return "", Upstream
	}
	b, e := v.aead.Open(nil, value[:n], value[n:], []byte(scope))
	if e != nil {
		return "", Upstream
	}
	return string(b), nil
}

// decodeSecret accepts canonical, padded standard Base64 of exactly 32 bytes.
func decodeSecret(encoded string) ([]byte, error) {
	raw, e := base64.StdEncoding.Strict().DecodeString(encoded)
	if e != nil || len(raw) != 32 || base64.StdEncoding.EncodeToString(raw) != encoded {
		return nil, errors.New("invalid inline key material")
	}
	return raw, nil
}
func (a Application) validateInline() error {
	if _, e := registrationIdentity(a); e != nil {
		return e
	}
	if e := a.validate(); e != nil {
		return e
	}
	if a.ReleaseID != "" && !safeID.MatchString(a.ReleaseID) {
		return Invalid
	}
	if len(a.Subscriptions) != 0 {
		return Unsupported
	}
	if !tokenEncryptionKeyIDPattern.MatchString(a.TokenEncryptionKeyID) {
		return Invalid
	}
	token, e := decodeSecret(a.TokenEncryptionKey)
	if e != nil {
		return Invalid
	}
	communication, e := decodeSecret(a.CommunicationKey.SecretBase64)
	if e != nil || Digest(communication) == Digest(token) {
		return Invalid
	}
	return nil
}

// ApplicationSummary deliberately excludes all server keys and token material.
func ApplicationSummary(a Application) map[string]any {
	return map[string]any{"app_id": a.ID, "app_key": a.AppKey, "environment": a.Environment, "name": a.Name, "enabled": a.Enabled, "revision": a.Revision, "games": a.Games, "release_id": a.ReleaseID}
}
