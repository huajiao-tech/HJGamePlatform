import XCTest
@testable import HJGameCore

final class PackageArchiveTests: XCTestCase {
    private var disk: ContentDisk!
    override func setUpWithError() throws {
        disk = try ContentDisk(FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("hjgame-archive-unit-\(UUID().uuidString)", isDirectory: true))
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: disk.root) }
    private func fixture(manifestChange: (inout [String: Any]) -> Void = { _ in }, extra: [PackageZIPTests.Spec] = []) throws -> (URL, URL, CatalogPolicy.Selection) {
        let files = [PackageZIPTests.Spec(name: "bundle/cc.config.json", data: Data("{}".utf8)),
                     PackageZIPTests.Spec(name: "bundle/index.js", data: Data("export const main = 1;".utf8), method: 8)]
        var manifest: [String: Any] = ["schemaVersion": 3, "gameId": "probe", "version": "1.0.0", "platform": "ios", "engineBuildId": "test-engine", "runtimeApiVersion": 1,
                                      "bundleName": "probe", "entryScene": "Main", "requiredCapabilities": [],
                                      "files": files.map { ["path": $0.name, "size": $0.data.count, "sha256": ContentDisk.sha($0.data)] }]
        manifestChange(&manifest)
        let bytes = try JSONSerialization.data(withJSONObject: manifest, options: [.sortedKeys])
        let archive = try PackageZIPTests.makeArchive([.init(name: "manifest.json", data: bytes)] + files + extra)
        let zip = disk.root.appendingPathComponent("archive.zip"), destination = disk.root.appendingPathComponent("extracted", isDirectory: true)
        try disk.atomic(zip, bytes: archive, token: OperationToken())
        let artifact = ContentCatalog.Artifact(url: URL(string: "https://example.test/immutable.zip")!, size: Int64(archive.count), sha256: ContentDisk.sha(archive), engineBuildID: "test-engine")
        let game = ContentCatalog.Game(id: "probe", version: "1.0.0", status: "active", bundle: "probe", scene: "Main", capabilities: [:], artifacts: ["ios": artifact])
        // Archive-phase tests start after trust/admission; repository tests cover that boundary.
        let verified = CatalogVerifier.Verified(envelope: Data(), payload: Data(), fields: ContentFields(values: [:], code: .catalogFormat))
        return (zip, destination, .init(verified: verified, game: game, artifact: artifact))
    }
    @discardableResult private func extract(_ values: (URL, URL, CatalogPolicy.Selection)) throws -> GameManifest {
        try PackageArchive.extract(values.0, to: values.1, selected: values.2, runtimeAPI: 1, disk: disk, token: OperationToken())
    }
    func testExtractAndFullReverification() throws {
        let values = try fixture()
        XCTAssertEqual(try extract(values).files.count, 2)
        XCTAssertEqual(try PackageArchive.verifyInstalled(values.0, directory: values.1, selected: values.2, runtimeAPI: 1, disk: disk, token: OperationToken()).version, "1.0.0")
        XCTAssertThrowsError(try extract(values)) // Never replace an existing destination.
    }
    func testArchiveHashPrecedesExtraction() throws {
        let (zip, destination, selected) = try fixture()
        let data = try Data(contentsOf: zip); var changed = data; changed[35] ^= 1; try changed.write(to: zip)
        XCTAssertThrowsError(try PackageArchive.extract(zip, to: destination, selected: selected, runtimeAPI: 1, disk: disk, token: OperationToken())) {
            XCTAssertEqual(($0 as? GameError)?.code, .archiveHash)
        }
        XCTAssertFalse(try disk.exists(destination))
    }
    func testManifestIdentityAndUndeclaredFileRejection() throws {
        var values = try fixture(manifestChange: { $0["version"] = "1.0.1" })
        XCTAssertThrowsError(try extract(values)) { XCTAssertEqual(($0 as? GameError)?.code, .packageIntegrity) }
        values = try fixture(extra: [.init(name: "bundle/undeclared.js")])
        XCTAssertThrowsError(try extract(values)) { XCTAssertEqual(($0 as? GameError)?.code, .packageFormat) }
    }
    func testManifestFileHashIsCheckedAgainstActualBytes() throws {
        let values = try fixture(manifestChange: {
            var files = $0["files"] as! [[String: Any]]; files[1]["sha256"] = String(repeating: "0", count: 64); $0["files"] = files
        })
        XCTAssertThrowsError(try extract(values)) { XCTAssertEqual(($0 as? GameError)?.code, .packageIntegrity) }
    }
    func testInstalledFileAndManifestTamperingRejected() throws {
        let values = try fixture(); try extract(values)
        let script = values.1.appendingPathComponent("bundle/index.js")
        try Data("export const main = 2;".utf8).write(to: script)
        XCTAssertThrowsError(try PackageArchive.verifyInstalled(values.0, directory: values.1, selected: values.2, runtimeAPI: 1, disk: disk, token: OperationToken())) {
            XCTAssertEqual(($0 as? GameError)?.code, .packageIntegrity)
        }
        try Data("export const main = 1;".utf8).write(to: script)
        try Data("{}".utf8).write(to: values.1.appendingPathComponent("manifest.json"))
        XCTAssertThrowsError(try PackageArchive.verifyInstalled(values.0, directory: values.1, selected: values.2, runtimeAPI: 1, disk: disk, token: OperationToken()))
    }
    func testInstalledExtraFileOrSymlinkRejected() throws {
        let values = try fixture(); try extract(values)
        let extra = values.1.appendingPathComponent("extra")
        try Data([1]).write(to: extra)
        XCTAssertThrowsError(try PackageArchive.verifyInstalled(values.0, directory: values.1, selected: values.2, runtimeAPI: 1, disk: disk, token: OperationToken()))
        try FileManager.default.removeItem(at: extra)
        let script = values.1.appendingPathComponent("bundle/index.js")
        try FileManager.default.removeItem(at: script)
        try FileManager.default.createSymbolicLink(at: script, withDestinationURL: values.0)
        XCTAssertThrowsError(try PackageArchive.verifyInstalled(values.0, directory: values.1, selected: values.2, runtimeAPI: 1, disk: disk, token: OperationToken()))
    }
    func testCancelledExtractionDoesNotCreateDestination() throws {
        let values = try fixture(), token = OperationToken(); token.cancel()
        XCTAssertThrowsError(try PackageArchive.extract(values.0, to: values.1, selected: values.2, runtimeAPI: 1, disk: disk, token: token)) {
            XCTAssertEqual(($0 as? GameError)?.code, .cancelled)
        }
        XCTAssertFalse(try disk.exists(values.1))
    }
}
