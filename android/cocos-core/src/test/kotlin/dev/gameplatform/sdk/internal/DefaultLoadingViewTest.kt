package dev.gameplatform.sdk.internal

import android.app.Activity
import android.view.View
import android.widget.Button
import dev.gameplatform.sdk.ContentState
import dev.gameplatform.sdk.SdkError
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 29], manifest = Config.NONE)
@LooperMode(LooperMode.Mode.PAUSED)
class DefaultLoadingViewTest {
    @Test fun progressIsRealAndOnlyReadyDismissesTheOverlay() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup()
        try {
            val controller = DefaultLoadingViewFactory().create(activity.get())
            activity.get().setContentView(controller.getView())
            val bar = controller.getView().findViewWithTag<GameLoadingProgressView>("hjgame-progress")
            controller.render(ContentState.DOWNLOADING, 37, 100, null, null)
            assertEquals(0.37f, bar.fraction!!, 0.0001f)
            assertEquals("下载中 37%", bar.contentDescription)
            controller.render(ContentState.VERIFYING, 100, 100, null, null)
            assertNull(bar.fraction)
            assertEquals(View.VISIBLE, controller.getView().visibility)
            controller.render(ContentState.DOWNLOADING, 8, 0, null, null)
            assertNull(bar.fraction)
            controller.render(ContentState.READY, 100, 100, null, null)
            assertEquals(View.GONE, controller.getView().visibility)
            assertFalse(bar.animationRunning)
        } finally { activity.pause().stop().destroy() }
    }

    @Test fun terminalErrorsNeverOfferRetryAndDetachedAnimationsStop() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup()
        try {
            val controller = DefaultLoadingViewFactory().create(activity.get())
            activity.get().setContentView(controller.getView())
            val retry = controller.getView().findViewWithTag<Button>("hjgame-retry")
            val bar = controller.getView().findViewWithTag<GameLoadingProgressView>("hjgame-progress")
            var calls = 0
            controller.render(ContentState.RETRYABLE_ERROR, 0, 0, SdkError(SdkError.Code.NETWORK, "offline", true), Runnable { calls++ })
            assertEquals(View.VISIBLE, retry.visibility)
            retry.performClick(); assertEquals(1, calls)
            controller.render(ContentState.TERMINAL_ERROR, 0, 0, SdkError(SdkError.Code.CATALOG_SIGNATURE, "bad signature"), Runnable { calls++ })
            assertEquals(View.GONE, retry.visibility)
            retry.performClick(); assertEquals(1, calls)
            controller.render(ContentState.CHECKING, 0, 0, null, null)
            activity.get().setContentView(View(activity.get()))
            assertFalse(bar.animationRunning)
        } finally { activity.pause().stop().destroy() }
    }
}
