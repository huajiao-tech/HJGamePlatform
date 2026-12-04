package room

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"

	"billiards.local/server/internal/diaglog"
)

func TestRejectedOperationLogHasFilterLabel(t *testing.T) {
	var output bytes.Buffer
	service := New(nil, nil, nil)
	service.SetLogger(diaglog.New("billiards-go", "prod", "", "", &output))
	if _, err := service.Apply(context.Background(), "alice", Command{Kind: "unknown"}); err == nil {
		t.Fatal("invalid command accepted")
	}
	var event diaglog.Event
	if err := json.Unmarshal(bytes.TrimSpace(output.Bytes()), &event); err != nil {
		t.Fatal(err)
	}
	if event.Event != "operation_result" || event.Label != diaglog.OperationLabel || event.Outcome != "rejected" {
		t.Fatalf("unfilterable operation failure: %+v", event)
	}
}
