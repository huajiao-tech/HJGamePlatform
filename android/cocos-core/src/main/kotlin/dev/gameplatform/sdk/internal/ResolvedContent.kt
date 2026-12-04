package dev.gameplatform.sdk.internal

import android.app.Activity
import dev.gameplatform.sdk.*
import java.net.URI

/** SDK-internal AAR boundary. Values come from the authenticated platform response. */
class ResolvedContent private constructor(val uri: URI, val channel: String?, internal val resource: Resource?) {
    internal data class Resource(val size: Long, val sha256: String, val platform: String)
    constructor(uri: URI, channel: String?) : this(uri, channel, null)
    constructor(uri: URI, size: Long, sha256: String, platform: String) : this(uri, null, Resource(size, sha256, platform))
    init {
        require(uri.scheme == "https" && uri.host != null && uri.userInfo == null && uri.fragment == null)
        require(channel == null || CatalogModels.validChannel(channel))
        resource?.let { require(it.size in 1..CatalogModels.MAX_ARCHIVE_BYTES && it.sha256.matches(CatalogModels.HASH) && it.platform == "android") }
    }
}

/** Not a host configuration API. V2 resolves a source after application/session authorization. */
object PlatformSessions {
    @JvmStatic fun setRuntimeInfoVisible(session: GameSession, visible: Boolean, environment: String) {
        (session as GameSessionImpl).setRuntimeInfoVisible(visible, environment)
    }
    @JvmStatic fun runtimeInfoJSON(session: GameSession): String {
        HJGameSdk.requireMainThread(); return (session as GameSessionImpl).runtimeInfoJSON()
    }
    /** Internal platform observation; does not change SessionListener's ready/event order. */
    @JvmStatic fun observeStartupEventsDrained(session: GameSession, observer: Runnable) {
        (session as GameSessionImpl).observeStartupEventsDrained(observer)
    }
    @JvmStatic fun setLoadingSafeInsets(session: GameSession, left: Int, top: Int, right: Int, bottom: Int) {
        (session as GameSessionImpl).setLoadingSafeInsets(left, top, right, bottom)
    }
    @JvmStatic fun create(host: Activity, gameId: String, launchId: String, source: ResolvedContent,
        listener: SessionListener): GameSession {
        val request = GameRequest(gameId, launchId).also { it.contentSource = source }
        return HJGameSdk.createSession(host, request, listener)
    }
}
