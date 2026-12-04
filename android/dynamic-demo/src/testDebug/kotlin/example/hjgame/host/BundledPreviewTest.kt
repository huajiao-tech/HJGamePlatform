package example.hjgame.host

import dev.gameplatform.sdk.CancellationSignal
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class BundledPreviewTest {
    @Test fun networkKeyAdmissionRejectsEmbeddedDevelopmentTrust() {
        fun provider(bytes: ByteArray) = NetworkCatalogTrust(object : dev.gameplatform.sdk.CatalogProvider.Cancelable {
            override fun load(uri: java.net.URI, maximumBytes: Int) = bytes
            override fun load(uri: java.net.URI, maximumBytes: Int, cancellation: CancellationSignal) = bytes
        }, setOf("prod-current"))
        val uri = java.net.URI("https://example.invalid/catalog")
        val error = runCatching { provider("{\"keyId\":\"dev-current\"}".toByteArray()).load(uri, 512 * 1024) }.exceptionOrNull()
        assertEquals(dev.gameplatform.sdk.SdkError.Code.CATALOG_SIGNATURE, (error as? dev.gameplatform.sdk.SdkError)?.code)
        val current = "{\"keyId\":\"prod-current\"}".toByteArray()
        assertArrayEquals(current, provider(current).load(uri, 512 * 1024))
    }
    @Test fun bundledListShowsOnlyExplicitSelectedExamplesWithoutNativeOrNetwork() {
        val signal = object : CancellationSignal { override fun isCancelled() = false; override fun onCancel(action: Runnable) = Unit }
        val app = RuntimeEnvironment.getApplication()
        val rows = DevelopmentDelivery(app).list(HostMode.BUNDLED, null, signal).games
        val games = JSONObject(app.assets.open("demo-host/index.json").bufferedReader().readText()).getJSONArray("games")
        assertEquals((0 until games.length()).map { games.getJSONObject(it).getString("gameId") }, rows.map { it.id })
        assertTrue(rows.isNotEmpty()); assertTrue(rows.all { it.reason == null })
        rows.find { it.id == "core-smoke" }?.let { assertTrue(it.title.contains("无玩法")) }
        rows.find { it.id == "billiards" }?.let { assertEquals("桌球", it.title) }
    }
}
