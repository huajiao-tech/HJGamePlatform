package dev.gameplatform.sdk.internal

import android.os.Build
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.SdkError
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.FileInputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.security.MessageDigest

/**
 * Only writes a new staging/extracted directory. The caller owns its operation lease and cleanup;
 * this class never replaces a directory, publishes ready/LKG, or deletes a caller-supplied path.
 */
internal object PackageArchive {
    fun extract(archive: File, destination: File, game: CatalogModels.Game, runtimeApi: Int,
                platform: String = "android", cancellation: CancellationSignal? = null, direct: Boolean = false): GameManifest =
        process(archive, destination, game, runtimeApi, platform, cancellation, true, direct)

    /** Retained ZIP binds the on-disk manifest and all files to the signed archive SHA, including LKG. */
    fun verifyInstalled(archive: File, directory: File, game: CatalogModels.Game, runtimeApi: Int,
                        cancellation: CancellationSignal? = null, direct: Boolean = false): GameManifest =
        process(archive, directory, game, runtimeApi, "android", cancellation, false, direct)

    private fun process(archive: File, destination: File, game: CatalogModels.Game, runtimeApi: Int,
                        platform: String, cancellation: CancellationSignal?, installing: Boolean, direct: Boolean): GameManifest {
        ContentHttp.checkCancelled(cancellation)
        if (Build.VERSION.SDK_INT < 29) throw SdkError(SdkError.Code.CAPABILITY_UNSUPPORTED, "Game installation requires Android API 29 or later")
        val artifact = game.artifacts[platform] ?: throw SdkError(SdkError.Code.INCOMPATIBLE_RUNTIME, "Game has no artifact for this platform")
        try {
            requireRegular(archive)
            RandomAccessFile(archive, "r").use { file ->
                if (artifact.size !in 1..CatalogModels.MAX_ARCHIVE_BYTES || file.length() != artifact.size) {
                    throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Downloaded package size differs from catalog", true)
                }
                val digest = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(32 * 1024)
                var remaining = artifact.size
                while (remaining > 0) {
                    ContentHttp.checkCancelled(cancellation)
                    val count = minOf(buffer.size.toLong(), remaining).toInt()
                    file.readFully(buffer, 0, count)
                    digest.update(buffer, 0, count)
                    remaining -= count
                }
                if (digest.digest().hex() != artifact.sha256) throw SdkError(SdkError.Code.ARCHIVE_HASH, "Downloaded package hash is invalid", true)
                val zip = PackageZip(file, cancellation)
                val entries = zip.entries()
                val manifestEntry = entries.singleOrNull { it.name == "manifest.json" }
                    ?: throw SdkError(SdkError.Code.PACKAGE_FORMAT, "Package manifest is missing")
                val bytes = ByteArrayOutputStream().use { output ->
                    zip.consume(manifestEntry) { chunk, count -> output.write(chunk, 0, count) }
                    output.toByteArray()
                }
                val manifest = GameManifest.parse(bytes)
                manifest.requireIdentity(game, artifact, runtimeApi, platform, direct)
                val files = entries.filter { !it.directory && it.name != "manifest.json" }
                PackagePaths.check(files.map { it.path }.toSet() == manifest.files.keys, "ZIP files differ from manifest")
                for (entry in files) PackagePaths.check(entry.size == manifest.files.getValue(entry.path).size, "ZIP size differs from manifest")
                for (entry in entries.filter { it.directory }) {
                    PackagePaths.check(files.any { it.path.startsWith(entry.path + "/") }, "Undeclared empty ZIP directory")
                    zip.consume(entry) { _, _ -> error("Nonempty directory rejected by index") }
                }
                ContentHttp.checkCancelled(cancellation)
                // The store supplies an already canonical App-private parent. No path is accepted
                // from a manifest as an install root; the output directory must not preexist.
                val parent = destination.parentFile ?: throw IOException("Staging parent is missing")
                if (parent.canonicalFile != parent.absoluteFile || !OsConstants.S_ISDIR(Os.lstat(parent.path).st_mode)) {
                    throw IOException("Staging parent is not a canonical directory")
                }
                if (installing) {
                    if (destination.exists() || destination.canonicalFile != destination.absoluteFile) {
                        throw IOException("Staging destination already exists or aliases another path")
                    }
                    Os.mkdir(destination.path, 448) // 0700; EEXIST also rejects dangling symlinks.
                    writeNew(destination, "manifest.json", cancellation) { sink -> sink.write(bytes) }
                } else {
                    requireInstalledTree(destination, manifest.files.keys + "manifest.json")
                    FileInputStream(File(destination, "manifest.json")).use { input ->
                        compare(input, bytes, bytes.size)
                        if (input.read() != -1) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Installed manifest has extra bytes")
                    }
                }
                for (entry in files) {
                    ContentHttp.checkCancelled(cancellation)
                    var actualHash = ""
                    if (installing) {
                        writeNew(destination, entry.path, cancellation) { sink ->
                            actualHash = zip.consume(entry) { chunk, count -> sink.write(chunk, 0, count) }
                        }
                    } else {
                        FileInputStream(File(destination, entry.path)).use { input ->
                            actualHash = zip.consume(entry) { chunk, count -> compare(input, chunk, count) }
                            if (input.read() != -1) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Installed file has extra bytes")
                        }
                    }
                    if (actualHash != manifest.files.getValue(entry.path).sha256) {
                        throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Package file hash differs from manifest")
                    }
                }
                if (file.length() != artifact.size) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Archive changed during verification")
                ContentHttp.checkCancelled(cancellation)
                return manifest
            }
        } catch (error: ErrnoException) {
            ContentHttp.checkCancelled(cancellation)
            throw SdkError(SdkError.Code.STORAGE, "Cannot access package staging", true, error)
        } catch (error: IOException) {
            ContentHttp.checkCancelled(cancellation)
            throw SdkError(SdkError.Code.STORAGE, "Package storage failed", true, error)
        }
    }

