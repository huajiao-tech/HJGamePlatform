package platform

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"billiards.local/server/internal/diaglog"
)

type diagnosticKey struct{}

var diagnosticSequence atomic.Uint64

// Contains only approved identifiers; never store the HTTP envelope or bearer.
type diagnostic struct {
	mu          sync.Mutex
	log         *diaglog.Logger
	event       diaglog.Event
	started     time.Time
	stepStarted time.Time
}

func safeDiagnosticID(value string) string {
	if len(value) > 200 {
		return ""
	}
	for _, c := range value {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_' || c == '-' || c == '.' || c == ':') {
			return ""
		}
	}
	return value
}
func diagnosticContext(ctx context.Context, log *diaglog.Logger, kind string) (context.Context, *diagnostic) {
	d := &diagnostic{log: log, started: time.Now(), stepStarted: time.Now(), event: diaglog.Event{Event: "platform_stage", Kind: kind, Stage: "request_validation", RequestID: "pd-" + strconv.FormatInt(time.Now().UnixNano(), 36) + "-" + strconv.FormatUint(diagnosticSequence.Add(1), 36)}}
	entry := d.event
	entry.Outcome = "started"
	d.log.Emit(entry)
	return context.WithValue(ctx, diagnosticKey{}, d), d
}
func diagnosticStep(ctx context.Context, stage string) {
	if d, ok := ctx.Value(diagnosticKey{}).(*diagnostic); ok {
		d.mu.Lock()
		defer d.mu.Unlock()
		previous := d.event
		previous.Outcome = "ok"
		previous.DurationMS = time.Since(d.stepStarted).Seconds() * 1000
		d.log.Emit(previous)
		d.event.Stage = stage
		d.stepStarted = time.Now()
		v := d.event
		v.Outcome = "started"
		d.log.Emit(v)
	}
}
func diagnosticScope(ctx context.Context, app, uid, room, game string, p Platform, sdk string) {
	if d, ok := ctx.Value(diagnosticKey{}).(*diagnostic); ok {
		d.mu.Lock()
		defer d.mu.Unlock()
		d.event.AppID = safeDiagnosticID(app)
		d.event.ActorUserID = safeDiagnosticID(uid)
		d.event.GameRoomID = safeDiagnosticID(room)
		d.event.GameID = safeDiagnosticID(game)
		d.event.Platform = safeDiagnosticID(string(p))
		d.event.SDKVersion = safeDiagnosticID(sdk)
	}
}
func diagnosticFault(err error) (int, string) {
	if err == nil {
		return 0, ""
	}
	var f *Fault
	if errors.As(err, &f) {
		return f.Number, f.Code
	}
	return Upstream.Number, Upstream.Code
}
func diagnosticSession(ctx context.Context, id string) {
	if d, ok := ctx.Value(diagnosticKey{}).(*diagnostic); ok {
		d.mu.Lock()
		defer d.mu.Unlock()
		d.event.SessionID = safeDiagnosticID(id)
	}
}
func (d *diagnostic) result(stage string, err error, status int) {
	d.mu.Lock()
	defer d.mu.Unlock()
	v := d.event
	if stage != "" {
		v.Stage = stage
	}
	v.RetCode, v.ErrorCode = diagnosticFault(err)
	v.HTTPStatus = status
	v.DurationMS = time.Since(d.started).Seconds() * 1000
	v.Outcome = "ok"
	if err != nil || status >= 400 {
		v.Outcome = "failed"
		v.Level = "WARN"
	}
	d.log.Emit(v)
}

type diagnosticResponse struct {
	http.ResponseWriter
	status int
	fault  error
}

func (w *diagnosticResponse) WriteHeader(status int) {
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}
func (w *diagnosticResponse) Write(data []byte) (int, error) {
	if w.status == 0 {
		w.status = 200
	}
	return w.ResponseWriter.Write(data)
}
func diagnosticRoute(path string) string {
	switch path {
	case "/v2/sdk/init":
		return "sdk_init"
	case "/v2/sdk/session":
		return "sdk_session"
	case "/v2/sdk/session/refresh":
		return "session_refresh"
	case "/v2/sdk/session/reauthenticate":
		return "session_reauthenticate"
	case "/v2/sdk/session/destroy":
		return "session_destroy"
	case "/v2/server/mg_list":
		return "mg_list"
	case "/v2/server/mg_info":
		return "mg_info"
	case "/v2/server/room_info":
		return "room_info"
	case "/v2/server/room_close":
		return "room_close"
	default:
		return "unsupported"
	}
}
