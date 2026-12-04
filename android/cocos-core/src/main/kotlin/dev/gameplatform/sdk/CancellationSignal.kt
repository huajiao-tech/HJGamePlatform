package dev.gameplatform.sdk

/** Optional cooperative cancellation; legacy provider/transport descriptors stay unchanged. */
interface CancellationSignal {
    fun isCancelled(): Boolean
    /** Called once per registration, immediately when already cancelled. */
    fun onCancel(action: Runnable)
}
