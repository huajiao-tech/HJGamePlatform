package dev.gameplatform.billiards

import java.net.URI
import org.json.JSONObject

/** Room and credentials belong to the game capability, never generic Core configuration. */
class BilliardsSessionOptions(val serverUrl: URI, val roomId: String, val gameInstanceId: String) {
    init {
        require(roomId.matches(Regex("[A-Za-z0-9_.-]{1,128}"))) { "Invalid roomId" }
        require(gameInstanceId.matches(Regex("[A-Za-z0-9_.-]{1,128}"))) { "Invalid gameInstanceId" }
        val remote = serverUrl.scheme.equals("wss", true)
        val local = serverUrl.scheme.equals("ws", true) && serverUrl.host in setOf("127.0.0.1", "localhost")
        require((remote || local) && serverUrl.host != null && serverUrl.path == "/ws" &&
            serverUrl.userInfo == null && serverUrl.query == null && serverUrl.fragment == null) {
            "Billiards server must use wss or loopback ws /ws without credentials"
        }
    }
    internal fun toJson(credential: String): String {
        require(credential.isNotEmpty() && credential.length <= 2048) { "Invalid billiards credential" }
        return JSONObject().put("endpoint", serverUrl.toString()).put("roomId", roomId)
            .put("token", credential).put("entry", "observe").toString()
    }
}
