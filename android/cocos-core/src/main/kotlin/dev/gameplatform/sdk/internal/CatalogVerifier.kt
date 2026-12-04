package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError
import java.math.BigInteger
import java.security.PublicKey
import java.security.Signature
import java.security.interfaces.ECPublicKey

internal object CatalogVerifier {
    const val MAX_CATALOG_BYTES = 512 * 1024

    class Verified(val catalog: CatalogModels.Catalog, payload: ByteArray, envelope: ByteArray) {
        private val payloadBytes = payload.clone()
        private val envelopeBytes = envelope.clone()
        fun payload(): ByteArray = payloadBytes.clone()
        fun envelope(): ByteArray = envelopeBytes.clone()
    }

    fun verify(envelope: ByteArray, keys: Map<String, PublicKey>): Verified {
        val payload = verifyPayload(envelope, keys)
        return Verified(CatalogModels.parseCatalog(payload), payload, envelope)
    }

    fun verifyPayload(envelope: ByteArray, keys: Map<String, PublicKey>): ByteArray {
        val root = ContentJson.read(envelope)
        root.exact(setOf("schemaVersion", "algorithm", "keyId", "payloadBase64", "signatureBase64"))
        root.check(root.integer("schemaVersion") == 1L && root.string("algorithm") == "ECDSA_P256_SHA256", "Unsupported Envelope")
        val keyId = root.string("keyId")
        root.check(keyId.matches(Regex("[A-Za-z0-9_.-]{1,64}")), "Invalid keyId")
        val key = keys[keyId] ?: throw SdkError(SdkError.Code.CATALOG_SIGNATURE, "Catalog key is not trusted")
        val payload: ByteArray
        val signature: ByteArray
        try {
            payload = CanonicalBase64.decode(root.string("payloadBase64"))
            signature = CanonicalBase64.decode(root.string("signatureBase64"))
        } catch (error: IllegalArgumentException) {
            throw SdkError(SdkError.Code.CATALOG_FORMAT, "Catalog Base64 is not canonical", false, error)
        }
        try {
            PublicKeys.requireP256(key)
            requireDer(signature, (key as ECPublicKey).params.order)
            val verifier = Signature.getInstance("SHA256withECDSA")
            verifier.initVerify(key)
            verifier.update(payload) // Exact decoded bytes, including whitespace and the final newline.
            if (!verifier.verify(signature)) throw IllegalArgumentException("Signature mismatch")
        } catch (error: Exception) {
            throw SdkError(SdkError.Code.CATALOG_SIGNATURE, "Catalog signature is invalid", false, error)
        }
        return payload
    }

    private fun requireDer(bytes: ByteArray, order: BigInteger) {
        require(bytes.size in 8..72 && bytes[0] == 0x30.toByte() && (bytes[1].toInt() and 255) == bytes.size - 2)
        var offset = 2
        repeat(2) {
            require(offset + 2 <= bytes.size && bytes[offset++] == 0x02.toByte())
            val count = bytes[offset++].toInt() and 255
            require(count in 1..33 && offset + count <= bytes.size)
            require(bytes[offset].toInt() and 128 == 0)
            require(count == 1 || bytes[offset] != 0.toByte() || bytes[offset + 1].toInt() and 128 != 0)
            val scalar = BigInteger(1, bytes.copyOfRange(offset, offset + count))
            require(scalar.signum() > 0 && scalar < order)
            offset += count
        }
        require(offset == bytes.size)
    }
}
