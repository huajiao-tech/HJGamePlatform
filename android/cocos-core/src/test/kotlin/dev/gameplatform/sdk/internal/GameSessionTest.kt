package dev.gameplatform.sdk.internal

import android.app.Activity
import android.app.Application
import android.os.Looper
import android.view.View
import dev.gameplatform.sdk.*
import org.junit.Assert.*
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode
import java.io.File
import java.net.URI
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
@LooperMode(LooperMode.Mode.PAUSED)
class GameSessionTest {
    @get:Rule val temporary = TemporaryFolder()
    private val activityController = Robolectric.buildActivity(Activity::class.java).create().start().resume()
    private val activity = activityController.get()
    private val application = activity.application as Application
    private val signer = CatalogTestSigner(embedded = true)
    private val bytes = PackageFixtures.packageBytes()
    private val envelope = signer.envelope(14, PackageFixtures.game(bytes))
    private val handles = arrayListOf<FakeRuntime>()
    private val states = arrayListOf<ContentState>()
    private val errors = arrayListOf<SdkError>()
    private val events = arrayListOf<String>()
    private var ready = 0
    private var released = 0
    private var downloads = 0
    private var provider: CatalogProvider = CatalogProvider { _, _ -> envelope }
    private var onState: (ContentState) -> Unit = {}
    @After fun closeActivity() { activityController.pause().stop().destroy(); shadowOf(Looper.getMainLooper()).idle() }
    private fun configuration() = SdkConfig.Builder()
        .catalogProvider(provider)
        .packageTransport { _, _, destination, progress -> downloads++; destination.writeBytes(bytes); progress.onBytes(bytes.size.toLong(), bytes.size.toLong()) }.build()
    private fun session(customDelivery: Boolean = true): GameSessionImpl {
        val config = configuration()
        return GameSessionImpl(application, activity, GameRequest("billiards", "test-launch").also { it.contentSource = ResolvedContent(URI("https://example.test/catalog"), null) }, object : SessionListener {
            override fun onStateChanged(state: ContentState, completedBytes: Long, totalBytes: Long) { states.add(state); onState(state) }
            override fun onReady(gameId: String, gameVersion: String) { assertEquals("1.0.5", gameVersion); ready++ }
            override fun onEvent(eventJson: String) { events.add(eventJson) }
            override fun onError(error: SdkError) { errors.add(error) }
        }, config, GameRuntime.Factory { host, _, listener -> FakeRuntime(host, listener).also { handles.add(it) } },
            onReleased = { released++ }, deliveryFactory = if (!customDelivery) null else ({
                val disk = ContentDisk(File(temporary.root.canonicalFile, "content"))
                val catalogs = CatalogRepository(disk, config.trustedCatalogKeys)
                DeliveryEngine(config, catalogs, PackageStore(disk, catalogs), {})
            }))
    }
    private class FakeRuntime(host: Activity, val listener: GameRuntime.Listener) : GameRuntime {
        override val view = View(host)
        var starts = 0
        var releases = 0
        var paused = false
        override fun start() { starts++ }
        override fun pause(paused: Boolean) { this.paused = paused }
        override fun sendEvent(json: String) = Unit
        override fun release() { releases++ }
    }
    private fun await(condition: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(8)
        while (!condition()) {
            shadowOf(Looper.getMainLooper()).idle()
            if (System.nanoTime() >= end) fail("Asynchronous completion did not arrive")
            Thread.sleep(5)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }
    private fun destroy(session: GameSessionImpl) {
        session.destroy()
        handles.lastOrNull()?.let { if (it.releases > 0) it.listener.released() }
        await { released > 0 }
    }

    @Test fun prepareAndReadyUseExplicitRuntimeCallbacksAndReleaseWaitsForCleanup() {
        val session = session()
        var drained = 0
        session.observeStartupEventsDrained(Runnable {
            assertEquals(1, ready)
            assertEquals(listOf("early"), events)
            drained++
        })
        session.load(); session.load()
        await { handles.size == 1 }
        val handle = handles.single()
        assertEquals(1, handle.starts); assertEquals(0, ready); assertEquals(1, downloads)
        handle.listener.event("early")
        assertTrue(events.isEmpty())
        handle.listener.ready(); handle.listener.ready()
        await { ready == 1 }
        assertEquals(listOf("early"), events); assertEquals(1, drained)
        session.pause(); assertTrue(handle.paused)
        session.resume(); assertFalse(handle.paused)
        val count = states.size
        var completions = 0
        session.destroy(Runnable { completions++ }); session.destroy(Runnable { completions++ })
        assertEquals(0, released); assertEquals(0, completions); assertEquals(1, handle.releases)
        handle.listener.event("late"); handle.listener.ready(); handle.listener.failed(SdkError(SdkError.Code.RUNTIME_START, "late"))
        assertEquals(count, states.size); assertEquals(listOf("early"), events); assertTrue(errors.isEmpty())
        handle.listener.released(); await { released == 1 }
        assertEquals(2, completions)
        session.destroy(Runnable { completions++ }); assertEquals(3, completions)
        session.setLoadingSafeInsets(0, 0, 0, 0) // A late View detach after Core cleanup is harmless.
    }

    @Test fun explicitPauseSurvivesForegroundAndResumeCannotOverrideBackground() {
        val session = session(); session.load(); await { handles.size == 1 }
        val handle = handles.single()
        session.pause(); activityController.pause().resume(); assertTrue(handle.paused)
        session.resume(); assertFalse(handle.paused)
        activityController.pause(); session.resume(); assertTrue(handle.paused)
        activityController.resume(); assertFalse(handle.paused)
        destroy(session)
    }

    @Test fun destroyDuringBlockedLegacyProviderWaitsForActualReturnAndDropsEveryCallback() {
        val entered = CountDownLatch(1)
        val unblock = CountDownLatch(1)
        provider = CatalogProvider { _, _ -> entered.countDown(); assertTrue(unblock.await(8, TimeUnit.SECONDS)); envelope }
        val session = session()
        session.load(); assertTrue(entered.await(5, TimeUnit.SECONDS))
        session.destroy()
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(0, released)
        val count = states.size
        unblock.countDown(); await { released == 1 }
        assertEquals(count, states.size); assertEquals(0, ready); assertEquals(0, downloads)
        assertTrue(handles.isEmpty()); assertTrue(errors.isEmpty())
    }

    @Test fun destroyReentrantFromCheckingStartsNoDownloadAndReleasesOwnership() {
        val session = session()
        onState = { if (it == ContentState.CHECKING) session.destroy() }
        session.load()
        assertEquals(1, released); assertEquals(0, downloads); assertTrue(handles.isEmpty()); assertEquals(0, ready)
    }

    @Test fun destroyDoesNotBlockMainOnHostCancellationHookAndOwnershipWaitsForHookExit() {
        val entered = CountDownLatch(1)
        val hookEntered = CountDownLatch(1)
        val hookExit = CountDownLatch(1)
        val fetchExit = CountDownLatch(1)
        provider = object : CatalogProvider.Cancelable {
            override fun load(uri: URI, maximumBytes: Int): ByteArray = error("Cancelable overload required")
            override fun load(uri: URI, maximumBytes: Int, cancellation: CancellationSignal): ByteArray {
                cancellation.onCancel(Runnable { hookEntered.countDown(); assertTrue(hookExit.await(8, TimeUnit.SECONDS)) })
                entered.countDown(); assertTrue(fetchExit.await(8, TimeUnit.SECONDS)); return envelope
            }
        }
        val session = session()
        session.load(); assertTrue(entered.await(5, TimeUnit.SECONDS))
        session.destroy() // Must return even though the host's cancellation hook deliberately blocks.
        assertTrue(hookEntered.await(5, TimeUnit.SECONDS))
        fetchExit.countDown(); shadowOf(Looper.getMainLooper()).idle()
        assertEquals(0, released)
        hookExit.countDown(); await { released == 1 }
        assertEquals(0, ready); assertEquals(0, downloads); assertTrue(errors.isEmpty())
    }

    @Test fun rejectedCatalogNeverCreatesRuntimeOrReadyAndTerminalFailureDoesNotRetry() {
        provider = CatalogProvider { _, _ -> "{}".toByteArray() }
        val session = session()
        session.load(); await { errors.size == 1 }
        assertEquals(SdkError.Code.CATALOG_FORMAT, errors.single().code)
        assertEquals(ContentState.TERMINAL_ERROR, states.last())
        session.load(); shadowOf(Looper.getMainLooper()).idle()
        assertEquals(1, errors.size); assertEquals(0, downloads); assertTrue(handles.isEmpty())
        destroy(session)
    }

    @Test fun prematureReleasedCallbackCannotFreeAnActiveRuntime() {
        val session = session()
        session.load(); await { handles.size == 1 }
        val handle = handles.single()
        handle.listener.released()
        assertEquals(0, released)
        session.destroy(); assertEquals(1, handle.releases); assertEquals(0, released)
        handle.listener.released(); await { released == 1 }
    }

    @Test @Config(sdk = [24, 28]) fun unsupportedApiDoesNotReadCatalogDownloadOrCreateRuntime() {
        var catalogCalls = 0
        provider = CatalogProvider { _, _ -> catalogCalls++; envelope }
        val session = session(customDelivery = false)
        session.load(); await { errors.size == 1 }
        assertEquals(SdkError.Code.CAPABILITY_UNSUPPORTED, errors.single().code)
        assertEquals(0, catalogCalls); assertEquals(0, downloads); assertTrue(handles.isEmpty())
        destroy(session)
    }
}
