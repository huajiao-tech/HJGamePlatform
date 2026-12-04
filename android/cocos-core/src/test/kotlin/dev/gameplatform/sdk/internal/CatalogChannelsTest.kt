package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CatalogProvider
import dev.gameplatform.sdk.GamePackageTransport
import dev.gameplatform.sdk.SdkError
import dev.gameplatform.sdk.SdkConfig
import dev.gameplatform.sdk.core.BuildConfig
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

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class CatalogChannelsTest {
    @get:Rule val temporary = TemporaryFolder()
    private val signer = CatalogTestSigner()
    private fun builder() = SdkConfig.Builder()
    private fun disk() = ContentDisk(File(temporary.root.canonicalFile, "content"))
    private fun repository(channel: String? = null) = CatalogRepository(disk(), signer.keys, channel)
    private fun fetch(repo: CatalogRepository, revision: Long, channel: String? = null, game: CatalogModels.Game? = null) =
        repo.obtain(URI("https://content.example.test/catalog"), CatalogProvider { _, _ -> signer.envelope(revision, game, channel = channel) }, OperationToken())

    @Test fun channelsIsolateHighWaterAndNetworkFallbackWithoutResettingLegacy() {
        fetch(repository(), 22)
        fetch(repository("runtime-a"), 23, "runtime-a")
        assertNull(repository("runtime-b").highest(OperationToken()))
        fetch(repository("runtime-b"), 24, "runtime-b")
        val a = repository("runtime-a")
        val cached = a.obtain(URI("https://content.example.test/catalog"), CatalogProvider { _, _ -> throw IOException("offline") }, OperationToken())
        assertEquals(23L, cached.catalog.revision)
        assertEquals(22L, repository().highest(OperationToken())!!.catalog.revision)
        assertEquals(24L, repository("runtime-b").highest(OperationToken())!!.catalog.revision)
        assertEquals(SdkError.Code.CATALOG_DOWNGRADE, assertThrows(SdkError::class.java) { fetch(a, 22, "runtime-a") }.code)
    }

    @Test fun wrongChannelNeverCommitsItsHigherRevision() {
        val a = repository("runtime-a")
        fetch(a, 23, "runtime-a")
        for (channel in listOf(null, "runtime-b")) {
            assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) { fetch(a, 99, channel) }.code)
            assertEquals(23L, a.highest(OperationToken())!!.catalog.revision)
        }
        assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) { fetch(repository(), 99, "runtime-a") }.code)
        assertNull(repository().highest(OperationToken()))
    }

    @Test fun explicitInvalidChannelsCannotBecomeLegacy() {
        for (value in listOf("null", "\"\"", "\"legacy\"", "\"../other\"", "\"名字\"")) {
            val payload = """{"catalogRevision":25,"runtimeApiVersion":1,"games":[],"catalogChannel":$value}""".toByteArray()
            assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) { CatalogVerifier.verify(signer.signed(payload), signer.keys) }.code)
        }
    }
    @Test fun channelComesFromAResolvedSourceNotTheHostBuilder() {
        assertEquals("runtime-a", ResolvedContent(URI("https://content.example.test/catalog"), "runtime-a").channel)
        for (invalid in listOf("", "legacy", "../other", "名字")) {
            assertThrows(IllegalArgumentException::class.java) { ResolvedContent(URI("https://content.example.test/catalog"), invalid) }
        }
    }
    @Test fun sdkChannelConfigKeepsTheEmbeddedFixedIdentity() {
        val configured = builder().build()
        assertEquals(setOf(BuildConfig.CATALOG_KEY_ID), configured.trustedCatalogKeys.keys)
        assertArrayEquals(PublicKeys.parseP256(BuildConfig.CATALOG_PUBLIC_KEY).encoded,
            configured.trustedCatalogKeys.getValue(BuildConfig.CATALOG_KEY_ID).encoded)
        assertFalse(configured.trustedCatalogKeys.keys.any { it.startsWith("dev-") })
        assertFalse(SdkConfig.Builder::class.java.methods.any { it.name == "trustCatalogKey" })
    }
    @Test fun missingNamedHeadCannotResetItsOwnTrustedHistory() {
        val a = repository("runtime-a")
        fetch(a, 23, "runtime-a")
        val head = disk().root.listFiles()!!.single { it.name.startsWith("@channel-") && it.name.endsWith("trusted-head.json") }
        assertTrue(head.delete())
        var calls = 0
        assertThrows(SdkError::class.java) {
            a.obtain(URI("https://content.example.test/catalog"), CatalogProvider { _, _ -> calls++; signer.envelope(1, channel = "runtime-a") }, OperationToken())
        }
        assertEquals(0, calls)
    }

    @Test fun lastKnownGoodIsPerChannelWhileVerifiedArchiveBytesMayBeShared() {
        val bytes = PackageFixtures.packageBytes()
        val game = PackageFixtures.game(bytes)
        val a = repository("runtime-a")
        val storeA = PackageStore(disk(), a)
        val selectedA = CatalogPolicy.select(fetch(a, 23, "runtime-a", game), "billiards")
        storeA.prepare(selectedA, GamePackageTransport { _, _, file, _ -> file.writeBytes(bytes) }, OperationToken()) { _, _, _ -> }.use {
            storeA.markReady(it, OperationToken())
        }
        val b = repository("runtime-b")
        val storeB = PackageStore(disk(), b)
        assertNull(storeB.lastKnownGood("billiards", OperationToken()))
        val selectedB = CatalogPolicy.select(fetch(b, 24, "runtime-b", game), "billiards")
        storeB.prepare(selectedB, GamePackageTransport { _, _, _, _ -> fail("verified archive unnecessarily downloaded") }, OperationToken()) { _, _, _ -> }.use {
            storeB.markReady(it, OperationToken())
        }
        storeA.lastKnownGood("billiards", OperationToken())!!.use { assertEquals(23L, it.selection.verified.catalog.revision) }
        storeB.lastKnownGood("billiards", OperationToken())!!.use { assertEquals(24L, it.selection.verified.catalog.revision) }
        val lkg = File(disk().root, "lkg")
        File(lkg, b.lkgName("billiards")).writeBytes(File(lkg, a.lkgName("billiards")).readBytes())
        assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) {
            storeB.lastKnownGood("billiards", OperationToken())
        }.code)
    }
}
