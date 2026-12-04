import Foundation

enum ContentRules {
    static let maxArchive = Int64(64 * 1024 * 1024)
    static let maxFile = Int64(16 * 1024 * 1024)
    static let maxEntries = 1024
    static let semver = #"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?"#
    static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) == value.startIndex..<value.endIndex
    }
    static func validChannel(_ value: String) -> Bool {
        value != "legacy" && matches(value, "[A-Za-z0-9][A-Za-z0-9_.-]{0,63}")
    }
    static func identifier(_ fields: ContentFields, _ name: String) throws -> String {
        let value = try fields.string(name)
        try fields.check(matches(value, "[A-Za-z0-9_.-]{1,128}") && value != "." && value != "..", "Invalid \(name)")
        return value
    }
    static func capabilities(_ fields: ContentFields) throws -> [String: Int] {
        var result: [String: Int] = [:]
        for entry in try fields.objects("requiredCapabilities") {
            try entry.exact(["id", "apiVersion"])
            let id = try entry.string("id")
            try entry.check(matches(id, "[a-z0-9][a-z0-9_.-]{0,127}") && result[id] == nil, "Invalid or duplicate capability")
            result[id] = Int(try entry.integer("apiVersion", maximum: Int64(Int32.max)))
        }
        return result
    }
    static func engine(_ fields: ContentFields) throws -> String {
        let engine = try fields.string("engineBuildId")
        try fields.check(!engine.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && engine.utf16.count <= 256, "Invalid engineBuildId")
        return engine
    }
    static func hash(_ fields: ContentFields, _ name: String) throws -> String {
        let value = try fields.string(name)
        try fields.check(matches(value, "[0-9a-f]{64}"), "Invalid SHA-256")
        return value
    }
}

struct ContentCatalog {
    struct Artifact {
        let url: URL
        let size: Int64
        let sha256: String
        let engineBuildID: String
    }
    struct Game {
        let id: String
        let version: String
        let status: String
        let bundle: String
        let scene: String
        let capabilities: [String: Int]
        let artifacts: [String: Artifact]
    }
    let revision: Int64
    let runtimeAPI: Int
    let games: [String: Game]
    let channel: String?

    init(_ root: ContentFields) throws {
        try root.exact(["catalogRevision", "runtimeApiVersion", "games"], optional: ["catalogChannel"])
        if root.names.contains("catalogChannel") {
            let value = try root.string("catalogChannel")
            try root.check(ContentRules.validChannel(value), "Invalid catalog channel")
            channel = value
        } else { channel = nil }
        revision = try root.integer("catalogRevision")
        runtimeAPI = Int(try root.integer("runtimeApiVersion", maximum: Int64(Int32.max)))
        var games: [String: Game] = [:]
        for item in try root.objects("games") {
            try item.exact(["gameId", "version", "status", "entryBundle", "entryScene", "requiredCapabilities", "artifacts"], optional: ["displayName", "description"])
            for optional in ["displayName", "description"] where item.names.contains(optional) { _ = try item.string(optional) }
            let id = try ContentRules.identifier(item, "gameId")
            let version = try item.string("version")
            try item.check(ContentRules.matches(version, ContentRules.semver), "Invalid game version")
            let status = try item.string("status")
            try item.check(status == "active" || status == "disabled", "Invalid game status")
            let bundle = try ContentRules.identifier(item, "entryBundle")
            let scene = try ContentRules.identifier(item, "entryScene")
            let capabilities = try ContentRules.capabilities(item)
            let platforms = try item.object("artifacts")
            // Preserve the existing wire contract: Android artifact required, iOS optional.
            try platforms.exact(["android"], optional: ["ios", "harmony"])
            var artifacts: [String: Artifact] = [:]
            for platform in platforms.names {
                let entry = try platforms.object(platform)
                try entry.exact(["platform", "engineBuildId", "packageUrl", "archiveSize", "archiveSha256"])
                try entry.check(entry.string("platform") == platform, "Artifact platform mismatch")
                let rawURL = try entry.string("packageUrl")
                guard let components = URLComponents(string: rawURL), components.scheme == "https",
                      let host = components.host, !host.isEmpty, components.user == nil, components.password == nil,
                      let url = components.url, url.absoluteString == rawURL else {
                    throw GameError(.catalogFormat, "Package URL must be credential-free HTTPS")
                }
                artifacts[platform] = Artifact(url: url, size: try entry.integer("archiveSize", maximum: ContentRules.maxArchive),
                                               sha256: try ContentRules.hash(entry, "archiveSha256"), engineBuildID: try ContentRules.engine(entry))
            }
            try item.check(games[id] == nil, "Duplicate gameId")
            games[id] = Game(id: id, version: version, status: status, bundle: bundle, scene: scene, capabilities: capabilities, artifacts: artifacts)
        }
        self.games = games
    }
}

