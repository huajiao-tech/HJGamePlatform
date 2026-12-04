package dev.gameplatform.sdk.internal

import android.content.Context
import android.content.pm.ApplicationInfo
import dev.gameplatform.sdk.*
import java.io.File
import java.net.URI
import java.nio.file.Files
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.security.MessageDigest
import java.security.PublicKey

/** One resource selection per authorized session; no process-wide target-game binding. */
internal object PlatformLocalDelivery {
    @Volatile private var root: File? = null
    private val modeLock = Any()
    private val maximum = 64L * 1024 * 1024
    private val gamePattern = Regex("[a-z][a-z0-9-]{0,63}")
    private data class Receipt(val workspace: String, val revision: Long, val game: String, val version: String,
        val size: Long, val sha: String)

    fun enable(context: Context) {
        HJGameSdk.requireMainThread()
        require(context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) { "USB requires a debuggable host" }
        root = File(context.filesDir.canonicalFile, "hjgame-runtime/usb").absoluteFile
    }
    fun enabled() = root != null
    fun usbMode(): Boolean = synchronized(modeLock) {
        val directory = root ?: return@synchronized false
        val marker = File(directory, "mode.json")
        if (!Files.exists(marker.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS)) return@synchronized false
        val value = ContentJson.read(ContentDisk(directory).read(marker, 65536), SdkError.Code.PACKAGE_FORMAT, 65536)
        value.exact(setOf("mode"))
        when (value.string("mode")) {
            "usb" -> true
            "network" -> false
            else -> throw SdkError(SdkError.Code.PACKAGE_FORMAT, "invalid_local_mode")
        }
    }
    fun packageStore(config: SdkConfig): PackageStore {
        val directory = root ?: throw invalid("USB is not enabled")
        return PackageStore(ContentDisk(File(directory, "cache")), null, config.cacheQuotaBytes)
    }
    private fun cleanupTargets(context: Context): List<File> {
        val files = context.filesDir.canonicalFile
        val legacy = File(files, "hjgame-dev")
        return listOf(File(files, "hjgame-runtime/usb"), File(legacy, "usb"), File(legacy, "games"), File(legacy, "games.json"))
    }
    fun hasCleanupData(context: Context): Boolean = cleanupTargets(context).any { it.exists() }
    /** Called on maintenance I/O, under the SDK's real owner/maintenance barrier. */
    fun clear(context: Context, busy: Boolean): LocalDevelopmentCleanupResult = synchronized(modeLock) {
        if (!hasCleanupData(context)) return@synchronized LocalDevelopmentCleanupResult("cleared")
        val targets = cleanupTargets(context)
        try {
            val directory = targets.first()
            val disk = ContentDisk(directory)
            disk.atomic(File(directory, "mode.json"), "{\"mode\":\"network\"}".toByteArray())
        } catch (_: Exception) {
            return@synchronized LocalDevelopmentCleanupResult("failed", "mode_write_failed")
        }
        if (busy) return@synchronized LocalDevelopmentCleanupResult("busy")
        try {
            fun remove(file: File) {
                if (!Files.exists(file.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS)) return
                check(file.absoluteFile == file.canonicalFile) { "Unsafe USB cleanup path" }
                if (file.isDirectory) (file.listFiles() ?: error("Cannot list USB directory")).forEach(::remove)
                Files.delete(file.toPath())
            }
            targets.forEach(::remove)
            LocalDevelopmentCleanupResult("cleared")
        } catch (_: Exception) { LocalDevelopmentCleanupResult("failed", "delete_failed") }
    }
    fun packagePath(gameId: String): String? = root?.let {
        if (!gameId.matches(gamePattern)) null else File(it, "games/$gameId/game.zip").path
    }
    internal fun resetForTest() { root = null }

    class Selection internal constructor(val source: ResolvedContent, val transport: GamePackageTransport,
        val version: String, private val accept: () -> Unit) {
        fun commit() = accept()
    }

