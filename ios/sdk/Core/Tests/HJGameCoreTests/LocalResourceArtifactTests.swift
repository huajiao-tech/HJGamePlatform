import Foundation
import XCTest
@testable import HJGameCore

/// Runs with explicitly supplied schema 4 game resource records.
final class LocalResourceArtifactTests: XCTestCase {
    private final class NoCatalog: NSObject, HJCatalogProvider {
        func loadCatalog(_ url: URL, maximumBytes: Int) throws -> Data {
            XCTFail("Direct ZIP loading must not fetch a catalog")
            throw GameError(.catalogNetwork, "Unexpected catalog")
        }
    }
    private final class Transport: NSObject, HJGamePackageTransport {
        let bytes: Data
        var calls = 0
        init(_ bytes: Data) { self.bytes = bytes }
        func downloadPackage(_ url: URL, expectedBytes: Int64, target: URL,
                             progress: @escaping (Int64, Int64) -> Void) throws {
            calls += 1
            XCTAssertEqual(Int64(bytes.count), expectedBytes)
            try bytes.write(to: target, options: [.withoutOverwriting])
            progress(Int64(bytes.count), expectedBytes)
        }
    }
    func testActualNewIOSResourcesPrepareAndReopen() throws {
        try prepareResources("HJGAME_LOCAL_RESOURCE_RECORDS")
    }
    func testUnchangedProductionIOSResourcesPrepareAndReopen() throws {
        try prepareResources("HJGAME_PRODUCTION_RESOURCE_RECORDS")
    }
    private func prepareResources(_ inputName: String) throws {
        guard let path = ProcessInfo.processInfo.environment[inputName] else {
            throw XCTSkip("Supply explicit resource records for " + inputName)
        }
        let data = try Data(contentsOf: URL(fileURLWithPath: path))
        let input = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let records = try XCTUnwrap(input["records"] as? [[String: Any]]).filter { $0["platform"] as? String == "ios" }
        XCTAssertEqual(records.count, 2)
        for row in records {
            let file = try XCTUnwrap(row["package"] as? String), gameID = try XCTUnwrap(row["gameId"] as? String)
            let hash = try XCTUnwrap(row["archiveSha256"] as? String)
            let bytes = try Data(contentsOf: URL(fileURLWithPath: file))
            XCTAssertEqual(ContentDisk.sha(bytes), hash)
            let cache = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("gp041-new-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: cache) }
            let disk = try ContentDisk(cache), transport = Transport(bytes)
            let config = HJGameConfig(cacheQuotaBytes: 256 * 1024 * 1024, catalogProvider: NoCatalog(), packageTransport: transport, telemetrySink: nil)
            let engine = DeliveryEngine(config: config, catalogs: nil, packages: PackageStore(disk: disk, catalogs: nil))
            let source = try HJResolvedContent(resourceURL: URL(string: "https://example.test/resource.zip")!, size: Int64(bytes.count), sha256: hash, platform: "ios")
            let request = try HJGameRequest(gameID: gameID, launchID: "local-artifact", contentSource: source)
            let first = try engine.prepare(request, token: OperationToken(), state: { _, _, _ in })
            XCTAssertEqual(first.installed.manifest.version, row["version"] as? String)
            XCTAssertEqual(first.installed.manifest.schemaVersion, 4)
            XCTAssertEqual(first.installed.manifest.minSdkVersion, row["minSdkVersion"] as? String)
            let installed = first.installed.directory.path; first.installed.close()
            let cached = try engine.prepare(request, token: OperationToken(), state: { _, _, _ in })
            XCTAssertEqual(cached.installed.directory.path, installed); cached.installed.close()
            XCTAssertEqual(transport.calls, 1)
        }
    }
}
