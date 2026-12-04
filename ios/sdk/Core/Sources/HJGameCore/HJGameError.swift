import Foundation

/// Append-only mapping shared with Android; callers never parse localizedDescription.
@objc public enum HJGameErrorCode: Int {
    case notInitialized, alreadyInitialized, sessionBusy, wrongThread, sessionDestroyed
    case capabilityUnsupported, capabilityMissing, capabilityVersionMismatch
    case catalogNetwork, catalogFormat, catalogSignature, catalogDowngrade
    case gameDisabled, gameNotFound, network, storage, archiveHash
    case packageFormat, packageIntegrity, incompatibleRuntime, incompatibleEngine
    case runtimeStart, runtimeTimeout, cancelled

    public var codeName: String {
        ["NOT_INITIALIZED", "ALREADY_INITIALIZED", "SESSION_BUSY", "WRONG_THREAD", "SESSION_DESTROYED",
         "CAPABILITY_UNSUPPORTED", "CAPABILITY_MISSING", "CAPABILITY_VERSION_MISMATCH",
         "CATALOG_NETWORK", "CATALOG_FORMAT", "CATALOG_SIGNATURE", "CATALOG_DOWNGRADE",
         "GAME_DISABLED", "GAME_NOT_FOUND", "NETWORK", "STORAGE", "ARCHIVE_HASH",
         "PACKAGE_FORMAT", "PACKAGE_INTEGRITY", "INCOMPATIBLE_RUNTIME", "INCOMPATIBLE_ENGINE",
         "RUNTIME_START", "RUNTIME_TIMEOUT", "CANCELLED"][rawValue]
    }
}

struct GameError: Error, CustomNSError {
    let code: HJGameErrorCode
    let message: String
    let retryable: Bool
    init(_ code: HJGameErrorCode, _ message: String, retryable: Bool = false) {
        self.code = code; self.message = message; self.retryable = retryable
    }
    static var errorDomain: String { "HJGameSDK" }
    var errorCode: Int { code.rawValue }
    var errorUserInfo: [String: Any] {
        [NSLocalizedDescriptionKey: message, "codeName": code.codeName, "retryable": retryable]
    }
}
