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
import java.io.IOException
import java.net.URI
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class DeliveryEngineTest {
    @get:Rule val temporary = TemporaryFolder()
    private val signer = CatalogTestSigner(embedded = true)
    private val request = GameRequest("billiards", "test-launch").also { it.contentSource = ResolvedContent(URI("https://example.test/catalog"), null) }
    private val archive = PackageFixtures.packageBytes()
    private val oldGame = PackageFixtures.game(archive)
    private val nextArchive = PackageFixtures.packageBytes(manifest = PackageFixtures.manifest().replace("1.0.5", "1.0.6"))
    private val newGame = PackageFixtures.game(nextArchive).copy(version = "1.0.6")
    private var downloads = 0
    private var remote = signer.envelope(14, oldGame)
    private var bytes = archive
    private var networkFailure: IOException? = null
    private var downloadFailure: SdkError? = null
    private fun disk() = ContentDisk(File(temporary.root.canonicalFile, "content"))
    private fun config() = SdkConfig.Builder()
        .catalogProvider { _, _ -> networkFailure?.let { throw it }; remote }
        .packageTransport { _, _, destination, progress ->
            downloads++; downloadFailure?.let { throw it }; destination.writeBytes(bytes); progress.onBytes(bytes.size.toLong(), bytes.size.toLong())
        }.build()
    private fun engine(): DeliveryEngine {
        val configuration = config()
        val catalogs = CatalogRepository(disk(), configuration.trustedCatalogKeys)
        return DeliveryEngine(configuration, catalogs, PackageStore(disk(), catalogs), {})
    }
    private fun readyOldPackage() {
        val engine = engine()
        val prepared = engine.prepare(request, OperationToken()) { _, _, _ -> }
        prepared.installed.use { engine.markReady(it, OperationToken()) }
        assertEquals(1, downloads)
    }
    private fun fails(code: SdkError.Code) {
        assertEquals(code, assertThrows(SdkError::class.java) { engine().prepare(request, OperationToken()) { _, _, _ -> } }.code)
        assertEquals(1, downloads) // LKG exists but no download or ready result may escape admission.
    }

    @Test fun badSignatureAndMalformedCatalogNeverFallBackToExistingLkg() {
        readyOldPackage()
        remote = CatalogTestSigner().envelope(15, newGame); fails(SdkError.Code.CATALOG_SIGNATURE)
        remote = "{}".toByteArray(); fails(SdkError.Code.CATALOG_FORMAT)
    }

    @Test fun downgradeAndSameRevisionMutationNeverFallBack() {
        readyOldPackage()
        remote = signer.envelope(13, oldGame); fails(SdkError.Code.CATALOG_DOWNGRADE)
        remote = signer.envelope(14, oldGame, "\n"); fails(SdkError.Code.CATALOG_FORMAT)
    }

    @Test fun disabledAndMissingGamesNeverFallBackOrDownload() {
        readyOldPackage()
        remote = signer.envelope(15, newGame.copy(status = "disabled")); fails(SdkError.Code.GAME_DISABLED)
        remote = signer.envelope(16); fails(SdkError.Code.GAME_NOT_FOUND)

    }

    @Test fun insufficientSDKDoesNotFallBackToAnOlderKnownGoodPackage() {
        readyOldPackage()
        val manifest = org.json.JSONObject(PackageFixtures.manifest().replace("1.0.5", "1.0.6"))
            .put("schemaVersion", 4).put("minSdkVersion", "999.999.999")
        manifest.remove("engineBuildId"); manifest.remove("requiredCapabilities")
        bytes = PackageFixtures.packageBytes(manifest = manifest.toString())
        remote = signer.envelope(15, PackageFixtures.game(bytes).copy(version = "1.0.6"))
        assertEquals(SdkError.Code.INCOMPATIBLE_RUNTIME, assertThrows(SdkError::class.java) {
            engine().prepare(request, OperationToken()) { _, _, _ -> }
        }.code)
        assertEquals(2, downloads)
    }

    @Test fun trustedNewPackageDownloadAndHashFailuresCanFallBackWithOriginalReason() {
        readyOldPackage()
        remote = signer.envelope(15, newGame)
        val failure = SdkError(SdkError.Code.NETWORK, "offline", true)
        downloadFailure = failure
        val recovered = engine().prepare(request, OperationToken()) { _, _, _ -> }
        recovered.installed.use { assertEquals("1.0.5", it.manifest.version); assertSame(failure, recovered.originalFailure) }
        downloadFailure = null
        bytes = nextArchive.clone().apply { this[lastIndex] = (this[lastIndex].toInt() xor 1).toByte() }
        val hashFailure = engine().prepare(request, OperationToken()) { _, _, _ -> }
        hashFailure.installed.use { assertEquals("1.0.5", it.manifest.version); assertEquals(SdkError.Code.ARCHIVE_HASH, hashFailure.originalFailure!!.code) }
    }

    @Test fun unusableLkgPreservesTheOriginalNewPackageError() {
        readyOldPackage()
        File(disk().root, "packages/billiards/1.0.5/${oldGame.artifacts.getValue("android").sha256}/content/bundle/index.js").writeText("corrupt")
        remote = signer.envelope(15, newGame)
        val original = SdkError(SdkError.Code.NETWORK, "new package failed", true)
        downloadFailure = original
        assertSame(original, assertThrows(SdkError::class.java) { engine().prepare(request, OperationToken()) { _, _, _ -> } })
    }

    @Test fun offlineUsesVerifiedHighestCatalogButDoesNotUndoItsDisabledDecision() {
        readyOldPackage()
        networkFailure = IOException("offline")
        engine().prepare(request, OperationToken()) { _, _, _ -> }.installed.close()
        networkFailure = null
        remote = signer.envelope(15, newGame.copy(status = "disabled")); fails(SdkError.Code.GAME_DISABLED)
        networkFailure = IOException("offline"); fails(SdkError.Code.GAME_DISABLED)
    }

    @Test fun reentrantCancellationDuringNewPackageProgressCannotFallBack() {
        readyOldPackage()
        remote = signer.envelope(15, newGame); bytes = nextArchive
        val token = OperationToken()
        assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) {
            engine().prepare(request, token) { state, _, _ -> if (state == ContentState.DOWNLOADING) token.cancel() }
        }.code)
        assertEquals(1, downloads)
    }
}
