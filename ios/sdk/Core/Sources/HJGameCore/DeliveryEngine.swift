import Foundation

final class DeliveryEngine {
    private var directResource = false
    private var usbRequested: Bool?
    private var usbPackages: PackageStore?
    struct Prepared {
        let installed: PackageStore.Installed
        let originalFailure: GameError?
        var source: String = "network"
        var cacheHit: Bool = false
        var usbMiss: Bool = false
        var store: PackageStore? = nil
    }
    private let config: HJGameConfig, catalogs: CatalogRepository?, packages: PackageStore
    init(config: HJGameConfig, catalogs: CatalogRepository?, packages: PackageStore) {
        self.config = config; self.catalogs = catalogs; self.packages = packages
    }
    func prepare(_ request: HJGameRequest, token: OperationToken, state: @escaping PackageStore.State) throws -> Prepared {
        try token.check()
        directResource = request.contentSource.resource != nil
        if directResource && usbRequested == nil { usbRequested = try PlatformLocalDelivery.usbMode() }
        let local = directResource ? try PlatformLocalDelivery.select(request.gameID, config: config, token: token, requested: usbRequested) : nil
        var store = packages
        if local != nil {
            if let cached = usbPackages { store = cached }
            else { let created = try PlatformLocalDelivery.packageStore(config: config); usbPackages = created; store = created }
        }
        let selected: CatalogPolicy.Selection
        if let resource = request.contentSource.resource {
            selected = .resource(request.gameID, artifact: local?.resource ?? resource)
        } else {
            guard let catalogURL = request.contentSource.catalogURL, let catalogs = catalogs else { throw GameError(.packageFormat, "Missing content source") }
            let catalog = try catalogs.obtain(token: token) {
                do {
                    if let cancelable = config.catalogProvider as? HJCancelableCatalogProvider {
                        return try cancelable.loadCatalog(catalogURL, maximumBytes: 512 * 1024, cancellation: HJCancellationSignal(token))
                    }
                    return try config.catalogProvider.loadCatalog(catalogURL, maximumBytes: 512 * 1024)
                } catch let error as GameError { throw error }
                catch { try token.check(); throw GameError(.catalogNetwork, "Catalog provider failed", retryable: true) }
            }
            try token.check()
            selected = try CatalogPolicy.select(catalog, gameID: request.gameID)
        }
        try token.check()
        // Trust and disabled-game failures above can never use LKG.
        let transport = local?.transport ?? config.packageTransport
        var cacheHit = true
        do {
            let installed = try store.prepare(selected, token: token, transport: { url, size, target, token, progress in
                cacheHit = false
                // The ObjC callback cannot throw. Save validation failures and
                // cancel the operation, then report only after the provider exits.
                let callbackLock = NSLock(); var callbackError: Error?, accepting = true
                let transfer = OperationToken()
                let parentHook = token.onCancel { transfer.cancel() }
                defer {
                    callbackLock.lock(); accepting = false; callbackLock.unlock()
                    token.removeHook(parentHook)
                }
                let report: (Int64, Int64) -> Void = { count, total in
                    callbackLock.lock()
                    guard accepting, callbackError == nil else { callbackLock.unlock(); return }
                    do { try progress(count, total); callbackLock.unlock() }
                    catch { callbackError = error; callbackLock.unlock(); transfer.cancel() }
                }
                do {
                    if let cancelable = transport as? HJCancelableGamePackageTransport {
                        try cancelable.downloadPackage(url, expectedBytes: size, target: target, progress: report, cancellation: HJCancellationSignal(transfer))
                    } else { try transport.downloadPackage(url, expectedBytes: size, target: target, progress: report) }
                } catch {
                    callbackLock.lock(); let callback = callbackError; callbackLock.unlock()
                    if let callback = callback { throw callback }
                    if let known = error as? GameError { throw known }
                    try token.check(); throw GameError(.network, "Package transport failed", retryable: true)
                }
                callbackLock.lock(); let callback = callbackError; callbackLock.unlock()
                if let callback = callback { throw callback }
                try token.check()
            }, state: state)
            do {
                if let local = local {
                    guard installed.manifest.version == local.version else { throw GameError(.packageIntegrity, "USB version differs from signed receipt") }
                    try local.accept()
                }
            } catch { installed.close(); throw error }
            return Prepared(installed: installed, originalFailure: nil, source: local == nil ? "network" : "usb",
                            cacheHit: cacheHit, usbMiss: usbRequested == true && local == nil, store: store)
        } catch {
            try token.check()
            let original = error as? GameError ?? GameError(.storage, "Package preparation failed", retryable: true)
            if [.cancelled, .incompatibleRuntime].contains(original.code) { throw original }
            return try fallback(request.gameID, token: token, original: original, failedHash: selected.artifact.sha256)
        }
    }
    func fallback(_ gameID: String, token: OperationToken, original: GameError, failedHash: String) throws -> Prepared {
        try token.check()
        if directResource { throw original } // Only the currently authorized SHA may run.
        let cached: PackageStore.Installed
        do {
            guard let installed = try packages.lastKnownGood(gameID, token: token) else { throw original }
            cached = installed
        } catch { try token.check(); throw original }
        do {
            guard cached.selection.artifact.sha256 != failedHash else { throw original }
            try token.check()
            return Prepared(installed: cached, originalFailure: original)
        } catch { cached.close(); throw error }
    }
    func markReady(_ installed: PackageStore.Installed, token: OperationToken) throws { try packages.markReady(installed, token: token) }
    func markReady(_ prepared: Prepared, token: OperationToken) throws { try (prepared.store ?? packages).markReady(prepared.installed, token: token) }
}
