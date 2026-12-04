package dev.gameplatform.runtime

import android.app.Activity
import android.content.Context
import android.content.res.AssetManager
import android.view.Surface

/** No static library initializer: unsupported devices never load Native code. */
internal object CocosNative {
    @JvmStatic external fun init(context: Context, assets: AssetManager)
    @JvmStatic external fun host(activity: Activity?)
    @JvmStatic external fun configure(json: String)
    @JvmStatic external fun acquire(surface: Surface): Long
    @JvmStatic external fun drop(handle: Long)
    @JvmStatic external fun attach(handle: Long): Int
    @JvmStatic external fun invalidate()
    @JvmStatic external fun beginRelease()
    @JvmStatic external fun detach()
    @JvmStatic external fun frame()
    @JvmStatic external fun reset(): Boolean
    @JvmStatic external fun resetComplete()
    @JvmStatic external fun pause(paused: Boolean)
    @JvmStatic external fun resize(width: Int, height: Int)
    @JvmStatic external fun touch(action: Int, id: Int, x: Float, y: Float)
    @JvmStatic external fun dispatch(json: String)
}
