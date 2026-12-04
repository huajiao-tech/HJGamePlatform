package dev.gameplatform.sdk.internal

import android.app.Activity
import android.view.View
import dev.gameplatform.sdk.SdkError

/** Core-owned Native boundary. All methods/events are main-thread confined. */
internal interface GameRuntime {
    val view: View
    fun start()
    fun pause(paused: Boolean)
    fun sendEvent(json: String)
    fun release()

    interface Listener {
        fun ready()
        fun event(json: String)
        fun failed(error: SdkError)
        /** Actual Native cleanup + fresh Launcher handshake, never just a release timeout. */
        fun released()
    }

    fun interface Factory {
        /** Construction must not start Native or deliver callbacks; start() does that explicitly. */
        fun create(host: Activity, launch: String, listener: Listener): GameRuntime
    }
}

/** Loaded only after platform/admission, never from initialize or an unsupported API query. */
internal object RuntimeBinding : GameRuntime.Factory {
    override fun create(host: Activity, launch: String, listener: GameRuntime.Listener): GameRuntime {
        try {
            val factory = Class.forName("dev.gameplatform.runtime.CocosRuntimeFactory").getDeclaredConstructor().newInstance() as GameRuntime.Factory
            return factory.create(host, launch, listener)
        } catch (failure: ReflectiveOperationException) {
            throw SdkError(SdkError.Code.RUNTIME_START, "Cocos Runtime is not available in this SDK distribution", false, failure)
        }
    }
}
