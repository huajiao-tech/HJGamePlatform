import Foundation
import CryptoKit
import Darwin

/// Explicit host opt-in; included in Release SDKs used by a Debug business app.
enum PlatformLocalDelivery {
    private static var root: URL?
    private static let modeLock = NSLock()
    static var enabled: Bool { root != nil }
    static func enable(root: URL) {
        self.root = root.deletingLastPathComponent().resolvingSymlinksInPath()
            .appendingPathComponent(root.lastPathComponent).appendingPathComponent("usb")
    }
    static func resetForTest() { root = nil }
    static func usbMode() throws -> Bool {
        modeLock.lock(); defer { modeLock.unlock() }
        guard let root = root else { return false }
        let marker = root.appendingPathComponent("mode.json")
        guard FileManager.default.fileExists(atPath: marker.path) else { return false }
        let disk = try ContentDisk(root)
        let value = try ContentJSON.read(disk.read(marker, maximum: 65536), code: .packageFormat, maximum: 65536)
        try value.exact(["mode"])
        switch try value.string("mode") {
        case "usb": return true
        case "network": return false
        default: throw GameError(.packageFormat, "invalid_local_mode")
        }
    }
    static func packageStore(config: HJGameConfig) throws -> PackageStore {
        guard var root = root else { throw invalid("USB is not enabled") }
        var values = URLResourceValues(); values.isExcludedFromBackup = true; try root.setResourceValues(values)
        return PackageStore(disk: try ContentDisk(root.appendingPathComponent("cache")), catalogs: nil, quota: config.cacheQuotaBytes)
    }
    private static func cleanupTargets(_ support: URL, legacyDocuments: URL) -> [URL] {
        let legacy = legacyDocuments.resolvingSymlinksInPath().appendingPathComponent("hjgame-dev")
        return [support.resolvingSymlinksInPath().appendingPathComponent("usb")] +
            ["usb", "games", "games.json"].map { legacy.appendingPathComponent($0) }
    }
    static func hasCleanupData(_ support: URL, legacyDocuments: URL) -> Bool {
        cleanupTargets(support, legacyDocuments: legacyDocuments).contains { url in var info = stat(); return lstat(url.path, &info) == 0 }
    }
    static func clear(_ support: URL, legacyDocuments: URL, busy: Bool) -> LocalDevelopmentCleanupResult {
        modeLock.lock(); defer { modeLock.unlock() }
        guard hasCleanupData(support, legacyDocuments: legacyDocuments) else { return LocalDevelopmentCleanupResult("cleared") }
        let targets = cleanupTargets(support, legacyDocuments: legacyDocuments)
        do {
            var directory = targets[0]
            let disk = try ContentDisk(directory)
            var values = URLResourceValues(); values.isExcludedFromBackup = true; try directory.setResourceValues(values)
            try disk.atomic(directory.appendingPathComponent("mode.json"), bytes: Data("{\"mode\":\"network\"}".utf8), token: OperationToken())
        } catch { return LocalDevelopmentCleanupResult("failed", "mode_write_failed") }
        if busy { return LocalDevelopmentCleanupResult("busy") }
        do {
            for url in targets {
                var info = stat(); if lstat(url.path, &info) != 0 { if errno == ENOENT { continue }; throw ContentDisk.storage("Cannot inspect USB directory") }
                guard url.resolvingSymlinksInPath().path == url.path else { throw ContentDisk.storage("Unsafe USB cleanup path") }
                try FileManager.default.removeItem(at: url)
            }
            return LocalDevelopmentCleanupResult("cleared")
        } catch { return LocalDevelopmentCleanupResult("failed", "delete_failed") }
    }
    static func packagePath(_ gameID: String) -> String? {
        guard ContentRules.matches(gameID, "[a-z][a-z0-9-]{0,63}") else { return nil }
        return root?.appendingPathComponent("games/\(gameID)/game.zip").path
    }
    struct Receipt { let workspace: String, revision: Int64, gameID: String, version: String, size: Int64, sha: String }
    struct Selection {
        let resource: ContentCatalog.Artifact
        let transport: HJGamePackageTransport
        let version: String
        let accept: () throws -> Void
    }
    static func select(_ gameID: String, config: HJGameConfig, token: OperationToken, requested: Bool? = nil) throws -> Selection? {
        guard try requested ?? usbMode() else { return nil }
        guard let root = root else { return nil }
        guard ContentRules.matches(gameID, "[a-z][a-z0-9-]{0,63}") else { throw invalid("Invalid USB game identity") }
        // Resolve system container aliases, but never follow a symlinked USB root.
        let directory = root.deletingLastPathComponent().resolvingSymlinksInPath().appendingPathComponent(root.lastPathComponent).appendingPathComponent("games/\(gameID)")
        guard FileManager.default.fileExists(atPath: directory.path) else { return nil }
        let disk = try ContentDisk(directory)
        let pending = directory.appendingPathComponent("pending.json"), current = directory.appendingPathComponent("current.json")
        let hasPending = try disk.exists(pending)
        guard try hasPending || disk.exists(current) else { return nil }
        let raw = try disk.read(hasPending ? pending : current, maximum: 65536)
        let receipt = try readReceipt(raw, keys: config.trustedCatalogKeys, gameID: gameID)
        if hasPending, try disk.exists(current) {
            let old = try readReceipt(disk.read(current, maximum: 65536), keys: config.trustedCatalogKeys, gameID: gameID)
            guard receipt.workspace == old.workspace, receipt.revision >= old.revision,
                  receipt.revision != old.revision || receipt.sha == old.sha else { throw invalid("USB ownership/revision differs") }
        }
        let fixed = directory.appendingPathComponent("game.zip")
        let incoming = directory.appendingPathComponent("incoming/\(receipt.revision)-\(receipt.sha).zip")
        let candidate = try (hasPending && disk.exists(incoming)) ? incoming : fixed
        try checkFile(candidate, receipt: receipt, disk: disk, token: token)
        let uri = URL(string: "https://hjgame-usb.invalid/\(gameID)/\(receipt.sha).zip")!
        let resource = ContentCatalog.Artifact(url: uri, size: receipt.size, sha256: receipt.sha, engineBuildID: "")
        let transport = LocalGamePackageTransport(uri: uri, file: candidate, disk: disk, token: token)
        return Selection(resource: resource, transport: transport, version: receipt.version, accept: {
            if !hasPending { return }
            try disk.locked(token) {
                guard try disk.exists(pending), try disk.read(pending, maximum: 65536) == raw else { return }
                try checkFile(candidate, receipt: receipt, disk: disk, token: token)
                if candidate != fixed {
                    guard Darwin.rename(candidate.path, fixed.path) == 0 else { throw invalid("Cannot accept USB ZIP") }
                    try disk.sync(directory)
                }
                try disk.atomic(current, bytes: raw, token: token)
                if try disk.exists(pending), try disk.read(pending, maximum: 65536) == raw {
                    guard Darwin.unlink(pending.path) == 0 else { throw invalid("Cannot remove accepted USB receipt") }
                    try disk.sync(directory)
                }
                let staging = directory.appendingPathComponent("incoming")
                if try disk.exists(staging) {
                    try disk.directory(staging)
                    for file in try FileManager.default.contentsOfDirectory(at: staging, includingPropertiesForKeys: nil) {
                        if ContentRules.matches(file.lastPathComponent, "[0-9]+-[a-f0-9]{64}\\.zip"),
                           let revision = Int64(file.lastPathComponent.split(separator: "-")[0]), revision <= receipt.revision {
                            try disk.regular(file); try FileManager.default.removeItem(at: file)
                        }
                    }
                }
            }
        })
    }
    static func readReceipt(_ raw: Data, keys: [String: Data], gameID: String) throws -> Receipt {
        let payload: Data
        do { payload = try CatalogVerifier.verifyPayload(raw, keys: keys) }
        catch { throw invalid("USB signature validation failed") }
        let value = try ContentJSON.read(payload, code: .packageFormat, maximum: 65536)
        try value.exact(["schemaVersion", "mode", "workspaceId", "revision", "gameId", "version", "platform", "archiveSize", "archiveSha256"])
        try value.check(value.integer("schemaVersion", minimum: 2, maximum: 2) == 2 && value.string("mode") == "hjgame-usb" &&
            value.string("gameId") == gameID && value.string("platform") == "ios", "USB identity differs")
        let workspace = try value.string("workspaceId"), version = try value.string("version"), sha = try value.string("archiveSha256")
        try value.check(ContentRules.matches(workspace, "[a-f0-9]{32}") && ContentRules.matches(version, ContentRules.semver) && ContentRules.matches(sha, "[a-f0-9]{64}"), "Invalid USB resource identity")
        return Receipt(workspace: workspace, revision: try value.integer("revision", maximum: 9007199254740991), gameID: gameID,
                       version: version, size: try value.integer("archiveSize", maximum: ContentRules.maxArchive), sha: sha)
    }
    private static func checkFile(_ url: URL, receipt: Receipt, disk: ContentDisk, token: OperationToken) throws {
        let file = try disk.readHandle(url); defer { try? file.close() }
        guard try file.seekToEnd() == receipt.size else { throw invalid("USB ZIP size differs") }
        try file.seek(toOffset: 0); var digest = SHA256(), remaining = receipt.size
        while remaining > 0 {
            try token.check(); let count = Int(min(65536, remaining)), bytes = try file.read(upToCount: count) ?? Data()
            guard bytes.count == count else { throw invalid("Truncated USB ZIP") }
            digest.update(data: bytes); remaining -= Int64(bytes.count)
        }
        guard digest.finalize().map({ String(format: "%02x", $0) }).joined() == receipt.sha else { throw invalid("USB ZIP hash differs from signed receipt") }
    }
    private static func invalid(_ message: String) -> GameError { GameError(.packageIntegrity, message) }
}

