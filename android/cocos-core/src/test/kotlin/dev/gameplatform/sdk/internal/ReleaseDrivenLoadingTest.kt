package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.HJGameSdk
import dev.gameplatform.sdk.SdkConfig
import org.junit.Assert.*
import org.junit.Test
import java.net.URI

class ReleaseDrivenLoadingTest {
    @Test fun businessHostCannotRegisterCapabilitiesOrOverrideRuntimeContentSelection() {
        val names = SdkConfig.Builder::class.java.methods.map { it.name }.toSet()
        for (name in listOf("addCapabilityModule", "catalogUri", "catalogChannel", "engineBuildId", "runtimeApiVersion")) assertFalse(name, name in names)
    }
    @Test fun sdkReportsTheBuiltReleaseInsteadOfAConstantProtocolVersion() {
        assertTrue(HJGameSdk.sdkVersion().matches(Regex("(?:0|[1-9][0-9]{0,2})\\.(?:0|[1-9][0-9]{0,2})\\.(?:0|[1-9][0-9]{0,2})")))
    }
    @Test fun resolvedSourceRejectsCredentialsAndInvalidChannels() {
        assertEquals("test-a", ResolvedContent(URI("https://content.example.test/catalog"), "test-a").channel)
        for (uri in listOf("http://content.example.test/catalog", "https://user:secret@content.example.test/catalog", "https://content.example.test/catalog#fragment"))
            assertThrows(IllegalArgumentException::class.java) { ResolvedContent(URI(uri), "test-a") }
        assertThrows(IllegalArgumentException::class.java) { ResolvedContent(URI("https://content.example.test/catalog"), "legacy") }
    }
}