enum CatalogPolicy {
    struct Selection {
        private let proof: CatalogVerifier.Verified?
        var verified: CatalogVerifier.Verified { precondition(proof != nil, "Direct resource has no catalog"); return proof! }
        var direct: Bool { proof == nil }
        var runtimeAPI: Int { get throws { try proof.map { try ContentCatalog($0.fields).runtimeAPI } ?? 1 } }
        func requireChannel(_ expected: String?) throws { if let proof = proof { try CatalogPolicy.requireChannel(proof, expected: expected) } }
        init(verified: CatalogVerifier.Verified?, game: ContentCatalog.Game, artifact: ContentCatalog.Artifact) {
            self.proof = verified; self.game = game; self.artifact = artifact
        }
        static func resource(_ gameID: String, artifact: ContentCatalog.Artifact) -> Selection {
            // Internal namespace; the authorized ZIP supplies version, bundle and scene.
            let game = ContentCatalog.Game(id: gameID, version: "direct", status: "active", bundle: "", scene: "", capabilities: [:], artifacts: ["ios": artifact])
            return Selection(verified: nil, game: game, artifact: artifact)
        }
        let game: ContentCatalog.Game
        let artifact: ContentCatalog.Artifact
    }
    static func requireRevision(_ next: CatalogVerifier.Verified, previous: CatalogVerifier.Verified?) throws {
        guard let previous = previous else { return }
        try requireChannel(next, expected: ContentCatalog(previous.fields).channel)
        let revision = try ContentCatalog(next.fields).revision
        let highest = try ContentCatalog(previous.fields).revision
        guard revision >= highest else { throw GameError(.catalogDowngrade, "Catalog revision is below the highest trusted revision") }
        guard revision != highest || next.payload == previous.payload else { throw GameError(.catalogFormat, "Catalog payload changed without a revision increase") }
    }
    static func requireChannel(_ candidate: CatalogVerifier.Verified, expected: String?) throws {
        guard try ContentCatalog(candidate.fields).channel == expected else {
            throw GameError(.catalogFormat, "Signed catalog channel does not match configuration")
        }
    }
    /// No package transport or LKG is reachable from this trust/admission phase.
    static func select(_ verified: CatalogVerifier.Verified, gameID: String) throws -> Selection {
        let catalog = try ContentCatalog(verified.fields)
        guard let game = catalog.games[gameID] else { throw GameError(.gameNotFound, "Game is not in the trusted catalog") }
        guard game.status == "active" else { throw GameError(.gameDisabled, "Game is disabled") }
        guard let artifact = game.artifacts["ios"] else { throw GameError(.incompatibleRuntime, "Game has no iOS artifact") }
        return Selection(verified: verified, game: game, artifact: artifact)
    }
}

enum PackagePaths {
    private static let forbidden: Set<String> = ["so", "dex", "jar", "apk", "class", "wasm", "dylib", "framework"]
    static func validate(_ name: String, directory: Bool = false) throws -> String {
        func require(_ value: Bool) throws { if !value { throw GameError(.packageFormat, "Unsafe package path") } }
        try require(!name.isEmpty && !name.hasPrefix("/") && !name.contains("\\") && !name.contains(":") &&
                    !name.unicodeScalars.contains { $0.value <= 31 || $0.value == 127 })
        try require(name.hasSuffix("/") == directory)
        let path = directory ? String(name.dropLast()) : name
        let parts = path.components(separatedBy: "/")
        try require(!parts.contains { $0.isEmpty || $0 == "." || $0 == ".." })
        try require((!directory && path == "manifest.json") || path.hasPrefix("bundle/") || (directory && path == "bundle"))
        try require(!parts.contains { forbidden.contains($0.split(separator: ".", omittingEmptySubsequences: false).dropFirst().last.map(String.init)?.lowercased() ?? "") })
        return path
    }
    static func collisionKey(_ path: String) -> String { path.precomposedStringWithCanonicalMapping.lowercased() }
}

