import Foundation

/// Trust state only: there is deliberately no LKG or Runtime dependency here.
final class CatalogRepository {
    private let disk: ContentDisk
    private let keys: [String: Data]
    private let catalogs: URL, head: URL
    let channel: String?
    private let namespace: String
    init(disk: ContentDisk, keys: [String: Data], channel: String? = nil) {
        precondition(channel.map(ContentRules.validChannel) ?? true, "Invalid catalog channel")
        self.disk = disk; self.keys = keys
        self.channel = channel
        namespace = channel.map { "@channel-" + ContentDisk.sha(Data($0.utf8)) + "--" } ?? ""
        catalogs = disk.root.appendingPathComponent("catalogs", isDirectory: true)
        head = disk.root.appendingPathComponent(channel == nil ? "trusted-head.json" : namespace + "trusted-head.json")
    }
    func lkgName(_ gameID: String) -> String { namespace + gameID + ".json" }
    func obtain(token: OperationToken, load: () throws -> Data) throws -> CatalogVerifier.Verified {
        _ = try highest(token)
        let bytes: Data
        do { bytes = try load() }
        catch let error as GameError where error.code == .catalogNetwork && error.retryable {
            try token.check()
            return try disk.locked(token) { guard let cached = try highestLocked() else { throw error }; return cached }
        }
        try token.check()
        return try accept(CatalogVerifier.verify(bytes, keys: keys), token: token)
    }
    func accept(_ candidate: CatalogVerifier.Verified, token: OperationToken) throws -> CatalogVerifier.Verified {
        let catalog = try ContentCatalog(candidate.fields)
        try CatalogPolicy.requireChannel(candidate, expected: channel)
        return try disk.locked(token) {
            try initialize(token)
            let previous = try highestLocked()
            try CatalogPolicy.requireRevision(candidate, previous: previous)
            let digest = candidate.payloadSHA256, file = catalogs.appendingPathComponent(candidate.payloadSHA256 + ".envelope")
            if try disk.exists(file) {
                guard try verifiedFile(file).payload == candidate.payload else { throw GameError(.catalogFormat, "Catalog hash collision or corrupt record") }
            } else { try disk.atomic(file, bytes: candidate.envelope, token: token) }
            let previousRevision = try previous.map { try ContentCatalog($0.fields).revision } ?? 0
            if catalog.revision > previousRevision {
                let bytes = Data("{\"schemaVersion\":1,\"revision\":\(catalog.revision),\"payloadSha256\":\"\(digest)\"}".utf8)
                try disk.atomic(head, bytes: bytes, token: token)
            }
            try token.check(); return candidate
        }
    }
    func highest(_ token: OperationToken) throws -> CatalogVerifier.Verified? {
        try disk.locked(token) { try initialize(token); return try highestLocked() }
    }
    func provenance(_ hash: String) throws -> CatalogVerifier.Verified {
        guard ContentRules.matches(hash, "[0-9a-f]{64}") else { throw GameError(.catalogFormat, "Invalid catalog provenance hash") }
        let verified = try verifiedFile(catalogs.appendingPathComponent(hash + ".envelope"))
        guard verified.payloadSHA256 == hash else { throw GameError(.catalogFormat, "Catalog provenance hash mismatch") }
        return verified
    }
    private func initialize(_ token: OperationToken) throws {
        try disk.directory(catalogs)
        if try !disk.exists(head) {
            let records = try disk.children(catalogs).filter { !$0.lastPathComponent.hasPrefix(".tmp-") }
            var historical = false
            for file in records {
                if try historicalChannel(file) == channel { historical = true }
            }
            let lkg = disk.root.appendingPathComponent("lkg")
            if try disk.exists(lkg) {
                for file in try disk.children(lkg) where !file.lastPathComponent.hasPrefix(".tmp-") {
                    let name = file.lastPathComponent
                    if channel == nil ? !name.hasPrefix("@channel-") : name.hasPrefix(namespace) { historical = true }
                }
            }
            let packages = disk.root.appendingPathComponent("packages")
            if records.isEmpty, try disk.exists(packages), try !disk.children(packages).isEmpty {
                historical = true
            }
            guard !historical else { throw GameError(.catalogFormat, "Trusted catalog high-water mark is missing") }
            try disk.atomic(head, bytes: Data(#"{"schemaVersion":1,"revision":0,"payloadSha256":""}"#.utf8), token: token)
        }
    }
    private func highestLocked() throws -> CatalogVerifier.Verified? {
        let fields = try ContentJSON.read(disk.read(head, maximum: 1024))
        try fields.exact(["schemaVersion", "revision", "payloadSha256"])
        _ = try fields.integer("schemaVersion", minimum: 1, maximum: 1)
        let revision = try fields.integer("revision", minimum: 0), hash = try fields.string("payloadSha256")
        if revision == 0 {
            guard hash.isEmpty else { throw GameError(.catalogFormat, "Invalid empty trusted catalog head") }; return nil
        }
        let verified = try provenance(hash)
        try CatalogPolicy.requireChannel(verified, expected: channel)
        guard try ContentCatalog(verified.fields).revision == revision else { throw GameError(.catalogFormat, "Trusted catalog revision mismatch") }
        return verified
    }
    private func verifiedFile(_ url: URL) throws -> CatalogVerifier.Verified { try CatalogVerifier.verify(disk.read(url, maximum: 512 * 1024), keys: keys) }
    /// Classify other-channel history without granting its keys trust in this
    /// channel. Content-address validation prevents payload corruption hiding a
    /// lost current-channel high-water mark. Own-channel records still verify.
    private func historicalChannel(_ url: URL) throws -> String? {
        let envelope = try ContentJSON.read(disk.read(url, maximum: 512 * 1024))
        try envelope.exact(["schemaVersion", "algorithm", "keyId", "payloadBase64", "signatureBase64"])
        try envelope.check(envelope.integer("schemaVersion") == 1 && envelope.string("algorithm") == "ECDSA_P256_SHA256", "Invalid stored Envelope")
        let payload = try CatalogVerifier.canonicalBase64(envelope.string("payloadBase64"))
        guard url.lastPathComponent == ContentDisk.sha(payload) + ".envelope" else { throw GameError(.catalogFormat, "Stored catalog payload hash mismatch") }
        let stored = try ContentCatalog(ContentJSON.read(payload))
        if stored.channel == channel { return try ContentCatalog(verifiedFile(url).fields).channel }
        return stored.channel // No admission, HWM write or fallback uses this unverified record.
    }
}
