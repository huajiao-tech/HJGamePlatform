package game

import (
	"context"
	"sync"
	"time"

	"billiards.local/server/internal/diaglog"
)

var performanceBounds = [...]time.Duration{time.Millisecond, 2 * time.Millisecond, 4 * time.Millisecond, 8 * time.Millisecond,
	16 * time.Millisecond, 32 * time.Millisecond, 64 * time.Millisecond, 100 * time.Millisecond, 200 * time.Millisecond,
	500 * time.Millisecond, time.Second, 3 * time.Second}

type performanceSamples struct {
	count          int
	total, maximum time.Duration
	buckets        [len(performanceBounds) + 1]int
}

// Performance is bounded, disposable process telemetry. It never controls a
// transaction, stores identities or logs per-frame payloads.
type Performance struct {
	mu      sync.Mutex
	log     *diaglog.Logger
	started time.Time
	samples map[string]performanceSamples
}

func NewPerformance(log *diaglog.Logger) *Performance {
	return &Performance{log: log, started: time.Now(), samples: make(map[string]performanceSamples)}
}

func (p *Performance) Observe(stage string, elapsed time.Duration) {
	if p == nil || p.log == nil || elapsed < 0 {
		return
	}
	p.mu.Lock()
	sample, exists := p.samples[stage]
	if !exists && len(p.samples) >= 32 {
		p.mu.Unlock()
		return
	}
	sample.count++
	sample.total += elapsed
	if elapsed > sample.maximum {
		sample.maximum = elapsed
	}
	bucket := 0
	for bucket < len(performanceBounds) && elapsed > performanceBounds[bucket] {
		bucket++
	}
	sample.buckets[bucket]++
	p.samples[stage] = sample
	window := time.Since(p.started)
	if window < 10*time.Second {
		p.mu.Unlock()
		return
	}
	stages := make([]diaglog.PerformanceStage, 0, len(p.samples))
	for name, value := range p.samples {
		target, count := (value.count*95+99)/100, 0
		upper := value.maximum
		for index, n := range value.buckets {
			count += n
			if count >= target {
				if index < len(performanceBounds) {
					upper = performanceBounds[index]
				}
				break
			}
		}
		stages = append(stages, diaglog.PerformanceStage{Stage: name, Count: value.count,
			MeanMS: float64(value.total) / float64(time.Millisecond) / float64(value.count),
			MaxMS:  float64(value.maximum) / float64(time.Millisecond), P95UpperMS: float64(upper) / float64(time.Millisecond)})
	}
	p.samples = make(map[string]performanceSamples)
	p.started = time.Now()
	p.mu.Unlock()
	p.log.Emit(diaglog.Event{Event: "watermelon_performance", GameID: "20000003", WindowMS: window.Milliseconds(), PerformanceStages: stages})
}

type measuredComputer struct {
	Computer
	performance *Performance
}

func (c measuredComputer) ComputeParallelism() int { return computeParallelism(c.Computer) }

func (c measuredComputer) Compute(ctx context.Context, state *Simulation, seed uint32, ticks int64, action *Action) (*ComputeResult, error) {
	started := time.Now()
	defer func() { c.performance.Observe("compute", time.Since(started)) }()
	return c.Computer.Compute(ctx, state, seed, ticks, action)
}

// SetPerformanceLog runs at composition, before the authority is used.
func (s *Service) SetPerformanceLog(log *diaglog.Logger) {
	s.Performance = NewPerformance(log)
	if store, ok := s.Store.(*SQLStore); ok {
		store.Performance = s.Performance
	}
	if s.Computer != nil {
		s.Computer = measuredComputer{Computer: s.Computer, performance: s.Performance}
	}
}
