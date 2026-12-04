package platform

import (
	"billiards.local/server/internal/diaglog"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"sync"
	"time"
)

var errCallbackCapacity = errors.New("callback_capacity_unavailable")

type Resolver interface {
	LookupIPAddr(context.Context, string) ([]net.IPAddr, error)
}
type CallbackClient struct {
	Log                 *diaglog.Logger
	TLS                 *tls.Config
	Resolver            Resolver
	Now                 func() time.Time
	mu                  sync.Mutex
	slots               map[string]int
	notifications       map[string]int
	waiters             map[string]int
	waiting             int
	globalNotifications int
	changed             chan struct{}
	global              chan struct{}
}

func NewCallbacks(tlsConfig *tls.Config) *CallbackClient {
	return &CallbackClient{TLS: tlsConfig, Resolver: net.DefaultResolver, Now: time.Now, slots: map[string]int{}, notifications: map[string]int{}, waiters: map[string]int{}, changed: make(chan struct{}), global: make(chan struct{}, 64)}
}
func forbiddenIP(ip net.IP) bool {
	a, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	a = a.Unmap()
	// Also exclude reserved/documentation/benchmark networks, not just RFC1918.
	for _, s := range []string{"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "::/128", "::1/128", "fc00::/7", "fe80::/10", "ff00::/8", "2001:db8::/32"} {
		if netip.MustParsePrefix(s).Contains(a) {
			return true
		}
	}
	return !a.IsGlobalUnicast()
}
func allowedIP(ip net.IP, ranges []string) bool {
	if !forbiddenIP(ip) {
		return true
	}
	for _, s := range ranges {
		_, n, e := net.ParseCIDR(s)
		if e == nil && n.Contains(ip) {
			return true
		}
	}
	return false
}
func (c *CallbackClient) dial(a Application, u *url.URL) func(context.Context, string, string) (net.Conn, error) {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, e := net.SplitHostPort(address)
		if e != nil || host != u.Hostname() {
			return nil, Upstream
		}
		ips, e := c.Resolver.LookupIPAddr(ctx, host)
		if e != nil || len(ips) == 0 {
			return nil, Upstream
		}
		for _, ip := range ips {
			if !allowedIP(ip.IP, a.AllowedCIDRs) {
				return nil, Upstream
			}
		}
		// Connect to the inspected address directly. TLS still verifies the
		// registered hostname; there is no second resolver or proxy lookup.
		var last error
		for _, ip := range ips {
			conn, e := (&net.Dialer{Timeout: time.Second}).DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port))
			if e == nil {
				return conn, nil
			}
			last = e
		}
		return nil, last
	}
}

// Notifications leave one application slot and one global slot for live
// authentication. Interactive waiters take priority over new notifications.
func (c *CallbackClient) reserve(ctx context.Context, a Application, notification bool) (func(), error) {
	key := a.Environment + ":" + a.ID
	queued := false
	defer func() {
		if queued {
			c.mu.Lock()
			c.waiters[key]--
			if c.waiters[key] == 0 {
				delete(c.waiters, key)
			}
			c.waiting--
			c.mu.Unlock()
		}
	}()
	for {
		c.mu.Lock()
		available := ctx.Err() == nil && c.slots[key] < a.CallbackConcurrency && len(c.global) < cap(c.global)
		if notification {
			available = available && c.notifications[key] < a.CallbackConcurrency-1 && c.globalNotifications < cap(c.global)-1 && c.waiters[key] == 0
		}
		if available {
			c.global <- struct{}{}
			c.slots[key]++
			if notification {
				c.notifications[key]++
				c.globalNotifications++
			}
			c.mu.Unlock()
			return func() {
				c.mu.Lock()
				c.slots[key]--
				if c.slots[key] == 0 {
					delete(c.slots, key)
				}
				if notification {
					c.notifications[key]--
					c.globalNotifications--
					if c.notifications[key] == 0 {
						delete(c.notifications, key)
					}
				}
				<-c.global
				close(c.changed)
				c.changed = make(chan struct{})
				c.mu.Unlock()
			}, nil
		}
		if notification || ctx.Err() != nil || !queued && (c.waiters[key] >= a.CallbackConcurrency || c.waiting >= 128) {
			c.mu.Unlock()
			return nil, RateLimited
		}
		if !queued {
			c.waiters[key]++
			c.waiting++
			queued = true
		}
		changed := c.changed
		c.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, RateLimited
		case <-changed:
		}
	}
}

// Call has one total budget including queueing, signing, TLS and complete body
// reads. Retries retain logical identity and bytes but use a fresh nonce.
func (c *CallbackClient) Call(ctx context.Context, a Application, target, requestID string, input, output any) error {
	return c.call(ctx, a, target, requestID, input, output, false)
}

