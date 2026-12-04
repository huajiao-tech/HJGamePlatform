package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], manifest = Config.NONE)
class CatalogSecurityTest {
    private val vectorBytes = javaClass.classLoader!!.getResourceAsStream("catalog-signature-vector.json")!!.use { it.readBytes() }
    private val vector = ContentJson.read(vectorBytes)
    private val keyId = vector.string("keyId")
    private val keys = mapOf(keyId to PublicKeys.parseP256(vector.string("publicKeySpkiBase64")))
    private val payload = vector.string("payloadBase64")
    private val signature = vector.string("signatureBase64")

    private fun envelope(payload: String = this.payload, signature: String = this.signature, id: String = keyId): ByteArray =
        """{"schemaVersion":1,"algorithm":"ECDSA_P256_SHA256","keyId":"$id","payloadBase64":"$payload","signatureBase64":"$signature"}""".toByteArray()

    private fun fails(code: SdkError.Code, action: () -> Unit) {
        val error = assertThrows(SdkError::class.java, action)
        assertEquals(code, error.code)
        assertFalse(error.isRetryable)
    }

    @Test fun fixedCrossPlatformVectorVerifiesExactBytesAndCopiesInputs() {
        val envelope = envelope()
        val verified = CatalogVerifier.verify(envelope, keys)
        assertEquals(7L, verified.catalog.revision)
        assertEquals(1, verified.catalog.runtimeApiVersion)
        assertTrue(verified.catalog.games.isEmpty())
        assertEquals('\n'.code.toByte(), verified.payload().last())
        val first = verified.envelope()
        envelope.fill(0); first.fill(0)
        assertNotEquals(0.toByte(), verified.envelope().first())
        val content = verified.payload(); content.fill(0)
        assertNotEquals(0.toByte(), verified.payload().first())
    }

    @Test fun rejectsUntrustedKeysAndValidlyEncodedTampering() {
        fails(SdkError.Code.CATALOG_SIGNATURE) { CatalogVerifier.verify(envelope(id = "other"), keys) }
        val bytes = Base64.getDecoder().decode(payload)
        fails(SdkError.Code.CATALOG_SIGNATURE) {
            CatalogVerifier.verify(envelope(payload = Base64.getEncoder().encodeToString(bytes.dropLast(1).toByteArray())), keys)
        }
        val corrupted = Base64.getDecoder().decode(signature).also { it[it.lastIndex] = (it.last().toInt() xor 1).toByte() }
        fails(SdkError.Code.CATALOG_SIGNATURE) { CatalogVerifier.verify(envelope(signature = Base64.getEncoder().encodeToString(corrupted)), keys) }
    }

    @Test fun rejectsNonCanonicalBase64BeforeCryptographicVerification() {
        for (bad in listOf(payload.trimEnd('='), "$payload ", payload.replace('=', '_'), payload.dropLast(3) + "h==")) {
            fails(SdkError.Code.CATALOG_FORMAT) { CatalogVerifier.verify(envelope(payload = bad), keys) }
        }
        for (bad in listOf(signature.replace('+', '-').replace('/', '_'), signature.trimEnd('='), "")) {
            fails(SdkError.Code.CATALOG_FORMAT) { CatalogVerifier.verify(envelope(signature = bad), keys) }
        }
    }

    @Test fun rejectsRawAndNonMinimalDerSignatures() {
        val der = Base64.getDecoder().decode(signature)
        val raw = der.copyOfRange(4, 36) + der.copyOfRange(38, 70)
        val padded = byteArrayOf(0x30, 0x45, 0x02, 0x21, 0x00) + der.copyOfRange(4, der.size)
        val zero = byteArrayOf(0x30, 0x06, 0x02, 0x01, 0x00, 0x02, 0x01, 0x01)
        val negative = byteArrayOf(0x30, 0x06, 0x02, 0x01, 0x80.toByte(), 0x02, 0x01, 0x01)
        for (bad in listOf(raw, padded, zero, negative, der + 0, der.copyOf(5))) {
            fails(SdkError.Code.CATALOG_SIGNATURE) { CatalogVerifier.verify(envelope(signature = Base64.getEncoder().encodeToString(bad)), keys) }
        }
    }

