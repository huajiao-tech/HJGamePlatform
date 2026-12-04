import Foundation
import Darwin

/// One request/session per operation. All delegate state is confined to queue;
/// synchronous callers are SDK I/O workers, never UIKit's main queue.
final class HTTPContentRequest: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let code: HJGameErrorCode, token: OperationToken, limit: Int64, exact: Bool
    private let output: FileHandle?, progress: (Int64, Int64) throws -> Void
    private let queue = DispatchQueue(label: "dev.gameplatform.content.http")
    private let complete = DispatchSemaphore(value: 0)
    private var timer: DispatchSourceTimer?, task: URLSessionDataTask?
    private var failure: Error?, data = Data(), received: Int64 = 0, accepted = false, finished = false
    private let connectTimeout: TimeInterval, idleTimeout: TimeInterval

    static func configuration() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil; config.httpCookieStorage = nil; config.urlCredentialStorage = nil
        config.httpShouldSetCookies = false; config.httpCookieAcceptPolicy = .never
        config.requestCachePolicy = .reloadIgnoringLocalCacheData; config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = 30
        // Only connect/idle deadlines are SDK limits; no download total deadline.
        config.timeoutIntervalForResource = .greatestFiniteMagnitude
        config.httpAdditionalHeaders = ["Accept-Encoding": "identity", "User-Agent": "HJGameSDK/1"]
        return config
    }
    static func catalog(_ url: URL, maximum: Int, token: OperationToken, configuration: URLSessionConfiguration? = nil,
                        connectTimeout: TimeInterval = 10, idleTimeout: TimeInterval = 30) throws -> Data {
        guard (1...512 * 1024).contains(maximum) else { throw GameError(.catalogFormat, "Invalid catalog size limit") }
        return try HTTPContentRequest(code: .catalogNetwork, token: token, limit: Int64(maximum), exact: false, output: nil, progress: { _, _ in },
            connectTimeout: connectTimeout, idleTimeout: idleTimeout).run(url, configuration: configuration ?? self.configuration())
    }
    static func download(_ url: URL, size: Int64, target: URL, token: OperationToken, configuration: URLSessionConfiguration? = nil,
                         connectTimeout: TimeInterval = 10, idleTimeout: TimeInterval = 30, progress: @escaping (Int64, Int64) throws -> Void) throws {
        try token.check()
        guard size > 0, size <= ContentRules.maxArchive, target.isFileURL, target.standardizedFileURL.path == target.path,
              target.deletingLastPathComponent().resolvingSymlinksInPath().path == target.deletingLastPathComponent().path else {
            throw ContentDisk.storage("Invalid download staging target")
        }
        let fd = Darwin.open(target.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw ContentDisk.storage("Cannot create download staging file") }
        let output = FileHandle(fileDescriptor: fd, closeOnDealloc: true); defer { try? output.close() }
        _ = try HTTPContentRequest(code: .network, token: token, limit: size, exact: true, output: output, progress: progress,
            connectTimeout: connectTimeout, idleTimeout: idleTimeout).run(url, configuration: configuration ?? self.configuration())
        try token.check(); try output.synchronize()
    }
    private init(code: HJGameErrorCode, token: OperationToken, limit: Int64, exact: Bool, output: FileHandle?, progress: @escaping (Int64, Int64) throws -> Void,
                 connectTimeout: TimeInterval, idleTimeout: TimeInterval) {
        self.code = code; self.token = token; self.limit = limit; self.exact = exact; self.output = output; self.progress = progress
        self.connectTimeout = connectTimeout; self.idleTimeout = idleTimeout
    }
    private func run(_ url: URL, configuration: URLSessionConfiguration) throws -> Data {
        guard !Thread.isMainThread else { throw GameError(.wrongThread, "Content HTTP must run on an I/O queue") }
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.scheme == "https", parts.host?.isEmpty == false,
              parts.user == nil, parts.password == nil else { throw GameError(code, "Content URL must be credential-free HTTPS") }
        try token.check()
        let delegate = OperationQueue(); delegate.maxConcurrentOperationCount = 1; delegate.underlyingQueue = queue
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegate)
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: idleTimeout)
        request.httpShouldHandleCookies = false; request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        let task = session.dataTask(with: request); self.task = task
        let handler = token.onCancel { [weak self] in self?.queue.async { [weak self] in self?.stop(GameError(.cancelled, "Content operation cancelled")) } }
        defer { token.removeHook(handler); session.invalidateAndCancel(); self.task = nil }
        queue.async { [self] in
            if token.isCancelled { task.cancel() } else { arm(connectTimeout); task.resume() }
        }
        complete.wait() // didComplete, including cancellation, precedes file/session ownership release.
        try token.check()
        if let failure = failure { throw failure }
        return data
    }
    private func arm(_ seconds: TimeInterval) {
        timer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue); self.timer = timer
        timer.schedule(deadline: .now() + seconds)
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }; self.stop(GameError(self.code, "Content network timed out", retryable: true))
        }
        timer.resume()
    }
    private func stop(_ error: Error) {
        guard !finished else { return }
        if failure == nil { failure = error }; timer?.cancel(); timer = nil; task?.cancel()
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        stop(GameError(code, "Content redirects are not allowed")); completionHandler(nil)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust { completionHandler(.performDefaultHandling, nil) }
        else { stop(GameError(code, "Content credentials are not supported")); completionHandler(.cancelAuthenticationChallenge, nil) }
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard failure == nil, !token.isCancelled else { completionHandler(.cancel); return }
        guard let response = response as? HTTPURLResponse, response.statusCode == 200 else {
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            stop(GameError(code, "Content HTTP request failed", retryable: status == 408 || status == 429 || status >= 500)); completionHandler(.cancel); return
        }
        let encoding = response.value(forHTTPHeaderField: "Content-Encoding")?.lowercased()
        guard encoding == nil || encoding == "identity", response.expectedContentLength < 0 ||
                (exact ? response.expectedContentLength == limit : response.expectedContentLength <= limit) else {
            stop(GameError(exact ? .packageIntegrity : .catalogFormat, "Content response size or encoding is invalid")); completionHandler(.cancel); return
        }
        // Foundation resets the request timeout on received transport bytes.
        // Delegate chunks can be coalesced, so a second timer here would falsely
        // reject a slow but continuously transferring package.
        accepted = true; timer?.cancel(); timer = nil; completionHandler(.allow)
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive bytes: Data) {
        guard failure == nil, !finished, accepted else { return }
        do {
            try token.check()
            guard Int64(bytes.count) <= limit - received else { throw GameError(exact ? .packageIntegrity : .catalogFormat, "Content exceeds declared size limit") }
            if let output = output {
                do { try output.write(contentsOf: bytes) } catch { throw ContentDisk.storage("Cannot write downloaded content") }
            } else { data.append(bytes) }
            received += Int64(bytes.count)
            try progress(received, limit); try token.check()
        } catch { stop(error) }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard !finished else { return }; finished = true; timer?.cancel(); timer = nil
        if failure == nil {
            if token.isCancelled { failure = GameError(.cancelled, "Content operation cancelled") }
            else if error != nil || !accepted { failure = GameError(code, "Content network request failed", retryable: true) }
            else if exact && received != limit { failure = GameError(.packageIntegrity, "Downloaded package is truncated", retryable: true) }
        }
        complete.signal()
    }
}
