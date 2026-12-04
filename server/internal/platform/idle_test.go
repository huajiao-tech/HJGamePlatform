package platform

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestIdleCacheSingleReadForConcurrentConnections(t *testing.T) {
	var c idleCache[int]
	var calls atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	load := func() (int, time.Time, error) { calls.Add(1); close(started); <-release; return 9, time.Time{}, nil }
	var wg sync.WaitGroup
	for n := 0; n < 32; n++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, _, err := c.get(context.Background(), "same-room", 0, time.Second, load)
			if err != nil || v != 9 {
				t.Errorf("unexpected cache result %d %v", v, err)
			}
		}()
	}
	<-started
	close(release)
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatalf("revision loads=%d, expected one for shared room", calls.Load())
	}
}
func TestIdleCacheDoesNotExtendDependencyOrServeExpiredOnFailure(t *testing.T) {
	var c idleCache[int]
	dependency := time.Now().Add(-time.Second)
	v, until, err := c.get(context.Background(), "key", 0, time.Hour, func() (int, time.Time, error) { return 7, dependency, nil })
	if err != nil || v != 7 || !until.Equal(dependency) {
		t.Fatal("dependency deadline extended")
	}
	outage := errors.New("database unavailable")
	_, _, err = c.get(context.Background(), "key", 0, time.Hour, func() (int, time.Time, error) { return 0, time.Time{}, outage })
	if !errors.Is(err, outage) {
		t.Fatal("expired permission used during outage")
	}
}
func TestIdleCacheLocalMutationInvalidatesInFlightRead(t *testing.T) {
	var c idleCache[int]
	started, release := make(chan struct{}), make(chan struct{})
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.get(context.Background(), "s/ticket-hash", 1, time.Second, func() (int, time.Time, error) { close(started); <-release; return 1, time.Time{}, nil })
	}()
	<-started
	v, _, _ := c.get(context.Background(), "s/ticket-hash", 2, time.Second, func() (int, time.Time, error) { return 2, time.Time{}, nil })
	close(release)
	<-done
	again, _, _ := c.get(context.Background(), "s/ticket-hash", 2, time.Second, func() (int, time.Time, error) {
		t.Error("new generation overwritten by old read")
		return 0, time.Time{}, nil
	})
	if v != 2 || again != 2 {
		t.Fatal("old local generation reused")
	}
}
func TestIdleCacheWaitRespectsCancellation(t *testing.T) {
	var c idleCache[int]
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		c.get(context.Background(), "key", 0, time.Second, func() (int, time.Time, error) { close(started); <-release; return 1, time.Time{}, nil })
	}()
	<-started
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, _, err := c.get(ctx, "key", 0, time.Second, func() (int, time.Time, error) { t.Error("cancelled waiter loaded"); return 0, time.Time{}, nil })
	close(release)
	<-done
	if !errors.Is(err, context.Canceled) {
		t.Fatal("cancellation lost")
	}
}
func TestIdleCacheBoundedAndTicketsIsolated(t *testing.T) {
	var c idleCache[int]
	for n := 0; n < idleCacheLimit+32; n++ {
		key := string(rune(n))
		c.get(context.Background(), key, 0, time.Hour, func() (int, time.Time, error) { return n, time.Time{}, nil })
	}
	if len(c.entries) > idleCacheLimit {
		t.Fatal("cache grows beyond connection cap")
	}
	var tickets idleCache[int]
	for n, key := range []string{"session/old-hash", "session/new-hash"} {
		v, _, _ := tickets.get(context.Background(), key, 0, time.Hour, func() (int, time.Time, error) { return n, time.Time{}, nil })
		if v != n {
			t.Fatal("rotated ticket reuses permission")
		}
	}
}

func TestOriginDeniedHasDistinctFault(t *testing.T) {
	h := &HTTPServer{Origins: map[string]bool{}}
	request := httptest.NewRequest("POST", "https://platform.invalid/v2/sdk/init", strings.NewReader("{}"))
	request.Header.Set("Origin", "https://unregistered.invalid")
	response := httptest.NewRecorder()
	h.ServeHTTP(response, request)
	var body Response
	if json.Unmarshal(response.Body.Bytes(), &body) != nil || response.Code != 403 || body.Code != 2019 || body.Message != "origin_not_allowed" {
		t.Fatal("origin rejection misclassified as application status")
	}
}

func TestSessionInvalidationPreservesPolicyAndUnrelatedShard(t *testing.T) {
	var s Store
	first, other := "session-a", "session-b"
	s.invalidateSession(first)
	for s.sessionGeneration(other) != 0 {
		other += "b"
	}
	if s.authGeneration.Load() != 0 || s.sessionGeneration(first) != 1 || s.sessionGeneration(other) != 0 {
		t.Fatal("one session invalidates application/runtime cache or unrelated session")
	}
	s.authGeneration.Add(1)
	if s.authGeneration.Load() != 1 || s.sessionGeneration(first) != 1 {
		t.Fatal("policy and session generations must remain independent")
	}
}
