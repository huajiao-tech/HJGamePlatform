#if DEBUG
import Foundation
import CryptoKit
import HJGameCore

/// Source-distributed Debug component. Read snapshots on an I/O queue, not UIKit's main thread.
final class LocalGameDelivery: NSObject, HJCancelableCatalogProvider, HJCancelableGamePackageTransport {
    struct Snapshot {
        let workspaceID: String
        let channel: String
        let engineBuildID: String
        let keyID: String
        let publicKey: Data
        let revision: Int64
        let buildID: String
        let catalog: Data
        let packages: [String: URL]
    }
    enum Failure: Error { case invalidConfiguration, integrityFailure, restartRequired, cancelled }
    private let mutex = NSLock()
    private var selected: Snapshot
    private let remote = HJHTTPGamePackageTransport()

    init(_ snapshot: Snapshot) { selected = snapshot; super.init() }
    func pin(_ next: Snapshot) throws {
        mutex.lock(); defer { mutex.unlock() }
        guard next.workspaceID == selected.workspaceID, next.channel == selected.channel,
              next.publicKey == selected.publicKey, next.engineBuildID == selected.engineBuildID else { throw Failure.restartRequired }
        guard next.revision >= selected.revision else { throw Failure.integrityFailure }
        selected = next
    }
    private func snapshot() -> Snapshot { mutex.lock(); defer { mutex.unlock() }; return selected }

    func configuration(expectedEngineBuildID: String, telemetry: HJTelemetrySink?) throws -> HJGameConfig {
        let value = snapshot()
        guard value.engineBuildID == expectedEngineBuildID,
              let url = URL(string: "https://\(value.workspaceID).hjgame.invalid/catalog.json") else { throw Failure.invalidConfiguration }
        _ = try HJResolvedContent(catalogURL: url, catalogChannel: value.channel)
        return HJGameConfig(cacheQuotaBytes: 256 * 1024 * 1024, catalogProvider: self, packageTransport: self, telemetrySink: telemetry)
    }

