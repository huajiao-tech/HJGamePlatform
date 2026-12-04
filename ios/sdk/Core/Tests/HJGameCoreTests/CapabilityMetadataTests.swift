import XCTest
@testable import HJGameCore

final class PlatformConfigurationTests: XCTestCase {
    func testDefaultConfigurationDoesNotRequestOrSelectContent() {
        let config = HJGameConfig()
        XCTAssertEqual(config.trustedCatalogKeys, EmbeddedCatalogTrust.keys)
        XCTAssertGreaterThanOrEqual(config.cacheQuotaBytes, ContentRules.maxArchive)
    }
    func testSourcesBelongToEachRequestAndCannotReplaceTrust() throws {
        let first = try HJResolvedContent(catalogURL: URL(string: "https://cdn.example.test/one")!, catalogChannel: "one")
        let second = try HJResolvedContent(catalogURL: URL(string: "https://cdn.example.test/two")!, catalogChannel: "two")
        let a = try HJGameRequest(gameID: "billiards", launchID: "a", contentSource: first)
        let b = try HJGameRequest(gameID: "gomoku", launchID: "b", contentSource: second)
        XCTAssertEqual(a.contentSource.catalogChannel, "one")
        XCTAssertEqual(b.contentSource.catalogChannel, "two")
        XCTAssertNotEqual(a.contentSource.catalogURL, b.contentSource.catalogURL)
    }
    func testRejectsUnauthorizedSourceShapes() {
        for url in ["http://cdn.example.test/catalog", "https://u:p@cdn.example.test/catalog", "https://cdn.example.test/catalog#fragment"] {
            XCTAssertThrowsError(try HJResolvedContent(catalogURL: URL(string: url)!, catalogChannel: "test"))
        }
        for channel in ["", "legacy", "../test", "test\n"] {
            XCTAssertThrowsError(try HJResolvedContent(catalogURL: URL(string: "https://cdn.example.test/catalog")!, catalogChannel: channel))
        }
    }
}