    private fun requireRegular(file: File) {
        if (file.canonicalFile != file.absoluteFile || !OsConstants.S_ISREG(Os.lstat(file.path).st_mode)) {
            throw IOException("Archive is not a canonical regular file")
        }
    }

    private fun requireInstalledTree(root: File, expected: Set<String>) {
        val found = hashSetOf<String>()
        var entries = 0
        fun visit(file: File) {
            if (++entries > GameManifest.MAX_ENTRIES * 32 || file.canonicalFile != file.absoluteFile) {
                throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Invalid installed content tree")
            }
            val mode = Os.lstat(file.path).st_mode
            if (OsConstants.S_ISDIR(mode)) {
                val children = file.listFiles() ?: throw IOException("Cannot read installed content directory")
                for (child in children) visit(child)
            } else {
                requireRegular(file)
                found.add(file.relativeTo(root).invariantSeparatorsPath)
            }
        }
        if (root.canonicalFile != root.absoluteFile || !OsConstants.S_ISDIR(Os.lstat(root.path).st_mode)) throw IOException("Invalid installed content root")
        visit(root)
        if (found != expected) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Installed files differ from signed archive")
    }

    private fun compare(input: FileInputStream, expected: ByteArray, count: Int) {
        val actual = ByteArray(count)
        var offset = 0
        while (offset < count) {
            val read = input.read(actual, offset, count - offset)
            if (read < 0) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Installed file is truncated")
            offset += read
        }
        for (index in 0 until count) if (actual[index] != expected[index]) {
            throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Installed file differs from signed archive")
        }
    }

    private fun writeNew(root: File, path: String, cancellation: CancellationSignal?, write: (FileOutputStream) -> Unit) {
        ContentHttp.checkCancelled(cancellation)
        val output = File(root, path)
        var parent = root
        for (part in path.split('/').dropLast(1)) {
            parent = File(parent, part)
            try { Os.mkdir(parent.path, 448) } catch (error: ErrnoException) {
                if (error.errno != OsConstants.EEXIST) throw error
            }
            if (!OsConstants.S_ISDIR(Os.lstat(parent.path).st_mode)) throw IOException("Staging contains a link or special directory")
        }
        val closeOnExec = if (Build.VERSION.SDK_INT >= 27) OsConstants.O_CLOEXEC
            else throw SdkError(SdkError.Code.CAPABILITY_UNSUPPORTED, "Secure game installation is unsupported")
        val descriptor = Os.open(output.path, OsConstants.O_WRONLY or OsConstants.O_CREAT or OsConstants.O_EXCL or OsConstants.O_NOFOLLOW or closeOnExec, 384) // 0600
        FileOutputStream(descriptor).use { sink ->
            write(sink)
            ContentHttp.checkCancelled(cancellation)
            sink.fd.sync()
        }
    }

    private fun ByteArray.hex(): String = joinToString("") { "%02x".format(it.toInt() and 255) }
}
