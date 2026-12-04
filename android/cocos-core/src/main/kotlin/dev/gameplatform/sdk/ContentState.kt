package dev.gameplatform.sdk

/** Published order is stable across the Java-to-Kotlin migration. */
enum class ContentState {
    CHECKING, DOWNLOADING, VERIFYING, INSTALLING, LAUNCHING, READY, RETRYABLE_ERROR, TERMINAL_ERROR,
}
