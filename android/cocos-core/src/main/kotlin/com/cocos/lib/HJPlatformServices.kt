package com.cocos.lib

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import java.io.File

/** Cocos process services retain only application context between sessions. */
internal object HJPlatformServices {
    private var context: Context? = null
    fun attach(host: Activity) {
        val app = context ?: object : ContextWrapper(host.applicationContext) {
            private fun isolated(parent: File): File = File(parent, "hjgame-runtime").canonicalFile.also {
                check(it.isDirectory || it.mkdirs()) { "Cannot create Runtime private directory" }
            }
            override fun getFilesDir(): File = isolated(super.getFilesDir())
            override fun getCacheDir(): File = isolated(super.getCacheDir())
        }.also {
            context = it
            GlobalObject.init(it, host)
            CocosHelper.init()
            CanvasRenderingContext2DImpl.init(it)
        }
        GlobalObject.init(app, host)
    }
    fun detach() { context?.let { GlobalObject.init(it, null) } }
}
