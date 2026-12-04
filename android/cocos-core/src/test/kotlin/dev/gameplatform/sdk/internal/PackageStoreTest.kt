package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CatalogProvider
import dev.gameplatform.sdk.ContentState
import dev.gameplatform.sdk.GamePackageTransport
import dev.gameplatform.sdk.SdkError
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.net.URI
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class PackageStoreTest {
    @get:Rule val temporary = TemporaryFolder()
    private val signer = CatalogTestSigner()
    private fun disk() = ContentDisk(File(temporary.root.canonicalFile, "content"))
    private fun catalogs() = CatalogRepository(disk(), signer.keys)
    private fun store(quota: Long = 256L * 1024 * 1024, available: () -> Long = { Long.MAX_VALUE }) = PackageStore(disk(), catalogs(), quota, available)
    private val archive = PackageFixtures.packageBytes()
    private fun select(version: String = "1.0.5", revision: Long = 14): Pair<CatalogPolicy.Selection, ByteArray> {
        val bytes = if (version == "1.0.5") archive else PackageFixtures.packageBytes(manifest = PackageFixtures.manifest().replace("1.0.5", version))
        val game = PackageFixtures.game(bytes).copy(version = version)
        val verified = catalogs().obtain(URI("https://example.test/catalog"), CatalogProvider { _, _ -> signer.envelope(revision, game) }, OperationToken())
        return CatalogPolicy.select(verified, "billiards") to bytes
    }
    private fun transport(bytes: ByteArray) = GamePackageTransport { _, _, file, progress ->
        file.writeBytes(bytes); progress.onBytes(bytes.size.toLong(), bytes.size.toLong())
    }
    private fun prepare(store: PackageStore = store(), selected: Pair<CatalogPolicy.Selection, ByteArray> = select(), token: OperationToken = OperationToken(),
                        state: (ContentState, Long, Long) -> Unit = { _, _, _ -> }) = store.prepare(selected.first, transport(selected.second), token, state)

    @Test fun installsLeasesPersistsLkgAndReusesWithoutDownloading() {
        val store = store()
        val selection = select()
        val states = mutableListOf<ContentState>()
        val installed = prepare(store, selection) { state, _, _ -> states.add(state) }
        assertTrue(File(installed.directory, "ready").isFile)
        assertTrue(File(installed.directory, "archive.zip").isFile)
        assertEquals(listOf(ContentState.DOWNLOADING, ContentState.DOWNLOADING, ContentState.VERIFYING, ContentState.INSTALLING), states)
        store.markReady(installed, OperationToken())
        val expected = installed.directory
        installed.close(); installed.close()
        val never = GamePackageTransport { _, _, _, _ -> fail("Cached package downloaded again") }
        store.prepare(selection.first, never, OperationToken()) { _, _, _ -> fail("Cached package emitted download state") }.use {
            assertEquals(expected, it.directory)
        }
        store().lastKnownGood("billiards", OperationToken())!!.use { assertEquals(expected, it.directory) }
        assertEquals(0, File(disk().root, "staging").listFiles()!!.size)
    }
    @Test fun differentChannelAndKeyRevalidateSharedBytesWithoutSharingTrustOrLkg() {
        val other = CatalogTestSigner()
        val a = CatalogRepository(disk(), signer.keys, "mode-a")
        val b = CatalogRepository(disk(), other.keys, "mode-b")
        fun selected(repo: CatalogRepository, signing: CatalogTestSigner, channel: String): CatalogPolicy.Selection {
            val value = repo.obtain(URI("https://example.test/catalog"), CatalogProvider { _, _ -> signing.envelope(29, PackageFixtures.game(archive), channel = channel) }, OperationToken())
            return CatalogPolicy.select(value, "billiards")
        }
        val storeA = PackageStore(disk(), a); val storeB = PackageStore(disk(), b)
        storeA.prepare(selected(a, signer, "mode-a"), transport(archive), OperationToken()) { _, _, _ -> }.use { storeA.markReady(it, OperationToken()) }
        assertNull(storeB.lastKnownGood("billiards", OperationToken()))
        val never = GamePackageTransport { _, _, _, _ -> fail("Identical verified bytes downloaded again") }
        storeB.prepare(selected(b, other, "mode-b"), never, OperationToken()) { _, _, _ -> }.use { storeB.markReady(it, OperationToken()) }
        storeA.lastKnownGood("billiards", OperationToken())!!.close()
        storeB.lastKnownGood("billiards", OperationToken())!!.close()
    }

    @Test fun lkgRevalidatesArchiveAndExtractedContentNotJustThePointer() {
        val store = store()
        prepare(store).use { store.markReady(it, OperationToken()); File(it.content, "bundle/index.js").writeText("tampered") }
        assertEquals(SdkError.Code.PACKAGE_INTEGRITY, assertThrows(SdkError::class.java) {
            store.lastKnownGood("billiards", OperationToken())
        }.code)
    }

    @Test fun trustedSelectionCanRepairACorruptCacheButNotAnActiveLease() {
        val store = store()
        val selected = select()
        val installed = prepare(store, selected)
        File(installed.content, "bundle/index.js").writeText("corrupt")
        assertEquals(SdkError.Code.STORAGE, assertThrows(SdkError::class.java) { prepare(store, selected) }.code)
        installed.close()
        var states = 0
        prepare(store, selected) { _, _, _ -> states++ }.use {
            assertArrayEquals(PackageFixtures.bundle.getValue("bundle/index.js"), File(it.content, "bundle/index.js").readBytes())
        }
        assertTrue(states > 0)
    }

    @Test fun lkgRetainsVerifiedIdentityWithoutAClientCapabilityOrRuntimeMatrix() {
        val store = store()
        prepare(store).use { store.markReady(it, OperationToken()) }
        store.lastKnownGood("billiards", OperationToken())!!.use { assertEquals("1.0.5", it.manifest.version) }
    }

    @Test fun cancellationFromEveryStateCleansStagingAndCannotPublishReadyOrLkg() {
        for (cancelAt in listOf(ContentState.DOWNLOADING, ContentState.VERIFYING, ContentState.INSTALLING)) {
            val selected = select()
            val token = OperationToken()
            assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) {
                prepare(selected = selected, token = token) { state, _, _ -> if (state == cancelAt) token.cancel() }
            }.code)
            assertEquals(0, File(disk().root, "staging").listFiles()!!.size)
            assertEquals(0, File(disk().root, "lkg").listFiles()!!.size)
            assertFalse(File(disk().root, "packages").walkTopDown().any { it.name == "ready" })
        }
    }

    @Test fun diskOrQuotaExhaustionFailsBeforeCallingTransport() {
        val selected = select()
        var downloads = 0
        val counting = GamePackageTransport { _, _, _, _ -> downloads++ }
        for (store in listOf(store(64L * 1024 * 1024), store(available = { 1 }))) {
            assertEquals(SdkError.Code.STORAGE, assertThrows(SdkError::class.java) {
                store.prepare(selected.first, counting, OperationToken()) { _, _, _ -> }
            }.code)
        }
        assertEquals(0, downloads)
    }

    @Test fun recoversDeadOperationAndUnreadyInstallButPreservesLkg() {
        val store = store()
        val selected = select()
        lateinit var preserved: File
        prepare(store, selected).use { store.markReady(it, OperationToken()); preserved = it.directory }
        val root = disk().root
        val orphan = File(root, "staging/dead-operation").apply { mkdir() }
        File(orphan, "archive.zip").writeText("partial")
        val unready = File(preserved.parentFile, "0".repeat(64)).apply { mkdir() }
        File(unready, "receipt.json").writeText("partial")
        val temporary = File(root, ".tmp-interrupted-head").apply { writeText("partial") }
        prepare(store, selected).close()
        assertTrue(preserved.exists()); assertFalse(orphan.exists()); assertFalse(unready.exists()); assertFalse(temporary.exists())
    }

    @Test fun recoveryCannotDeleteAnActiveDownloadAndItsReservationCountsAgainstQuota() {
        val selected = select()
        val entered = CountDownLatch(1)
        val proceed = CountDownLatch(1)
        val executor = Executors.newSingleThreadExecutor()
        val firstToken = OperationToken()
        try {
            val first = executor.submit<PackageStore.Installed> {
                store().prepare(selected.first, GamePackageTransport { _, _, destination, _ ->
                    destination.writeBytes(selected.second)
                    entered.countDown(); assertTrue(proceed.await(5, TimeUnit.SECONDS))
                }, firstToken) { _, _, _ -> }
            }
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            val operation = File(disk().root, "staging/${firstToken.id}")
            assertTrue(operation.exists())
            // Two 80 MiB reservations cannot both fit in a 128 MiB quota.
            assertEquals(SdkError.Code.STORAGE, assertThrows(SdkError::class.java) {
                prepare(store(128L * 1024 * 1024), selected)
            }.code)
            assertTrue(operation.exists())
            firstToken.cancel(); proceed.countDown()
            assertEquals(SdkError.Code.CANCELLED, (assertThrows(java.util.concurrent.ExecutionException::class.java) {
                first.get(5, TimeUnit.SECONDS)
            }.cause as SdkError).code)
            assertFalse(operation.exists())
        } finally { proceed.countDown(); executor.shutdownNow() }
    }

    @Test fun cancelledMarkReadyCannotReplacePreviousLkg() {
        val store = store()
        prepare(store).use { store.markReady(it, OperationToken()) }
        val pointer = File(disk().root, "lkg/billiards.json").readBytes()
        prepare(store, select("1.0.6", 15)).use {
            val token = OperationToken().apply { cancel() }
            assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) { store.markReady(it, token) }.code)
        }
        assertArrayEquals(pointer, File(disk().root, "lkg/billiards.json").readBytes())
    }
}
