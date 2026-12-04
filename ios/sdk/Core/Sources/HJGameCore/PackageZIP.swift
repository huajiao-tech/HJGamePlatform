import Foundation
import CryptoKit
import zlib

/// Bounded, single-disk Store/Deflate ZIP reader. No platform extractor reinterprets
/// filenames, link attributes or descriptors after these checks.
final class PackageZIP {
    struct Entry {
        let name: String, path: String
        let directory: Bool
        let flags: Int, method: Int, version: Int
        let crc: Int64, compressed: Int64, size: Int64, localOffset: Int64
        var dataOffset: Int64 = 0
    }
    private let file: FileHandle
    private let token: OperationToken
    init(file: FileHandle, token: OperationToken) { self.file = file; self.token = token }
    private func require(_ value: Bool, _ message: String) throws { if !value { throw GameError(.packageFormat, message) } }
    private func read(_ count: Int) throws -> Data {
        if count == 0 { return Data() }
        guard let data = try file.read(upToCount: count), data.count == count else { throw GameError(.packageFormat, "Truncated ZIP") }
        return data
    }
    private func position() throws -> Int64 { Int64(try file.offset()) }
    private func seek(_ position: Int64) throws { try file.seek(toOffset: UInt64(position)) }
    func entries() throws -> [Entry] {
        try token.check()
        let length = Int64(try file.seekToEnd())
        try require((22...ContentRules.maxArchive).contains(length), "Invalid ZIP length")
        let tailStart = max(0, length - 65557)
        try seek(tailStart)
        let tail = try read(Int(length - tailStart))
        guard let end = stride(from: tail.count - 22, through: 0, by: -1).first(where: {
            tail.u32($0) == 0x06054b50 && $0 + 22 + tail.u16($0 + 20) == tail.count
        }) else { throw GameError(.packageFormat, "ZIP end directory is missing") }
        try require(tail.u16(end + 4) == 0 && tail.u16(end + 6) == 0, "Split ZIP is forbidden")
        let count = tail.u16(end + 10)
        try require((1...ContentRules.maxEntries).contains(count) && count == tail.u16(end + 8), "Invalid ZIP entry count")
        let directorySize = tail.u32(end + 12), directoryOffset = tail.u32(end + 16)
        let directoryEnd = directoryOffset + directorySize
        try require(directoryOffset > 0 && directoryEnd == tailStart + Int64(end), "Invalid ZIP directory bounds")
        try seek(directoryOffset)
        var entries: [Entry] = [], paths: [String: Bool] = [:], expanded: Int64 = 0
        for _ in 0..<count {
            try token.check()
            try require(position() + 46 <= directoryEnd, "Truncated ZIP directory")
            let header = try read(46)
            try require(header.u32(0) == 0x02014b50, "Invalid ZIP directory record")
            let flags = header.u16(8), method = header.u16(10), version = header.u16(6)
            try require(method == 0 || method == 8, "Unsupported ZIP compression")
            try require((10...20).contains(version) && (method == 0 || version == 20), "Unsupported ZIP version")
            let allowed = 0x800 | 8 | (method == 8 ? 6 : 0)
            try require(flags & ~allowed == 0, "Encrypted or unsupported ZIP flags")
            let compressed = header.u32(20), size = header.u32(24)
            try require(size <= ContentRules.maxFile && compressed <= ContentRules.maxArchive, "ZIP file exceeds size limit")
            try require(method != 0 || compressed == size, "Stored ZIP size mismatch")
            expanded += size
            try require(expanded <= ContentRules.maxArchive, "Expanded ZIP exceeds size limit")
            try require(header.u16(34) == 0, "Split ZIP entry is forbidden")
            let nameLength = header.u16(28), extraLength = header.u16(30), commentLength = header.u16(32)
            try require(nameLength > 0 && position() + Int64(nameLength + extraLength + commentLength) <= directoryEnd, "Invalid ZIP variable fields")
            let rawName = try read(nameLength)
            try require(flags & 0x800 != 0 || rawName.allSatisfy { $0 < 128 }, "Ambiguous ZIP filename encoding")
            guard let name = String(data: rawName, encoding: .utf8) else { throw GameError(.packageFormat, "Invalid UTF-8 ZIP name") }
            let directory = name.hasSuffix("/"), path = try PackagePaths.validate(name, directory: name.hasSuffix("/"))
            let key = PackagePaths.collisionKey(path)
            try require(paths[key] == nil, "Duplicate ZIP path"); paths[key] = directory
            let external = header.u32(38), type = (external >> 16) & 0xf000
            try require(type == 0 || type == (directory ? 0x4000 : 0x8000), "ZIP links and special files are forbidden")
            try require(external & 0x10 == 0 || directory, "Inconsistent ZIP directory attribute")
            try require(!directory || (size == 0 && header.u32(16) == 0), "ZIP directory contains data")
            try validateExtra(read(extraLength))
            try seek(position() + Int64(commentLength))
            entries.append(Entry(name: name, path: path, directory: directory, flags: flags, method: method, version: version,
                                 crc: header.u32(16), compressed: compressed, size: size, localOffset: header.u32(42)))
        }
        try require(position() == directoryEnd, "Unexpected ZIP directory data")
        for path in paths.keys {
            var parent = path.components(separatedBy: "/"); parent.removeLast()
            while !parent.isEmpty {
                try require(paths[parent.joined(separator: "/")] != false, "ZIP file shadows a directory")
                parent.removeLast()
            }
        }
        entries.sort { $0.localOffset < $1.localOffset }
        try require(entries[0].localOffset == 0, "Self-extracting ZIP is forbidden")
        for index in entries.indices {
            try token.check()
            let entry = entries[index], next = index + 1 < entries.count ? entries[index + 1].localOffset : directoryOffset
            try require(entry.localOffset + 30 <= next && next <= directoryOffset, "Overlapping ZIP entries")
            try seek(entry.localOffset)
            let local = try read(30)
            try require(local.u32(0) == 0x04034b50 && local.u16(4) == entry.version && local.u16(6) == entry.flags && local.u16(8) == entry.method, "ZIP local header differs from directory")
            let nameLength = local.u16(26), extraLength = local.u16(28)
            try require(position() + Int64(nameLength + extraLength) <= next, "Truncated ZIP local fields")
            try require(read(nameLength) == Data(entry.name.utf8), "ZIP local filename differs from directory")
            try validateExtra(read(extraLength))
            entries[index].dataOffset = try position()
            let dataEnd = entries[index].dataOffset + entry.compressed
            try require(dataEnd <= next, "ZIP compressed data overlaps another record")
            let descriptor = entry.flags & 8 != 0
            let expected = [entry.crc, entry.compressed, entry.size], localValues = [local.u32(14), local.u32(18), local.u32(22)]
            try require(zip(expected, localValues).allSatisfy { $0 == $1 || (descriptor && $1 == 0) }, "ZIP local sizes or CRC differ from directory")
            if descriptor {
                let size = next - dataEnd
                try require(size == 12 || size == 16, "Invalid ZIP data descriptor size")
                try seek(dataEnd)
                let record = try read(Int(size)), start = size == 16 ? 4 : 0
                try require(start == 0 || record.u32(0) == 0x08074b50, "Invalid ZIP data descriptor")
                try require(expected.indices.allSatisfy { record.u32(start + 4 * $0) == expected[$0] }, "ZIP data descriptor differs from directory")
            } else { try require(dataEnd == next, "Unclaimed ZIP data") }
        }
        return entries
    }

