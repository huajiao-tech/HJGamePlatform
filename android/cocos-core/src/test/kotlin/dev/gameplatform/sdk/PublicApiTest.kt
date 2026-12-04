package dev.gameplatform.sdk

import org.junit.Assert.*
import org.junit.Test

class PublicApiTest {
    @Test fun requestDoesNotLoadAndroidOrNativeRuntime() {
        val request = GameRequest("billiards", "launch-1")
        assertEquals("billiards", request.gameId)
        assertEquals("launch-1", request.launchId)
        for (value in listOf("", "a/b", "a b", "a".repeat(129))) {
            assertThrows(IllegalArgumentException::class.java) { GameRequest(value, "valid") }
            assertThrows(IllegalArgumentException::class.java) { GameRequest("valid", value) }
        }
    }

    @Test fun errorsRetainOldConstructorsAndPublishedEnumOrder() {
        assertFalse(SdkError(SdkError.Code.CATALOG_SIGNATURE, "signature").isRetryable)
        assertTrue(SdkError(SdkError.Code.NETWORK, "network", true).isRetryable)
        val cause = IllegalStateException("cause")
        assertSame(cause, SdkError(SdkError.Code.STORAGE, "storage", true, cause).cause)
        assertEquals(24, SdkError.Code.values().size)
        assertEquals(SdkError.Code.CANCELLED, SdkError.Code.values().last())
        assertArrayEquals(arrayOf("CHECKING", "DOWNLOADING", "VERIFYING", "INSTALLING", "LAUNCHING", "READY", "RETRYABLE_ERROR", "TERMINAL_ERROR"), ContentState.values().map { it.name }.toTypedArray())
    }

    @Test fun interfaceDefaultsRemainRealJvmDefaultMethods() {
        assertTrue(GameSession::class.java.getMethod("close").isDefault)
        assertTrue(SessionListener::class.java.getMethod("onReady", String::class.java, String::class.java).isDefault)
        TelemetrySink.NONE.record("test", emptyMap())
    }
}
