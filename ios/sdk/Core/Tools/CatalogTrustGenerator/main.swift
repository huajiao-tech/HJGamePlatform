import Foundation
import CryptoKit

let input = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
let output = URL(fileURLWithPath: CommandLine.arguments[2])
guard let value = try JSONSerialization.jsonObject(with: Data(contentsOf: input)) as? [String: Any],
      Set(value.keys) == Set(["schemaVersion", "keyId", "algorithm", "curve", "publicKey"]),
      value["schemaVersion"] as? Int == 1, value["algorithm"] as? String == "ECDSA_P256_SHA256", value["curve"] as? String == "P-256",
      let id = value["keyId"] as? String, id.range(of: "^[A-Za-z0-9_.-]{1,64}$", options: .regularExpression) != nil,
      let encoded = value["publicKey"] as? String, let der = Data(base64Encoded: encoded), der.base64EncodedString() == encoded,
      (try? P256.Signing.PublicKey(derRepresentation: der)) != nil else { fatalError("Invalid fixed catalog signing configuration") }
let source = "import Foundation\ninternal enum EmbeddedCatalogTrust {\n    static let keyID = \"\(id)\"\n    static let publicKey = Data(base64Encoded: \"\(encoded)\")!\n    static let keys = [keyID: publicKey]\n}\n"

let root = input.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
let version = try String(contentsOf: root.appendingPathComponent("VERSION")).trimmingCharacters(in: .whitespacesAndNewlines)
let git = Process(); let pipe = Pipe()
git.executableURL = URL(fileURLWithPath: "/usr/bin/git"); git.arguments = ["-C", root.path, "rev-parse", "HEAD"]; git.standardOutput = pipe
try git.run(); git.waitUntilExit()
let revision = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
guard git.terminationStatus == 0, revision.range(of: "^[0-9a-f]{40}$", options: .regularExpression) != nil else { fatalError("Missing SDK source identity") }
let build = "\ninternal enum EmbeddedSDKBuildInfo { static let sdkVersion = \"\(version)\" }\n"
try (source + build).write(to: output, atomically: true, encoding: .utf8)
