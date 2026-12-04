package demo

import (
	"encoding/base64"
	"errors"
	"net/url"
	"os"
	"regexp"
	"strings"
)

type Config struct{ Environment, Listen, AppID, AppKey, PublicOrigin, PlatformOrigin, WebRoot, BuildSHA string }

func LoadConfig() (Config, []byte, error) {
	c := Config{Environment: os.Getenv("DEMO_ENV"), Listen: os.Getenv("DEMO_LISTEN"), AppID: os.Getenv("DEMO_APP_ID"), AppKey: os.Getenv("DEMO_APP_KEY"), PublicOrigin: os.Getenv("DEMO_PUBLIC_ORIGIN"), PlatformOrigin: os.Getenv("DEMO_PLATFORM_ORIGIN"), WebRoot: os.Getenv("DEMO_WEB_ROOT"), BuildSHA: os.Getenv("DEMO_BUILD_SHA")}
	if c.Listen == "" {
		c.Listen = ":8080"
	}
	raw := os.Getenv("DEMO_COMMUNICATION_KEY_BASE64")
	key, e := base64.StdEncoding.Strict().DecodeString(raw)
	if e != nil || len(key) != 32 || base64.StdEncoding.EncodeToString(key) != raw || c.Environment != "test" || !regexp.MustCompile(`^[1-9][0-9]{7}$`).MatchString(c.AppID) || !opaque(c.AppKey, 128) || c.WebRoot == "" || !opaque(c.BuildSHA, 128) {
		return c, nil, errors.New("invalid or incomplete Demo TEST configuration")
	}
	for _, origin := range []string{c.PublicOrigin, c.PlatformOrigin} {
		if _, e := parseHTTPSOrigin(origin); e != nil {
			return c, nil, e
		}
	}
	// The browser and platform share the TEST origin; no arbitrary endpoint proxy.
	if c.PublicOrigin != c.PlatformOrigin {
		return c, nil, errors.New("Demo requires the platform TEST origin")
	}
	return c, key, nil
}

func parseHTTPSOrigin(value string) (*url.URL, error) {
	u, err := url.Parse(value)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || value != "https://"+u.Host || strings.Contains(u.Host, ";") {
		return nil, errors.New("Demo requires exact HTTPS origins")
	}
	return u, nil
}
