import Foundation
import CryptoKit
import Darwin

/// App-private POSIX operations, called only on delivery I/O. File locks survive
/// neither process death nor descriptor close; no PID-based stale-owner guessing.
final class ContentDisk {
    let root: URL
    init(_ root: URL) throws {
        self.root = root.standardizedFileURL
        try directory(self.root)
    }
    static func storage(_ message: String) -> GameError { GameError(.storage, message, retryable: true) }
    static func sha(_ bytes: Data) -> String { SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined() }
    func inside(_ url: URL) throws {
        guard url.isFileURL, url.standardizedFileURL.path == url.path,
              url.path == root.path || url.path.hasPrefix(root.path + "/") else { throw Self.storage("Cache path is outside its private root") }
    }
    private func canonical(_ url: URL) throws {
        try inside(url)
        guard url.resolvingSymlinksInPath().path == url.path else { throw Self.storage("Cache path aliases another path") }
    }
    func exists(_ url: URL) throws -> Bool {
        try inside(url)
        var info = stat()
        if lstat(url.path, &info) == 0 { return true }
        if errno == ENOENT { return false }
        throw Self.storage("Cannot inspect cache entry")
    }
    func directory(_ url: URL) throws {
        try canonical(url)
        if mkdir(url.path, 0o700) != 0 && errno != EEXIST { throw Self.storage("Cannot create cache directory") }
        var info = stat()
        guard lstat(url.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR else { throw Self.storage("Cache entry is not a directory") }
    }
    func regular(_ url: URL) throws {
        try canonical(url)
        var info = stat()
        guard lstat(url.path, &info) == 0, info.st_mode & S_IFMT == S_IFREG else { throw Self.storage("Cache entry is not a regular file") }
    }
    func readHandle(_ url: URL) throws -> FileHandle {
        try regular(url)
        let fd = Darwin.open(url.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw Self.storage("Cannot open cache file") }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }
    func newHandle(_ url: URL) throws -> FileHandle {
        try canonical(url.deletingLastPathComponent()); try inside(url)
        let fd = Darwin.open(url.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw Self.storage("Cannot create new cache file") }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }
    func read(_ url: URL, maximum: Int) throws -> Data {
        let file = try readHandle(url); defer { try? file.close() }
        var info = stat()
        guard fstat(file.fileDescriptor, &info) == 0, info.st_size >= 0, info.st_size <= maximum else { throw Self.storage("Cache metadata exceeds its size limit") }
        let bytes = try file.read(upToCount: maximum + 1) ?? Data()
        guard bytes.count == info.st_size else { throw Self.storage("Cache file changed during read") }
        return bytes
    }
    func atomic(_ url: URL, bytes: Data, token: OperationToken) throws {
        try inside(url)
        let parent = url.deletingLastPathComponent(), temporary = parent.appendingPathComponent(".tmp-\(UUID().uuidString)")
        defer { _ = Darwin.unlink(temporary.path) }
        let file = try newHandle(temporary)
        do { try token.check(); try file.write(contentsOf: bytes); try file.synchronize(); try file.close() }
        catch { try? file.close(); throw error }
        try token.check()
        guard Darwin.rename(temporary.path, url.path) == 0 else { throw Self.storage("Cannot commit cache metadata") }
        try sync(parent)
    }
    func move(_ source: URL, to destination: URL, token: OperationToken) throws {
        try canonical(source); try canonical(destination.deletingLastPathComponent()); try inside(destination)
        try token.check()
        // EXCL makes the no-overwrite invariant atomic, including dangling links.
        guard renamex_np(source.path, destination.path, UInt32(RENAME_EXCL)) == 0 else { throw Self.storage("Cannot commit content installation") }
        try sync(destination.deletingLastPathComponent())
        if source.deletingLastPathComponent() != destination.deletingLastPathComponent() { try sync(source.deletingLastPathComponent()) }
    }
    func sync(_ url: URL) throws {
        try canonical(url)
        let fd = Darwin.open(url.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw Self.storage("Cannot open cache directory for sync") }
        defer { Darwin.close(fd) }
        guard fsync(fd) == 0 else { throw Self.storage("Cannot sync cache directory") }
    }
    final class Lease {
        private let mutex = NSLock()
        private var fd: Int32
        fileprivate init(_ fd: Int32) { self.fd = fd }
        func close() {
            mutex.lock(); let closing = fd; fd = -1; mutex.unlock()
            if closing >= 0 { flock(closing, LOCK_UN); Darwin.close(closing) }
        }
        deinit { close() }
    }
    func tryLease(_ url: URL, shared: Bool = false) throws -> Lease? {
        try canonical(url)
        let fd = Darwin.open(url.path, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw Self.storage("Cannot open cache lease") }
        if flock(fd, (shared ? LOCK_SH : LOCK_EX) | LOCK_NB) == 0 { return Lease(fd) }
        let failure = errno; Darwin.close(fd)
        if failure == EWOULDBLOCK || failure == EAGAIN { return nil }
        throw Self.storage("Cannot acquire cache lease")
    }
    func locked<T>(_ token: OperationToken, action: () throws -> T) throws -> T {
        while true {
            try token.check()
            if let lease = try tryLease(root.appendingPathComponent("metadata.lock")) {
                defer { lease.close() }
                try token.check(); return try action()
            }
            // I/O worker only; destroy() never waits on this lock.
            Thread.sleep(forTimeInterval: 0.025)
        }
    }
    func children(_ url: URL) throws -> [URL] {
        try canonical(url)
        // Foundation's URL enumerator may reintroduce /private into /var paths.
        // Keep the already checked parent spelling and append raw entry names;
        // never resolve each child (which would hide a malicious symlink).
        return try FileManager.default.contentsOfDirectory(atPath: url.path).map { url.appendingPathComponent($0) }
    }
    func removeTree(_ url: URL) throws {
        try inside(url)
        guard url.path != root.path else { throw Self.storage("Cannot remove the cache root") }
        var info = stat()
        if lstat(url.path, &info) != 0 {
            if errno == ENOENT { return }; throw Self.storage("Cannot inspect obsolete cache entry")
        }
        if info.st_mode & S_IFMT == S_IFDIR {
            for child in try children(url) { try removeTree(child) }
            guard Darwin.rmdir(url.path) == 0 else { throw Self.storage("Cannot remove obsolete cache directory") }
        } else {
            // unlink the entry itself; never follow links, including broken ones.
            guard Darwin.unlink(url.path) == 0 else { throw Self.storage("Cannot remove obsolete cache file") }
        }
    }
    func bytes(_ url: URL) throws -> Int64 {
        try inside(url)
        var info = stat()
        guard lstat(url.path, &info) == 0 else { throw Self.storage("Cannot measure cache entry") }
        if info.st_mode & S_IFMT == S_IFDIR { return try children(url).reduce(0) { try $0 + bytes($1) } }
        return info.st_mode & S_IFMT == S_IFREG ? info.st_size : 0
    }
}
