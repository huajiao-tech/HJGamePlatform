package example.hjgame.host

import example.hjgame.host.preview.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.SdkError

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class DemoPreviewTest {
    private val signal = object : CancellationSignal { override fun isCancelled() = false; override fun onCancel(action: Runnable) = Unit }
    @Test fun previewAcceptsFixedVectorAndRejectsMutationOrNonCanonicalEncoding() {
        val vector = JSONObject(requireNotNull(javaClass.classLoader!!.getResourceAsStream("catalog-signature-vector.json")).bufferedReader().readText())
        val keys = mapOf(vector.getString("keyId") to PublicKeys.parseP256(vector.getString("publicKeySpkiBase64")))
        val envelope = JSONObject().put("schemaVersion", 1).put("algorithm", "ECDSA_P256_SHA256").put("keyId", vector.getString("keyId"))
            .put("payloadBase64", vector.getString("payloadBase64")).put("signatureBase64", vector.getString("signatureBase64"))
        assertEquals(7L, CatalogVerifier.verify(envelope.toString().toByteArray(), keys).catalog.revision)
        envelope.put("signatureBase64", vector.getString("signatureBase64") + "\n")
        assertThrows(SdkError::class.java) { CatalogVerifier.verify(envelope.toString().toByteArray(), keys) }
        envelope.put("signatureBase64", vector.getString("signatureBase64")).put("payloadBase64", "e30=")
        assertThrows(SdkError::class.java) { CatalogVerifier.verify(envelope.toString().toByteArray(), keys) }
    }
    @Test fun duplicateJsonKeysRejectedBeforeDisplayingList() {
        assertThrows(SdkError::class.java) { ContentJson.read("{\"games\":[],\"games\":[]}".toByteArray()) }
    }
}
