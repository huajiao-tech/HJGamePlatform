package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.SdkError
import java.io.EOFException
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.zip.CRC32
import java.util.zip.DataFormatException
import java.util.zip.Inflater

/**
 * Narrow, single-disk Store/Deflate reader. Both ZIP headers describe the same bytes;
 * no ZipFile/ZipInputStream name, mode or descriptor interpretation is delegated twice.
 * Record layout: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT §4.3.
 */
internal class PackageZip(private val file: RandomAccessFile, private val cancellation: CancellationSignal?) {
    data class Entry(val name: String, val path: String, val directory: Boolean, val flags: Int, val method: Int,
                     val version: Int, val crc: Long, val compressed: Long, val size: Long, val localOffset: Long,
                     var dataOffset: Long = 0)

    fun entries(): List<Entry> = formatErrors {
        checkCancelled()
        val length = file.length()
        check(length in 22..CatalogModels.MAX_ARCHIVE_BYTES, "Invalid ZIP length")
        val tailStart = maxOf(0L, length - 65557)
        file.seek(tailStart)
        val tail = read((length - tailStart).toInt())
        val end = (tail.size - 22 downTo 0).firstOrNull {
            tail.u32(it) == 0x06054b50L && it + 22 + tail.u16(it + 20) == tail.size
        } ?: bad("ZIP end directory is missing")
        check(tail.u16(end + 4) == 0 && tail.u16(end + 6) == 0, "Split ZIP is forbidden")
        val count = tail.u16(end + 10)
        check(count in 1..GameManifest.MAX_ENTRIES && count == tail.u16(end + 8), "Invalid ZIP entry count")
        val directorySize = tail.u32(end + 12)
        val directoryOffset = tail.u32(end + 16)
        check(directoryOffset > 0 && directoryOffset + directorySize == tailStart + end, "Invalid ZIP directory bounds")
        file.seek(directoryOffset)
        val entries = arrayListOf<Entry>()
        val paths = hashMapOf<String, Boolean>()
        var expanded = 0L
        repeat(count) {
            checkCancelled()
            check(file.filePointer + 46 <= directoryOffset + directorySize, "Truncated ZIP directory")
            val header = read(46)
            check(header.u32(0) == 0x02014b50L, "Invalid ZIP directory record")
            val flags = header.u16(8)
            val method = header.u16(10)
            val version = header.u16(6)
            check(method == 0 || method == 8, "Unsupported ZIP compression")
            check(version in 10..20 && (method == 0 || version == 20), "Unsupported ZIP version")
            val allowedFlags = 0x800 or 8 or if (method == 8) 6 else 0
            check(flags and allowedFlags.inv() == 0, "Encrypted or unsupported ZIP flags")
            val compressed = header.u32(20)
            val size = header.u32(24)
            check(size <= GameManifest.MAX_FILE_BYTES && compressed <= CatalogModels.MAX_ARCHIVE_BYTES, "ZIP file exceeds size limit")
            check(method != 0 || compressed == size, "Stored ZIP size mismatch")
            expanded += size
            check(expanded <= GameManifest.MAX_EXPANDED_BYTES, "Expanded ZIP exceeds size limit")
            check(header.u16(34) == 0, "Split ZIP entry is forbidden")
            val nameLength = header.u16(28)
            val extraLength = header.u16(30)
            val commentLength = header.u16(32)
            check(nameLength > 0 && file.filePointer + nameLength + extraLength + commentLength <= directoryOffset + directorySize, "Invalid ZIP variable fields")
            val rawName = read(nameLength)
            // Publisher uses UTF-8. Unflagged ASCII is equivalent; legacy code pages are not guessed.
            check(flags and 0x800 != 0 || rawName.all { it >= 0 }, "Ambiguous ZIP filename encoding")
            val name = ContentJson.utf8(rawName)
            val directory = name.endsWith('/')
            val path = PackagePaths.validate(name, directory)
            val key = PackagePaths.collisionKey(path)
            check(paths.put(key, directory) == null, "Duplicate ZIP path")
            val external = header.u32(38)
            val type = ((external ushr 16).toInt() and 0xf000)
            check(type == 0 || type == (if (directory) 0x4000 else 0x8000), "ZIP links and special files are forbidden")
            check(external and 0x10L == 0L || directory, "Inconsistent ZIP directory attribute")
            check(!directory || (size == 0L && header.u32(16) == 0L), "ZIP directory contains data")
            validateExtra(read(extraLength))
            file.seek(file.filePointer + commentLength)
            entries.add(Entry(name, path, directory, flags, method, version, header.u32(16), compressed, size, header.u32(42)))
        }
        check(file.filePointer == directoryOffset + directorySize, "Unexpected ZIP directory data")
        for (path in paths.keys) {
            var parent = path.substringBeforeLast('/', "")
            while (parent.isNotEmpty()) {
                check(paths[parent] != false, "ZIP file shadows a directory")
                parent = parent.substringBeforeLast('/', "")
            }
        }
        val ordered = entries.sortedBy { it.localOffset }
        check(ordered.first().localOffset == 0L, "Self-extracting ZIP is forbidden")
        ordered.forEachIndexed { index, entry ->
            checkCancelled()
            val next = ordered.getOrNull(index + 1)?.localOffset ?: directoryOffset
            check(entry.localOffset + 30 <= next && next <= directoryOffset, "Overlapping ZIP entries")
            file.seek(entry.localOffset)
            val local = read(30)
            check(local.u32(0) == 0x04034b50L && local.u16(4) == entry.version && local.u16(6) == entry.flags && local.u16(8) == entry.method, "ZIP local header differs from directory")
            val nameLength = local.u16(26)
            val extraLength = local.u16(28)
            check(file.filePointer + nameLength + extraLength <= next, "Truncated ZIP local fields")
            check(read(nameLength).contentEquals(entry.name.toByteArray(Charsets.UTF_8)), "ZIP local filename differs from directory")
            validateExtra(read(extraLength))
            entry.dataOffset = file.filePointer
            val dataEnd = entry.dataOffset + entry.compressed
            check(dataEnd <= next, "ZIP compressed data overlaps another record")
            val descriptor = entry.flags and 8 != 0
            val expected = longArrayOf(entry.crc, entry.compressed, entry.size)
            val localValues = longArrayOf(local.u32(14), local.u32(18), local.u32(22))
            check(localValues.indices.all { localValues[it] == expected[it] || (descriptor && localValues[it] == 0L) }, "ZIP local sizes or CRC differ from directory")
            if (descriptor) {
                val bytes = next - dataEnd
                check(bytes == 12L || bytes == 16L, "Invalid ZIP data descriptor size")
                file.seek(dataEnd)
                val record = read(bytes.toInt())
                val start = if (bytes == 16L) { check(record.u32(0) == 0x08074b50L, "Invalid ZIP data descriptor"); 4 } else 0
                check(expected.indices.all { record.u32(start + 4 * it) == expected[it] }, "ZIP data descriptor differs from directory")
            } else check(dataEnd == next, "Unclaimed ZIP data")
        }
        entries
    }

