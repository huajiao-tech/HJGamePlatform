package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.SdkError
import dev.gameplatform.sdk.internal.PackageFixtures.Item
import dev.gameplatform.sdk.internal.PackageFixtures.centralOffset
import dev.gameplatform.sdk.internal.PackageFixtures.setLe
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream
import java.io.RandomAccessFile
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class PackageZipTest {
    @get:Rule val temp = TemporaryFolder()
    private fun inspect(bytes: ByteArray, signal: CancellationSignal? = null, consume: Boolean = true): List<PackageZip.Entry> {
        val archive = temp.newFile().apply { writeBytes(bytes) }
        return RandomAccessFile(archive, "r").use { file ->
            val zip = PackageZip(file, signal)
            zip.entries().also { entries -> if (consume) entries.forEach { entry -> zip.consume(entry) { _, _ -> } } }
        }
    }
    private fun reject(bytes: ByteArray, code: SdkError.Code = SdkError.Code.PACKAGE_FORMAT) {
        assertEquals(code, assertThrows(SdkError::class.java) { inspect(bytes) }.code)
    }

    @Test fun acceptsStoreDeflateZeroFilesAndBothDescriptorForms() {
        val bytes = "content".repeat(10_000).toByteArray()
        for (method in listOf(0, 8)) for (descriptor in listOf(0, 8)) for (signature in listOf(false, true)) {
            val items = listOf(Item("bundle/", method = method), Item("bundle/index.js", bytes, method, flags = 0x800 or descriptor, descriptorSignature = signature), Item("bundle/empty", method = method))
            val entries = inspect(PackageFixtures.zip(items, "comment".toByteArray()))
            assertEquals(3, entries.size)
            assertEquals(bytes.size.toLong(), entries[1].size)
        }
        assertEquals(1, inspect(PackageFixtures.zip(listOf(Item("bundle/ascii", flags = 0)))).size)
        assertEquals(1, inspect(PackageFixtures.zip(listOf(Item("bundle/中文.png")))).size)
    }

    @Test fun acceptsRealJdkZipOutputAndChecksExtractedBytesAndHash() {
        val content = "test content".repeat(10_000).toByteArray()
        val bytes = ByteArrayOutputStream().use { output ->
            ZipOutputStream(output).use { zip -> zip.putNextEntry(ZipEntry("bundle/index.js")); zip.write(content); zip.closeEntry() }
            output.toByteArray()
        }
        val archive = temp.newFile().apply { writeBytes(bytes) }
        RandomAccessFile(archive, "r").use { file ->
            val zip = PackageZip(file, null)
            val output = ByteArrayOutputStream()
            val hash = zip.consume(zip.entries().single()) { chunk, count -> output.write(chunk, 0, count) }
            assertArrayEquals(content, output.toByteArray())
            assertEquals(PackageFixtures.sha(content), hash)
        }
    }

    @Test fun rejectsUnsafeAndUndeclaredRootPathsBeforeExtraction() {
        for (path in listOf("../x", "bundle/../x", "bundle//x", "bundle/./x", "bundle/a\\b", "bundle/a\u0000b", "bundle/C:x", "/bundle/x", "other.txt", "bundle/x.dex", "bundle/x.framework/y")) {
            reject(PackageFixtures.zip(listOf(Item(path))))
        }
        reject(PackageFixtures.zip(listOf(Item("bundle/é", flags = 0))))
    }

    @Test fun rejectsDuplicateAliasesAndFileDirectoryConflicts() {
        for (names in listOf(listOf("bundle/x", "bundle/x"), listOf("bundle/X", "bundle/x"), listOf("bundle/é", "bundle/e\u0301"),
            listOf("bundle/x", "bundle/x/"), listOf("bundle/x", "bundle/x/child"))) {
            reject(PackageFixtures.zip(names.map { Item(it) }))
        }
    }

    @Test fun rejectsLinksSpecialFilesAndInconsistentDirectoryMode() {
        for (mode in listOf(0xa1ff, 0x11ff, 0x21ff, 0x61ff, 0xc1ff, 0x41ed)) reject(PackageFixtures.zip(listOf(Item("bundle/x", mode = mode))))
        reject(PackageFixtures.zip(listOf(Item("bundle/", "x".toByteArray()))))
        reject(PackageFixtures.zip(listOf(Item("bundle/", mode = 0x81a4))))
    }

    @Test fun rejectsNativeMagicEvenWhenExtensionIsAnImage() {
        val magics = listOf(byteArrayOf(0x7f, 0x45, 0x4c, 0x46), "dex\n".toByteArray(), "cdex".toByteArray(), byteArrayOf(0, 0x61, 0x73, 0x6d),
            byteArrayOf(0xcf.toByte(), 0xfa.toByte(), 0xed.toByte(), 0xfe.toByte()), byteArrayOf(0xca.toByte(), 0xfe.toByte(), 0xba.toByte(), 0xbe.toByte()))
        for (magic in magics) reject(PackageFixtures.zip(listOf(Item("bundle/image.png", magic + ByteArray(20), 8))))
    }

    @Test fun rejectsLocalHeaderFilenameFlagsSizesAndCrcDisagreement() {
        reject(PackageFixtures.zip(listOf(Item("bundle/safe", localName = "../escaped"))))
        val valid = PackageFixtures.zip(listOf(Item("bundle/safe", "x".toByteArray())))
        for ((offset, value, count) in listOf(Triple(4, 20L, 2), Triple(6, 0L, 2), Triple(8, 8L, 2), Triple(14, 0L, 4), Triple(18, 2L, 4), Triple(22, 2L, 4))) {
            reject(valid.copyOf().also { it.setLe(offset, value, count) })
        }
    }

    @Test fun rejectsEncryptionZip64UnsupportedMethodsAndMalformedExtraFields() {
        for (flags in listOf(1, 64, 0x2000, 0x1000, 0x4000)) reject(PackageFixtures.zip(listOf(Item("bundle/x", flags = flags))))
        for (method in listOf(12, 14, 99)) reject(PackageFixtures.zip(listOf(Item("bundle/x", method = method))))
        for (extra in listOf(byteArrayOf(1, 0, 0, 0), byteArrayOf(1, 0), byteArrayOf(2, 0, 8, 0), byteArrayOf(1, 0x99.toByte(), 0, 0))) {
            reject(PackageFixtures.zip(listOf(Item("bundle/x", extra = extra))))
            reject(PackageFixtures.zip(listOf(Item("bundle/x", localExtra = extra))))
        }
        val valid = PackageFixtures.zip(listOf(Item("bundle/x")))
        reject(valid.copyOf().also { it.setLe(it.centralOffset() + 6, 45, 2) })
        reject(valid.copyOf().also { it.setLe(it.centralOffset() + 42, 0xffffffffL, 4) })
    }

    @Test fun rejectsTruncationTrailersSplitDisksAndDirectoryMismatches() {
        val valid = PackageFixtures.zip(listOf(Item("bundle/x")))
        for (length in listOf(0, 21, valid.size - 1, valid.size - 22)) reject(valid.copyOf(length))
        reject(valid + byteArrayOf(0))
        val end = valid.size - 22
        for ((offset, value, count) in listOf(Triple(end + 4, 1L, 2), Triple(end + 6, 1L, 2), Triple(end + 8, 2L, 2),
            Triple(end + 10, 1025L, 2), Triple(end + 12, 1L, 4), Triple(end + 16, 1L, 4), Triple(end + 20, 1L, 2))) {
            reject(valid.copyOf().also { it.setLe(offset, value, count) })
        }
        reject(valid.copyOf().also { it.setLe(it.centralOffset() + 34, 1, 2) })
    }

    @Test fun rejectsOverlappingRecordsAndSelfExtractingPrefixes() {
        val valid = PackageFixtures.zip(listOf(Item("bundle/a"), Item("bundle/b")))
        val first = valid.centralOffset()
        val second = first + 46 + "bundle/a".length
        reject(valid.copyOf().also { it.setLe(second + 42, 0L, 4) })
        reject(valid.copyOf().also { it.setLe(first + 42, 1L, 4) })
        reject(byteArrayOf(1) + valid)
    }

    @Test fun rejectsDescriptorCrcAndCompressedStreamTrailers() {
        val bytes = PackageFixtures.zip(listOf(Item("bundle/x", "content".toByteArray(), 8, flags = 0x808)))
        reject(bytes.copyOf().also { it.setLe(it.centralOffset() - 12, 0, 4) })
        reject(PackageFixtures.zip(listOf(Item("bundle/x", "content".toByteArray(), 8, compressedOverride = PackageFixtures.deflate("content".toByteArray()) + 0))))
        reject(PackageFixtures.zip(listOf(Item("bundle/x", "content".toByteArray(), 8, compressedOverride = byteArrayOf(0)))))
        reject(PackageFixtures.zip(listOf(Item("bundle/x", "content".toByteArray(), 8, crc = 0))), SdkError.Code.PACKAGE_INTEGRITY)
    }

    @Test fun boundsDeclaredAndActualExpandedBytesAndEntryCount() {
        reject(PackageFixtures.zip(listOf(Item("bundle/x", method = 8, declaredSize = GameManifest.MAX_FILE_BYTES + 1))))
        reject(PackageFixtures.zip((1..5).map { Item("bundle/x$it", method = 8, declaredSize = GameManifest.MAX_FILE_BYTES) }))
        reject(PackageFixtures.zip((1..1025).map { Item("bundle/x$it") }))
        // Highly compressible data cannot use a small directory size to evade the streaming bound.
        reject(PackageFixtures.zip(listOf(Item("bundle/x", ByteArray(1024 * 1024), 8, declaredSize = 1))))
        reject(PackageFixtures.zip(listOf(Item("bundle/x", "x".toByteArray(), 8, declaredSize = 2))))
    }

    @Test fun cancellationStopsIndexAndStreamingIncludingConsumerReentrancy() {
        val bytes = PackageFixtures.zip(listOf(Item("bundle/x", ByteArray(200_000), 8)))
        var cancelled = true
        val signal = object : CancellationSignal {
            override fun isCancelled() = cancelled
            override fun onCancel(action: Runnable) = Unit
        }
        assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) { inspect(bytes, signal) }.code)
        cancelled = false
        val archive = temp.newFile().apply { writeBytes(bytes) }
        RandomAccessFile(archive, "r").use { file ->
            val zip = PackageZip(file, signal)
            val entry = zip.entries().single()
            var writes = 0
            assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) {
                zip.consume(entry) { _, _ -> writes++; cancelled = true }
            }.code)
            assertEquals(1, writes)
        }
    }

    @Test fun deterministicMalformedHeadersNeverEscapeAsAnUnclassifiedCrash() {
        val valid = PackageFixtures.zip(listOf(Item("manifest.json", "{}".toByteArray()), Item("bundle/index.js", "// test".toByteArray(), 8)))
        val random = java.util.Random(0x484a47414d45L)
        repeat(500) {
            val mutated = valid.copyOf()
            repeat(1 + random.nextInt(4)) { mutated[random.nextInt(mutated.size)] = random.nextInt(256).toByte() }
            val failure = runCatching { inspect(mutated) }.exceptionOrNull()
            assertTrue("Unexpected parser failure: $failure", failure == null || failure is SdkError)
        }
    }
}
