package platform

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"time"

	"billiards.local/server/internal/diaglog"
	"billiards.local/server/internal/gamecontract"
)

const (
	sessionMaxTTL           = 2 * time.Hour
	roomAuthorizationMaxTTL = 2 * time.Hour
)

type Service struct {
	WatermelonSplit bool
	Log             *diaglog.Logger
	Store           *Store
	Callbacks       *CallbackClient
	Modules         map[string]gamecontract.Module
	WSSEndpoints    map[string]string
	Environment     string
	Release         Release
	Now             func() time.Time
}

func (s *Service) runtime(ctx context.Context) (Runtime, error) {
	r, e := s.Store.Runtime(ctx, s.Environment)
	if e != nil {
		return r, e
	}
	if r.Maintenance {
		return r, Maintenance
	}
	return r, nil
}
func (s *Service) application(ctx context.Context, app, key string, p Platform, pkg string, v Versions) (Application, error) {
	if _, e := s.runtime(ctx); e != nil {
		return Application{}, e
	}
	diagnosticStep(ctx, "application_authorization")
	a, e := s.Store.Application(ctx, s.Environment, app)
	if e != nil {
		return a, e
	}
	if a.AppKey != key {
		return a, AppDisabled
	}
	if _, ok := s.Release.Combinations[p]; !ok && !usesSDKDelivery(p) {
		return a, PlatformUnsupported
	}
	diagnosticStep(ctx, "sdk_version_policy")
	if !s.Release.accepts(p, v) {
		return a, Upgrade
	}
	diagnosticStep(ctx, "package_authorization")
	if !a.permitsPackage(p, pkg) {
		return a, AppDisabled
	}
	return a, nil
}
func (s *Service) Init(ctx context.Context, q InitRequest) ([]Game, error) {
	diagnosticScope(ctx, q.AppID, "", "", "", q.Platform, q.SDK)
	if (q.Platform != "harmony" || q.UID != "") && !ValidOpaque(q.UID, 200) {
		return nil, Invalid
	}
	a, e := s.application(ctx, q.AppID, q.AppKey, q.Platform, q.Package, q.Versions)
	if e != nil {
		return nil, e
	}
	diagnosticStep(ctx, "game_catalog")
	games, err := s.Catalog(ctx, a, q.Platform)
	if err != nil || !usesSDKDelivery(q.Platform) {
		return games, err
	}
	accepted := []Game{}
	diagnosticStep(ctx, "sdk_delivery_policy")
	for _, g := range games {
		grant, denied := a.grant(g.ID, q.Platform)
		if denied != nil || !grant.accepts(q.SDK) {
			continue
		}
		launch, err := s.launchGame(q.Platform, q.Versions, g)
		if err == GameDenied {
			continue
		}
		if err != nil {
			return nil, err
		}
		accepted = append(accepted, *launch)
	}
	return accepted, nil
}
func (s *Service) Catalog(ctx context.Context, a Application, p Platform) ([]Game, error) {
	registered, e := s.Store.Games(ctx)
	if e != nil {
		return nil, e
	}
	result := []Game{}
	for _, candidate := range registered {
		g, e := s.game(ctx, candidate.ID)
		if e == GameDenied {
			continue
		}
		if e != nil {
			return nil, e
		}
		if _, denied := a.grant(g.ID, p); denied == nil && g.supports(p) {
			g.Game.ContentGameID = g.ContentGameID
			result = append(result, controlCapabilities(g.Game))
		}
	}
	return result, nil
}

type tokenResponse struct {
	Token         string    `json:"ss_token"`
	Expires       int64     `json:"expire_date"`
	ExpiresString string    `json:"expire_date_str,omitempty"`
	User          *UserInfo `json:"user_info,omitempty"`
}

