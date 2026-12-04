package dev.gameplatform.sdk.internal

import android.annotation.TargetApi
import android.os.Build
import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.SdkError
import java.io.Closeable
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.channels.FileLock
import java.nio.channels.OverlappingFileLockException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.nio.file.StandardOpenOption.*
import java.nio.file.attribute.PosixFilePermissions
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock

/** App-private disk primitives. All calls run on delivery I/O, including lock acquisition. */
@TargetApi(29)
internal class ContentDisk(directory: File) {
    val root: File
    private val localLock: ReentrantLock

    init {
        if (Build.VERSION.SDK_INT < 29) throw SdkError(SdkError.Code.CAPABILITY_UNSUPPORTED, "Game cache requires Android API 29 or later")
        root = directory.absoluteFile
        if (root.canonicalFile != root) throw storage("Cache root aliases another path")
        directory(root)
        localLock = locks.computeIfAbsent(root.path) { ReentrantLock() }
    }

    fun <T> locked(cancellation: CancellationSignal? = null, action: () -> T): T = storageErrors {
        while (!localLock.tryLock(50, TimeUnit.MILLISECONDS)) ContentHttp.checkCancelled(cancellation)
        try {
            ContentHttp.checkCancelled(cancellation)
            val channel = openLock(File(root, "metadata.lock"))
            channel.use {
                var acquired: FileLock? = null
                while (acquired == null) {
                    ContentHttp.checkCancelled(cancellation)
                    acquired = try { channel.tryLock() } catch (_: OverlappingFileLockException) { null }
                    if (acquired == null) Thread.sleep(25)
                }
                acquired.use {
                    ContentHttp.checkCancelled(cancellation)
                    action()
                }
            }
        } finally { localLock.unlock() }
    }

    /** Must be called while metadata.lock is held. A lease has to outlive every reader/writer. */
    fun tryLease(file: File, shared: Boolean = false): Lease? {
        val channel = openLock(file)
        val lock = try { channel.tryLock(0L, Long.MAX_VALUE, shared) } catch (_: OverlappingFileLockException) { null }
        if (lock == null) { channel.close(); return null }
        return Lease(channel, lock)
    }

    class Lease(private val channel: FileChannel, private val lock: FileLock) : Closeable {
        private val closed = AtomicClose()
        override fun close() = closed.once { try { lock.release() } finally { channel.close() } }
    }

    fun directory(file: File) {
        if (file.canonicalFile != file.absoluteFile) throw storage("Cache directory aliases another path")
        if (!Files.exists(file.toPath(), NOFOLLOW_LINKS)) {
            Files.createDirectory(file.toPath(), PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")))
        }
        if (!Files.isDirectory(file.toPath(), NOFOLLOW_LINKS)) throw storage("Cache directory is not a directory")
    }

    fun read(file: File, maximum: Long): ByteArray {
        regular(file)
        val size = Files.size(file.toPath())
        if (size !in 0..maximum) throw storage("Cache metadata exceeds its size limit")
        FileChannel.open(file.toPath(), READ, NOFOLLOW_LINKS).use { channel ->
            val bytes = ByteArray(size.toInt())
            val buffer = ByteBuffer.wrap(bytes)
            while (buffer.hasRemaining()) if (channel.read(buffer) < 0) throw storage("Cache file was truncated")
            if (channel.read(ByteBuffer.allocate(1)) != -1) throw storage("Cache file changed during read")
            return bytes
        }
    }

    fun atomic(file: File, bytes: ByteArray, cancellation: CancellationSignal? = null) {
        val parent = file.parentFile ?: throw storage("Cache file has no parent")
        val temporary = File(parent, ".tmp-${UUID.randomUUID()}")
        try {
            FileChannel.open(temporary.toPath(), setOf(CREATE_NEW, WRITE, NOFOLLOW_LINKS),
                PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------"))).use { channel ->
                val buffer = ByteBuffer.wrap(bytes)
                while (buffer.hasRemaining()) { ContentHttp.checkCancelled(cancellation); channel.write(buffer) }
                channel.force(true)
            }
            ContentHttp.checkCancelled(cancellation)
            // This atomic rename is the commit point. Cancellation is checked after the lock and
            // immediately before it; an already committed rename is never rolled back on destroy.
            Files.move(temporary.toPath(), file.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
            sync(parent)
        } finally { Files.deleteIfExists(temporary.toPath()) }
    }

    fun move(source: File, destination: File, cancellation: CancellationSignal?) {
        ContentHttp.checkCancelled(cancellation)
        if (Files.exists(destination.toPath(), NOFOLLOW_LINKS)) throw storage("Cache destination already exists")
        Files.move(source.toPath(), destination.toPath(), ATOMIC_MOVE)
        sync(destination.parentFile ?: throw storage("Cache destination has no parent"))
        if (source.parentFile != destination.parentFile) sync(source.parentFile ?: throw storage("Cache source has no parent"))
    }

    fun sync(directory: File) { FileChannel.open(directory.toPath(), READ, NOFOLLOW_LINKS).use { it.force(true) } }

    fun regular(file: File) {
        if (file.canonicalFile != file.absoluteFile || !Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS)) {
            throw storage("Cache file is not a canonical regular file")
        }
    }

    fun removeTree(file: File) {
        require(file.absoluteFile != root && file.toPath().startsWith(root.toPath()))
        // Never follows a symlink, including a broken link left by a damaged cache.
        if (Files.isDirectory(file.toPath(), NOFOLLOW_LINKS)) children(file).forEach(::removeTree)
        Files.deleteIfExists(file.toPath())
    }

    fun children(directory: File): List<File> = directory.listFiles()?.toList() ?: throw storage("Cannot list cache directory")

    fun bytes(file: File): Long = if (Files.isDirectory(file.toPath(), NOFOLLOW_LINKS)) children(file).sumOf(::bytes)
        else if (Files.isRegularFile(file.toPath(), NOFOLLOW_LINKS)) Files.size(file.toPath()) else 0

    private fun openLock(file: File): FileChannel {
        if (file.canonicalFile != file.absoluteFile) throw storage("Cache lock aliases another path")
        return FileChannel.open(file.toPath(), setOf(CREATE, READ, WRITE, NOFOLLOW_LINKS),
            PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")))
    }

    companion object {
        private val locks = ConcurrentHashMap<String, ReentrantLock>()
        fun sha(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).hex()
        fun ByteArray.hex(): String = joinToString("") { "%02x".format(it.toInt() and 255) }
        fun storage(message: String, cause: Throwable? = null) = SdkError(SdkError.Code.STORAGE, message, true, cause)
        fun <T> storageErrors(action: () -> T): T = try { action() } catch (failure: IOException) {
            throw storage("Content cache I/O failed", failure)
        } catch (failure: InterruptedException) {
            Thread.currentThread().interrupt()
            throw SdkError(SdkError.Code.CANCELLED, "Content operation interrupted", false, failure)
        }
    }
}

internal class AtomicClose {
    private val value = java.util.concurrent.atomic.AtomicBoolean()
    fun once(action: () -> Unit) { if (value.compareAndSet(false, true)) action() }
}
