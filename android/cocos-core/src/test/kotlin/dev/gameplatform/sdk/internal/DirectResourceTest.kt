package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.net.URI
import org.json.JSONObject

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class DirectResourceTest {
    @get:Rule val temporary = TemporaryFolder()
    private var bytes = PackageFixtures.packageBytes()
    private var downloads = 0
    private val disk by lazy { ContentDisk(File(temporary.root.canonicalFile, "direct")) }
    private val config by lazy { SdkConfig.Builder().catalogProvider { _, _ -> error("Direct loading must never fetch a catalog") }
        .packageTransport { _, _, target, progress -> downloads++; target.writeBytes(bytes); progress.onBytes(bytes.size.toLong(), bytes.size.toLong()) }.build() }
    private val engine by lazy { DeliveryEngine(config, null, PackageStore(disk, null)) {} }
    private fun request(authorized: ByteArray = bytes, game: String = "billiards") = GameRequest(game, "direct-entry").also {
        it.contentSource = ResolvedContent(URI("https://example.test/resource.zip"), authorized.size.toLong(), PackageFixtures.sha(authorized), "android")
    }
    @Test fun hashBoundManifestSelectsBundleAndCacheRetainsLeaseWithoutCatalog() {
        val request = request()
        val installed = engine.prepare(request, OperationToken()) { _, _, _ -> }.installed
        assertTrue(installed.selection.direct); assertEquals("Table", installed.manifest.scene); assertEquals("1.0.5", installed.manifest.version)
        engine.markReady(installed, OperationToken()); assertFalse(File(disk.root, "catalogs").exists())
        assertThrows(SdkError::class.java) { engine.prepare(request, OperationToken()) { _, _, _ -> } }
        val directory = installed.directory
        installed.close()
        val second = engine.prepare(request, OperationToken()) { _, _, _ -> }.installed
        assertEquals(1, downloads); assertEquals(directory, second.directory)
        second.close()
        assertThrows(SdkError::class.java) { engine.fallback("billiards", OperationToken(), SdkError(SdkError.Code.RUNTIME_START,"failed"), "x") }
    }
    @Test fun changedHashCannotRunOldCacheOrCatalogFallback() {
        val old = engine.prepare(request(), OperationToken()) { _, _, _ -> }.installed
        engine.markReady(old, OperationToken()); old.close()
        val authorized = bytes.clone().apply { this[lastIndex] = (this[lastIndex].toInt() xor 1).toByte() }
        val failure = assertThrows(SdkError::class.java) { engine.prepare(request(authorized), OperationToken()) { _, _, _ -> } }
        assertEquals(SdkError.Code.ARCHIVE_HASH, failure.code)
    }
    @Test fun authenticatedHashDoesNotReplaceGamePlatformAndZipChecks() {
        for (manifest in listOf(PackageFixtures.manifest().replace("\"android\"","\"ios\""),
            PackageFixtures.manifest().replace("\"gameId\":\"billiards\"","\"gameId\":\"wrong\""))) {
            bytes = PackageFixtures.packageBytes(manifest=manifest)
            assertEquals(SdkError.Code.PACKAGE_INTEGRITY, assertThrows(SdkError::class.java) { engine.prepare(request(), OperationToken()) { _, _, _ -> } }.code)
        }
        bytes = PackageFixtures.zip(listOf(PackageFixtures.Item("../escape", byteArrayOf(1))))
        assertEquals(SdkError.Code.PACKAGE_FORMAT, assertThrows(SdkError::class.java) { engine.prepare(request(), OperationToken()) { _, _, _ -> } }.code)
    }
    @Test fun bothManifestFormatsAndOptionalMinimumUseTheSameCachePipeline() {
        for (schema in listOf(3, 4)) for (minimum in listOf(null, "0.4.0", "0.4.1")) {
            val manifest = JSONObject(PackageFixtures.manifest()).put("schemaVersion", schema)
            if (schema == 4) { manifest.remove("engineBuildId"); manifest.remove("requiredCapabilities") }
            if (minimum != null) manifest.put("minSdkVersion", minimum)
            bytes = PackageFixtures.packageBytes(manifest = manifest.toString())
            val before = downloads
            val first = engine.prepare(request(), OperationToken()) { _, _, _ -> }.installed
            assertEquals(schema, first.manifest.schemaVersion); assertEquals(minimum, first.manifest.minSdkVersion)
            val directory = first.directory; first.close()
            val cached = engine.prepare(request(), OperationToken()) { _, _, _ -> }.installed
            assertEquals(directory, cached.directory); cached.close()
            assertEquals(before + 1, downloads)
        }
    }
    @Test fun packageRuntimeAPIIsNotAnIndependentCapabilityGate() {
        bytes = PackageFixtures.packageBytes(manifest = PackageFixtures.manifest().replace("runtimeApiVersion\":1", "runtimeApiVersion\":2"))
        engine.prepare(request(), OperationToken()) { _, _, _ -> }.installed.close()
        assertEquals(1, downloads)
    }
    @Test fun cancelDuringProgressReleasesStagingAndNeverSelectsAnotherPackage() {
        val token = OperationToken()
        assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) {
            engine.prepare(request(), token) { state, _, _ -> if (state == ContentState.DOWNLOADING) token.cancel() }
        }.code)
        assertEquals(0, downloads); assertTrue(File(disk.root,"staging").listFiles()!!.isEmpty())
    }
}
