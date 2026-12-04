package compute

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"sort"
	"strconv"
	"time"
)

// IPResolver only needs DNS, never a Kubernetes token or API client.
type IPResolver interface {
	LookupIPAddr(context.Context, string) ([]net.IPAddr, error)
}
type DiscoveryConfig struct {
	DNSName         string
	Port            int
	RefreshInterval time.Duration
	LookupTimeout   time.Duration
	Resolver        IPResolver
	// Loopback addresses are permitted only by explicit isolated-test fixtures.
	AllowLoopback bool
}
type Discovery struct{ config DiscoveryConfig }

func NewDiscovery(c DiscoveryConfig) (*Discovery, error) {
	if c.DNSName == "" || c.Port < 1 || c.Port > 65535 || c.RefreshInterval <= 0 || c.LookupTimeout <= 0 {
		return nil, errors.New("invalid DNS discovery configuration")
	}
	if c.Resolver == nil {
		c.Resolver = net.DefaultResolver
	}
	return &Discovery{config: c}, nil
}
func (d *Discovery) lookup(ctx context.Context) ([]Endpoint, error) {
	lookup, cancel := context.WithTimeout(ctx, d.config.LookupTimeout)
	defer cancel()
	ips, err := d.config.Resolver.LookupIPAddr(lookup, d.config.DNSName)
	if err != nil {
		return nil, errors.New("Worker DNS lookup failed")
	}
	seen := map[string]bool{}
	for _, ip := range ips {
		addr, ok := netip.AddrFromSlice(ip.IP)
		if !ok || ip.Zone != "" {
			return nil, errors.New("invalid Worker DNS address")
		}
		addr = addr.Unmap()
		if addr.IsUnspecified() || addr.IsMulticast() || (!d.config.AllowLoopback && addr.IsLoopback()) || !addr.IsValid() {
			return nil, errors.New("invalid Worker DNS address")
		}
		seen[net.JoinHostPort(addr.String(), strconv.Itoa(d.config.Port))] = true
	}
	if len(seen) == 0 || len(seen) > 50 {
		return nil, errors.New("Worker DNS returned an empty or oversized address set")
	}
	addresses := make([]string, 0, len(seen))
	for a := range seen {
		addresses = append(addresses, a)
	}
	sort.Strings(addresses)
	endpoints := make([]Endpoint, 0, len(addresses))
	for _, a := range addresses {
		endpoints = append(endpoints, Endpoint{ID: a, Address: a})
	}
	return endpoints, nil
}

// EndpointReconciler lets independent game pools share DNS validation without
// sharing their protocol, identities, leases, or availability.
type EndpointReconciler interface {
	Reconcile(context.Context, []Endpoint) error
}

func (d *Discovery) Refresh(ctx context.Context, p EndpointReconciler) error {
	endpoints, err := d.lookup(ctx)
	if err != nil {
		return err
	} // Keep the last good set; actual RPC probes still quarantine failures.
	return p.Reconcile(ctx, endpoints)
}
func (d *Discovery) Run(ctx context.Context, p EndpointReconciler, report func(error)) {
	ticker := time.NewTicker(d.config.RefreshInterval)
	defer ticker.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		if err := d.Refresh(ctx, p); err != nil && ctx.Err() == nil && report != nil {
			report(err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
