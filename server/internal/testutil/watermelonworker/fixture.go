// Package watermelonworker launches real mTLS Node workers for owned test
// fixtures only. Application entrypoints must use worker.NewRemote directly.
package watermelonworker

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"testing"
	"time"

	pb "billiards.local/server/gen/watermelon/v1"
	"billiards.local/server/internal/compute"
	"billiards.local/server/internal/config"
	"billiards.local/server/internal/watermelon/worker"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials"
)

type Pool = worker.Pool
type child struct {
	cmd               *exec.Cmd
	ready             string
	address           string
	node, script, dir string
	index             int
	stderr            bytes.Buffer
	stdout            *os.File
}
type cluster struct {
	children  []*child
	transport credentials.TransportCredentials
	identity  worker.Identity
}

var fixtures = struct {
	sync.Mutex
	all map[*Pool]*cluster
}{all: map[*Pool]*cluster{}}

func certificates(dir string) error {
	now := time.Now()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "owned-watermelon-test-ca"}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature}
	der, err := x509.CreateCertificate(rand.Reader, ca, ca, &key.PublicKey, key)
	if err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(dir, "ca.crt"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0600); err != nil {
		return err
	}
	for index, role := range []string{"server", "client"} {
		childKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return err
		}
		cert := &x509.Certificate{SerialNumber: big.NewInt(int64(index + 2)), Subject: pkix.Name{CommonName: role}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature}
		if role == "server" {
			cert.DNSNames = []string{"watermelon-worker"}
			cert.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
		} else {
			cert.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
		}
		der, err = x509.CreateCertificate(rand.Reader, cert, ca, &childKey.PublicKey, key)
		if err != nil {
			return err
		}
		encoded, err := x509.MarshalPKCS8PrivateKey(childKey)
		if err != nil {
			return err
		}
		if err = os.WriteFile(filepath.Join(dir, role+".crt"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0600); err != nil {
			return err
		}
		if err = os.WriteFile(filepath.Join(dir, role+".key"), pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: encoded}), 0600); err != nil {
			return err
		}
	}
	return nil
}
func (c *child) start() error {
	_ = os.Remove(c.ready)
	c.stderr.Reset()
	address := c.address
	if address == "" {
		address = "127.0.0.1:0"
	}
	args := []string{}
	if dir := os.Getenv("WATERMELON_TEST_CPU_PROFILE_DIR"); dir != "" {
		args = append(args, "--cpu-prof", "--cpu-prof-dir="+dir)
	}
	args = append(args, c.script, "--listen", address, "--health-listen", "127.0.0.1:0", "--ca", filepath.Join(c.dir, "ca.crt"), "--cert", filepath.Join(c.dir, "server.crt"), "--key", filepath.Join(c.dir, "server.key"), "--ready-file", c.ready)
	c.cmd = exec.Command(c.node, args...)
	c.cmd.Stdout = io.Discard
	if dir := os.Getenv("WATERMELON_TEST_WORKER_LOG_DIR"); dir != "" {
		var err error
		c.stdout, err = os.CreateTemp(dir, "worker-*.jsonl")
		if err != nil {
			return err
		}
		c.cmd.Stdout = c.stdout
	}
	c.cmd.Stderr = &c.stderr
	if err := c.cmd.Start(); err != nil {
		if c.stdout != nil {
			c.stdout.Close()
			c.stdout = nil
		}
		return err
	}
	for range 200 {
		if data, err := os.ReadFile(c.ready); err == nil {
			var ready struct {
				Address string `json:"address"`
			}
			if json.Unmarshal(data, &ready) == nil && ready.Address != "" {
				c.address = ready.Address
				return nil
			}
		}
		time.Sleep(10 * time.Millisecond)
	}
	c.stop()
	return fmt.Errorf("owned Node RPC startup failed: %s", c.stderr.String())
}
func (c *child) stop() {
	if c.cmd != nil {
		if os.Getenv("WATERMELON_TEST_CPU_PROFILE_DIR") != "" {
			_ = c.cmd.Process.Signal(syscall.SIGTERM)
			finished := make(chan error, 1)
			go func() { finished <- c.cmd.Wait() }()
			select {
			case <-finished:
			case <-time.After(6 * time.Second):
				_ = c.cmd.Process.Kill()
				<-finished
			}
		} else {
			_ = c.cmd.Process.Kill()
			_ = c.cmd.Wait()
		}
		c.cmd = nil
	}
	if c.stdout != nil {
		c.stdout.Close()
		c.stdout = nil
	}
}

