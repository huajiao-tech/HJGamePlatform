package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"example.com/game-platform-demo/internal/demo"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	cfg, key, err := demo.LoadConfig()
	if err != nil {
		slog.Error("configuration_failed", "error", err)
		os.Exit(1)
	}
	files, err := demo.NewFiles(cfg.WebRoot, cfg.PlatformOrigin)
	if err != nil {
		slog.Error("web_integrity_failed", "error", err)
		os.Exit(1)
	}
	h := demo.NewHandler(cfg, key, files)
	server := &http.Server{Addr: cfg.Listen, Handler: h, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 * 1024}
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	go h.RunCleanup(ctx)
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServe() }()
	slog.Info("demo_started", "build_sha", cfg.BuildSHA, "boot_id", h.Store.BootID, "app_id", cfg.AppID, "environment", cfg.Environment)
	select {
	case err = <-done:
		if !errors.Is(err, http.ErrServerClosed) {
			slog.Error("http_failed", "error", err)
			os.Exit(1)
		}
		return
	case <-ctx.Done():
	}
	shutdownStarted := time.Now()
	slog.Info("demo_shutdown_started", "build_sha", cfg.BuildSHA, "boot_id", h.Store.BootID)
	closeContext, closeCancel := context.WithTimeout(context.Background(), 20*time.Second)
	h.Shutdown(closeContext)
	closeBudgetExhausted := closeContext.Err() != nil
	closeCancel()
	httpContext, httpCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer httpCancel()
	if err = server.Shutdown(httpContext); err != nil {
		slog.Error("http_shutdown_failed", "error", err)
	}
	slog.Info("demo_shutdown_finished", "boot_id", h.Store.BootID, "elapsed_ms", time.Since(shutdownStarted).Milliseconds(), "close_budget_exhausted", closeBudgetExhausted)
}
