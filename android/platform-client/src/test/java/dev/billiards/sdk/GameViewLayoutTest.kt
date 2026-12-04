package dev.billiards.sdk

import android.app.Activity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class GameViewLayoutTest {
    private class Fixture {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().visible().get()
        val layout = GameViewLayout(activity)
        val requests = arrayListOf<JSONObject>()
        val changes = arrayListOf<JSONObject>()
        val touches = arrayListOf<Pair<Int, List<Int>>>()
        init {
            layout.bind(object : GameViewLayout.Port {
                override fun changed(result: String) { changes.add(JSONObject(result)) }
                override fun send(request: String) { requests.add(JSONObject(request)) }
                override fun loading(left: Int, top: Int, right: Int, bottom: Int) = Unit
            })
            val target = View(activity)
            target.setOnTouchListener { _, event ->
                touches.add(event.actionMasked to (0 until event.pointerCount).map { event.getPointerId(it) }); true
            }
            layout.addView(target, FrameLayout.LayoutParams(-1, -1))
            activity.setContentView(layout)
            layout.measure(View.MeasureSpec.makeMeasureSpec(390, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(844, View.MeasureSpec.EXACTLY))
            layout.layout(0, 0, 390, 844)
        }
        fun configure() = layout.update("""{"autoScale":1}""", null)
        fun negotiate() { layout.capability(JSONObject("""{"version":1}""")); layout.startupEventsDrained() }
        fun result(): JSONObject {
            val request = requests.last()
            val size = request.getJSONObject("viewSize")
            val rect = JSONObject().put("x", 0).put("y", 0).put("width", size.getDouble("width")).put("height", size.getDouble("height"))
            return JSONObject(request.toString()).put("status", "applied").put("reason", "")
                .put("safeRect", rect).put("contentRect", rect).put("scale", 1)
                .put("inputRegions", org.json.JSONArray().put(rect))
        }
        fun down(): Boolean {
            val event = MotionEvent.obtain(1, 1, MotionEvent.ACTION_DOWN, 120f, 120f, 0)
            return try { layout.dispatchTouchEvent(event) } finally { event.recycle() }
        }
    }
    @Test fun unsupportedAndUnconfiguredGamesKeepOriginalInput() {
        val old = Fixture(); old.configure()
        assertTrue(old.down()); assertTrue(old.requests.isEmpty())
        old.layout.startupEventsDrained()
        assertEquals("unsupported", JSONObject(old.layout.snapshot()).getString("status"))
        assertFalse(old.layout.ownsInput()); assertTrue(old.down()); assertTrue(old.requests.isEmpty())
        val unconfigured = Fixture(); unconfigured.negotiate()
        assertFalse(unconfigured.layout.ownsInput()); assertTrue(unconfigured.down()); assertTrue(unconfigured.requests.isEmpty())
    }
    @Test fun currentMalformedReplyDisablesOnlyLayoutAndStaleRepliesCannotOverride() {
        val f = Fixture(); f.configure(); f.negotiate()
        assertTrue(f.layout.ownsInput()); assertFalse(f.down())
        f.layout.acknowledge(f.result()); assertTrue(f.down())
        val accepted = f.layout.snapshot(); val notifications = f.changes.size
        f.layout.acknowledge(f.result().put("scale", "bad"))
        assertEquals(accepted, f.layout.snapshot()); assertEquals(notifications, f.changes.size)
        val old = f.result(); f.layout.update("""{"autoScale":1,"inputEnabled":false}""", null)
        f.layout.acknowledge(old); assertEquals("pending", JSONObject(f.layout.snapshot()).getString("status"))
        f.layout.acknowledge(f.result().put("inputEnabled", true))
        assertEquals("invalid_layout_result", JSONObject(f.layout.snapshot()).getString("reason")); assertFalse(f.down())
        f.layout.update("""{"autoScale":1}""", null)
        f.layout.acknowledge(f.result().put("scale", "1"))
        assertEquals("rejected", JSONObject(f.layout.snapshot()).getString("status"))
        f.layout.update("""{"autoScale":1}""", null)
        f.layout.acknowledge(f.result()); assertTrue(f.down())
    }
    @Test fun updateCancelsAllActualPointersAndRejectsInvalidConfigWithoutReplacing() {
        val f = Fixture(); f.configure(); f.negotiate(); f.layout.acknowledge(f.result()); assertTrue(f.down())
        val properties = arrayOf(MotionEvent.PointerProperties().apply { id = 0 }, MotionEvent.PointerProperties().apply { id = 9 })
        val coords = arrayOf(MotionEvent.PointerCoords().apply { x=120f; y=120f }, MotionEvent.PointerCoords().apply { x=130f; y=140f })
        val second = MotionEvent.obtain(1,2,MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT),2,properties,coords,0,0,1f,1f,0,0,0,0)
        f.layout.dispatchTouchEvent(second); second.recycle()
        val before = f.layout.snapshot(); var rejection = ""
        f.layout.update("""{"safeInsets":{"left":true}}""") { rejection = it }
        assertEquals(before, f.layout.snapshot()); assertEquals("invalid_argument", JSONObject(rejection).getString("reason"))
        f.layout.update("""{"inputEnabled":false}""", null)
        assertEquals(MotionEvent.ACTION_CANCEL to listOf(0,9), f.touches.last())
        val up = MotionEvent.obtain(1,3,MotionEvent.ACTION_UP,120f,120f,0)
        assertFalse(f.layout.dispatchTouchEvent(up)); up.recycle()
        assertEquals(MotionEvent.ACTION_CANCEL, f.touches.last().first)
        f.layout.update("""{"autoScale":1}""", null); f.layout.acknowledge(f.result()); assertTrue(f.down())
        val again = MotionEvent.obtain(4,5,MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT),2,properties,coords,0,0,1f,1f,0,0,0,0)
        f.layout.dispatchTouchEvent(again); again.recycle()
        val pointerUp = MotionEvent.obtain(4,6,MotionEvent.ACTION_POINTER_UP or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT),2,properties,coords,0,0,1f,1f,0,0,0,0)
        f.layout.dispatchTouchEvent(pointerUp); pointerUp.recycle()
        f.layout.update("""{"inputEnabled":false}""", null)
        assertEquals(MotionEvent.ACTION_CANCEL to listOf(0), f.touches.last())
    }
    @Test fun insufficientSpaceKeepsPositiveDiagnosticGeometryOutsideSafeArea() {
        val f=Fixture(); f.configure(); f.negotiate()
        val reply=f.result().put("status","insufficient_space").put("inputEnabled",false)
            .put("contentRect",JSONObject("""{"x":0,"y":-75,"width":390,"height":844}"""))
            .put("inputRegions",org.json.JSONArray())
        f.layout.acknowledge(reply)
        assertEquals("insufficient_space",JSONObject(f.layout.snapshot()).getString("status")); assertFalse(f.down())
    }
}
