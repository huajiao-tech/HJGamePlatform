package dev.gameplatform.demo

import java.net.URI
import java.net.URLDecoder

object RoomInput {
    data class Invitation(val roomId: String, val gameId: String? = null)

    fun parse(value: String, origin: URI? = null): String = invitation(value, origin).roomId

    fun invitation(value: String, origin: URI? = null): Invitation {
        val text = value.trim()
        if (text.contains("://")) {
            val url = URI(text)
            require(origin != null && origin.host != null &&
                url.scheme.equals("https", true) && url.host.equals(origin.host, true) &&
                httpsPort(url) == httpsPort(origin) && url.rawPath == "/demo/" &&
                url.rawUserInfo == null && url.rawFragment == null) { "邀请链接不属于此 Demo 入口" }
            val fields = (url.rawQuery ?: "").split('&').map { it.split('=', limit = 2) }.groupBy({ URLDecoder.decode(it[0], "UTF-8") }, { URLDecoder.decode(it.getOrElse(1) { "" }, "UTF-8") })
            val game = fields["mg_id"]?.singleOrNull()
            require(fields["room_id"]?.size == 1 && (fields["mg_id"] == null || game != null && validGameId(game))) { "邀请参数无效" }
            return Invitation(roomID(fields.getValue("room_id").single()), game)
        }
        return Invitation(roomID(text))
    }

    fun validGameId(value: String): Boolean = Regex("[1-9][0-9]{0,18}").matches(value) && value.toLongOrNull() != null
    private fun roomID(value: String): String {
        require(Regex("d-[A-Za-z0-9_-]{1,120}").matches(value)) { "请填写完整房号" }
        return value
    }
    private fun httpsPort(url: URI): Int = if (url.port == -1) 443 else url.port
}
