package compute

import (
	"context"
	"errors"
	"net"
	"sync"
	"testing"
	"time"
)

type fixtureResolver struct {
	mu    sync.Mutex
	ips   []net.IPAddr
	err   error
	calls int
}

func (r *fixtureResolver) LookupIPAddr(ctx context.Context, _ string) ([]net.IPAddr, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.calls++
	return append([]net.IPAddr{}, r.ips...), r.err
}
func (r *fixtureResolver) set(ips []net.IPAddr, err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.ips = ips
	r.err = err
}
func ipList(values ...string) []net.IPAddr {
	var out []net.IPAddr
	for _, s := range values {
		out = append(out, net.IPAddr{IP: net.ParseIP(s)})
	}
	return out
}
func dnsFixture(t *testing.T, r IPResolver) *Discovery {
	t.Helper()
	d, err := NewDiscovery(DiscoveryConfig{DNSName: "workers.fixture", Port: 50051, RefreshInterval: 5 * time.Millisecond, LookupTimeout: 20 * time.Millisecond, Resolver: r})
	if err != nil {
		t.Fatal(err)
	}
	return d
}
func TestDNSNormalizesDeduplicatesAndRejectsInvalidSets(t *testing.T) {
	r := &fixtureResolver{ips: ipList("10.0.0.2", "::ffff:10.0.0.1", "10.0.0.1", "fd00::1")}
	d := dnsFixture(t, r)
	got, err := d.lookup(context.Background())
	if err != nil || len(got) != 3 || got[0].Address != "10.0.0.1:50051" || got[2].Address != "[fd00::1]:50051" {
		t.Fatalf("unexpected canonical addresses: %v %v", got, err)
	}
	for _, e := range got {
		if e.ID != e.Address {
			t.Fatal("DNS identity must be an address, never a Pod UID")
		}
	}
	for _, values := range [][]string{nil, {"127.0.0.1"}, {"0.0.0.0"}, {"224.0.0.1"}, {"invalid"}} {
		r.set(ipList(values...), nil)
		if _, err = d.lookup(context.Background()); err == nil {
			t.Fatal("invalid/empty set accepted")
		}
	}
	ips := make([]net.IPAddr, 51)
	for i := range ips {
		ips[i] = net.IPAddr{IP: net.IPv4(10, 0, 0, byte(i+1))}
	}
	r.set(ips, nil)
	if _, err = d.lookup(context.Background()); err == nil {
		t.Fatal("oversized set accepted")
	}
}
func TestDNSRefreshRetainsConnectionsOnErrorsAndAddressOrder(t *testing.T) {
	p, _ := makeTestPool(t, 0, 100*time.Millisecond, 0)
	r := &fixtureResolver{ips: ipList("10.0.0.1", "10.0.0.2")}
	d := dnsFixture(t, r)
	if err := d.Refresh(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	first := p.slots["10.0.0.1:50051"].client
	p.mu.Unlock()
	r.set(ipList("10.0.0.2", "10.0.0.1", "10.0.0.1"), nil)
	if err := d.Refresh(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	same := p.slots["10.0.0.1:50051"].client == first
	p.mu.Unlock()
	if !same {
		t.Fatal("order changes must reuse connections")
	}
	for _, err := range []error{errors.New("SERVFAIL"), &net.DNSError{IsNotFound: true}, &net.DNSError{IsTimeout: true}} {
		r.set(nil, err)
		if d.Refresh(context.Background(), p) == nil || p.Stats().Healthy != 2 {
			t.Fatal("DNS failure cleared the last valid pool")
		}
	}
	r.set(nil, nil)
	if d.Refresh(context.Background(), p) == nil || p.Stats().Endpoints != 2 {
		t.Fatal("empty answer cleared connections")
	}
	r.set(ipList("10.0.0.2", "10.0.0.3"), nil)
	if err := d.Refresh(context.Background(), p); err != nil || p.Stats().Healthy != 2 {
		t.Fatal("replacement failed", err)
	}
}

type blockedResolver struct{}

func (blockedResolver) LookupIPAddr(ctx context.Context, _ string) ([]net.IPAddr, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}
func TestDNSLookupDeadlineAndRunCancellation(t *testing.T) {
	d := dnsFixture(t, blockedResolver{})
	start := time.Now()
	if _, err := d.lookup(context.Background()); err == nil || time.Since(start) > time.Second {
		t.Fatal("lookup deadline not enforced")
	}
	p, _ := makeTestPool(t, 0, 100*time.Millisecond, 0)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { d.Run(ctx, p, nil); close(done) }()
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("discovery leaked after cancellation")
	}
}
