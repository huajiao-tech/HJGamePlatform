package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkConfig
import dev.gameplatform.sdk.SdkError
import dev.gameplatform.sdk.core.BuildConfig
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.URI
import java.security.PublicKey
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], manifest = Config.NONE)
class EmbeddedCatalogTrustTest {
    private fun config(channel: String = "test-a") = SdkConfig.Builder()

        .build()

    @Test fun everyCatalogChannelUsesTheSameSingleRepositoryKey() {
        val source = ContentJson.read(requireNotNull(javaClass.getResourceAsStream("/catalog-signing.json")).use { it.readBytes() })
        assertEquals(source.string("keyId"), BuildConfig.CATALOG_KEY_ID)
        assertEquals(source.string("publicKey"), BuildConfig.CATALOG_PUBLIC_KEY)
        for (channel in listOf("test-a", "runtime-b", "new-game-version")) {
            val keys = config(channel).trustedCatalogKeys
            assertEquals(setOf(source.string("keyId")), keys.keys)
            assertEquals(source.string("publicKey"), Base64.getEncoder().encodeToString(keys.values.single().encoded))
            assertThrows(UnsupportedOperationException::class.java) { (keys as MutableMap<String, PublicKey>).clear() }
        }
        assertFalse(SdkConfig.Builder::class.java.methods.any { it.name == "trustCatalogKey" })
    }

    @Test fun onlyTheFixedKeyIdAndCorrectSignatureAreAccepted() {
        val signer = CatalogTestSigner(embedded = true)
        val keys = config().trustedCatalogKeys
        val original = signer.envelope(15, channel = "test-a")
        assertEquals(15L, CatalogVerifier.verify(original, keys).catalog.revision)
        for (keyId in listOf("next", "dev-main-20261015", "unknown")) {
            val renamed = original.toString(Charsets.UTF_8).replace(BuildConfig.CATALOG_KEY_ID, keyId).toByteArray()
            assertEquals(SdkError.Code.CATALOG_SIGNATURE, assertThrows(SdkError::class.java) { CatalogVerifier.verify(renamed, keys) }.code)
        }
        val envelope = ContentJson.read(original)
        val payload = Base64.getEncoder().encodeToString("""{"catalogRevision":16,"runtimeApiVersion":1,"catalogChannel":"test-a","games":[]}""".toByteArray())
        val changed = original.toString(Charsets.UTF_8).replace(envelope.string("payloadBase64"), payload).toByteArray()
        assertEquals(SdkError.Code.CATALOG_SIGNATURE, assertThrows(SdkError::class.java) { CatalogVerifier.verify(changed, keys) }.code)
        val foreign = CatalogTestSigner().envelope(15).toString(Charsets.UTF_8)
            .replace("\"keyId\":\"test\"", "\"keyId\":\"${BuildConfig.CATALOG_KEY_ID}\"").toByteArray()
        assertEquals(SdkError.Code.CATALOG_SIGNATURE, assertThrows(SdkError::class.java) { CatalogVerifier.verify(foreign, keys) }.code)
    }
}
