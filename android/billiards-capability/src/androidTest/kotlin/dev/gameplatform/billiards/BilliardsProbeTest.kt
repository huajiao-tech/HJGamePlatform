package dev.gameplatform.billiards

import android.app.Activity
import android.app.Application
import android.content.Intent
import android.os.Bundle
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.gameplatform.sdk.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.URI
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class BilliardsProbeActivity : Activity() {
    lateinit var container: FrameLayout
    override fun onCreate(state: Bundle?) { super.onCreate(state); container = FrameLayout(this); setContentView(container) }
}

/** Test-only local transport. Proves real signed installation + actual mainline
 * game/physics/audio/cleanup, NOT CDN, room credentials or network acceptance. */
@RunWith(AndroidJUnit4::class)
class BilliardsProbeTest {
    @Test fun verifiedBilliardsBundleReentersWithNativeCapability() {
        val instrument = InstrumentationRegistry.getInstrumentation()
        val app = instrument.context.applicationContext as Application
        val assets = instrument.context.assets
        val archive = File(app.cacheDir, "billiards-probe-${UUID.randomUUID()}.zip")
        assets.open("billiards-probe.zip").use { input -> archive.outputStream().use { input.copyTo(it) } }
        val envelope = assets.open("billiards-probe.catalog.json").use { it.readBytes() }
        val downloads = AtomicInteger()
        val config = SdkConfig.Builder()
            .catalogProvider { _, _ -> envelope }.packageTransport { _, _, target, progress ->
                downloads.incrementAndGet(); archive.inputStream().use { input -> target.outputStream().use { input.copyTo(it) } }
                progress.onBytes(archive.length(), archive.length())
            }.build()
        instrument.runOnMainSync { HJGameSdk.initialize(app, config) }
        val intent = Intent(app, BilliardsProbeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ActivityScenario.launch<BilliardsProbeActivity>(intent).use { activity ->
            repeat(3) { cycle ->
                val ready = CountDownLatch(1); val released = CountDownLatch(1); val error = AtomicReference<SdkError?>()
                lateinit var session: GameSession
                activity.onActivity { host ->
                    session = dev.gameplatform.sdk.internal.PlatformSessions.create(host, "billiards", "probe-$cycle",
                        dev.gameplatform.sdk.internal.ResolvedContent(URI("https://example.invalid/catalog"), null), object : SessionListener {
                        override fun onReady(gameId: String, gameVersion: String) { assertEquals("1.0.0", gameVersion); ready.countDown() }
                        override fun onError(failure: SdkError) { error.set(failure); ready.countDown() }
                    })
                    host.container.addView(session.getView(), FrameLayout.LayoutParams(-1, -1)); session.load()
                }
                assertTrue("ready timeout $cycle", ready.await(45, TimeUnit.SECONDS)); assertNull(error.get())
                activity.onActivity { host ->
                    if (cycle % 2 == 1) session.pause()
                    session.destroy { released.countDown() }; host.container.removeAllViews()
                }
                assertTrue("release timeout $cycle", released.await(12, TimeUnit.SECONDS)); assertNull(error.get())
                android.util.Log.i("HJGame.BilliardsProbe", "cycle=$cycle ready/released verified")
            }
        }
        assertEquals("Reentry should use the fully verified installed package", 1, downloads.get())
        archive.delete()
    }
}