private final class LocalGamePackageTransport: NSObject, HJCancelableGamePackageTransport {
    private let uri: URL, file: URL, disk: ContentDisk, token: OperationToken
    init(uri: URL, file: URL, disk: ContentDisk, token: OperationToken) { self.uri = uri; self.file = file; self.disk = disk; self.token = token; super.init() }
    func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void) throws {
        try copy(url, size: expectedBytes, target: target, progress: progress, cancellation: nil)
    }
    func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void, cancellation: HJCancellationSignal) throws {
        try copy(url, size: expectedBytes, target: target, progress: progress, cancellation: cancellation)
    }
    private func copy(_ url: URL, size: Int64, target: URL, progress: (Int64, Int64) -> Void, cancellation: HJCancellationSignal?) throws {
        guard url == uri else { throw GameError(.packageIntegrity, "Unknown USB resource") }
        let input = try disk.readHandle(file); defer { try? input.close() }
        guard try input.seekToEnd() == size else { throw GameError(.packageIntegrity, "USB ZIP size changed") }
        try input.seek(toOffset: 0)
        let fd = Darwin.open(target.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw GameError(.storage, "Cannot create USB copy target") }
        let output = FileHandle(fileDescriptor: fd, closeOnDealloc: true); defer { try? output.close() }
        var written: Int64 = 0
        while written < size {
            try token.check(); try cancellation?.throwIfCancelled()
            let count = Int(min(65536, size - written)), bytes = try input.read(upToCount: count) ?? Data()
            guard bytes.count == count else { throw GameError(.packageIntegrity, "Truncated USB ZIP") }
            try output.write(contentsOf: bytes); written += Int64(bytes.count); progress(written, size)
        }
        try token.check(); try cancellation?.throwIfCancelled()
    }
}
