import Foundation
import CryptoKit

enum CatalogVerifier {
    struct Verified {
        let envelope: Data
        let payload: Data
        let fields: ContentFields
        var payloadSHA256: String { SHA256.hash(data: payload).map { String(format: "%02x", $0) }.joined() }
    }
    static func canonicalBase64(_ text: String) throws -> Data {
        guard !text.isEmpty, text.utf8.count.isMultiple(of: 4), let data = Data(base64Encoded: text), data.base64EncodedString() == text else {
            throw GameError(.catalogFormat, "Catalog Base64 is not canonical")
        }
        return data
    }
    static func publicKey(_ spki: Data) throws -> P256.Signing.PublicKey {
        let prefix: [UInt8] = [0x30,0x59,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x03,0x42,0x00]
        guard spki.count == 91, spki.starts(with: prefix) else { throw GameError(.catalogSignature, "Expected P-256 SPKI DER") }
        do { return try P256.Signing.PublicKey(x963Representation: spki.dropFirst(prefix.count)) }
        catch { throw GameError(.catalogSignature, "Invalid P-256 point") }
    }
    static func verify(_ envelope: Data, keys: [String: Data]) throws -> Verified {
        let payload = try verifyPayload(envelope, keys: keys)
        let fields = try ContentJSON.read(payload)
        _ = try ContentCatalog(fields)
        return Verified(envelope: envelope, payload: payload, fields: fields)
    }
    static func verifyPayload(_ envelope: Data, keys: [String: Data]) throws -> Data {
        let root = try ContentJSON.read(envelope)
        try root.exact(["schemaVersion", "algorithm", "keyId", "payloadBase64", "signatureBase64"])
        try root.check(root.integer("schemaVersion") == 1 && root.string("algorithm") == "ECDSA_P256_SHA256", "Unsupported Envelope")
        let keyID = try root.string("keyId")
        try root.check(ContentRules.matches(keyID, "[A-Za-z0-9_.-]{1,64}"), "Invalid keyId")
        guard let keyData = keys[keyID] else { throw GameError(.catalogSignature, "Catalog key is not trusted") }
        let payload = try canonicalBase64(root.string("payloadBase64"))
        let encodedSignature = try canonicalBase64(root.string("signatureBase64"))
        do {
            let key = try publicKey(keyData)
            let signature = try P256.Signing.ECDSASignature(derRepresentation: encodedSignature)
            guard (8...72).contains(encodedSignature.count), signature.derRepresentation == encodedSignature,
                  key.isValidSignature(signature, for: payload) else { throw GameError(.catalogSignature, "Invalid signature") }
        } catch { throw GameError(.catalogSignature, "Catalog signature is invalid") }
        return payload
    }
}
