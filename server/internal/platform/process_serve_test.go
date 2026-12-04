package platform

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	sharedconfig "billiards.local/server/internal/config"
	"billiards.local/server/internal/testutil/watermelonworker"
	"github.com/gorilla/websocket"
	"gopkg.in/yaml.v3"
)

// Exercise the deployed entrypoint rather than only an in-process HTTP handler.
func exerciseYAMLServer(t *testing.T, f *controlFixture, configPath string, environment ...string) {
	t.Helper()
	workerBinary := os.Getenv("BILLIARDS_WORKER_BINARY")
	if workerBinary == "" {
		if os.Getenv("BILLIARDS_CI_DB_PASSWORD") != "" {
			t.Fatal("CI must provide the real C++ Worker")
		}
		t.Skip("real C++ Worker not configured")
	}
	directory := filepath.Dir(configPath)
	raw, e := os.ReadFile(configPath)
	if e != nil {
		t.Fatal(e)
	}
	var c sharedconfig.Config
	if yaml.Unmarshal(raw, &c) != nil {
		t.Fatal("test YAML invalid")
	}
	watermelon, e := watermelonworker.New(t, "", "", 1)
	if e != nil {
		t.Fatal(e)
	}
	c.WatermelonWorker = watermelonworker.Settings(t, watermelon, directory)
	ctx, cancel := context.WithCancel(context.Background())
	worker := exec.CommandContext(ctx, workerBinary, "127.0.0.1:0")
	for _, v := range os.Environ() {
		if !strings.HasPrefix(v, "BILLIARDS_WORKER_TLS_") {
			worker.Env = append(worker.Env, v)
		}
	}
	output, e := worker.StdoutPipe()
	if e != nil {
		t.Fatal(e)
	}
	worker.Stderr = io.Discard
	if e = worker.Start(); e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { cancel(); _ = worker.Wait() })
	port := make(chan int, 1)
	go func() {
		scanner := bufio.NewScanner(output)
		sent := false
		for scanner.Scan() {
			var event struct {
				Event string `json:"event"`
				Port  int    `json:"port"`
			}
			if !sent && json.Unmarshal(scanner.Bytes(), &event) == nil && event.Event == "worker_start" {
				port <- event.Port
				sent = true
			}
		}
		if !sent {
			port <- 0
		}
	}()
	select {
	case c.WorkerDiscovery.Port = <-port:
	case <-time.After(10 * time.Second):
		t.Fatal("Worker startup timeout")
	}
	if c.WorkerDiscovery.Port == 0 {
		t.Fatal("Worker startup failed")
	}
	c.Platform.CallbackCAFile = "callback-ca.crt"
	if e = os.WriteFile(filepath.Join(directory, c.Platform.CallbackCAFile), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: f.callback.Certificate().Raw}), 0600); e != nil {
		t.Fatal(e)
	}
	raw, e = yaml.Marshal(c)
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(configPath, raw, 0600); e != nil {
		t.Fatal(e)
	}
	runtimeDirectory := t.TempDir()
	log, e := os.OpenFile(filepath.Join(runtimeDirectory, "serve.log"), os.O_CREATE|os.O_WRONLY, 0600)
	if e != nil {
		t.Fatal(e)
	}
	ready := filepath.Join(runtimeDirectory, "ready.json")
	server := exec.CommandContext(ctx, os.Getenv("BILLIARDS_PLATFORM_BINARY"), "--config", configPath, "--listen", "127.0.0.1:0", "--ready-file", ready, "--worker-pool-size", "1", "--origins", "https://native.example.test", "--archive-grace", "0")
	server.Env = append(os.Environ(), environment...)
	server.Stdout = log
	server.Stderr = log
	if e = server.Start(); e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		cancel()
		_ = server.Wait()
		log.Close()
		raw, _ := os.ReadFile(filepath.Join(runtimeDirectory, "serve.log"))
		if bytes.Contains(raw, []byte("DATA RACE")) {
			t.Error("server process race detector failed")
		}
	})
	var endpoint struct {
		Address string `json:"address"`
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		raw, _ := os.ReadFile(ready)
		if json.Unmarshal(raw, &endpoint) == nil && endpoint.Address != "" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if endpoint.Address == "" {
		t.Fatal("YAML server did not become ready; see private serve.log")
	}
	base := "http://" + endpoint.Address
	response, e := http.Get(base + "/v2/readyz")
	if e != nil {
		t.Fatal(e)
	}
	response.Body.Close()
	if response.StatusCode != 200 {
		t.Fatal("server not ready")
	}
	response, e = http.Get(base + "/v2/healthz")
	if e != nil {
		t.Fatal(e)
	}
	var health struct {
		Service         string   `json:"service"`
		ReleaseID       string   `json:"release_id"`
		Healthy         int      `json:"healthy_workers"`
		DisabledModules []string `json:"disabled_modules"`
	}
	e = json.NewDecoder(response.Body).Decode(&health)
	response.Body.Close()
	if e != nil || health.Service != "game-platform-server" || health.ReleaseID != c.Platform.Release.ID || health.Healthy != 1 {
		t.Fatal("incorrect deployment health")
	}
	for _, path := range []string{"/ws", "/session/token", "/internal/game/activate", "/internal/game/close", "/healthz", "/readyz"} {
		response, err := http.Get(base + path)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusNotFound {
			t.Fatal("retired route available", path, response.StatusCode)
		}
	}
	externalRoom := "yaml-process-room"
	if len(environment) > 0 {
		if len(health.DisabledModules) != 1 || health.DisabledModules[0] != "gomoku" {
			t.Fatal("Gomoku isolation missing from health")
		}
		externalRoom += "-billiards-only"
	}
	post := func(path string, body any, ticket string) SessionResponse {
		t.Helper()
		raw, e := json.Marshal(body)
		if e != nil {
			t.Fatal(e)
		}
		request, _ := http.NewRequest("POST", base+path, bytes.NewReader(raw))
		if ticket != "" {
			request.Header.Set("Authorization", "Bearer "+ticket)
		}
		response, e := http.DefaultClient.Do(request)
		if e != nil {
			t.Fatal(e)
		}
		defer response.Body.Close()
		var result struct {
			Code int             `json:"ret_code"`
			Data SessionResponse `json:"data"`
		}
		if json.NewDecoder(response.Body).Decode(&result) != nil || result.Code != 0 {
			t.Fatal("process session operation failed")
		}
		return result.Data
	}
	// The spawned server uses wall time. Setup/earlier subprocess cases can
	// outlast this fixture's 30-second room lease on CI; issue the new callback
	// authorization from the current time, without extending its real lifetime.
	f.clock.Store(time.Now().UnixMilli())
	loaded := post("/v2/sdk/session", f.request("10000001", "alice", externalRoom), "")
	socket, _, e := websocket.DefaultDialer.Dial("ws://"+endpoint.Address+"/v2/ws", http.Header{"Origin": []string{"https://native.example.test"}})
	if e != nil {
		t.Fatal(e)
	}
	defer socket.Close()
	if e = socket.WriteJSON(map[string]any{"type": "auth", "requestId": "process-auth", "hostContract": 2, "sessionId": loaded.ID, "token": loaded.Ticket}); e != nil {
		t.Fatal(e)
	}
	socket.SetReadDeadline(time.Now().Add(3 * time.Second))
	var message map[string]any
	if e = socket.ReadJSON(&message); e != nil || message["type"] != "authenticated" {
		t.Fatal("process WebSocket authentication failed")
	}
	renewed := post("/v2/sdk/session/refresh", map[string]string{"session_id": loaded.ID}, loaded.Ticket)
	if renewed.ID != loaded.ID || renewed.Ticket == loaded.Ticket {
		t.Fatal("process renewal did not rotate ticket")
	}
	if _, e = f.service.Authenticate(context.Background(), renewed.ID, renewed.Ticket); e != nil {
		t.Fatal("process renewal did not persist")
	}
	if _, e = f.close("10000001", externalRoom, "process-close-"+externalRoom); e != nil {
		t.Fatal(e)
	}
}
