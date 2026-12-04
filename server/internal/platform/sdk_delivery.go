package platform

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

func usesSDKDelivery(p Platform) bool {
	return p == "android" || p == "ios" || p == "harmony" || p == "web"
}

var sdkNumber = regexp.MustCompile(`^(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})\.(0|[1-9][0-9]{0,2})$`)

func directSDK(v string) bool { return sdkNumber.MatchString(v) }

// Integer M.F.B ordering; legacy suffixes are accepted only for comparison.
// No major-version resource compatibility is inferred from this ordering.
func sdkOrdinal(v string) (int, bool) {
	parts := sdkNumber.FindStringSubmatch(strings.SplitN(v, "-", 2)[0])
	if parts == nil {
		return 0, false
	}
	n := 0
	for _, p := range parts[1:] {
		v, _ := strconv.Atoi(p)
		n = n*1000 + v
	}
	return n, true
}

// Exact catalog routes remain for installed clients. delivery.games is not an
// application authorization source.
func (s *Service) launchGame(p Platform, v Versions, g Game) (*Game, error) {
	if !usesSDKDelivery(p) {
		return nil, nil
	}
	d, legacy := s.Release.SDKReleases[p][v.SDK]
	if !directSDK(v.SDK) && !legacy {
		return nil, Upgrade
	}
	if g.ContentGameID == "" {
		return nil, Upstream
	}
	g.SDKVersion = v.SDK
	g.Capabilities = []string{}
	if directSDK(v.SDK) && !legacy {
		return &g, nil
	}
	u, e := url.Parse(d.CatalogURL)
	if e != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || d.CatalogChannel == "" || d.CatalogChannel == "legacy" {
		return nil, Upstream
	}
	g.CatalogURL, g.CatalogChannel = d.CatalogURL, d.CatalogChannel
	return &g, nil
}
