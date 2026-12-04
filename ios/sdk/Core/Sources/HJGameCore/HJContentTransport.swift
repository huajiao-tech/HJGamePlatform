import Foundation

/// Providers run on SDK I/O queues. Hosts never need to supply their business
/// HTTP client, account cookies or long-lived credentials.
@objc public protocol HJCatalogProvider {
    func loadCatalog(_ url: URL, maximumBytes: Int) throws -> Data
}
@objc public protocol HJCancelableCatalogProvider: HJCatalogProvider {
    func loadCatalog(_ url: URL, maximumBytes: Int, cancellation: HJCancellationSignal) throws -> Data
}
@objc public protocol HJGamePackageTransport {
    func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void) throws
}
@objc public protocol HJCancelableGamePackageTransport: HJGamePackageTransport {
    func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void, cancellation: HJCancellationSignal) throws
}
@objc public final class HJCancellationSignal: NSObject {
    let token: OperationToken
    init(_ token: OperationToken) { self.token = token }
    @objc public var isCancelled: Bool { token.isCancelled }
    @objc public func throwIfCancelled() throws { try token.check() }
    /// Register a quick cancellation action (close the request/stream). It can
    /// run before registration returns. It must not wait for the SDK main queue.
    @objc public func onCancel(_ action: @escaping () -> Void) -> UUID { token.onCancel(action) }
    @objc public func removeCancellationHandler(_ id: UUID) { token.removeHook(id) }
}

@objc public final class HJHTTPCatalogProvider: NSObject, HJCancelableCatalogProvider {
    @objc public override init() { super.init() }
    public func loadCatalog(_ url: URL, maximumBytes: Int) throws -> Data {
        try loadCatalog(url, maximumBytes: maximumBytes, cancellation: HJCancellationSignal(OperationToken()))
    }
    public func loadCatalog(_ url: URL, maximumBytes: Int, cancellation: HJCancellationSignal) throws -> Data {
        try HTTPContentRequest.catalog(url, maximum: maximumBytes, token: cancellation.token)
    }
}
@objc public final class HJHTTPGamePackageTransport: NSObject, HJCancelableGamePackageTransport {
    @objc public override init() { super.init() }
    public func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void) throws {
        try downloadPackage(url, expectedBytes: expectedBytes, target: target, progress: progress, cancellation: HJCancellationSignal(OperationToken()))
    }
    public func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void, cancellation: HJCancellationSignal) throws {
        try HTTPContentRequest.download(url, size: expectedBytes, target: target, token: cancellation.token) { received, total in
            try cancellation.token.check(); progress(received, total); try cancellation.token.check()
        }
    }
}
