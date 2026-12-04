package example.hjgame.host

internal enum class HostMode(val title: String) { NETWORK("网络版本"), USB("USB 本地开发"), BUNDLED("包内示例") }
internal data class HostGame(val id: String, val title: String, val version: String, val reason: String? = null, val details: String = "")
internal data class NetworkChoice(val url: String, val channel: String)
internal data class GameList(val games: List<HostGame>, val cached: Boolean = false)

/** Main-thread process selection/lease; never retains a screen or session. */
internal class HostState {
    var mode: HostMode? = null; private set
    var game: HostGame? = null; private set
    var network: NetworkChoice? = null; private set
    var initialized = false
    var lastResult: String? = null
    var occupied = false; private set
    private var lease = 0L
    fun chooseMode(value: HostMode, config: NetworkChoice? = null) {
        check(mode == null) { "重新选择模式请关闭 App 后重开" }
        check(value != HostMode.NETWORK || config != null) { "当前 Runtime 尚无网络配置" }
        mode = value; network = config?.copy()
    }
    fun chooseGame(value: HostGame) {
        check(mode != null && game == null && value.reason == null) { "重新选择游戏请关闭 App 后重开" }
        game = value.copy()
    }
    fun acquire(): Long { check(game != null && !occupied); occupied = true; return ++lease }
    fun release(id: Long) { if (id == lease) { occupied = false; game = null } }
}
