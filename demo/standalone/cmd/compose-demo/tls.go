package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"errors"
	"net"
	"os"
	"path/filepath"
	"time"
)

type keyPair struct {
	Cert, Key []byte
}

type localTLS struct {
	CA                    []byte
	Lobby, Worker, Client keyPair
}

func issueCertificate(template, ca *x509.Certificate, issuer *ecdsa.PrivateKey) (keyPair, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return keyPair{}, err
	}
	cert, err := x509.CreateCertificate(rand.Reader, template, ca, &key.PublicKey, issuer)
	if err != nil {
		return keyPair{}, err
	}
	encoded, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return keyPair{}, err
	}
	return keyPair{
		Cert: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert}),
		Key:  pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: encoded}),
	}, nil
}

func generateTLS() (localTLS, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return localTLS{}, err
	}
	start := time.Now().Add(-time.Minute)
	end := start.AddDate(1, 0, 0)
	ca := x509.Certificate{
		Subject: pkix.Name{CommonName: "Game Platform Local Demo CA"}, NotBefore: start, NotAfter: end,
		IsCA: true, BasicConstraintsValid: true, MaxPathLenZero: true,
		KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
	}
	raw, err := x509.CreateCertificate(rand.Reader, &ca, &ca, &key.PublicKey, key)
	if err != nil {
		return localTLS{}, err
	}
	result := localTLS{CA: pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: raw})}
	for _, leaf := range []struct {
		name  string
		ips   []net.IP
		dns   []string
		usage x509.ExtKeyUsage
		out   *keyPair
	}{
		{"127.0.0.1", []net.IP{net.IPv4(127, 0, 0, 1)}, nil, x509.ExtKeyUsageServerAuth, &result.Lobby},
		{"billiards-worker", nil, []string{"billiards-worker"}, x509.ExtKeyUsageServerAuth, &result.Worker},
		{"standalone-platform", nil, nil, x509.ExtKeyUsageClientAuth, &result.Client},
	} {
		template := x509.Certificate{
			Subject: pkix.Name{CommonName: leaf.name}, NotBefore: start, NotAfter: end,
			IPAddresses: leaf.ips, DNSNames: leaf.dns, KeyUsage: x509.KeyUsageDigitalSignature,
			ExtKeyUsage: []x509.ExtKeyUsage{leaf.usage},
		}
		if *leaf.out, err = issueCertificate(&template, &ca, key); err != nil {
			return localTLS{}, err
		}
	}
	return result, nil
}

func (i installation) prepareTLS() error {
	path := i.path("tls.json")
	var material localTLS
	if err := loadJSON(path, &material); errors.Is(err, os.ErrNotExist) {
		material, err = generateTLS()
		if err != nil {
			return err
		}
		if err = saveJSON(path, material); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	for _, output := range []struct {
		path string
		data []byte
	}{
		{i.path("tls/ca.crt"), material.CA},
		{i.path("tls/client.crt"), material.Client.Cert},
		{i.path("tls/client.key"), material.Client.Key},
		{i.path("tls/lobby.crt"), material.Lobby.Cert},
		{i.path("tls/lobby.key"), material.Lobby.Key},
		{filepath.Join(i.workerState, "ca.crt"), material.CA},
		{filepath.Join(i.workerState, "worker.crt"), material.Worker.Cert},
		{filepath.Join(i.workerState, "worker.key"), material.Worker.Key},
	} {
		if len(output.data) == 0 {
			return errors.New("incomplete persisted TLS configuration")
		}
		if err := save(output.path, output.data, 0600); err != nil {
			return err
		}
	}
	return nil
}
