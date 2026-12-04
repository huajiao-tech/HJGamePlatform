import XCTest
import CryptoKit
@testable import HJGameCore

final class DeliveryEngineTests: XCTestCase {
    private final class Provider: NSObject, HJCatalogProvider {
        var bytes = Data(), error: Error?, calls = 0
        func loadCatalog(_ url: URL, maximumBytes: Int) throws -> Data { calls += 1; if let error = error { throw error }; return bytes }
    }
    private final class Transport: NSObject, HJCancelableGamePackageTransport {
        var bytes = Data(), calls = 0, failure: Error?, corrupt = false, invalidProgress = false
        var blocked: (() -> Void)?, late: ((Int64, Int64) -> Void)?
        func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void) throws {
            try downloadPackage(url, expectedBytes: expectedBytes, target: target, progress: progress, cancellation: HJCancellationSignal(OperationToken()))
        }
        func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL, progress: @escaping (Int64, Int64) -> Void, cancellation: HJCancellationSignal) throws {
            calls += 1; late = progress; blocked?(); try cancellation.throwIfCancelled()
            if let failure = failure { throw failure }
            if invalidProgress { progress(-1, expectedBytes); try cancellation.throwIfCancelled() }
            let data = corrupt ? Data(repeating: 0, count: bytes.count) : bytes
            try data.write(to: target, options: [.withoutOverwriting]); progress(Int64(data.count), expectedBytes)
        }
    }
    private var disk: ContentDisk!, key: P256.Signing.PrivateKey!, provider: Provider!, transport: Transport!, engine: DeliveryEngine!
    override func setUpWithError() throws {
        disk = try ContentDisk(FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("hjgame-delivery-\(UUID().uuidString)"))
        guard let keyPath = ProcessInfo.processInfo.environment["CONTENT_KEY_FILE"] else {
            throw XCTSkip("Configure a local USB development signing key")
        }
        let source = URL(fileURLWithPath: keyPath)
        key = try P256.Signing.PrivateKey(pemRepresentation: String(contentsOf: source)); provider = Provider(); transport = Transport()
        let config = HJGameConfig(cacheQuotaBytes: 256 * 1024 * 1024,
            catalogProvider: provider, packageTransport: transport, telemetrySink: nil)
        let catalogs = CatalogRepository(disk: disk, keys: config.trustedCatalogKeys, channel: "test")
        engine = DeliveryEngine(config: config, catalogs: catalogs, packages: PackageStore(disk: disk, catalogs: catalogs))
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: disk.root) }
    private func prepare(_ token: OperationToken = OperationToken(), state: @escaping PackageStore.State = { _, _, _ in }) throws -> DeliveryEngine.Prepared {
        try engine.prepare(HJGameRequest(gameID: "probe", launchID: "entry", contentSource: HJResolvedContent(catalogURL: URL(string: "https://example.test/catalog")!, catalogChannel: "test")), token: token, state: state)
    }
    private func catalog(_ revision: Int = 30, version: String = "1.0.0", status: String = "active", required: [[String: Any]] = [],
                         engineID: String = "engine", missing: Bool = false, runtimeAPI: Int = 1, platform: String = "ios", signingKey: P256.Signing.PrivateKey? = nil, schema: Int = 3, minimum: Any? = nil) throws {
        let files = [PackageZIPTests.Spec(name: "bundle/cc.config.json", data: Data("{}".utf8)), PackageZIPTests.Spec(name: "bundle/index.js", data: Data("export {};".utf8))]
        var manifest: [String: Any] = ["schemaVersion": schema, "gameId": "probe", "version": version, "platform": platform, "engineBuildId": engineID, "runtimeApiVersion": runtimeAPI,
            "bundleName": "probe", "entryScene": "Main", "requiredCapabilities": required, "files": files.map { ["path": $0.name, "size": $0.data.count, "sha256": ContentDisk.sha($0.data)] }]
        if schema == 4 { manifest.removeValue(forKey: "engineBuildId"); manifest.removeValue(forKey: "requiredCapabilities") }
        if let minimum = minimum { manifest["minSdkVersion"] = minimum }
        let zip = try PackageZIPTests.makeArchive([.init(name: "manifest.json", data: JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys]))] + files)
        let artifact: (String) -> [String: Any] = { ["platform": $0, "engineBuildId": engineID, "packageUrl": "https://example.test/\(version).zip", "archiveSize": zip.count, "archiveSha256": ContentDisk.sha(zip)] }
        let game: [String: Any] = ["gameId": "probe", "version": version, "status": status, "entryBundle": "probe", "entryScene": "Main", "requiredCapabilities": required, "artifacts": ["ios": artifact("ios"), "android": artifact("android")]]
        let payload = try JSONSerialization.data(withJSONObject: ["catalogChannel": "test", "catalogRevision": revision, "runtimeApiVersion": 1, "games": missing ? [] : [game]], options: [.sortedKeys])
        provider.bytes = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "algorithm": "ECDSA_P256_SHA256", "keyId": EmbeddedCatalogTrust.keyID, "payloadBase64": payload.base64EncodedString(),
            "signatureBase64": (signingKey ?? key).signature(for: payload).derRepresentation.base64EncodedString()])
        transport.bytes = zip
    }
    private func knownGood() throws {
        try catalog(); let result = try prepare(); try engine.markReady(result.installed, token: OperationToken()); result.installed.close(); transport.calls = 0
    }
    private func reject(_ code: HJGameErrorCode, token: OperationToken = OperationToken(), file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertThrowsError(try prepare(token), file: file, line: line) { XCTAssertEqual(($0 as? GameError)?.code, code, file: file, line: line) }
        XCTAssertEqual(transport.calls, 0, "Admission failure must not download or start LKG", file: file, line: line)
    }
    func testUntrustedCatalogCannotUseLKG() throws {
        try knownGood()
        try catalog(31, signingKey: P256.Signing.PrivateKey()); reject(.catalogSignature)
        provider.bytes = Data("{}".utf8); reject(.catalogFormat)
        try catalog(29); reject(.catalogDowngrade)
        try catalog(30, version: "1.0.1"); reject(.catalogFormat)
    }
    func testTrustedAdmissionFailuresCannotUseLKGOrDownload() throws {
        try knownGood()
        try catalog(31, status: "disabled"); reject(.gameDisabled)
        try catalog(32, missing: true); reject(.gameNotFound)

    }
    func testServerSelectedContentDoesNotRequireHostCapabilityRegistration() throws {
        try catalog(33, required: [["id": "game.new", "apiVersion": 42]], engineID: "server-selected-engine")
        let prepared = try prepare()
        XCTAssertEqual(prepared.installed.manifest.capabilities["game.new"], 42)
        XCTAssertEqual(prepared.installed.manifest.engineBuildID, "server-selected-engine")
        XCTAssertEqual(transport.calls, 1)
        prepared.installed.close()
    }
    func testNetworkCatalogFallbackUsesOnlyHighestTrustedCatalog() throws {
        try knownGood(); provider.error = GameError(.catalogNetwork, "offline", retryable: true)
        let cached = try prepare(); XCTAssertEqual(cached.installed.manifest.version, "1.0.0"); XCTAssertNil(cached.originalFailure); cached.installed.close()
        provider.error = nil; try catalog(31, status: "disabled"); reject(.gameDisabled)
        provider.error = GameError(.catalogNetwork, "offline", retryable: true); reject(.gameDisabled)
    }
    func testTrustedNewPackageFailuresFallBackOnlyToIntactLKG() throws {
        try knownGood(); try catalog(31, version: "1.0.1"); transport.failure = GameError(.network, "offline", retryable: true)
        let offline = try prepare(); XCTAssertEqual(offline.installed.manifest.version, "1.0.0"); XCTAssertEqual(offline.originalFailure?.code, .network); offline.installed.close()
        transport.failure = nil; transport.corrupt = true
        let corrupt = try prepare(); XCTAssertEqual(corrupt.installed.manifest.version, "1.0.0"); XCTAssertEqual(corrupt.originalFailure?.code, .archiveHash)
        let old = corrupt.installed.content.appendingPathComponent("bundle/index.js"); corrupt.installed.close(); try Data("tampered".utf8).write(to: old)
        XCTAssertThrowsError(try prepare()) { XCTAssertEqual(($0 as? GameError)?.code, .archiveHash) }
    }
    func testInvalidProviderProgressDoesNotCancelFallbackOrLeakLateCallbacks() throws {
        try knownGood(); try catalog(31, version: "1.0.1"); transport.invalidProgress = true
        let token = OperationToken(); var calls = 0
        let fallback = try prepare(token) { _, _, _ in calls += 1 }; defer { fallback.installed.close() }
        XCTAssertFalse(token.isCancelled); XCTAssertEqual(fallback.installed.manifest.version, "1.0.0")
        let before = calls; transport.late?(5, 10); XCTAssertEqual(calls, before)
    }
    func testCancelDuringBlockedLegacyWorkNeverFallsBack() throws {
        try knownGood(); try catalog(31, version: "1.0.1")
        let entered = expectation(description: "transport entered"), finished = expectation(description: "work exited"), gate = DispatchSemaphore(value: 0)
        let token = OperationToken(); transport.blocked = { entered.fulfill(); gate.wait() }
        DispatchQueue.global().async {
            defer { finished.fulfill() }
            do { let result = try self.prepare(token); result.installed.close(); XCTFail("Cancelled work returned a package") }
            catch { XCTAssertEqual((error as? GameError)?.code, .cancelled) }
        }
        wait(for: [entered], timeout: 3); token.cancel(); gate.signal(); wait(for: [finished], timeout: 3)
        XCTAssertTrue(try disk.children(disk.root.appendingPathComponent("staging")).isEmpty)
    }
    func testFirstInstallOfflineHasNoFallbackAndCancelledEntryHasNoIO() throws {
        provider.error = GameError(.catalogNetwork, "offline", retryable: true); reject(.catalogNetwork)
        provider.error = nil; try catalog(); let token = OperationToken(); token.cancel(); reject(.cancelled, token: token)
    }
    private func prepareDirect(_ authorized: Data? = nil, game: String = "probe", token: OperationToken = OperationToken(), state: @escaping PackageStore.State = { _, _, _ in }) throws -> DeliveryEngine.Prepared {
        let bytes = authorized ?? transport.bytes
        let source = try HJResolvedContent(resourceURL: URL(string: "https://example.test/direct.zip")!, size: Int64(bytes.count), sha256: ContentDisk.sha(bytes), platform: "ios")
        return try engine.prepare(HJGameRequest(gameID: game, launchID: "entry", contentSource: source), token: token, state: state)
    }
    func testDirectResourceUsesHashBoundManifestAndAuthorizedCacheWithoutCatalog() throws {
        try catalog(version: "1.3.12") // Fixture ZIP creation only; direct loading never reads/signs a catalog.
        provider.error = GameError(.catalogNetwork, "must never fetch")
        let directConfig = HJGameConfig(cacheQuotaBytes: 256 * 1024 * 1024, catalogProvider: provider, packageTransport: transport, telemetrySink: nil)
        engine = DeliveryEngine(config: directConfig, catalogs: nil, packages: PackageStore(disk: disk, catalogs: nil))
        let selected = try prepareDirect(); defer { selected.installed.close() }
        XCTAssertTrue(selected.installed.selection.direct)
        XCTAssertEqual(selected.installed.manifest.version, "1.3.12")
        XCTAssertEqual(selected.installed.manifest.scene, "Main")
        try engine.markReady(selected.installed, token: OperationToken())
        let cached = try prepareDirect(); cached.installed.close()
        XCTAssertEqual(transport.calls, 1); XCTAssertEqual(provider.calls, 0)
        XCTAssertThrowsError(try engine.fallback("probe", token: OperationToken(), original: GameError(.runtimeStart,"failed"), failedHash: "x"))
    }
    func testDirectResourceCannotRunOtherCachedHashAndStillChecksIdentity() throws {
        try knownGood(); try catalog(31, version: "1.0.1")
        let authorized = transport.bytes
        transport.corrupt = true
        XCTAssertThrowsError(try prepareDirect(authorized)) { XCTAssertEqual(($0 as? GameError)?.code, .archiveHash) }
        transport.corrupt = false
        XCTAssertThrowsError(try prepareDirect(game: "other")) { XCTAssertEqual(($0 as? GameError)?.code, .packageIntegrity) }
        XCTAssertEqual(provider.calls, 1) // Only knownGood's legacy path read a catalog.
    }
    func testDirectResourceCancelDuringProgressReleasesStaging() throws {
        try catalog(); let token = OperationToken()
        XCTAssertThrowsError(try prepareDirect(token: token) { state,_,_ in if state == .downloading { token.cancel() } }) {
            XCTAssertEqual(($0 as? GameError)?.code, .cancelled)
        }
        XCTAssertEqual(provider.calls, 0); XCTAssertEqual(transport.calls, 0)
        XCTAssertTrue(try disk.children(disk.root.appendingPathComponent("staging")).isEmpty)
    }

    func testBothManifestFormatsAndOptionalMinimumUseTheSameCachePipeline() throws {
        for schema in [3, 4] { for minimum: String? in [nil, "0.4.0", "0.4.1"] {
            try catalog(schema: schema, minimum: minimum)
            let before = transport.calls
            let first = try prepareDirect()
            XCTAssertEqual(first.installed.manifest.schemaVersion, schema)
            XCTAssertEqual(first.installed.manifest.minSdkVersion, minimum)
            let directory = first.installed.directory; first.installed.close()
            let cached = try prepareDirect()
            XCTAssertEqual(cached.installed.directory.path, directory.path); cached.installed.close()
            XCTAssertEqual(transport.calls, before + 1)
        } }
    }
    func testInsufficientSDKDoesNotFallBackToOlderKnownGoodPackage() throws {
        try knownGood()
        try catalog(31, version: "1.0.1", schema: 4, minimum: "999.999.999")
        XCTAssertThrowsError(try prepare()) { XCTAssertEqual(($0 as? GameError)?.code, .incompatibleRuntime) }
        XCTAssertEqual(transport.calls, 1)
    }
    func testPackageRuntimeAPIIsNotAnIndependentCapabilityGate() throws {
        try catalog(runtimeAPI: 2)
        let prepared = try prepareDirect()
        prepared.installed.close()
        XCTAssertEqual(provider.calls, 0)
    }

    func testDirectHashStillRequiresPlatformAndSafeZIP() throws {
        try catalog(platform: "android")
        XCTAssertThrowsError(try prepareDirect()) { XCTAssertEqual(($0 as? GameError)?.code, .packageIntegrity) }
        transport.bytes = try PackageZIPTests.makeArchive([.init(name: "../escape", data: Data([1]))])
        XCTAssertThrowsError(try prepareDirect()) { XCTAssertEqual(($0 as? GameError)?.code, .packageFormat) }
        XCTAssertEqual(provider.calls, 0)
    }

}