struct GameManifest {
    struct FileSpec { let path: String; let size: Int64; let sha256: String }
    let gameID: String
    let version: String
    let platform: String?
    let engineBuildID: String
    let runtimeAPI: Int
    let bundle: String
    let scene: String
    let capabilities: [String: Int]
    let files: [String: FileSpec]
    let minSdkVersion: String?
    let schemaVersion: Int

    init(_ bytes: Data) throws {
        let root = try ContentJSON.read(bytes, code: .packageFormat, maximum: Int(ContentRules.maxFile))
        schemaVersion = Int(try root.integer("schemaVersion", minimum: 3, maximum: 4))
        let common: Set<String> = ["schemaVersion", "gameId", "version", "runtimeApiVersion", "bundleName", "entryScene", "files"]
        try root.exact(schemaVersion == 3 ? common.union(["platform", "engineBuildId", "requiredCapabilities"]) : common,
                       optional: schemaVersion == 3 ? ["minSdkVersion"] : ["platform", "minSdkVersion"])
        if root.names.contains("minSdkVersion") {
            let minimum = try root.string("minSdkVersion")
            try root.check(SdkVersion.valid(minimum), "Invalid minSdkVersion")
            minSdkVersion = minimum
        } else { minSdkVersion = nil }
        gameID = try ContentRules.identifier(root, "gameId")
        version = try root.string("version")
        try root.check(ContentRules.matches(version, ContentRules.semver), "Invalid package version")
        platform = root.names.contains("platform") ? try root.string("platform") : nil
        try root.check(platform.map { ["android", "ios", "harmony"].contains($0) } ?? true, "Invalid package platform")
        engineBuildID = schemaVersion == 3 ? try ContentRules.engine(root) : ""
        runtimeAPI = Int(try root.integer("runtimeApiVersion", maximum: Int64(Int32.max)))
        bundle = try ContentRules.identifier(root, "bundleName")
        scene = try ContentRules.identifier(root, "entryScene")
        capabilities = schemaVersion == 3 ? try ContentRules.capabilities(root) : [:]
        let declared = try root.objects("files")
        try root.check(!declared.isEmpty && declared.count < ContentRules.maxEntries, "Invalid package entry count")
        var files: [String: FileSpec] = [:], names: Set<String> = []
        var total = Int64(bytes.count)
        for entry in declared {
            try entry.exact(["path", "size", "sha256"])
            let path = try PackagePaths.validate(entry.string("path"))
            try entry.check(path.hasPrefix("bundle/"), "Manifest cannot declare itself")
            try entry.check(names.insert(PackagePaths.collisionKey(path)).inserted, "Duplicate package path")
            let size = try entry.integer("size", minimum: 0, maximum: ContentRules.maxFile)
            total += size
            try entry.check(total <= ContentRules.maxArchive, "Expanded package exceeds size limit")
            files[path] = FileSpec(path: path, size: size, sha256: try ContentRules.hash(entry, "sha256"))
        }
        try root.check(files["bundle/cc.config.json"] != nil && files["bundle/index.js"] != nil, "Cocos Bundle entry points are missing")
        for path in names {
            var parts = path.components(separatedBy: "/"); parts.removeLast()
            while !parts.isEmpty {
                try root.check(!names.contains(parts.joined(separator: "/")), "Package file shadows a directory")
                parts.removeLast()
            }
        }
        self.files = files
    }
    func requireIdentity(_ selected: CatalogPolicy.Selection, runtimeAPI: Int) throws {
        try SdkVersion.require(EmbeddedSDKBuildInfo.sdkVersion, minimum: minSdkVersion)
        let game = selected.game
        if selected.direct {
            guard gameID == game.id, (platform == nil || platform == "ios") else {
                throw GameError(.packageIntegrity, "Package identity differs from authorized resource")
            }
            return
        }
        guard gameID == game.id, version == game.version, (platform == nil || platform == "ios"),
              bundle == game.bundle, scene == game.scene else {
            throw GameError(.packageIntegrity, "Package identity differs from signed catalog")
        }
    }
}
