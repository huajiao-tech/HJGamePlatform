package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], manifest = Config.NONE)
class GameManifestTest {
    private val json = PackageFixtures.manifest()
    private fun reject(value: String) = assertEquals(SdkError.Code.PACKAGE_FORMAT,
        assertThrows(SdkError::class.java) { GameManifest.parse(value.toByteArray()) }.code)

    @Test fun neutralSchema4UsesTheSameIdentityAndMinimumRules() {
        val value = org.json.JSONObject(json).put("schemaVersion", 4).put("minSdkVersion", "0.4.1")
        value.remove("platform"); value.remove("engineBuildId"); value.remove("requiredCapabilities")
        val manifest = GameManifest.parse(value.toString().toByteArray())
        assertNull(manifest.platform)
        val game = PackageFixtures.game(byteArrayOf())
        manifest.requireIdentity(game, game.artifacts.getValue("android"), 1, "android", true)
        value.put("platform", "ios")
        assertThrows(SdkError::class.java) { GameManifest.parse(value.toString().toByteArray()).requireIdentity(game, game.artifacts.getValue("android"), 1, "android", true) }
        value.put("platform", org.json.JSONObject.NULL)
        reject(value.toString())
        reject(org.json.JSONObject(json).also { it.remove("platform") }.toString())
    }

    @Test fun parsesZeroLengthFileAndImmutableDeclarations() {
        val manifest = GameManifest.parse(json.toByteArray())
        assertEquals(0L, manifest.files.getValue("bundle/empty.txt").size)
        assertEquals("billiards", manifest.bundle)
        assertThrows(UnsupportedOperationException::class.java) { (manifest.files as MutableMap).clear() }
    }

    @Test fun requiresExactFieldTypesAndLimits() {
        for ((original, replacement) in listOf("\"schemaVersion\":3" to "\"schemaVersion\":2",
            "\"schemaVersion\":3" to "\"schemaVersion\":3,\"schemaVersion\":3",
            "\"runtimeApiVersion\":1" to "\"runtimeApiVersion\":true",
            "\"platform\":\"android\"" to "\"platform\":\"web\"",
            "\"size\":0" to "\"size\":16777217", "\"size\":0" to "\"size\":-1",
            "\"size\":0" to "\"size\":\"0\"", "\"size\":0" to "\"size\":0.0",
            "\"version\":\"1.0.5\"" to "\"version\":\"01.0.5\"")) reject(json.replace(original, replacement))
        reject(json.dropLast(1) + ",\"unknown\":1}")
        reject(PackageFixtures.manifest(emptyMap()))
        reject(json.replace("\"files\":[", "\"files\":[null,"))
    }

    @Test fun rejectsTraversalLinksExecutableNamesAndPortableAliases() {
        for (path in listOf("bundle/../x", "bundle/./x", "bundle//x", "/bundle/x", "bundle/a\\b", "C:/x",
            "manifest.json", "bundle/x/", "bundle/x\u0000", "bundle/test.SO", "bundle/Foo.framework/a", "bundle/x.wasm")) {
            reject(PackageFixtures.manifest(PackageFixtures.bundle + (path to byteArrayOf())))
        }
        reject(PackageFixtures.manifest(PackageFixtures.bundle + ("bundle/INDEX.js" to byteArrayOf())))
        reject(PackageFixtures.manifest(PackageFixtures.bundle + mapOf("bundle/é" to byteArrayOf(), "bundle/e\u0301" to byteArrayOf())))
        reject(PackageFixtures.manifest(PackageFixtures.bundle + mapOf("bundle/folder" to byteArrayOf(), "bundle/folder/child" to byteArrayOf())))
    }

    @Test fun rejectsDuplicatePathsMissingBootstrapAndExcessiveCountsOrExpandedSize() {
        val row = """{"path":"bundle/empty.txt","size":0,"sha256":"${PackageFixtures.sha(byteArrayOf())}"}"""
        reject(json.replace("\"files\":[", "\"files\":[$row,"))
        reject(PackageFixtures.manifest(mapOf("bundle/other.js" to byteArrayOf())))
        reject(PackageFixtures.manifest(PackageFixtures.bundle + (1..1022).associate { "bundle/f$it" to byteArrayOf() }))
        val rows = (1..4).joinToString(",") { row.replace("empty.txt", "big$it").replace("\"size\":0", "\"size\":16777216") }
        reject(json.replace("\"files\":[", "\"files\":[$rows,"))
        assertEquals(SdkError.Code.PACKAGE_FORMAT, assertThrows(SdkError::class.java) {
            GameManifest.parse(ByteArray(GameManifest.MAX_FILE_BYTES.toInt() + 1))
        }.code)
    }

    @Test fun everyIdentityFieldMustMatchTrustedCatalogSelection() {
        val game = PackageFixtures.game(byteArrayOf())
        val artifact = game.artifacts.getValue("android")
        val manifest = GameManifest.parse(json.toByteArray())
        manifest.requireIdentity(game, artifact, 1, "android")
        manifest.copy(engineBuildId = "different-historical-engine").requireIdentity(game, artifact, 1, "android")
        val variants = listOf(manifest.copy(gameId = "other"), manifest.copy(version = "1.0.4"), manifest.copy(platform = "ios"),
            manifest.copy(bundle = "other"),
            manifest.copy(scene = "other"))
        for (invalid in variants) assertEquals(SdkError.Code.PACKAGE_INTEGRITY, assertThrows(SdkError::class.java) {
            invalid.requireIdentity(game, artifact, 1, "android")
        }.code)
    }
}
