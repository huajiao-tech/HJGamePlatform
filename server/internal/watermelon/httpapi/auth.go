package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

type Claims struct {
	User    string `json:"userId"`
	Name    string `json:"nickname"`
	Issued  int64  `json:"issuedAt"`
	Expires int64  `json:"expiresAt"`
}
type Signer struct {
	Key []byte
	Now func() time.Time
}

func (s Signer) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}
func (s Signer) Issue(user, name string) (string, error) {
	if len(s.Key) < 32 {
		return "", errors.New("invalid key")
	}
	c := Claims{user, name, s.now().Unix(), s.now().Add(5 * time.Minute).Unix()}
	body, _ := json.Marshal(c)
	data := "watermelon.dev.v1." + base64.RawURLEncoding.EncodeToString(body)
	mac := hmac.New(sha256.New, s.Key)
	mac.Write([]byte(data))
	return data + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}
func (s Signer) Verify(token string) (Claims, error) {
	var c Claims
	if len(token) > 2048 || len(s.Key) < 32 {
		return c, errors.New("unauthorized")
	}
	parts := strings.Split(token, ".")
	if len(parts) != 5 || strings.Join(parts[:3], ".") != "watermelon.dev.v1" {
		return c, errors.New("unauthorized")
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[4])
	mac := hmac.New(sha256.New, s.Key)
	mac.Write([]byte(strings.Join(parts[:4], ".")))
	if err != nil || !hmac.Equal(sig, mac.Sum(nil)) {
		return c, errors.New("unauthorized")
	}
	b, err := base64.RawURLEncoding.DecodeString(parts[3])
	if err != nil || json.Unmarshal(b, &c) != nil || c.Expires <= s.now().Unix() || c.Issued > s.now().Unix()+5 || c.Expires-c.Issued > 300 {
		return Claims{}, errors.New("unauthorized")
	}
	return c, nil
}
