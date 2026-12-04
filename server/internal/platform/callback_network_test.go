package platform

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// All resolver answers and listeners in these tests are loopback substitutes.
// The tests neither modify host DNS nor connect to public/metadata addresses.
type callbackNetworkAnswer struct {
	ips []string
	err error
}

type callbackNetworkResolver struct {
	mu      sync.Mutex
	answers []callbackNetworkAnswer
	hosts   []string
}

func (r *callbackNetworkResolver) LookupIPAddr(_ context.Context, host string) ([]net.IPAddr, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	n := len(r.hosts)
	r.hosts = append(r.hosts, host)
	if n >= len(r.answers) {
		n = len(r.answers) - 1
	}
	answer := r.answers[n]
	var ips []net.IPAddr
	for _, ip := range answer.ips {
		ips = append(ips, net.IPAddr{IP: net.ParseIP(ip)})
	}
	return ips, answer.err
}

func (r *callbackNetworkResolver) assertLookups(t *testing.T, want int, host string) {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.hosts) != want {
		t.Fatalf("DNS lookups=%v, want %d lookups of %q", r.hosts, want, host)
	}
	for _, got := range r.hosts {
		if got != host {
			t.Fatalf("resolved unregistered hostname %q, want %q", got, host)
		}
	}
}

type callbackNetworkCA struct {
	cert  *x509.Certificate
	key   *ecdsa.PrivateKey
	roots *x509.CertPool
	now   time.Time
}

func newCallbackNetworkCA(t *testing.T) *callbackNetworkCA {
	t.Helper()
	now := time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "callback network test CA"},
		NotBefore: now.Add(-24 * time.Hour), NotAfter: now.Add(24 * time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign,
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(cert)
	return &callbackNetworkCA{cert: cert, key: key, roots: roots, now: now}
}

func (ca *callbackNetworkCA) certificate(t *testing.T, name string, expired bool) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	notAfter := ca.now.Add(time.Hour)
	if expired {
		notAfter = ca.now.Add(-time.Minute)
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: serial, DNSNames: []string{name},
		NotBefore: ca.now.Add(-time.Hour), NotAfter: notAfter,
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, ca.cert, &key.PublicKey, ca.key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

type callbackNetworkServer struct {
	server      *httptest.Server
	target      string
	connections atomic.Int32
	requests    atomic.Int32
}

func newCallbackNetworkServer(t *testing.T, certificate tls.Certificate, listener net.Listener, host string, handler http.HandlerFunc) *callbackNetworkServer {
	t.Helper()
	s := &callbackNetworkServer{}
	s.server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.requests.Add(1)
		if handler != nil {
			handler(w, r)
			return
		}
		_, _ = io.WriteString(w, `{"ret_code":0}`)
	}))
	if listener != nil {
		_ = s.server.Listener.Close()
		s.server.Listener = listener
	}
	s.server.Config.ErrorLog = log.New(io.Discard, "", 0)
	s.server.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateNew {
			s.connections.Add(1)
		}
	}
	s.server.TLS = &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS12}
	s.server.StartTLS()
	t.Cleanup(s.server.Close)
	_, port, err := net.SplitHostPort(s.server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	s.target = "https://" + net.JoinHostPort(host, port) + "/token"
	return s
}

// Both addresses have a real TLS listener at the URL's port. A rejected IPv6
// answer would therefore reach the sink if the destination check were bypassed.
func callbackNetworkPair(t *testing.T, ca *callbackNetworkCA, handler http.HandlerFunc) (*callbackNetworkServer, *callbackNetworkServer) {
	t.Helper()
	certificate := ca.certificate(t, "callback.test", false)
	approved := newCallbackNetworkServer(t, certificate, nil, "callback.test", handler)
	_, port, err := net.SplitHostPort(approved.server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	sinkListener, err := net.Listen("tcp6", net.JoinHostPort("::1", port))
	if err != nil {
		t.Fatalf("cannot create IPv6 loopback substitute: %v", err)
	}
	sink := newCallbackNetworkServer(t, certificate, sinkListener, "callback.test", nil)
	return approved, sink
}

func callbackNetworkClient(ca *callbackNetworkCA, resolver *callbackNetworkResolver) *CallbackClient {
	c := NewCallbacks(&tls.Config{
		RootCAs: ca.roots, MinVersion: tls.VersionTLS12, Time: func() time.Time { return ca.now },
	})
	c.Now = func() time.Time { return ca.now }
	c.Resolver = resolver
	return c
}

func callbackNetworkApplication(target string, allowed []string) Application {
	return Application{
		ID: "app_network_test", Environment: "test", CallbackConcurrency: 2,
		VerifiedHosts: []string{"callback.test"}, AllowedCIDRs: allowed,
		Callbacks: Callbacks{GetToken: target}, CommunicationKey: CommunicationKey{SecretBase64: base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{0x6e}, 32))},
	}
}

