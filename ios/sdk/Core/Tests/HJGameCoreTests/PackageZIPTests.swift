import XCTest
import CryptoKit
import zlib
@testable import HJGameCore

final class PackageZIPTests: XCTestCase {
    struct Spec {
        var name = "bundle/index.js"
        var localName: String? = nil
        var data = Data("export const version = 1;".utf8)
        var method = 0
        var flags = 0x800
        var mode = 0x8000
        var declaredSize: Int? = nil
        var crcOverride: UInt32? = nil
        var extra = Data()
        var trailing = Data()
    }
    private static func deflate(_ bytes: Data) throws -> Data {
        var stream = z_stream()
        XCTAssertEqual(deflateInit2_(&stream, 6, Z_DEFLATED, -MAX_WBITS, 8, Z_DEFAULT_STRATEGY, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)), Z_OK)
        defer { deflateEnd(&stream) }
        var output = [UInt8](repeating: 0, count: Int(deflateBound(&stream, uLong(bytes.count))))
        let status = bytes.withUnsafeBytes { input in
            stream.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: Bytef.self).baseAddress); stream.avail_in = uInt(bytes.count)
            return output.withUnsafeMutableBufferPointer { buffer in
                stream.next_out = buffer.baseAddress; stream.avail_out = uInt(buffer.count)
                return zlib.deflate(&stream, Z_FINISH)
            }
        }
        XCTAssertEqual(status, Z_STREAM_END)
        return Data(output.prefix(Int(stream.total_out)))
    }
    private func archive(_ specs: [Spec]) throws -> Data { try Self.makeArchive(specs) }
    static func makeArchive(_ specs: [Spec]) throws -> Data {
        var local = Data(), central = Data()
        for spec in specs {
            let offset = local.count, name = Data(spec.name.utf8), localName = Data((spec.localName ?? spec.name).utf8)
            let compressed = (spec.method == 8 ? try deflate(spec.data) : spec.data) + spec.trailing
            let checksum = spec.crcOverride ?? spec.data.withUnsafeBytes { UInt32(crc32(0, $0.bindMemory(to: Bytef.self).baseAddress, uInt(spec.data.count))) }
            let size = spec.declaredSize ?? spec.data.count, descriptor = spec.flags & 8 != 0
            local.put32(0x04034b50); local.put16(20); local.put16(spec.flags); local.put16(spec.method)
            local.put16(0); local.put16(0); local.put32(descriptor ? 0 : Int(checksum)); local.put32(descriptor ? 0 : compressed.count); local.put32(descriptor ? 0 : size)
            local.put16(localName.count); local.put16(spec.extra.count); local.append(localName); local.append(spec.extra); local.append(compressed)
            if descriptor { local.put32(0x08074b50); local.put32(Int(checksum)); local.put32(compressed.count); local.put32(size) }
            central.put32(0x02014b50); central.put16(0x0314); central.put16(20); central.put16(spec.flags); central.put16(spec.method)
            central.put16(0); central.put16(0); central.put32(Int(checksum)); central.put32(compressed.count); central.put32(size)
            central.put16(name.count); central.put16(spec.extra.count); central.put16(0); central.put16(0); central.put16(0)
            central.put32(spec.mode << 16); central.put32(offset); central.append(name); central.append(spec.extra)
        }
        let offset = local.count
        local.append(central); local.put32(0x06054b50); local.put16(0); local.put16(0); local.put16(specs.count); local.put16(specs.count)
        local.put32(central.count); local.put32(offset); local.put16(0)
        return local
    }
    private func withZIP(_ bytes: Data, token: OperationToken = OperationToken(), _ body: (PackageZIP) throws -> Void) throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("hjgame-zip-unit-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("archive.zip"); try bytes.write(to: url)
        let file = try FileHandle(forReadingFrom: url); defer { try? file.close() }
        try body(PackageZIP(file: file, token: token))
    }
    private func reject(_ spec: Spec, code: HJGameErrorCode = .packageFormat) throws {
        try withZIP(archive([spec])) { zip in
            XCTAssertThrowsError(try { for entry in try zip.entries() { try zip.consume(entry) { _ in } } }()) {
                XCTAssertEqual(($0 as? GameError)?.code, code)
            }
        }
    }
    func testStoredDeflatedEmptyAndDescriptorEntries() throws {
        for method in [0, 8] { for flags in [0x800, 0x808] { for bytes in [Data(), Data(repeating: 65, count: 100000), Data((0..<100000).map { UInt8(truncatingIfNeeded: $0 * 31) })] {
            try withZIP(archive([Spec(data: bytes, method: method, flags: flags)])) { zip in
                let entries = try zip.entries(); XCTAssertEqual(entries.count, 1)
                var actual = Data()
                let hash = try zip.consume(entries[0]) { XCTAssertLessThanOrEqual($0.count, 32768); actual.append($0) }
                XCTAssertEqual(actual, bytes)
                XCTAssertEqual(hash, SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined())
            }
        } } }
    }
    func testInvalidHeadersCompressionEncryptionAndZIP64() throws {
        try reject(Spec(method: 9))
        try reject(Spec(flags: 0x801))
        try reject(Spec(extra: Data([1, 0, 0, 0])))
        try reject(Spec(extra: Data([2, 0, 255, 0])))
        try reject(Spec(localName: "bundle/other.js"))
        try reject(Spec(method: 8, trailing: Data([0])))
    }
    func testSizesCRCAndExecutableMagic() throws {
        try reject(Spec(method: 8, declaredSize: 1))
        try reject(Spec(declaredSize: Int(ContentRules.maxFile) + 1))
        try reject(Spec(crcOverride: 0), code: .packageIntegrity)
        for magic: Int in [0x464c457f, 0x6d736100, 0xfeedfacf, 0xcafebabe, 0x0a786564] {
            var bytes = Data(); bytes.put32(magic)
            try reject(Spec(data: bytes))
        }
    }
    func testDuplicateNamesAliasesAndSpecialFiles() throws {
        for specs in [[Spec(), Spec()], [Spec(name: "bundle/a"), Spec(name: "bundle/A")], [Spec(name: "bundle/a"), Spec(name: "bundle/a/b")]] {
            try withZIP(archive(specs)) { zip in XCTAssertThrowsError(try zip.entries()) }
        }
        try reject(Spec(mode: 0xa000))
        try reject(Spec(name: "bundle/../escape"))
        try reject(Spec(name: "bundle/test.dylib"))
        try reject(Spec(name: "bundle/folder/", data: Data([1]), mode: 0x4000))
        try reject(Spec(name: "bundle/中文.js", flags: 0))
    }
    func testTruncatedAndUnclaimedData() throws {
        let valid = try archive([Spec()])
        for bytes in [valid.dropLast(), valid + Data([0]), Data([0]) + valid, Data(valid.prefix(30))] {
            try withZIP(Data(bytes)) { zip in XCTAssertThrowsError(try zip.entries()) }
        }
    }
    func testCancellationBeforeAndDuringExpansion() throws {
        let token = OperationToken(); token.cancel()
        try withZIP(archive([Spec()]), token: token) { zip in
            XCTAssertThrowsError(try zip.entries()) { XCTAssertEqual(($0 as? GameError)?.code, .cancelled) }
        }
        let active = OperationToken()
        try withZIP(archive([Spec(data: Data(repeating: 1, count: 100000), method: 8)]), token: active) { zip in
            let entry = try XCTUnwrap(zip.entries().first)
            var calls = 0
            XCTAssertThrowsError(try zip.consume(entry) { _ in calls += 1; active.cancel() }) { XCTAssertEqual(($0 as? GameError)?.code, .cancelled) }
            XCTAssertEqual(calls, 1)
        }
    }
    func testCancellationHooksAreOnceAndCanBeDetached() {
        let token = OperationToken(); var calls = 0
        let detached = token.onCancel { calls += 100 }; token.removeHook(detached)
        token.onCancel { calls += 1 }; token.cancel(); token.cancel()
        token.onCancel { calls += 1 }
        XCTAssertEqual(calls, 2)
    }
}

private extension Data {
    mutating func put16(_ value: Int) { append(UInt8(truncatingIfNeeded: value)); append(UInt8(truncatingIfNeeded: value >> 8)) }
    mutating func put32(_ value: Int) { put16(value); put16(value >> 16) }
}
