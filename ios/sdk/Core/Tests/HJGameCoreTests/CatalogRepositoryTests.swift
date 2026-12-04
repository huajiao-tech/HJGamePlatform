import XCTest
import CryptoKit
@testable import HJGameCore

final class CatalogRepositoryTests: XCTestCase {
    private var directory: URL!
    private var disk: ContentDisk!
    private var key: P256.Signing.PrivateKey!
    private var keys: [String: Data]!
    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("hjgame-disk-unit-\(UUID().uuidString)", isDirectory: true)
        disk = try ContentDisk(directory)
        key = P256.Signing.PrivateKey()
        keys = ["unit": key.publicKey.derRepresentation]
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: directory) }
    private func envelope(_ revision: Int64, trailing: Bool = false, channel: String? = nil) throws -> Data {
        let channelField = channel.map { ",\"catalogChannel\":\"\($0)\"" } ?? ""
        let payload = Data("{\"catalogRevision\":\(revision),\"runtimeApiVersion\":1,\"games\":[]\(channelField)}\(trailing ? "\n" : "")".utf8)
        return try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "algorithm": "ECDSA_P256_SHA256", "keyId": "unit",
                                                           "payloadBase64": payload.base64EncodedString(), "signatureBase64": key.signature(for: payload).derRepresentation.base64EncodedString()])
    }
    private func repository(_ channel: String? = nil) -> CatalogRepository { CatalogRepository(disk: disk, keys: keys, channel: channel) }
    func testNamedChannelsIsolateRevisionAndPreserveLegacy() throws {
        _ = try repository().obtain(token: OperationToken()) { try envelope(22) }
        _ = try repository("runtime-a").obtain(token: OperationToken()) { try envelope(23, channel: "runtime-a") }
        XCTAssertNil(try repository("runtime-b").highest(OperationToken()))
        _ = try repository("runtime-b").obtain(token: OperationToken()) { try envelope(24, channel: "runtime-b") }
        let cached = try repository("runtime-a").obtain(token: OperationToken()) { throw GameError(.catalogNetwork, "offline", retryable: true) }
        XCTAssertEqual(try ContentCatalog(cached.fields).revision, 23)
        XCTAssertEqual(try ContentCatalog(XCTUnwrap(repository().highest(OperationToken())).fields).revision, 22)
        XCTAssertThrowsError(try repository("runtime-a").obtain(token: OperationToken()) { try envelope(99, channel: "runtime-b") }) {
            XCTAssertEqual(($0 as? GameError)?.code, .catalogFormat)
        }
        XCTAssertEqual(try ContentCatalog(XCTUnwrap(repository("runtime-a").highest(OperationToken())).fields).revision, 23)
        XCTAssertThrowsError(try repository("runtime-a").obtain(token: OperationToken()) { try envelope(22, channel: "runtime-a") }) {
            XCTAssertEqual(($0 as? GameError)?.code, .catalogDowngrade)
        }
    }
    func testUnrelatedChannelWithDifferentKeyDoesNotBlockFirstUse() throws {
        _ = try repository("usb-workspace").obtain(token: OperationToken()) { try envelope(10, channel: "usb-workspace") }
        let oldKeys = keys!
        key = P256.Signing.PrivateKey(); keys = ["unit": key.publicKey.derRepresentation]
        XCTAssertNil(try repository("network-runtime").highest(OperationToken()))
        _ = try repository("network-runtime").obtain(token: OperationToken()) { try envelope(29, channel: "network-runtime") }
        XCTAssertEqual(try ContentCatalog(XCTUnwrap(repository("network-runtime").highest(OperationToken())).fields).revision, 29)
        let old = CatalogRepository(disk: disk, keys: oldKeys, channel: "usb-workspace")
        XCTAssertEqual(try ContentCatalog(XCTUnwrap(old.highest(OperationToken())).fields).revision, 10)
    }
    func testChangedPayloadCannotHideLostOwnChannelHead() throws {
        let own = repository("network-runtime")
        let record = try own.obtain(token: OperationToken()) { try envelope(29, channel: "network-runtime") }
        let head = try XCTUnwrap(disk.children(directory).first { $0.lastPathComponent.hasSuffix("trusted-head.json") })
        try FileManager.default.removeItem(at: head)
        XCTAssertThrowsError(try own.highest(OperationToken()))
        let file = directory.appendingPathComponent("catalogs/\(record.payloadSHA256).envelope")
        try envelope(1, channel: "different-channel").write(to: file)
        XCTAssertThrowsError(try own.highest(OperationToken())) { XCTAssertEqual(($0 as? GameError)?.code, .catalogFormat) }
    }
    func testLegacyAndNamedWireFormatsCannotSubstituteEachOther() throws {
        XCTAssertThrowsError(try repository().obtain(token: OperationToken()) { try envelope(99, channel: "runtime-a") })
        XCTAssertNil(try repository().highest(OperationToken()))
        XCTAssertThrowsError(try repository("runtime-a").obtain(token: OperationToken()) { try envelope(99) })
        XCTAssertNil(try repository("runtime-a").highest(OperationToken()))
        for channel in ["", "legacy", "../other", "名字"] {
            XCTAssertThrowsError(try CatalogVerifier.verify(envelope(25, channel: channel), keys: keys))
        }
        let invalid = Data(#"{"catalogRevision":25,"runtimeApiVersion":1,"games":[],"catalogChannel":null}"#.utf8)
        let raw = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "algorithm": "ECDSA_P256_SHA256", "keyId": "unit",
            "payloadBase64": invalid.base64EncodedString(), "signatureBase64": key.signature(for: invalid).derRepresentation.base64EncodedString()])
        XCTAssertThrowsError(try CatalogVerifier.verify(raw, keys: keys))
    }
    func testMissingNamedHeadCannotResetTrustedHistory() throws {
        let a = repository("runtime-a")
        _ = try a.obtain(token: OperationToken()) { try envelope(23, channel: "runtime-a") }
        let head = try XCTUnwrap(disk.children(directory).first { $0.lastPathComponent.hasPrefix("@channel-") && $0.lastPathComponent.hasSuffix("trusted-head.json") })
        try FileManager.default.removeItem(at: head)
        var calls = 0
        XCTAssertThrowsError(try a.obtain(token: OperationToken()) { calls += 1; return try envelope(1, channel: "runtime-a") })
        XCTAssertEqual(calls, 0)
    }
    func testResolvedSessionChannelIsExplicit() throws {
        let url = try XCTUnwrap(URL(string: "https://content.example.test/catalog"))
        let named = try HJResolvedContent(catalogURL: url, catalogChannel: "runtime-a")
        XCTAssertEqual(named.catalogChannel, "runtime-a")
        for channel in ["", "legacy", "../other", "名字"] {
            XCTAssertThrowsError(try HJResolvedContent(catalogURL: url, catalogChannel: channel))
        }

    }
    func testDurableHeadAndNetworkOnlyFallback() throws {
        let repo = repository(), token = OperationToken()
        XCTAssertNil(try repo.highest(token))
        _ = try repo.obtain(token: token) { try envelope(20) }
        let cached = try repository().obtain(token: token) { throw GameError(.catalogNetwork, "offline", retryable: true) }
        XCTAssertEqual(try ContentCatalog(cached.fields).revision, 20)
        for code: HJGameErrorCode in [.catalogSignature, .catalogFormat, .cancelled, .network] {
            XCTAssertThrowsError(try repo.obtain(token: token) { throw GameError(code, "failure", retryable: true) }) {
                XCTAssertEqual(($0 as? GameError)?.code, code)
            }
        }
        XCTAssertThrowsError(try repo.obtain(token: token) { Data("bad".utf8) })
    }
    func testFirstInstallNetworkFailureIsNotPretendedSuccess() throws {
        XCTAssertThrowsError(try repository().obtain(token: OperationToken()) { throw GameError(.catalogNetwork, "offline", retryable: true) }) {
            XCTAssertEqual(($0 as? GameError)?.code, .catalogNetwork)
        }
    }
    func testDowngradeAndChangedRevisionRejectedAfterReopen() throws {
        _ = try repository().obtain(token: OperationToken()) { try envelope(20) }
        XCTAssertThrowsError(try repository().obtain(token: OperationToken()) { try envelope(19) }) {
            XCTAssertEqual(($0 as? GameError)?.code, .catalogDowngrade)
        }
        XCTAssertThrowsError(try repository().obtain(token: OperationToken()) { try envelope(20, trailing: true) }) {
            XCTAssertEqual(($0 as? GameError)?.code, .catalogFormat)
        }
        _ = try repository().obtain(token: OperationToken()) { try envelope(20) } // different valid DER signature, same signed bytes
    }
    func testMissingOrCorruptHeadCannotResetRevision() throws {
        _ = try repository().obtain(token: OperationToken()) { try envelope(20) }
        let head = directory.appendingPathComponent("trusted-head.json")
        try Data("broken".utf8).write(to: head)
        XCTAssertThrowsError(try repository().highest(OperationToken()))
        try FileManager.default.removeItem(at: head)
        XCTAssertThrowsError(try repository().obtain(token: OperationToken()) { try envelope(1) }) {
            XCTAssertEqual(($0 as? GameError)?.code, .catalogFormat)
        }
    }
    func testRevisionRecheckedAfterNetworkReturns() throws {
        let old = try envelope(20), newer = try envelope(21)
        XCTAssertThrowsError(try repository().obtain(token: OperationToken()) {
            _ = try self.repository().obtain(token: OperationToken()) { newer }
            return old
        }) { XCTAssertEqual(($0 as? GameError)?.code, .catalogDowngrade) }
        XCTAssertEqual(try ContentCatalog(XCTUnwrap(repository().highest(OperationToken())).fields).revision, 21)
    }
    func testCancellationAfterLoadCannotCommitCatalog() throws {
        let token = OperationToken()
        XCTAssertThrowsError(try repository().obtain(token: token) { token.cancel(); return try envelope(20) }) {
            XCTAssertEqual(($0 as? GameError)?.code, .cancelled)
        }
        XCTAssertNil(try repository().highest(OperationToken()))
    }
    func testLeaseExclusionSharedReadersAndClose() throws {
        let path = directory.appendingPathComponent("test.lock")
        let first = try XCTUnwrap(disk.tryLease(path))
        XCTAssertNil(try disk.tryLease(path)); XCTAssertNil(try disk.tryLease(path, shared: true))
        first.close(); first.close()
        let reader1 = try XCTUnwrap(disk.tryLease(path, shared: true))
        let reader2 = try XCTUnwrap(disk.tryLease(path, shared: true))
        XCTAssertNil(try disk.tryLease(path))
        reader1.close(); reader2.close()
        let writer = try XCTUnwrap(disk.tryLease(path)); writer.close()
    }
    func testAtomicWriteDoesNotCommitAfterCancellation() throws {
        let path = directory.appendingPathComponent("record.json"), token = OperationToken()
        try disk.atomic(path, bytes: Data([1]), token: token)
        token.cancel()
        XCTAssertThrowsError(try disk.atomic(path, bytes: Data([2]), token: token))
        XCTAssertEqual(try disk.read(path, maximum: 20), Data([1]))
        XCTAssertFalse(try disk.children(directory).contains { $0.lastPathComponent.hasPrefix(".tmp-") })
    }
    func testNoFollowAndAtomicMoveNeverOverwrite() throws {
        let real = directory.appendingPathComponent("real"), link = directory.appendingPathComponent("link")
        try disk.atomic(real, bytes: Data([1]), token: OperationToken())
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: real)
        XCTAssertThrowsError(try disk.read(link, maximum: 30))
        XCTAssertThrowsError(try disk.newHandle(link))
        XCTAssertThrowsError(try disk.tryLease(link))
        let other = directory.appendingPathComponent("other")
        try disk.atomic(other, bytes: Data([2]), token: OperationToken())
        XCTAssertThrowsError(try disk.move(real, to: other, token: OperationToken()))
        try disk.removeTree(link)
        XCTAssertEqual(try disk.read(real, maximum: 30), Data([1]))
        XCTAssertEqual(try disk.read(other, maximum: 30), Data([2]))
        XCTAssertThrowsError(try disk.removeTree(directory))
    }
}
