package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.ContentState
import dev.gameplatform.sdk.GamePackageTransport
import dev.gameplatform.sdk.SdkError
import java.io.Closeable
import java.io.File
import java.io.IOException

/** Serialized metadata, leased readers, unique staging. Network and ZIP work never hold metadata.lock. */
internal class PackageStore(
    private val disk: ContentDisk,
    private val catalogs: CatalogRepository?,
    private val quotaBytes: Long = 256L * 1024 * 1024,
    private val availableBytes: () -> Long = { disk.root.usableSpace },
) {
    private val staging = File(disk.root, "staging")
    private val packages = File(disk.root, "packages")
    private val lkg = File(disk.root, "lkg")
    private val leases = File(disk.root, "leases")

    class Installed internal constructor(
        val selection: CatalogPolicy.Selection,
        val directory: File,
        val manifest: GameManifest,
        private val lease: ContentDisk.Lease,
    ) : Closeable {
        val content: File get() = File(directory, "content")
        private val closed = java.util.concurrent.atomic.AtomicBoolean()
        internal fun requireOpen() { check(!closed.get()) { "Package lease is closed" } }
        override fun close() { if (closed.compareAndSet(false, true)) lease.close() }
    }

    private class Operation(val directory: File, val lease: ContentDisk.Lease) {
        val payload = File(directory, "payload")
    }

    fun prepare(selection: CatalogPolicy.Selection, transport: GamePackageTransport, token: OperationToken,
                state: (ContentState, Long, Long) -> Unit): Installed = ContentDisk.storageErrors {
        token.check()
        selection.requireChannel(catalogs?.channel)
        // Recovery is also run on subsequent attempts, not just on a cold process start.
        disk.locked(token) { initialize(); recoverLocked() }
        try { open(selection, token)?.let { return@storageErrors it } }
        catch (failure: SdkError) {
            token.check()
            if (failure.code !in setOf(SdkError.Code.ARCHIVE_HASH, SdkError.Code.PACKAGE_FORMAT, SdkError.Code.PACKAGE_INTEGRITY)) throw failure
            // A corrupt cached copy is not a usable LKG. Repair only this exact content-addressed
            // path, after obtaining an exclusive lease; a running reader is never overwritten.
            disk.locked(token) {
                packageLease(target(selection), false)?.use { token.check(); disk.removeTree(target(selection)) }
                    ?: throw failure
            }
        }
        val operation = disk.locked(token) { reserveLocked(selection, token) }
        try {
            state(ContentState.DOWNLOADING, 0, selection.artifact.size); token.check()
            val archive = File(operation.payload, "archive.zip")
            val progress = GamePackageTransport.Progress { received, total ->
                token.check()
                if (received !in 0..selection.artifact.size || total != selection.artifact.size) {
                    throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Transport reported invalid package progress")
                }
                state(ContentState.DOWNLOADING, received, total)
                token.check() // Host progress callback may destroy the session reentrantly.
            }
            try {
                if (transport is GamePackageTransport.Cancelable) transport.download(selection.artifact.url, selection.artifact.size, archive, progress, token)
                else transport.download(selection.artifact.url, selection.artifact.size, archive, progress)
            } catch (failure: IOException) {
                token.check()
                throw SdkError(SdkError.Code.NETWORK, "Game package download failed", true, failure)
            }
            token.check()
            state(ContentState.VERIFYING, selection.artifact.size, selection.artifact.size); token.check()
            val manifest = PackageArchive.extract(archive, File(operation.payload, "content"), selection.game,
                selection.runtimeApi, cancellation = token, direct = selection.direct)
            state(ContentState.INSTALLING, selection.artifact.size, selection.artifact.size); token.check()
            val committed = disk.locked(token) {
                val destination = target(selection)
                disk.directory(destination.parentFile!!.parentFile!!)
                disk.directory(destination.parentFile!!)
                if (destination.exists()) null // Another process won. Never replace a published package.
                else {
                    val provenance = if (selection.direct) selection.artifact.sha256 else ContentDisk.sha(selection.verified.payload())
                    disk.atomic(File(operation.payload, "receipt.json"), receipt(provenance, selection.direct), token)
                    disk.move(operation.payload, destination, token)
                    // A process death here leaves an unready directory; recovery will remove it.
                    disk.atomic(File(destination, "ready"), receipt(provenance, selection.direct), token)
                    val lease = packageLease(destination, true) ?: throw ContentDisk.storage("Cannot lease installed package")
                    try { token.check(); Installed(selection, destination, manifest, lease) }
                    catch (failure: Throwable) { lease.close(); throw failure }
                }
            }
            committed ?: open(selection, token) ?: throw ContentDisk.storage("Concurrent package install did not complete")
        } finally {
            // Called only after the transport/extractor actually returns, including legacy providers.
            disk.locked {
                try { disk.removeTree(operation.directory) } finally { operation.lease.close() }
            }
        }
    }

    /** Only the session's post-admission package/runtime failure branch may call this. */
    fun lastKnownGood(gameId: String, token: OperationToken): Installed? {
        val previous = disk.locked(token) {
            initialize()
            val file = File(lkg, requireNotNull(catalogs).lkgName(safeId(gameId)))
            if (!file.exists()) return@locked null
            val pointer = ContentJson.read(disk.read(file, 1024), SdkError.Code.PACKAGE_INTEGRITY)
            pointer.exact(setOf("schemaVersion", "catalogSha256", "version", "archiveSha256"))
            pointer.integer("schemaVersion", 1, 1)
            val source = requireNotNull(catalogs).provenance(pointer.string("catalogSha256"))
            CatalogPolicy.requireChannel(source, requireNotNull(catalogs).channel)
            val selected = CatalogPolicy.select(source, gameId)
            if (selected.game.version != pointer.string("version") || selected.artifact.sha256 != pointer.string("archiveSha256")) {
                throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "LKG pointer differs from signed catalog")
            }
            selected
        } ?: return null
        return open(previous, token)
    }

    /** Called before posting onReady; no callbacks run while the metadata lock is held. */
    fun markReady(installed: Installed, token: OperationToken) = disk.locked(token) {
        installed.requireOpen()
        token.check()
        val selection = installed.selection
        if (selection.direct) return@locked // No catalog/LKG fallback for platform-authorized resources.
        val hash = ContentDisk.sha(selection.verified.payload())
        val bytes = """{"schemaVersion":1,"catalogSha256":"$hash","version":"${selection.game.version}","archiveSha256":"${selection.artifact.sha256}"}""".toByteArray()
        selection.requireChannel(catalogs?.channel)
        disk.atomic(File(lkg, requireNotNull(catalogs).lkgName(safeId(selection.game.gameId))), bytes, token)
    }

    private fun open(selection: CatalogPolicy.Selection, token: OperationToken): Installed? {
        val directory = target(selection)
        val lease = disk.locked(token) {
            if (!directory.exists() || !File(directory, "ready").exists()) return@locked null
            val marker = disk.read(File(directory, "ready"), 1024)
            val receipt = disk.read(File(directory, "receipt.json"), 1024)
            if (!marker.contentEquals(receipt)) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Package ready marker differs from receipt")
            val source = ContentJson.read(receipt, SdkError.Code.PACKAGE_INTEGRITY)
            val provenanceField = if (selection.direct) "resourceSha256" else "catalogSha256"
            source.exact(setOf("schemaVersion", provenanceField)); source.integer("schemaVersion", 1, 1)
            // The content-addressed archive can be shared across channels/keys.
            // Its first installer is not this channel's trust authority. The
            // current selection (or channel-specific LKG) has already verified
            // its own catalog. verifyInstalled below rechecks the entire ZIP,
            // manifest identity and extracted files against that trusted hash.
            if (!source.string(provenanceField).matches(CatalogModels.HASH)) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Invalid install receipt")
            selection.requireChannel(catalogs?.channel)
            packageLease(directory, true) ?: throw ContentDisk.storage("Package is in use by another operation")
        } ?: return null
        try {
            val manifest = PackageArchive.verifyInstalled(File(directory, "archive.zip"), File(directory, "content"),
                selection.game, selection.runtimeApi, token, direct = selection.direct)
            disk.locked(token) {
                token.check()
                if (!File(directory, "ready").setLastModified(System.currentTimeMillis())) throw ContentDisk.storage("Cannot update package access time")
            }
            return Installed(selection, directory, manifest, lease)
        } catch (failure: Throwable) { lease.close(); throw failure }
    }

    private fun initialize() { listOf(staging, packages, lkg, leases).forEach(disk::directory) }

    private fun reserveLocked(selection: CatalogPolicy.Selection, token: OperationToken): Operation {
        val reserve = selection.artifact.size + GameManifest.MAX_EXPANDED_BYTES + SAFETY_MARGIN
        reclaimLocked(reserve, protectLkg = !selection.direct)
        if (usageLocked() + reserve > quotaBytes || availableBytes() < reserve) throw ContentDisk.storage("Insufficient content cache space")
        token.check()
        val directory = File(staging, token.id)
        disk.directory(directory)
        val lease = disk.tryLease(File(directory, "operation.lock")) ?: throw ContentDisk.storage("Operation ID is already in use")
        try {
            disk.atomic(File(directory, "reservation.json"), """{"bytes":$reserve}""".toByteArray(), token)
            val operation = Operation(directory, lease)
            disk.directory(operation.payload)
            return operation
        } catch (failure: Throwable) {
            try { disk.removeTree(directory) } finally { lease.close() }
            throw failure
        }
    }

    private fun recoverLocked() {
        for (operation in disk.children(staging)) {
            if (!operation.isDirectory || operation.canonicalFile != operation.absoluteFile) { disk.removeTree(operation); continue }
            disk.tryLease(File(operation, "operation.lock"))?.use { disk.removeTree(operation) }
        }
        for (directory in installedDirectories()) {
            if (!File(directory, "ready").exists()) packageLease(directory, false)?.use { disk.removeTree(directory) }
            else disk.children(directory).filter { it.name.startsWith(".tmp-") }.forEach(disk::removeTree)
        }
        for (directory in listOf(disk.root, lkg, File(disk.root, "catalogs"))) {
            if (directory.exists()) disk.children(directory).filter { it.name.startsWith(".tmp-") }.forEach(disk::removeTree)
        }
    }

    private fun reclaimLocked(reserve: Long, protectLkg: Boolean) {
        val protected = (if (protectLkg) disk.children(lkg) else emptyList()).filter { !it.name.startsWith(".tmp-") }.map { pointer ->
            val value = ContentJson.read(disk.read(pointer, 1024), SdkError.Code.PACKAGE_INTEGRITY)
            val hash = value.string("archiveSha256")
            if (!hash.matches(CatalogModels.HASH)) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Invalid LKG archive hash")
            hash
        }.toSet()
        for (directory in installedDirectories().sortedBy { File(it, "ready").lastModified() }) {
            if (usageLocked() + reserve <= quotaBytes && availableBytes() >= reserve) break
            if (directory.name in protected) continue
            packageLease(directory, false)?.use { disk.removeTree(directory) }
        }
    }

    private fun usageLocked(): Long {
        val fixed = disk.children(disk.root).filter { it != staging }.sumOf(disk::bytes)
        return fixed + disk.children(staging).sumOf { directory ->
            val reservation = File(directory, "reservation.json")
            if (!reservation.exists()) disk.bytes(directory)
            else maxOf(disk.bytes(directory), ContentJson.read(disk.read(reservation, 1024), SdkError.Code.STORAGE)
                .integer("bytes", maximum = CatalogModels.MAX_ARCHIVE_BYTES + GameManifest.MAX_EXPANDED_BYTES + SAFETY_MARGIN))
        }
    }

    private fun installedDirectories(): List<File> = disk.children(packages).flatMap { game ->
        disk.directory(game)
        disk.children(game).flatMap { version -> disk.directory(version); disk.children(version).onEach(disk::directory) }
    }

    private fun target(selection: CatalogPolicy.Selection): File = File(packages,
        "${safeId(selection.game.gameId)}/${selection.game.version}/${selection.artifact.sha256}")

    private fun packageLease(directory: File, shared: Boolean): ContentDisk.Lease? =
        disk.tryLease(File(leases, "${ContentDisk.sha(directory.relativeTo(packages).path.toByteArray())}.lock"), shared)

    private fun receipt(hash: String, direct: Boolean) = """{"schemaVersion":1,"${if (direct) "resourceSha256" else "catalogSha256"}":"$hash"}""".toByteArray()
    private fun safeId(id: String): String {
        require(id.matches(Regex("[A-Za-z0-9_.-]{1,128}")) && id != "." && id != "..")
        return id
    }

    companion object { private const val SAFETY_MARGIN = 16L * 1024 * 1024 }
}
