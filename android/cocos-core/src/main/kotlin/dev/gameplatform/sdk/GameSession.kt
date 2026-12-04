package dev.gameplatform.sdk

import android.view.View

/** Exactly one active game session per process; destruction is asynchronous and idempotent. */
interface GameSession : AutoCloseable {
    fun getView(): View
    fun configurePlatform(optionsJson: String)
    fun sendPlatformEvent(event: String, payloadJson: String)
    fun load()
    fun pause()
    fun resume()
    fun destroy()
    /** Runs on main only after delivery tasks and Native ownership have actually been released. */
    fun destroy(onReleased: Runnable?)
    override fun close() = destroy()
}
