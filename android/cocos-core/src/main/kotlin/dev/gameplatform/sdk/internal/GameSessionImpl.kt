package dev.gameplatform.sdk.internal

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import dev.gameplatform.sdk.*
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ExecutorService

/** Main owns lifecycle/UI; a session-owned serial scope owns all blocking delivery and lease I/O. */
internal class GameSessionImpl(
    private val application: Application,
    host: Activity,
    private val request: GameRequest,
    listener: SessionListener,
    private val config: SdkConfig,
    private val runtimeFactory: GameRuntime.Factory = RuntimeBinding,
    private val onReleased: () -> Unit,
    private val deliveryFactory: (() -> DeliveryEngine)? = null,
) : GameSession {
    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor { task -> Thread(task, "HJGameDelivery").apply { isDaemon = true } }
    private val cancellations = Executors.newSingleThreadExecutor { task -> Thread(task, "HJGameCancel").apply { isDaemon = true } }
    private var host: Activity? = host
    private var listener: SessionListener? = listener
    private var container: FrameLayout? = FrameLayout(host)
    private var loading: LoadingViewFactory.Controller? = (config.loadingViewFactory ?: DefaultLoadingViewFactory()).create(host)
    private var destroyed = false
    private var released = false
    private var started = false
    private var retryable = false
    private var paused = false
    private var hostPaused = false
    private var jobs = 0
    private var sequence = 0
    private var token: OperationToken? = null
    private var engine: DeliveryEngine? = null // I/O scope only after lazy construction.
    private var runtime: GameRuntime? = null
    private var runtimeIdentity: Any? = null
    private var runtimeToken: OperationToken? = null
    private var selected: DeliveryEngine.Prepared? = null
    private var infoView: RuntimeInfoView? = null
    private var infoEnvironment: String = ""
    private var runtimeReady = false
    private var closingRuntime = false
    private var afterRuntimeRelease: (() -> Unit)? = null
    private val releaseCallbacks = arrayListOf<Runnable>()
    private var options = JSONObject()
    private val earlyEvents = arrayListOf<String>()
    private var startupEventsDrained: Runnable? = null
    fun observeStartupEventsDrained(observer: Runnable) {
        alive(); check(!started) { "Observe startup before loading" }
        startupEventsDrained = observer
    }
    fun setLoadingSafeInsets(left: Int, top: Int, right: Int, bottom: Int) {
        HJGameSdk.requireMainThread()
        if (!destroyed) loading?.getView()?.setPadding(left, top, right, bottom)
    }
    private val sessionId = UUID.randomUUID().toString()

    private val lifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityDestroyed(activity: Activity) { if (activity === this@GameSessionImpl.host) destroy() }
        override fun onActivityPaused(activity: Activity) { if (activity === this@GameSessionImpl.host && !destroyed) { hostPaused = true; applyPause() } }
        override fun onActivityResumed(activity: Activity) { if (activity === this@GameSessionImpl.host && !destroyed) { hostPaused = false; applyPause() } }
        override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
        override fun onActivityStarted(activity: Activity) = Unit
        override fun onActivityStopped(activity: Activity) = Unit
        override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    }

    init {
        HJGameSdk.requireMainThread()
        container!!.addView(loading!!.getView(), FrameLayout.LayoutParams(-1, -1))
        application.registerActivityLifecycleCallbacks(lifecycle)
    }

    fun runtimeInfoJSON(): String = infoSnapshot().toString()
    private fun infoSnapshot(): JSONObject {
        val prepared = selected
        val value = JSONObject().put("platform", "android").put("sdkVersion", HJGameSdk.sdkVersion())
            .put("gameId", request.gameId).put("manifestReady", prepared != null).put("source", prepared?.source ?: "preparing")
            .put("cacheHit", prepared?.cacheHit ?: false).put("usbMiss", prepared?.usbMiss ?: false)
            .put("usbPath", PlatformLocalDelivery.packagePath(request.gameId))
            .put("minSdkVersion", prepared?.installed?.manifest?.minSdkVersion ?: JSONObject.NULL)
        prepared?.let {
            value.put("resourceVersion", it.installed.manifest.version).put("sha256", it.installed.selection.artifact.sha256)
                .put("archivePath", File(it.installed.directory, "archive.zip").path)
                .put("bundlePath", File(it.installed.content, "bundle").path)
        }
        return value
    }
    fun setRuntimeInfoVisible(visible: Boolean, environment: String) {
        alive(); infoEnvironment = environment
        if (!visible) { infoView?.let { container?.removeView(it) }; infoView = null; return }
        if (infoView == null) {
            infoView = RuntimeInfoView(host!!)
            container?.addView(infoView, FrameLayout.LayoutParams(-1, -2, android.view.Gravity.TOP))
        }
        infoView?.render(infoSnapshot(), environment, "checking"); infoView?.bringToFront()
    }
    override fun getView(): View { alive(); return container!! }
    override fun configurePlatform(optionsJson: String) {
        alive(); check(!started) { "Configure capabilities before loading" }
        options = jsonObject(optionsJson)
    }
    override fun sendPlatformEvent(event: String, payloadJson: String) {
        alive()
        require(event.matches(Regex("[a-z0-9_.-]{1,64}")))
        check(runtimeReady && !closingRuntime) { "Game is not ready" }
        val payload = jsonObject(payloadJson)
        runtime!!.sendEvent(JSONObject().put("type", "platform").put("event", event).put("payload", payload).toString())
    }

    override fun load() {
        alive()
        if (started && !retryable || jobs != 0 || runtime != null) return
        started = true; retryable = false
        val attempt = OperationToken().also { token = it }
        val generation = ++sequence
        publish(generation, ContentState.CHECKING)
        if (!valid(generation)) return
        work({
            attempt.check()
            val delivery = engine ?: (deliveryFactory?.invoke() ?: run {
                RuntimePlatform.requireRenderer(application) // Before any cache path or Native factory access.
                val parent = File(application.filesDir.canonicalFile, "hjgame-runtime")
                if (!parent.exists() && !parent.mkdir()) throw ContentDisk.storage("Cannot create private content directory")
                val disk = ContentDisk(File(parent, "hjgame"))
                val source = requireNotNull(request.contentSource)
                val catalogs = if (source.resource == null) CatalogRepository(disk, config.trustedCatalogKeys, source.channel) else null
                DeliveryEngine(config, catalogs, PackageStore(disk, catalogs, config.cacheQuotaBytes))
            }).also { engine = it }
            delivery.prepare(request, attempt) { state, done, total -> main.post { if (valid(generation)) publish(generation, state, done, total) } }
        }) { result ->
            result.fold(onSuccess = { prepared ->
                if (valid(generation)) launch(generation, prepared) else discard(prepared)
            }, onFailure = { if (valid(generation)) fail(generation, sdkError(it)) })
        }
    }

    private fun launch(generation: Int, prepared: DeliveryEngine.Prepared) {
        selected = prepared
        val manifest = prepared.installed.manifest
        publish(generation, ContentState.LAUNCHING)
        if (!valid(generation)) { discardSelected(); return }
        val command = JSONObject().put("protocolVersion", 1).put("gameId", request.gameId).put("launchId", request.launchId)
            .put("sessionId", sessionId).put("seq", generation).put("version", manifest.version)
            .put("bundleRoot", File(prepared.installed.content, "bundle").path).put("bundleName", manifest.bundle)
            .put("entryScene", manifest.scene).put("sdkVersion", dev.gameplatform.sdk.HJGameSdk.sdkVersion()).put("platform", options).toString()
        runtimeReady = false; earlyEvents.clear()
        val binding = Any()
        val launchToken = OperationToken()
        token!!.onCancel(Runnable { launchToken.cancel() })
        runtimeToken = launchToken
        fun currentRuntime() = valid(generation) && runtimeIdentity === binding
        var readyReceived = false
        try {
            val handle = runtimeFactory.create(host!!, command, object : GameRuntime.Listener {
                override fun ready() {
                    HJGameSdk.requireMainThread()
                    if (!currentRuntime() || closingRuntime || readyReceived) return
                    readyReceived = true
                    work({ engine!!.markReady(prepared, launchToken); Unit }) { result ->
                        if (!currentRuntime() || closingRuntime) return@work
                        result.fold(onSuccess = {
                            runtimeReady = true
                            publish(generation, ContentState.READY)
                            if (valid(generation)) notifyHost { listener?.onReady(request.gameId, manifest.version) }
                            val events = earlyEvents.toList(); earlyEvents.clear()
                            for (event in events) if (valid(generation)) notifyHost { listener?.onEvent(event) }
                            if (currentRuntime() && !closingRuntime) notifyHost { startupEventsDrained?.run() }
                        }, onFailure = { failed(sdkError(it)) })
                    }
                }
                override fun event(json: String) {
                    HJGameSdk.requireMainThread()
                    if (!currentRuntime() || closingRuntime) return
                    if (runtimeReady) notifyHost { listener?.onEvent(json) }
                    else if (earlyEvents.size < 64 && json.length <= 64 * 1024) earlyEvents.add(json)
                    else failed(SdkError(SdkError.Code.RUNTIME_START, "Runtime emitted too many events before ready"))
                }
                override fun failed(error: SdkError) {
                    HJGameSdk.requireMainThread()
                    if (!currentRuntime() || closingRuntime) return
                    val recover = !runtimeReady && prepared.originalFailure == null
                    closeRuntime {
                        if (!valid(generation)) return@closeRuntime
                        if (recover) recoverRuntime(generation, error, prepared.installed.selection.artifact.sha256)
                        else fail(generation, prepared.originalFailure ?: error)
                    }
                }
                override fun released() {
                    HJGameSdk.requireMainThread()
                    if (!closingRuntime || runtimeIdentity !== binding) return // Not Native cleanup for this handle.
                    runtime?.view?.let { (it.parent as? ViewGroup)?.removeView(it) }
                    runtime = null; runtimeIdentity = null; runtimeToken = null; closingRuntime = false; runtimeReady = false
                    val continuation = afterRuntimeRelease; afterRuntimeRelease = null
                    discardSelected { if (!destroyed) continuation?.invoke(); maybeRelease() }
                }
            })
            runtime = handle
            runtimeIdentity = binding
            container!!.addView(handle.view, 0, FrameLayout.LayoutParams(-1, -1))
            handle.pause(paused || hostPaused)
            handle.start()
        } catch (failure: Exception) {
            val error = sdkError(failure, SdkError.Code.RUNTIME_START)
            launchToken.cancel()
            val next = {
                if (valid(generation)) {
                    if (prepared.originalFailure == null) recoverRuntime(generation, error, prepared.installed.selection.artifact.sha256)
                    else fail(generation, prepared.originalFailure)
                }
            }
            if (runtime != null) closeRuntime(next) else discardSelected(next)
        }
    }

    private fun recoverRuntime(generation: Int, original: SdkError, hash: String) {
        if (!valid(generation)) return
        work({ engine!!.fallback(request.gameId, token!!, original, hash) }) { result ->
            result.fold(onSuccess = { if (valid(generation)) launch(generation, it) else discard(it) },
                onFailure = { if (valid(generation)) fail(generation, sdkError(it)) })
        }
    }

    private fun closeRuntime(continuation: (() -> Unit)? = null) {
        if (closingRuntime) return
        runtimeToken?.cancel()
        afterRuntimeRelease = continuation
        val handle = runtime
        if (handle == null) { afterRuntimeRelease = null; discardSelected { continuation?.invoke(); maybeRelease() }; return }
        closingRuntime = true
        try { handle.release() } catch (_: Exception) {
            // Quarantine: a thrown cleanup is not evidence of release. Keep the global session busy.
            android.util.Log.e("HJGameSDK", "Runtime cleanup failed; ownership remains quarantined")
        }
    }

    private fun discardSelected(then: () -> Unit = {}) {
        val value = selected; selected = null
        if (value == null) then() else discard(value, then)
    }
    private fun discard(value: DeliveryEngine.Prepared, then: () -> Unit = {}) {
        work({ value.installed.close() }) { result ->
            if (result.isFailure) android.util.Log.w("HJGameSDK", "Package lease cleanup failed")
            then()
        }
    }

    private fun <T> work(action: () -> T, executor: ExecutorService = io, completed: (Result<T>) -> Unit) {
        jobs++
        executor.execute {
            val result = runCatching(action)
            main.post {
                jobs--
                try { completed(result) } finally { maybeRelease() }
            }
        }
    }

    private fun publish(generation: Int, state: ContentState, done: Long = 0, total: Long = 0, error: SdkError? = null) {
        if (!valid(generation)) return
        infoView?.render(infoSnapshot(), infoEnvironment, state.name + (error?.let { " [${it.code.name}]" } ?: "")); infoView?.bringToFront()
        notifyHost { loading?.render(state, done, total, error, if (state == ContentState.RETRYABLE_ERROR) Runnable { if (!destroyed) load() } else null) }
        if (!valid(generation)) return
        notifyHost { config.telemetrySink.record("hjgame.content.state", mapOf("gameId" to request.gameId, "state" to state.name)) }
        if (valid(generation)) notifyHost { listener?.onStateChanged(state, done, total) }
    }
    private fun fail(generation: Int, error: SdkError) {
        if (!valid(generation) || error.code == SdkError.Code.CANCELLED) return
        retryable = error.isRetryable
        publish(generation, if (retryable) ContentState.RETRYABLE_ERROR else ContentState.TERMINAL_ERROR, error = error)
        if (valid(generation)) notifyHost { listener?.onError(error) }
    }
    private fun valid(generation: Int) = !destroyed && generation == sequence && token?.isCancelled() != true
    private fun alive() { HJGameSdk.requireMainThread(); if (destroyed) throw SdkError(SdkError.Code.SESSION_DESTROYED, "Game session is destroyed") }
    private fun notifyHost(action: () -> Unit) { try { action() } catch (_: Exception) { android.util.Log.w("HJGameSDK", "Host callback failed") } }
    private fun jsonObject(value: String): JSONObject {
        require(value.toByteArray().size <= 8192) { "Capability payload is too large" }
        ContentJson.read(value.toByteArray(), SdkError.Code.PACKAGE_FORMAT, 8192)
        return JSONObject(value)
    }
    private fun sdkError(failure: Throwable, code: SdkError.Code = SdkError.Code.STORAGE): SdkError =
        failure as? SdkError ?: SdkError(code, "Game operation failed", true, failure)

    private fun applyPause() { runtime?.pause(paused || hostPaused) }
    override fun pause() { alive(); paused = true; applyPause() }
    override fun resume() { alive(); paused = false; applyPause() }
    override fun destroy() = destroy(null)
    override fun destroy(onReleased: Runnable?) {
        HJGameSdk.requireMainThread()
        if (onReleased != null) { if (released) { notifyHost { onReleased.run() }; return }; releaseCallbacks.add(onReleased) }
        if (destroyed) return
        destroyed = true; sequence++; listener = null; startupEventsDrained = null
        token?.cancel { hooks -> work({ hooks.run() }, cancellations) { if (it.isFailure) android.util.Log.w("HJGameSDK", "Cancellation dispatch failed") } }
        application.unregisterActivityLifecycleCallbacks(lifecycle)
        earlyEvents.clear(); options = JSONObject()
        infoView?.text = ""; infoView = null; infoEnvironment = ""
        val view = container; container = null; loading = null; host = null
        (view?.parent as? ViewGroup)?.removeView(view)
        closeRuntime()
        view?.removeAllViews()
        maybeRelease()
    }
    private fun maybeRelease() {
        if (!destroyed || released || jobs != 0 || runtime != null || selected != null) return
        released = true
        io.shutdown()
        cancellations.shutdown()
        onReleased()
        val callbacks = releaseCallbacks.toList(); releaseCallbacks.clear()
        callbacks.forEach { notifyHost { it.run() } }
    }
}
