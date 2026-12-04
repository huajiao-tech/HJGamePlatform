package dev.billiards.sdk;

import android.app.Activity;
import android.os.Build;
import android.os.Looper;
import java.net.URI;
import java.util.Objects;

/** Android-first API foundation. Cocos View adapter is an explicit M1 dependency. */
public final class BilliardsSdk {
    /** Receives one UTF-8 OperationLogEventV1 JSON object per call, always on the main thread. */
    @FunctionalInterface
    public interface OperationLogSink {
        void write(String line);
    }
    public static final class Config {
        public final URI serverUrl;
        public final boolean soundEnabled;
        public final OperationLogSink operationLogSink;
        /** Defaults to audible effects; the in-game menu can mute them. */
        public Config(URI serverUrl) { this(serverUrl, true, null); }
        public Config(URI serverUrl, boolean soundEnabled) {
            this(serverUrl, soundEnabled, null);
        }
        public Config(URI serverUrl, OperationLogSink operationLogSink) {
            this(serverUrl, true, operationLogSink);
        }
        public Config(URI serverUrl, boolean soundEnabled, OperationLogSink operationLogSink) {
            this.serverUrl = Objects.requireNonNull(serverUrl);
            if (!("ws".equals(serverUrl.getScheme()) || "wss".equals(serverUrl.getScheme()))
                    || serverUrl.getHost() == null || serverUrl.getUserInfo() != null) {
                throw new IllegalArgumentException("Expected ws/wss server URL without credentials");
            }
            this.soundEnabled = soundEnabled;
            this.operationLogSink = operationLogSink;
        }
    }
    private static Config config;
    // Reserve exclusivity without statically retaining an Activity or View.
    private static Object activeToken;
    private BilliardsSdk() {}

    static void requireMainThread() {
        if (Looper.myLooper() != Looper.getMainLooper())
            throw new SdkException(SdkException.Code.WRONG_THREAD, "Call SDK APIs on the host main thread");
    }
    public static void initialize(Config options) {
        requireMainThread();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q)
            throw new SdkException(SdkException.Code.FEATURE_UNAVAILABLE, "Billiards requires Android API 29 or later");
        if (config != null) throw new SdkException(SdkException.Code.ALREADY_INITIALIZED, "Release before reinitializing");
        config = Objects.requireNonNull(options);
    }
    public static GameSession createSession(Activity host, GameSession.Listener listener) {
        requireMainThread();
        if (config == null) throw new SdkException(SdkException.Code.NOT_INITIALIZED, "Initialize first");
        if (activeToken != null) throw new SdkException(SdkException.Code.SESSION_BUSY, "Only one active game view is supported");
        Objects.requireNonNull(host);
        if (host.isFinishing() || host.isDestroyed()) throw new IllegalArgumentException("Host is already destroyed");
        Object token = new Object();
        GameSession session = new GameSession(host, Objects.requireNonNull(listener), config.soundEnabled,
                token, config.serverUrl, config.operationLogSink);
        activeToken = token;
        return session;
    }
    static void releaseSession(Object token) { if (activeToken == token) activeToken = null; }
    public static void release() {
        requireMainThread();
        if (activeToken != null) throw new SdkException(SdkException.Code.SESSION_BUSY, "Destroy the active session first");
        config = null;
    }
}