    func loadCatalog(_ url: URL, maximumBytes: Int) throws -> Data {
        let bytes = snapshot().catalog
        guard bytes.count <= maximumBytes else { throw Failure.invalidConfiguration }
        return bytes
    }
    func loadCatalog(_ url: URL, maximumBytes: Int, cancellation: HJCancellationSignal) throws -> Data {
        try cancellation.throwIfCancelled()
        let bytes = try loadCatalog(url, maximumBytes: maximumBytes)
        try cancellation.throwIfCancelled()
        return bytes
    }
    func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void) throws {
        try copy(url, expected: expectedBytes, target: target, progress: progress, cancellation: nil)
    }
    func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void, cancellation: HJCancellationSignal) throws {
        try copy(url, expected: expectedBytes, target: target, progress: progress, cancellation: cancellation)
    }
    private func copy(_ url: URL, expected: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void, cancellation: HJCancellationSignal?) throws {
        let value = snapshot()
        guard let source = value.packages[url.absoluteString] else {
            guard url.host?.hasSuffix(".hjgame.invalid") != true else { throw Failure.invalidConfiguration }
            if let signal = cancellation { try remote.downloadPackage(url, expectedBytes: expected, target: target, progress: progress, cancellation: signal) }
            else { try remote.downloadPackage(url, expectedBytes: expected, target: target, progress: progress) }
            return
        }
        try cancellation?.throwIfCancelled()
        guard expected > 0, expected <= 64 * 1024 * 1024,
              (try source.resourceValues(forKeys: [.fileSizeKey])).fileSize == Int(expected) else { throw Failure.integrityFailure }
        let input = try FileHandle(forReadingFrom: source)
        defer { try? input.close() } // Cleanup must not replace the operation's original error.
        guard FileManager.default.createFile(atPath: target.path, contents: nil) else { throw Failure.invalidConfiguration }
        let output = try FileHandle(forWritingTo: target)
        defer { try? output.close() }
        var written: Int64 = 0
        while true {
            try cancellation?.throwIfCancelled()
            let chunk = try input.read(upToCount: 64 * 1024) ?? Data()
            if chunk.isEmpty { break }
            guard written + Int64(chunk.count) <= expected else { throw Failure.integrityFailure }
            try output.write(contentsOf: chunk); written += Int64(chunk.count)
            progress(written, expected); try cancellation?.throwIfCancelled()
        }
        guard written == expected else { throw Failure.integrityFailure }
    }

    static func read(root original: URL) throws -> Snapshot? {
        let root = original.standardizedFileURL.resolvingSymlinksInPath()
        let pending = root.appendingPathComponent("pending.json")
        let current = root.appendingPathComponent("current.json")
        let hasPending = FileManager.default.fileExists(atPath: pending.path)
        if !hasPending && !FileManager.default.fileExists(atPath: current.path) { return nil }
        let raw = try bounded(root, hasPending ? "pending.json" : "current.json", maximum: 64 * 1024)
        let profile = try DevJSON.read(raw)
        if profile["mode"] as? String == "hjgame-disabled" {
            try exact(profile, ["schemaVersion", "mode"])
            guard try number(profile, "schemaVersion") == 1 else { throw Failure.invalidConfiguration }
            if hasPending {
                try raw.write(to: current, options: .atomic)
                try FileManager.default.removeItem(at: pending)
            }
            return nil // Disabling never clears the normal channel's high-water mark/LKG.
        }
        try exact(profile, ["schemaVersion", "mode", "workspaceId", "catalogChannel", "runtimeSourceCommit", "engineBuildId", "platform", "keyId", "publicKeyBase64", "revision", "gameId", "buildId", "catalogPath", "catalogSha256", "packages"])
        guard try number(profile, "schemaVersion") == 1, try string(profile, "mode") == "hjgame-local", try string(profile, "platform") == "ios" else { throw Failure.invalidConfiguration }
        let identity = try string(profile, "workspaceId")
        let runtime = try string(profile, "runtimeSourceCommit")
        let build = try string(profile, "buildId")
        guard matches(identity, "[a-f0-9]{32}"), matches(runtime, "[a-f0-9]{40}"), matches(build, "[a-f0-9]{64}") else { throw Failure.invalidConfiguration }
        let channel = try string(profile, "catalogChannel")
        let keyID = try string(profile, "keyId")
        guard channel == "dev-\(runtime.prefix(12))-\(identity)", keyID.range(of: "^[A-Za-z0-9_.-]{1,64}$", options: .regularExpression) != nil else { throw Failure.invalidConfiguration }
        let prefix = "snapshots/\(build)/"
        guard try string(profile, "catalogPath") == prefix + "catalog.json" else { throw Failure.invalidConfiguration }
        let catalog = try bounded(root, prefix + "catalog.json", maximum: 512 * 1024)
        guard try hash(catalog) == string(profile, "catalogSha256") else { throw Failure.integrityFailure }
        let envelope = try DevJSON.read(catalog)
        try exact(envelope, ["schemaVersion", "algorithm", "keyId", "payloadBase64", "signatureBase64"])
        guard try number(envelope, "schemaVersion") == 1, try string(envelope, "algorithm") == "ECDSA_P256_SHA256", try string(envelope, "keyId") == keyID else { throw Failure.invalidConfiguration }
        let publicDER = try base64(string(profile, "publicKeyBase64"))
        guard publicDER.count == 91, publicDER.prefix(27).map({ String(format: "%02x", $0) }).joined() == "3059301306072a8648ce3d020106082a8648ce3d03010703420004" else { throw Failure.invalidConfiguration }
        let key = try P256.Signing.PublicKey(derRepresentation: publicDER)
        let payload = try base64(string(envelope, "payloadBase64"))
        let signature = try P256.Signing.ECDSASignature(derRepresentation: base64(string(envelope, "signatureBase64")))
        guard key.isValidSignature(signature, for: payload) else { throw Failure.integrityFailure }
        let body = try DevJSON.read(payload)
        let revision = try number(profile, "revision")
        guard revision > 0, revision <= 9007199254740991, try number(body, "catalogRevision") == revision,
              try number(body, "runtimeApiVersion") == 1, try string(body, "catalogChannel") == channel else { throw Failure.invalidConfiguration }
        let gameID = try string(profile, "gameId")
        guard let games = body["games"] as? [[String: Any]] else { throw Failure.invalidConfiguration }
        let selected = try games.filter { try string($0, "gameId") == gameID }
        guard selected.count == 1, try string(selected[0], "status") == "active" else { throw Failure.invalidConfiguration }
        let artifacts = try object(selected[0], "artifacts")
        guard artifacts["android"] != nil else { throw Failure.invalidConfiguration }
        let artifact = try object(artifacts, "ios")
        let engine = try string(profile, "engineBuildId")
        guard try string(artifact, "engineBuildId") == engine else { throw Failure.invalidConfiguration }
        let uri = try string(artifact, "packageUrl")
        let sha = try string(artifact, "archiveSha256")
        guard matches(sha, "[a-f0-9]{64}"), let parts = URLComponents(string: uri), parts.scheme == "https", parts.host == "\(identity).hjgame.invalid",
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil, parts.percentEncodedPath == "/\(build)/\(sha).zip" else { throw Failure.invalidConfiguration }
        let locations = try object(profile, "packages")
        guard locations.count == 1, try string(locations, uri) == prefix + sha + ".zip" else { throw Failure.invalidConfiguration }
        let archive = try safe(root, prefix + sha + ".zip")
        let bytes = try number(artifact, "archiveSize")
        guard bytes > 0, bytes <= 64 * 1024 * 1024, (try archive.resourceValues(forKeys: [.fileSizeKey])).fileSize == Int(bytes), try hash(archive) == sha else { throw Failure.integrityFailure }
        let result = Snapshot(workspaceID: identity, channel: channel, engineBuildID: engine, keyID: keyID,
                              publicKey: publicDER, revision: revision, buildID: build, catalog: catalog, packages: [uri: archive])
        if hasPending {
            try raw.write(to: current, options: .atomic)
            try FileManager.default.removeItem(at: pending)
        }
        return result
    }

    private static func safe(_ root: URL, _ relative: String) throws -> URL {
        guard !relative.isEmpty, !relative.hasPrefix("/"), !relative.contains("\\"), !relative.contains(":"),
              relative.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { throw Failure.invalidConfiguration }
        let file = root.appendingPathComponent(relative)
        guard file.standardizedFileURL == file.resolvingSymlinksInPath(), file.path.hasPrefix(root.path + "/"),
              (try file.resourceValues(forKeys: [.isRegularFileKey])).isRegularFile == true else { throw Failure.invalidConfiguration }
        return file
    }
    private static func bounded(_ root: URL, _ relative: String, maximum: Int) throws -> Data {
        let file = try safe(root, relative)
        let input = try FileHandle(forReadingFrom: file); defer { try? input.close() }
        let bytes = try input.read(upToCount: maximum + 1) ?? Data()
        guard !bytes.isEmpty, bytes.count <= maximum else { throw Failure.invalidConfiguration }
        return bytes
    }
    private static func hash(_ value: Data) -> String { SHA256.hash(data: value).map { String(format: "%02x", $0) }.joined() }
    private static func hash(_ file: URL) throws -> String {
        let input = try FileHandle(forReadingFrom: file); defer { try? input.close() }
        var digest = SHA256()
        while let bytes = try input.read(upToCount: 64 * 1024), !bytes.isEmpty { digest.update(data: bytes) }
        return digest.finalize().map { String(format: "%02x", $0) }.joined()
    }
    private static func base64(_ value: String) throws -> Data {
        guard let data = Data(base64Encoded: value), data.base64EncodedString() == value else { throw Failure.invalidConfiguration }
        return data
    }
    private static func exact(_ value: [String: Any], _ keys: Set<String>) throws { guard Set(value.keys) == keys else { throw Failure.invalidConfiguration } }
    private static func string(_ value: [String: Any], _ key: String) throws -> String { guard let text = value[key] as? String else { throw Failure.invalidConfiguration }; return text }
    private static func object(_ value: [String: Any], _ key: String) throws -> [String: Any] { guard let item = value[key] as? [String: Any] else { throw Failure.invalidConfiguration }; return item }
    private static func number(_ value: [String: Any], _ key: String) throws -> Int64 { guard let item = value[key] as? Int64 else { throw Failure.invalidConfiguration }; return item }
    private static func matches(_ value: String, _ expression: String) -> Bool { value.range(of: "^(?:" + expression + ")$", options: .regularExpression) != nil }

    /// Structural validation preserves integer tokens and rejects duplicate keys before Foundation coercions.
    private enum DevJSON {
        static func read(_ data: Data) throws -> [String: Any] {
            guard data.count <= 512 * 1024, String(data: data, encoding: .utf8) != nil else { throw Failure.invalidConfiguration }
            var parser = Parser(bytes: Array(data)); let value = try parser.value(0); parser.space()
            guard parser.position == parser.bytes.count, let object = value as? [String: Any] else { throw Failure.invalidConfiguration }
            return object
        }
        private struct Parser {
            let bytes: [UInt8]; var position = 0
            var current: UInt8? { position < bytes.count ? bytes[position] : nil }
            mutating func space() { while let byte = current, [9, 10, 13, 32].contains(byte) { position += 1 } }
            mutating func take(_ byte: UInt8) throws { guard current == byte else { throw Failure.invalidConfiguration }; position += 1 }
            mutating func value(_ depth: Int) throws -> Any {
                guard depth <= 32 else { throw Failure.invalidConfiguration }; space()
                switch current {
                case 123:
                    position += 1; space(); var object: [String: Any] = [:]
                    if current != 125 {
                        while true {
                            let key = try text(); guard object[key] == nil else { throw Failure.invalidConfiguration }
                            space(); try take(58); object[key] = try value(depth + 1); space()
                            if current != 44 { break }; position += 1; space()
                        }
                    }
                    try take(125); return object
                case 91:
                    position += 1; space(); var list: [Any] = []
                    if current != 93 { while true { list.append(try value(depth + 1)); space(); if current != 44 { break }; position += 1 } }
                    try take(93); return list
                case 34: return try text()
                case 116: for byte in "true".utf8 { try take(byte) }; return true
                case 102: for byte in "false".utf8 { try take(byte) }; return false
                case 110: for byte in "null".utf8 { try take(byte) }; return NSNull()
                default:
                    let begin = position
                    while let byte = current, ![9, 10, 13, 32, 44, 93, 125].contains(byte) { position += 1 }
                    let raw = String(decoding: bytes[begin..<position], as: UTF8.self)
                    guard raw.range(of: "^-?(0|[1-9][0-9]*)$", options: .regularExpression) != nil, let number = Int64(raw) else { throw Failure.invalidConfiguration }
                    return number
                }
            }
            mutating func text() throws -> String {
                let begin = position; try take(34)
                while let byte = current {
                    position += 1; guard byte >= 32 else { throw Failure.invalidConfiguration }
                    if byte == 34 { return try JSONDecoder().decode(String.self, from: Data(bytes[begin..<position])) }
                    if byte == 92 {
                        guard let escape = current, [34, 92, 47, 98, 102, 110, 114, 116, 117].contains(escape) else { throw Failure.invalidConfiguration }
                        position += 1
                        if escape == 117 { for _ in 0..<4 { guard let digit = current, (48...57).contains(digit) || (65...70).contains(digit) || (97...102).contains(digit) else { throw Failure.invalidConfiguration }; position += 1 } }
                    }
                }
                throw Failure.invalidConfiguration
            }
        }
    }
}
#endif
