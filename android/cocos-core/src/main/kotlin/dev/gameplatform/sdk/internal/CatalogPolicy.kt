package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError

/** Trust/admission phase only. This phase has no transport, runtime activation or LKG port. */
internal object CatalogPolicy {
    class Selection(private val proof: CatalogVerifier.Verified?, val game: CatalogModels.Game,
                         val artifact: CatalogModels.Artifact) {
        val direct: Boolean get() = proof == null
        val verified: CatalogVerifier.Verified get() = requireNotNull(proof) { "Direct resources have no catalog" }
        val runtimeApi: Int get() = proof?.catalog?.runtimeApiVersion ?: 1
        fun requireChannel(channel: String?) { proof?.let { CatalogPolicy.requireChannel(it, channel) } }
        companion object {
            fun resource(gameId: String, source: ResolvedContent): Selection {
                val resource = requireNotNull(source.resource)
                val artifact = CatalogModels.Artifact(source.uri, resource.size, resource.sha256, "")
                // Internal cache namespace; bundle/scene/version are read from the hash-bound manifest.
                val game = CatalogModels.Game(gameId, "direct", "active", "", "", mapOf(resource.platform to artifact))
                return Selection(null, game, artifact)
            }
        }
    }

    /** The repository must call this under its cross-process lock after re-reading trusted-head. */
    fun requireRevision(candidate: CatalogVerifier.Verified, previous: CatalogVerifier.Verified?) {
        if (previous == null) return
        requireChannel(candidate, previous.catalog.channel)
        val next = candidate.catalog.revision
        val highest = previous.catalog.revision
        if (next < highest) throw SdkError(SdkError.Code.CATALOG_DOWNGRADE, "Catalog revision is below the highest trusted revision")
        // DER signatures can legitimately differ for the same signed bytes (e.g. key rotation).
        // Equivalence is the exact payload, never Envelope formatting or parsed JSON equivalence.
        if (next == highest && !candidate.payload().contentEquals(previous.payload())) {
            throw SdkError(SdkError.Code.CATALOG_FORMAT, "Catalog payload changed without a revision increase")
        }
    }
    fun requireChannel(candidate: CatalogVerifier.Verified, expected: String?) {
        if (candidate.catalog.channel != expected) throw SdkError(SdkError.Code.CATALOG_FORMAT, "Signed catalog channel does not match configuration")
    }

    fun select(verified: CatalogVerifier.Verified, gameId: String): Selection {
        val game = verified.catalog.games[gameId] ?: throw SdkError(SdkError.Code.GAME_NOT_FOUND, "Game is not in the trusted catalog")
        if (game.status != "active") throw SdkError(SdkError.Code.GAME_DISABLED, "Game is disabled")
        val artifact = game.artifacts["android"] ?: throw SdkError(SdkError.Code.PACKAGE_FORMAT, "Game has no Android artifact")
        return Selection(verified, game, artifact)
    }
}
