import XCTest
import CryptoKit
@testable import HJGameCore

final class PackageStoreTests: XCTestCase {
    private var disk: ContentDisk!, catalogs: CatalogRepository!, key: P256.Signing.PrivateKey!
    override func setUpWithError() throws {
        disk = try ContentDisk(FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("hjgame-store-unit-\(UUID().uuidString)"))
        key = P256.Signing.PrivateKey(); catalogs = CatalogRepository(disk: disk, keys: ["unit": key.publicKey.derRepresentation])
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: disk.root) }
    private func fixture(_ revision: Int = 20, version: String = "1.0.0", channel: String? = nil, repository: CatalogRepository? = nil) throws -> (CatalogPolicy.Selection, Data) {
        let files = [PackageZIPTests.Spec(name: "bundle/cc.config.json", data: Data("{}".utf8)),
                     PackageZIPTests.Spec(name: "bundle/index.js", data: Data("export const game = 1;".utf8))]
        let manifest: [String: Any] = ["schemaVersion": 3, "gameId": "probe", "version": version, "platform": "ios", "engineBuildId": "test-engine", "runtimeApiVersion": 1,
                                      "bundleName": "probe", "entryScene": "Main", "requiredCapabilities": [],
                                      "files": files.map { ["path": $0.name, "size": $0.data.count, "sha256": ContentDisk.sha($0.data)] }]
        let zip = try PackageZIPTests.makeArchive([.init(name: "manifest.json", data: JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys]))] + files)
        var artifact: [String: Any] = ["platform": "ios", "engineBuildId": "test-engine", "packageUrl": "https://example.test/\(version).zip", "archiveSize": zip.count, "archiveSha256": ContentDisk.sha(zip)]
        let ios = artifact; artifact["platform"] = "android"
        let game: [String: Any] = ["gameId": "probe", "version": version, "status": "active", "entryBundle": "probe", "entryScene": "Main", "requiredCapabilities": [], "artifacts": ["ios": ios, "android": artifact]]
        var fields: [String: Any] = ["catalogRevision": revision, "runtimeApiVersion": 1, "games": [game]]
        if let channel = channel { fields["catalogChannel"] = channel }
        let payload = try JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])
        let envelope = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "algorithm": "ECDSA_P256_SHA256", "keyId": "unit",
            "payloadBase64": payload.base64EncodedString(), "signatureBase64": key.signature(for: payload).derRepresentation.base64EncodedString()])
        let verified = try (repository ?? catalogs).obtain(token: OperationToken()) { envelope }
        return (try CatalogPolicy.select(verified, gameID: "probe"), zip)
    }
    func testChannelLKGIsolationAllowsOnlySharedVerifiedArchiveBytes() throws {
        let keys = ["unit": key.publicKey.derRepresentation]
        let a = CatalogRepository(disk: disk, keys: keys, channel: "runtime-a")
        let secondKey = P256.Signing.PrivateKey()
        let b = CatalogRepository(disk: disk, keys: ["unit": secondKey.publicKey.derRepresentation], channel: "runtime-b")
        let storeA = PackageStore(disk: disk, catalogs: a), storeB = PackageStore(disk: disk, catalogs: b)
        let first = try fixture(23, channel: "runtime-a", repository: a)
        let installed = try prepare(first, store: storeA)
        try storeA.markReady(installed, token: OperationToken()); installed.close()
        XCTAssertNil(try storeB.lastKnownGood("probe", token: OperationToken()))
        key = secondKey
        let second = try fixture(24, channel: "runtime-b", repository: b)
        XCTAssertEqual(first.1, second.1)
        let shared = try storeB.prepare(second.0, token: OperationToken(), transport: { _, _, _, _, _ in XCTFail("Verified archive downloaded twice") }, state: { _, _, _ in })
        try storeB.markReady(shared, token: OperationToken()); shared.close()
        let lkgA = try XCTUnwrap(storeA.lastKnownGood("probe", token: OperationToken()))
        let lkgB = try XCTUnwrap(storeB.lastKnownGood("probe", token: OperationToken()))
        defer { lkgA.close(); lkgB.close() }
        XCTAssertEqual(try ContentCatalog(lkgA.selection.verified.fields).revision, 23)
        XCTAssertEqual(try ContentCatalog(lkgB.selection.verified.fields).revision, 24)
        let pointerA = disk.root.appendingPathComponent("lkg").appendingPathComponent(a.lkgName("probe"))
        let pointerB = disk.root.appendingPathComponent("lkg").appendingPathComponent(b.lkgName("probe"))
        try Data(contentsOf: pointerA).write(to: pointerB)
        XCTAssertThrowsError(try storeB.lastKnownGood("probe", token: OperationToken())) {
            XCTAssertEqual(($0 as? GameError)?.code, .catalogSignature) // A's independent key is not B's trust authority.
        }
    }
    private func transport(_ bytes: Data) -> PackageStore.Transport {
        { _, count, destination, token, progress in
            try token.check()
            let file = try self.disk.newHandle(destination); defer { try? file.close() }
            try file.write(contentsOf: bytes); try file.synchronize(); try progress(Int64(bytes.count), count)
        }
    }
    @discardableResult private func prepare(_ fixture: (CatalogPolicy.Selection, Data), store: PackageStore? = nil, token: OperationToken = OperationToken(), state: @escaping PackageStore.State = { _, _, _ in }) throws -> PackageStore.Installed {
        try (store ?? PackageStore(disk: disk, catalogs: catalogs)).prepare(fixture.0, token: token, transport: transport(fixture.1), state: state)
    }
    func testInstallReopenAndKnownGoodAfterActualReady() throws {
        let fixture = try fixture(), store = PackageStore(disk: disk, catalogs: catalogs)
        var states: [HJContentState] = []
        let installed = try prepare(fixture, store: store) { state, _, _ in states.append(state) }
        XCTAssertEqual(states, [.downloading, .downloading, .verifying, .installing])
        XCTAssertNil(try store.lastKnownGood("probe", token: OperationToken()))
        try store.markReady(installed, token: OperationToken()); installed.close()
        let reopened = try store.prepare(fixture.0, token: OperationToken(), transport: { _, _, _, _, _ in XCTFail("Unexpected download") }, state: { _, _, _ in })
        XCTAssertEqual(reopened.manifest.version, "1.0.0"); reopened.close()
        let lkg = try XCTUnwrap(store.lastKnownGood("probe", token: OperationToken()))
        XCTAssertEqual(lkg.selection.artifact.sha256, fixture.0.artifact.sha256); lkg.close()
        XCTAssertTrue(try disk.children(disk.root.appendingPathComponent("staging")).isEmpty)
    }
    func testCancellationAtEveryCallbackCannotPublish() throws {
        let fixture = try fixture(), store = PackageStore(disk: disk, catalogs: catalogs)
        for phase: HJContentState in [.downloading, .verifying, .installing] {
            let token = OperationToken()
            XCTAssertThrowsError(try prepare(fixture, store: store, token: token) { state, _, _ in if state == phase { token.cancel() } }) {
                XCTAssertEqual(($0 as? GameError)?.code, .cancelled)
            }
            XCTAssertTrue(try disk.children(disk.root.appendingPathComponent("staging")).isEmpty)
            XCTAssertTrue(try disk.children(disk.root.appendingPathComponent("packages")).isEmpty)
        }
    }
    func testUnreadyInstallAndDeadStagingAreRecovered() throws {
        let fixture = try fixture(), installed = try prepare(fixture)
        let directory = installed.directory; installed.close()
        try FileManager.default.removeItem(at: directory.appendingPathComponent("ready"))
        let staging = disk.root.appendingPathComponent("staging/dead-operation")
        try disk.directory(staging); try disk.atomic(staging.appendingPathComponent("partial.zip"), bytes: Data([1]), token: OperationToken())
        let reopened = try prepare(fixture); defer { reopened.close() }
        XCTAssertTrue(try disk.exists(reopened.directory.appendingPathComponent("ready")))
        XCTAssertFalse(try disk.exists(staging))
        XCTAssertEqual(try ContentCatalog(XCTUnwrap(catalogs.highest(OperationToken())).fields).revision, 20)
    }
    func testRunningPackageCannotBeReplacedAfterTamper() throws {
        let fixture = try fixture(), installed = try prepare(fixture)
        try Data("tampered".utf8).write(to: installed.content.appendingPathComponent("bundle/index.js"))
        XCTAssertThrowsError(try prepare(fixture)) { XCTAssertEqual(($0 as? GameError)?.code, .packageIntegrity) }
        XCTAssertTrue(try disk.exists(installed.directory))
        installed.close()
        let repaired = try prepare(fixture); defer { repaired.close() }
        XCTAssertEqual(try Data(contentsOf: repaired.content.appendingPathComponent("bundle/index.js")), Data("export const game = 1;".utf8))
    }
    func testInsufficientStorageDoesNotStartDownload() throws {
        let fixture = try fixture(), store = PackageStore(disk: disk, catalogs: catalogs, available: { 0 })
        XCTAssertThrowsError(try store.prepare(fixture.0, token: OperationToken(), transport: { _, _, _, _, _ in XCTFail("Disk check must precede network") }, state: { _, _, _ in })) {
            XCTAssertEqual(($0 as? GameError)?.code, .storage)
        }
    }
    func testLiveReservationCountsAgainstQuotaAndCannotBeRecovered() throws {
        let fixture = try fixture(), store = PackageStore(disk: disk, catalogs: catalogs, quota: 100 * 1024 * 1024)
        let installed = try store.prepare(fixture.0, token: OperationToken(), transport: { url, size, destination, token, progress in
            XCTAssertThrowsError(try store.prepare(fixture.0, token: OperationToken(), transport: { _, _, _, _, _ in XCTFail("Concurrent reservation bypassed quota") }, state: { _, _, _ in })) {
                XCTAssertEqual(($0 as? GameError)?.code, .storage)
            }
            XCTAssertTrue(try self.disk.exists(destination.deletingLastPathComponent()))
            try self.transport(fixture.1)(url, size, destination, token, progress)
        }, state: { _, _, _ in })
        installed.close()
    }
    func testLKGIsProtectedFromEvictionAndRevalidated() throws {
        let first = try fixture(), store = PackageStore(disk: disk, catalogs: catalogs), installed = try prepare(first)
        try store.markReady(installed, token: OperationToken()); installed.close()
        let next = try fixture(21, version: "1.0.1")
        let noRoom = PackageStore(disk: disk, catalogs: catalogs, available: { 0 })
        XCTAssertThrowsError(try prepare(next, store: noRoom))
        XCTAssertTrue(try disk.exists(installed.directory))
        let cached = try XCTUnwrap(store.lastKnownGood("probe", token: OperationToken()))
        cached.close()
        try Data("tampered".utf8).write(to: installed.content.appendingPathComponent("bundle/index.js"))
        XCTAssertThrowsError(try store.lastKnownGood("probe", token: OperationToken()))
    }
    func testReleasedLeaseAndCancelledReadyCannotUpdateLKG() throws {
        let fixture = try fixture(), store = PackageStore(disk: disk, catalogs: catalogs), installed = try prepare(fixture)
        let token = OperationToken(); token.cancel()
        XCTAssertThrowsError(try store.markReady(installed, token: token)) { XCTAssertEqual(($0 as? GameError)?.code, .cancelled) }
        installed.close(); XCTAssertThrowsError(try store.markReady(installed, token: OperationToken()))
        XCTAssertNil(try store.lastKnownGood("probe", token: OperationToken()))
    }
    func testBadProgressAndCorruptArchiveNeverBecomeReady() throws {
        let fixture = try fixture(), store = PackageStore(disk: disk, catalogs: catalogs)
        XCTAssertThrowsError(try store.prepare(fixture.0, token: OperationToken(), transport: { _, size, _, _, progress in try progress(size + 1, size) }, state: { _, _, _ in })) {
            XCTAssertEqual(($0 as? GameError)?.code, .packageIntegrity)
        }
        var bad = fixture.1; bad[35] ^= 1
        XCTAssertThrowsError(try store.prepare(fixture.0, token: OperationToken(), transport: transport(bad), state: { _, _, _ in })) {
            XCTAssertEqual(($0 as? GameError)?.code, .archiveHash)
        }
        XCTAssertTrue(try disk.children(disk.root.appendingPathComponent("packages")).isEmpty)
    }
}