func New(t testing.TB, node, script string, size int) (*Pool, error) {
	t.Helper()
	if size < 1 || size > 8 {
		return nil, errors.New("invalid test worker count")
	}
	if node == "" {
		node = os.Getenv("WATERMELON_NODE")
	}
	if node == "" {
		node = "node"
	}
	if script == "" {
		script = os.Getenv("WATERMELON_TEST_WORKER")
	}
	if script == "" {
		return nil, errors.New("compiled test runtime required")
	}
	script, err := filepath.Abs(script)
	if err != nil {
		return nil, err
	}
	id, err := worker.ReadIdentity(filepath.Join(filepath.Dir(script), "identity.json"))
	if err != nil {
		return nil, err
	}
	dir := t.TempDir()
	if err = certificates(dir); err != nil {
		return nil, err
	}
	transport, err := compute.Transport("watermelon-worker:50052", filepath.Join(dir, "ca.crt"), filepath.Join(dir, "client.crt"), filepath.Join(dir, "client.key"))
	if err != nil {
		return nil, err
	}
	f := &cluster{identity: id, transport: transport}
	t.Cleanup(func() {
		for _, c := range f.children {
			c.stop()
		}
	})
	endpoints := make([]compute.Endpoint, 0, size)
	for i := range size {
		c := &child{node: node, script: script, dir: dir, index: i, ready: filepath.Join(dir, fmt.Sprintf("ready-%d.json", i))}
		f.children = append(f.children, c)
		if err = c.start(); err != nil {
			return nil, err
		}
		endpoints = append(endpoints, compute.Endpoint{ID: c.address, Address: c.address})
	}
	p, err := worker.NewRemote(worker.Config{Identity: id, Endpoints: endpoints, Transport: transport, AllowLoopback: true})
	if err != nil {
		return nil, err
	}
	t.Cleanup(p.Close)
	if err = p.Refresh(context.Background()); err != nil {
		return nil, err
	}
	fixtures.Lock()
	fixtures.all[p] = f
	fixtures.Unlock()
	t.Cleanup(func() { fixtures.Lock(); delete(fixtures.all, p); fixtures.Unlock() })
	return p, nil
}
func fixture(t testing.TB, p *Pool) *cluster {
	t.Helper()
	fixtures.Lock()
	f := fixtures.all[p]
	fixtures.Unlock()
	if f == nil {
		t.Fatal("pool does not belong to an owned fixture")
	}
	return f
}

// Settings gives a real child server its own private, relative YAML inputs.
func Settings(t testing.TB, p *Pool, directory string) *config.WatermelonWorkerSettings {
	t.Helper()
	f := fixture(t, p)
	c := f.children[0]
	host, port, err := net.SplitHostPort(c.address)
	if err != nil {
		t.Fatal(err)
	}
	number, err := strconv.Atoi(port)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"ca.crt", "client.crt", "client.key"} {
		raw, err := os.ReadFile(filepath.Join(c.dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(directory, "watermelon-"+name), raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := json.Marshal(f.identity)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(directory, "watermelon-identity.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	return &config.WatermelonWorkerSettings{DNSName: host, Port: number, ServerName: "watermelon-worker",
		CAFile: "watermelon-ca.crt", ClientCertFile: "watermelon-client.crt", ClientKeyFile: "watermelon-client.key",
		IdentityFile: "watermelon-identity.json", RefreshInterval: 5 * time.Second, LookupTimeout: 2 * time.Second,
		QueueLimit: 32, Wait: 300 * time.Millisecond, RPCTimeout: 3 * time.Second}
}

func Kill(t testing.TB, p *Pool) {
	t.Helper()
	c := fixture(t, p).children[0]
	if c.cmd != nil {
		_ = c.cmd.Process.Kill()
	}
	c.stop()
}
func Stop(t testing.TB, p *Pool) {
	t.Helper()
	if err := fixture(t, p).children[0].cmd.Process.Signal(syscall.SIGSTOP); err != nil {
		t.Fatal(err)
	}
}
func Restart(t testing.TB, p *Pool) {
	t.Helper()
	f := fixture(t, p)
	c := f.children[0]
	c.stop()
	if err := c.start(); err != nil {
		t.Fatal(err)
	}
	if err := p.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
}
func Raw(t testing.TB, p *Pool, payload []byte) ([]byte, error) {
	t.Helper()
	f := fixture(t, p)
	connection, err := grpc.NewClient(f.children[0].address, grpc.WithTransportCredentials(f.transport.Clone()), grpc.WithDisableRetry())
	if err != nil {
		return nil, err
	}
	defer connection.Close()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	r, err := pb.NewWatermelonWorkerClient(connection).Compute(ctx, &pb.ComputeRequest{ProtocolVersion: f.identity.ProtocolVersion, CoreId: f.identity.CoreID, SimulationId: f.identity.SimulationID, Payload: payload})
	if err != nil {
		return nil, err
	}
	return r.Payload, nil
}
