// Package player defines bounded display-only metadata. It never grants roles.
package player

import (
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"
)

type Profile struct {
	Nickname  string `json:"nickname"`
	AvatarURL string `json:"avatarUrl"`
}

func (p *Profile) Valid() bool {
	if p == nil {
		return true
	}
	if !utf8.ValidString(p.Nickname) || utf8.RuneCountInString(p.Nickname) > 64 || strings.TrimSpace(p.Nickname) != p.Nickname {
		return false
	}
	for _, r := range p.Nickname {
		if unicode.IsControl(r) {
			return false
		}
	}
	if p.AvatarURL == "" {
		return true
	}
	if len(p.AvatarURL) > 512 {
		return false
	}
	u, err := url.Parse(p.AvatarURL)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && u.Fragment == ""
}
