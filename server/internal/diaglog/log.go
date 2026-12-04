// Package diaglog writes bounded, structured diagnostic events to container stdout.
package diaglog

import (
	"encoding/json"
	"io"
	"os"
	"strconv"
	"sync"
	"time"
)

type Worker struct {
	EndpointID  string `json:"workerEndpoint"`
	Healthy     bool   `json:"healthy"`
	Busy        bool   `json:"busy"`
	Quarantined bool   `json:"quarantined"`
	BusyForMS   int64  `json:"busyForMs,omitempty"`
	LastError   string `json:"lastErrorCode,omitempty"`
}

type SlowRPC struct {
	OperationID    string  `json:"operationId,omitempty"`
	WorkerEndpoint string  `json:"workerEndpoint,omitempty"`
	DurationMS     float64 `json:"durationMs"`
	Outcome        string  `json:"outcome"`
}

type PerformanceStage struct {
	Stage      string  `json:"stage"`
	Count      int     `json:"count"`
	MeanMS     float64 `json:"meanMs"`
	MaxMS      float64 `json:"maxMs"`
	P95UpperMS float64 `json:"p95UpperMs"`
}

// Event contains only approved diagnostic fields. Do not add request bodies,
// credentials, arbitrary errors, snapshots or trajectory data here.
const OperationLabel = "BILLIARDS_OPERATION"

type Event struct {
	Schema               int        `json:"schema"`
	TS                   string     `json:"ts"`
	Level                string     `json:"level"`
	Service              string     `json:"service"`
	Event                string     `json:"event"`
	Label                string     `json:"label,omitempty"`
	Environment          string     `json:"environment,omitempty"`
	BuildSHA             string     `json:"buildSha,omitempty"`
	PodUID               string     `json:"podUid,omitempty"`
	GameRoomID           string     `json:"gameRoomId,omitempty"`
	InstanceID           string     `json:"instanceId,omitempty"`
	MatchID              string     `json:"matchId,omitempty"`
	OperationID          string     `json:"operationId,omitempty"`
	StepID               string     `json:"stepId,omitempty"`
	RequestID            string     `json:"requestId,omitempty"`
	AppID                string     `json:"appId,omitempty"`
	GameID               string     `json:"mgId,omitempty"`
	Platform             string     `json:"platform,omitempty"`
	SDKVersion           string     `json:"sdkVersion,omitempty"`
	Reason               string     `json:"reason,omitempty"`
	HTTPStatus           int        `json:"httpStatus,omitempty"`
	RetCode              int        `json:"retCode,omitempty"`
	Attempt              int        `json:"attempt,omitempty"`
	ConnectionID         string     `json:"connectionId,omitempty"`
	SessionID            string     `json:"sessionId,omitempty"`
	ListenAddress        string     `json:"listenAddress,omitempty"`
	ActorUserID          string     `json:"actorUserId,omitempty"`
	ActorSeat            *int       `json:"actorSeat,omitempty"`
	Kind                 string     `json:"kind,omitempty"`
	Phase                string     `json:"phase,omitempty"`
	Source               string     `json:"source,omitempty"`
	Stage                string     `json:"stage,omitempty"`
	Outcome              string     `json:"outcome,omitempty"`
	ErrorCode            string     `json:"errorCode,omitempty"`
	WorkerEndpoint       string     `json:"workerEndpoint,omitempty"`
	Revision             uint64     `json:"revision,omitempty"`
	ExpectedRevision     uint64     `json:"expectedRevision,omitempty"`
	TurnID               uint64     `json:"turnId,omitempty"`
	DurationMS           float64    `json:"durationMs,omitempty"`
	PoolWaitMS           float64    `json:"poolWaitMs,omitempty"`
	GateWaitMS           float64    `json:"gateWaitMs,omitempty"`
	RPCMS                float64    `json:"rpcMs,omitempty"`
	DBMS                 float64    `json:"dbMs,omitempty"`
	PodName              string     `json:"podName,omitempty"`
	Bytes                int        `json:"bytes,omitempty"`
	Targets              int        `json:"targets,omitempty"`
	Failures             int        `json:"failures,omitempty"`
	WindowMS             int64      `json:"windowMs,omitempty"`
	WSActive             *int       `json:"wsActive,omitempty"`
	WorkerExpected       *int       `json:"workerExpected,omitempty"`
	WorkerMode           string     `json:"workerMode,omitempty"`
	WorkerHealthy        *int       `json:"workerHealthy,omitempty"`
	WorkerBusy           *int       `json:"workerBusy,omitempty"`
	WorkerQuarantined    *int       `json:"workerQuarantined,omitempty"`
	InteractiveWaiting   *int       `json:"interactiveWaiting,omitempty"`
	DueWaiting           *int       `json:"dueWaiting,omitempty"`
	Workers              *[]Worker  `json:"workers,omitempty"`
	ExecuteCompleted     *int       `json:"executeCompleted,omitempty"`
	ExecuteTop10RPCMS    *[]SlowRPC `json:"executeTop10RpcMs,omitempty"`
	SuccessSamplePercent *uint32    `json:"successSamplePercent,omitempty"`

	PerformanceStages []PerformanceStage `json:"performanceStages,omitempty"`
}

