package httpapi

import "testing"

func TestPowerUpCommandShapes(t *testing.T) {
	base := `{"type":"command","requestId":"shape","command":`
	for _, command := range []string{
		`{"kind":"shake","operationId":"shape","roomId":"room","matchId":"match"}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":7}`,
	} {
		var q request
		if err := decode([]byte(base+command+`}`), &q); err != nil || q.Command == nil || !q.Command.Valid() {
			t.Fatalf("valid power-up command rejected: %s (%v)", command, err)
		}
	}
	for _, command := range []string{
		`{"kind":"finish","operationId":"shape","roomId":"room","matchId":"match","reason":"left"}`,
		`{"kind":"shake","operationId":"shape","roomId":"room","matchId":"match","shakeProtected":true}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":7,"pendingRemoval":{}}`,
		`{"kind":"shake","operationId":"shape","roomId":"room","matchId":"match","x":1}`,
		`{"kind":"shake","operationId":"shape","roomId":"room","matchId":"match","fruitId":7}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match"}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":0}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":-1}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":1.5}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":9007199254740992}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":"1"}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":1,"x":1}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":1,"ready":true}`,
		`{"kind":"remove_fruit","operationId":"shape","roomId":"room","matchId":"match","fruitId":1,"removeRemaining":99}`,
		`{"kind":"shake","operationId":"shape","roomId":"room","matchId":"match","shakeRemaining":99}`,
		`{"kind":"shake","operationId":"shape","roomId":"room","matchId":"match","checkpoint":{}}`,
		`{"kind":"drop","operationId":"shape","roomId":"room","matchId":"match","x":1,"fruitId":7}`,
		`{"kind":"ready","operationId":"shape","roomId":"room","matchId":"match","ready":true,"fruitId":7}`,
		`{"kind":"start","operationId":"shape","roomId":"room","matchId":"match","fruitId":7}`,
		`{"kind":"create","operationId":"shape","mode":"single","fruitId":7}`,
		`{"kind":"join","operationId":"shape","code":"ABCDEF","fruitId":7}`,
	} {
		var q request
		if decode([]byte(base+command+`}`), &q) == nil && q.Command != nil && q.Command.Valid() {
			t.Fatalf("invalid or client-authoritative action accepted: %s", command)
		}
	}
}