    /** Streams at most the already bounded declared size; checks actual size, CRC and compression. */
    fun consume(entry: Entry, sink: (ByteArray, Int) -> Unit): String = formatErrors {
        checkCancelled()
        file.seek(entry.dataOffset)
        val digest = MessageDigest.getInstance("SHA-256")
        val crc = CRC32()
        val prefix = ByteArray(8)
        var prefixSize = 0
        var written = 0L
        fun emit(bytes: ByteArray, count: Int) {
            checkCancelled()
            written += count
            check(written <= entry.size && written <= GameManifest.MAX_FILE_BYTES, "ZIP entry expands beyond declared limit")
            val copy = minOf(prefix.size - prefixSize, count)
            bytes.copyInto(prefix, prefixSize, 0, copy)
            prefixSize += copy
            crc.update(bytes, 0, count)
            digest.update(bytes, 0, count)
            sink(bytes, count)
            checkCancelled()
        }
        val input = ByteArray(32 * 1024)
        var remaining = entry.compressed
        if (entry.method == 0) {
            while (remaining > 0) {
                checkCancelled()
                val count = minOf(input.size.toLong(), remaining).toInt()
                file.readFully(input, 0, count)
                remaining -= count
                emit(input, count)
            }
        } else {
            val inflater = Inflater(true)
            val output = ByteArray(32 * 1024)
            try {
                while (!inflater.finished()) {
                    checkCancelled()
                    if (inflater.needsInput()) {
                        check(remaining > 0, "Truncated deflate stream")
                        val count = minOf(input.size.toLong(), remaining).toInt()
                        file.readFully(input, 0, count)
                        remaining -= count
                        inflater.setInput(input, 0, count)
                    }
                    val count = inflater.inflate(output)
                    if (count > 0) emit(output, count)
                    else check(inflater.finished() || (inflater.needsInput() && !inflater.needsDictionary()), "Invalid deflate stream")
                }
                check(remaining == 0L && inflater.bytesRead == entry.compressed, "Trailing deflate data")
            } finally { inflater.end() }
        }
        check(written == entry.size, "ZIP entry size mismatch")
        if (crc.value != entry.crc) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "ZIP entry CRC mismatch")
        check(!executable(prefix, prefixSize), "Package contains native executable content")
        checkCancelled()
        digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
    }

    private fun executable(prefix: ByteArray, length: Int): Boolean {
        if (length < 4) return false
        val magic = prefix.u32(0)
        return magic in setOf(0x464c457fL, 0x0a786564L, 0x78656463L, 0x6d736100L, // ELF, dex, compact dex, Wasm
            0xfeedfaceL, 0xcefaedfeL, 0xfeedfacfL, 0xcffaedfeL, 0xcafebabeL, 0xbebafecaL,
            0xcafebabfL, 0xbfbafecaL) // Mach-O, universal binary, Java class
    }

    private fun validateExtra(bytes: ByteArray) {
        var offset = 0
        while (offset < bytes.size) {
            check(offset + 4 <= bytes.size, "Truncated ZIP extra field")
            val id = bytes.u16(offset)
            val size = bytes.u16(offset + 2)
            check(id != 1 && id != 0x9901, "ZIP64 and encrypted ZIP are forbidden")
            offset += 4 + size
            check(offset <= bytes.size, "Truncated ZIP extra field")
        }
    }

    private fun read(count: Int): ByteArray = ByteArray(count).also(file::readFully)
    private fun checkCancelled() = ContentHttp.checkCancelled(cancellation)
    private fun check(valid: Boolean, message: String) = PackagePaths.check(valid, message)
    private fun bad(message: String): Nothing = throw SdkError(SdkError.Code.PACKAGE_FORMAT, message)
    private inline fun <T> formatErrors(action: () -> T): T = try { action() }
        catch (error: EOFException) { throw SdkError(SdkError.Code.PACKAGE_FORMAT, "Truncated ZIP", false, error) }
        catch (error: DataFormatException) { throw SdkError(SdkError.Code.PACKAGE_FORMAT, "Invalid deflate data", false, error) }
        catch (error: java.nio.charset.CharacterCodingException) { throw SdkError(SdkError.Code.PACKAGE_FORMAT, "Invalid UTF-8 ZIP name", false, error) }
}

private fun ByteArray.u16(at: Int): Int = (this[at].toInt() and 255) or ((this[at + 1].toInt() and 255) shl 8)
private fun ByteArray.u32(at: Int): Long = u16(at).toLong() or (u16(at + 2).toLong() shl 16)
