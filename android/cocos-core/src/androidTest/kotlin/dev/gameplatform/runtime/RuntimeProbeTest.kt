package dev.gameplatform.runtime

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.gameplatform.sdk.SdkError
import dev.gameplatform.sdk.internal.GameRuntime
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Instrumentation APK only. This local fixture is NOT the network-download acceptance demo. */
class RuntimeProbeActivity : Activity() {
    lateinit var container: FrameLayout
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        container = FrameLayout(this)
        setContentView(container)
    }
}

@RunWith(AndroidJUnit4::class)
class RuntimeProbeTest {
    private fun awaitEngineQueue() {
        val hubType = CocosRuntimeFactory::class.java.declaredClasses.single { it.simpleName == "Hub" }
        val hub = hubType.getDeclaredField("INSTANCE").apply { isAccessible = true }.get(null)
        val owner = hubType.getDeclaredMethod("getEngine").apply { isAccessible = true }.invoke(hub) as Handler
        val processed = CountDownLatch(1)
        owner.post { processed.countDown() }
        assertTrue("Native pause was not processed", processed.await(5, TimeUnit.SECONDS))
    }

    @Test fun twentyRealEngineResetsWithOneSurface() {
        val instrument = InstrumentationRegistry.getInstrumentation()
        val app = instrument.context
        // Match the actual PackageStore's private Runtime root. Cocos treats other
        // absolute paths as bundled asset names, not external native Bundles.
        val root = File(app.filesDir.canonicalFile, "hjgame-runtime/runtime-probe-${UUID.randomUUID()}")
        fun copy(source: String, target: File) {
            val children = app.assets.list(source)!!
            if (children.isEmpty()) {
                target.parentFile!!.mkdirs()
                app.assets.open(source).use { input -> target.outputStream().use { input.copyTo(it) } }
            } else { target.mkdirs(); for (name in children) copy("$source/$name", File(target, name)) }
        }
        copy("runtime-fixture", root)
        val intent = Intent(app, RuntimeProbeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ActivityScenario.launch<RuntimeProbeActivity>(intent).use { activity ->
            var firstView: android.view.View? = null
            repeat(20) { cycle ->
                val ready = CountDownLatch(1)
                val released = CountDownLatch(1)
                val failure = AtomicReference<SdkError?>()
                lateinit var runtime: GameRuntime
                val launch = JSONObject().put("protocolVersion", 1).put("gameId", "core-smoke").put("launchId", "probe-$cycle")
                    .put("sessionId", "session-$cycle").put("seq", cycle + 1).put("version", "1.0.0")
                    .put("bundleRoot", root.path).put("bundleName", "core-smoke").put("entryScene", "Smoke")
                    .put("capabilities", JSONArray(listOf("cocos.lifecycle"))).put("capabilityOptions", JSONObject())
                    .put("platform", JSONObject().put("soundEnabled", true).put("volume", 1.0))
                activity.onActivity { host ->
                    runtime = CocosRuntimeFactory().create(host, launch.toString(), object : GameRuntime.Listener {
                        override fun ready() { ready.countDown() }
                        override fun event(json: String) {}
                        override fun failed(error: SdkError) { failure.set(error); ready.countDown(); released.countDown() }
                        override fun released() { released.countDown() }
                    })
                    if (firstView == null) firstView = runtime.view else assertSame(firstView, runtime.view)
                    host.container.addView(runtime.view, FrameLayout.LayoutParams(-1, -1))
                    runtime.start()
                }
                assertTrue("ready timeout at $cycle", ready.await(20, TimeUnit.SECONDS))
                assertNull("ready error at $cycle", failure.get())
                if (cycle % 2 == 1) {
                    activity.onActivity { runtime.pause(true) }
                    // Wait for the Native pause to take effect. Releasing in the same
                    // UI callback drops the queued pause and misses the paused-game case.
                    awaitEngineQueue()
                }
                if (cycle % 4 >= 2) {
                    activity.onActivity { host -> host.container.removeView(runtime.view) }
                    instrument.waitForIdleSync()
                    awaitEngineQueue()
                }
                activity.onActivity { host ->
                    runtime.release(); host.container.removeView(runtime.view)
                }
                assertTrue("released timeout at $cycle", released.await(12, TimeUnit.SECONDS))
                assertNull("released error at $cycle", failure.get())
                android.util.Log.i("HJGame.Probe", "cycle=$cycle ready/released verified")
            }
        }
    }
}
