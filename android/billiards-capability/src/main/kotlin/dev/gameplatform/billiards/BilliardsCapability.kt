package dev.gameplatform.billiards

import android.os.Build
import android.os.Process
import dev.gameplatform.sdk.GameSession
import org.json.JSONObject

/** Metadata registration never loads Native. Core activates only after trusted admission. */
class BilliardsCapability {

    companion object {
        const val ID = "game.billiards.core"
        const val API_VERSION = 1
        private var loaded = false
        @JvmStatic @Synchronized fun ensureLoaded() {
            check(Build.VERSION.SDK_INT >= 29 && "arm64-v8a" in Build.SUPPORTED_ABIS && Process.is64Bit()) {
                "Billiards capability requires API 29+ and arm64-v8a"
            }
            if (loaded) return
            System.loadLibrary("hjgame_core")
            System.loadLibrary("hjgame_cap_billiards")
            loaded = true
        }
        @JvmStatic fun configure(session: GameSession, options: BilliardsSessionOptions, credential: String) {
            session.configurePlatform( options.toJson(credential))
        }
        @JvmStatic fun updateCredential(session: GameSession, credential: String) {
            require(credential.isNotEmpty() && credential.length <= 2048) { "Invalid billiards credential" }
            session.sendPlatformEvent( "credential", JSONObject().put("token", credential).toString())
        }
    }
}
