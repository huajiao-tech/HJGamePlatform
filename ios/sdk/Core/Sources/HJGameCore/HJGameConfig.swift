import Foundation

@objc public protocol HJTelemetrySink {
    func record(_ event: String, fields: [String: String])
}
@objc public protocol HJCredentialProvider {
    func requestCredential(_ capabilityID: String, launchID: String, completion: @escaping (String?, NSError?) -> Void)
}

/// Process configuration. Game selection and delivery sources belong to an authorized session.
@objc public final class HJGameConfig: NSObject {
    @objc public let cacheQuotaBytes: Int64
    @objc public let trustedCatalogKeys = EmbeddedCatalogTrust.keys
    @objc public let catalogProvider: HJCatalogProvider
    @objc public let packageTransport: HJGamePackageTransport
    @objc public let telemetrySink: HJTelemetrySink?
    #if canImport(UIKit)
    @objc public var loadingViewFactory: HJLoadingViewFactory?
    #endif

    @objc public override convenience init() {
        self.init(cacheQuotaBytes: 256 * 1024 * 1024, catalogProvider: nil, packageTransport: nil, telemetrySink: nil)
    }
    @objc public init(cacheQuotaBytes: Int64, catalogProvider: HJCatalogProvider?,
                      packageTransport: HJGamePackageTransport?, telemetrySink: HJTelemetrySink?) {
        self.cacheQuotaBytes = max(ContentRules.maxArchive, cacheQuotaBytes)
        self.catalogProvider = catalogProvider ?? HJHTTPCatalogProvider()
        self.packageTransport = packageTransport ?? HJHTTPGamePackageTransport()
        self.telemetrySink = telemetrySink
    }
}

/// SDK framework boundary. The V2 facade constructs this from the authenticated launch descriptor.
@objc public final class HJResolvedContent: NSObject {
    @objc public let catalogURL: URL?
    @objc public let catalogChannel: String?
    let resource: ContentCatalog.Artifact?
    @objc public init(resourceURL: URL, size: Int64, sha256: String, platform: String) throws {
        guard let parts = URLComponents(url: resourceURL, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.host?.isEmpty == false, parts.user == nil,
              parts.password == nil, parts.fragment == nil, (1...ContentRules.maxArchive).contains(size),
              ContentRules.matches(sha256, "[0-9a-f]{64}"), platform == "ios" else {
            throw GameError(.packageFormat, "Invalid authorized resource")
        }
        self.catalogURL = nil; self.catalogChannel = nil
        self.resource = ContentCatalog.Artifact(url: resourceURL, size: size, sha256: sha256, engineBuildID: "")
    }
    @objc public init(catalogURL: URL, catalogChannel: String?) throws {
        guard let parts = URLComponents(url: catalogURL, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.host?.isEmpty == false, parts.user == nil,
              parts.password == nil, parts.fragment == nil, catalogChannel.map(ContentRules.validChannel) ?? true else {
            throw GameError(.catalogFormat, "Invalid authorized content source")
        }
        self.catalogURL = catalogURL; self.catalogChannel = catalogChannel; self.resource = nil
    }
}

@objc public final class HJGameRequest: NSObject {
    @objc public let gameID: String
    @objc public let launchID: String
    let contentSource: HJResolvedContent
    @objc public init(gameID: String, launchID: String, contentSource: HJResolvedContent) throws {
        for id in [gameID, launchID] {
            guard ContentRules.matches(id, "[A-Za-z0-9_.-]{1,128}"), id != ".", id != ".." else {
                throw GameError(.packageFormat, "Invalid game request identity")
            }
        }
        self.gameID = gameID; self.launchID = launchID; self.contentSource = contentSource
    }
}
