package compute

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"os"

	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
)

// Transport keeps plaintext local development explicit. Remote workers require
// mutual TLS; the endpoint hostname is verified against the server certificate.
func Transport(address, caFile, certFile, keyFile string) (credentials.TransportCredentials, error) {
	host, _, err := net.SplitHostPort(address)
	if err != nil || host == "" {
		return nil, errors.New("invalid Worker host:port")
	}
	if caFile == "" && certFile == "" && keyFile == "" {
		ip := net.ParseIP(host)
		if ip == nil || !ip.IsLoopback() {
			return nil, errors.New("remote Worker requires CA, client certificate and key")
		}
		return insecure.NewCredentials(), nil
	}
	if caFile == "" || certFile == "" || keyFile == "" {
		return nil, errors.New("Worker TLS requires all three credential files")
	}
	ca, err := os.ReadFile(caFile)
	if err != nil {
		return nil, errors.New("Worker CA file unreadable")
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(ca) {
		return nil, errors.New("Worker CA file contains no certificate")
	}
	cert, err := tls.LoadX509KeyPair(certFile, keyFile)
	if err != nil {
		return nil, errors.New("Worker client certificate or key invalid")
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		return nil, errors.New("Worker client certificate invalid")
	}
	intermediates := x509.NewCertPool()
	for _, raw := range cert.Certificate[1:] {
		intermediate, err := x509.ParseCertificate(raw)
		if err != nil {
			return nil, errors.New("Worker client chain invalid")
		}
		intermediates.AddCert(intermediate)
	}
	if _, err = leaf.Verify(x509.VerifyOptions{Roots: roots, Intermediates: intermediates, KeyUsages: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}); err != nil {
		return nil, errors.New("Worker client certificate expired or not trusted for client authentication")
	}
	return credentials.NewTLS(&tls.Config{
		MinVersion:   tls.VersionTLS12,
		RootCAs:      roots,
		Certificates: []tls.Certificate{cert},
		ServerName:   host,
	}), nil
}
