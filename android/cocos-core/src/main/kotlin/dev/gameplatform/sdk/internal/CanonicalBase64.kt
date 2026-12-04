package dev.gameplatform.sdk.internal

import android.util.Base64

internal object CanonicalBase64 {
    fun decode(value: String): ByteArray {
        require(value.isNotEmpty() && value.length % 4 == 0 && value.matches(Regex("[A-Za-z0-9+/]+={0,2}"))) {
            "Base64 must use the standard padded alphabet without whitespace"
        }
        val decoded = Base64.decode(value, Base64.DEFAULT)
        require(Base64.encodeToString(decoded, Base64.NO_WRAP) == value) { "Non-canonical Base64 pad bits" }
        return decoded
    }
}
