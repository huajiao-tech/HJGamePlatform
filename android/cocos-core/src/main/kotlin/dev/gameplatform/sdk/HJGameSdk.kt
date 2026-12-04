package dev.gameplatform.sdk

import android.app.Activity
import android.app.Application
import android.os.Looper
import dev.gameplatform.sdk.core.BuildConfig
import dev.gameplatform.sdk.internal.GameSessionImpl

class HJGameSdk private constructor() {
    companion object {
        private class ProcessConfig(val application: Application, val config: SdkConfig)
        private var process: ProcessConfig? = null
        // An identity only: process ownership must not keep a destroyed Activity/View alive.
        private var owner: Any? = null
        private var maintenance = false
        private var cleanupCallbacks: MutableList<LocalDevelopmentCleanupResult.Completion>? = null

        /** Closes USB mode without starting Core or changing the current game. */
        @JvmStatic @Synchronized fun clearLocalDevelopmentCache(context: android.content.Context,
            completion: LocalDevelopmentCleanupResult.Completion) {
            requireMainThread()
            cleanupCallbacks?.let { it.add(completion); return }
            val app = context.applicationContext
            val present = try { dev.gameplatform.sdk.internal.PlatformLocalDelivery.hasCleanupData(app) }
            catch (_: Exception) { completion.complete(LocalDevelopmentCleanupResult("failed", "mode_write_failed")); return }
            if (!present) {
                completion.complete(LocalDevelopmentCleanupResult("cleared")); return
            }
            cleanupCallbacks = mutableListOf(completion)
            maintenance = true
            val busy = owner != null
            Thread({
                val result = try { dev.gameplatform.sdk.internal.PlatformLocalDelivery.clear(app, busy) }
                catch (_: Exception) { LocalDevelopmentCleanupResult("failed", "mode_write_failed") }
                android.os.Handler(Looper.getMainLooper()).post {
                    val callbacks = cleanupCallbacks.orEmpty().toList()
                    cleanupCallbacks = null; maintenance = false
                    callbacks.forEach { it.complete(result) }
                }
            }, "hjgame-usb-cleanup").apply { isDaemon = true }.start()
        }

        /** Enable once from the Debug host startup branch, before SDK initialization. */
        @JvmStatic @Synchronized fun enableLocalDevelopment(context: android.content.Context) {
            requireMainThread(); check(process == null) { "Enable USB before SDK initialization" }
            dev.gameplatform.sdk.internal.PlatformLocalDelivery.enable(context.applicationContext)
        }
        @JvmStatic fun runtimeInfoJSON(): String = org.json.JSONObject().put("platform", "android")
            .put("sdkVersion", BuildConfig.SDK_VERSION).toString()
        @JvmStatic fun sdkVersion(): String = BuildConfig.SDK_VERSION
        @JvmStatic fun requireMainThread() {
            if (Looper.myLooper() != Looper.getMainLooper()) throw SdkError(SdkError.Code.WRONG_THREAD, "Game session API requires the main thread")
        }
        @JvmStatic @Synchronized fun initialize(application: Application, config: SdkConfig) {
            requireMainThread()
            process?.let {
                if (it.application === application && it.config === config) return
                throw SdkError(SdkError.Code.ALREADY_INITIALIZED, "HJGameSDK is already initialized")
            }
            process = ProcessConfig(application, config)
        }
        /** Called by the platform client after the host's privacy/identity gate. */
        @JvmStatic @Synchronized fun ensureInitialized(application: Application) {
            requireMainThread()
            if (process == null) initialize(application, SdkConfig.Builder().build())
            else require(process!!.application === application)
        }
        @JvmStatic @Synchronized fun createSession(host: Activity, request: GameRequest, listener: SessionListener): GameSession {
            requireMainThread()
            val initialized = process ?: throw SdkError(SdkError.Code.NOT_INITIALIZED, "Initialize HJGameSDK first")
            if (owner != null || maintenance) throw SdkError(SdkError.Code.SESSION_BUSY, "Previous game session or USB maintenance has not completed")
            require(host.application === initialized.application && !host.isDestroyed) { "Invalid game host Activity" }
            val identity = Any()
            owner = identity
            return try {
                GameSessionImpl(initialized.application, host, request, listener, initialized.config,
                    onReleased = { release(identity) })
            } catch (failure: Throwable) { owner = null; throw failure }
        }
        @Synchronized private fun release(identity: Any) { if (owner === identity) owner = null }
    }
}
