package dev.gameplatform.sdk.internal

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import dev.gameplatform.sdk.ContentState
import dev.gameplatform.sdk.LoadingViewFactory
import dev.gameplatform.sdk.SdkError

/** Native View is intentional: an embeddable SDK cannot impose a host Activity/Compose stack. */
internal class DefaultLoadingViewFactory : LoadingViewFactory {
    override fun create(context: Context): LoadingViewFactory.Controller = object : LoadingViewFactory.Controller {
        private fun dp(value: Int) = (value * context.resources.displayMetrics.density).toInt()
        private val label = TextView(context).apply {
            gravity = Gravity.CENTER; textSize = 14f; setTextColor(0xffffffff.toInt())
        }
        private val progress = GameLoadingProgressView(context).apply { tag = "hjgame-progress" }
        private val retryButton = Button(context).apply {
            tag = "hjgame-retry"; text = "重试"; visibility = View.GONE
            setTextColor(0xff263122.toInt())
            background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT, intArrayOf(0xffffbd42.toInt(), 0xffff8126.toInt())).apply { cornerRadius = dp(24).toFloat() }
        }
        private val content = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER
            addView(progress, LinearLayout.LayoutParams(-1, dp(30)))
            addView(label, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) })
            addView(retryButton, LinearLayout.LayoutParams(dp(128), dp(48)).apply { topMargin = dp(18) })
        }
        private val root = FrameLayout(context).apply {
            background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(0xff173c18.toInt(), 0xff3f751f.toInt(), 0xff173c18.toInt()))
            addView(content, FrameLayout.LayoutParams(dp(280), -2, Gravity.CENTER))
            addOnLayoutChangeListener { _, left, _, right, _, _, _, _, _ ->
                val target = minOf(dp(280), ((right - left - paddingLeft - paddingRight).coerceAtLeast(0) * 0.72f).toInt())
                if (content.layoutParams.width != target) content.layoutParams = (content.layoutParams as FrameLayout.LayoutParams).apply { width = target }
            }
        }
        override fun getView(): View = root
        override fun render(state: ContentState, completedBytes: Long, totalBytes: Long, error: SdkError?, retry: Runnable?) {
            root.visibility = if (state == ContentState.READY) View.GONE else View.VISIBLE
            label.text = when (state) {
                ContentState.CHECKING -> "正在检查游戏资源…"
                ContentState.DOWNLOADING -> if (totalBytes > 0) "正在下载游戏 ${((completedBytes.toDouble() / totalBytes) * 100).toInt().coerceIn(0, 100)}%" else "正在下载游戏…"
                ContentState.VERIFYING -> "正在校验游戏资源…"
                ContentState.INSTALLING -> "正在准备游戏资源…"
                ContentState.LAUNCHING -> "正在启动游戏…"
                ContentState.READY -> "游戏已就绪"
                ContentState.RETRYABLE_ERROR -> if (error?.code == SdkError.Code.STORAGE) "存储空间不足或不可用，请检查后重试" else "游戏加载失败，请重试"
                ContentState.TERMINAL_ERROR -> when (error?.code) {
                    SdkError.Code.GAME_DISABLED -> "游戏暂不可用"
                    SdkError.Code.CAPABILITY_UNSUPPORTED, SdkError.Code.CAPABILITY_MISSING, SdkError.Code.CAPABILITY_VERSION_MISMATCH,
                    SdkError.Code.INCOMPATIBLE_ENGINE, SdkError.Code.INCOMPATIBLE_RUNTIME -> "当前客户端暂不支持此游戏，请升级客户端"
                    else -> "游戏资源验证失败，暂时无法进入"
                }
            }
            val failed = state == ContentState.RETRYABLE_ERROR || state == ContentState.TERMINAL_ERROR
            progress.visibility = if (failed) View.GONE else View.VISIBLE
            val fraction = if (state == ContentState.DOWNLOADING && totalBytes > 0)
                (completedBytes.toDouble() / totalBytes).coerceIn(0.0, 1.0).toFloat() else null
            val caption = when (state) {
                ContentState.DOWNLOADING -> fraction?.let { "下载中 ${(completedBytes.toDouble() / totalBytes * 100).toInt().coerceIn(0, 100)}%" } ?: "下载中"
                ContentState.VERIFYING -> "校验中"
                ContentState.INSTALLING -> "准备中"
                ContentState.LAUNCHING -> "启动中"
                ContentState.READY -> "已就绪"
                else -> "检查中"
            }
            progress.render(fraction, caption)
            val canRetry = state == ContentState.RETRYABLE_ERROR && retry != null
            retryButton.visibility = if (canRetry) View.VISIBLE else View.GONE
            retryButton.setOnClickListener(if (canRetry) View.OnClickListener { retry?.run() } else null)
        }
    }
}