func callbackNetworkCall(c *CallbackClient, a Application) error {
	return c.Call(context.Background(), a, a.Callbacks.GetToken, "network-request", map[string]string{"code": "fixture-secret-code"}, nil)
}

// NET-04: exercise real TLS handshakes with independently generated CA/leaf
// certificates; the successful control verifies DNS-name checking still works
// when the socket is connected to the inspected IP instead of the URL hostname.
func TestCallbackTLSCertificateValidation(t *testing.T) {
	ca := newCallbackNetworkCA(t)
	for _, mode := range []string{"trusted", "untrusted_ca", "expired", "hostname_mismatch"} {
		t.Run(mode, func(t *testing.T) {
			name := "callback.test"
			if mode == "hostname_mismatch" {
				name = "other.test"
			}
			s := newCallbackNetworkServer(t, ca.certificate(t, name, mode == "expired"), nil, "callback.test", nil)
			resolver := &callbackNetworkResolver{answers: []callbackNetworkAnswer{{ips: []string{"127.0.0.1"}}}}
			c := callbackNetworkClient(ca, resolver)
			if mode == "untrusted_ca" {
				c.TLS.RootCAs = x509.NewCertPool()
			}
			err := callbackNetworkCall(c, callbackNetworkApplication(s.target, []string{"127.0.0.1/32"}))
			if mode == "trusted" {
				if err != nil || s.requests.Load() != 1 {
					t.Fatalf("trusted callback err=%v requests=%d", err, s.requests.Load())
				}
				resolver.assertLookups(t, 1, "callback.test")
				return
			}
			if err != Upstream || s.requests.Load() != 0 || s.connections.Load() == 0 {
				t.Fatalf("invalid certificate err=%v HTTP requests=%d TCP connections=%d", err, s.requests.Load(), s.connections.Load())
			}
		})
	}
}

// NET-04: same-host and cross-host 30x targets are reachable and trusted. Even
// 307/308 must receive no connection, signed header, request ID, or request body.
func TestCallbackRedirectDoesNotForwardCredentials(t *testing.T) {
	ca := newCallbackNetworkCA(t)
	for _, status := range []int{301, 302, 303, 307, 308} {
		for _, sinkHost := range []string{"callback.test", "redirect.test"} {
			t.Run(strconv.Itoa(status)+"_"+sinkHost, func(t *testing.T) {
				sink := newCallbackNetworkServer(t, ca.certificate(t, sinkHost, false), nil, sinkHost, nil)
				var signedRequest atomic.Bool
				source := newCallbackNetworkServer(t, ca.certificate(t, "callback.test", false), nil, "callback.test", func(w http.ResponseWriter, r *http.Request) {
					body, _ := io.ReadAll(r.Body)
					signedRequest.Store(r.Header.Get("Authorization") != "" && r.Header.Get(RequestIDHeader) == "network-request" && bytes.Contains(body, []byte("fixture-secret-code")))
					w.Header().Set("Location", sink.target)
					w.WriteHeader(status)
				})
				resolver := &callbackNetworkResolver{answers: []callbackNetworkAnswer{{ips: []string{"127.0.0.1"}}}}
				c := callbackNetworkClient(ca, resolver)
				err := callbackNetworkCall(c, callbackNetworkApplication(source.target, []string{"127.0.0.1/32"}))
				if err != Upstream || source.requests.Load() != 1 || !signedRequest.Load() {
					t.Fatalf("redirect source err=%v requests=%d signed=%v", err, source.requests.Load(), signedRequest.Load())
				}
				if sink.connections.Load() != 0 || sink.requests.Load() != 0 {
					t.Fatalf("redirect target contacted: connections=%d requests=%d", sink.connections.Load(), sink.requests.Load())
				}
				resolver.assertLookups(t, 1, "callback.test")
			})
		}
	}
}

