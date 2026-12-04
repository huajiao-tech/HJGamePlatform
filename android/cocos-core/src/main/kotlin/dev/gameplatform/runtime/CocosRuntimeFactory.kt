package dev.gameplatform.runtime

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import com.cocos.lib.HJPlatformServices
import dev.gameplatform.sdk.HJGameSdk
import dev.gameplatform.sdk.SdkError
import dev.gameplatform.sdk.internal.GameRuntime
import dev.gameplatform.sdk.internal.RuntimePlatform
import org.json.JSONObject

/** Fixed-root, process-singleton Cocos engine; each session gets a fresh JS VM. */
internal class CocosRuntimeFactory : GameRuntime.Factory {
    override fun create(host: Activity, launch: String, listener: GameRuntime.Listener): GameRuntime {
        HJGameSdk.requireMainThread()
        RuntimePlatform.requireRenderer(host.applicationContext)
        check(Hub.active == null && !Hub.quarantined) { "Cocos Runtime is still releasing or quarantined" }
        return Runtime(host, JSONObject(launch), listener, Hub.surface(host.applicationContext))
    }
    companion object {
        /** Capture the owner on the engine thread; never forward a queued event to a later session. */
        @JvmStatic fun onNativeEvent(type: String, json: String) {
            val owner = Hub.active ?: return
            Hub.main.post { if (Hub.active === owner) owner.receive(type, json) }
        }
    }
    private object Hub {
        val main = Handler(Looper.getMainLooper())
        private val thread by lazy { HandlerThread("HJGame.Cocos").apply { start() } }
        val engine by lazy { Handler(thread.looper) }
        @Volatile var active: Runtime? = null
        var quarantined = false // Main only. A timeout never releases ownership.
        var initialized = false // Engine only.
        var epoch = 0L // Main only, from a verified Launcher callback.
        private var surfaceView: SurfaceView? = null
        fun surface(context: Context): SurfaceView = surfaceView ?: SurfaceView(context).also { surfaceView = it }
    }
    private class Runtime(
        host: Activity,
        private val context: JSONObject,
        private var listener: GameRuntime.Listener?,
        override val view: SurfaceView,
    ) : GameRuntime, SurfaceHolder.Callback {
        @Volatile private var host: Activity? = host
        @Volatile private var closing = false
        @Volatile private var released = false
        @Volatile private var surfaceGeneration = 0L
        @Volatile private var paused = false
        private var started = false
        private var initialized = false
        private var failed = false
        private var gameReady = false
        private var resetRequested = false
        private var loadSent = false
        private var surfaceAvailable = false
        private var epoch = 0L
        private var remaining = 15_000L
        private var watchdogStarted = 0L
        private var watchdogRunning = false
        private val deadline = Runnable { fail(SdkError(SdkError.Code.RUNTIME_TIMEOUT, "Launcher ready timed out", true)) }
        private val releaseDeadline = Runnable {
            HJPlatformServices.detach()
            // Active ownership already prevents reentry. A deadline is not a
            // native failure: a later real cleanup handshake may still release it.
            listener?.failed(SdkError(SdkError.Code.RUNTIME_TIMEOUT, "Runtime release has not completed"))
        }
        private val frame = object : Runnable {
            override fun run() {
                if (Hub.active !== this@Runtime || released) return
                try { CocosNative.frame() }
                catch (failure: Throwable) { nativeFailure(failure); return }
                if (Hub.active === this@Runtime && !released) Hub.engine.postDelayed(this, 16)
            }
        }
        override fun start() {
            HJGameSdk.requireMainThread()
            check(!started && !closing && Hub.active == null && !Hub.quarantined)
            started = true; Hub.active = this
            view.holder.addCallback(this)
            view.setOnTouchListener { _: View, event: MotionEvent ->
                if (initialized && !closing && !paused) {
                    val code = when (event.actionMasked) {
                        MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> 0
                        MotionEvent.ACTION_MOVE -> 1
                        MotionEvent.ACTION_CANCEL -> 3
                        else -> 2
                    }
                    val indexes = if (event.actionMasked == MotionEvent.ACTION_MOVE || event.actionMasked == MotionEvent.ACTION_CANCEL) 0 until event.pointerCount else event.actionIndex..event.actionIndex
                    val generation = surfaceGeneration
                    for (index in indexes) {
                        val id = event.getPointerId(index); val x = event.getX(index); val y = event.getY(index)
                        post { if (generation == surfaceGeneration) CocosNative.touch(code, id, x, y) }
                    }
                }
                true
            }
            try { HJPlatformServices.attach(host!!) }
            catch (failure: Exception) { fail(SdkError(SdkError.Code.RUNTIME_START, "Runtime platform setup failed", false, failure)); return }
            surfaceAvailable = view.holder.surface.isValid
            updateDeadline()
            val app = host!!.applicationContext
            Hub.engine.post {
                if (closing) { Hub.main.post { finishRelease() }; return@post }
                try {
                    if (!Hub.initialized) {
                        System.loadLibrary("hjgame_core")
                        System.loadLibrary("hjgame_cap_billiards")
                        System.loadLibrary("hjgame_cap_gomoku")
                        CocosNative.init(app, app.assets)
                        Hub.initialized = true
                    }
                    CocosNative.host(host)
                    CocosNative.configure(context.toString())
                    Hub.main.post initialized@{
                        if (closing) return@initialized
                        initialized = true; stopDeadline(); remaining = 15_000L
                        attachCurrentSurface(); updateDeadline()
                        Hub.engine.post(frame)
                    }
                } catch (failure: Throwable) { nativeFailure(failure) }
            }
        }
        private fun post(action: () -> Unit) {
            if (closing || !started) return
            Hub.engine.post {
                if (closing || Hub.active !== this) return@post
                try { action() } catch (failure: Throwable) { nativeFailure(failure) }
            }
        }
        private fun nativeFailure(failure: Throwable) {
            Hub.main.post {
                if (Hub.active !== this) return@post
                Hub.quarantined = true
                fail(SdkError(SdkError.Code.RUNTIME_START, "Native Runtime failed; restart is required", false, failure))
            }
        }
        private fun fail(error: SdkError) {
            if (closing || released || failed) return
            failed = true; stopDeadline(); listener?.failed(error)
        }
        private fun stopDeadline() {
            if (watchdogRunning) remaining = (remaining - (SystemClock.uptimeMillis() - watchdogStarted)).coerceAtLeast(0)
            watchdogRunning = false; Hub.main.removeCallbacks(deadline)
        }
        private fun updateDeadline() {
            if (closing || failed || gameReady || (initialized && (!surfaceAvailable || paused))) { stopDeadline(); return }
            if (!watchdogRunning) {
                watchdogRunning = true; watchdogStarted = SystemClock.uptimeMillis()
                Hub.main.postDelayed(deadline, remaining)
            }
        }
        override fun surfaceCreated(holder: SurfaceHolder) {
            if (closing) return
            surfaceAvailable = true; surfaceGeneration++
            if (initialized) attachCurrentSurface()
            updateDeadline()
        }
        private fun attachCurrentSurface() {
            if (closing || !initialized || !surfaceAvailable || !view.holder.surface.isValid) return
            val generation = surfaceGeneration
            val handle = CocosNative.acquire(view.holder.surface)
            if (handle == 0L) { fail(SdkError(SdkError.Code.RUNTIME_START, "Cannot acquire Runtime Surface", true)); return }
            Hub.engine.post {
                var transferred = false
                try {
                    if (closing || generation != surfaceGeneration) return@post
                    transferred = true
                    check(CocosNative.attach(handle) == 0) { "Native engine initialization failed" }
                    CocosNative.pause(paused)
                    Hub.main.post { if (!closing && epoch == 0L && Hub.epoch > 0L) launcherReady(Hub.epoch) }
                } catch (failure: Throwable) { nativeFailure(failure) }
                finally { if (!transferred) CocosNative.drop(handle) }
            }
        }
        override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
            if (!closing) listener?.event(JSONObject().put("type", "game-view-surface").put("available", true).toString())
            val generation = surfaceGeneration
            post { if (generation == surfaceGeneration) CocosNative.resize(width, height) }
        }
        override fun surfaceDestroyed(holder: SurfaceHolder) {
            if (!closing) listener?.event(JSONObject().put("type", "game-view-surface").put("available", false).toString())
            surfaceAvailable = false; surfaceGeneration++; updateDeadline()
            if (initialized) { CocosNative.invalidate(); post { CocosNative.detach() } }
        }
        override fun pause(paused: Boolean) {
            HJGameSdk.requireMainThread()
            if (closing || this.paused == paused) return
            this.paused = paused; updateDeadline()
            if (initialized) post { CocosNative.pause(paused) }
            if (loadSent) sendEvent(JSONObject().put("type", if (paused) "pause" else "resume").toString())
        }
        override fun sendEvent(json: String) {
            HJGameSdk.requireMainThread()
            if (closing || !loadSent) return
            val message = identified(JSONObject(json)).toString()
            post { CocosNative.dispatch(message) }
        }
        private fun identified(value: JSONObject): JSONObject = value.put("protocolVersion", 1)
            .put("gameId", context.getString("gameId")).put("sessionId", context.getString("sessionId")).put("seq", context.getLong("seq"))
        fun receive(type: String, json: String) {
            if (released || json.length > 65536) return
            val value = try { JSONObject(json) } catch (_: Exception) { return }
            if (value.optInt("protocolVersion") != 1) return
            val incomingEpoch = value.optLong("runtimeEpoch")
            if (type == "launcherReady") { launcherReady(incomingEpoch); return }
            if (epoch == 0L || incomingEpoch != epoch || value.optString("gameId") != context.getString("gameId") ||
                value.optString("sessionId") != context.getString("sessionId") || value.optLong("seq") != context.getLong("seq")) return
            if (closing) { if (type == "released") reset(); return }
            if (failed) return
            when (type) {
                "ready" -> if (!gameReady) { gameReady = true; stopDeadline(); listener?.ready() }
                "event" -> value.optJSONObject("payload")?.let { listener?.event(it.toString()) }
                "error" -> fail(SdkError(SdkError.Code.RUNTIME_START, "Dynamic game failed to start", true))
            }
        }
        private fun launcherReady(value: Long) {
            if (closing) {
                if (!resetRequested || value <= epoch || value <= Hub.epoch) return
                Hub.epoch = value
                Hub.engine.post {
                    try { CocosNative.resetComplete(); CocosNative.host(null); Hub.main.post { finishRelease() } }
                    catch (failure: Throwable) { nativeFailure(failure) }
                }
                return
            }
            if (value < 1 || value < Hub.epoch || loadSent) return
            epoch = value; Hub.epoch = value; loadSent = true
            val command = JSONObject().put("type", "load").put("context", context).toString()
            post { CocosNative.configure(context.toString()); CocosNative.dispatch(command) }
        }
        override fun release() {
            HJGameSdk.requireMainThread()
            if (closing || released) return
            closing = true; stopDeadline(); surfaceGeneration++
            view.holder.removeCallback(this); view.setOnTouchListener(null)
            host = null
            if (!started) { finishRelease(); return }
            Hub.main.postDelayed(releaseDeadline, 10_000L)
            if (Hub.quarantined) { HJPlatformServices.detach(); return }
            if (initialized) CocosNative.invalidate()
            if (!loadSent || failed) { reset(); return }
            val message = identified(JSONObject().put("type", "destroy").put("reason", "host-exit")).toString()
            Hub.engine.post {
                try { CocosNative.beginRelease(); CocosNative.dispatch(message) } catch (failure: Throwable) { nativeFailure(failure) }
            }
        }
        private fun reset() {
            if (resetRequested) return
            resetRequested = true
            Hub.engine.post {
                try {
                    if (!Hub.initialized || !CocosNative.reset()) {
                        if (Hub.initialized) CocosNative.host(null)
                        Hub.main.post { finishRelease() }
                    } else { Hub.engine.removeCallbacks(frame); Hub.engine.post(frame) }
                } catch (failure: Throwable) { nativeFailure(failure) }
            }
        }
        private fun finishRelease() {
            if (released || Hub.quarantined) return
            released = true; host = null
            Hub.main.removeCallbacks(releaseDeadline); Hub.main.removeCallbacks(deadline)
            if (started) {
                HJPlatformServices.detach(); Hub.engine.removeCallbacks(frame)
                if (Hub.active === this) Hub.active = null
            }
            val completion = listener; listener = null; completion?.released()
        }
    }
}
