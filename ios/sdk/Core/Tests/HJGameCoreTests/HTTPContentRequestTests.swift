import XCTest
@testable import HJGameCore

private final class ContentProtocol: URLProtocol {
    static var handler: ((ContentProtocol) -> Void)?
    private let lock = NSLock()
    private var stopped = false
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "content.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { Self.handler?(self) }
    override func stopLoading() { lock.lock(); stopped = true; lock.unlock() }
    func respond(_ status: Int = 200, headers: [String: String] = [:]) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!, cacheStoragePolicy: .notAllowed)
    }
    func chunk(_ data: Data, finish: Bool = false) {
        lock.lock(); defer { lock.unlock() }; guard !stopped else { return }
        client?.urlProtocol(self, didLoad: data)
        if finish { client?.urlProtocolDidFinishLoading(self) }
    }
}

final class HTTPContentRequestTests: XCTestCase {
    private let url = URL(string: "https://content.invalid/catalog")!
    override func tearDown() { ContentProtocol.handler = nil }
    private func config() -> URLSessionConfiguration {
        let config = HTTPContentRequest.configuration(); config.protocolClasses = [ContentProtocol.self]; return config
    }
    private func work<T>(_ body: @escaping () throws -> T) throws -> T {
        let completed = expectation(description: "HTTP worker completed"), mutex = NSLock()
        var result: Result<T, Error>?
        DispatchQueue.global().async {
            let value = Result(catching: body); mutex.lock(); result = value; mutex.unlock(); completed.fulfill()
        }
        wait(for: [completed], timeout: 5)
        mutex.lock(); defer { mutex.unlock() }; return try XCTUnwrap(result).get()
    }
    private func failure(_ code: HJGameErrorCode, _ body: @escaping () throws -> Void) {
        XCTAssertThrowsError(try work(body)) { XCTAssertEqual(($0 as? GameError)?.code, code) }
    }
    func testEphemeralClientDoesNotUseHostCredentialsOrCache() throws {
        let config = config()
        XCTAssertNil(config.urlCache); XCTAssertNil(config.urlCredentialStorage); XCTAssertNil(config.httpCookieStorage)
        XCTAssertFalse(config.httpShouldSetCookies); XCTAssertEqual(config.timeoutIntervalForResource, .greatestFiniteMagnitude)
        ContentProtocol.handler = { request in
            XCTAssertNil(request.request.value(forHTTPHeaderField: "Cookie")); XCTAssertNil(request.request.value(forHTTPHeaderField: "Authorization"))
            XCTAssertEqual(request.request.value(forHTTPHeaderField: "Accept-Encoding"), "identity")
            request.respond(); request.chunk(Data("catalog".utf8), finish: true)
        }
        XCTAssertEqual(try work { try HTTPContentRequest.catalog(self.url, maximum: 32, token: OperationToken(), configuration: config) }, Data("catalog".utf8))
    }
    func testCatalogLimitAndCompressedTransferAreRejected() {
        ContentProtocol.handler = { request in request.respond(); request.chunk(Data(repeating: 1, count: 33), finish: true) }
        failure(.catalogFormat) { _ = try HTTPContentRequest.catalog(self.url, maximum: 32, token: OperationToken(), configuration: self.config()) }
        ContentProtocol.handler = { request in request.respond(headers: ["Content-Encoding": "gzip"]); request.chunk(Data([1]), finish: true) }
        failure(.catalogFormat) { _ = try HTTPContentRequest.catalog(self.url, maximum: 32, token: OperationToken(), configuration: self.config()) }
    }
    func testHTTPUnavailableIsRetryableButRedirectIsNot() {
        for status in [302, 404, 503] {
            ContentProtocol.handler = { request in request.respond(status); request.chunk(Data(), finish: true) }
            XCTAssertThrowsError(try work { try HTTPContentRequest.catalog(self.url, maximum: 32, token: OperationToken(), configuration: self.config()) }) {
                XCTAssertEqual(($0 as? GameError)?.code, .catalogNetwork); XCTAssertEqual(($0 as? GameError)?.retryable, status == 503)
            }
        }
    }
    func testInsecureOrCredentialedURLIsRejectedBeforeConnection() {
        ContentProtocol.handler = { _ in XCTFail("Unsafe URL must not start") }
        for url in ["http://content.invalid/a", "https://user:password@content.invalid/a"] {
            failure(.catalogNetwork) { _ = try HTTPContentRequest.catalog(URL(string: url)!, maximum: 32, token: OperationToken(), configuration: self.config()) }
        }
    }
    func testConnectDeadlineAndFoundationIdleError() {
        ContentProtocol.handler = { _ in }
        failure(.catalogNetwork) { _ = try HTTPContentRequest.catalog(self.url, maximum: 32, token: OperationToken(), configuration: self.config(), connectTimeout: 0.1, idleTimeout: 0.1) }
        // URLProtocol replaces CFNetwork; inject its timeout result here. The
        // real idle clock still needs a TLS server/device integration test.
        ContentProtocol.handler = { request in
            request.respond(); request.chunk(Data([1]))
            request.client?.urlProtocol(request, didFailWithError: URLError(.timedOut))
        }
        failure(.catalogNetwork) { _ = try HTTPContentRequest.catalog(self.url, maximum: 32, token: OperationToken(), configuration: self.config(), connectTimeout: 0.1, idleTimeout: 0.1) }
    }
    func testCancellationWaitsForNetworkCompletion() {
        let token = OperationToken()
        ContentProtocol.handler = { request in request.respond(); token.cancel() }
        failure(.cancelled) { _ = try HTTPContentRequest.catalog(self.url, maximum: 32, token: token, configuration: self.config()) }
        let cancelled = OperationToken(); cancelled.cancel()
        failure(.cancelled) { _ = try HTTPContentRequest.catalog(self.url, maximum: 32, token: cancelled, configuration: self.config()) }
    }
    func testContinuousProgressHasNoShortTotalDeadline() throws {
        ContentProtocol.handler = { request in
            request.respond()
            for part in 0..<8 {
                DispatchQueue.global().asyncAfter(deadline: .now() + Double(part) * 0.06) { request.chunk(Data([1]), finish: part == 7) }
            }
        }
        let bytes = try work { try HTTPContentRequest.catalog(self.url, maximum: 32, token: OperationToken(), configuration: self.config(), connectTimeout: 2, idleTimeout: 0.15) }
        XCTAssertEqual(bytes.count, 8) // Total duration > idle deadline; never use a delegate-chunk total timer.
    }
    func testDownloadSizeProgressAndCancellation() throws {
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("hjgame-http-unit-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        ContentProtocol.handler = { request in request.respond(headers: ["Content-Length": "3"]); request.chunk(Data([1, 2, 3]), finish: true) }
        let target = root.appendingPathComponent("valid.zip")
        try work { try HTTPContentRequest.download(self.url, size: 3, target: target, token: OperationToken(), configuration: self.config()) { count, total in XCTAssertEqual(count, 3); XCTAssertEqual(total, 3) } }
        XCTAssertEqual(try Data(contentsOf: target), Data([1, 2, 3]))
        failure(.storage) { try HTTPContentRequest.download(self.url, size: 3, target: target, token: OperationToken(), configuration: self.config()) { _, _ in } }
        let token = OperationToken()
        failure(.cancelled) { try HTTPContentRequest.download(self.url, size: 3, target: root.appendingPathComponent("cancel.zip"), token: token, configuration: self.config()) { _, _ in token.cancel() } }
        ContentProtocol.handler = { request in request.respond(); request.chunk(Data([1, 2]), finish: true) }
        failure(.packageIntegrity) { try HTTPContentRequest.download(self.url, size: 3, target: root.appendingPathComponent("truncated.zip"), token: OperationToken(), configuration: self.config()) { _, _ in } }
        ContentProtocol.handler = { request in request.respond(); request.chunk(Data([1, 2, 3, 4]), finish: true) }
        failure(.packageIntegrity) { try HTTPContentRequest.download(self.url, size: 3, target: root.appendingPathComponent("large.zip"), token: OperationToken(), configuration: self.config()) { _, _ in } }
    }
    func testHTTPNeverBlocksMainThread() {
        XCTAssertThrowsError(try HTTPContentRequest.catalog(url, maximum: 32, token: OperationToken())) { XCTAssertEqual(($0 as? GameError)?.code, .wrongThread) }
    }
}
