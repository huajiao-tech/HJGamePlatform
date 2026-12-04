package dev.gameplatform.sdk

/** USB maintenance result; never a game/session failure. */
data class LocalDevelopmentCleanupResult(val status: String, val reason: String? = null) {
    fun interface Completion { fun complete(result: LocalDevelopmentCleanupResult) }
}
