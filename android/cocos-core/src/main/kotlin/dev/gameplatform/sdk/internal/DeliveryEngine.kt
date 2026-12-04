package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.ContentState
import dev.gameplatform.sdk.GameRequest
import dev.gameplatform.sdk.SdkConfig
import dev.gameplatform.sdk.SdkError

/** Explicit trust/admission boundary. Runs only on the session-owned delivery executor. */
internal class DeliveryEngine(
    private val config: SdkConfig,
    private val catalogs: CatalogRepository?,
    private val packages: PackageStore,
    private val requirePlatform: () -> Unit = RuntimePlatform::requireSupported,
) {
    private var directResource = false
    private var usbRequested: Boolean? = null
    private var usbPackages: PackageStore? = null

    class Prepared(val installed: PackageStore.Installed, val originalFailure: SdkError? = null,
        val source: String = "network", val cacheHit: Boolean = false, val usbMiss: Boolean = false,
        internal val store: PackageStore? = null)

    fun prepare(request: GameRequest, token: OperationToken, state: (ContentState, Long, Long) -> Unit): Prepared {
        token.check(); requirePlatform()
        val source = requireNotNull(request.contentSource) { "A platform-resolved content source is required" }
        directResource = source.resource != null
        if (directResource) {
            val requested = usbRequested ?: PlatformLocalDelivery.usbMode().also { usbRequested = it }
            val local = PlatformLocalDelivery.select(request.gameId, config, token, requested)
            val store = if (local == null) packages else usbPackages ?: PlatformLocalDelivery.packageStore(config).also { usbPackages = it }
            var cacheHit = true
            val installed = store.prepare(CatalogPolicy.Selection.resource(request.gameId, local?.source ?: source), local?.transport ?: config.packageTransport, token) { stage, done, total ->
                if (stage == ContentState.DOWNLOADING) cacheHit = false
                state(stage, done, total)
            }
            try {
                if (local != null) {
                    if (installed.manifest.version != local.version) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "USB version differs from signed receipt")
                    local.commit()
                }
            } catch (failure: Throwable) { installed.close(); throw failure }
            return Prepared(installed, source = if (local == null) "network" else "usb",
                cacheHit = cacheHit, usbMiss = requested && local == null, store = store)
        }
        val catalog = requireNotNull(catalogs).obtain(source.uri, config.catalogProvider, token)
        token.check()
        val selection = CatalogPolicy.select(catalog, request.gameId)
        token.check()
        // Only this block can consider LKG. Signature/revision/disabled/compatibility errors above
        // cannot flow into the recovery branch, regardless of how many packages are cached.
        return try { Prepared(packages.prepare(selection, config.packageTransport, token, state)) }
        catch (failure: SdkError) {
            token.check()
            if (failure.code in setOf(SdkError.Code.CANCELLED, SdkError.Code.INCOMPATIBLE_RUNTIME)) throw failure
            fallback(request.gameId, token, failure, selection.artifact.sha256)
        }
    }

    fun fallback(gameId: String, token: OperationToken, original: SdkError, failedHash: String): Prepared {
        token.check()
        if (directResource) throw original // Only the currently authorized SHA may run.
        val cached = try {
            packages.lastKnownGood(gameId, token)
        } catch (unusable: SdkError) { token.check(); throw original }
        if (cached == null) throw original
        if (cached.selection.artifact.sha256 == failedHash) { cached.close(); throw original }
        try {
            token.check()
            token.check()
            return Prepared(cached, original)
        } catch (failure: Throwable) { cached.close(); throw failure }
    }

    fun markReady(installed: PackageStore.Installed, token: OperationToken) = packages.markReady(installed, token)
    fun markReady(prepared: Prepared, token: OperationToken) = (prepared.store ?: packages).markReady(prepared.installed, token)
}
