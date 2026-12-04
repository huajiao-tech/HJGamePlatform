package compute

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"google.golang.org/grpc/credentials/insecure"
)

func TestTransportRejectsUnprotectedRemoteWorker(t *testing.T) {
	for _, address := range []string{"billiards-worker:50051", "0.0.0.0:50051", "10.0.0.1:50051", "bad", ":50051"} {
		if _, err := Transport(address, "", "", ""); err == nil {
			t.Fatalf("accepted unprotected endpoint %q", address)
		}
	}
	for _, address := range []string{"127.0.0.1:50051", "[::1]:50051"} {
		if _, err := Transport(address, "", "", ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := Transport("127.0.0.1:50051", "ca", "", ""); err == nil {
		t.Fatal("partial TLS configuration silently downgraded")
	}
}

func tlsFiles(t *testing.T) (ca, cert, key string) {
	t.Helper()
	dir := t.TempDir()
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	root := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "worker-test-ca"},
		NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign}
	rootDER, err := x509.CreateCertificate(rand.Reader, root, root, &caKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leaf := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "worker-test"},
		NotBefore: root.NotBefore, NotAfter: root.NotAfter, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
		DNSNames:    []string{"billiards-worker"}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}}
	leafDER, err := x509.CreateCertificate(rand.Reader, leaf, root, &leafKey.PublicKey, caKey)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(leafKey)
	if err != nil {
		t.Fatal(err)
	}
	write := func(name, kind string, der []byte) string {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: kind, Bytes: der}), 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	return write("ca.pem", "CERTIFICATE", rootDER), write("cert.pem", "CERTIFICATE", leafDER), write("key.pem", "EC PRIVATE KEY", keyDER)
}

func TestMutualTLSRealWorker(t *testing.T) {
	binary := os.Getenv("BILLIARDS_WORKER_BINARY")
	if binary == "" {
		t.Skip("real TLS Worker not run: BILLIARDS_WORKER_BINARY unset")
	}
	ca, cert, key := tlsFiles(t)
	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, binary, "127.0.0.1:0")
	cmd.Env = append(os.Environ(), "BILLIARDS_WORKER_TLS_CA="+ca, "BILLIARDS_WORKER_TLS_CERT="+cert, "BILLIARDS_WORKER_TLS_KEY="+key)
	out, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() { cancel(); _ = cmd.Wait() })
	lines := make(chan string, 1)
	go func() {
		scanner := bufio.NewScanner(out)
		sent := false
		for scanner.Scan() {
			var entry struct {
				Event string `json:"event"`
				Port  int    `json:"port"`
			}
			if json.Unmarshal(scanner.Bytes(), &entry) == nil && entry.Event == "worker_start" && entry.Port > 0 && !sent {
				lines <- net.JoinHostPort("127.0.0.1", strconv.Itoa(entry.Port))
				sent = true
			}
		}
		if !sent {
			lines <- ""
		}
	}()
	var line string
	select {
	case line = <-lines:
	case <-time.After(10 * time.Second):
		t.Fatal("TLS Worker startup timeout")
	}
	if line == "" {
		t.Fatalf("Worker did not start: %q", line)
	}
	address := line
	transport, err := Transport(address, ca, cert, key)
	if err != nil {
		t.Fatal(err)
	}
	client, err := New(address, transport)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	snapshot := initialize(t, client)
	if _, err := client.Execute(context.Background(), shotRequest(snapshot)); err != nil {
		t.Fatal(err)
	}
	t.Log("mutual TLS initialization and full shot succeeded")
	plain, err := New(address, insecure.NewCredentials())
	if err != nil {
		t.Fatal(err)
	}
	defer plain.Close()
	reject, stop := context.WithTimeout(context.Background(), time.Second)
	defer stop()
	if _, err := plain.Initialize(reject, versions()); err == nil {
		t.Fatal("TLS Worker accepted plaintext")
	}
	otherCA, otherCert, otherKey := tlsFiles(t)
	untrusted, err := Transport(address, otherCA, otherCert, otherKey)
	if err != nil {
		t.Fatal(err)
	}
	bad, err := New(address, untrusted)
	if err != nil {
		t.Fatal(err)
	}
	defer bad.Close()
	rejectOther, stopOther := context.WithTimeout(context.Background(), time.Second)
	defer stopOther()
	if _, err := bad.Initialize(rejectOther, versions()); err == nil {
		t.Fatal("TLS Worker accepted untrusted CA")
	}
}

func TestWorkerRejectsUnprotectedPublicListener(t *testing.T) {
	binary := os.Getenv("BILLIARDS_WORKER_BINARY")
	if binary == "" {
		t.Skip("real Worker not run: BILLIARDS_WORKER_BINARY unset")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "0.0.0.0:0")
	cmd.Env = append(os.Environ(), "BILLIARDS_WORKER_TLS_CA=", "BILLIARDS_WORKER_TLS_CERT=", "BILLIARDS_WORKER_TLS_KEY=")
	out, err := cmd.CombinedOutput()
	if err == nil || ctx.Err() != nil || !strings.Contains(string(out), `"errorCode":"mtls_required"`) {
		t.Fatalf("public plaintext listener was not rejected: %s (%v)", out, err)
	}
}
