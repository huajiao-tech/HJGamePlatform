package dev.gameplatform.sdk

import android.content.Context
import android.view.View

/** Changes presentation only: verification, retry eligibility and installation remain Core-owned. */
fun interface LoadingViewFactory {
    interface Controller {
        fun getView(): View
        fun render(state: ContentState, completedBytes: Long, totalBytes: Long, error: SdkError?, retry: Runnable?)
    }
    fun create(context: Context): Controller
}