type Logger struct {
	mu                   sync.Mutex
	w                    io.Writer
	service              string
	environment          string
	buildSHA             string
	podUID               string
	podName              string
	successSamplePercent uint32
}

func New(service, environment, buildSHA, podUID string, output io.Writer) *Logger {
	if output == nil {
		output = os.Stdout
	}
	return &Logger{w: output, service: service, environment: environment, buildSHA: buildSHA, podUID: podUID, podName: os.Getenv("HOSTNAME"), successSamplePercent: samplePercent(environment)}
}

// Both Go and C++ Worker use FNV-1a over the operation ID. A sampled successful
// operation keeps the same decision at every stage and in both processes.
func sampled(key string, percent uint32) bool {
	if key == "" || percent >= 100 {
		return true
	}
	hash := uint32(2166136261)
	for i := 0; i < len(key); i++ {
		hash ^= uint32(key[i])
		hash *= 16777619
	}
	return hash%100 < percent
}

func samplePercent(environment string) uint32 {
	defaultPercent := uint32(100)
	if environment == "prod" {
		defaultPercent = 1
	}
	raw := os.Getenv("BILLIARDS_SUCCESS_LOG_SAMPLE_PERCENT")
	if raw == "" {
		return defaultPercent
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return defaultPercent
		}
	}
	percent, err := strconv.Atoi(raw)
	if err != nil || percent < 1 || percent > 100 {
		return defaultPercent
	}
	return uint32(percent)
}

func (l *Logger) keep(event Event) bool {
	if event.Label == OperationLabel {
		return true
	}
	if event.Level == "WARN" || event.Level == "ERROR" || event.ErrorCode != "" || event.Failures > 0 {
		return true
	}
	switch event.Event {
	case "command_received":
		return sampled(event.OperationID, l.successSamplePercent)
	case "command_result":
		if event.Outcome == "accepted" {
			return sampled(event.OperationID, l.successSamplePercent)
		}
	case "operation_committed":
		if event.Outcome == "committed" {
			return sampled(event.OperationID, l.successSamplePercent)
		}
	case "worker_rpc_result":
		if event.Outcome == "ok" {
			return sampled(event.OperationID, l.successSamplePercent)
		}
	case "ack_write_result":
		if event.Outcome == "written" {
			return sampled(event.OperationID, l.successSamplePercent)
		}
	case "state_publish_result":
		if event.GameRoomID != "" && event.Revision != 0 {
			key := event.GameRoomID + ":" + strconv.FormatUint(event.Revision, 10)
			return sampled(key, l.successSamplePercent)
		}
	}
	return true
}

func (l *Logger) Emit(event Event) {
	if l == nil {
		return
	}
	if !l.keep(event) {
		return
	}
	if event.Event == "service_start" {
		percent := l.successSamplePercent
		event.SuccessSamplePercent = &percent
	}
	event.Schema = 1
	event.TS = time.Now().UTC().Format(time.RFC3339Nano)
	event.Service = l.service
	event.Environment = l.environment
	event.BuildSHA = l.buildSHA
	event.PodUID = l.podUID
	event.PodName = l.podName
	if event.Level == "" {
		event.Level = "INFO"
	}
	data, err := json.Marshal(event)
	if err != nil {
		return
	}
	data = append(data, '\n')
	l.mu.Lock()
	_, _ = l.w.Write(data)
	l.mu.Unlock()
}
