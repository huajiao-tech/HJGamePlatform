package dev.gameplatform.gomoku

import android.os.Build
import android.os.Process

class GomokuCapability {
    companion object {
        const val ID = "game.gomoku.session"
        const val GAME_ID = "gomoku"
        private var loaded = false
        @JvmStatic @Synchronized fun ensureLoaded() {
            check(Build.VERSION.SDK_INT >= 29 && Process.is64Bit() && "arm64-v8a" in Build.SUPPORTED_ABIS)
            if (loaded) return
            System.loadLibrary("hjgame_core")
            System.loadLibrary("hjgame_cap_gomoku")
            loaded = true
        }
    }
}
