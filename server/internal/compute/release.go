package compute

// ReleaseHealth is deliberately free of endpoint addresses, credentials and DB stats.
type ReleaseHealth struct {
	Status              string `json:"status"`
	Protocol            int    `json:"protocol"`
	Environment         string `json:"environment"`
	BuildSHA            string `json:"build_sha"`
	DiscoveryMode       string `json:"discovery_mode"`
	Expected            int    `json:"expected_workers"`
	DNSAddresses        int    `json:"dns_addresses"`
	DistinctAddresses   int    `json:"distinct_addresses"`
	Healthy             int    `json:"healthy_workers"`
	Verified            int    `json:"verified_workers"`
	Pending             int    `json:"pending_workers"`
	Draining            int    `json:"draining_workers"`
	DNSLastSuccessAgeMS int64  `json:"dns_last_success_age_ms"`
}

func (p *Pool) ReleaseHealth(environment, sha string, expected int) ReleaseHealth {
	s := p.Stats()
	return ReleaseHealth{Status: "alive", Protocol: 2, Environment: environment, BuildSHA: sha, DiscoveryMode: "dns", Expected: expected, DNSAddresses: s.DNSAddresses, DistinctAddresses: s.DistinctAddresses, Healthy: s.Healthy, Verified: s.Verified, Pending: s.Pending, Draining: s.Draining, DNSLastSuccessAgeMS: s.DNSLastSuccessAgeMS}
}