func (s *Service) exchange(ctx context.Context, a Application, code, uid string) (string, int64, UserInfo, error) {
	if !ValidOpaque(code, 8192) {
		return "", 0, UserInfo{}, Invalid
	}
	id, e := RandomID("auth-", 16)
	if e != nil {
		return "", 0, UserInfo{}, e
	}
	var data tokenResponse
	if e = s.Callbacks.Call(ctx, a, a.Callbacks.GetToken, id, map[string]string{"code": code}, &data); e != nil {
		return "", 0, UserInfo{}, e
	}
	if !ValidOpaque(data.Token, 8192) || data.Expires <= s.Now().UnixMilli() {
		return "", 0, UserInfo{}, Upstream
	}
	if data.User == nil {
		var u UserInfo
		if e = s.Callbacks.Call(ctx, a, a.Callbacks.UserInfo, id+"-user", map[string]string{"ss_token": data.Token}, &u); e != nil {
			return "", 0, u, e
		}
		data.User = &u
	}
	if !data.User.Valid() {
		return "", 0, UserInfo{}, Upstream
	}
	if data.User.UID != uid {
		return "", 0, UserInfo{}, IdentityMismatch
	}
	return data.Token, data.Expires, *data.User, nil
}
func (s *Service) authorizeRoom(ctx context.Context, a Application, v Session, action string) (roomAuthorization, error) {
	if a.RoomPolicy == "authenticated_app_user" {
		return roomAuthorization{Expires: v.TokenExpires}, nil
	}
	id, e := RandomID("room-", 16)
	if e != nil {
		return roomAuthorization{}, e
	}
	var response struct {
		Allow   *bool           `json:"allow"`
		Expires int64           `json:"expire_date"`
		Context json.RawMessage `json:"room_context,omitempty"`
	}
	e = s.Callbacks.Call(ctx, a, a.Callbacks.AuthorizeRoom, id, map[string]string{"uid": v.UID, "ss_token": v.Token, "mg_id": v.GameID, "room_id": v.RoomID, "action": action}, &response)
	if e != nil {
		return roomAuthorization{}, e
	}
	if response.Allow == nil {
		return roomAuthorization{}, Upstream
	}
	if !*response.Allow {
		return roomAuthorization{}, RoomDenied
	}
	if response.Expires <= s.Now().UnixMilli() {
		return roomAuthorization{}, Upstream
	}
	roomContext, e := canonicalRoomContext(response.Context)
	if e != nil {
		return roomAuthorization{}, e
	}
	return roomAuthorization{Expires: min(response.Expires, v.TokenExpires, s.Now().Add(roomAuthorizationMaxTTL).UnixMilli()), Context: roomContext}, nil
}
func (s *Service) Load(ctx context.Context, q SessionRequest) (SessionResponse, error) {
	diagnosticScope(ctx, q.AppID, q.UID, q.RoomID, q.GameID, q.Platform, q.SDK)
	if !ValidOpaque(q.UID, 200) || !ValidOpaque(q.RoomID, 128) || !ValidGame(q.GameID) || !safeID.MatchString(q.ClientID) {
		return SessionResponse{}, Invalid
	}
	a, e := s.application(ctx, q.AppID, q.AppKey, q.Platform, q.Package, q.Versions)
	if e != nil {
		return SessionResponse{}, e
	}
	diagnosticStep(ctx, "game_authorization")
	g, gameErr := s.game(ctx, q.GameID)
	if gameErr != nil {
		return SessionResponse{}, gameErr
	}
	grant, grantErr := a.grant(q.GameID, q.Platform)
	if grantErr != nil || !g.supports(q.Platform) {
		return SessionResponse{}, GameDenied
	}
	if !grant.accepts(q.SDK) {
		return SessionResponse{}, Upgrade
	}
	g.Game.ContentGameID = g.ContentGameID
	resource, resourceErr := s.Store.gameResource(ctx, q.AppID, q.GameID, q.Platform)
	if resourceErr != nil {
		return SessionResponse{}, resourceErr
	}
	g.Game.Resource = &resource
	diagnosticStep(ctx, "sdk_delivery_policy")
	launch, e := s.launchGame(q.Platform, q.Versions, g.Game)
	if e != nil {
		return SessionResponse{}, e
	}
	if _, e = s.runtime(ctx); e != nil {
		return SessionResponse{}, e
	}
	// One deadline covers the exchange, optional profile and room authorization.
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	scope := Scope{Environment: s.Environment, AppID: q.AppID, GameID: q.GameID, RoomID: q.RoomID, UID: q.UID}
	diagnosticStep(ctx, "room_lifecycle")
	l, e := readLifecycle(ctx, s.Store.DB, scope, false)
	if e != nil {
		return SessionResponse{}, e
	}
	diagnosticStep(ctx, "credential_exchange")
	token, expires, user, e := s.exchange(ctx, a, q.Code, q.UID)
	if e != nil {
		return SessionResponse{}, e
	}
	v := Session{Scope: scope, ClientID: q.ClientID, Platform: q.Platform, Package: q.Package, Versions: q.Versions, User: user, Token: token, TokenExpires: expires}
	v.Launch = launch
	v.AppRevision = a.Revision
	v.Module = g.Module
	v.ReleaseID = s.Release.ID
	v.RoomGeneration = l.Generation
	diagnosticStep(ctx, "room_authorization")
	roomGrant, e := s.authorizeRoom(ctx, a, v, "load")
	if e != nil {
		return SessionResponse{}, e
	}
	v.RoomExpires, v.RoomContext = roomGrant.Expires, roomGrant.Context
	if initializer, ok := s.Modules[v.Module].(gamecontract.Initializer); ok {
		if e = initializer.ValidateRoomContext(v.RoomContext); e != nil {
			return SessionResponse{}, e
		}
	}
	ctx = context.WithValue(appContext(ctx, a), admissionKey{}, admissionProof{Platform: q.Platform, SDK: q.SDK, Scope: scope, Generation: l.Generation, Module: g.Module, GameRevision: g.Revision, RoomContext: v.RoomContext})
	v.Subject, v.InternalRoom, e = s.Store.Identities(ctx, v.Scope)
	if e != nil {
		return SessionResponse{}, e
	}
	v.ID, e = RandomID("gs-", 24)
	if e != nil {
		return SessionResponse{}, e
	}
	diagnosticStep(ctx, "module_ensure")
	epoch := v.RoomGeneration + 1
	if epoch == 0 {
		return SessionResponse{}, RoomDenied
	}
	if e = s.Modules[v.Module].Ensure(appContext(ctx, a), v.access(), epoch); e != nil {
		return SessionResponse{}, e
	}
	ticket, e := RandomID("", 32)
	if e != nil {
		return SessionResponse{}, e
	}
	v.Expires = min(s.Now().Add(sessionMaxTTL).UnixMilli(), v.TokenExpires, v.RoomExpires)
	diagnosticStep(ctx, "session_persistence")
	if e = s.Store.CreateSession(ctx, &v, ticket); e != nil {
		return SessionResponse{}, e
	}
	diagnosticSession(ctx, v.ID)
	return s.response(v, ticket), nil
}
func (s *Service) response(v Session, ticket string) SessionResponse {
	ttl := v.Expires - s.Now().UnixMilli()
	return SessionResponse{ID: v.ID, Ticket: ticket, Expires: v.Expires, Refresh: max(int64(0), ttl-min(int64(60000), ttl/3)), User: v.User, RoomID: v.RoomID, GameID: v.GameID, Game: v.Launch}
}

