package platform

import (
	"encoding/base64"
	"testing"
)

func TestAssignedApplicationNumber(t *testing.T) {
	for _, id := range []string{"10000000", "10000001", "99999999"} {
		if !validAssignedAppID(id) {
			t.Fatal("assigned number rejected")
		}
	}
	for _, id := range []string{"", "0", "9999999", "09999999", "100000000", "10000001\n", "１0000001", "app_fixture", "1e000000", "1000000a"} {
		if validAssignedAppID(id) {
			t.Fatal("invalid assigned number accepted")
		}
		if _, err := registrationIdentity(Application{ID: id}); err != Invalid {
			t.Fatal("registration did not reject invalid assigned number")
		}
	}
}

func TestPreparedPublicApplicationKey(t *testing.T) {
	prepared := "pk_" + base64.RawURLEncoding.EncodeToString(make([]byte, 24))
	a := Application{ID: "10000001", AppKey: prepared}
	got, err := registrationIdentity(a)
	if err != nil || got.ID != a.ID || got.AppKey != prepared {
		t.Fatal("prepared public identity was not preserved")
	}
	first, err := registrationIdentity(Application{ID: a.ID})
	if err != nil || first.ID != a.ID || len(first.AppKey) != 35 {
		t.Fatal("public key generation failed")
	}
	second, err := registrationIdentity(Application{ID: a.ID})
	if err != nil || first.AppKey == second.AppKey {
		t.Fatal("independent generation failed")
	}
	if _, err = registrationIdentity(first); err != nil {
		t.Fatal("generated key is not accepted for later registration")
	}
	for _, key := range []string{prepared + "=", prepared + "\n", " " + prepared, "pk_abc", "sk_" + prepared[3:], "pk_" + base64.RawURLEncoding.EncodeToString(make([]byte, 32)), prepared[:34] + "+"} {
		if _, err := registrationIdentity(Application{ID: a.ID, AppKey: key}); err != Invalid {
			t.Fatal("malformed client identifier accepted")
		}
	}
}
