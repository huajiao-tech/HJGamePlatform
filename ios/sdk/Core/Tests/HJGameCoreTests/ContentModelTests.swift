import XCTest
@testable import HJGameCore

final class ContentModelTests: XCTestCase {
    private let fileHash = String(repeating: "a", count: 64)
    private func artifact(_ platform: String = "ios") -> [String: Any] {
        ["platform": platform, "engineBuildId": "test-engine", "packageUrl": "https://cdn.example.test/game.zip", "archiveSize": 100, "archiveSha256": fileHash]
    }
    private func game(_ changes: [String: Any] = [:]) -> [String: Any] {
        var value: [String: Any] = ["gameId": "probe", "version": "1.0.0", "status": "active", "entryBundle": "probe", "entryScene": "Main",
                                  "requiredCapabilities": [["id": "cocos.lifecycle", "apiVersion": 1]], "artifacts": ["android": artifact("android"), "ios": artifact()]]
        value.merge(changes) { _, new in new }; return value
    }
    // Policy unit tests supply already verified bytes; signature verification has separate shared-vector tests.
    private func verified(_ games: [[String: Any]], revision: Int64 = 20, runtime: Int = 1) throws -> CatalogVerifier.Verified {
        let payload = try JSONSerialization.data(withJSONObject: ["catalogRevision": revision, "runtimeApiVersion": runtime, "games": games], options: [.sortedKeys])
        return .init(envelope: Data(), payload: payload, fields: try ContentJSON.read(payload))
    }
    private func selected(_ game: [String: Any]? = nil) throws -> CatalogPolicy.Selection {
        try CatalogPolicy.select(verified([game ?? self.game()]), gameID: "probe")
    }
    private func file(_ path: String, size: Int64 = 0) -> [String: Any] { ["path": path, "size": size, "sha256": fileHash] }
    private func manifest(_ changes: [String: Any] = [:]) throws -> GameManifest {
        var object: [String: Any] = ["schemaVersion": 3, "gameId": "probe", "version": "1.0.0", "platform": "ios", "engineBuildId": "test-engine", "runtimeApiVersion": 1,
                                     "bundleName": "probe", "entryScene": "Main", "requiredCapabilities": [["id": "cocos.lifecycle", "apiVersion": 1]],
                                     "files": [file("bundle/cc.config.json"), file("bundle/index.js")]]
        object.merge(changes) { _, new in new }
        return try GameManifest(JSONSerialization.data(withJSONObject: object))
    }
    private func fails(_ code: HJGameErrorCode, _ block: () throws -> Void) {
        XCTAssertThrowsError(try block()) { XCTAssertEqual(($0 as? GameError)?.code, code) }
    }

