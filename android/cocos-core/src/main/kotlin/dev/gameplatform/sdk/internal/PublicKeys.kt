package dev.gameplatform.sdk.internal

import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.PublicKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.X509EncodedKeySpec

internal object PublicKeys {
    private val p256: ECParameterSpec by lazy {
        AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }
            .getParameterSpec(ECParameterSpec::class.java)
    }

    fun parseP256(value: String): PublicKey {
        try {
            // PEM is a host configuration convenience, never accepted in Envelope Base64 fields.
            val pem = value.trim()
            val body = if (pem.startsWith("-----BEGIN PUBLIC KEY-----") && pem.endsWith("-----END PUBLIC KEY-----")) {
                pem.removePrefix("-----BEGIN PUBLIC KEY-----").removeSuffix("-----END PUBLIC KEY-----")
                    .replace(Regex("\\s"), "")
            } else value
            val der = CanonicalBase64.decode(body)
            val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(der))
            requireP256(key)
            require(key.encoded.contentEquals(der)) { "Non-canonical SPKI DER" }
            return key
        } catch (error: IllegalArgumentException) {
            throw error
        } catch (error: Exception) {
            throw IllegalArgumentException("Invalid catalog public key", error)
        }
    }

    fun requireP256(key: PublicKey) {
        require(key is ECPublicKey) { "Catalog key must be EC P-256" }
        val actual = key.params
        require(actual.curve == p256.curve && actual.generator == p256.generator &&
            actual.order == p256.order && actual.cofactor == p256.cofactor) { "Catalog key must be EC P-256" }
    }
}
