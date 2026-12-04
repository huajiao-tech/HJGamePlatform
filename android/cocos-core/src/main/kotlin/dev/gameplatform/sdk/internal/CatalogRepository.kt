package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CatalogProvider
import dev.gameplatform.sdk.SdkError
import java.io.File
import java.io.IOException
import java.net.URI
import java.security.PublicKey

/** No LKG access here: a failed trust/admission phase can never start an old game. */
internal class CatalogRepository(private val disk: ContentDisk, private val keys: Map<String, PublicKey>, val channel: String? = null) {
    private val catalogs = File(disk.root, "catalogs")
    private val namespace = channel?.let { "@channel-" + ContentDisk.sha(it.toByteArray(Charsets.UTF_8)) + "--" } ?: ""
    private val head = File(disk.root, if (channel == null) "trusted-head.json" else "${namespace}trusted-head.json")
    init { require(channel == null || CatalogModels.validChannel(channel)) { "Invalid catalog channel" } }
    fun lkgName(gameId: String): String = "${namespace}$gameId.json"

    fun obtain(uri: URI, provider: CatalogProvider, token: OperationToken, bootstrap: ByteArray? = null): CatalogVerifier.Verified {
        token.check()
        // Establish/read the durable high-water mark before starting an unbounded host callback.
        val existing = disk.locked(token) { initialize(token); highestLocked() }
        if (existing == null && bootstrap != null) accept(CatalogVerifier.verify(bootstrap, keys), token)
        val envelope = try {
            if (provider is CatalogProvider.Cancelable) provider.load(uri, CatalogVerifier.MAX_CATALOG_BYTES, token)
            else provider.load(uri, CatalogVerifier.MAX_CATALOG_BYTES)
        } catch (failure: IOException) {
            return cachedAfterNetworkFailure(token, SdkError(SdkError.Code.CATALOG_NETWORK, "Catalog connection failed", true, failure))
        } catch (failure: SdkError) {
            if (failure.code != SdkError.Code.CATALOG_NETWORK || !failure.isRetryable) throw failure
            return cachedAfterNetworkFailure(token, failure)
        }
        token.check()
        return accept(CatalogVerifier.verify(envelope, keys), token)
    }

    private fun accept(candidate: CatalogVerifier.Verified, token: OperationToken): CatalogVerifier.Verified {
        // Signature verification has completed, but no trust metadata may be committed yet.
        CatalogPolicy.requireChannel(candidate, channel)
        return disk.locked(token) {
            val highest = highestLocked() // Another process may have advanced while we downloaded.
            CatalogPolicy.requireRevision(candidate, highest)
            token.check()
            val digest = ContentDisk.sha(candidate.payload())
            val file = File(catalogs, "$digest.envelope")
            if (file.exists()) {
                val previous = verifiedFile(file)
                if (!previous.payload().contentEquals(candidate.payload())) throw corrupt("Catalog hash collision or corrupt record")
            } else disk.atomic(file, candidate.envelope(), token)
            if (highest == null || candidate.catalog.revision > highest.catalog.revision) {
                disk.atomic(head, """{"schemaVersion":1,"revision":${candidate.catalog.revision},"payloadSha256":"$digest"}""".toByteArray(), token)
            }
            token.check()
            candidate
        }
    }

    fun highest(token: OperationToken): CatalogVerifier.Verified? = disk.locked(token) { initialize(token); highestLocked() }

    /** Reads immutable historical provenance for a package, never a fallback catalog. */
    fun provenance(hash: String): CatalogVerifier.Verified {
        if (!hash.matches(CatalogModels.HASH)) throw corrupt("Invalid catalog provenance hash")
        val verified = verifiedFile(File(catalogs, "$hash.envelope"))
        if (ContentDisk.sha(verified.payload()) != hash) throw corrupt("Catalog provenance hash mismatch")
        return verified
    }

    private fun cachedAfterNetworkFailure(token: OperationToken, failure: SdkError): CatalogVerifier.Verified {
        token.check()
        return disk.locked(token) { highestLocked() ?: throw failure }
    }

    private fun initialize(token: OperationToken) {
        disk.directory(catalogs)
        if (!head.exists()) {
            // Atomic initial empty head precedes the first Envelope. If historical records exist,
            // absence of head is corruption, not a license to reset anti-rollback to revision zero.
            val records = disk.children(catalogs).filter { !it.name.startsWith(".tmp-") }
            val priorCatalog = records.any { historicalChannel(it) == channel }
            val priorLkg = File(disk.root, "lkg").let { directory ->
                directory.exists() && disk.children(directory).any {
                    !it.name.startsWith(".tmp-") && if (channel == null) !it.name.startsWith("@channel-") else it.name.startsWith(namespace)
                }
            }
            val orphanPackages = records.isEmpty() && File(disk.root, "packages").let { it.exists() && disk.children(it).isNotEmpty() }
            if (priorCatalog || priorLkg || orphanPackages) {
                throw corrupt("Trusted catalog high-water mark is missing")
            }
            disk.atomic(head, """{"schemaVersion":1,"revision":0,"payloadSha256":""}""".toByteArray(), token)
        }
    }

    private fun highestLocked(): CatalogVerifier.Verified? {
        val value = ContentJson.read(disk.read(head, 1024), SdkError.Code.CATALOG_FORMAT)
        value.exact(setOf("schemaVersion", "revision", "payloadSha256"))
        value.integer("schemaVersion", 1, 1)
        val revision = value.integer("revision", 0)
        val hash = value.string("payloadSha256")
        if (revision == 0L) {
            if (hash.isNotEmpty()) throw corrupt("Invalid empty trusted catalog head")
            return null
        }
        val verified = provenance(hash)
        CatalogPolicy.requireChannel(verified, channel)
        if (verified.catalog.revision != revision) throw corrupt("Trusted catalog revision mismatch")
        return verified
    }

    private fun verifiedFile(file: File): CatalogVerifier.Verified = CatalogVerifier.verify(disk.read(file, CatalogVerifier.MAX_CATALOG_BYTES.toLong()), keys)
    /** Only classify an immutable historical record, never admit it or advance trust.
     * Other channels may use entirely different keys. Their metadata must not be
     * verified with this channel's trust set. A changed payload cannot hide a
     * missing own-channel head: its content-addressed filename must still match.
     */
    private fun historicalChannel(file: File): String? {
        val envelope = ContentJson.read(disk.read(file, CatalogVerifier.MAX_CATALOG_BYTES.toLong()))
        envelope.exact(setOf("schemaVersion", "algorithm", "keyId", "payloadBase64", "signatureBase64"))
        envelope.check(envelope.integer("schemaVersion") == 1L && envelope.string("algorithm") == "ECDSA_P256_SHA256", "Invalid stored Envelope")
        val payload = try { CanonicalBase64.decode(envelope.string("payloadBase64")) } catch (error: IllegalArgumentException) { throw corrupt("Invalid stored catalog encoding") }
        if (file.name != ContentDisk.sha(payload) + ".envelope") throw corrupt("Stored catalog payload hash mismatch")
        val stored = CatalogModels.parseCatalog(payload)
        if (stored.channel == channel) return verifiedFile(file).catalog.channel
        return stored.channel // Metadata only; never accepted as this channel's trusted catalog.
    }
    private fun corrupt(message: String) = SdkError(SdkError.Code.CATALOG_FORMAT, message)
}
