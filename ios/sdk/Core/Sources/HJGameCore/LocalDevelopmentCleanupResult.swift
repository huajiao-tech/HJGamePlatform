import Foundation

/// USB maintenance is separate from game/session errors.
@objc(HJLocalDevelopmentCleanupResult) public final class LocalDevelopmentCleanupResult: NSObject {
    @objc public let status: String
    @objc public let reason: String?
    init(_ status: String, _ reason: String? = nil) { self.status = status; self.reason = reason; super.init() }
}
