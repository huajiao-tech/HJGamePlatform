package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CancellationSignal
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

/** One delivery attempt, never reset/reused for retries. Cancellation never waits for disk I/O. */
internal class OperationToken : CancellationSignal {
    val id: String = UUID.randomUUID().toString()
    private val cancelled = AtomicBoolean()
    private val listeners = mutableListOf<Runnable>()

    override fun isCancelled(): Boolean = cancelled.get()

    override fun onCancel(action: Runnable) {
        val runNow = synchronized(listeners) {
            if (cancelled.get()) true else { listeners.add(action); false }
        }
        if (runNow) runSafely(action)
    }

    fun cancel(dispatch: (Runnable) -> Unit = { it.run() }) {
        if (!cancelled.compareAndSet(false, true)) return
        val actions = synchronized(listeners) { listeners.toList().also { listeners.clear() } }
        if (actions.isNotEmpty()) dispatch(Runnable { actions.forEach(::runSafely) })
    }

    fun check() = ContentHttp.checkCancelled(this)

    private fun runSafely(action: Runnable) {
        // A host-provided cancellation hook cannot prevent cancellation of the other resources.
        try { action.run() } catch (_: Exception) { android.util.Log.w("HJGameSDK", "Cancellation hook failed") }
    }
}
