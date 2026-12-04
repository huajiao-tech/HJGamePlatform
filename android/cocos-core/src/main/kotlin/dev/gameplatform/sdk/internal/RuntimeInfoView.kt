package dev.gameplatform.sdk.internal

import android.content.Context
import android.graphics.Color
import android.widget.TextView
import org.json.JSONObject

/** Host opt-in diagnostics only; never participates in input or scene layout. */
internal class RuntimeInfoView(context: Context) : TextView(context) {
    init {
        setTextColor(Color.WHITE); setBackgroundColor(0xB0000000.toInt()); textSize = 10f
        setPadding(6, 4, 6, 4); isClickable = false; isFocusable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    fun render(info: JSONObject, environment: String, stage: String) {
        val cache = if (info.optBoolean("cacheHit")) " / 缓存" else ""
        val minimum = if (!info.optBoolean("manifestReady")) "尚未读取" else if (info.isNull("minSdkVersion")) "未声明（旧包规则）" else info.optString("minSdkVersion")
        text = listOf(
            "SDK ${info.optString("sdkVersion")} | ${info.optString("gameId")} ${info.optString("resourceVersion", "准备中")}",
            "$environment | ${info.optString("source")}$cache | $stage",
            "最低 SDK: $minimum",
            "USB 路径: ${info.optString("usbPath", "未启用")}",
            "ZIP: ${info.optString("archivePath", "尚未选定")}",
            "Bundle: ${info.optString("bundlePath", "尚未准备")}",
            "SHA-256: ${info.optString("sha256", "尚未选定")}",
            if (info.optBoolean("usbMiss")) "USB 未命中，使用正常网络资源" else ""
        ).filter { it.isNotEmpty() }.joinToString("\n")
    }
}
