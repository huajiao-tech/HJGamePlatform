package dev.billiards.sdk

import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.view.MotionEvent
import android.view.WindowInsets
import android.widget.FrameLayout
import org.json.JSONObject
import kotlin.math.ceil
import kotlin.math.max

/** Completion of one controller-local layout request. All calls use the UI thread. */
fun interface GameViewLayoutCompletion {
    fun onComplete(resultJson: String)
}

/** Protocol 1 host boundary. Unsupported games retain their original View/input path. */
internal class GameViewLayout(context: Context) : FrameLayout(context) {
    interface Port {
        fun changed(result: String)
        fun send(request: String)
        fun loading(left: Int, top: Int, right: Int, bottom: Int)
    }

    private var port: Port? = null
    private var options: JSONObject? = null
    private var result = json("version", 1, "revision", 0, "surface", 1, "status", "pending", "reason", "not_configured")
    private var completion: GameViewLayoutCompletion? = null
    private var revision = 0L
    private var surface = 1L
    private var capable = false
    private var startupComplete = false
    private var paused = false
    private var closed = false
    private var attached = false
    private var hasSurface = true
    private var captured = false
    private var lastTouch: MotionEvent? = null
    private var sent: JSONObject? = null
    private val system = Rect()

    fun bind(value: Port) { port = value }
    fun snapshot(): String = result.toString()
    fun ownsInput(): Boolean = options != null && startupComplete && capable

    fun update(raw: String?, callback: GameViewLayoutCompletion?) {
        if (closed) { callback?.onComplete(status("rejected", "invalid_state").toString()); return }
        val next = try { validate(raw) } catch (_: IllegalArgumentException) {
            callback?.onComplete(status("rejected", "invalid_argument").toString()); return
        } catch (_: org.json.JSONException) {
            callback?.onComplete(status("rejected", "invalid_argument").toString()); return
        }
        val previous = completion
        val replaced = status("superseded", "replaced")
        options = next; completion = callback; revision++; sent = null
        val expected = revision
        previous?.onComplete(replaced.toString())
        if (!closed && revision == expected) apply()
    }

    /** Declaration is scene metadata; late declarations cannot change a completed negotiation. */
    fun capability(value: JSONObject?) {
        if (!startupComplete) capable = number(value?.opt("version")) == 1.0
    }

    /** Called after Core's original ready callback and startup event delivery, never instead of them. */
    fun startupEventsDrained() {
        if (closed || startupComplete) return
        startupComplete = true
        if (options != null) apply()
    }

    fun surface(available: Boolean) {
        hasSurface = available; surface++
        if (options != null) { revision++; sent = null; apply() }
    }

    fun refresh() { if (options != null) apply() }
    fun pause(value: Boolean) {
        if (paused == value) return
        paused = value
        if (options != null) { revision++; sent = null; apply() }
    }

    fun closeLayout() {
        if (closed) return
        cancelGesture()
        closed = true; completion = null; sent = null; port = null
    }

    private fun status(state: String, reason: String) =
        json("version", 1, "revision", revision, "surface", surface, "status", state, "reason", reason)

    private fun publish(value: JSONObject, terminal: Boolean) {
        if (closed) return
        result = value
        val callback = if (terminal) completion else null
        if (terminal) completion = null
        port?.changed(value.toString())
        if (!closed) callback?.onComplete(value.toString())
    }

    private fun density(): Double = resources.displayMetrics.density.toDouble()
    private fun loadingInset(raw: Double, systemInset: Int, dimension: Int): Int =
        ceil(max(raw * density(), systemInset.toDouble())).coerceIn(0.0, dimension.coerceAtLeast(0).toDouble()).toInt()

