package dev.gameplatform.sdk

/** Capability-scoped short-lived credentials; Core never interprets host authentication. */
fun interface CredentialProvider {
    interface Callback {
        fun onCredential(value: String, expiresAtEpochSeconds: Long)
        fun onError(error: SdkError)
    }
    fun request(capabilityId: String, gameId: String, launchId: String, callback: Callback)
}
