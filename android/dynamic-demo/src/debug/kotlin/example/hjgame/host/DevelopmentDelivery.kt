package example.hjgame.host

import android.app.Application
import android.os.Build
import android.util.AtomicFile
import dev.gameplatform.development.LocalGameDelivery
import dev.gameplatform.sdk.*
import example.hjgame.host.preview.*
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.security.MessageDigest

/** Disk/network methods run on the screen-owned worker, never on the UI thread. */
internal class DevelopmentDelivery(private val app: Application) {
    private var local: LocalGameDelivery? = null
    private var prepared: LocalGameDelivery.Snapshot? = null
    private var usbIdentity: String? = null
    private var selectedChannel: String? = null
    private val index by lazy { JSONObject(app.assets.open("demo-host/index.json").use { it.readBytes().toString(Charsets.UTF_8) }) }
    fun preset(): NetworkChoice? = index.optJSONObject("network")?.let { NetworkChoice(it.getString("url"), it.getString("channel")) }
    private fun base(choice: NetworkChoice?, networkTrust: Boolean = true): SdkConfig.Builder {
        val source = if (networkTrust) requireNotNull(choice) { "当前 Runtime 尚无网络配置" } else choice ?: NetworkChoice("https://example.invalid/catalog", "demo-local")
        val builder = SdkConfig.Builder().also { selectedChannel = source.channel }
        if (networkTrust) require(index.optJSONObject("network")?.has("keys") == false) { "Catalog trust is embedded in the SDK" }
        return builder
    }
    @Synchronized fun list(mode: HostMode, choice: NetworkChoice?, cancel: CancellationSignal): GameList {
        if (mode == HostMode.NETWORK) {
            requireNotNull(choice) { "当前 Runtime 尚无网络配置" }
            val config = base(choice).build()
            val file = AtomicFile(File(app.filesDir, "demo-preview-${sha((choice.url + choice.channel).toByteArray())}.json"))
            val raw: ByteArray
            try { raw = (config.catalogProvider as CatalogProvider.Cancelable).load(URI(requireNotNull(choice).url), 512 * 1024, cancel) }
            catch (error: SdkError) {
                if (cancel.isCancelled() || error.code != SdkError.Code.CATALOG_NETWORK) throw error
                return cachedList(file, config)
            } catch (error: java.io.IOException) {
                if (cancel.isCancelled()) throw error
                return cachedList(file, config)
            }
            val games = inspect(raw, config)
            check(!cancel.isCancelled())
            val output = file.startWrite()
            try { output.write(raw); file.finishWrite(output) } catch (error: Exception) { file.failWrite(output); throw error }
            return GameList(games)
        }
        if (mode == HostMode.USB) {
            val value = usbSnapshot() ?: return GameList(emptyList())
            return GameList(localRows(value))
        }
        return GameList((0 until index.getJSONArray("games").length()).flatMap {
            val entry = index.getJSONArray("games").getJSONObject(it)
            localRows(readBundled(entry.getString("gameId"))).map { row -> row.copy(title = entry.getString("displayName")) }
        })
    }
    private fun cachedList(file: AtomicFile, config: SdkConfig): GameList {
        check(file.baseFile.exists()) { "网络不可用且没有已验证的缓存列表" }
        val raw = file.openRead().use { input ->
            val output = java.io.ByteArrayOutputStream(); val buffer = ByteArray(8192)
            while (true) { val n = input.read(buffer); if (n < 0) break; require(output.size() + n <= 512 * 1024); output.write(buffer, 0, n) }
            output.toByteArray()
        }
        return GameList(inspect(raw, config), true)
    }
    private fun inspect(raw: ByteArray, config: SdkConfig): List<HostGame> {
        val verified = CatalogVerifier.verify(raw, config.trustedCatalogKeys)
        require(verified.catalog.channel == selectedChannel) { "目录通道不匹配" }
        val labels = ContentJson.read(verified.payload()).objects("games").associate { it.string("gameId") to if ("displayName" in it.names) it.string("displayName") else it.string("gameId") }
        return verified.catalog.games.values.map { game ->
            val reason = when {
                Build.VERSION.SDK_INT < 29 -> "需要 Android 10 / API 29+"
                game.status != "active" -> "游戏已停用"
                else -> null
            }
            HostGame(game.gameId, labels[game.gameId]?.ifBlank { game.gameId } ?: game.gameId, game.version, reason)
        }
    }
    private fun localRows(value: LocalGameDelivery.Snapshot): List<HostGame> {
        val config = base(NetworkChoice("https://example.invalid/catalog", value.channel), false).build()
        val fixed = config.trustedCatalogKeys[value.keyId]?.encoded?.let { android.util.Base64.encodeToString(it, android.util.Base64.NO_WRAP) }
        require(fixed == value.publicKeyBase64) { "Local catalog must use the SDK embedded signing identity" }
        val ids = CatalogVerifier.verify(value.catalog, config.trustedCatalogKeys).catalog.games.values.filter { it.artifacts["android"]?.url?.toASCIIString() in value.packages }.map { it.gameId }.toSet()
        return inspect(value.catalog, config).filter { it.id in ids }.map { it.copy(details = "工作区 ${value.workspaceId.take(8)} · 构建 ${value.revision}") }
    }
    private fun readBundled(game: String): LocalGameDelivery.Snapshot {
        require(game.matches(Regex("[A-Za-z0-9_-]+")))
        val root = File(app.filesDir, "demo-bundled/${sha(index.toString().toByteArray())}/$game")
        fun copy(relative: String, target: File) {
            val files = app.assets.list(relative).orEmpty()
            if (files.isEmpty()) { target.parentFile!!.mkdirs(); app.assets.open(relative).use { input -> target.outputStream().use { input.copyTo(it) } } }
            else files.filter { it != "current.json" }.forEach { copy("$relative/$it", File(target, it)) }
        }
        if (!File(root, "current.json").exists()) {
            copy("demo-host/bundled/$game", root)
            val marker = AtomicFile(File(root, "current.json")); val output = marker.startWrite()
            try { app.assets.open("demo-host/bundled/$game/current.json").use { it.copyTo(output) }; marker.finishWrite(output) }
            catch (error: Exception) { marker.failWrite(output); throw error }
        }
        return requireNotNull(LocalGameDelivery.read(root)) { "包内示例缺失或损坏" }
    }
    private fun usbSnapshot(): LocalGameDelivery.Snapshot? {
        val value = LocalGameDelivery.read(File(app.filesDir, "hjgame-dev"))
        if (value == null) { check(usbIdentity == null) { "USB 来源已关闭，请重启 Demo" }; return null }
        val id = listOf(value.workspaceId, value.channel, value.engineBuildId, value.keyId, value.publicKeyBase64, localRows(value).single().id).joinToString("\n")
        check(usbIdentity == null || usbIdentity == id) { "USB 工作区、公钥、Runtime 或游戏已改变，请重启 Demo" }
        usbIdentity = id; return value
    }
    private fun bundledSnapshot(): LocalGameDelivery.Snapshot {
        val games = index.getJSONArray("games")
        require(games.length() in 1..16)
        val snapshots = (0 until games.length()).map { readBundled(games.getJSONObject(it).getString("gameId")) }
        val first = snapshots.first()
        val packages = linkedMapOf<String, File>()
        snapshots.forEach { next ->
            require(next.workspaceId == first.workspaceId && next.channel == first.channel && next.engineBuildId == first.engineBuildId &&
                next.keyId == first.keyId && next.publicKeyBase64 == first.publicKeyBase64 && next.revision == first.revision &&
                next.buildId == first.buildId && next.catalog.contentEquals(first.catalog)) { "包内游戏必须属于同一签名目录" }
            next.packages.forEach { (url,file) -> require(packages.put(url,file) == null) { "重复包地址" } }
        }
        return LocalGameDelivery.Snapshot(first.workspaceId,first.channel,first.engineBuildId,first.keyId,first.publicKeyBase64,
            first.revision,first.buildId,first.catalog,packages)
    }
    @Synchronized fun prepare(mode: HostMode, choice: NetworkChoice?, game: String) {
        prepared = when (mode) {
            HostMode.NETWORK -> null
            HostMode.USB -> requireNotNull(usbSnapshot()) { "请先使用 hjgame dev 同步资源" }
            HostMode.BUNDLED -> bundledSnapshot()
        }
        prepared?.let { value ->
            require(localRows(value).any { it.id == game }) { "所选游戏不在已验证目录中" }
            local?.pin(value)
        }
    }
    fun configuration(mode: HostMode, choice: NetworkChoice?): SdkConfig {
        val builder = base(choice, mode == HostMode.NETWORK)
        prepared?.let { local = LocalGameDelivery(it, builder.build().packageTransport) }
        return (local?.configure(builder) ?: builder).build()
    }
    fun create(host: android.app.Activity, gameId: String, launchId: String, listener: SessionListener): GameSession {
        val snapshot = prepared
        val source = if (snapshot != null) dev.gameplatform.sdk.internal.ResolvedContent(URI("https://${snapshot.workspaceId}.hjgame.invalid/catalog.json"), snapshot.channel)
            else { val choice = requireNotNull(preset()); dev.gameplatform.sdk.internal.ResolvedContent(URI(choice.url), choice.channel) }
        return dev.gameplatform.sdk.internal.PlatformSessions.create(host, gameId, launchId, source, listener)
    }
    fun diagnostics(): String = prepared?.let { "${it.engineBuildId}\n工作区 ${it.workspaceId.take(8)} · 构建 ${it.revision} · ${it.buildId.take(12)}" }
        ?: HJGameSdk.sdkVersion()
    private fun sha(raw: ByteArray) = MessageDigest.getInstance("SHA-256").digest(raw).joinToString("") { "%02x".format(it) }
}

/** Key admission only. Canonical encoding, signature, channel and cache checks remain in Core. */
internal class NetworkCatalogTrust(private val http: CatalogProvider.Cancelable, private val keys: Set<String>) : CatalogProvider.Cancelable {
    override fun load(uri: URI, maximumBytes: Int): ByteArray = check(http.load(uri, maximumBytes))
    override fun load(uri: URI, maximumBytes: Int, cancellation: CancellationSignal): ByteArray = check(http.load(uri, maximumBytes, cancellation))
    private fun check(bytes: ByteArray): ByteArray {
        val envelope = try { JSONObject(bytes.toString(Charsets.UTF_8)) } catch (error: org.json.JSONException) {
            throw SdkError(SdkError.Code.CATALOG_FORMAT, "Invalid catalog envelope", false, error)
        }
        val key = envelope.opt("keyId")
        if (key !is String || key !in keys) throw SdkError(SdkError.Code.CATALOG_SIGNATURE, "Network signing key is not configured")
        return bytes
    }
}
