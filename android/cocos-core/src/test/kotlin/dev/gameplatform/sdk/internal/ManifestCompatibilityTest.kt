package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], manifest = Config.NONE)
class ManifestCompatibilityTest {
    private fun value(minimum: Any? = null): GameManifest {
        val json = JSONObject(PackageFixtures.manifest())
        if (minimum != null) json.put("minSdkVersion", minimum)
        return GameManifest.parse(json.toString().toByteArray())
    }
    @Test fun schema4AllowsAnOptionalMinimum() {
        val manifest = value()
        assertNull(manifest.minSdkVersion)
        assertEquals("billiards", manifest.bundle)
        manifest.requireSDK("0.4.1")
        value("0.4.1").requireSDK("0.4.1")
        value("0.4.0").requireSDK("0.4.1")
        assertEquals(SdkError.Code.INCOMPATIBLE_RUNTIME, assertThrows(SdkError::class.java) {
            value("0.4.2").requireSDK("0.4.1")
        }.code)
    }
    @Test fun invalidMinimumIsRejected() {
        for (minimum in listOf(JSONObject.NULL, "", "00.4.1", "0.4.1-1", "0.4.1\n", "1000.0.0", 4, true)) {
            assertEquals(SdkError.Code.PACKAGE_FORMAT, assertThrows(SdkError::class.java) { value(minimum) }.code)
        }
    }
    @Test fun numericalOrderingAndRuntimeAPIValueAreIndependent() {
        assertTrue(SdkVersion.compare("0.4.10", "0.4.9") > 0)
        assertTrue(SdkVersion.compare("1.0.0", "0.999.999") > 0)
        val game = PackageFixtures.game(byteArrayOf())
        value().copy(runtimeApiVersion = 2).requireIdentity(game, game.artifacts.getValue("android"), 1, "android")
    }
}
