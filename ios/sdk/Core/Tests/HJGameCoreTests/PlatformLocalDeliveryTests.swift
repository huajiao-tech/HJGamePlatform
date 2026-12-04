import XCTest
import CryptoKit
@testable import HJGameCore

final class PlatformLocalDeliveryTests: XCTestCase {
    private final class Remote: NSObject, HJGamePackageTransport {
        var bytes = Data(), calls = 0
        func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void) throws {
            calls += 1; try bytes.write(to: target, options: [.withoutOverwriting]); progress(Int64(bytes.count), expectedBytes)
        }
    }
    private var root: URL!, usb: URL!, key: P256.Signing.PrivateKey!, remote: Remote!
    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("gp-usb-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        usb = root.appendingPathComponent("Application Support"); remote = Remote()
        guard let keyPath = ProcessInfo.processInfo.environment["CONTENT_KEY_FILE"] else {
            throw XCTSkip("Configure a local USB development signing key")
        }
        let source = URL(fileURLWithPath: keyPath)
        key = try P256.Signing.PrivateKey(pemRepresentation: String(contentsOf: source))
        PlatformLocalDelivery.enable(root: usb)
        usb = usb.appendingPathComponent("usb")
        try FileManager.default.createDirectory(at: usb, withIntermediateDirectories: true)
        try Data("{\"mode\":\"usb\"}".utf8).write(to: usb.appendingPathComponent("mode.json"))
    }
    override func tearDownWithError() throws { PlatformLocalDelivery.resetForTest(); try FileManager.default.removeItem(at: root) }
    private func folder(_ game: String) -> URL { usb.appendingPathComponent("games/\(game)") }
    private func zip(_ game: String = "probe", version: String = "1.0.0", minimum: String? = nil) throws -> Data {
        let files = [PackageZIPTests.Spec(name: "bundle/cc.config.json", data: Data("{}".utf8)), PackageZIPTests.Spec(name: "bundle/index.js", data: Data("export {};".utf8))]
        var manifest: [String: Any] = ["schemaVersion": 3, "gameId": game, "version": version, "platform": "ios", "engineBuildId": "legacy-engine", "runtimeApiVersion": 1,
                                     "bundleName": game, "entryScene": "Main", "requiredCapabilities": [],
                                     "files": files.map { ["path": $0.name, "size": $0.data.count, "sha256": ContentDisk.sha($0.data)] }]
        if let minimum = minimum {
            manifest["schemaVersion"] = 4; manifest["minSdkVersion"] = minimum
            manifest.removeValue(forKey: "platform"); manifest.removeValue(forKey: "engineBuildId"); manifest.removeValue(forKey: "requiredCapabilities")
        }
        return try PackageZIPTests.makeArchive([.init(name: "manifest.json", data: JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys]))] + files)
    }
    private func stage(_ game: String, bytes: Data, revision: Int = 1, version: String = "1.0.0", signingKey: P256.Signing.PrivateKey? = nil) throws {
        let directory = folder(game), incoming = directory.appendingPathComponent("incoming")
        try FileManager.default.createDirectory(at: incoming, withIntermediateDirectories: true)
        let sha = ContentDisk.sha(bytes)
        try bytes.write(to: incoming.appendingPathComponent("\(revision)-\(sha).zip"))
        let payload = try JSONSerialization.data(withJSONObject: ["schemaVersion": 2, "mode": "hjgame-usb", "workspaceId": String(repeating: "a", count: 32),
            "revision": revision, "gameId": game, "version": version, "platform": "ios", "archiveSize": bytes.count, "archiveSha256": sha], options: [.sortedKeys])
        let envelope = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "algorithm": "ECDSA_P256_SHA256", "keyId": EmbeddedCatalogTrust.keyID,
            "payloadBase64": payload.base64EncodedString(), "signatureBase64": (signingKey ?? key).signature(for: payload).derRepresentation.base64EncodedString()], options: [.sortedKeys])
        try envelope.write(to: directory.appendingPathComponent("pending.json"), options: [.atomic])
    }
    private func prepare(_ game: String = "probe", token: OperationToken = OperationToken()) throws -> DeliveryEngine.Prepared {
        let config = HJGameConfig(cacheQuotaBytes: 256 * 1024 * 1024, catalogProvider: nil, packageTransport: remote, telemetrySink: nil)
        let disk = try ContentDisk(root.appendingPathComponent("cache"))
        let engine = DeliveryEngine(config: config, catalogs: nil, packages: PackageStore(disk: disk, catalogs: nil))
        let bytes = remote.bytes.isEmpty ? try zip(game) : remote.bytes
        let request = try HJGameRequest(gameID: game, launchID: "usb-test", contentSource: HJResolvedContent(resourceURL: URL(string: "https://example.test/\(game).zip")!,
            size: Int64(bytes.count), sha256: ContentDisk.sha(bytes), platform: "ios"))
        return try engine.prepare(request, token: token) { _, _, _ in }
    }
    func testMultipleGamesAndCacheReopenUseIndependentFixedPaths() throws {
        let a = try zip(), b = try zip("gomoku", minimum: "0.4.1")
        try stage("probe", bytes: a); try stage("gomoku", bytes: b)
        let first = try prepare(); XCTAssertEqual(first.source, "usb"); first.installed.close()
        let second = try prepare("gomoku"); XCTAssertEqual(second.installed.manifest.gameID, "gomoku"); second.installed.close()
        let again = try prepare(); XCTAssertTrue(again.cacheHit); XCTAssertEqual(again.source, "usb"); again.installed.close()
        XCTAssertEqual(try Data(contentsOf: folder("probe").appendingPathComponent("game.zip")), a)
        XCTAssertEqual(try Data(contentsOf: folder("gomoku").appendingPathComponent("game.zip")), b)
        XCTAssertEqual(remote.calls, 0)
    }
    func testUpdateBPreservesAnInstalledALease() throws {
        try stage("probe", bytes: zip()); let a = try prepare()
        try stage("gomoku", bytes: zip("gomoku")); let b = try prepare("gomoku"); b.installed.close()
        try stage("gomoku", bytes: zip("gomoku", version: "1.0.1", minimum: "0.4.1"), revision: 2, version: "1.0.1")
        let next = try prepare("gomoku"); XCTAssertEqual(next.installed.manifest.version, "1.0.1"); next.installed.close()
        XCTAssertEqual(a.installed.manifest.version, "1.0.0"); XCTAssertTrue(FileManager.default.fileExists(atPath: a.installed.content.path)); a.installed.close()
    }
    func testMissingThenPushedGameDoesNotRequireRestart() throws {
        remote.bytes = try zip()
        let network = try prepare(); XCTAssertEqual(network.source, "network"); XCTAssertTrue(network.usbMiss); network.installed.close()
        try stage("probe", bytes: remote.bytes)
        let local = try prepare(); XCTAssertEqual(local.source, "usb"); XCTAssertFalse(local.cacheHit); local.installed.close()
        XCTAssertEqual(remote.calls, 1)
    }
    func testCorruptionAndWrongSigningKeyDoNotFallBackOrReplaceCurrent() throws {
        let original = try zip(); try stage("probe", bytes: original); let first = try prepare(); first.installed.close()
        let bytes = try zip(version: "1.0.1"); try stage("probe", bytes: bytes, revision: 2, version: "1.0.1")
        try Data(repeating: 0, count: bytes.count).write(to: folder("probe").appendingPathComponent("incoming/2-\(ContentDisk.sha(bytes)).zip"))
        XCTAssertThrowsError(try prepare())
        XCTAssertEqual(try Data(contentsOf: folder("probe").appendingPathComponent("game.zip")), original)
        try stage("probe", bytes: bytes, revision: 2, version: "1.0.1", signingKey: P256.Signing.PrivateKey())
        XCTAssertThrowsError(try prepare()); XCTAssertEqual(remote.calls, 0)
    }
    func testInsufficientSDKCannotCommitPending() throws {
        let original = try zip(); try stage("probe", bytes: original); let first = try prepare(); first.installed.close()
        try stage("probe", bytes: zip(version: "1.0.1", minimum: "0.4.2"), revision: 2, version: "1.0.1")
        XCTAssertThrowsError(try prepare()) { XCTAssertEqual(($0 as? GameError)?.code, .incompatibleRuntime) }
        XCTAssertEqual(try Data(contentsOf: folder("probe").appendingPathComponent("game.zip")), original)
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder("probe").appendingPathComponent("pending.json").path))
    }
    func testCrashAfterZipRenameRecoversThePendingReceipt() throws {
        let bytes = try zip(minimum: "0.4.1"); try stage("probe", bytes: bytes)
        try FileManager.default.moveItem(at: folder("probe").appendingPathComponent("incoming/1-\(ContentDisk.sha(bytes)).zip"), to: folder("probe").appendingPathComponent("game.zip"))
        let result = try prepare(); result.installed.close()
        XCTAssertTrue(FileManager.default.fileExists(atPath: folder("probe").appendingPathComponent("current.json").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder("probe").appendingPathComponent("pending.json").path))
    }
    func testRollbackAndCancellationLeaveOtherGamesUntouched() throws {
        let bytes = try zip(); try stage("probe", bytes: bytes, revision: 2); let first = try prepare(); first.installed.close()
        try stage("probe", bytes: zip(version: "1.0.1"), revision: 1, version: "1.0.1")
        XCTAssertThrowsError(try prepare())
        try stage("gomoku", bytes: zip("gomoku"))
        let token = OperationToken(); token.cancel()
        XCTAssertThrowsError(try prepare("gomoku", token: token)) { XCTAssertEqual(($0 as? GameError)?.code, .cancelled) }
        XCTAssertEqual(try Data(contentsOf: folder("probe").appendingPathComponent("game.zip")), bytes)
        XCTAssertEqual(remote.calls, 0)
    }
    func testDisabledProcessDoesNotReadAnInvalidLocalPackage() throws {
        try stage("probe", bytes: zip(), signingKey: P256.Signing.PrivateKey())
        PlatformLocalDelivery.resetForTest(); remote.bytes = try zip()
        let result = try prepare(); XCTAssertEqual(result.source, "network"); XCTAssertFalse(result.usbMiss); result.installed.close()
        XCTAssertEqual(remote.calls, 1)
    }
    func testDefaultAndExplicitNetworkIgnoreInvalidLocalReceipt() throws {
        try stage("probe", bytes: zip(), signingKey: P256.Signing.PrivateKey()); remote.bytes = try zip()
        try FileManager.default.removeItem(at: usb.appendingPathComponent("mode.json"))
        let first = try prepare(); XCTAssertEqual(first.source, "network"); XCTAssertFalse(first.usbMiss); first.installed.close()
        try Data("{\"mode\":\"network\"}".utf8).write(to: usb.appendingPathComponent("mode.json"))
        let again = try prepare(); XCTAssertEqual(again.source, "network"); XCTAssertTrue(again.cacheHit); again.installed.close()
    }
    func testInvalidModeDoesNotDownload() throws {
        try Data("{\"mode\":true}".utf8).write(to: usb.appendingPathComponent("mode.json"))
        XCTAssertThrowsError(try prepare()); XCTAssertEqual(remote.calls, 0)
    }
    func testCleanupDisablesWhileBusyAndPreservesNetworkCache() throws {
        try stage("probe", bytes: zip()); let active = try prepare()
        let support = usb.deletingLastPathComponent(), documents = root.appendingPathComponent("Documents")
        let marker = support.appendingPathComponent("hjgame-runtime/network-marker")
        try FileManager.default.createDirectory(at: marker.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("keep".utf8).write(to: marker)
        let legacy = documents.appendingPathComponent("hjgame-dev/usb/cache")
        try FileManager.default.createDirectory(at: legacy, withIntermediateDirectories: true)
        XCTAssertEqual(PlatformLocalDelivery.clear(support, legacyDocuments: documents, busy: true).status, "busy")
        XCTAssertFalse(try PlatformLocalDelivery.usbMode()); XCTAssertTrue(FileManager.default.fileExists(atPath: active.installed.content.path))
        active.installed.close()
        XCTAssertEqual(PlatformLocalDelivery.clear(support, legacyDocuments: documents, busy: false).status, "cleared")
        XCTAssertFalse(FileManager.default.fileExists(atPath: usb.path)); XCTAssertTrue(FileManager.default.fileExists(atPath: marker.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: legacy.path))
        XCTAssertEqual(PlatformLocalDelivery.clear(support, legacyDocuments: documents, busy: false).status, "cleared")
        XCTAssertFalse(FileManager.default.fileExists(atPath: usb.path))
    }
}
