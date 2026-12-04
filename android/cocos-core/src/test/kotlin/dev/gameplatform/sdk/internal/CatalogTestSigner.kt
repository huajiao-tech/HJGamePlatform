package dev.gameplatform.sdk.internal

import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.KeyFactory
import java.security.KeyPair
import dev.gameplatform.sdk.core.BuildConfig
import java.util.Base64

internal class CatalogTestSigner(embedded: Boolean = false) {
    private val keyId = if (embedded) BuildConfig.CATALOG_KEY_ID else "test"
    private val pair = if (embedded) {
        val keyPath = System.getenv("CONTENT_KEY_FILE")
        org.junit.Assume.assumeTrue("Configure a local USB development signing key", keyPath != null)
        val pem = java.io.File(requireNotNull(keyPath)).readText()
        val der = Base64.getDecoder().decode(pem.lines().filterNot { it.startsWith("-----") }.joinToString(""))
        KeyPair(PublicKeys.parseP256(BuildConfig.CATALOG_PUBLIC_KEY), KeyFactory.getInstance("EC").generatePrivate(PKCS8EncodedKeySpec(der)))
    } else KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val keys = mapOf(keyId to pair.public)
    fun envelope(revision: Long, game: CatalogModels.Game? = null, suffix: String = "", channel: String? = null): ByteArray {
        val games = if (game == null) "" else game.let {
            val caps = ""
            val artifact = it.artifacts.getValue("android")
            """{"gameId":"${it.gameId}","version":"${it.version}","status":"${it.status}","entryBundle":"${it.bundle}","entryScene":"${it.scene}","requiredCapabilities":[$caps],"artifacts":{"android":{"platform":"android","engineBuildId":"${artifact.engineBuildId}","packageUrl":"${artifact.url}","archiveSize":${artifact.size},"archiveSha256":"${artifact.sha256}"}}}"""
        }
        val channelField = channel?.let { ",\"catalogChannel\":\"$it\"" } ?: ""
        val payload = ("""{"catalogRevision":$revision,"runtimeApiVersion":1,"games":[$games]$channelField}""" + suffix).toByteArray()
        return signed(payload)
    }
    fun signed(payload: ByteArray): ByteArray {
        val signature = Signature.getInstance("SHA256withECDSA").apply { initSign(pair.private); update(payload) }.sign()
        val base64 = Base64.getEncoder()
        return """{"schemaVersion":1,"algorithm":"ECDSA_P256_SHA256","keyId":"$keyId","payloadBase64":"${base64.encodeToString(payload)}","signatureBase64":"${base64.encodeToString(signature)}"}""".toByteArray()
    }
}
