package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CatalogProvider
import dev.gameplatform.sdk.SdkError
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class CatalogRepositoryTest {
    @get:Rule val temporary = TemporaryFolder()
    private val signer = CatalogTestSigner()
    private val uri = URI("https://content.example.test/catalog")
    private fun disk() = ContentDisk(File(temporary.root.canonicalFile, "content"))
    private fun repo() = CatalogRepository(disk(), signer.keys)
    private fun fetch(repository: CatalogRepository, revision: Long, token: OperationToken = OperationToken()) =
        repository.obtain(uri, CatalogProvider { _, _ -> signer.envelope(revision) }, token)

    @Test fun persistsTrustedHeadAcrossNewRepositoryInstances() {
        fetch(repo(), 14)
        assertEquals(14L, repo().highest(OperationToken())!!.catalog.revision)
        val previous = File(disk().root, "trusted-head.json").readBytes()
        fetch(repo(), 14) // Different ECDSA signature, same raw payload.
        assertArrayEquals(previous, File(disk().root, "trusted-head.json").readBytes())
        fetch(repo(), 15)
        assertEquals(15L, repo().highest(OperationToken())!!.catalog.revision)
    }

    @Test fun onlyNetworkFailureCanUseHighestVerifiedLocalCatalog() {
        val repository = repo()
        fetch(repository, 14)
        val cached = repository.obtain(uri, CatalogProvider { _, _ -> throw IOException("offline") }, OperationToken())
        assertEquals(14L, cached.catalog.revision)
        val bad = assertThrows(SdkError::class.java) {
            repository.obtain(uri, CatalogProvider { _, _ -> "{}".toByteArray() }, OperationToken())
        }
        assertEquals(SdkError.Code.CATALOG_FORMAT, bad.code)
        val downgrade = assertThrows(SdkError::class.java) { fetch(repository, 13) }
        assertEquals(SdkError.Code.CATALOG_DOWNGRADE, downgrade.code)
        val mutation = assertThrows(SdkError::class.java) {
            repository.obtain(uri, CatalogProvider { _, _ -> signer.envelope(14, suffix = "\n") }, OperationToken())
        }
        assertEquals(SdkError.Code.CATALOG_FORMAT, mutation.code)
        val signature = assertThrows(SdkError::class.java) {
            repository.obtain(uri, CatalogProvider { _, _ -> CatalogTestSigner().envelope(15) }, OperationToken())
        }
        assertEquals(SdkError.Code.CATALOG_SIGNATURE, signature.code)
    }

    @Test fun noCacheOfflineAndRedirectErrorsAreNotConvertedToEmptyCatalogs() {
        val repository = repo()
        assertEquals(SdkError.Code.CATALOG_NETWORK, assertThrows(SdkError::class.java) {
            repository.obtain(uri, CatalogProvider { _, _ -> throw IOException("offline") }, OperationToken())
        }.code)
        fetch(repository, 14)
        val redirect = SdkError(SdkError.Code.CATALOG_NETWORK, "HTTP 302", false)
        assertSame(redirect, assertThrows(SdkError::class.java) {
            repository.obtain(uri, CatalogProvider { _, _ -> throw redirect }, OperationToken())
        })
    }

    @Test fun corruptOrMissingHighWaterMarkFailsClosedWithoutNetwork() {
        fetch(repo(), 14)
        val head = File(disk().root, "trusted-head.json")
        head.writeText("broken")
        var calls = 0
        val provider = CatalogProvider { _, _ -> calls++; signer.envelope(1) }
        assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) { repo().obtain(uri, provider, OperationToken()) }.code)
        assertTrue(head.delete())
        assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) { repo().obtain(uri, provider, OperationToken()) }.code)
        assertEquals(0, calls)
    }

    @Test fun missingOrAlteredEnvelopeCannotBeUsedAfterNetworkFailure() {
        val accepted = fetch(repo(), 14)
        val stored = File(disk().root, "catalogs/${ContentDisk.sha(accepted.payload())}.envelope")
        stored.writeBytes(signer.envelope(15))
        assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) { repo().highest(OperationToken()) }.code)
        stored.delete()
        assertEquals(SdkError.Code.STORAGE, assertThrows(SdkError::class.java) { repo().highest(OperationToken()) }.code)
    }

    @Test fun concurrentLowerFetchCannotOverwriteAnAlreadyCommittedHigherRevision() {
        val repository = repo()
        fetch(repository, 14)
        val entered = CountDownLatch(1)
        val unblock = CountDownLatch(1)
        val executor = Executors.newSingleThreadExecutor()
        try {
            val lower = executor.submit<SdkError?> {
                try {
                    repository.obtain(uri, CatalogProvider { _, _ -> entered.countDown(); assertTrue(unblock.await(5, TimeUnit.SECONDS)); signer.envelope(15) }, OperationToken())
                    null
                } catch (failure: SdkError) { failure }
            }
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            fetch(repo(), 16) // A different store instance while provider is blocked: no disk lock held.
            unblock.countDown()
            assertEquals(SdkError.Code.CATALOG_DOWNGRADE, lower.get(5, TimeUnit.SECONDS)!!.code)
            assertEquals(16L, repo().highest(OperationToken())!!.catalog.revision)
        } finally { unblock.countDown(); executor.shutdownNow() }
    }

    @Test fun cancelledLegacyProviderCannotCommitItsLateResult() {
        val repository = repo()
        fetch(repository, 14)
        val token = OperationToken()
        assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) {
            repository.obtain(uri, CatalogProvider { _, _ -> token.cancel(); signer.envelope(15) }, token)
        }.code)
        assertEquals(14L, repository.highest(OperationToken())!!.catalog.revision)
        assertEquals(1, File(disk().root, "catalogs").listFiles()!!.size)
    }

    @Test fun cancellationHooksAreOnceOnlyReentrantAndIndependent() {
        val token = OperationToken()
        var calls = 0
        token.onCancel(Runnable { calls++; token.onCancel(Runnable { calls++ }); throw IllegalStateException("host") })
        token.onCancel(Runnable { calls++ })
        token.cancel(); token.cancel()
        token.onCancel(Runnable { calls++ })
        assertEquals(4, calls)
        assertTrue(token.isCancelled())
    }

    @Test fun unrelatedChannelWithAnotherKeyDoesNotBlockFirstUse() {
        val other = CatalogTestSigner()
        CatalogRepository(disk(), other.keys, "usb-workspace").obtain(uri, CatalogProvider { _, _ -> other.envelope(10, channel = "usb-workspace") }, OperationToken())
        val network = CatalogRepository(disk(), signer.keys, "network-runtime")
        assertNull(network.highest(OperationToken()))
        network.obtain(uri, CatalogProvider { _, _ -> signer.envelope(29, channel = "network-runtime") }, OperationToken())
        assertEquals(29L, network.highest(OperationToken())!!.catalog.revision)
        assertEquals(10L, CatalogRepository(disk(), other.keys, "usb-workspace").highest(OperationToken())!!.catalog.revision)
    }

    @Test fun missingOwnChannelHeadStillRejectsAndPayloadCannotDisguiseItself() {
        val repository = CatalogRepository(disk(), signer.keys, "network-runtime")
        val stored = repository.obtain(uri, CatalogProvider { _, _ -> signer.envelope(29, channel = "network-runtime") }, OperationToken())
        val head = disk().root.listFiles()!!.single { it.name.endsWith("trusted-head.json") }
        assertTrue(head.delete())
        assertThrows(SdkError::class.java) { repository.highest(OperationToken()) }
        File(disk().root, "catalogs/${ContentDisk.sha(stored.payload())}.envelope").writeBytes(signer.envelope(1, channel = "different-channel"))
        assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) { repository.highest(OperationToken()) }.code)
    }
}
