package platform

import "testing"

func TestSharedSubjectIdentityPreservesPlatformEncoding(t *testing.T) {
	scope := Scope{Environment: "test", AppID: "10000002", UID: "用户:甲"}
	if actorKey(scope) != identity("gpu2-", scope.Environment, scope.AppID, scope.UID) {
		t.Fatal("shared identity encoder changed platform subjects")
	}
	for _, other := range []Scope{
		{Environment: "prod", AppID: scope.AppID, UID: scope.UID},
		{Environment: scope.Environment, AppID: "10000001", UID: scope.UID},
		{Environment: scope.Environment, AppID: scope.AppID, UID: "用户:乙"},
	} {
		if actorKey(scope) == actorKey(other) {
			t.Fatal("environment/application/UID identity collision")
		}
	}
}
