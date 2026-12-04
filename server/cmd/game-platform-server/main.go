package main

import (
	"billiards.local/server/internal/simulation"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"billiards.local/server/internal/compute"
	"billiards.local/server/internal/diaglog"
	"billiards.local/server/internal/gamecontract"
	"billiards.local/server/internal/games/billiards"
	"billiards.local/server/internal/gomoku"
	"billiards.local/server/internal/platform"
	"billiards.local/server/internal/room"
	watermelongame "billiards.local/server/internal/watermelon/game"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
)

func run() error {
	fs := flag.NewFlagSet("game-platform-server", flag.ContinueOnError)
	configPath := fs.String("config", "", "private environment YAML configuration")
	standalone := fs.Bool("standalone", false, "use the configuration file as the deployment environment")
	listen := fs.String("listen", "127.0.0.1:8788", "HTTP/WebSocket listen address behind the HTTPS gateway")
	origins := fs.String("origins", "", "comma-separated exact request origins")
	maxConnections := fs.Int("max-connections", 128, "maximum concurrent game WebSocket connections")
	expectedWorkers := fs.Int("worker-pool-size", 5, "expected independent Worker count")
	workerWait := fs.Duration("worker-pool-wait", 300*time.Millisecond, "maximum Worker slot wait")
	archiveGrace := fs.Duration("archive-grace", 24*time.Hour, "billiards receipt archive grace; zero disables archival")
	endpoints := fs.String("wss-endpoints", os.Getenv("GAME_PLATFORM_WSS_ENDPOINTS"), "JSON map from game to complete WSS endpoint")
	role := fs.String("role", environmentOr("GAME_PLATFORM_ROLE", "unified"), "unified|billiards|watermelon")
	command := fs.String("command", "serve", "serve|init-standalone-schema|migrate-control|verify-schema|verify-runtime-schema|register-game|update-game|list-games|register|update-app|show-app|put-application-game|drain-app")
	input := fs.String("input", "", "private registration or update JSON")
	actor := fs.String("actor", "", "operator identity for writes")
	appID := fs.String("app-id", "", "assigned application ID for show/drain")
	readyFile := fs.String("ready-file", "", "write actual listener address for local supervision")
	if e := fs.Parse(os.Args[1:]); e != nil {
		return e
	}
	if fs.NArg() != 0 {
		return errors.New("unexpected arguments")
	}
	if *command == "init-standalone-schema" && (!*standalone || *role != "unified") {
		return errors.New("init-standalone-schema requires -standalone and the unified role")
	}
	split := environmentOr("GAME_PLATFORM_WATERMELON_SPLIT", "false")
	if (split != "true" && split != "false") || (split == "true" && *role != "unified") {
		return errors.New("invalid Watermelon scheduling handoff")
	}
	withoutWorker := *role == "watermelon"
	loadConfig := platform.LoadConfig
	if withoutWorker {
		loadConfig = platform.LoadConfigWithoutWorker
	}
	c, e := loadConfig(*configPath)
	if e != nil {
		return e
	}
	if *endpoints != "" {
		c.WSSEndpoints = map[string]string{}
		if platform.Decode([]byte(*endpoints), &c.WSSEndpoints) != nil {
			return errors.New("invalid WSS endpoints JSON")
		}
	}
	c.Listen, c.MaxConnections, c.ExpectedWorkers, c.WorkerWait, c.ArchiveGrace = *listen, *maxConnections, *expectedWorkers, *workerWait, *archiveGrace
	if c.LocalWorker {
		host, _, err := net.SplitHostPort(c.Listen)
		ip := net.ParseIP(host)
		if err != nil || ip == nil || !ip.IsLoopback() {
			return errors.New("local Worker requires a loopback listener")
		}
	}
	if simulation.Physics == 4 && (!*standalone || c.Environment != "test") {
		return errors.New("the billiards native demo requires standalone TEST configuration")
	}
	buildEnvironment, applicationEnvironment := os.Getenv("BILLIARDS_CONFIG_ENV"), os.Getenv(applicationEnvironmentKey)
	if *standalone {
		buildEnvironment, applicationEnvironment = c.Environment, c.Environment
	}
	if e = c.Base.ValidateEnvironment(buildEnvironment, applicationEnvironment, c.LocalWorker); e != nil {
		return e
	}
	modules, e := runtimeModules(c.Environment, os.Getenv("GAME_PLATFORM_GOMOKU_DISABLED"))
	if e != nil {
		return e
	}
	if _, enabled := modules["gomoku"]; *standalone && enabled {
		modules["gomoku"] = standaloneGomoku()
	}
	modules, e = selectModulesForRole(modules, *role)
	if e != nil {
		return e
	}
	if *role == "billiards" && !c.LocalWorker && !c.Base.UsesDistinctWorkerDNS() {
		return errors.New("billiards role requires BILLIARDS_WORKER_POOL_DNS to differ from worker_discovery.dns_name")
	}
	if c.MaxConnections < 1 || c.MaxConnections > 4096 || c.ExpectedWorkers < 1 || c.ExpectedWorkers > 50 || c.WorkerWait <= 0 || c.WorkerWait > time.Second || c.ArchiveGrace < 0 || c.ArchiveGrace > 365*24*time.Hour {
		return errors.New("invalid deployment runtime parameters")
	}
	if *origins != "" {
		for _, v := range strings.Split(*origins, ",") {
			c.Origins = append(c.Origins, strings.TrimSpace(v))
		}
	}
	logger := diaglog.New("game-platform-server", c.Environment, os.Getenv("BILLIARDS_BUILD_SHA"), os.Getenv("POD_UID"), os.Stdout)
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	db, e := room.Open(ctx, c.DatabaseDSN)
	if e != nil {
		return errors.New("database connection failed")
	}
	defer db.Close()
	store := &platform.Store{DB: db, Now: time.Now, Environment: c.Environment, ReleaseID: c.Release.ID}
	readonly := *command == "serve" || *command == "verify-schema" || *command == "verify-runtime-schema" || *command == "show-app" || *command == "list-games"
	if !readonly && *actor == "" {
		return errors.New("operator identity required")
	}
	if *command == "init-standalone-schema" {
		return initializeStandaloneSchema(ctx, db, store, *actor)
	}
	if *command == "migrate-control" {
		return store.Migrate(ctx, c.Environment, c.Release.ID, *actor)
	}
	if e = store.Validate(ctx); e != nil {
		return e
	}
	switch *command {
	case "verify-schema":
		return nil
	case "list-games":
		games, e := store.Games(ctx)
		if e != nil {
			return e
		}
		return json.NewEncoder(os.Stdout).Encode(games)
	case "show-app":
		a, e := store.GetApplication(ctx, c.Environment, *appID)
		if e != nil {
			return e
		}
		return json.NewEncoder(os.Stdout).Encode(platform.ApplicationSummary(a))
	case "put-application-game":
		return putApplicationGame(ctx, store, *input, *actor, os.Stdout)
	case "register-game", "update-game":
		var game platform.RegisteredGame
		if e = platform.ReadPrivate(*input, &game); e != nil {
			return e
		}
		definition, ok := installedModules[game.Module]
		if !ok {
			return errors.New("game module not installed")
		}
		installed := definition.descriptor
		if game.ModuleVersion == "" {
			game.ModuleVersion = installed.Version
		}
		if game.Module != installed.Name || game.ModuleVersion != installed.Version {
			return errors.New("game module not installed")
		}
		if *command == "register-game" {
			game, e = store.RegisterGame(ctx, game)
		} else {
			game, e = store.UpdateGame(ctx, game)
		}
		if e != nil {
			return e
		}
		return json.NewEncoder(os.Stdout).Encode(game)
	case "register", "update-app":
		var app platform.Application
		if e = platform.ReadPrivate(*input, &app); e != nil {
			return e
		}
		if app.Environment != c.Environment {
			return errors.New("application environment mismatch")
		}
		if *command == "register" {
			app, e = store.Register(ctx, app, *actor)
		} else {
			e = store.UpdateApplication(ctx, app, *actor)
			if e == nil {
				app.Revision++
			}
		}
		if e != nil {
			return e
		}
		return json.NewEncoder(os.Stdout).Encode(platform.ApplicationSummary(app))
	case "serve", "drain-app", "verify-runtime-schema":
	default:
		return errors.New("unsupported command")
	}
	if _, enabled := modules["gomoku"]; enabled {
		if e = gomoku.ValidateSchema(ctx, db); e != nil {
			return e
		}
		if *command == "verify-runtime-schema" {
			if e = gomoku.ValidateAutoIncrement(ctx, db); e != nil {
				return e
			}
		}
	}
	if _, enabled := modules["watermelon"]; enabled {
		if e = watermelongame.CheckClientSchema(ctx, db); e != nil {
			return e
		}
	}
	if !withoutWorker {
		if e = room.ValidateSchema(ctx, db); e != nil {
			return e
		}
	}
	if *command == "verify-runtime-schema" {
		return nil
	}
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if c.CallbackCA != "" {
		ca, e := os.ReadFile(c.CallbackCA)
		if e != nil {
			return errors.New("callback CA unavailable")
		}
		pool, e := x509.SystemCertPool()
		if e != nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(ca) {
			return errors.New("invalid callback CA")
		}
		tlsConfig.RootCAs = pool
	}
	service := &platform.Service{Store: store, Callbacks: platform.NewCallbacks(tlsConfig), Environment: c.Environment, Release: c.Release, Now: time.Now, WSSEndpoints: c.WSSEndpoints, WatermelonSplit: split == "true"}
	var computer room.Computer
	var workerPool *compute.Pool
	if *command == "serve" && !withoutWorker {
		var transport credentials.TransportCredentials
		if c.LocalWorker {
			host, _, err := net.SplitHostPort(c.WorkerAddress)
			ip := net.ParseIP(host)
			listenHost, _, _ := net.SplitHostPort(c.Listen)
			listenIP := net.ParseIP(listenHost)
			if err != nil || ip == nil || !ip.IsLoopback() || listenIP == nil || !listenIP.IsLoopback() || c.Environment != "test" {
				return errors.New("plaintext Worker only permitted on local isolated test loopback")
			}
			transport = insecure.NewCredentials()
		} else {
			transport, e = compute.Transport(net.JoinHostPort(c.Base.WorkerTLS.ServerName, strconv.Itoa(c.Base.WorkerDiscovery.Port)), c.WorkerCA, c.WorkerCert, c.WorkerKey)
			if e != nil {
				return errors.New("Worker TLS unavailable")
			}
		}
		pool, err := compute.NewPool(compute.PoolConfig{
			Versions: room.CurrentVersions(), Wait: c.WorkerWait, Log: logger,
			InteractiveQueue: 45, DueQueue: 2,
			Factory: func(_ context.Context, endpoint compute.Endpoint) (compute.WorkerClient, error) {
				return compute.New(endpoint.Address, transport.Clone())
			},
		})
		if err != nil {
			return err
		}
		defer pool.Close()
		workerPool = pool
		host, portString, err := net.SplitHostPort(c.WorkerAddress)
		if err != nil {
			return errors.New("invalid Worker address")
		}
		port, err := strconv.Atoi(portString)
		if err != nil {
			return errors.New("invalid Worker port")
		}
		discovery, err := compute.NewDiscovery(compute.DiscoveryConfig{DNSName: host, Port: port, RefreshInterval: c.Base.WorkerDiscovery.RefreshInterval, LookupTimeout: c.Base.WorkerDiscovery.LookupTimeout, AllowLoopback: c.LocalWorker || *standalone})
		if err != nil {
			return err
		}
		startup, done := context.WithTimeout(ctx, 10*time.Second)
		err = discovery.Refresh(startup, pool)
		done()
		// Localhost may publish both address families when the local Worker
		// listens on only one. Readiness still requires a compatible Worker.
		if err != nil && (!*standalone || pool.Stats().Healthy == 0) {
			return err
		}
		if pool.Stats().Healthy < 1 {
			return errors.New("no compatible healthy Worker")
		}
		go discovery.Run(ctx, pool, func(error) { fmt.Fprintln(os.Stderr, "platform Worker discovery failed") })
		go pool.RunProbes(ctx)
		computer = pool
	}

	authority := room.New(db, computer, nil)
	if workerPool != nil {
		authority.EnableConnectedRoomScheduling()
	}
	service.Log = logger
	service.Callbacks.Log = logger
	authority.SetLogger(logger)
	service.Modules = make(map[string]gamecontract.Module, len(modules))
	for name, definition := range modules {
		service.Modules[name] = definition.build(db, authority, service, store.ExternalUsers)
		if observed, ok := service.Modules[name].(interface{ SetPerformanceLog(*diaglog.Logger) }); ok {
			observed.SetPerformanceLog(logger)
		}
	}
	module, _ := service.Modules["billiards"].(*billiards.Module)
	if e = service.CheckConfiguration(); e != nil {
		return e
	}
	registered, e := store.Games(ctx)
	if e != nil {
		return e
	}
	for _, g := range registered {
		installed := service.Modules[g.Module]
		if g.Enabled && (installed == nil || installed.Descriptor().Version != g.ModuleVersion) {
			slog.Warn("game_module_unavailable", "mg_id", g.ID, "module", g.Module, "module_version", g.ModuleVersion)
		}
	}
	if *command == "drain-app" {
		return service.DrainApp(ctx, *appID, *actor)
	}
	server, e := platform.NewHTTP(service, c.Origins, c.MaxConnections)
	if e != nil {
		return e
	}
	server.Role = *role
	defer server.Close()
	listener, e := net.Listen("tcp", c.Listen)
	if e != nil {
		return e
	}
	defer listener.Close()
	if c.TLSCertificate != "" {
		cert, err := tls.LoadX509KeyPair(c.TLSCertificate, c.TLSKey)
		if err != nil {
			return errors.New("local server TLS unavailable")
		}
		listener = tls.NewListener(listener, &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{cert}})
	}
	server.Health = func() any {
		if workerPool == nil {
			return map[string]any{"status": "running", "service": "game-platform-server", "role": *role,
				"environment": c.Environment, "build_sha": os.Getenv("BILLIARDS_BUILD_SHA"), "release_id": c.Release.ID}
		}
		disabled := []string{}
		if _, enabled := modules["gomoku"]; !enabled {
			disabled = append(disabled, "gomoku")
		}
		return healthSnapshot(workerPool.ReleaseHealth(c.Environment, os.Getenv("BILLIARDS_BUILD_SHA"), c.ExpectedWorkers), c.Release.ID, disabled, *role, service.WatermelonSplit)
	}
	server.Ready = func(ctx context.Context) error {
		return platformReadiness(ctx, db.PingContext, func() bool { return workerPool == nil || workerPool.Stats().Healthy > 0 })
	}
	if module != nil {
		go module.RunArchive(ctx, c.ArchiveGrace, func(error) {
			logger.Emit(diaglog.Event{Event: "operation_archive_result", Level: "WARN", Outcome: "failed", ErrorCode: "archive_failed"})
		})
	}
	httpServer := &http.Server{Handler: publicHTTPHandler(server), ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 15 * time.Second, IdleTimeout: 30 * time.Second, MaxHeaderBytes: 16 * 1024}

	service.StartGameSchedulers(ctx, func(error) { fmt.Fprintln(os.Stderr, "game scheduler failed") })
	if !withoutWorker {
		go func() {
			tick := time.NewTicker(time.Second)
			defer tick.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-tick.C:
					if e := store.CleanupNonces(ctx); e != nil && ctx.Err() == nil {
						fmt.Fprintln(os.Stderr, "nonce cleanup failed")
					}
				}
			}
		}()
	}
	go func() {
		<-ctx.Done()
		server.Close()
		stop, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = httpServer.Shutdown(stop)
	}()
	if *readyFile != "" {
		b, _ := json.Marshal(map[string]any{"address": listener.Addr().String(), "pid": os.Getpid(), "release_id": c.Release.ID})
		if e = os.WriteFile(*readyFile, b, 0600); e != nil {
			return e
		}
	}
	e = httpServer.Serve(listener)
	if errors.Is(e, http.ErrServerClosed) {
		return nil
	}
	return e
}
func main() {
	if e := run(); e != nil {
		fmt.Fprintln(os.Stderr, "game platform failed:", e)
		os.Exit(1)
	}
}

func environmentOr(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