func (c *CallbackClient) Notify(ctx context.Context, a Application, target, requestID string, input any) error {
	return c.call(ctx, a, target, requestID, input, nil, true)
}

func (c *CallbackClient) call(ctx context.Context, a Application, target, requestID string, input, output any, notification bool) (result error) {
	started := time.Now()
	event := diaglog.Event{Event: "platform_callback", Stage: "callback", RequestID: safeDiagnosticID(requestID), AppID: safeDiagnosticID(a.ID), Outcome: "ok"}
	for _, endpoint := range []struct{ url, kind string }{{a.Callbacks.GetToken, "get_token"}, {a.Callbacks.UpdateToken, "update_token"}, {a.Callbacks.UserInfo, "user_info"}, {a.Callbacks.AuthorizeRoom, "authorize_room"}, {a.Callbacks.Report, "report"}, {a.Callbacks.Notify, "notify"}} {
		if target != "" && endpoint.url == target {
			event.Kind = endpoint.kind
			break
		}
	}
	if parent, ok := ctx.Value(diagnosticKey{}).(*diagnostic); ok {
		parent.mu.Lock()
		event.StepID = parent.event.RequestID
		event.GameRoomID = parent.event.GameRoomID
		event.GameID = parent.event.GameID
		parent.mu.Unlock()
	}
	defer func() {
		event.DurationMS = time.Since(started).Seconds() * 1000
		if result != nil {
			event.Outcome = "failed"
			event.Level = "WARN"
			_, event.ErrorCode = diagnosticFault(result)
		}
		c.Log.Emit(event)
	}()
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	release, e := c.reserve(ctx, a, notification)
	if e != nil {
		if notification {
			return errCallbackCapacity
		}
		return e
	}
	defer release()
	u, e := url.Parse(target)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return Upstream
	}
	registered := false
	for _, v := range []string{a.Callbacks.GetToken, a.Callbacks.UpdateToken, a.Callbacks.UserInfo, a.Callbacks.AuthorizeRoom, a.Callbacks.Report, a.Callbacks.Notify} {
		if v == target && v != "" {
			registered = true
		}
	}
	if !registered {
		return Upstream
	}
	body, e := json.Marshal(input)
	if e != nil {
		return Invalid
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if c.TLS != nil {
		tlsConfig = c.TLS.Clone()
	}
	if tlsConfig.InsecureSkipVerify {
		return Upstream
	}
	transport := &http.Transport{DialContext: c.dial(a, u), TLSClientConfig: tlsConfig, ForceAttemptHTTP2: false, MaxResponseHeaderBytes: 16 * 1024, DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	for attempt := 0; attempt < 2; attempt++ {
		event.Attempt = attempt + 1
		secret, e := decodeSecret(a.CommunicationKey.SecretBase64)
		if e != nil {
			return Upstream
		}
		r, e := http.NewRequestWithContext(ctx, "POST", target, bytes.NewReader(body))
		if e != nil {
			return Upstream
		}
		if e = Sign(r, body, a.Environment, a.ID, requestID, secret, c.Now()); e != nil {
			return Upstream
		}
		if notification {
			r.Header.Set("X-Game-Event-Id", requestID)
		}
		resp, e := client.Do(r)
		if e != nil {
			event.Reason = "transport"
			if ctx.Err() != nil {
				event.Reason = "deadline_or_cancelled"
				return Upstream
			}
			continue
		}
		event.HTTPStatus = resp.StatusCode
		event.Reason = "response"
		raw, e := io.ReadAll(io.LimitReader(resp.Body, MaxCallbackBytes+1))
		_ = resp.Body.Close()
		if e != nil || len(raw) > MaxCallbackBytes {
			return Upstream
		}
		if resp.StatusCode >= 500 {
			event.Reason = "remote_http"
			continue
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			event.Reason = "remote_http"
			return Upstream
		}
		var envelope struct {
			Code    *int            `json:"ret_code"`
			Message string          `json:"ret_msg"`
			SDKCode int             `json:"sdk_error_code,omitempty"`
			Data    json.RawMessage `json:"data,omitempty"`
		}
		if Decode(raw, &envelope) != nil || envelope.Code == nil {
			event.Reason = "invalid_envelope"
			return Upstream
		}
		event.RetCode = *envelope.Code
		if *envelope.Code != 0 {
			event.Reason = "remote_business"
			if envelope.SDKCode == 1005 {
				return CodeExpired
			}
			switch *envelope.Code {
			case CodeInvalid.Number:
				return CodeInvalid
			case CodeExpired.Number:
				return CodeExpired
			case RateLimited.Number:
				return RateLimited
			default:
				return Upstream
			}
		}
		if output != nil && (len(envelope.Data) == 0 || bytes.Equal(envelope.Data, []byte("null")) || Decode(envelope.Data, output) != nil) {
			return Upstream
		}
		return nil
	}
	return Upstream
}
