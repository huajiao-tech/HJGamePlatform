import XCTest
import CryptoKit
@testable import HJGameCore

final class CatalogSecurityTests: XCTestCase {
    private func vector() throws -> [String: String] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        return try JSONDecoder().decode([String: String].self, from: Data(contentsOf: root.appendingPathComponent("tests/fixtures/catalog-signature-vector.json")))
    }
    private func envelope(_ change: (inout [String: Any]) -> Void = { _ in }) throws -> (Data, [String: Data]) {
        let vector = try vector()
        var object: [String: Any] = ["schemaVersion": 1, "algorithm": "ECDSA_P256_SHA256", "keyId": vector["keyId"]!,
                                     "payloadBase64": vector["payloadBase64"]!, "signatureBase64": vector["signatureBase64"]!]
        change(&object)
        let bytes = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
        return (bytes, [vector["keyId"]!: try CatalogVerifier.canonicalBase64(vector["publicKeySpkiBase64"]!)])
    }
    private func reject(_ json: String) { XCTAssertThrowsError(try ContentJSON.read(Data(json.utf8))) }

    func testSharedAndroidSigningVectorUsesExactPayloadBytes() throws {
        let (wire, keys) = try envelope()
        let verified = try CatalogVerifier.verify(wire, keys: keys)
        XCTAssertEqual(try verified.fields.integer("catalogRevision"), 7)
        XCTAssertEqual(verified.payload.last, 10)
        XCTAssertEqual(verified.envelope, wire)
    }
    func testTamperedPayloadIsRejectedBeforeParsing() throws {
        let (wire, keys) = try envelope { $0["payloadBase64"] = Data("not-json".utf8).base64EncodedString() }
        XCTAssertThrowsError(try CatalogVerifier.verify(wire, keys: keys)) { XCTAssertEqual(($0 as? GameError)?.code, .catalogSignature) }
    }
    func testRawSignatureAndNonCanonicalDERRejected() throws {
        let vector = try vector()
        let der = try CatalogVerifier.canonicalBase64(vector["signatureBase64"]!)
        let raw = try P256.Signing.ECDSASignature(derRepresentation: der).rawRepresentation
        for invalid in [raw, der + Data([0]), Data([0x30, 0x81, der[1]]) + der.dropFirst(2)] {
            let (wire, keys) = try envelope { $0["signatureBase64"] = invalid.base64EncodedString() }
            XCTAssertThrowsError(try CatalogVerifier.verify(wire, keys: keys))
        }
    }
    func testUnknownKeyAndWrongSPKIRejected() throws {
        let (wire, keys) = try envelope()
        XCTAssertThrowsError(try CatalogVerifier.verify(wire, keys: [:]))
        let key = try XCTUnwrap(keys.values.first)
        XCTAssertThrowsError(try CatalogVerifier.publicKey(key.dropFirst()))
        var altered = key; altered[22] ^= 1
        XCTAssertThrowsError(try CatalogVerifier.publicKey(altered))
    }
    func testCanonicalBase64() throws {
        XCTAssertEqual(try CatalogVerifier.canonicalBase64("YQ=="), Data([97]))
        for invalid in ["", "YQ", "YR==", "YQ==\n", "_w==", "-w==", " YQ=="] {
            XCTAssertThrowsError(try CatalogVerifier.canonicalBase64(invalid), invalid)
        }
    }
    func testDuplicateKeysIncludingEscapedAliases() {
        reject("{\"a\":1,\"a\":2}")
        reject(#"{"a":1,"\u0061":2}"#)
        reject(#"{"nested":{"a":null,"a":true}}"#)
    }
    func testStrictUTF8AndStringEscapes() {
        XCTAssertThrowsError(try ContentJSON.read(Data([123,34,97,34,58,34,0xff,34,125])))
        reject("\u{FEFF}{\"a\":1}")
        reject(#"{"a":"\ud800"}"#)
        reject(#"{"a":"\udfff"}"#)
        reject("{\"a\":\"line\nnext\"}")
        reject(#"{"a":"\x20"}"#)
    }
    func testJSONStructureAndLiteralRules() {
        for json in [#"{"a":TRUE}"#, #"{"a":NULL}"#, #"{"a":01}"#, #"{"a":1,}"#,
                     #"{"a":[1,]}"#, #"{"a":1} garbage"#, #"{"a":NaN}"#, #"{"a":+1}"#, #"{"a":.1}"#, #"[1]"#] { reject(json) }
    }
    func testUnsignedIntegerLexemeIsNotCoerced() throws {
        for value in ["true", "\"1\"", "1.0", "1e0", "-0", "9223372036854775808"] {
            let fields = try ContentJSON.read(Data("{\"a\":\(value)}".utf8))
            XCTAssertThrowsError(try fields.integer("a"), value)
        }
        let fields = try ContentJSON.read(Data(#"{"a":9223372036854775807}"#.utf8))
        XCTAssertEqual(try fields.integer("a"), Int64.max)
    }
    func testDepthAndByteLimits() {
        reject("{\"a\":" + String(repeating: "[", count: 33) + "0" + String(repeating: "]", count: 33) + "}")
        XCTAssertThrowsError(try ContentJSON.read(Data(#"{"a":1}"#.utf8), maximum: 3))
    }
    func testStableNSErrorMapping() {
        let error = GameError(.catalogSignature, "test") as NSError
        XCTAssertEqual(error.domain, "HJGameSDK")
        XCTAssertEqual(error.code, 10)
        XCTAssertEqual(error.userInfo["codeName"] as? String, "CATALOG_SIGNATURE")
        XCTAssertEqual(error.userInfo["retryable"] as? Bool, false)
    }
}