    func testSignedCatalogSelectsOnlyExactIOSArtifact() throws {
        let selection = try selected()
        XCTAssertEqual(selection.game.version, "1.0.0")
        XCTAssertEqual(selection.artifact.size, 100)
        try manifest().requireIdentity(selection, runtimeAPI: 1)
        fails(.incompatibleRuntime) { _ = try selected(game(["artifacts": ["android": artifact("android")]])) }

    }
    func testAdmissionFailuresAreStable() throws {
        fails(.gameDisabled) { _ = try selected(game(["status": "disabled"])) }
        fails(.gameNotFound) { _ = try selected(game(["gameId": "other"])) }
        let resolved = try CatalogPolicy.select(verified([game(["requiredCapabilities": [["id": "game.new", "apiVersion": 8]]])], runtime: 2), gameID: "probe")
        XCTAssertEqual(resolved.game.capabilities["game.new"], 8)

    }
    func testRevisionComparesSignedBytesNotSemanticJSON() throws {
        let previous = try verified([game()])
        try CatalogPolicy.requireRevision(previous, previous: nil)
        try CatalogPolicy.requireRevision(previous, previous: previous)
        try CatalogPolicy.requireRevision(verified([game()], revision: 21), previous: previous)
        fails(.catalogDowngrade) { try CatalogPolicy.requireRevision(verified([game()], revision: 19), previous: previous) }
        let changed = CatalogVerifier.Verified(envelope: Data(), payload: previous.payload + Data([10]), fields: previous.fields)
        fails(.catalogFormat) { try CatalogPolicy.requireRevision(changed, previous: previous) }
    }
    func testCatalogRejectsDuplicateGamesCapabilitiesAndWrongTypes() throws {
        for games in [[game(), game()], [game(["gameId": "probe\n"])], [game(["version": "01.0.0"])], [game(["status": "unknown"])],
                      [game(["requiredCapabilities": [["id": "cocos.lifecycle", "apiVersion": 1], ["id": "cocos.lifecycle", "apiVersion": 1]]])],
                      [game(["displayName": 3])], [game(["surprise": true])]] {
            fails(.catalogFormat) { _ = try ContentCatalog(verified(games).fields) }
        }
    }
    func testURLIsHTTPSWithoutEmbeddedCredentials() throws {
        for url in ["http://cdn.example.test/g.zip", "https://user:password@cdn.example.test/g.zip", "https:///bad", "https://cdn.example.test/a b"] {
            var value = artifact(); value["packageUrl"] = url
            fails(.catalogFormat) { _ = try selected(game(["artifacts": ["android": artifact("android"), "ios": value]])) }
        }
    }
    func testEveryManifestIdentityFieldMustMatch() throws {
        let selection = try selected()
        try manifest(["engineBuildId": "different-historical-engine", "requiredCapabilities": []]).requireIdentity(selection, runtimeAPI: 1)
        for change: [String: Any] in [["gameId": "other"], ["version": "1.0.1"], ["platform": "android"],
                                      ["bundleName": "other"], ["entryScene": "Other"]] {
            fails(.packageIntegrity) { try manifest(change).requireIdentity(selection, runtimeAPI: 1) }
        }
    }
    func testManifestRequiresEntryPointsAndSizeBounds() throws {
        for files in [[], [file("bundle/index.js")], [file("bundle/cc.config.json"), file("bundle/index.js", size: ContentRules.maxFile + 1)],
                      [file("bundle/cc.config.json"), file("bundle/index.js"), file("bundle/a", size: ContentRules.maxFile), file("bundle/b", size: ContentRules.maxFile), file("bundle/c", size: ContentRules.maxFile), file("bundle/d", size: ContentRules.maxFile)]] {
            fails(.packageFormat) { _ = try manifest(["files": files]) }
        }
        fails(.packageFormat) { _ = try manifest(["files": (0..<1024).map { file("bundle/\($0)") }]) }
    }
    func testManifestRejectsCollisionsAndFileDirectoryAliases() throws {
        for pair in [["bundle/a", "bundle/A"], ["bundle/é", "bundle/e\u{301}"], ["bundle/child", "bundle/child/file"]] {
            fails(.packageFormat) { _ = try manifest(["files": [file("bundle/cc.config.json"), file("bundle/index.js")] + pair.map { file($0) }]) }
        }
    }
    func testPathsRejectTraversalNativeModulesAndControlBytes() throws {
        for path in ["../a", "/bundle/a", "bundle/../a", "bundle//a", "bundle/a\\b", "bundle/a:b", "bundle/./x", "bundle/a\u{0}",
                     "bundle/a.dylib", "bundle/Plugin.FRAMEWORK/a", "bundle/a.so", "bundle/a.wasm", "bundle/a.dex", "other/a", "bundle/"] {
            fails(.packageFormat) { _ = try PackagePaths.validate(path) }
        }
        XCTAssertEqual(try PackagePaths.validate("bundle/folder/", directory: true), "bundle/folder")
        XCTAssertEqual(try PackagePaths.validate("bundle/中文.png"), "bundle/中文.png")
    }
}