// Renewal retains the initial selection, and never queries resource metadata.
func (s *Service) renewalResponse(v Session, ticket string) SessionResponse {
	response := s.response(v, ticket)
	if response.Game != nil {
		game := *response.Game
		game.Resource = nil
		response.Game = &game
	}
	return response
}
func (s *Service) Renew(ctx context.Context, id, ticket, code string, reauth bool) (SessionResponse, error) {
	v, e := s.Store.Session(ctx, id, ticket, true)
	if e != nil {
		return SessionResponse{}, e
	}
	if v.Environment != s.Environment {
		return SessionResponse{}, NeedsAuth
	}
	if _, e = s.runtime(ctx); e != nil {
		return SessionResponse{}, e
	}
	a, e := s.Store.Application(ctx, v.Environment, v.AppID)
	if e != nil {
		return SessionResponse{}, e
	}
	if !a.permitsSDK(v.GameID, v.Platform, v.SDK) {
		return SessionResponse{}, GameDenied
	}
	if _, err := s.game(ctx, v.GameID); err != nil {
		return SessionResponse{}, err
	}
	if !s.Release.accepts(v.Platform, v.Versions) {
		return SessionResponse{}, Upgrade
	}
	if v.RecoveredTicket && !reauth {
		if a.Revision != v.AppRevision {
			return SessionResponse{}, AppDisabled
		}
		if v.State != "active" || v.Expires <= s.Now().UnixMilli() {
			return SessionResponse{}, NeedsAuth
		}
		vault, err := s.Store.vault(ctx, v.Environment, v.AppID)
		if err != nil {
			return SessionResponse{}, err
		}
		current, err := vault.open(v.EncryptedTicket, v.ID+"/ticket")
		if err != nil {
			return SessionResponse{}, Upstream
		}
		return s.renewalResponse(v, current), nil
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	if reauth {
		v.Token, v.TokenExpires, v.User, e = s.exchange(ctx, a, code, v.UID)
	} else if v.State == "needs_auth" {
		return SessionResponse{}, NeedsAuth
	} else if v.TokenExpires <= s.Now().Add(time.Minute).UnixMilli() {
		request, e2 := RandomID("renew-", 16)
		if e2 != nil {
			return SessionResponse{}, e2
		}
		var renewed tokenResponse
		e = s.Callbacks.Call(ctx, a, a.Callbacks.UpdateToken, request, map[string]string{"ss_token": v.Token}, &renewed)
		if e == nil {
			if !ValidOpaque(renewed.Token, 8192) || renewed.Expires <= s.Now().UnixMilli() {
				e = Upstream
			} else {
				var u UserInfo
				e = s.Callbacks.Call(ctx, a, a.Callbacks.UserInfo, request+"-user", map[string]string{"ss_token": renewed.Token}, &u)
				if e == nil {
					if !u.Valid() {
						e = Upstream
					} else if u.UID != v.UID {
						e = IdentityMismatch
					} else {
						v.Token = renewed.Token
						v.TokenExpires = renewed.Expires
						v.User = u
					}
				}
			}
		}
	}
	if e != nil {
		if credentialFailure(e) {
			_ = s.Store.NeedsAuthentication(context.WithoutCancel(ctx), v)
		}
		return SessionResponse{}, e
	}
	v.RoomExpires, e = s.authorize(ctx, a, v, "refresh")
	if e != nil {
		return SessionResponse{}, e
	}
	v.Expires = min(s.Now().Add(sessionMaxTTL).UnixMilli(), v.TokenExpires, v.RoomExpires)
	next, e := RandomID("", 32)
	if e != nil {
		return SessionResponse{}, e
	}
	if e = s.Store.RenewSession(ctx, &v, next); e != nil {
		return SessionResponse{}, e
	}
	return s.renewalResponse(v, next), nil
}
func (s *Service) Authenticate(ctx context.Context, id, ticket string) (Session, error) {
	v, e := s.Store.session(ctx, id, ticket, false, false, s.Store.Runtime)
	if e != nil {
		return v, e
	}
	a, e := s.Store.Application(ctx, v.Environment, v.AppID)
	if e != nil {
		return v, e
	}
	if _, err := s.game(ctx, v.GameID); err != nil {
		return v, err
	}
	return v, s.validateAuthentication(v, a)
}
func (s *Service) validateAuthentication(v Session, a Application) error {
	if v.Environment != s.Environment || s.Modules[v.Module] == nil || !s.Release.accepts(v.Platform, v.Versions) {
		return Upgrade
	}
	if !a.permitsSDK(v.GameID, v.Platform, v.SDK) || a.Revision != v.AppRevision || !a.permitsPackage(v.Platform, v.Package) {
		return GameDenied
	}
	if v.TokenExpires <= s.Now().UnixMilli() || v.RoomExpires <= s.Now().UnixMilli() {
		return NeedsAuth
	}
	return nil
}
func (s *Service) module(v Session) (gamecontract.Module, error) {
	m := s.Modules[v.Module]
	if m == nil || m.Name() != v.Module {
		return nil, Unsupported
	}
	return m, nil
}
func (s *Service) Command(ctx context.Context, v Session, c gamecontract.Command) (jsonResult []byte, err error) {
	if c.RoomID != v.RoomID {
		return nil, RoomDenied
	}
	m, e := s.module(v)
	if e != nil {
		return nil, e
	}
	if policy, ok := m.(gamecontract.Admission); ok {
		if action := policy.AdmissionAction(c); action != "" {
			a, e := s.Store.Application(ctx, v.Environment, v.AppID)
			if e != nil {
				return nil, e
			}
			// Ordinary game authentication and module contexts contain no SS
			// token. Decrypt it only for this control-layer qualification call.
			v.Token, e = s.Store.sessionToken(ctx, v)
			if e != nil {
				return nil, e
			}
			grant, e := s.authorize(ctx, a, v, action)
			if e != nil {
				if credentialFailure(e) || e == RoomDenied {
					_ = s.Store.NeedsAuthentication(ctx, v)
				}
				return nil, e
			}
			if e = s.Store.LimitGrant(ctx, v, grant); e != nil {
				return nil, e
			}
		}
	}
	return m.Execute(sessionContext(ctx, v), v.access(), c)
}

func (s *Service) CheckConfiguration() error {
	if s.Store == nil || s.Callbacks == nil || len(s.Modules) == 0 || s.Now == nil || (s.Environment != "test" && s.Environment != "prod") {
		return errors.New("invalid platform assembly")
	}
	if len(s.Release.Combinations) == 0 && len(s.Release.SDKReleases) == 0 {
		return errors.New("release manifest is empty")
	}
	for name, endpoint := range s.WSSEndpoints {
		if !safeID.MatchString(name) || !ValidWSSEndpoint(endpoint) {
			return errors.New("invalid game WSS endpoint")
		}
	}
	if s.WatermelonSplit {
		endpoint, err := url.Parse(s.WSSEndpoints["watermelon"])
		if err != nil || endpoint.Path != WatermelonSocketPath {
			return errors.New("watermelon split requires its dedicated WSS endpoint")
		}
	}
	for name, m := range s.Modules {
		if m == nil || m.Name() != name || !safeID.MatchString(name) {
			return errors.New("invalid module registration")
		}
	}
	for name, m := range s.Modules {
		d := m.Descriptor()
		if d.Name != name || !safeID.MatchString(d.Version) || len(d.Platforms) == 0 {
			return errors.New("invalid installed module descriptor")
		}
	}
	if s.Store.Environment == "" {
		s.Store.Environment = s.Environment
	}
	if s.Store.ReleaseID == "" {
		s.Store.ReleaseID = s.Release.ID
	}
	if s.Store.Environment != s.Environment {
		return errors.New("store assembly mismatch")
	}
	return nil
}

// Transport failures and local overload do not invalidate a valid credential.
func credentialFailure(err error) bool {
	return err == CodeInvalid || err == CodeExpired || err == IdentityMismatch || err == NeedsAuth
}

func controlCapabilities(g Game) Game {
	g.Capabilities = append([]string{}, g.Capabilities...)
	for _, capability := range []string{"server.room_close", "server.room_info"} {
		found := false
		for _, existing := range g.Capabilities {
			if existing == capability {
				found = true
				break
			}
		}
		if !found {
			g.Capabilities = append(g.Capabilities, capability)
		}
	}
	return g
}

func (s *Service) StartGameSchedulers(ctx context.Context, onError func(error)) {
	for name, module := range s.Modules {
		if name == "watermelon" && s.WatermelonSplit {
			continue
		}
		if scheduled, ok := module.(gamecontract.Scheduled); ok {
			go scheduled.Run(ctx, onError)
		}
	}
}
