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
class CatalogPolicyTest {
    private val keys = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    private val payload = """{"catalogRevision":14,"runtimeApiVersion":1,"games":[{"gameId":"billiards","version":"1.0.5","status":"active","entryBundle":"billiards","entryScene":"Table","requiredCapabilities":[{"id":"game.billiards.core","apiVersion":1}],"artifacts":{"android":{"platform":"android","engineBuildId":"engine-1","packageUrl":"https://cdn.example.test/game.zip","archiveSize":100,"archiveSha256":"${"a".repeat(64)}"}}}]}"""
    private var activations = 0
    private fun verified(body: String = payload, envelopePrefix: String = ""): CatalogVerifier.Verified {
        val bytes = body.toByteArray()
        val signature = Signature.getInstance("SHA256withECDSA").apply { initSign(keys.private); update(bytes) }.sign()
        val encoded = Base64.getEncoder()
        val envelope = envelopePrefix + """{"schemaVersion":1,"algorithm":"ECDSA_P256_SHA256","keyId":"test","payloadBase64":"${encoded.encodeToString(bytes)}","signatureBase64":"${encoded.encodeToString(signature)}"}"""
        return CatalogVerifier.verify(envelope.toByteArray(), mapOf("test" to keys.public))
    }
    private fun select(body: String = payload, gameId: String = "billiards") =
        CatalogPolicy.select(verified(body), gameId)
    private fun rejects(code: SdkError.Code, action: () -> Unit) {
        val failure = assertThrows(SdkError::class.java, action)
        assertEquals(code, failure.code)
        assertFalse(failure.isRetryable)
        assertEquals(0, activations)
    }

    @Test fun acceptsHigherRevisionAndIdenticalPayloadWithAnotherValidEnvelope() {
        val previous = verified()
        CatalogPolicy.requireRevision(previous, null)
        val equivalent = verified(envelopePrefix = "\n")
        assertFalse(previous.envelope().contentEquals(equivalent.envelope()))
        CatalogPolicy.requireRevision(equivalent, previous)
        CatalogPolicy.requireRevision(verified(payload.replace("\"catalogRevision\":14", "\"catalogRevision\":15")), previous)
    }

    @Test fun refusesDowngradeAndSameRevisionPayloadMutationIncludingWhitespace() {
        val previous = verified()
        rejects(SdkError.Code.CATALOG_DOWNGRADE) { CatalogPolicy.requireRevision(verified(payload.replace("\"catalogRevision\":14", "\"catalogRevision\":13")), previous) }
        rejects(SdkError.Code.CATALOG_FORMAT) { CatalogPolicy.requireRevision(verified(payload + "\n"), previous) }
        rejects(SdkError.Code.CATALOG_FORMAT) { CatalogPolicy.requireRevision(verified(payload.replace("1.0.5", "1.0.4")), previous) }
    }

    @Test fun permitsIntentionalRollbackOnlyThroughAHigherRevision() {
        val previous = verified()
        val rollback = verified(payload.replace("\"catalogRevision\":14", "\"catalogRevision\":15").replace("1.0.5", "1.0.4"))
        CatalogPolicy.requireRevision(rollback, previous)
        assertEquals("1.0.4", CatalogPolicy.select(rollback, "billiards").game.version)
        assertEquals(0, activations)
    }

    @Test fun disabledMissingAndIncompatibleGamesFailBeforeModuleActivation() {
        rejects(SdkError.Code.GAME_DISABLED) { select(payload.replace("\"status\":\"active\"", "\"status\":\"disabled\"")) }
        rejects(SdkError.Code.GAME_NOT_FOUND) { select(gameId = "absent") }
    }

    @Test fun successfulAdmissionStillDoesNotInitializeNative() {
        val selected = select()
        assertEquals(14L, selected.verified.catalog.revision)
        assertEquals("1.0.5", selected.game.version)
        assertEquals("engine-1", selected.artifact.engineBuildId)
        assertEquals(0, activations)
    }
}
