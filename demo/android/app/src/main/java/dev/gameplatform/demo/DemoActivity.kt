package dev.gameplatform.demo

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.inputmethod.InputMethodManager
import android.widget.*
import dev.billiards.sdk.GamePlatformV2
import org.json.JSONObject
import org.json.JSONArray
import java.text.DateFormat
import java.util.Date
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

private object ProcessIdentity {
    var user: String? = null
    var guest: String? = null
}

private data class DemoGame(val id: String, val name: String)
private val guestCookie = Regex("__Host-game-demo-guest=[A-Za-z0-9._~%-]+")
private object DemoColors {
    val page = 0xff111b24.toInt()
    val panel = 0xff192934.toInt()
    val text = 0xffe8f0f4.toInt()
    val muted = 0xffa9bdc9.toInt()
    val border = 0xff405b6c.toInt()
    val divider = 0xff334753.toInt()
    val primary = 0xff31675a.toInt()
    val danger = 0xff693c43.toInt()
    val success = 0xffa8dbc7.toInt()
    val amber = 0xfff1ca7b.toInt()
    val light = 0xfff4f7fa.toInt()
}

class DemoActivity : Activity() {
    private val origin = URI(BuildConfig.DEMO_SERVICE_ORIGIN)
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private lateinit var sdk: GamePlatformV2
    private lateinit var userLabel: TextView
    private lateinit var roomLabel: TextView
    private lateinit var lobbyStatus: TextView
    private lateinit var roomStatus: TextView
    private lateinit var input: EditText
    private lateinit var game: FrameLayout
    private lateinit var gamePicker: Spinner
    private lateinit var create: Button
    private lateinit var join: Button
    private lateinit var leave: Button
    private lateinit var close: Button
    private lateinit var pickerLabel: TextView
    private lateinit var manualJoin: LinearLayout
    private lateinit var roomBar: LinearLayout
    private lateinit var roomList: LinearLayout
    private lateinit var listScroll: ScrollView
    private lateinit var listStatus: TextView
    private lateinit var refresh: Button
    private val listButtons = mutableListOf<Button>()
    private var foreground = false
    private var listActive = false
    private var listPending = false
    private var listHealthy = false
    private var listEpoch = 0
    private var listSignature: String? = null
    private val listTick = object : Runnable {
        override fun run() { if (listActive && !dead) { refreshRooms(); main.postDelayed(this, 5000) } }
    }
    private var config: JSONObject? = null
    private var games = emptyList<DemoGame>()
    private var room: JSONObject? = null
    private var controller: GamePlatformV2.GameController? = null
    private var epoch = 0
    private var busy = false
    private var leaving = false
    private var destroying = false
    private var started = false
    private var terminalFailed = false
    private var dead = false
    private var seated = false
    private var codePending = false
    private val user get() = config!!.getString("user_id")

    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
    private fun row() = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
    private fun label(text: String, size: Int, color: Int = DemoColors.text, bold: Boolean = false) =
        TextView(this).apply {
            this.text = text
            textSize = size.toFloat()
            setTextColor(color)
            includeFontPadding = false
            if (bold) typeface = Typeface.DEFAULT_BOLD
        }

    private fun rounded(fill: Int, radius: Int, border: Int = DemoColors.border) =
        GradientDrawable().apply { setColor(fill); cornerRadius = dp(radius).toFloat(); setStroke(dp(1), border) }

    private fun divider() = View(this).apply {
        setBackgroundColor(DemoColors.divider)
        layoutParams = LinearLayout.LayoutParams(-1, dp(1))
    }

    private fun button(parent: LinearLayout, text: String, compact: Boolean = false, danger: Boolean = false,
                       gap: Int = 0, action: () -> Unit) = Button(this).apply {
        this.text = text
        textSize = if (compact) 12f else 14f
        setTextColor(DemoColors.text)
        setAllCaps(false)
        includeFontPadding = false
        minimumHeight = 0
        minHeight = 0
        minimumWidth = 0
        minWidth = 0
        stateListAnimator = null
        val horizontal = dp(if (compact) 7 else 12)
        setPadding(horizontal, 0, horizontal, 0)
        background = RippleDrawable(ColorStateList.valueOf(0x33ffffff),
            rounded(if (danger) DemoColors.danger else DemoColors.primary, if (compact) 5 else 7), null)
        parent.addView(this, LinearLayout.LayoutParams(-2, dp(if (compact) 34 else 42)).apply {
            if (parent.orientation == LinearLayout.HORIZONTAL) marginStart = dp(gap) else topMargin = dp(gap)
        })
        setOnClickListener { action() }
    }

