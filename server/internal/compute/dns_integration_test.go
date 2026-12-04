package compute

import (
	"billiards.local/server/internal/simulation"
	"billiards.local/server/internal/testutil"
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"github.com/go-sql-driver/mysql"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	pb "billiards.local/server/gen/worker/v1"
	"golang.org/x/net/dns/dnsmessage"
)

// A real DNS server and five real mTLS C++ processes; no Kubernetes API or token.
func TestDNSFiveMutualTLSWorkers(t *testing.T) {
	binary := os.Getenv("BILLIARDS_WORKER_BINARY")
	if binary == "" {
		t.Skip("isolated C++ fixture unavailable")
	}
	versions := &pb.Versions{SimulationId: simulation.ID, Protocol: 2, Physics: 5, Rules: 1, Table: 4}
	processTest := os.Getenv("BILLIARDS_DNS_PROCESS_TEST") == "1"
	ca, cert, key := tlsFiles(t)
	workerDNS := "billiards-workers.example.test"
	workerEnvironment := []string{"BILLIARDS_WORKER_TLS_CA=" + ca, "BILLIARDS_WORKER_TLS_CERT=" + cert, "BILLIARDS_WORKER_TLS_KEY=" + key}
	if processTest {
		cfg, e := testutil.LoadConfig(os.Getenv("BILLIARDS_TEST_CONFIG_FILE"))
		if e != nil {
			t.Fatal(e)
		}
		ca, cert, key = cfg.WorkerTLS.CAFile, cfg.WorkerTLS.ClientCertFile, cfg.WorkerTLS.ClientKeyFile
		workerDNS = cfg.WorkerDiscovery.DNSName
		workerEnvironment = testutil.WorkerEnvironment(cfg)
	}
	transport, err := Transport("billiards-worker:50051", ca, cert, key)
	if err != nil {
		t.Fatal(err)
	}
	startWorker := func(ip string) func() {
		cmd := exec.Command(binary, ip+":50051")
		cmd.Env = append(os.Environ(), workerEnvironment...)
		stdout, e := cmd.StdoutPipe()
		if e != nil {
			t.Fatal(e)
		}
		cmd.Stderr = os.Stderr
		if e = cmd.Start(); e != nil {
			t.Fatal(e)
		}
		var once sync.Once
		stop := func() { once.Do(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }) }
		t.Cleanup(stop)
		ready := make(chan bool, 1)
		go func() {
			scanner := bufio.NewScanner(stdout)
			sent := false
			for scanner.Scan() {
				var event struct {
					Event string `json:"event"`
				}
				if json.Unmarshal(scanner.Bytes(), &event) == nil && event.Event == "worker_start" && !sent {
					ready <- true
					sent = true
				}
			}
			if !sent {
				ready <- false
			}
		}()
		select {
		case ok := <-ready:
			if !ok {
				t.Fatal("C++ TLS startup failed")
			}
		case <-time.After(10 * time.Second):
			t.Fatal("C++ TLS startup timeout")
		}
		return stop
	}
	var mu sync.Mutex
	addresses := []string{"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6"}
	stops := make([]func(), 5)
	for i, ip := range addresses {
		stops[i] = startWorker(ip)
	}
	dnsBind := "127.0.0.1:0"
	var mysqlAddresses []string
	if processTest {
		if _, err = os.Stat("/.dockerenv"); err != nil {
			t.Fatal("DNS process fixture requires an isolated Docker container")
		}
		cfg, e := testutil.LoadConfig(os.Getenv("BILLIARDS_TEST_CONFIG_FILE"))
		if e != nil {
			t.Fatal(e)
		}
		dsn, e := mysql.ParseDSN(cfg.Database.DSN)
		if e != nil {
			t.Fatal("invalid isolated DSN")
		}
		host, _, e := net.SplitHostPort(dsn.Addr)
		if e != nil || host != "mysql" {
			t.Fatal("DNS process fixture requires per-job mysql alias")
		}
		ips, e := net.DefaultResolver.LookupIPAddr(context.Background(), host)
		if e != nil {
			t.Fatal("isolated MySQL DNS unavailable")
		}
		for _, ip := range ips {
			if ip.IP.To4() != nil {
				mysqlAddresses = append(mysqlAddresses, ip.IP.String())
			}
		}
		if len(mysqlAddresses) == 0 || os.Getenv("BILLIARDS_SERVER_BINARY") == "" {
			t.Fatal("isolated server process prerequisites missing")
		}
		dnsBind = "127.0.0.1:53"
	}
	dns, err := net.ListenPacket("udp", dnsBind)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = dns.Close() })
	go func() {
		buffer := make([]byte, 4096)
		for {
			n, peer, e := dns.ReadFrom(buffer)
			if e != nil {
				return
			}
			var query dnsmessage.Message
			if query.Unpack(buffer[:n]) != nil || len(query.Questions) != 1 {
				continue
			}
			response := dnsmessage.Message{Header: dnsmessage.Header{ID: query.ID, Response: true, Authoritative: true, RecursionAvailable: true}, Questions: query.Questions}
			mu.Lock()
			answers := addresses
			if query.Questions[0].Name.String() == "mysql." {
				answers = mysqlAddresses
			}
			for _, ip := range answers {
				if query.Questions[0].Type == dnsmessage.TypeA {
					v := net.ParseIP(ip).To4()
					response.Answers = append(response.Answers, dnsmessage.Resource{Header: dnsmessage.ResourceHeader{Name: query.Questions[0].Name, Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET, TTL: 0}, Body: &dnsmessage.AResource{A: [4]byte(v)}})
				}
			}
			mu.Unlock()
			data, e := response.Pack()
			if e == nil {
				_, _ = dns.WriteTo(data, peer)
			}
		}
	}()
	resolver := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "udp", dns.LocalAddr().String())
	}}
	discovery, err := NewDiscovery(DiscoveryConfig{DNSName: workerDNS, Port: 50051, RefreshInterval: 5 * time.Second, LookupTimeout: 2 * time.Second, Resolver: resolver, AllowLoopback: true})
	if err != nil {
		t.Fatal(err)
	}
	newPool := func() *Pool {
		p, e := NewPool(PoolConfig{Versions: versions, Wait: 300 * time.Millisecond, InteractiveQueue: 45, DueQueue: 2, Factory: func(_ context.Context, endpoint Endpoint) (WorkerClient, error) {
			return New(endpoint.Address, transport.Clone())
		}})
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { _ = p.Close() })
		if e = discovery.Refresh(context.Background(), p); e != nil {
			t.Fatal(e)
		}
		return p
	}
	p := newPool()
	if h := p.ReleaseHealth("test", "fixture", 5); h.Healthy != 5 || h.Verified != 5 || h.DistinctAddresses != 5 {
		t.Fatalf("five DNS/TLS slots missing: %+v", h)
	}
	leases := make([]Lease, 5)
	for i := range leases {
		leases[i], err = p.Borrow(context.Background(), false)
		if err != nil {
			t.Fatal(err)
		}
	}
	results := make(chan error, 5)
	barrier := make(chan struct{})
	for i, lease := range leases {
		go func() {
			<-barrier
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			snapshot, e := lease.Initialize(ctx, versions)
			if e == nil {
				q := shotRequest(snapshot)
				q.OperationId = fmt.Sprintf("dns-shot-%d", i)
				_, e = lease.Execute(ctx, q)
			}
			lease.Release()
			results <- e
		}()
	}
	close(barrier)
	for range leases {
		if e := <-results; e != nil {
			t.Fatal(e)
		}
	}
	for _, w := range p.Stats().Workers {
		if w.ExecuteRPC.Count != 1 {
			t.Fatal("RPCs did not use five independent connections")
		}
	}
	// Empty DNS preserves last good addresses; reordered answers reuse the clients.
	mu.Lock()
	addresses = nil
	mu.Unlock()
	if discovery.Refresh(context.Background(), p) == nil || p.Stats().Healthy != 5 {
		t.Fatal("empty DNS destroyed the pool")
	}
	mu.Lock()
	addresses = []string{"127.0.0.6", "127.0.0.5", "127.0.0.4", "127.0.0.3", "127.0.0.2"}
	mu.Unlock()
	if err = discovery.Refresh(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	_ = p.Close()
	p = newPool() // Go pool restart reuses ready Workers without affinity.
	// Same-IP process replacement must recover through the long-lived gRPC connection.
	stops[0]()
	p.mu.Lock()
	slot := p.slots["127.0.0.2:50051"]
	p.mu.Unlock()
	p.probe(context.Background(), slot)
	if p.Stats().Healthy != 4 {
		t.Fatal("dead process not quarantined")
	}
	startWorker("127.0.0.2")
	deadline := time.Now().Add(10 * time.Second)
	for p.Stats().Healthy != 5 && time.Now().Before(deadline) {
		p.probe(context.Background(), slot)
		time.Sleep(100 * time.Millisecond)
	}
	if p.Stats().Healthy != 5 {
		t.Fatal("same-IP process did not recover")
	}
	// A different Pod IP replaces one address, not the entire pool.
	startWorker("127.0.0.7")
	mu.Lock()
	addresses = []string{"127.0.0.2", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6", "127.0.0.7"}
	mu.Unlock()
	if err = discovery.Refresh(context.Background(), p); err != nil || p.Stats().Healthy != 6 {
		t.Fatal("rolling sixth address was truncated")
	}
	mu.Lock()
	addresses = []string{"127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6"}
	mu.Unlock()
	if err = discovery.Refresh(context.Background(), p); err != nil || p.Stats().Healthy != 4 {
		t.Fatal("rolling four-address set was fabricated")
	}
	mu.Lock()
	addresses = []string{"127.0.0.7", "127.0.0.3", "127.0.0.4", "127.0.0.5", "127.0.0.6"}
	mu.Unlock()
	if err = discovery.Refresh(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	if s := p.Stats(); s.Healthy != 5 || s.Draining != 0 || s.DistinctAddresses != 5 {
		t.Fatalf("replacement failed: %+v", s)
	}
	if processTest {
		t.Run("GoProcessRestart", func(t *testing.T) {
			// This override affects only this disposable container and is restored.
			original, e := os.ReadFile("/etc/resolv.conf")
			if e != nil {
				t.Fatal(e)
			}
			if e = os.WriteFile("/etc/resolv.conf", []byte("nameserver 127.0.0.1\noptions timeout:1 attempts:1\n"), 0644); e != nil {
				t.Fatal(e)
			}
			defer func() {
				if e = os.WriteFile("/etc/resolv.conf", original, 0644); e != nil {
					t.Error(e)
				}
			}()
			configPath := os.Getenv("BILLIARDS_TEST_CONFIG_FILE")
			for restart := 0; restart < 2; restart++ {
				listener, e := net.Listen("tcp", "127.0.0.1:0")
				if e != nil {
					t.Fatal(e)
				}
				address := listener.Addr().String()
				_ = listener.Close()
				cmd := exec.Command(os.Getenv("BILLIARDS_SERVER_BINARY"), "-listen="+address, "-config-file="+configPath, "-worker-pool-size=5", "-dev-auth", "-migrate")
				cmd.Env = append(os.Environ(), "BILLIARDS_CONFIG_ENV=test", "BILLIARDS_APP_ENV=test", "BILLIARDS_BUILD_SHA="+strings.Repeat("c", 40))
				log, e := os.Create(filepath.Join(t.TempDir(), "server.log"))
				if e != nil {
					t.Fatal(e)
				}
				cmd.Stdout = log
				cmd.Stderr = log
				if e = cmd.Start(); e != nil {
					_ = log.Close()
					t.Fatal(e)
				}
				var once sync.Once
				stop := func() {
					once.Do(func() {
						_ = cmd.Process.Signal(os.Interrupt)
						done := make(chan error, 1)
						go func() { done <- cmd.Wait() }()
						select {
						case err := <-done:
							if err != nil {
								t.Error("Go process exited unsuccessfully")
							}
						case <-time.After(5 * time.Second):
							_ = cmd.Process.Kill()
							<-done
							t.Error("Go process shutdown timed out")
						}
						_ = log.Close()
					})
				}
				defer stop()
				ready := false
				httpClient := &http.Client{Timeout: time.Second}
				deadline := time.Now().Add(20 * time.Second)
				var lastHealth ReleaseHealth
				for time.Now().Before(deadline) {
					resp, e := httpClient.Get("http://" + address + "/healthz")
					if e == nil {
						raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
						_ = resp.Body.Close()
						var health ReleaseHealth
						_ = json.Unmarshal(raw, &lastHealth)
						if json.Unmarshal(raw, &health) == nil && resp.StatusCode == 200 && health.Status == "alive" && health.Protocol == 2 && health.Expected == 5 && health.DNSAddresses == 5 && health.DNSLastSuccessAgeMS >= 0 && health.DNSLastSuccessAgeMS <= 15000 && health.BuildSHA == strings.Repeat("c", 40) && health.Environment == "test" && health.DiscoveryMode == "dns" && health.Healthy == 5 && health.Verified == 5 && health.DistinctAddresses == 5 && health.Pending == 0 && health.Draining == 0 && !strings.Contains(string(raw), "127.0.0.") {
							ready = true
							break
						}
					}
					time.Sleep(100 * time.Millisecond)
				}
				if !ready {
					t.Fatalf("Go process did not discover five TLS Workers: %+v", lastHealth)
				}
				stop()
			}
		})
	}
	// Dial IP and TLS identity differ; wrong SNI must fail closed.
	bad, e := Transport("wrong-worker:50051", ca, cert, key)
	if e != nil {
		t.Fatal(e)
	}
	client, e := New("127.0.0.7:50051", bad)
	if e != nil {
		t.Fatal(e)
	}
	defer client.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, e = client.Initialize(ctx, versions); e == nil {
		t.Fatal("wrong TLS server identity accepted")
	}
}
