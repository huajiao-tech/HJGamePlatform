import Foundation

/// Network and extraction never hold metadata.lock. Shared package leases pin
/// the exact bytes until the owning Runtime has actually released them.
final class PackageStore {
    typealias Transport = (URL, Int64, URL, OperationToken, @escaping (Int64, Int64) throws -> Void) throws -> Void
    typealias State = (HJContentState, Int64, Int64) throws -> Void
    private let disk: ContentDisk, catalogs: CatalogRepository?
    private let quota: Int64, available: () throws -> Int64
    private let staging: URL, packages: URL, lkg: URL, leases: URL
    private static let margin = Int64(16 * 1024 * 1024)

    init(disk: ContentDisk, catalogs: CatalogRepository?, quota: Int64 = 256 * 1024 * 1024, available: (() throws -> Int64)? = nil) {
        self.disk = disk; self.catalogs = catalogs; self.quota = quota
        self.available = available ?? {
            let attributes = try FileManager.default.attributesOfFileSystem(forPath: disk.root.path)
            guard let bytes = attributes[.systemFreeSize] as? NSNumber else { throw ContentDisk.storage("Cannot measure available cache space") }
            return bytes.int64Value
        }
        staging = disk.root.appendingPathComponent("staging"); packages = disk.root.appendingPathComponent("packages")
        lkg = disk.root.appendingPathComponent("lkg"); leases = disk.root.appendingPathComponent("leases")
    }
    final class Installed {
        let selection: CatalogPolicy.Selection, directory: URL, manifest: GameManifest
        private let mutex = NSLock()
        private var lease: ContentDisk.Lease?
        var content: URL { directory.appendingPathComponent("content") }
        init(_ selection: CatalogPolicy.Selection, _ directory: URL, _ manifest: GameManifest, _ lease: ContentDisk.Lease) {
            self.selection = selection; self.directory = directory; self.manifest = manifest; self.lease = lease
        }
        func requireOpen() throws { mutex.lock(); defer { mutex.unlock() }; if lease == nil { throw ContentDisk.storage("Package lease is closed") } }
        func close() { mutex.lock(); let closing = lease; lease = nil; mutex.unlock(); closing?.close() }
        deinit { close() }
    }
    private struct Operation { let directory: URL, payload: URL, lease: ContentDisk.Lease }

    func prepare(_ selected: CatalogPolicy.Selection, token: OperationToken, transport: Transport, state: @escaping State) throws -> Installed {
        try token.check()
        try selected.requireChannel(catalogs?.channel)
        try disk.locked(token) { try initialize(); try recoverLocked() }
        do { if let installed = try open(selected, token: token) { return installed } }
        catch let error as GameError where [.archiveHash, .packageFormat, .packageIntegrity].contains(error.code) {
            try token.check()
            try disk.locked(token) {
                guard let lease = try packageLease(target(selected), shared: false) else { throw error }
                defer { lease.close() }; try token.check(); try disk.removeTree(target(selected))
            }
        }
        let operation = try disk.locked(token) { try reserveLocked(selected, token: token) }
        defer {
            // The cancelled attempt cannot release its ownership until its old
            // provider has returned. If cleanup fails, the next attempt recovers.
            try? disk.locked(OperationToken()) { try disk.removeTree(operation.directory) }
            operation.lease.close()
        }
        try state(.downloading, 0, selected.artifact.size); try token.check()
        let archive = operation.payload.appendingPathComponent("archive.zip")
        try transport(selected.artifact.url, selected.artifact.size, archive, token) { count, total in
            try token.check()
            guard count >= 0, count <= selected.artifact.size, total == selected.artifact.size else {
                throw GameError(.packageIntegrity, "Transport reported invalid package progress")
            }
            try state(.downloading, count, total); try token.check()
        }
        try token.check(); try state(.verifying, selected.artifact.size, selected.artifact.size); try token.check()
        let runtimeAPI = try selected.runtimeAPI
        let manifest = try PackageArchive.extract(archive, to: operation.payload.appendingPathComponent("content"), selected: selected,
                                                  runtimeAPI: runtimeAPI, disk: disk, token: token)
        try state(.installing, selected.artifact.size, selected.artifact.size); try token.check()
        let committed: Installed? = try disk.locked(token) {
            let destination = target(selected)
            try disk.directory(destination.deletingLastPathComponent().deletingLastPathComponent())
            try disk.directory(destination.deletingLastPathComponent())
            if try disk.exists(destination) { return nil }
            let bytes = receipt(selected.direct ? selected.artifact.sha256 : selected.verified.payloadSHA256, direct: selected.direct)
            try disk.atomic(operation.payload.appendingPathComponent("receipt.json"), bytes: bytes, token: token)
            try disk.move(operation.payload, to: destination, token: token)
            // Crash between rename and marker is an unready install, never runnable.
            try disk.atomic(destination.appendingPathComponent("ready"), bytes: bytes, token: token)
            guard let lease = try packageLease(destination, shared: true) else { throw ContentDisk.storage("Cannot lease installed package") }
            do { try token.check(); return Installed(selected, destination, manifest, lease) }
            catch { lease.close(); throw error }
        }
        if let installed = committed { return installed }
        guard let installed = try open(selected, token: token) else { throw ContentDisk.storage("Concurrent package installation did not complete") }
        return installed
    }

