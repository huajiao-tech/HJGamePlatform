package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.SdkError
import dev.gameplatform.sdk.internal.PackageFixtures.Item
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class PackageArchiveTest {
    @get:Rule val temp = TemporaryFolder()
    private fun archive(bytes: ByteArray): File = temp.newFile().apply { writeBytes(bytes) }.canonicalFile
    private fun destination(): File = File(temp.newFolder().canonicalFile, "extracted")
    private fun reject(bytes: ByteArray, code: SdkError.Code, game: CatalogModels.Game = PackageFixtures.game(bytes)): File {
        val output = destination()
        assertEquals(code, assertThrows(SdkError::class.java) { PackageArchive.extract(archive(bytes), output, game, 1) }.code)
        assertFalse(File(output, "ready").exists())
        return output
    }

    @Test fun extractsVerifiedBundleWithoutPublishingReadyOrLkg() {
        for (method in listOf(0, 8)) {
            val bytes = PackageFixtures.packageBytes(method = method)
            val output = destination()
            val manifest = PackageArchive.extract(archive(bytes), output, PackageFixtures.game(bytes), 1)
            assertEquals("1.0.5", manifest.version)
            for ((name, content) in PackageFixtures.bundle) assertArrayEquals(content, File(output, name).readBytes())
            assertEquals(setOf("manifest.json", "bundle"), output.list()!!.toSet())
            assertFalse(File(output, "ready").exists())
        }
    }

    @Test fun rejectsArchiveSizeAndHashBeforeCreatingDestination() {
        val bytes = PackageFixtures.packageBytes()
        val game = PackageFixtures.game(bytes)
        val artifact = game.artifacts.getValue("android")
        assertFalse(reject(bytes, SdkError.Code.PACKAGE_INTEGRITY, game.copy(artifacts = mapOf("android" to artifact.copy(size = artifact.size + 1)))).exists())
        assertFalse(reject(bytes, SdkError.Code.ARCHIVE_HASH, game.copy(artifacts = mapOf("android" to artifact.copy(sha256 = "0".repeat(64))))).exists())
    }

    @Test fun rejectsIdentityMismatchBeforeWritingFiles() {
        for ((original, replacement) in listOf("1.0.5" to "1.0.4", "android" to "ios", "Table" to "Other")) {
            val bytes = PackageFixtures.packageBytes(manifest = PackageFixtures.manifest().replace(original, replacement))
            assertFalse(reject(bytes, SdkError.Code.PACKAGE_INTEGRITY).exists())
        }
    }

    @Test fun rejectsMissingManifestMissingFilesUndeclaredFilesAndSizeMismatch() {
        assertFalse(reject(PackageFixtures.zip(PackageFixtures.bundle.map { Item(it.key, it.value) }), SdkError.Code.PACKAGE_FORMAT).exists())
        assertFalse(reject(PackageFixtures.packageBytes(PackageFixtures.bundle - "bundle/empty.txt", PackageFixtures.manifest()), SdkError.Code.PACKAGE_FORMAT).exists())
        assertFalse(reject(PackageFixtures.packageBytes(PackageFixtures.bundle + ("bundle/other.txt" to byteArrayOf()), PackageFixtures.manifest()), SdkError.Code.PACKAGE_FORMAT).exists())
        val wrongSize = PackageFixtures.manifest().replace("\"size\":0", "\"size\":1")
        assertFalse(reject(PackageFixtures.packageBytes(manifest = wrongSize), SdkError.Code.PACKAGE_FORMAT).exists())
    }

    @Test fun rejectsWrongFileHashAndDisguisedExecutableWithoutReady() {
        val wrongHash = PackageFixtures.manifest().replace(PackageFixtures.sha(PackageFixtures.bundle.getValue("bundle/index.js")), "0".repeat(64))
        reject(PackageFixtures.packageBytes(manifest = wrongHash), SdkError.Code.PACKAGE_INTEGRITY)
        reject(PackageFixtures.packageBytes(PackageFixtures.bundle + ("bundle/image.png" to byteArrayOf(0x7f, 0x45, 0x4c, 0x46))), SdkError.Code.PACKAGE_FORMAT)
    }

    @Test fun acceptsOnlyImplicitOrDeclaredAncestorDirectories() {
        val bytes = PackageFixtures.zip(listOf(Item("bundle/"), Item("manifest.json", PackageFixtures.manifest().toByteArray())) + PackageFixtures.bundle.map { Item(it.key, it.value) })
        PackageArchive.extract(archive(bytes), destination(), PackageFixtures.game(bytes), 1)
        val unexpected = PackageFixtures.zip(listOf(Item("bundle/empty/"), Item("manifest.json", PackageFixtures.manifest().toByteArray())) + PackageFixtures.bundle.map { Item(it.key, it.value) })
        assertFalse(reject(unexpected, SdkError.Code.PACKAGE_FORMAT).exists())
    }

    @Test fun neverOverwritesExistingDestinationOrFollowsItsSymlink() {
        val bytes = PackageFixtures.packageBytes()
        val source = archive(bytes)
        val output = destination().apply { mkdir() }
        val sentinel = File(output, "keep").apply { writeText("keep") }
        assertEquals(SdkError.Code.STORAGE, assertThrows(SdkError::class.java) { PackageArchive.extract(source, output, PackageFixtures.game(bytes), 1) }.code)
        assertEquals("keep", sentinel.readText())
        val link = destination()
        Files.createSymbolicLink(link.toPath(), output.toPath())
        assertEquals(SdkError.Code.STORAGE, assertThrows(SdkError::class.java) { PackageArchive.extract(source, link, PackageFixtures.game(bytes), 1) }.code)
        assertFalse(File(output, "manifest.json").exists())
        assertEquals("keep", sentinel.readText())
    }

    @Test fun rejectsSymlinkArchiveAndParentBeforeAnyOutput() {
        val bytes = PackageFixtures.packageBytes()
        val source = archive(bytes)
        val linkedArchive = File(temp.root.canonicalFile, "link.zip")
        Files.createSymbolicLink(linkedArchive.toPath(), source.toPath())
        val output = destination()
        assertEquals(SdkError.Code.STORAGE, assertThrows(SdkError::class.java) { PackageArchive.extract(linkedArchive, output, PackageFixtures.game(bytes), 1) }.code)
        assertFalse(output.exists())
        val linkedParent = File(temp.root.canonicalFile, "linked-parent")
        Files.createSymbolicLink(linkedParent.toPath(), output.parentFile!!.toPath())
        assertEquals(SdkError.Code.STORAGE, assertThrows(SdkError::class.java) { PackageArchive.extract(source, File(linkedParent, "extracted"), PackageFixtures.game(bytes), 1) }.code)
        assertFalse(output.exists())
    }

    @Test fun cancelledWorkCannotCreateDestination() {
        val bytes = PackageFixtures.packageBytes()
        val output = destination()
        val signal = object : CancellationSignal {
            override fun isCancelled() = true
            override fun onCancel(action: Runnable) = Unit
        }
        assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) { PackageArchive.extract(archive(bytes), output, PackageFixtures.game(bytes), 1, cancellation = signal) }.code)
        assertFalse(output.exists())
    }

    @Test @Config(sdk = [24, 28]) fun unsupportedApiNeverStartsArchiveOrFilesystemWork() {
        val output = destination()
        val missingSource = File(temp.root, "never-downloaded.zip")
        assertEquals(SdkError.Code.CAPABILITY_UNSUPPORTED, assertThrows(SdkError::class.java) {
            PackageArchive.extract(missingSource, output, PackageFixtures.game(byteArrayOf()), 1)
        }.code)
        assertFalse(output.exists())
    }
}
