package example.hjgame.host

import org.junit.Assert.*
import org.junit.Test

class HostStateTest {
    @Test fun localModesNeedNoNetworkButNetworkMustBeConfigured() {
        HostState().chooseMode(HostMode.BUNDLED)
        HostState().chooseMode(HostMode.USB)
        val state = HostState()
        assertThrows(IllegalStateException::class.java) { state.chooseMode(HostMode.NETWORK) }
        assertNull(state.mode)
        state.chooseMode(HostMode.USB)
    }
    private val choice = NetworkChoice("https://example.com/catalog", "test-channel")
    private val game = HostGame("gomoku", "五子棋", "1.0.0")
    @Test fun modeStaysFixedButGameUnlocksAfterRelease() {
        val state = HostState(); state.chooseMode(HostMode.BUNDLED, choice); state.chooseGame(game)
        assertThrows(IllegalStateException::class.java) { state.chooseMode(HostMode.NETWORK, choice) }
        assertThrows(IllegalStateException::class.java) { state.chooseGame(game.copy(id = "other")) }
        val lease = state.acquire(); state.release(lease)
        assertNull(state.game); assertEquals(HostMode.BUNDLED, state.mode)
        state.chooseGame(game.copy(id = "billiards"))
        assertEquals("billiards", state.game!!.id)
    }
    @Test fun aNewProcessCanChooseAgainButAnotherScreenCannot() {
        val process = HostState(); process.chooseMode(HostMode.USB, choice)
        val recreatedScreenState = process
        assertThrows(IllegalStateException::class.java) { recreatedScreenState.chooseMode(HostMode.NETWORK, choice) }
        HostState().chooseMode(HostMode.NETWORK, choice)
    }
    @Test fun oldReleaseCannotUnlockAnotherSession() {
        val state = HostState(); state.chooseMode(HostMode.NETWORK, choice); state.chooseGame(game)
        val first = state.acquire(); assertThrows(IllegalStateException::class.java) { state.acquire() }
        state.release(first); state.chooseGame(game); val second = state.acquire(); state.release(first)
        assertTrue(state.occupied); state.release(second); assertFalse(state.occupied)
    }
    @Test fun switchesBetweenCompatibleGamesOnlyAfterRuntimeRelease() {
        val state = HostState(); state.chooseMode(HostMode.BUNDLED); state.initialized = true
        for (id in listOf("billiards", "gomoku", "billiards", "core-smoke")) {
            val selected = game.copy(id = id)
            state.chooseGame(selected); val lease = state.acquire()
            assertThrows(IllegalStateException::class.java) { state.chooseGame(game) }
            state.release(lease)
            assertNull(state.game); assertFalse(state.occupied); assertTrue(state.initialized)
            assertEquals(HostMode.BUNDLED, state.mode)
        }
    }
    @Test fun incompatibleGameNeverLocksSelection() {
        val state = HostState(); state.chooseMode(HostMode.NETWORK, choice)
        assertThrows(IllegalStateException::class.java) { state.chooseGame(game.copy(reason = "missing capability")) }
        assertNull(state.game)
    }
}
