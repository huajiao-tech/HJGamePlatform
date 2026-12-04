import XCTest
import CryptoKit
@testable import HJGameCore

final class EmbeddedCatalogTrustTests: XCTestCase {
    private var repository: URL {
        var value = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { value.deleteLastPathComponent() }
        return value
    }
    func testGeneratedKeyIsSingleAndIndependentOfChannel() throws {
        let value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: repository.appendingPathComponent("content/internal/catalogidentity/catalog-signing.json"))) as? [String: Any])
        for _ in ["runtime-a", "runtime-b", "game-version-c"] {
            let config = HJGameConfig()
            XCTAssertEqual(config.trustedCatalogKeys.count, 1)
            XCTAssertEqual(config.trustedCatalogKeys.keys.first, value["keyId"] as? String)
            XCTAssertEqual(config.trustedCatalogKeys.values.first?.base64EncodedString(), value["publicKey"] as? String)
        }
    }
    func testUnknownIdAndSignatureTamperingFailWithEmbeddedTrust() throws {
        guard let keyPath = ProcessInfo.processInfo.environment["CONTENT_KEY_FILE"] else {
            throw XCTSkip("Configure a local USB development signing key")
        }
        let key = try P256.Signing.PrivateKey(pemRepresentation: String(contentsOf: URL(fileURLWithPath: keyPath)))
        let payload = Data("{\"catalogRevision\":1,\"runtimeApiVersion\":1,\"games\":[]}".utf8)
        let signature = try key.signature(for: payload).derRepresentation
        func envelope(_ id: String, bytes: Data = payload) throws -> Data {
            try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "algorithm": "ECDSA_P256_SHA256", "keyId": id,
                                                        "payloadBase64": bytes.base64EncodedString(), "signatureBase64": signature.base64EncodedString()])
        }
        XCTAssertNoThrow(try CatalogVerifier.verify(envelope(EmbeddedCatalogTrust.keyID), keys: EmbeddedCatalogTrust.keys))
        for id in ["next", "dev-main-20261015", "unknown"] {
            XCTAssertThrowsError(try CatalogVerifier.verify(envelope(id), keys: EmbeddedCatalogTrust.keys))
        }
        XCTAssertThrowsError(try CatalogVerifier.verify(envelope(EmbeddedCatalogTrust.keyID, bytes: payload + Data(" ".utf8)), keys: EmbeddedCatalogTrust.keys))
    }
}
