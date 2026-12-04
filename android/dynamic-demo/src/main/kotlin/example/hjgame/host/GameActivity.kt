package example.hjgame.host

import android.app.Activity
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import dev.gameplatform.billiards.BilliardsCapability
import java.util.UUID
import org.json.JSONObject
import dev.gameplatform.sdk.*
import java.util.concurrent.Executors

/** Demo-owned fullscreen window. Core still only owns its embeddable View. */
class GameActivity : Activity(), SessionListener {
    private val host get() = application as HostApplication
    private val state get() = host.state
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val cancellation = HostCancellation()
    private lateinit var canvas: FrameLayout
    private lateinit var diagnostic: TextView
    private lateinit var closeButton: Button
    private lateinit var infoButton: Button
    private var session: GameSession? = null
    private var lease = 0L
    private var preparing = false
    private var releasing = false
    private var closing = false
    private var dead = false
    private var active = false

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        val root = FrameLayout(this).apply { setBackgroundColor(0xff10231b.toInt()) }
        canvas = FrameLayout(this)
        root.addView(canvas, FrameLayout.LayoutParams(-1, -1))
        diagnostic = TextView(this).apply {
            textSize = 13f; setTextColor(-1); setBackgroundColor(0xdd10231b.toInt())
            setPadding(dp(16), dp(12), dp(16), dp(12)); visibility = View.GONE
        }
        root.addView(diagnostic, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        val controls = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        closeButton = Button(this).apply { text = "关闭游戏"; setOnClickListener { requestClose() } }
        infoButton = Button(this).apply {
            text = "诊断"; setOnClickListener { diagnostic.visibility = if (diagnostic.visibility == View.VISIBLE) View.GONE else View.VISIBLE }
        }
        controls.addView(infoButton); controls.addView(closeButton)
        root.addView(controls, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.END))
        root.setOnApplyWindowInsetsListener { _, insets ->
            // Insets apply only to floating controls, never reduce the game canvas.
            val top = if (Build.VERSION.SDK_INT >= 28) maxOf(insets.systemWindowInsetTop, insets.displayCutout?.safeInsetTop ?: 0) else insets.systemWindowInsetTop
            (controls.layoutParams as FrameLayout.LayoutParams).also {
                it.topMargin = top; it.rightMargin = insets.systemWindowInsetRight; controls.layoutParams = it
            }
            (diagnostic.layoutParams as FrameLayout.LayoutParams).also { it.bottomMargin = insets.systemWindowInsetBottom; diagnostic.layoutParams = it }
            insets
        }
        setContentView(root); fullscreen()
        if (state.game == null || state.mode == null || state.occupied) {
            state.lastResult = "上次游戏仍在释放，或进程已重启；请从首页重新进入。"
            closing = true; super.finish(); return
        }
        lease = state.acquire(); preparing = true; showStatus("检查所选资源…")
        worker.execute {
            val result = runCatching { host.resources.prepare(state.mode!!, state.network, state.game!!.id) }
            main.post {
                preparing = false
                if (closing || dead || cancellation.isCancelled()) { finishWhenReleased(); return@post }
                result.onSuccess { startGame() }.onFailure { failed(it) }
            }
        }
    }

    private fun startGame() {
        try {
            if (!state.initialized) {
                HJGameSdk.initialize(host, host.resources.configuration(state.mode!!, state.network))
                state.initialized = true
            }
            val game = requireNotNull(state.game)
            val next = host.resources.create(this, game.id, UUID.randomUUID().toString(), this)
            session = next
            if (game.id == "billiards") next.configurePlatform("{\"soundEnabled\":true}")
            canvas.addView(next.getView(), FrameLayout.LayoutParams(-1, -1)); next.load()
            if (!active) next.pause()
        } catch (failure: Exception) { failed(failure); releaseSession() }
    }

    private fun showStatus(value: String) {
        state.lastResult = value
        if (!dead) { diagnostic.text = value; infoButton.contentDescription = "诊断 · $value" }
    }
    private fun failed(error: Throwable) {
        val code = (error as? SdkError)?.code?.name ?: error.message?.take(180) ?: "DEMO_SOURCE_ERROR"
        showStatus("进入失败 · $code · 关闭后可再次进入；未切换其他来源")
        if (!dead) diagnostic.visibility = View.VISIBLE
    }
    private fun requestClose() {
        if (!closing) {
            closing = true; cancellation.cancel()
            closeButton.isEnabled = false
            showStatus("正在关闭游戏，等待任务和 Runtime 释放…")
        }
        releaseSession(); finishWhenReleased()
    }
    private fun releaseSession() {
        if (releasing) return
        val old = session ?: return
        releasing = true
        old.destroy {
            session = null; releasing = false
            if (!dead) canvas.removeAllViews()
            finishWhenReleased()
        }
    }
    private fun finishWhenReleased() {
        if (!closing || preparing || releasing || session != null) return
        if (lease != 0L) { state.release(lease); lease = 0L; state.lastResult = "游戏已关闭并释放 · 可选择其他兼容游戏" }
        if (!dead && !isFinishing) super.finish()
    }

    override fun onStateChanged(state: ContentState, completedBytes: Long, totalBytes: Long) {
        if (!closing && !dead) showStatus("${host.state.mode!!.title} · ${state.name}")
    }
    override fun onReady(gameId: String, gameVersion: String) {
        if (closing || dead) return
        showStatus("READY · $gameId · 实际版本 $gameVersion\n${state.mode!!.title} · ${host.resources.diagnostics()}")
        if (gameId == "core-smoke" && canvas.findViewWithTag<View>("core-smoke-status") == null) {
            canvas.addView(TextView(this).apply {
                tag = "core-smoke-status"; text = "Core 示例已就绪\n独立全屏游戏页\n加载、绘制和释放验证"
                textSize = 22f; gravity = Gravity.CENTER
                setTextColor(0xff186844.toInt()); setBackgroundColor(0xffe6f5ed.toInt())
            }, FrameLayout.LayoutParams(-1, -1))
        }
    }
    override fun onError(error: SdkError) {
        if (!closing && !dead) { showStatus("${error.code.name} · 可重试=${error.isRetryable}"); diagnostic.visibility = View.VISIBLE }
    }
    override fun onEvent(eventJson: String) {
        if (closing || dead || state.game?.id != "gomoku") return
        val event = runCatching { JSONObject(eventJson) }.getOrNull() ?: return
        if (event.optString("type") == "exit-complete") requestClose()
    }
    override fun onResume() { super.onResume(); active = true; if (!closing) session?.resume(); fullscreen() }
    override fun onPause() { active = false; if (!closing) session?.pause(); super.onPause() }
    override fun onBackPressed() = requestClose()
    override fun finish() { if (::closeButton.isInitialized) requestClose() else super.finish() }
    override fun onDestroy() {
        dead = true; closing = true; cancellation.cancel(); worker.shutdown()
        releaseSession(); finishWhenReleased(); super.onDestroy()
    }
    override fun onWindowFocusChanged(hasFocus: Boolean) { super.onWindowFocusChanged(hasFocus); if (hasFocus) fullscreen() }
    @Suppress("DEPRECATION")
    private fun fullscreen() {
        if (Build.VERSION.SDK_INT >= 28) window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.let { it.hide(WindowInsets.Type.systemBars()); it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE }
        } else window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
    }
    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}
