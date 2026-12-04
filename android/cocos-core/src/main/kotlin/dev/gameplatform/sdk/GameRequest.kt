package dev.gameplatform.sdk

/** A launch identity, independent of any host account or game-specific room. */
class GameRequest(val gameId: String, val launchId: String) {
    internal var contentSource: dev.gameplatform.sdk.internal.ResolvedContent? = null
    init {
        require(gameId.matches(IDENTIFIER)) { "Invalid gameId" }
        require(launchId.matches(IDENTIFIER)) { "Invalid launchId" }
    }

    private companion object {
        val IDENTIFIER = Regex("[A-Za-z0-9_.-]{1,128}")
    }
}
