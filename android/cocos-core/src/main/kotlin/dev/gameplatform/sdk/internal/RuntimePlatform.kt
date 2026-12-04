package dev.gameplatform.sdk.internal

import android.os.Build
import android.os.Process
import android.app.ActivityManager
import android.content.Context
import dev.gameplatform.sdk.SdkError

/** This guard is safe on API 24–28 and must precede ALL library loading. */
internal object RuntimePlatform {
    fun requireSupported() {
        if (Build.VERSION.SDK_INT < 29 || "arm64-v8a" !in Build.SUPPORTED_ABIS || !Process.is64Bit()) {
            throw SdkError(SdkError.Code.CAPABILITY_UNSUPPORTED, "Game runtime requires API 29+ and arm64-v8a")
        }
    }
    fun requireRenderer(context: Context) {
        requireSupported()
        val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        if (manager == null || manager.deviceConfigurationInfo.reqGlEsVersion < 0x30000) {
            throw SdkError(SdkError.Code.CAPABILITY_UNSUPPORTED, "Game runtime requires OpenGL ES 3")
        }
    }
}
