package dev.gameplatform.sdk

/** Main-thread callbacks cease immediately when the owning session is destroyed. */
interface SessionListener {
    fun onStateChanged(state: ContentState, completedBytes: Long, totalBytes: Long) {}
    fun onReady(gameId: String, gameVersion: String) {}
    fun onEvent(eventJson: String) {}
    fun onError(error: SdkError)
}