    private fun apply() {
        if (closed) return
        val configured = options ?: return
        val insets = configured.getJSONObject("safeInsets")
        port?.loading(loadingInset(insets.getDouble("left"), system.left, width),
            loadingInset(insets.getDouble("top"), system.top, height),
            loadingInset(insets.getDouble("right"), system.right, width),
            loadingInset(insets.getDouble("bottom"), system.bottom, height))
        if (startupComplete && !capable) {
            publish(status("unsupported", "layout_protocol_unavailable"), true)
            return
        }
        val existing = sent
        if (existing != null && existing.optLong("revision") == revision &&
            existing.optLong("surface") == surface && !paused && hasSurface) return
        if (ownsInput()) cancelGesture()
        val pending = status("pending", if (paused) "background" else "awaiting_frame")
        publish(pending, false)
        if (closed || result !== pending || !startupComplete || paused || !hasSurface ||
            width <= 0 || height <= 0 || !attached) return
        val d = density()
        val merged = json("left", max(insets.getDouble("left"), system.left / d),
            "top", max(insets.getDouble("top"), system.top / d),
            "right", max(insets.getDouble("right"), system.right / d),
            "bottom", max(insets.getDouble("bottom"), system.bottom / d))
        // Save exactly the wire numbers, rather than compare the reply with rounded View floats.
        val request = json("version", 1, "revision", revision, "surface", surface,
            "viewSize", json("width", width / d, "height", height / d),
            "safeInsets", merged, "autoScale", configured.getInt("autoScale"),
            "inputEnabled", configured.getBoolean("inputEnabled"))
        sent = JSONObject(request.toString())
        try { port?.send(request.toString()) } catch (_: RuntimeException) {
            if (!closed && sent?.optLong("revision") == revision) publish(status("rejected", "bridge_rejected"), true)
        }
    }

    fun acknowledge(value: JSONObject?) {
        val request = sent ?: return
        if (closed || paused || !hasSurface || !ownsInput() || result.optString("status") != "pending" || value == null ||
            number(value.opt("revision")) != revision.toDouble() ||
            number(value.opt("surface")) != surface.toDouble()) return
        if (!validResult(value, request)) {
            cancelGesture()
            publish(status("rejected", "invalid_layout_result"), true)
            return
        }
        publish(value, true)
    }

    private fun remember(event: MotionEvent) {
        lastTouch?.recycle()
        // POINTER_UP still contains the finger that just left. Keep only active pointers
        // so a later layout cancellation cannot synthesize that finger again.
        if (event.actionMasked == MotionEvent.ACTION_POINTER_UP) {
            val active = (0 until event.pointerCount).filter { it != event.actionIndex }
            if (active.isEmpty()) { lastTouch = null; return }
            val properties = active.map { index -> MotionEvent.PointerProperties().also { event.getPointerProperties(index, it) } }.toTypedArray()
            val coordinates = active.map { index -> MotionEvent.PointerCoords().also { event.getPointerCoords(index, it) } }.toTypedArray()
            lastTouch = MotionEvent.obtain(event.downTime, event.eventTime, MotionEvent.ACTION_MOVE, active.size,
                properties, coordinates, event.metaState, event.buttonState, event.xPrecision, event.yPrecision,
                event.deviceId, event.edgeFlags, event.source, event.flags)
        } else lastTouch = MotionEvent.obtain(event)
    }

    private fun clearTouch() {
        captured = false; lastTouch?.recycle(); lastTouch = null
    }

