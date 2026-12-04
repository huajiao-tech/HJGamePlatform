package example.hjgame.host

import android.view.View
import android.content.Intent
import android.view.ViewGroup
import android.widget.Button
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class HostScreenTest {
    @Test fun duplicateLauncherCannotCoverAnExistingGameOrReleaseItsLease() {
        val app = RuntimeEnvironment.getApplication() as HostApplication
        app.state.chooseMode(HostMode.BUNDLED, app.resources.preset())
        app.state.chooseGame(HostGame("gomoku", "五子棋", "1.0.0"))
        val lease = app.state.acquire()
        val launch = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val controller = Robolectric.buildActivity(HostActivity::class.java, launch)
        shadowOf(controller.get()).setIsTaskRoot(false)
        controller.create().start().resume()
        assertTrue(controller.get().isFinishing)
        assertTrue(app.state.occupied)
        assertNull(shadowOf(controller.get()).nextStartedActivity)
        app.state.release(lease); controller.pause().stop().destroy()
    }
    @Test fun genuineLauncherRootRequiresExplicitModeSelection() {
        val launch = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val controller = Robolectric.buildActivity(HostActivity::class.java, launch)
        shadowOf(controller.get()).setIsTaskRoot(true)
        controller.create().start().resume()
        assertFalse(controller.get().isFinishing)
        assertNull((controller.get().application as HostApplication).state.mode)
        assertNull(shadowOf(controller.get()).nextStartedActivity)
        controller.pause().stop().destroy()
    }
    private fun findButton(view: View, title: String): Button? {
        if (view is Button && view.text.toString() == title) return view
        if (view is ViewGroup) for (index in 0 until view.childCount) findButton(view.getChildAt(index), title)?.let { return it }
        return null
    }
    private fun buttons(view: View): List<String> = when (view) {
        is Button -> listOf(view.text.toString())
        is ViewGroup -> (0 until view.childCount).flatMap { buttons(view.getChildAt(it)) }
        else -> emptyList()
    }
    @Test fun recreatedScreenCannotUnlockProcessSelection() {
        val app = RuntimeEnvironment.getApplication() as HostApplication
        app.state.chooseMode(HostMode.BUNDLED, app.resources.preset())
        app.state.chooseGame(HostGame("gomoku", "五子棋", "1.0.0"))
        val first = Robolectric.buildActivity(HostActivity::class.java).setup()
        first.pause().stop().destroy()
        val next = Robolectric.buildActivity(HostActivity::class.java).setup()
        val labels = buttons(next.get().window.decorView)
        assertTrue(labels.contains("再次进入该游戏"))
        assertFalse(labels.contains("网络版本")); assertFalse(labels.contains("USB 本地开发"))
        next.pause().stop().destroy()
    }
    @Test fun reenterOpensSeparateGamePageAndDebouncesRepeatedTap() {
        val app = RuntimeEnvironment.getApplication() as HostApplication
        app.state.chooseMode(HostMode.BUNDLED, app.resources.preset())
        app.state.chooseGame(HostGame("gomoku", "五子棋", "1.0.0"))
        val controller = Robolectric.buildActivity(HostActivity::class.java).setup()
        val activity = controller.get()
        val enter = findButton(activity.window.decorView, "再次进入该游戏")!!
        enter.performClick(); enter.performClick()
        assertEquals(GameActivity::class.java.name, shadowOf(activity).nextStartedActivity.component!!.className)
        assertNull(shadowOf(activity).nextStartedActivity)
        assertFalse(buttons(activity.window.decorView).contains("关闭游戏"))
        assertFalse(app.state.occupied)
        controller.pause().stop().destroy()
    }
    @Test fun pendingReleaseDoesNotOpenAnotherPage() {
        val app = RuntimeEnvironment.getApplication() as HostApplication
        app.state.chooseMode(HostMode.BUNDLED, app.resources.preset())
        app.state.chooseGame(HostGame("gomoku", "五子棋", "1.0.0"))
        val owner = app.state.acquire()
        val controller = Robolectric.buildActivity(HostActivity::class.java).setup()
        findButton(controller.get().window.decorView, "再次进入该游戏")!!.performClick()
        assertNull(shadowOf(controller.get()).nextStartedActivity)
        assertTrue(app.state.occupied)
        app.state.release(owner); controller.pause().stop().destroy()
    }
}