    /// Caller must already have admitted a current trusted catalog. This function
    /// must never be called to recover a trust, disabled or compatibility failure.
    func lastKnownGood(_ gameID: String, token: OperationToken) throws -> Installed? {
        guard let catalogs = catalogs else { return nil }
        let selected: CatalogPolicy.Selection? = try disk.locked(token) {
            try initialize()
            let file = lkg.appendingPathComponent(catalogs.lkgName(try safeID(gameID)))
            guard try disk.exists(file) else { return nil }
            let fields = try ContentJSON.read(disk.read(file, maximum: 1024), code: .packageIntegrity)
            try fields.exact(["schemaVersion", "catalogSha256", "version", "archiveSha256"])
            _ = try fields.integer("schemaVersion", minimum: 1, maximum: 1)
            let source = try catalogs.provenance(fields.string("catalogSha256"))
            try CatalogPolicy.requireChannel(source, expected: catalogs.channel)
            let selection = try CatalogPolicy.select(source, gameID: gameID)
            guard try selection.game.version == fields.string("version"), try selection.artifact.sha256 == fields.string("archiveSha256") else {
                throw GameError(.packageIntegrity, "LKG pointer differs from signed catalog")
            }
            return selection
        }
        guard let selected = selected else { return nil }
        return try open(selected, token: token)
    }
    func markReady(_ installed: Installed, token: OperationToken) throws {
        try disk.locked(token) {
            try installed.requireOpen(); try token.check()
            let selection = installed.selection
            if selection.direct { return }
            guard let catalogs = catalogs else { throw ContentDisk.storage("Missing legacy catalog repository") } // Platform resources have no catalog/LKG fallback.
            let data = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "catalogSha256": selection.verified.payloadSHA256,
                "version": selection.game.version, "archiveSha256": selection.artifact.sha256])
            try selection.requireChannel(catalogs.channel)
            try disk.atomic(lkg.appendingPathComponent(catalogs.lkgName(try safeID(selection.game.id))), bytes: data, token: token)
        }
    }
    private func open(_ selected: CatalogPolicy.Selection, token: OperationToken) throws -> Installed? {
        let directory = target(selected)
        let lease: ContentDisk.Lease? = try disk.locked(token) {
            guard try disk.exists(directory), try disk.exists(directory.appendingPathComponent("ready")) else { return nil }
            let receipt = try disk.read(directory.appendingPathComponent("receipt.json"), maximum: 1024)
            guard try receipt == disk.read(directory.appendingPathComponent("ready"), maximum: 1024) else {
                throw GameError(.packageIntegrity, "Ready marker differs from package receipt")
            }
            let fields = try ContentJSON.read(receipt, code: .packageIntegrity)
            let provenanceField = selected.direct ? "resourceSha256" : "catalogSha256"
            try fields.exact(["schemaVersion", provenanceField]); _ = try fields.integer("schemaVersion", minimum: 1, maximum: 1)
            // Share only bytes, never another channel's signing authority.
            // Current selection/LKG carries this channel's verified catalog;
            // verifyInstalled rechecks ZIP hash, manifest and every file below.
            _ = try ContentRules.hash(fields, provenanceField)
            try selected.requireChannel(catalogs?.channel)
            guard let lease = try packageLease(directory, shared: true) else { throw ContentDisk.storage("Package is busy") }; return lease
        }
        guard let lease = lease else { return nil }
        do {
            let manifest = try PackageArchive.verifyInstalled(directory.appendingPathComponent("archive.zip"), directory: directory.appendingPathComponent("content"),
                selected: selected, runtimeAPI: selected.runtimeAPI, disk: disk, token: token)
            try disk.locked(token) {
                try token.check(); try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: directory.appendingPathComponent("ready").path)
            }
            return Installed(selected, directory, manifest, lease)
        } catch { lease.close(); throw error }
    }
    private func initialize() throws { for url in [staging, packages, lkg, leases] { try disk.directory(url) } }
    private func reserveLocked(_ selected: CatalogPolicy.Selection, token: OperationToken) throws -> Operation {
        let reserved = selected.artifact.size + ContentRules.maxArchive + Self.margin
        try reclaimLocked(reserved, protectLkg: !selected.direct)
        guard try usageLocked() + reserved <= quota, try available() >= reserved else { throw ContentDisk.storage("Insufficient content cache space") }
        try token.check()
        let directory = staging.appendingPathComponent(token.id), payload = directory.appendingPathComponent("payload")
        guard try !disk.exists(directory) else { throw ContentDisk.storage("Duplicate content operation ID") }
        try disk.directory(directory)
        guard let lease = try disk.tryLease(directory.appendingPathComponent("operation.lock")) else { throw ContentDisk.storage("Content operation is already in use") }
        do {
            try disk.atomic(directory.appendingPathComponent("reservation.json"), bytes: Data("{\"bytes\":\(reserved)}".utf8), token: token)
            try disk.directory(payload); return Operation(directory: directory, payload: payload, lease: lease)
        } catch { try? disk.removeTree(directory); lease.close(); throw error }
    }
    private func recoverLocked() throws {
        for directory in try disk.children(staging) {
            let values = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            if values.isDirectory != true || values.isSymbolicLink == true { try disk.removeTree(directory); continue }
            if let lease = try disk.tryLease(directory.appendingPathComponent("operation.lock")) {
                defer { lease.close() }; try disk.removeTree(directory)
            }
        }
        for directory in try installedDirectories() {
            if try !disk.exists(directory.appendingPathComponent("ready")) {
                if let lease = try packageLease(directory, shared: false) { defer { lease.close() }; try disk.removeTree(directory) }
            } else { try removeTemporaries(directory) }
        }
        for directory in [disk.root, lkg, disk.root.appendingPathComponent("catalogs")] {
            if try disk.exists(directory) { try removeTemporaries(directory) }
        }
    }
    private func removeTemporaries(_ directory: URL) throws {
        for file in try disk.children(directory) where file.lastPathComponent.hasPrefix(".tmp-") { try disk.removeTree(file) }
    }
    private func reclaimLocked(_ reserved: Int64, protectLkg: Bool) throws {
        var protected: Set<String> = []
        for pointer in try (protectLkg ? disk.children(lkg) : []) where !pointer.lastPathComponent.hasPrefix(".tmp-") {
            let fields = try ContentJSON.read(disk.read(pointer, maximum: 1024), code: .packageIntegrity)
            protected.insert(try ContentRules.hash(fields, "archiveSha256"))
        }
        let directories = try installedDirectories().map { directory -> (URL, Date) in
            let date = try directory.appendingPathComponent("ready").resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate ?? .distantPast
            return (directory, date)
        }.sorted { $0.1 < $1.1 }
        for (directory, _) in directories {
            if try usageLocked() + reserved <= quota, try available() >= reserved { break }
            if protected.contains(directory.lastPathComponent) { continue }
            if let lease = try packageLease(directory, shared: false) { defer { lease.close() }; try disk.removeTree(directory) }
        }
    }
    private func usageLocked() throws -> Int64 {
        var sum: Int64 = 0
        for child in try disk.children(disk.root) where child.path != staging.path { sum += try disk.bytes(child) }
        for directory in try disk.children(staging) {
            let file = directory.appendingPathComponent("reservation.json"), size = try disk.bytes(directory)
            if try disk.exists(file) {
                let fields = try ContentJSON.read(disk.read(file, maximum: 1024), code: .storage)
                try fields.exact(["bytes"])
                sum += max(size, try fields.integer("bytes", maximum: ContentRules.maxArchive * 2 + Self.margin))
            } else { sum += size }
        }
        return sum
    }
    private func installedDirectories() throws -> [URL] {
        var result: [URL] = []
        for game in try disk.children(packages) {
            try disk.directory(game)
            for version in try disk.children(game) {
                try disk.directory(version)
                for hash in try disk.children(version) { try disk.directory(hash); result.append(hash) }
            }
        }
        return result
    }
    private func target(_ selected: CatalogPolicy.Selection) -> URL {
        packages.appendingPathComponent(selected.game.id).appendingPathComponent(selected.game.version).appendingPathComponent(selected.artifact.sha256)
    }
    private func packageLease(_ directory: URL, shared: Bool) throws -> ContentDisk.Lease? {
        let relative = String(directory.path.dropFirst(packages.path.count + 1))
        return try disk.tryLease(leases.appendingPathComponent(ContentDisk.sha(Data(relative.utf8)) + ".lock"), shared: shared)
    }
    private func receipt(_ hash: String, direct: Bool) -> Data { Data("{\"schemaVersion\":1,\"\(direct ? "resourceSha256" : "catalogSha256")\":\"\(hash)\"}".utf8) }
    private func safeID(_ id: String) throws -> String {
        guard ContentRules.matches(id, "[A-Za-z0-9_.-]{1,128}"), id != ".", id != ".." else { throw GameError(.packageFormat, "Invalid game ID") }; return id
    }
}
