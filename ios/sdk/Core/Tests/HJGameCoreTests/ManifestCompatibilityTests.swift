import XCTest
@testable import HJGameCore

final class ManifestCompatibilityTests: XCTestCase {
    private func manifest(_ schema: Int, minimum: Any? = nil) throws -> GameManifest {
        let hash = String(repeating: "a", count: 64)
        var value: [String: Any] = ["schemaVersion": schema, "gameId": "probe", "version": "1.0.0", "platform": "ios",
            "runtimeApiVersion": 2, "bundleName": "probe", "entryScene": "Main",
            "files": ["bundle/index.js", "bundle/cc.config.json"].map { ["path": $0, "size": 0, "sha256": hash] as [String: Any] }]
        if schema == 3 { value["engineBuildId"] = "legacy-engine"; value["requiredCapabilities"] = [] }
        if let minimum = minimum { value["minSdkVersion"] = minimum }
        return try GameManifest(JSONSerialization.data(withJSONObject: value))
    }
    func testBothFormatsUseOptionalMinimumAndCommonEntry() throws {
        for schema in [3, 4] {
            let old = try manifest(schema)
            XCTAssertNil(old.minSdkVersion); XCTAssertEqual(old.scene, "Main")
            try SdkVersion.require("0.4.1", minimum: old.minSdkVersion)
            for minimum in ["0.4.0", "0.4.1"] {
                try SdkVersion.require("0.4.1", minimum: manifest(schema, minimum: minimum).minSdkVersion)
            }
            XCTAssertThrowsError(try SdkVersion.require("0.4.1", minimum: manifest(schema, minimum: "0.4.2").minSdkVersion)) {
                XCTAssertEqual(($0 as? GameError)?.code, .incompatibleRuntime)
            }
        }
    }
    func testNeutralSchema4RetainsOldDeclaredPlatformValidation() throws {
        let hash = String(repeating: "a", count: 64)
        var value: [String: Any] = ["schemaVersion": 4, "gameId": "probe", "version": "1.0.0", "runtimeApiVersion": 1,
            "bundleName": "probe", "entryScene": "Main", "minSdkVersion": "0.4.1",
            "files": ["bundle/index.js", "bundle/cc.config.json"].map { ["path": $0, "size": 0, "sha256": hash] as [String: Any] }]
        let neutral = try GameManifest(JSONSerialization.data(withJSONObject: value))
        XCTAssertNil(neutral.platform); try SdkVersion.require("0.4.1", minimum: neutral.minSdkVersion)
        value["platform"] = "ios"; XCTAssertEqual(try GameManifest(JSONSerialization.data(withJSONObject: value)).platform, "ios")
        for invalid: Any in [NSNull(), "", "web", 4] {
            value["platform"] = invalid; XCTAssertThrowsError(try GameManifest(JSONSerialization.data(withJSONObject: value)))
        }
    }
    func testInvalidDeclarationIsNotAbsence() {
        for schema in [3, 4] { for minimum: Any in [NSNull(), "", "00.4.1", "0.4.1-1", "0.4.1\n", "1000.0.0", 4, true] {
            XCTAssertThrowsError(try manifest(schema, minimum: minimum)) { XCTAssertEqual(($0 as? GameError)?.code, .packageFormat) }
        } }
    }
    func testNumericOrderingAndInvalidSDK() throws {
        try SdkVersion.require("0.4.10", minimum: "0.4.9")
        try SdkVersion.require("1.0.0", minimum: "0.999.999")
        XCTAssertThrowsError(try SdkVersion.require("unbuilt", minimum: nil))
    }
}
