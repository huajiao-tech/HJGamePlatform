package platform

import (
	"net/url"
	"strconv"
)

// ValidWSSEndpoint permits a complete game-owned path and a different origin.
// Tickets travel in the auth frame, never in the URL.
func ValidWSSEndpoint(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 512 || u.Scheme != "wss" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Path == "" || u.RawPath != "" {
		return false
	}
	if u.Port() != "" {
		port, err := strconv.Atoi(u.Port())
		if err != nil || port < 1 || port > 65535 {
			return false
		}
	}
	return u.String() == raw
}

type ConnectionResponse struct {
	WSSEndpoint string `json:"wss_endpoint"`
}

// Connection returns public deployment configuration, without session access.
func (s *Service) Connection(game string) (ConnectionResponse, error) {
	if !safeID.MatchString(game) {
		return ConnectionResponse{}, Invalid
	}
	endpoint := s.WSSEndpoints[game]
	if !ValidWSSEndpoint(endpoint) {
		return ConnectionResponse{}, Unsupported
	}
	return ConnectionResponse{WSSEndpoint: endpoint}, nil
}
