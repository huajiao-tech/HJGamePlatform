package example.hjgame.host

// The importer exists only in Debug; Release tests must not add it back to the classpath.

import android.util.Base64
import dev.gameplatform.development.LocalGameDelivery
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.ECGenParameterSpec

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29])
class LocalGameDeliveryTest {
    @get:Rule val temporary = TemporaryFolder()
    private fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    private fun base64(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun fixture(): File {
        val root = temporary.newFolder()
        val workspace = "a".repeat(32); val runtime = "c".repeat(40); val build = "b".repeat(64)
        val channel = "dev-${runtime.take(12)}-$workspace"; val prefix = "snapshots/$build/"
        val key = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val bytes = "test archive bytes".toByteArray(); val sha = hash(bytes)
        val uri = "https://$workspace.hjgame.invalid/$build/$sha.zip"
        val artifact = JSONObject().put("packageUrl", uri).put("archiveSha256", sha).put("archiveSize", bytes.size).put("engineBuildId", "test-engine")
        val game = JSONObject().put("gameId", "sample-game").put("status", "active").put("artifacts", JSONObject().put("android", artifact))
        val payload = JSONObject().put("catalogChannel", channel).put("catalogRevision", 1).put("runtimeApiVersion", 1).put("games", JSONArray().put(game)).toString().toByteArray()
        val signature = Signature.getInstance("SHA256withECDSA").apply { initSign(key.private); update(payload) }.sign()
        val catalog = JSONObject().put("schemaVersion", 1).put("algorithm", "ECDSA_P256_SHA256").put("keyId", "dev-$workspace")
            .put("payloadBase64", base64(payload)).put("signatureBase64", base64(signature)).toString().toByteArray()
        val profile = JSONObject().put("schemaVersion", 1).put("mode", "hjgame-local").put("workspaceId", workspace).put("catalogChannel", channel)
            .put("runtimeSourceCommit", runtime).put("engineBuildId", "test-engine").put("platform", "android").put("keyId", "dev-$workspace")
            .put("publicKeyBase64", base64(key.public.encoded)).put("revision", 1).put("gameId", "sample-game").put("buildId", build)
            .put("catalogPath", prefix + "catalog.json").put("catalogSha256", hash(catalog)).put("packages", JSONObject().put(uri, prefix + sha + ".zip"))
        File(root, prefix).mkdirs(); File(root, prefix + "catalog.json").writeBytes(catalog)
        File(root, prefix + sha + ".zip").writeBytes(bytes); File(root, "current.json").writeText(profile.toString())
        return root
    }
    @Test fun missingProfileKeepsNormalNetworkMode() { assertNull(LocalGameDelivery.read(temporary.newFolder())) }
    @Test fun explicitDisableDoesNotDeleteSharedTrustedData() {
        val root = temporary.newFolder(); val marker = File(root, "shared-trusted-marker").apply { writeText("keep") }
        File(root, "current.json").writeText("{\"schemaVersion\":1,\"mode\":\"hjgame-disabled\"}")
        assertNull(LocalGameDelivery.read(root)); assertEquals("keep", marker.readText())
    }
    @Test fun signedSnapshotPassesWithoutNativeRuntime() {
        val snapshot = requireNotNull(LocalGameDelivery.read(fixture()))
        assertEquals("test-engine", snapshot.engineBuildId)
        assertEquals(1L, snapshot.revision)
    }
    @Test fun damagedPackageAndDuplicateMetadataFailClosed() {
        val root = fixture()
        root.walkTopDown().first { it.extension == "zip" }.writeText("damaged")
        assertThrows(IllegalArgumentException::class.java) { LocalGameDelivery.read(root) }
        File(root, "current.json").writeText("{\"revision\":1,\"revision\":2}")
        assertThrows(IllegalArgumentException::class.java) { LocalGameDelivery.read(root) }
    }
    @Test fun deeplyNestedMetadataIsRejected() {
        val root = temporary.newFolder()
        File(root, "current.json").writeText("{\"x\":" + "[".repeat(40) + "0" + "]".repeat(40) + "}")
        assertThrows(IllegalArgumentException::class.java) { LocalGameDelivery.read(root) }
    }
}