    private fun addLabel(parent: LinearLayout, view: View, spacing: Int = 0) {
        parent.addView(view, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(spacing) })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sdk = GamePlatformV2(this)
        val frame = FrameLayout(this).apply { setBackgroundColor(DemoColors.light) }
        window.statusBarColor = DemoColors.light
        window.navigationBarColor = DemoColors.light
        frame.setOnApplyWindowInsetsListener { view, insets ->
            if (Build.VERSION.SDK_INT >= 30) {
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                WindowInsets.CONSUMED
            } else insets
        }
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false)
        }
        val root = column().apply { setBackgroundColor(DemoColors.page); frame.addView(this) }
        listScroll = ScrollView(this).apply { isFillViewport = true; root.addView(this, LinearLayout.LayoutParams(-1, 0, 1f)) }
        val lobby = column().also { listScroll.addView(it) }
        val header = column().apply { setPadding(dp(20), dp(14), dp(20), dp(14)); setBackgroundColor(DemoColors.panel) }
        lobby.addView(header)
        val title = row().also { header.addView(it) }
        title.addView(label("游戏平台 Demo", 15, bold = true))
        title.addView(label("TEST", 11, DemoColors.amber).apply {
            background = rounded(DemoColors.panel, 4, 0xff8d7034.toInt())
            setPadding(dp(5), dp(2), dp(5), dp(2))
        }, LinearLayout.LayoutParams(-2, -2).apply { marginStart = dp(12) })
        userLabel = label("正在创建用户…", 12, DemoColors.muted)
        addLabel(header, userLabel, 8)
        lobby.addView(divider())
        val body = column().apply { setPadding(dp(14), dp(32), dp(14), dp(22)); lobby.addView(this) }
        addLabel(body, label("一起打一局", 28, bold = true))
        addLabel(body, label("创建房间，或从下方列表直接加入。", 15, DemoColors.muted), 16)
        val entry = row().also { addLabel(body, it, 16) }
        pickerLabel = label("游戏", 15).also { entry.addView(it) }
        gamePicker = Spinner(this).apply {
            contentDescription = "选择游戏"
            background = rounded(DemoColors.light, 5, DemoColors.light)
            setPopupBackgroundDrawable(rounded(DemoColors.light, 5, DemoColors.light))
            entry.addView(this, LinearLayout.LayoutParams(dp(116), dp(36)).apply { marginStart = dp(8) })
        }
        create = button(entry, "创建房间") {
            if (config == null) bootstrap()
            else games.getOrNull(gamePicker.selectedItemPosition)?.let { enter(null, it.id) }
        }.apply { contentDescription = "demo-create" }
        (create.layoutParams as LinearLayout.LayoutParams).marginStart = dp(8)
        val joinToggle = label("▸  通过房号或邀请链接加入", 15).apply {
            minimumHeight = dp(30)
            gravity = Gravity.CENTER_VERTICAL
            contentDescription = "通过房号或邀请链接加入"
            setOnClickListener {
                val expand = manualJoin.visibility != View.VISIBLE
                manualJoin.visibility = if (expand) View.VISIBLE else View.GONE
                text = (if (expand) "▾" else "▸") + "  通过房号或邀请链接加入"
            }
        }
        addLabel(body, joinToggle, 24)
        manualJoin = column().apply { visibility = View.GONE }
        addLabel(body, manualJoin, 12)
        input = EditText(this).apply {
            hint = "粘贴完整房号或邀请链接"
            contentDescription = "房号或邀请链接"
            isSingleLine = true
            textSize = 14f
            setTextColor(DemoColors.text)
            setHintTextColor(DemoColors.muted)
            setPadding(dp(12), 0, dp(12), 0)
            background = rounded(0xff223a49.toInt(), 7)
            manualJoin.addView(this, LinearLayout.LayoutParams(-1, dp(42)))
        }
        join = button(manualJoin, "加入房间", gap = 12) {
            try { val invite = RoomInput.invitation(input.text.toString(), origin); enter(invite.roomId, invite.gameId) }
            catch (e: Exception) { show(e.message ?: "房号无效") }
        }
        body.addView(divider().apply { (layoutParams as LinearLayout.LayoutParams).topMargin = dp(8) })
        val heading = row().also { addLabel(body, it, 20) }
        heading.addView(label("房间列表", 20, bold = true), LinearLayout.LayoutParams(0, -2, 1f))
        refresh = button(heading, "刷新列表") { refreshRooms() }.apply { contentDescription = "demo-refresh" }
        addLabel(body, label("每 5 秒自动刷新 · 可直接加入或关闭本 Demo 的房间", 13, DemoColors.muted), 10)
        listStatus = label("正在读取房间…", 13, DemoColors.muted).apply { contentDescription = "demo-list-status" }
        addLabel(body, listStatus, 10)
        roomList = column().also { addLabel(body, it) }
        lobbyStatus = label("准备中", 15, DemoColors.success).also { addLabel(body, it, 8) }

        roomBar = column().also { root.addView(it) }
        val controls = row().apply {
            setPadding(dp(6), dp(3), dp(6), dp(3))
            setBackgroundColor(DemoColors.panel)
            roomBar.addView(this)
        }
        roomLabel = label("", 11, DemoColors.muted).apply {
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            controls.addView(this, LinearLayout.LayoutParams(0, -2, 1f))
        }
        button(controls, "复制房号", compact = true, gap = 4) { copy(room?.optString("room_id")) }
        button(controls, "复制邀请", compact = true, gap = 4) { room?.let { copy("$origin${it.getString("invite_path")}") } }
        leave = button(controls, "退出", compact = true, gap = 4) { requestLeave(false) }.apply { contentDescription = "demo-leave" }
        close = button(controls, "关房", compact = true, danger = true, gap = 4) {
            room?.let { confirmClose(it.getString("room_id"), it.getString("mg_id")) }
        }.apply { contentDescription = "demo-close-current" }
        roomBar.addView(divider())
        roomStatus = label("", 11, DemoColors.success).apply {
            setPadding(dp(8), dp(2), dp(8), dp(3))
            roomBar.addView(this)
        }
        game = FrameLayout(this).also { root.addView(it, LinearLayout.LayoutParams(-1, 0, 1f)) }
        setContentView(frame)
        if (Build.VERSION.SDK_INT >= 30) frame.post {
            val lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            frame.windowInsetsController?.setSystemBarsAppearance(lightBars, lightBars)
        }
        buttons(); bootstrap()
    }
    private fun show(text: String) {
        if (!dead) { lobbyStatus.text = text; roomStatus.text = text }
    }
    private fun buttons() {
        if (dead) return
        val lobby = room == null
        listScroll.visibility = if (lobby) View.VISIBLE else View.GONE
        roomBar.visibility = if (lobby) View.GONE else View.VISIBLE
        game.visibility = roomBar.visibility
        gamePicker.visibility = if (games.size > 1) View.VISIBLE else View.GONE
        pickerLabel.visibility = gamePicker.visibility
        gamePicker.isEnabled = !busy
        input.isEnabled = lobby && !busy
        create.text = if (config == null) "重试连接" else games.singleOrNull()?.let { "创建${it.name}房间" } ?: "创建房间"
        create.isEnabled = lobby && !busy && (config == null || games.isNotEmpty())
        join.isEnabled = lobby && !busy && games.isNotEmpty()
        close.visibility = if (!lobby && room?.let { canClose(it) } == true) View.VISIBLE else View.GONE
        leave.isEnabled = !lobby && !leaving && !destroying; close.isEnabled = !lobby && !busy && !leaving && !destroying
        for (b in listButtons) b.isEnabled = !busy && listHealthy && b.tag == "open"
        updateListPolling()
    }
    private fun gameName(id: String): String = games.find { it.id == id }?.name ?: "游戏"
    private fun canClose(member: JSONObject): Boolean =
        config?.optBoolean("owner_only_close") != true || member.optString("created_by") == user

    private fun catalog(profile: JSONObject): List<DemoGame> {
        val listed = profile.getJSONArray("games")
        val allowed = api("games?platform=android").getJSONArray("mg_info_list")
        val ids = (0 until allowed.length()).map { allowed.getJSONObject(it).getString("mg_id") }.toSet()
        return (0 until listed.length()).map {
            val item = listed.getJSONObject(it)
            DemoGame(item.getString("mg_id"), item.getString("name"))
        }.filter { RoomInput.validGameId(it.id) && it.name.isNotBlank() && it.id in ids }
    }

    private fun updateListPolling() {
        val active = !dead && foreground && room == null && config != null
        if (active == listActive) return
        listActive = active; ++listEpoch; listPending = false; main.removeCallbacks(listTick)
        if (active) main.post(listTick)
    }
    private fun refreshRooms() {
        if (!listActive || listPending || dead) return
        val generation = listEpoch; val expected = config ?: return; val uid = expected.getString("user_id")
        listPending = true; refresh.isEnabled = false
        network({
            val data = api("rooms"); val boot = data.getString("boot_id"); val rows = data.getJSONArray("rooms")
            check(rows.length() <= 128) { "房间列表响应无效" }
            val ids = mutableSetOf<String>()
            val known = expected.getJSONArray("games")
            val gameIds = (0 until known.length()).map { known.getJSONObject(it).getString("mg_id") }.toSet()
            for (i in 0 until rows.length()) { val r = rows.getJSONObject(i); check(RoomInput.parse(r.getString("room_id")) == r.getString("room_id") && r.getString("room_id").startsWith("d-$boot-") && ids.add(r.getString("room_id")) && r.getString("mg_id") in gameIds && r.getString("state") in listOf("open", "closing") && r.getInt("member_count") >= 0 && r.getLong("created_at") > 0) { "房间列表响应无效" } }
            if (boot != expected.getString("boot_id")) {
                val fresh = api("bootstrap", JSONObject().put("user_id", uid))
                check(fresh.getString("user_id") == uid && fresh.getString("boot_id") == boot && listOf("app_id", "app_key", "environment", "public_origin", "platform_origin").all { fresh.getString(it) == expected.getString(it) }) { "Demo 正在重启，请刷新列表" }
                data.put("bootstrap", fresh)
            }
            data
        }, { data ->
            if (generation != listEpoch || !listActive) return@network
            data.optJSONObject("bootstrap")?.let { config = it }
            listPending = false; listHealthy = true; refresh.isEnabled = true
            val rows = data.getJSONArray("rooms"); val signature = rows.toString()
            if (signature != listSignature) { listSignature = signature; renderRooms(rows) }
            listStatus.text = "${rows.length()} 间房 · 更新于 ${DateFormat.getTimeInstance(DateFormat.MEDIUM).format(Date())}"
            buttons()
        }, { error ->
            if (generation == listEpoch && listActive) { listPending = false; listHealthy = false; refresh.isEnabled = true; listStatus.text = "刷新失败 · $error · 可手动重试"; buttons() }
        })
    }
    private fun renderRooms(rows: JSONArray) {
        val y = listScroll.scrollY; roomList.removeAllViews(); listButtons.clear()
        if (rows.length() == 0) {
            addLabel(roomList, label("还没有房间，创建一个邀请朋友加入吧。", 14).apply {
                gravity = Gravity.CENTER
                setPadding(dp(12), dp(38), dp(12), dp(38))
                background = rounded(DemoColors.page, 10).apply {
                    setStroke(dp(1), DemoColors.border, dp(3).toFloat(), dp(2).toFloat())
                }
            }, 10)
        }
        for (i in 0 until rows.length()) {
            val r = rows.getJSONObject(i); val id = r.getString("room_id"); val state = r.getString("state")
            val gameId = r.getString("mg_id")
            val card = column().apply {
                setPadding(dp(16), dp(16), dp(16), dp(16))
                background = rounded(DemoColors.panel, 10, 0xff334b5b.toInt())
            }
            addLabel(roomList, card, 10)
            val heading = row().also { card.addView(it) }
            heading.addView(label(gameName(gameId) + if (r.getString("created_by") == user) " · 我创建的房间" else "", 17, bold = true),
                LinearLayout.LayoutParams(0, -2, 1f))
            heading.addView(label(if (state == "open") "开放" else "关闭中", 12, if (state == "open") DemoColors.success else DemoColors.amber))
            addLabel(card, label(id, 12, DemoColors.muted), 10)
            val time = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(r.getLong("created_at")))
            addLabel(card, label("${r.getInt("member_count")} 名成员 · $time", 13, DemoColors.muted), 10)
            val actions = row().also { addLabel(card, it, 10) }
            fun action(text: String, identifier: String, danger: Boolean = false, task: () -> Unit) {
                listButtons += button(actions, text, danger = danger, gap = if (actions.childCount == 0) 0 else 8) {
                    if (!busy) task()
                }.apply { contentDescription = identifier; tag = state }
            }
            if (games.any { it.id == gameId }) action("加入房间", "demo-list-join-$id") { enter(id, gameId) }
            action("复制邀请", "demo-list-copy-$id") { copy("$origin/demo/?mg_id=$gameId&room_id=$id") }
            if (canClose(r)) action(if (state == "open") "关闭房间" else "关闭中…", "demo-list-close-$id", danger = true) { confirmClose(id, gameId) }
        }
        listScroll.post { if (!dead) listScroll.scrollTo(0, y) }
    }
    private fun confirmClose(id: String, gameId: String) {
        if (busy) return
        AlertDialog.Builder(this).setTitle("关闭房间").setMessage("将结束此房间所有参与者的玩法，确定继续吗？\n\n$id").setNegativeButton("取消", null).setPositiveButton("确认关闭") { _, _ -> closeRoom(id, gameId) }.show()
    }
    private fun copy(value: String?) { if (value.isNullOrEmpty()) return; (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("游戏房间", value)); show("已复制") }
    private fun api(path: String, body: JSONObject? = null): JSONObject {
        val connection = URL("$origin/demo/api/$path").openConnection() as HttpURLConnection
        connection.instanceFollowRedirects = false; connection.connectTimeout = 5000; connection.readTimeout = 15000
        try {
            connection.setRequestProperty("Origin", origin.toString())
            ProcessIdentity.guest?.let { connection.setRequestProperty("Cookie", it) }
            if (body != null) { connection.requestMethod = "POST"; connection.doOutput = true; connection.setRequestProperty("Content-Type", "application/json"); connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) } }
            val code = connection.responseCode
            val raw = (if (code in 200..299) connection.inputStream else connection.errorStream)?.bufferedReader()?.use { it.readText() } ?: throw IllegalStateException("HTTP $code")
            val response = JSONObject(raw)
            check(code in 200..299 && response.getInt("ret_code") == 0) { response.optString("ret_msg", "HTTP $code") }
            val data = response.optJSONObject("data") ?: JSONObject()
            if (path == "bootstrap") {
                val cookies = connection.headerFields.entries.filter { it.key.equals("Set-Cookie", ignoreCase = true) }
                ProcessIdentity.guest = cookies.flatMap { it.value }.map { it.substringBefore(';') }.firstOrNull(guestCookie::matches)
                check(!data.optBoolean("owner_only_close") || ProcessIdentity.guest != null) { "大厅没有返回访客凭证" }
            }
            return data
        } finally { connection.disconnect() }
    }
    private fun <T> network(action: () -> T, success: (T) -> Unit, failure: (String) -> Unit = { busy = false; show(it); buttons() }) {
        worker.execute { try { val result = action(); main.post { if (!dead) try { success(result) } catch (e: Exception) { failure(e.message ?: "响应校验失败") } } } catch (e: Exception) { main.post { if (!dead) failure(e.message ?: "网络请求失败") } } }
    }
    private fun bootstrap() {
        busy = true; buttons()
        network({
            val profile = api("bootstrap", JSONObject().apply { ProcessIdentity.user?.let { put("user_id", it) } })
            profile to catalog(profile)
        }, { (profile, catalog) ->
            games = catalog
            gamePicker.adapter = object : ArrayAdapter<String>(this, android.R.layout.simple_spinner_item, games.map { it.name }) {
                override fun getView(position: Int, convertView: View?, parent: ViewGroup): View =
                    row().apply {
                        setPadding(dp(10), 0, dp(8), 0)
                        addView(label(getItem(position).orEmpty(), 14, DemoColors.page),
                            LinearLayout.LayoutParams(0, -2, 1f))
                        addView(label("▾", 14, DemoColors.page))
                    }

                override fun getDropDownView(position: Int, convertView: View?, parent: ViewGroup): View =
                    label(getItem(position).orEmpty(), 14, DemoColors.page).apply {
                        minimumHeight = dp(44)
                        gravity = Gravity.CENTER_VERTICAL
                        setPadding(dp(12), 0, dp(12), 0)
                    }
            }
            config = profile; ProcessIdentity.user = profile.getString("user_id"); busy = false
            userLabel.text = "用户 $user"; show(if (games.isEmpty()) "当前应用没有授权游戏" else "创建房间或粘贴房号加入"); buttons()
        })
    }
    private fun enter(id: String?, gameId: String?) {
        if (busy || room != null || config == null) return
        if (gameId != null && games.none { it.id == gameId }) { show("该游戏尚未授权"); return }
        input.clearFocus(); (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(input.windowToken, 0)
        val generation = ++epoch; busy = true; buttons(); show(if (id == null) "正在创建房间" else "正在加入房间")
        network({
            if (id == null) api("rooms", JSONObject().put("user_id", user).put("mg_id", gameId).put("request_id", "android-" + UUID.randomUUID()))
            else {
                val entry = api("rooms/$id")
                val actual = entry.getString("mg_id")
                check(entry.getString("room_id") == id && (gameId == null || gameId == actual) && games.any { it.id == actual }) { "房间游戏不匹配或尚未授权" }
                api("rooms/$id/join", JSONObject().put("user_id", user))
            }
        }, { member ->
            if (generation != epoch) return@network
            check(member.getString("state") == "open" && (id == null || member.getString("room_id") == id) &&
                (gameId == null || member.getString("mg_id") == gameId) && games.any { it.id == member.getString("mg_id") }) { "大厅返回的房间无效" }
            room = member; roomLabel.text = "房号 ${member.getString("room_id")}"; buttons(); initialize(generation, member)
        })
    }
    private fun initialize(generation: Int, member: JSONObject) {
        show("平台认证中")
        sdk.initSDK(sdkInitParams(config!!.getString("app_id"), config!!.getString("app_key"), user, origin.toString()), object : GamePlatformV2.InitListener {
            override fun onSuccess() { if (generation != epoch || leaving) return; if (sdk.mgList.none { it.mgId == member.getLong("mg_id") }) { busy = false; show("该游戏尚未授权"); buttons(); return }; load(generation, member) }
            override fun onError(code: Int, message: String) { if (generation != epoch) return; busy = false; show("平台认证失败 $code · $message"); buttons() }
        })
    }
    private fun load(generation: Int, member: JSONObject) {
        network({ api("codes", JSONObject().put("user_id", user).put("room_id", member.getString("room_id"))) }, { credential ->
            if (generation != epoch || leaving) return@network
            checkCredential(credential, member)
            show("资源加载中"); started = false; terminalFailed = false; seated = false
            controller = sdk.loadMG(this, GamePlatformV2.LoadParams(user, member.getString("room_id"), credential.getString("code"), member.getLong("mg_id"), "zh-CN"), object : GamePlatformV2.GameListenerAdapter() {
                override fun onGameStarted() { if (generation != epoch) return; started = true; busy = false; show("游戏已连接"); buttons(); Log.i("GamePlatformDemo", "started room=${member.getString("room_id")}") }
                override fun onExpireCode() { replenish(generation, member) }
                override fun onGameStateChange(state: String, json: String) {
                    if (generation != epoch) return
                    if (state == "gp_loading") show("资源加载 · ${JSONObject(json).optString("stage")}")
                    if (state == "gp_session") { val phase = JSONObject(json).optString("state"); if (phase == "failed") terminalFailed = true; if (phase == "connected" && started) show("游戏已连接") else if (phase != "connected") show("连接状态 · $phase") }
                }
                override fun onPlayerStateChange(uid: String, state: String, json: String) {
                    if (generation != epoch || uid != user || state != "mg_common_player_in") return
                    val inSeat = JSONObject(json).opt("isIn") as? Boolean ?: return
                    seated = inSeat
                    if (leaving && !seated) destroy()
                }
                override fun onGameDestroyed() {
                    if (room?.optString("membership_id") != member.optString("membership_id")) return
                    controller = null; destroying = false; started = false; if (!dead) game.removeAllViews(); finishLeave(member)
                }
                override fun onError(code: Int, message: String) { if (generation != epoch) return; busy = false; show("游戏提示 $code · $message"); buttons(); Log.i("GamePlatformDemo", "error=$code room=${member.getString("room_id")} reason=$message") }
            })
            game.removeAllViews(); game.addView(controller!!.gameView, FrameLayout.LayoutParams(-1, -1))
        })
    }
    private fun checkCredential(c: JSONObject, member: JSONObject) {
        check(c.getString("user_id") == user && c.getString("room_id") == member.getString("room_id") && c.getString("membership_id") == member.getString("membership_id") && c.getString("mg_id") == member.getString("mg_id")) { "凭证作用域不匹配" }
    }
    private fun replenish(generation: Int, member: JSONObject) {
        if (generation != epoch || leaving || codePending) return
        codePending = true
        network({ api("codes", JSONObject().put("user_id", user).put("room_id", member.getString("room_id"))) }, { c -> codePending = false; if (generation == epoch && !leaving) { checkCredential(c, member); controller?.updateCode(c.getString("code")) } }, { codePending = false; if (generation == epoch) show("补码失败 · $it") })
    }
    private fun requestLeave(roomClosed: Boolean) {
        if (room == null || leaving || destroying) return
        leaving = true; busy = true; buttons(); show("退出中")
        if (controller == null) { ++epoch; sdk.uninitSDK(); finishLeave(room!!); return }
        if (roomClosed || terminalFailed || !started || !seated) { destroy(); return }
        controller!!.notifyStateChange("app_common_self_in", "{\"isIn\":false,\"seatIndex\":-1,\"teamId\":1}", object : GamePlatformV2.SendListener {
            override fun onSuccess() { /* Authority state, not delivery, completes departure. */ }
            override fun onError(code: Int, message: String) { leaving = false; busy = false; show("离座未确认 $code · $message"); buttons() }
        })
        main.postDelayed({ if (leaving && !destroying && controller != null) { leaving = false; busy = false; show("离座尚未获得权威确认，请重试"); buttons() } }, 5000)
    }
    private fun destroy() { if (destroying) return; destroying = true; ++epoch; buttons(); controller?.destroyMG() }
    private fun finishLeave(member: JSONObject) {
        val uid = config?.optString("user_id") ?: return
        worker.execute {
            var error: String? = null
            try { api("rooms/${member.getString("room_id")}/leave", JSONObject().put("user_id", uid).put("membership_id", member.getString("membership_id"))) } catch (e: Exception) { error = e.message }
            main.post {
                if (room?.optString("membership_id") != member.optString("membership_id")) return@post
                sdk.uninitSDK(); leaving = false; busy = false
                if (error == null || error in listOf("demo_reset", "demo_room_not_found")) { room = null; seated = false; if (!dead) roomLabel.text = "尚未进入房间"; show(if (error == null) "已退出" else "Demo 已重启，请重新建房") } else show("退出资格撤销失败 · $error")
                if (error == "demo_reset" && !dead) { config = null; bootstrap() } else buttons()
            }
        }
    }
    private fun closeRoom(id: String, gameId: String) {
        if (busy) return; busy = true; buttons(); show("正在关闭房间")
        network({
            var state = api("rooms/$id/close", JSONObject().put("user_id", user))
            val deadline = System.currentTimeMillis() + 60000
            while (state.optString("state") == "closing" && System.currentTimeMillis() < deadline) { Thread.sleep(1000); state = api("rooms/$id") }
            check(state.optString("room_id") == id && state.optString("mg_id") == gameId && state.optString("state") == "closed" && state.optString("close_operation_id").isNotEmpty() && state.optLong("closed_at") > 0) { "平台关闭尚未确认，请刷新后重试" }; state
        }, {
            busy = false
            if (room?.optString("room_id") == id) requestLeave(true)
            else { show("房间已关闭"); listSignature = null; ++listEpoch; listPending = false; buttons(); refreshRooms() }
        }, { error -> busy = false; show(error); ++listEpoch; listPending = false; buttons(); refreshRooms() })
    }
    override fun onResume() { super.onResume(); foreground = true; if (config == null && !busy && room == null) bootstrap() else controller?.playMG(); updateListPolling() }
    override fun onPause() { foreground = false; updateListPolling(); controller?.pauseMG(); super.onPause() }
    @Deprecated("Deprecated in Java") override fun onBackPressed() { if (room != null) requestLeave(false) else super.onBackPressed() }
    override fun onDestroy() { dead = true; updateListPolling(); ++epoch; if (controller != null) { leaving = true; controller?.destroyMG() } else sdk.uninitSDK(); super.onDestroy() }
}
