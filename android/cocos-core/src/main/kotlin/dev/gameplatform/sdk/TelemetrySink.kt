package dev.gameplatform.sdk

/** Identity-free diagnostics only; never pass credentials or complete room/event payloads. */
fun interface TelemetrySink {
    fun record(name: String, fields: Map<String, String>)
    companion object {
        @JvmField val NONE = TelemetrySink { _, _ -> }
    }
}
