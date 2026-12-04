package diaglog

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestSuccessSamplingMatchesWorkerVectors(t *testing.T) {
	if !sampled("operation-5", 1) || sampled("op-1", 1) || !sampled("op-1", 100) {
		t.Fatal("Go FNV-1a decision differs from Worker test vectors")
	}
}

func TestProductionSuccessSamplingKeepsFailuresAndWholeSelectedTrace(t *testing.T) {
	t.Setenv("BILLIARDS_SUCCESS_LOG_SAMPLE_PERCENT", "")
	var output bytes.Buffer
	logger := New("billiards-go", "prod", "test-sha", "", &output)
	if logger.successSamplePercent != 1 {
		t.Fatalf("production default sampling = %d, want 1", logger.successSamplePercent)
	}
	for _, stage := range []struct{ event, outcome string }{
		{"command_received", ""},
		{"operation_committed", "committed"},
		{"command_result", "accepted"},
		{"worker_rpc_result", "ok"},
		{"ack_write_result", "written"},
	} {
		entry := Event{Event: stage.event, OperationID: "operation-5", Outcome: stage.outcome}
		logger.Emit(entry)
		entry.OperationID = "op-1"
		logger.Emit(entry)
	}
	logger.Emit(Event{Event: "command_result", OperationID: "op-1", Level: "WARN", Outcome: "rejected", ErrorCode: "invalid_command"})
	logger.Emit(Event{Event: "worker_rpc_result", OperationID: "op-1", Level: "WARN", Outcome: "error", ErrorCode: "DeadlineExceeded"})
	logger.Emit(Event{Event: "ack_write_result", OperationID: "op-1", Level: "WARN", Outcome: "write_failed"})
	logger.Emit(Event{Event: "state_publish_result", GameRoomID: "room-1", Revision: 7, Targets: 2})
	logger.Emit(Event{Event: "state_publish_result", GameRoomID: "room-1", Revision: 7, Targets: 2, Failures: 1})
	lines := strings.Split(strings.TrimSpace(output.String()), "\n")
	if len(lines) != 9 { // 5 sampled stages + 3 failures + 1 failed publish.
		t.Fatalf("got %d log lines, want 9: %s", len(lines), output.String())
	}
	for _, line := range lines {
		var entry Event
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("invalid JSON log: %v", err)
		}
		if entry.OperationID == "op-1" && entry.Level != "WARN" {
			t.Fatalf("unsampled normal operation emitted: %s", line)
		}
	}
}

func TestSamplingOverrideAndTestDefault(t *testing.T) {
	t.Setenv("BILLIARDS_SUCCESS_LOG_SAMPLE_PERCENT", "")
	if got := New("billiards-go", "test", "", "", &bytes.Buffer{}).successSamplePercent; got != 100 {
		t.Fatalf("test default sampling = %d, want 100", got)
	}
	t.Setenv("BILLIARDS_SUCCESS_LOG_SAMPLE_PERCENT", "10")
	if got := New("billiards-go", "prod", "", "", &bytes.Buffer{}).successSamplePercent; got != 10 {
		t.Fatalf("override sampling = %d, want 10", got)
	}
	t.Setenv("BILLIARDS_SUCCESS_LOG_SAMPLE_PERCENT", "invalid")
	if got := New("billiards-go", "prod", "", "", &bytes.Buffer{}).successSamplePercent; got != 1 {
		t.Fatalf("invalid override should use safe production default; got %d", got)
	}
}

func TestOperationLabelIsNeverSampledAway(t *testing.T) {
	t.Setenv("BILLIARDS_SUCCESS_LOG_SAMPLE_PERCENT", "1")
	var output bytes.Buffer
	logger := New("billiards-go", "prod", "", "", &output)
	for _, kind := range []string{"enter", "create", "join", "shot"} {
		logger.Emit(Event{Event: "command_result", Label: OperationLabel, OperationID: "op-1", Kind: kind, Outcome: "accepted"})
	}
	lines := strings.Split(strings.TrimSpace(output.String()), "\n")
	if len(lines) != 4 {
		t.Fatalf("labelled attempts emitted %d/4 lines", len(lines))
	}
	for _, line := range lines {
		var event Event
		if err := json.Unmarshal([]byte(line), &event); err != nil || event.Label != OperationLabel {
			t.Fatalf("unfilterable event: %s (%v)", line, err)
		}
	}
}
