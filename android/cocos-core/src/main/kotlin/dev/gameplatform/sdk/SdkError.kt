package dev.gameplatform.sdk

/** Stable error codes. Hosts must not branch on the diagnostic message. */
class SdkError @JvmOverloads constructor(
    val code: Code,
    message: String,
    val isRetryable: Boolean = false,
    cause: Throwable? = null,
) : RuntimeException(message, cause) {
    // Retain the published order; append any future error codes.
    enum class Code {
        NOT_INITIALIZED, ALREADY_INITIALIZED, SESSION_BUSY, WRONG_THREAD, SESSION_DESTROYED,
        CAPABILITY_UNSUPPORTED, CAPABILITY_MISSING, CAPABILITY_VERSION_MISMATCH,
        CATALOG_NETWORK, CATALOG_FORMAT, CATALOG_SIGNATURE, CATALOG_DOWNGRADE,
        GAME_DISABLED, GAME_NOT_FOUND, NETWORK, STORAGE, ARCHIVE_HASH,
        PACKAGE_FORMAT, PACKAGE_INTEGRITY, INCOMPATIBLE_RUNTIME, INCOMPATIBLE_ENGINE,
        RUNTIME_START, RUNTIME_TIMEOUT, CANCELLED,
    }
}