    @Test fun publicKeysRequireP256AndCanonicalSpki() {
        val key = vector.string("publicKeySpkiBase64")
        assertEquals(keys[keyId], PublicKeys.parseP256("-----BEGIN PUBLIC KEY-----\n$key\n-----END PUBLIC KEY-----\n"))
        assertEquals(keys[keyId], PublicKeys.parseP256("-----BEGIN PUBLIC KEY-----\r\n$key\r\n-----END PUBLIC KEY-----\r\n"))
        for (bad in listOf(" $key", key.trimEnd('='), Base64.getEncoder().encodeToString(Base64.getDecoder().decode(key) + 0))) {
            assertThrows(IllegalArgumentException::class.java) { PublicKeys.parseP256(bad) }
        }
        val wrongCurve = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp384r1")) }.generateKeyPair().public
        assertThrows(IllegalArgumentException::class.java) { PublicKeys.parseP256(Base64.getEncoder().encodeToString(wrongCurve.encoded)) }
        fails(SdkError.Code.CATALOG_SIGNATURE) { CatalogVerifier.verify(envelope(), mapOf(keyId to wrongCurve)) }
    }

    @Test fun envelopeRequiresExactFieldsTypesAndSize() {
        val original = envelope().toString(Charsets.UTF_8)
        val invalid = listOf(original.replace("\"schemaVersion\":1", "\"schemaVersion\":\"1\""),
            original.replace("\"schemaVersion\":1", "\"schemaVersion\":1.0"),
            original.replace("\"schemaVersion\":1", "\"schemaVersion\":1,\"schemaVersion\":1"),
            original.replace("ECDSA_P256_SHA256", "ECDSA"), original.dropLast(1) + ",\"extra\":true}",
            original.replace("\"keyId\":\"$keyId\",", ""), "[]", "null", "{}{}", "")
        for (value in invalid) fails(SdkError.Code.CATALOG_FORMAT) { CatalogVerifier.verify(value.toByteArray(), keys) }
        fails(SdkError.Code.CATALOG_FORMAT) { CatalogVerifier.verify(ByteArray(CatalogVerifier.MAX_CATALOG_BYTES + 1), keys) }
        fails(SdkError.Code.CATALOG_FORMAT) { ContentJson.read(byteArrayOf(0xc0.toByte(), 0xaf.toByte())) }
    }

    @Test fun signedMalformedPayloadIsRejectedAfterSuccessfulVerification() {
        val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        for (body in listOf("""{"catalogRevision":"7","runtimeApiVersion":1,"games":[]}""",
            """{"catalogRevision":1,"catalogRevision":7,"runtimeApiVersion":1,"games":[]}""")) {
            val bytes = body.toByteArray()
            val signed = Signature.getInstance("SHA256withECDSA").apply { initSign(pair.private); update(bytes) }.sign()
            fails(SdkError.Code.CATALOG_FORMAT) {
                CatalogVerifier.verify(envelope(Base64.getEncoder().encodeToString(bytes), Base64.getEncoder().encodeToString(signed)), mapOf(keyId to pair.public))
            }
        }
    }

    @Test fun strictJsonRejectsLenientSyntaxDuplicateEscapedNamesAndInvalidStrings() {
        val invalid = listOf("{'x':1}", "{x:1}", "{\"x\":01}", "{\"x\":NaN}", "{\"x\":TRUE}", "{\"x\":NULL}",
            "{\"x\":1,}", "{\"x\":[1,]}", "{\"x\":1}//comment", "{\"x\":1}{}", "\uFEFF{}",
            "{\"x\":\"\\v\"}", "{\"x\":\"\\u0x00\"}", "{\"x\":\"unterminated}", "{\"x\":\"\\u00}",
            "{\"x\":\"a\nb\"}", "{\"x\":\"\\uD800\"}", "{\"x\":\"\\uDC00\"}",
            "{\"x\":0,\"\\u0078\":1}", "{\"x\":{\"a\":1,\"a\":2}}", "[".repeat(34) + "0" + "]".repeat(34))
        for (json in invalid) {
            val failure = runCatching { ContentJson.read(json.toByteArray()) }.exceptionOrNull()
            assertTrue("Must reject $json, got $failure", failure is SdkError && failure.code == SdkError.Code.CATALOG_FORMAT)
        }
        assertEquals("😀", ContentJson.read("{\"x\":\"\\uD83D\\uDE00\"}".toByteArray()).string("x"))
    }

    @Test fun revisionIsAnExactPositiveInt64AndRuntimeIsAnInt32() {
        fun document(revision: String, runtime: String = "1") = """{"catalogRevision":$revision,"runtimeApiVersion":$runtime,"games":[]}""".toByteArray()
        assertEquals(Long.MAX_VALUE, CatalogModels.parseCatalog(document(Long.MAX_VALUE.toString())).revision)
        for (value in listOf("0", "-1", "1.0", "1e0", "true", "null", "\"7\"", "9223372036854775808")) {
            fails(SdkError.Code.CATALOG_FORMAT) { CatalogModels.parseCatalog(document(value)) }
        }
        fails(SdkError.Code.CATALOG_FORMAT) { CatalogModels.parseCatalog(document("1", "2147483648")) }
    }
}
