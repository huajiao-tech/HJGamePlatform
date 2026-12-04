package main

import (
	"billiards.local/server/internal/watermelon/game"
	"billiards.local/server/internal/watermelon/httpapi"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"github.com/go-sql-driver/mysql"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

type Config struct {
	Listen         string   `json:"listen"`
	DSN            string   `json:"dsn"`
	Key            string   `json:"signingKey"`
	Origins        []string `json:"origins"`
	MaxConnections int      `json:"maxConnections"`
}

func run() error {
	file := flag.String("config", "", "0600 local configuration file")
	bootstrap := flag.Bool("bootstrap", false, "initialize a new empty watermelon_local/test database only")
	flag.Parse()
	info, err := os.Stat(*file)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		return fmt.Errorf("configuration requires a private 0600 file")
	}
	b, err := os.ReadFile(*file)
	if err != nil {
		return fmt.Errorf("configuration unreadable")
	}
	var c Config
	decoder := json.NewDecoder(strings.NewReader(string(b)))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&c) != nil {
		return fmt.Errorf("invalid configuration")
	}
	host, _, err := net.SplitHostPort(c.Listen)
	ip := net.ParseIP(host)
	if err != nil || ip == nil || !ip.IsLoopback() {
		return fmt.Errorf("development identities require a literal loopback listener; public deployment is disabled")
	}
	key, err := base64.StdEncoding.DecodeString(c.Key)
	if err != nil || len(key) < 32 {
		return fmt.Errorf("invalid signing key")
	}
	dbConfig, err := mysql.ParseDSN(c.DSN)
	if err != nil || !game.LocalDatabase(dbConfig.DBName) {
		return fmt.Errorf("dedicated watermelon_local/test database required")
	}
	if *bootstrap {
		host, _, e := net.SplitHostPort(dbConfig.Addr)
		ip := net.ParseIP(host)
		if dbConfig.Net != "tcp" || e != nil || ip == nil || !ip.IsLoopback() {
			return fmt.Errorf("bootstrap requires an explicit loopback MySQL address")
		}
	}
	dbConfig.Timeout = 3 * time.Second
	dbConfig.ReadTimeout = 5 * time.Second
	dbConfig.WriteTimeout = 5 * time.Second
	connector, err := mysql.NewConnector(dbConfig)
	if err != nil {
		return fmt.Errorf("database configuration invalid")
	}
	db := sql.OpenDB(connector)
	defer db.Close()
	db.SetMaxOpenConns(8)
	db.SetMaxIdleConns(4)
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	startup, stop := context.WithTimeout(ctx, 15*time.Second)
	defer stop()
	if err = db.PingContext(startup); err != nil {
		return fmt.Errorf("database unavailable")
	}
	if *bootstrap {
		err = game.BootstrapClient(startup, db)
	} else {
		err = game.CheckClientSchema(startup, db)
	}
	if err != nil {
		return err
	}
	service := game.NewClientSimulation(&game.SQLStore{DB: db})
	api := &httpapi.Server{Game: service, Signer: httpapi.Signer{Key: key}, Origins: c.Origins,
		Ready: db.PingContext, MaxConnections: c.MaxConnections}
	server := &http.Server{Addr: c.Listen, Handler: api.Handler(), ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 16384}
	listener, err := net.Listen("tcp", c.Listen)
	if err != nil {
		return fmt.Errorf("listener unavailable")
	}
	go func() {
		service.Run(ctx, func(error) {
			slog.Error("scheduler_failed", "service", "watermelon", "code", "database_unavailable")
		})
	}()
	go func() {
		<-ctx.Done()
		closeCtx, done := context.WithTimeout(context.Background(), 5*time.Second)
		defer done()
		_ = server.Shutdown(closeCtx)
	}()
	slog.Info("service_start", "service", "watermelon", "address", listener.Addr().String(), "coreId", game.ClientCoreID, "developmentOnly", true)
	if err = server.Serve(listener); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}
func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	if err := run(); err != nil {
		slog.Error("service_failed", "service", "watermelon", "error", err.Error())
		os.Exit(1)
	}
}