    private fun cancelGesture() {
        val previous = lastTouch
        if (previous != null) {
            val cancel = MotionEvent.obtain(previous)
            cancel.action = MotionEvent.ACTION_CANCEL
            super.dispatchTouchEvent(cancel)
            cancel.recycle()
        }
        clearTouch()
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        val enabled = ownsInput()
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            clearTouch()
            if (enabled) {
                val x = event.x / density(); val y = event.y / density()
                val regions = result.optJSONArray("inputRegions")
                captured = !paused && result.optString("status") == "applied" &&
                    regions != null && (0 until regions.length()).any { index ->
                        val rect = regions.getJSONObject(index)
                        x >= rect.getDouble("x") && y >= rect.getDouble("y") &&
                            x < rect.getDouble("x") + rect.getDouble("width") &&
                            y < rect.getDouble("y") + rect.getDouble("height")
                    }
            }
        }
        if (enabled && !captured) return false
        val handled = super.dispatchTouchEvent(event)
        if (handled || lastTouch != null) remember(event)
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) clearTouch()
        return handled
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        surface++
        if (options != null) { revision++; sent = null; apply() }
    }
    override fun onAttachedToWindow() {
        super.onAttachedToWindow(); attached = true; requestApplyInsets()
        surface++
        if (options != null) { revision++; sent = null; apply() }
    }
    override fun onDetachedFromWindow() {
        attached = false; cancelGesture(); surface++
        if (options != null) { revision++; sent = null; apply() }
        super.onDetachedFromWindow()
    }
    @Suppress("DEPRECATION")
    override fun onApplyWindowInsets(insets: WindowInsets): WindowInsets {
        val location = IntArray(2); getLocationInWindow(location)
        var left = insets.systemWindowInsetLeft; var top = insets.systemWindowInsetTop
        var right = insets.systemWindowInsetRight; var bottom = insets.systemWindowInsetBottom
        if (Build.VERSION.SDK_INT >= 28) insets.displayCutout?.let {
            left = max(left, it.safeInsetLeft); top = max(top, it.safeInsetTop)
            right = max(right, it.safeInsetRight); bottom = max(bottom, it.safeInsetBottom)
        }
        val root = rootView
        val next = Rect(max(0, left - location[0]), max(0, top - location[1]),
            max(0, location[0] + width - root.width + right), max(0, location[1] + height - root.height + bottom))
        if (next != system) {
            system.set(next)
            if (options != null) { revision++; sent = null; apply() }
        }
        return super.onApplyWindowInsets(insets)
    }

    companion object {
        private fun json(vararg fields: Any): JSONObject {
            val result = JSONObject()
            for (index in fields.indices step 2) result.put(fields[index] as String, fields[index + 1])
            return result
        }
        private fun number(value: Any?): Double? =
            (value as? Number)?.toDouble()?.takeIf { it.isFinite() }
        private fun validate(raw: String?): JSONObject {
            require(raw != null)
            val source = JSONObject(raw)
            val originalInsets = if (source.has("safeInsets")) source.getJSONObject("safeInsets") else JSONObject()
            val safe = JSONObject()
            for (key in arrayOf("left", "top", "right", "bottom")) {
                val value = if (originalInsets.has(key)) number(originalInsets.get(key)) else 0.0
                require(value != null && value >= 0)
                safe.put(key, value)
            }
            val auto = if (source.has("autoScale")) number(source.get("autoScale")) else 0.0
            require(auto == 0.0 || auto == 1.0)
            val input = if (source.has("inputEnabled")) source.get("inputEnabled") else true
            require(input is Boolean)
            return json("safeInsets", safe, "autoScale", auto!!.toInt(), "inputEnabled", input)
        }
        private fun rect(value: JSONObject?): Boolean = value != null &&
            arrayOf("x", "y", "width", "height").all { number(value.opt(it)) != null } &&
            value.getDouble("width") >= 0 && value.getDouble("height") >= 0

        private fun validResult(value: JSONObject, request: JSONObject): Boolean {
            val state = value.optString("status")
            if (number(value.opt("version")) != 1.0 || state !in arrayOf("applied", "insufficient_space") ||
                value.opt("reason") !is String || number(value.opt("autoScale")) != number(request.opt("autoScale")) ||
                value.opt("inputEnabled") !is Boolean) return false
            val size = value.optJSONObject("viewSize") ?: return false
            val expected = request.getJSONObject("viewSize")
            for (key in arrayOf("width", "height")) if (number(size.opt(key)) != number(expected.opt(key))) return false
            if (!rect(value.optJSONObject("safeRect")) || !rect(value.optJSONObject("contentRect"))) return false
            val scale = number(value.opt("scale")) ?: return false
            if (scale <= 0) return false
            val enabled = value.getBoolean("inputEnabled")
            val regions = value.optJSONArray("inputRegions") ?: return false
            if ((!request.getBoolean("inputEnabled") || state == "insufficient_space") && enabled) return false
            if (!enabled && regions.length() != 0) return false
            val w = expected.getDouble("width"); val h = expected.getDouble("height")
            for (index in 0 until regions.length()) {
                val r = regions.optJSONObject(index)
                if (!rect(r)) return false
                if (r!!.getDouble("x") < -1e-6 || r.getDouble("y") < -1e-6 ||
                    r.getDouble("x") + r.getDouble("width") > w + 1e-6 ||
                    r.getDouble("y") + r.getDouble("height") > h + 1e-6) return false
            }
            return true
        }
    }
}
