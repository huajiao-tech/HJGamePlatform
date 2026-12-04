package example.hjgame.host

import android.app.Application
import android.os.Build
import android.util.AtomicFile
import dev.gameplatform.sdk.*
import example.hjgame.host.preview.CatalogVerifier
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.security.MessageDigest

/** Release is network-only: no USB importer, local trust, directory override or bundled packages. */
internal class DevelopmentDelivery(private val app: Application) {
    private var selectedChannel: String? = null
    private val index by lazy { JSONObject(app.assets.open("demo-host/index.json").use { it.readBytes().toString(Charsets.UTF_8) }) }
    fun preset(): NetworkChoice? = index.optJSONObject("network")?.let { NetworkChoice(it.getString("url"), it.getString("channel")) }
    private fun configuration(choice: NetworkChoice): SdkConfig {
        check(choice == preset()) { "Release 不允许切换网络预设" }
        val builder = SdkConfig.Builder().also { selectedChannel = choice.channel }
        check(!index.getJSONObject("network").has("keys")) { "Catalog trust is embedded in the SDK" }
        return builder.build()
    }
    fun list(mode: HostMode, choice: NetworkChoice?, cancel: CancellationSignal): GameList {
        check(mode == HostMode.NETWORK)
        val source = requireNotNull(choice) { "目录配置缺失" }
        val config = configuration(source)
        val hash = MessageDigest.getInstance("SHA-256").digest((source.url + source.channel).toByteArray()).joinToString("") { "%02x".format(it) }
        val cache = AtomicFile(File(app.filesDir, "demo-preview-$hash.json"))
        val raw = try {
            (config.catalogProvider as CatalogProvider.Cancelable).load(URI(source.url), 512 * 1024, cancel)
        } catch (error: SdkError) {
            if (cancel.isCancelled() || error.code != SdkError.Code.CATALOG_NETWORK) throw error
            return GameList(inspect(cached(cache), config), true)
        } catch (error: java.io.IOException) {
            if (cancel.isCancelled()) throw error
            return GameList(inspect(cached(cache), config), true)
        }
        val games = inspect(raw, config)
        check(!cancel.isCancelled())
        val output = cache.startWrite()
        try { output.write(raw); cache.finishWrite(output) } catch (error: Exception) { cache.failWrite(output); throw error }
        return GameList(games)
    }
    private fun cached(file: AtomicFile): ByteArray = file.openRead().use { input ->
        val output = java.io.ByteArrayOutputStream(); val buffer = ByteArray(8192)
        while (true) {
            val count = input.read(buffer); if (count < 0) break
            check(output.size() + count <= 512 * 1024); output.write(buffer, 0, count)
        }
        output.toByteArray()
    }
    private fun inspect(raw: ByteArray, config: SdkConfig): List<HostGame> {
        val catalog = CatalogVerifier.verify(raw, config.trustedCatalogKeys).catalog
        check(catalog.channel == selectedChannel) { "目录通道不匹配" }
        return catalog.games.values.map { game ->
            val reason = when {
                Build.VERSION.SDK_INT < 29 -> "需要 Android 10 / API 29+"
                game.status != "active" -> "游戏已停用"
                else -> null
            }
            HostGame(game.gameId, game.gameId, game.version, reason)
        }
    }
    fun prepare(mode: HostMode, choice: NetworkChoice?, game: String) { check(mode == HostMode.NETWORK); configuration(requireNotNull(choice)) }
    fun configuration(mode: HostMode, choice: NetworkChoice?): SdkConfig { check(mode == HostMode.NETWORK); return configuration(requireNotNull(choice)) }
    fun create(host: android.app.Activity, gameId: String, launchId: String, listener: SessionListener): GameSession {
        val choice = requireNotNull(preset()); val source = dev.gameplatform.sdk.internal.ResolvedContent(URI(choice.url), choice.channel)
        return dev.gameplatform.sdk.internal.PlatformSessions.create(host, gameId, launchId, source, listener)
    }
    fun diagnostics(): String = HJGameSdk.sdkVersion()
}