    /** Called on the owning session's I/O executor, after V2 authorization. */
    fun select(gameId: String, config: SdkConfig, token: OperationToken, requested: Boolean = usbMode()): Selection? {
        if (!requested) return null
        val configured = root ?: return null
        val parent = File(configured.parentFile!!.canonicalFile, configured.name)
        if (parent.absoluteFile != parent.canonicalFile) throw invalid("Unsafe USB root")
        if (!gameId.matches(gamePattern)) throw invalid("Invalid USB game identity")
        val directory = File(parent, "games/$gameId")
        if (!directory.exists()) return null
        if (directory.absoluteFile != directory.canonicalFile || !directory.isDirectory) throw invalid("Unsafe USB game directory")
        val disk = ContentDisk(directory)
        val pending = File(directory, "pending.json")
        val current = File(directory, "current.json")
        val hasPending = pending.exists()
        if (!hasPending && !current.exists()) return null
        val raw = disk.read(if (hasPending) pending else current, 65536)
        val receipt = readReceipt(raw, config.trustedCatalogKeys, gameId)
        if (hasPending && current.exists()) {
            val old = readReceipt(disk.read(current, 65536), config.trustedCatalogKeys, gameId)
            if (old.workspace != receipt.workspace || receipt.revision < old.revision ||
                receipt.revision == old.revision && receipt.sha != old.sha) throw invalid("USB ownership/revision differs")
        }
        val fixed = File(directory, "game.zip")
        val incoming = File(directory, "incoming/${receipt.revision}-${receipt.sha}.zip")
        // pending survives a crash after the ZIP rename but before current.json.
        val candidate = if (hasPending && incoming.exists()) incoming else fixed
        checkFile(candidate, receipt, token)
        val uri = URI("https://hjgame-usb.invalid/$gameId/${receipt.sha}.zip")
        val source = ResolvedContent(uri, receipt.size, receipt.sha, "android")
        val transport = object : GamePackageTransport.Cancelable {
            override fun download(uri: URI, expectedBytes: Long, target: File, progress: GamePackageTransport.Progress) =
                copy(uri, expectedBytes, target, progress, null)
            override fun download(uri: URI, expectedBytes: Long, target: File, progress: GamePackageTransport.Progress, cancellation: CancellationSignal) =
                copy(uri, expectedBytes, target, progress, cancellation)
            private fun copy(request: URI, size: Long, target: File, progress: GamePackageTransport.Progress, cancellation: CancellationSignal?) {
                if (request != uri || size != receipt.size) throw invalid("Unknown USB resource")
                checkFile(candidate, receipt, token)
                candidate.inputStream().use { input -> target.outputStream().use { output ->
                    val bytes = ByteArray(65536); var written = 0L
                    while (true) {
                        token.check(); ContentHttp.checkCancelled(cancellation)
                        val count = input.read(bytes); if (count < 0) break
                        if (written + count > size) throw invalid("USB ZIP changed during transfer")
                        output.write(bytes, 0, count); written += count; progress.onBytes(written, size)
                    }
                    if (written != size) throw invalid("Truncated USB ZIP")
                } }
            }
        }
        return Selection(source, transport, receipt.version) {
            // PackageStore has completed manifest, minimum-version and file checks.
            if (hasPending) disk.locked(token) {
                if (pending.exists() && disk.read(pending, 65536).contentEquals(raw)) {
                    checkFile(candidate, receipt, token)
                    if (candidate != fixed) Files.move(candidate.toPath(), fixed.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
                    disk.atomic(current, raw, token)
                    if (pending.exists() && disk.read(pending, 65536).contentEquals(raw) && !pending.delete()) throw invalid("Cannot remove accepted USB receipt")
                    // Only obsolete temporary ZIPs; never touch runtime/cache leases.
                    val staging = File(directory, "incoming")
                    if (staging.exists() && staging.absoluteFile != staging.canonicalFile) throw invalid("Unsafe USB staging directory")
                    staging.listFiles()?.forEach { file ->
                        val revision = file.name.substringBefore('-').toLongOrNull()
                        if (revision != null && revision <= receipt.revision && file.name.matches(Regex("[0-9]+-[a-f0-9]{64}\\.zip"))) {
                            if (file.absoluteFile != file.canonicalFile || !file.isFile || !file.delete()) throw invalid("Cannot remove obsolete USB staging file")
                        }
                    }
                }
            }
        }
    }

    private fun readReceipt(raw: ByteArray, keys: Map<String, PublicKey>, gameId: String): Receipt {
        val payload = try { CatalogVerifier.verifyPayload(raw, keys) }
        catch (error: SdkError) { throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "USB signature validation failed", false, error) }
        val value = ContentJson.read(payload, SdkError.Code.PACKAGE_FORMAT, 65536)
        value.exact(setOf("schemaVersion", "mode", "workspaceId", "revision", "gameId", "version", "platform", "archiveSize", "archiveSha256"))
        value.check(value.integer("schemaVersion", 2, 2) == 2L && value.string("mode") == "hjgame-usb" &&
            value.string("gameId") == gameId && value.string("platform") == "android", "USB identity differs")
        val workspace = value.string("workspaceId"); val version = value.string("version"); val sha = value.string("archiveSha256")
        value.check(workspace.matches(Regex("[a-f0-9]{32}")) && version.matches(CatalogModels.SEMVER) && sha.matches(CatalogModels.HASH), "Invalid USB resource identity")
        return Receipt(workspace, value.integer("revision", 1, 9007199254740991), gameId, version,
            value.integer("archiveSize", 1, maximum), sha)
    }
    private fun checkFile(file: File, receipt: Receipt, token: OperationToken) {
        if (file.absoluteFile != file.canonicalFile || !file.isFile || file.length() != receipt.size) throw invalid("USB ZIP is missing or changed")
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val bytes = ByteArray(65536)
            while (true) { token.check(); val count = input.read(bytes); if (count < 0) break; digest.update(bytes, 0, count) }
        }
        if (digest.digest().joinToString("") { "%02x".format(it) } != receipt.sha) throw invalid("USB ZIP hash differs from signed receipt")
    }
    private fun invalid(message: String) = SdkError(SdkError.Code.PACKAGE_INTEGRITY, message)
}
