import Foundation
import CryptoKit

enum PackageArchive {
    /// Destination must be a new directory under an operation lease; this method
    /// never publishes ready/LKG, replaces an install or removes a caller path.
    static func extract(_ archive: URL, to destination: URL, selected: CatalogPolicy.Selection, runtimeAPI: Int,
                        disk: ContentDisk, token: OperationToken) throws -> GameManifest {
        try process(archive, destination: destination, selected: selected, runtimeAPI: runtimeAPI, disk: disk, token: token, installing: true)
    }
    static func verifyInstalled(_ archive: URL, directory: URL, selected: CatalogPolicy.Selection, runtimeAPI: Int,
                                disk: ContentDisk, token: OperationToken) throws -> GameManifest {
        try process(archive, destination: directory, selected: selected, runtimeAPI: runtimeAPI, disk: disk, token: token, installing: false)
    }
    private static func process(_ archive: URL, destination: URL, selected: CatalogPolicy.Selection, runtimeAPI: Int,
                                disk: ContentDisk, token: OperationToken, installing: Bool) throws -> GameManifest {
        do {
            try token.check()
            let file = try disk.readHandle(archive); defer { try? file.close() }
            let artifact = selected.artifact
            guard (1...ContentRules.maxArchive).contains(artifact.size), try file.seekToEnd() == artifact.size else {
                throw GameError(.packageIntegrity, "Downloaded package size differs from catalog", retryable: true)
            }
            try file.seek(toOffset: 0)
            var digest = SHA256(), remaining = artifact.size
            while remaining > 0 {
                try token.check()
                let expected = Int(min(32768, remaining)), chunk = try file.read(upToCount: expected) ?? Data()
                guard chunk.count == expected else { throw GameError(.packageIntegrity, "Downloaded package was truncated", retryable: true) }
                digest.update(data: chunk); remaining -= Int64(chunk.count)
            }
            let hash = digest.finalize().map { String(format: "%02x", $0) }.joined()
            guard hash == artifact.sha256 else { throw GameError(.archiveHash, "Downloaded package hash is invalid", retryable: true) }
            let zip = PackageZIP(file: file, token: token), entries = try zip.entries()
            guard let manifestEntry = entries.first(where: { $0.name == "manifest.json" }) else { throw GameError(.packageFormat, "Package manifest is missing") }
            var bytes = Data()
            try zip.consume(manifestEntry) { bytes.append($0) }
            let manifest = try GameManifest(bytes)
            try manifest.requireIdentity(selected, runtimeAPI: runtimeAPI)
            let files = entries.filter { !$0.directory && $0.name != "manifest.json" }
            guard Set(files.map(\.path)) == Set(manifest.files.keys), files.allSatisfy({ $0.size == manifest.files[$0.path]?.size }) else {
                throw GameError(.packageFormat, "ZIP files differ from manifest")
            }
            for entry in entries where entry.directory {
                guard files.contains(where: { $0.path.hasPrefix(entry.path + "/") }) else { throw GameError(.packageFormat, "Undeclared empty ZIP directory") }
                try zip.consume(entry) { _ in throw GameError(.packageFormat, "Nonempty ZIP directory") }
            }
            try token.check()
            if installing {
                guard try !disk.exists(destination) else { throw ContentDisk.storage("Staging destination already exists") }
                try disk.directory(destination)
                try writeNew(destination, path: "manifest.json", disk: disk, token: token) { try $0.write(contentsOf: bytes) }
            } else {
                try requireInstalledTree(destination, expected: Set(manifest.files.keys).union(["manifest.json"]), disk: disk)
                guard try disk.read(destination.appendingPathComponent("manifest.json"), maximum: Int(ContentRules.maxFile)) == bytes else {
                    throw GameError(.packageIntegrity, "Installed manifest differs from signed archive")
                }
            }
            for entry in files {
                try token.check()
                let hash: String
                if installing {
                    var extractedHash = ""
                    try writeNew(destination, path: entry.path, disk: disk, token: token) { output in
                        extractedHash = try zip.consume(entry) { try output.write(contentsOf: $0) }
                    }
                    hash = extractedHash
                } else {
                    let input = try disk.readHandle(destination.appendingPathComponent(entry.path)); defer { try? input.close() }
                    hash = try zip.consume(entry) { expected in
                        guard try input.read(upToCount: expected.count) == expected else { throw GameError(.packageIntegrity, "Installed file differs from signed archive") }
                    }
                    guard (try input.read(upToCount: 1) ?? Data()).isEmpty else { throw GameError(.packageIntegrity, "Installed file has extra bytes") }
                }
                guard hash == manifest.files[entry.path]?.sha256 else { throw GameError(.packageIntegrity, "Package file hash differs from manifest") }
            }
            guard try file.seekToEnd() == artifact.size else { throw GameError(.packageIntegrity, "Archive changed during verification") }
            if installing { try syncTree(destination, disk: disk) }
            try token.check(); return manifest
        } catch let error as GameError { throw error }
        catch { try token.check(); throw ContentDisk.storage("Package storage failed") }
    }
    private static func writeNew(_ root: URL, path: String, disk: ContentDisk, token: OperationToken, write: (FileHandle) throws -> Void) throws {
        try token.check()
        var parent = root
        for part in path.components(separatedBy: "/").dropLast() {
            parent.appendPathComponent(part, isDirectory: true); try disk.directory(parent)
        }
        let file = try disk.newHandle(root.appendingPathComponent(path)); defer { try? file.close() }
        try write(file); try token.check(); try file.synchronize()
    }
    private static func requireInstalledTree(_ root: URL, expected: Set<String>, disk: ContentDisk) throws {
        var found: Set<String> = [], count = 0
        func visit(_ url: URL) throws {
            count += 1
            guard count <= ContentRules.maxEntries * 32, url.resolvingSymlinksInPath().path == url.path else { throw GameError(.packageIntegrity, "Invalid installed content tree") }
            let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard values.isSymbolicLink != true else { throw GameError(.packageIntegrity, "Installed content contains a link") }
            if values.isDirectory == true {
                for child in try disk.children(url) { try visit(child) }
            } else {
                try disk.regular(url); found.insert(String(url.path.dropFirst(root.path.count + 1)))
            }
        }
        guard try disk.exists(root), try root.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true else {
            throw GameError(.packageIntegrity, "Installed content directory is missing")
        }
        try visit(root)
        guard found == expected else { throw GameError(.packageIntegrity, "Installed files differ from signed archive") }
    }
    private static func syncTree(_ root: URL, disk: ContentDisk) throws {
        for child in try disk.children(root) where try child.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true {
            try syncTree(child, disk: disk)
        }
        try disk.sync(root)
    }
}
