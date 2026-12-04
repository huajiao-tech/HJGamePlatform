package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"errors"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"example.com/game-platform-demo/internal/demo"
	"example.com/game-platform-demo/standalone/internal/harmonyassets"
	"github.com/go-sql-driver/mysql"
)

func openDatabase(path string) (*sql.DB, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Size() > 4096 {
		return nil, errors.New("database DSN requires a private 0600 regular file")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("database configuration unreadable")
	}
	cfg, err := mysql.ParseDSN(strings.TrimSpace(string(raw)))
	if err != nil || cfg.User == "" || cfg.DBName == "" || cfg.MultiStatements || cfg.AllowAllFiles {
		return nil, errors.New("invalid dedicated lobby database configuration")
	}
	cfg.Timeout, cfg.ReadTimeout, cfg.WriteTimeout = 3*time.Second, 4*time.Second, 4*time.Second
	connector, err := mysql.NewConnector(cfg)
	if err != nil {
		return nil, errors.New("lobby database configuration rejected")
	}
	db := sql.OpenDB(connector)
	db.SetMaxOpenConns(4)
	db.SetConnMaxLifetime(3 * time.Minute)
	return db, nil
}

const nativeDemoPrefix = "/demo/native-games/"

// The V2 application grants carry the digest of each local Demo resource.
func nativeDemoAssets(directory string) (http.Handler, error) {
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	archives := make(map[string][]byte, 6)
	for _, platform := range []string{"android", "harmony"} {
		for _, game := range []string{"billiards", "gomoku", "watermelon"} {
			name := platform + "/" + game + ".zip"
			info, err := root.Lstat(name)
			const maxSize = 64 << 20
			if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxSize {
				return nil, errors.New("missing or invalid Native Demo ZIP: " + name)
			}
			file, err := root.Open(name)
			if err != nil {
				return nil, err
			}
			raw, err := io.ReadAll(io.LimitReader(file, maxSize+1))
			file.Close()
			if err != nil || int64(len(raw)) != info.Size() {
				return nil, errors.New("Native Demo ZIP changed during startup: " + name)
			}
			archives[nativeDemoPrefix+name] = raw
		}
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if archive, ok := archives[r.URL.Path]; ok && r.URL.RawQuery == "" && r.URL.RawPath == "" &&
			(r.Method == http.MethodGet || r.Method == http.MethodHead) {
			w.Header().Set("Content-Type", "application/zip")
			http.ServeContent(w, r, r.URL.Path, time.Time{}, bytes.NewReader(archive))
			return
		}
		http.NotFound(w, r)
	}), nil
}

func run() error {
	dsnFile := flag.String("dsn-file", "", "private file containing the lobby MySQL DSN")
	initDB := flag.Bool("init-lobby", false, "initialize the lobby table for DEMO_APP_ID, then exit")
	upstream := flag.String("platform-upstream", "", "loopback HTTP origin of the V2 platform")
	certificate := flag.String("tls-cert", "", "public HTTPS certificate chain (PEM)")
	keyFile := flag.String("tls-key", "", "public HTTPS private key (PEM)")
	caFile := flag.String("ca-file", "", "additional trust anchor for the public origin (PEM)")
	harmonyDir := flag.String("harmony-resources", "", "absolute path to the three Harmony ZIPs and SDK manifest")
	nativeDemo := flag.String("native-demo-resources", "", "private directory containing the three Demo ZIPs for Android and Harmony")
	platformClient := flag.String("platform-client-origin", "", "optional loopback HTTPS origin for signed lobby-to-platform requests")
	flag.Parse()
	if flag.NArg() != 0 {
		return errors.New("unexpected arguments")
	}
	cfg, key, err := demo.LoadConfig()
	if err != nil {
		return err
	}
	db, err := openDatabase(*dsnFile)
	if err != nil {
		return err
	}
	defer db.Close()
	startup, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if *initDB {
		return demo.InitLobby(startup, db, cfg.AppID)
	}
	target, err := url.Parse(*upstream)
	if err != nil || target.Scheme != "http" || !net.ParseIP(target.Hostname()).IsLoopback() ||
		target.Port() == "" || target.User != nil || *upstream != "http://"+target.Host {
		return errors.New("platform upstream must be a loopback HTTP origin with a port")
	}
	var files http.Handler
	var native *harmonyassets.Assets
	if *nativeDemo != "" {
		if *harmonyDir != "" {
			return errors.New("choose either the Android and Harmony Demo assets or the standard Harmony assets")
		}
		files, err = nativeDemoAssets(*nativeDemo)
	} else {
		files, err = demo.NewFiles(cfg.WebRoot, cfg.PlatformOrigin)
	}
	if err != nil {
		return err
	}
	if *harmonyDir != "" {
		native, err = harmonyassets.Load(*harmonyDir, cfg.PublicOrigin)
		if err != nil {
			return err
		}
		web := files
		files = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, harmonyassets.Prefix) {
				native.ServeHTTP(w, r)
				return
			}
			web.ServeHTTP(w, r)
		})
	}
	h, err := demo.NewStandaloneHandler(startup, cfg, key, files, db)
	if err != nil {
		return err
	}
	h.Harmony = native != nil || *nativeDemo != ""
	if *platformClient != "" {
		clientOrigin, err := url.Parse(*platformClient)
		if err != nil || !harmonyassets.ExactHTTPSOrigin(*platformClient) || !net.ParseIP(clientOrigin.Hostname()).IsLoopback() || clientOrigin.Port() == "" {
			return errors.New("signed platform client origin must be a loopback HTTPS origin with a port")
		}
		h.Platform.Origin = *platformClient
	}
	if *caFile != "" {
		raw, err := os.ReadFile(*caFile)
		if err != nil {
			return errors.New("public-origin CA unavailable")
		}
		cas, err := x509.SystemCertPool()
		if err != nil {
			cas = x509.NewCertPool()
		}
		if !cas.AppendCertsFromPEM(raw) {
			return errors.New("invalid public-origin CA")
		}
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.TLSClientConfig = &tls.Config{RootCAs: cas, MinVersion: tls.VersionTLS12}
		h.Platform.Client.Transport = transport
	}
	proxy := httputil.NewSingleHostReverseProxy(target)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/watermelon/v2/ws" {
			r.URL.Path = "/v2/ws"
		}
		if strings.HasPrefix(r.URL.Path, "/v2/") {
			// The lobby cookie authenticates only the front-end Demo routes.
			r.Header.Del("Cookie")
			proxy.ServeHTTP(w, r)
			return
		}
		if *nativeDemo != "" && strings.HasPrefix(r.URL.Path, nativeDemoPrefix) {
			files.ServeHTTP(w, r)
			return
		}
		h.ServeHTTP(w, r)
	})
	server := &http.Server{
		Addr: cfg.Listen, Handler: handler, TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12},
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, IdleTimeout: time.Minute,
		MaxHeaderBytes: 16 * 1024,
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	go h.RunCleanup(ctx)
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServeTLS(*certificate, *keyFile) }()
	select {
	case err = <-done:
		return err
	case <-ctx.Done():
		timeout, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		h.Shutdown(timeout)
		return server.Shutdown(timeout)
	}
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