// NET-05: failed lookups are synthetic, and a changed answer is a reachable
// unapproved loopback sink. Each Call and each 503 retry must inspect DNS again.
func TestCallbackDNSLookupOnEveryCallAndRetry(t *testing.T) {
	ca := newCallbackNetworkCA(t)
	for _, mode := range []string{"resolution_error", "empty_answer", "between_calls", "after_503"} {
		t.Run(mode, func(t *testing.T) {
			var handler http.HandlerFunc
			if mode == "after_503" {
				handler = func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }
			}
			approved, sink := callbackNetworkPair(t, ca, handler)
			resolver := &callbackNetworkResolver{}
			switch mode {
			case "resolution_error":
				resolver.answers = []callbackNetworkAnswer{{err: errors.New("fixture DNS failure")}}
			case "empty_answer":
				resolver.answers = []callbackNetworkAnswer{{}}
			case "between_calls":
				resolver.answers = []callbackNetworkAnswer{{ips: []string{"127.0.0.1"}}, {ips: []string{"::1"}}, {ips: []string{"::1"}}, {ips: []string{"127.0.0.1"}}}
			case "after_503":
				resolver.answers = []callbackNetworkAnswer{{ips: []string{"127.0.0.1"}}, {ips: []string{"::1"}}}
			}
			c := callbackNetworkClient(ca, resolver)
			a := callbackNetworkApplication(approved.target, []string{"127.0.0.1/32"})
			if mode == "between_calls" {
				if err := callbackNetworkCall(c, a); err != nil {
					t.Fatalf("first approved call: %v", err)
				}
				resolver.assertLookups(t, 1, "callback.test")
			}
			if err := callbackNetworkCall(c, a); err != Upstream {
				t.Fatalf("unavailable/unapproved DNS answer err=%v, want Upstream", err)
			}
			wantRequests, wantLookups := int32(0), 2
			if mode == "after_503" || mode == "between_calls" {
				wantRequests = 1
			}
			if mode == "between_calls" {
				wantLookups = 3
			}
			resolver.assertLookups(t, wantLookups, "callback.test")
			if approved.requests.Load() != wantRequests || approved.connections.Load() != wantRequests || sink.connections.Load() != 0 || sink.requests.Load() != 0 {
				t.Fatalf("approved requests/connections=%d/%d want=%d, unapproved requests/connections=%d/%d", approved.requests.Load(), approved.connections.Load(), wantRequests, sink.requests.Load(), sink.connections.Load())
			}
			if mode == "between_calls" {
				if err := callbackNetworkCall(c, a); err != nil || approved.requests.Load() != 2 {
					t.Fatalf("restored approved call err=%v requests=%d", err, approved.requests.Load())
				}
				resolver.assertLookups(t, 4, "callback.test")
			}
		})
	}
}

// NET-05/06: validate the whole answer before dialing even the first approved
// address. Both orderings have real listeners; neither may be contacted.
func TestCallbackMixedDNSAnswersRejectedBeforeDial(t *testing.T) {
	ca := newCallbackNetworkCA(t)
	for _, ips := range [][]string{{"127.0.0.1", "::1"}, {"::1", "127.0.0.1"}} {
		t.Run(ips[0], func(t *testing.T) {
			approved, sink := callbackNetworkPair(t, ca, nil)
			resolver := &callbackNetworkResolver{answers: []callbackNetworkAnswer{{ips: ips}}}
			c := callbackNetworkClient(ca, resolver)
			if err := callbackNetworkCall(c, callbackNetworkApplication(approved.target, []string{"127.0.0.1/32"})); err != Upstream {
				t.Fatalf("mixed DNS answer err=%v, want Upstream", err)
			}
			resolver.assertLookups(t, 2, "callback.test")
			if approved.connections.Load() != 0 || sink.connections.Load() != 0 {
				t.Fatalf("mixed answer connected: approved=%d unapproved=%d", approved.connections.Load(), sink.connections.Load())
			}
		})
	}
}

// NET-06: no fixture CIDR exception is active here. Exercise production policy
// through the actual HTTP client using reachable IPv4, mapped IPv4 and IPv6
// loopback substitutes, rather than probing a real private/metadata endpoint.
func TestCallbackProductionLoopbackRejected(t *testing.T) {
	ca := newCallbackNetworkCA(t)
	for _, ip := range []string{"127.0.0.1", "::ffff:127.0.0.1", "::1"} {
		t.Run(ip, func(t *testing.T) {
			ipv4, ipv6 := callbackNetworkPair(t, ca, nil)
			resolver := &callbackNetworkResolver{answers: []callbackNetworkAnswer{{ips: []string{ip}}}}
			c := callbackNetworkClient(ca, resolver)
			if err := callbackNetworkCall(c, callbackNetworkApplication(ipv4.target, nil)); err != Upstream {
				t.Fatalf("production policy accepted %s: %v", ip, err)
			}
			resolver.assertLookups(t, 2, "callback.test")
			if ipv4.connections.Load() != 0 || ipv6.connections.Load() != 0 {
				t.Fatalf("unapproved loopback connected: IPv4=%d IPv6=%d", ipv4.connections.Load(), ipv6.connections.Load())
			}
		})
	}
}
