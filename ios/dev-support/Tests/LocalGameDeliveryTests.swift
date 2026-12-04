import XCTest
import CryptoKit
@testable import HJGameDevSupport

final class LocalGameDeliveryTests: XCTestCase {
    private func fixture() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let build = String(repeating: "b", count: 64), workspace = String(repeating: "a", count: 32)
        let prefix = "snapshots/\(build)/", channel = "dev-\(String(repeating: "c", count: 12))-\(workspace)"
        let key = P256.Signing.PrivateKey(), bytes = Data("test archive bytes".utf8)
        func digest(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
        func json(_ value: Any) throws -> Data { try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) }
        let hash = digest(bytes), uri = "https://\(workspace).hjgame.invalid/\(build)/\(digest(bytes)).zip"
        let artifact: [String: Any] = ["packageUrl": uri, "archiveSha256": hash, "archiveSize": bytes.count, "engineBuildId": "test-engine"]
        let body: [String: Any] = ["catalogChannel": channel, "catalogRevision": 1, "runtimeApiVersion": 1,
            "games": [["gameId": "sample-game", "status": "active", "artifacts": ["android": artifact, "ios": artifact]]]]
        let payload = try json(body), signature = try key.signature(for: payload)
        let catalog = try json(["schemaVersion": 1, "algorithm": "ECDSA_P256_SHA256", "keyId": "dev-\(workspace)",
            "payloadBase64": payload.base64EncodedString(), "signatureBase64": signature.derRepresentation.base64EncodedString()])
        let profile: [String: Any] = ["schemaVersion": 1, "mode": "hjgame-local", "workspaceId": workspace, "catalogChannel": channel,
            "runtimeSourceCommit": String(repeating: "c", count: 40), "engineBuildId": "test-engine", "platform": "ios", "keyId": "dev-\(workspace)",
            "publicKeyBase64": key.publicKey.derRepresentation.base64EncodedString(), "revision": 1, "gameId": "sample-game", "buildId": build,
            "catalogPath": prefix + "catalog.json", "catalogSha256": digest(catalog), "packages": [uri: prefix + hash + ".zip"]]
        try FileManager.default.createDirectory(at: root.appendingPathComponent(prefix), withIntermediateDirectories: true)
        try bytes.write(to: root.appendingPathComponent(prefix + hash + ".zip"))
        try catalog.write(to: root.appendingPathComponent(prefix + "catalog.json"))
        try json(profile).write(to: root.appendingPathComponent("pending.json"))
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return root
    }
    func testSignedPendingProfileIsAcceptedAtomicallyAndCopiesOnlyItsLocalPackage() throws {
        let root = try fixture(), value = try XCTUnwrap(LocalGameDelivery.read(root: root))
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("pending.json").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("current.json").path))
        let delivery = LocalGameDelivery(value), target = root.appendingPathComponent("output.zip")
        let source = try XCTUnwrap(value.packages.first)
        try delivery.downloadPackage(URL(string: source.key)!, expectedBytes: Int64(Data(contentsOf: source.value).count), target: target, progress: { _, _ in })
        XCTAssertEqual(try Data(contentsOf: target), try Data(contentsOf: source.value))
        XCTAssertThrowsError(try delivery.configuration(expectedEngineBuildID: "other-runtime", modules: [], telemetry: nil))
        XCTAssertThrowsError(try delivery.downloadPackage(URL(string: "https://other.hjgame.invalid/package.zip")!, expectedBytes: 1, target: target, progress: { _, _ in }))
    }
    func testCorruptPendingPackageDoesNotReplaceLastAcceptedProfile() throws {
        let root = try fixture(), value = try XCTUnwrap(LocalGameDelivery.read(root: root))
        let current = root.appendingPathComponent("current.json"), before = try Data(contentsOf: current)
        try before.write(to: root.appendingPathComponent("pending.json"))
        try Data("damaged".utf8).write(to: XCTUnwrap(value.packages.first?.value))
        XCTAssertThrowsError(try LocalGameDelivery.read(root: root))
        XCTAssertEqual(try Data(contentsOf: current), before)
    }
    func testMissingProfileIsNotAnError() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        XCTAssertNil(try LocalGameDelivery.read(root: root))
    }
    func testExplicitDisableDoesNotDeleteSharedTrustedData() throws {
        let root = try fixture(), shared = root.appendingPathComponent("shared-trusted-marker")
        try Data("keep".utf8).write(to: shared)
        try Data("{\"schemaVersion\":1,\"mode\":\"hjgame-disabled\"}".utf8).write(to: root.appendingPathComponent("pending.json"))
        XCTAssertNil(try LocalGameDelivery.read(root: root))
        XCTAssertNil(try LocalGameDelivery.read(root: root))
        XCTAssertEqual(try String(contentsOf: shared), "keep")
    }
    func testCorruptOrDuplicateProfileNeverFallsBackToNetwork() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        for content in ["{}", "{\"schemaVersion\":1,\"schemaVersion\":1}", "[]", "{\"revision\":true}"] {
            try Data(content.utf8).write(to: root.appendingPathComponent("current.json"))
            XCTAssertThrowsError(try LocalGameDelivery.read(root: root))
        }
    }
}
