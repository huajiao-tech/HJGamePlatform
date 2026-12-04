package example.hjgame.host

import android.app.Activity
import android.app.AlertDialog
import android.app.Application
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.*
import dev.gameplatform.sdk.*
import java.net.URI
import java.util.concurrent.Executors

class HostApplication : Application() {
    internal val state = HostState()
    internal val resources by lazy { DevelopmentDelivery(this) }
}

internal class HostCancellation : CancellationSignal {
    private var stopped = false
    private val actions = arrayListOf<Runnable>()
    @Synchronized override fun isCancelled() = stopped
    override fun onCancel(action: Runnable) { val now = synchronized(this) { if (stopped) true else { actions.add(action); false } }; if (now) action.run() }
    fun cancel() { val pending = synchronized(this) { stopped = true; actions.toList().also { actions.clear() } }; pending.forEach { it.run() } }
}

/** Selection only. The separate GameActivity owns the fullscreen runtime/session. */
class HostActivity : Activity() {
    private val host get() = application as HostApplication
    private val state get() = host.state
    private lateinit var root: LinearLayout
    private lateinit var status: TextView
    private lateinit var content: LinearLayout
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var cancel = HostCancellation()
    private var dead = false
    private var busy = false
    private var generation = 0L
    private var openingGame = false

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        // A launcher/adb MAIN intent can create another selector above the
        // still-running GameActivity. Finish only that duplicate, not its game.
        if (!isTaskRoot && intent.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER)) {
            finish(); return
        }
        render()
    }
    private fun label(value: String) { content.addView(TextView(this).apply { text = value; setPadding(0, 10, 0, 10) }) }
    private fun button(value: String, enabled: Boolean = true, identity: String? = null, action: () -> Unit) {
        content.addView(Button(this).apply { text = value; isEnabled = enabled; identity?.let { contentDescription = it }; setOnClickListener { action() } })
    }
    private fun render() {
        root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(24, 12, 24, 12) }
        content = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val scroll = ScrollView(this).apply { addView(content) }
        root.addView(scroll, LinearLayout.LayoutParams(-1, -1))
        status = TextView(this).apply { textSize = 14f; text = "HJGame Host · 独立 SDK 演示" }; content.addView(status)
        setContentView(root)
        if (state.mode == null) {
            label("先选择工作模式。上次选择仅作提示，不会自动进入。")
            val lastMode = getPreferences(0).getString("last-mode", "尚未选择")
            label("上次：$lastMode · ${getPreferences(0).getString("last-game", "尚未选择游戏")}")
            var choice = try { host.resources.preset() } catch (failure: Exception) { label(failure.message ?: "默认配置缺失"); return }
            if (BuildConfig.DEBUG) {
                if (choice == null) label("当前 Runtime 尚无匹配网络目录；可使用 USB 或包内示例。")
                HostMode.entries.forEach { mode -> button(mode.title, mode != HostMode.NETWORK || choice != null) { state.chooseMode(mode, choice); getPreferences(0).edit().putString("last-mode", mode.title).apply(); render(); refresh() } }
                button("高级设置（仅本进程确认前）", choice != null) {
                    val fields = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
                    val url = EditText(this).apply { setText(choice?.url); hint = "HTTPS 目录地址"; inputType = 17 }
                    val channel = EditText(this).apply { setText(choice?.channel); hint = "签名通道"; isSingleLine = true }
                    fields.addView(url); fields.addView(channel)
                    AlertDialog.Builder(this).setTitle("网络预设").setView(fields).setNegativeButton("取消", null).setPositiveButton("保存") { _, _ ->
                        runCatching {
                            val parsed = URI(url.text.toString().trim())
                            require(parsed.scheme == "https" && parsed.host != null && parsed.userInfo == null)
                            require(channel.text.toString() != "legacy" && channel.text.toString().matches(Regex("[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")))
                            check(state.mode == null)
                            choice = NetworkChoice(parsed.toASCIIString(), channel.text.toString())
                            status.text = "高级配置已保存；请选择模式。"
                        }.onFailure { status.text = "配置无效（须为无凭据 HTTPS 和有效通道）" }
                    }.show()
                }
            } else {
                button(HostMode.NETWORK.title, choice != null) { state.chooseMode(HostMode.NETWORK, choice); render(); refresh() }
            }
        } else if (state.game == null) {
            label("${state.mode!!.title} · 释放后可选择其他兼容游戏")
            state.lastResult?.let { label(it) }
            button("刷新游戏列表", !busy) { refresh() }
            label("USB 未同步时：在电脑运行 hjgame dev，明确选择本设备和 Demo。")
        } else {
            label("${state.game!!.title} · ${state.mode!!.title} · 已锁定")
            label("游戏在独立全屏页面运行；返回或关闭游戏页后才可再次进入。")
            state.lastResult?.let { label(it) }
            button("再次进入该游戏") { openGame() }
            button("重新选择模式（需要重启）") {
                AlertDialog.Builder(this).setMessage("请在系统「应用信息」中强行停止 HJGame Host，再重新打开。返回桌面或划掉最近任务不保证进程结束。Demo 不会自动强制退出。")
                    .setNegativeButton("取消", null).setPositiveButton("打开应用信息") { _, _ ->
                        runCatching { startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))) }
                            .onFailure { status.text = "请手动进入系统设置 → 应用 → HJGame Host → 强行停止" }
                    }.show()
            }
        }
    }
    private fun <T> io(task: () -> T, result: (Result<T>) -> Unit) {
        if (busy) return
        busy = true; val id = ++generation; cancel = HostCancellation()
        worker.execute {
            val value = runCatching(task)
            main.post {
                busy = false
                if (!dead && id == generation) result(value)
            }
        }
    }
    private fun refresh() {
        if (busy || state.game != null) return
        status.text = "正在验签并读取列表（不下载游戏包）…"
        io({ host.resources.list(state.mode!!, state.network, cancel) }) { result ->
            render()
            result.onSuccess { list ->
                status.text = if (list.cached) "缓存列表 · 已重新验签，启动仍由 SDK 判定" else "目录列表 · 点击游戏进入"
                if (list.games.isEmpty()) label("暂无可用游戏。USB 请先同步，包内模式请重新构建所需示例，然后刷新。")
                list.games.forEach { row ->
                    button("${row.title} · ${row.version}\n${row.reason ?: row.details.ifBlank { "可进入" }}", row.reason == null, "game-row-${row.id}") {
                        launch(row)
                    }
                }
            }.onFailure { failure -> status.text = "列表不可用：${code(failure)}。可刷新重试；未切换到其他来源。" }
        }
    }
    private fun launch(row: HostGame) {
        state.chooseGame(row); getPreferences(0).edit().putString("last-game", row.title.take(80)).apply(); render(); openGame()
    }
    private fun openGame() {
        if (openingGame || busy || state.occupied) { status.text = "游戏正在加载或释放，请完成后再进入"; return }
        openingGame = true
        startActivity(Intent(this, GameActivity::class.java))
    }
    private fun code(error: Throwable) = (error as? SdkError)?.code?.name ?: error.message?.take(180) ?: "DEMO_SOURCE_ERROR"
    override fun onResume() {
        super.onResume(); openingGame = false
        if (!isFinishing) { render(); if (state.mode != null && state.game == null && !state.occupied) refresh() }
    }
    override fun onDestroy() { dead = true; generation++; cancel.cancel(); worker.shutdown(); super.onDestroy() }
}
