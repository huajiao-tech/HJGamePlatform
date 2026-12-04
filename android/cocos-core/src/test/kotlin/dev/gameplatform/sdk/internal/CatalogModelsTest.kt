package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 28], manifest = Config.NONE)
class CatalogModelsTest {
    private val artifact = """{"platform":"android","engineBuildId":"engine-1","packageUrl":"https://cdn.example.test/game.zip","archiveSize":100,"archiveSha256":"${"a".repeat(64)}"}"""
    private val game = """{"gameId":"billiards","version":"1.0.4","status":"active","entryBundle":"billiards","entryScene":"Table","requiredCapabilities":[{"id":"cocos.lifecycle","apiVersion":1}],"artifacts":{"android":$artifact}}"""
    private fun catalog(game: String = this.game) = """{"catalogRevision":14,"runtimeApiVersion":1,"games":[$game]}""".toByteArray()
    private fun reject(game: String) {
        assertEquals(SdkError.Code.CATALOG_FORMAT, assertThrows(SdkError::class.java) { CatalogModels.parseCatalog(catalog(game)) }.code)
    }

    @Test fun parsesAllPlatformsWithoutNativeLoadingAndKeepsCatalogImmutable() {
        val multi = game.replace("\"android\":$artifact", "\"android\":$artifact,\"ios\":${artifact.replace("android", "ios")},\"harmony\":${artifact.replace("android", "harmony")}")
        val parsed = CatalogModels.parseCatalog(catalog(multi)).games.getValue("billiards")
        assertEquals(setOf("android", "ios", "harmony"), parsed.artifacts.keys)
        assertEquals("engine-1", parsed.artifacts.getValue("ios").engineBuildId)
        assertEquals(100L, parsed.artifacts.getValue("android").size)
        assertEquals("Table", parsed.scene)
        assertThrows(UnsupportedOperationException::class.java) { (parsed.artifacts as MutableMap).clear() }
    }

    @Test fun disabledAndEmptyCatalogRemainDataForAdmissionNotFallbackSignals() {
        assertEquals("disabled", CatalogModels.parseCatalog(catalog(game.replace("active", "disabled"))).games.getValue("billiards").status)
        assertTrue(CatalogModels.parseCatalog(catalog("")).games.isEmpty())
    }

    @Test fun validatesOptionalMetadataAndExactNestedFields() {
        val extra = game.dropLast(1) + ",\"displayName\":\"桌球\",\"description\":\"test\"}"
        assertEquals(1, CatalogModels.parseCatalog(catalog(extra)).games.size)
        reject(game.dropLast(1) + ",\"displayName\":3}")
        reject(game.dropLast(1) + ",\"unexpected\":true}")
        reject(game.replace("\"version\":\"1.0.4\",", ""))
        reject(game.replace("\"artifacts\":{", "\"artifacts\":{\"other\":{},"))
    }

    @Test fun rejectsDuplicateGameIdsCapabilitiesAndUnsupportedPlatforms() {
        reject("$game,$game")
        reject(game.replace("\"platform\":\"android\"", "\"platform\":\"ios\""))
        reject(game.replace("\"android\":", "\"ios\":"))
    }

    @Test fun validatesPackageTransportMetadataBeforeDownloading() {
        for (url in listOf("http://cdn.example.test/game.zip", "https://user:secret@cdn.example.test/game.zip", "https:///game.zip", "https://bad host/game.zip")) {
            reject(game.replace("https://cdn.example.test/game.zip", url))
        }
        for (size in listOf("0", "-1", "67108865", "1.5", "\"100\"", "null")) reject(game.replace("\"archiveSize\":100", "\"archiveSize\":$size"))
        reject(game.replace("a".repeat(64), "A".repeat(64)))
        reject(game.replace("engine-1", ""))
        reject(game.replace("engine-1", "a".repeat(257)))
    }

    @Test fun rejectsInvalidIdentifiersVersionsStatusAndCapabilityVersions() {
        for (id in listOf("", ".", "..", "a/b")) reject(game.replace("\"gameId\":\"billiards\"", "\"gameId\":\"$id\""))
        for (version in listOf("1", "01.0.0", "a.b.c")) reject(game.replace("1.0.4", version))
        assertEquals("1.0.5-beta+test", CatalogModels.parseCatalog(catalog(game.replace("1.0.4", "1.0.5-beta+test"))).games.getValue("billiards").version)
        reject(game.replace("active", "pending"))
    }
}