    /// The sink only receives bounded chunks. No allocation follows an untrusted expanded size.
    @discardableResult func consume(_ entry: Entry, sink: (Data) throws -> Void) throws -> String {
        try token.check(); try seek(entry.dataOffset)
        var digest = SHA256(), checksum = crc32(0, nil, 0), prefix = Data(), written: Int64 = 0
        func emit(_ data: Data) throws {
            try token.check()
            written += Int64(data.count)
            try require(written <= entry.size && written <= ContentRules.maxFile, "ZIP entry expands beyond declared limit")
            prefix.append(data.prefix(max(0, 8 - prefix.count)))
            checksum = data.withUnsafeBytes { crc32(checksum, $0.bindMemory(to: Bytef.self).baseAddress, uInt(data.count)) }
            digest.update(data: data)
            try sink(data); try token.check()
        }
        var remaining = entry.compressed
        if entry.method == 0 {
            while remaining > 0 {
                try token.check()
                let data = try read(Int(min(32768, remaining))); remaining -= Int64(data.count)
                try emit(data)
            }
        } else {
            var stream = z_stream()
            try require(inflateInit2_(&stream, -MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK, "Cannot initialize deflate")
            defer { inflateEnd(&stream) }
            var finished = false
            while !finished {
                try token.check(); try require(remaining > 0, "Truncated deflate stream")
                let input = try read(Int(min(32768, remaining))); remaining -= Int64(input.count)
                try input.withUnsafeBytes { raw in
                    stream.next_in = UnsafeMutablePointer(mutating: raw.bindMemory(to: Bytef.self).baseAddress)
                    stream.avail_in = uInt(input.count)
                    repeat {
                        try token.check()
                        var output = [UInt8](repeating: 0, count: 32768)
                        let before = stream.avail_in
                        let status = output.withUnsafeMutableBufferPointer { buffer -> Int32 in
                            stream.next_out = buffer.baseAddress; stream.avail_out = uInt(buffer.count)
                            return inflate(&stream, Z_NO_FLUSH)
                        }
                        try require(status == Z_OK || status == Z_STREAM_END, "Invalid deflate stream")
                        let count = output.count - Int(stream.avail_out)
                        if count > 0 { try emit(Data(output.prefix(count))) }
                        finished = status == Z_STREAM_END
                        try require(finished || count > 0 || stream.avail_in < before, "Deflate stream made no progress")
                        if finished { break }
                    } while stream.avail_in > 0 || stream.avail_out == 0
                }
            }
            try require(remaining == 0 && stream.avail_in == 0 && Int64(stream.total_in) == entry.compressed, "Trailing deflate data")
        }
        try require(written == entry.size, "ZIP entry size mismatch")
        guard Int64(checksum) == entry.crc else { throw GameError(.packageIntegrity, "ZIP entry CRC mismatch") }
        let native: Set<Int64> = [0x464c457f, 0x0a786564, 0x78656463, 0x6d736100, 0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca]
        try require(prefix.count < 4 || !native.contains(prefix.u32(0)), "Package contains native executable content")
        try token.check()
        return digest.finalize().map { String(format: "%02x", $0) }.joined()
    }
    private func validateExtra(_ bytes: Data) throws {
        var offset = 0
        while offset < bytes.count {
            try require(offset + 4 <= bytes.count, "Truncated ZIP extra field")
            let id = bytes.u16(offset), size = bytes.u16(offset + 2)
            try require(id != 1 && id != 0x9901, "ZIP64 and encrypted ZIP are forbidden")
            offset += 4 + size
            try require(offset <= bytes.count, "Truncated ZIP extra field")
        }
    }
}

private extension Data {
    func u16(_ offset: Int) -> Int { Int(self[startIndex + offset]) | (Int(self[startIndex + offset + 1]) << 8) }
    func u32(_ offset: Int) -> Int64 { Int64(u16(offset)) | (Int64(u16(offset + 2)) << 16) }
}
