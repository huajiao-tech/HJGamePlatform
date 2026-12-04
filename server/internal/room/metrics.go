package room

import (
	"time"

	"billiards.local/server/internal/compute"
)

// ServiceStats are process-lifetime counters and disjoint duration buckets.
// Sampling two /poolz responses yields interval counts without room labels.
type ServiceStats struct {
	GateWait       compute.DurationHistogram `json:"gateWait"`
	GateFull       uint64                    `json:"gateFull"`
	GateTimeout    uint64                    `json:"gateTimeout"`
	DueLag         compute.DurationHistogram `json:"dueLag"`
	DueBatch       int                       `json:"dueBatchReturned"`
	DueOldestLagMS int64                     `json:"dueOldestLagMs"`
	DueFailures    uint64                    `json:"dueFailures"`
}

func (s *Service) Stats() ServiceStats {
	s.metricsMu.Lock()
	defer s.metricsMu.Unlock()
	return s.metrics
}

func (s *Service) recordGate(duration time.Duration, outcome string) {
	s.metricsMu.Lock()
	s.metrics.GateWait.Record(duration)
	switch outcome {
	case "full":
		s.metrics.GateFull++
	case "timeout":
		s.metrics.GateTimeout++
	}
	s.metricsMu.Unlock()
}

func (s *Service) recordDueBatch(entries []dueRoom) {
	now := s.clock().UnixMilli()
	oldest := int64(0)
	if len(entries) > 0 && now > entries[0].dueMS {
		oldest = now - entries[0].dueMS
	}
	s.metricsMu.Lock()
	s.metrics.DueBatch = len(entries)
	s.metrics.DueOldestLagMS = oldest
	s.metricsMu.Unlock()
}

func (s *Service) recordDueResult(dueMS int64, err error) {
	s.metricsMu.Lock()
	defer s.metricsMu.Unlock()
	if err != nil {
		s.metrics.DueFailures++
		return
	}
	lag := s.clock().UnixMilli() - dueMS
	if lag < 0 {
		lag = 0
	}
	s.metrics.DueLag.Record(time.Duration(lag) * time.Millisecond)
}
