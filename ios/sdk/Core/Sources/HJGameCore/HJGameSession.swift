#if canImport(UIKit)
import UIKit

@objc public protocol HJSessionListener {
    @objc optional func contentStateChanged(_ state: HJContentState, completedBytes: Int64, totalBytes: Int64)
    @objc optional func gameReady(_ gameID: String, version: String)
    @objc optional func gameEvent(_ json: String)
    func gameFailed(_ error: NSError)
}
@objc public protocol HJLoadingController {
    var view: UIView { get }
    func render(_ state: HJContentState, completedBytes: Int64, totalBytes: Int64, error: NSError?, retry: (() -> Void)?)
}
@objc public protocol HJLoadingViewFactory { func createLoadingView() -> HJLoadingController }

/// Native implementation boundary; hosts use HJGameSession, not these hooks.
@objc public protocol HJRuntimeListener {
    func runtimeReady()
    func runtimeEvent(_ json: String)
    func runtimeFailed(_ error: NSError)
    func runtimeReleased()
}
@objc public protocol HJRuntimePort {
    var view: UIView { get }
    func start(_ context: String, listener: HJRuntimeListener) throws
    func setPaused(_ paused: Bool)
    func sendEvent(_ json: String) throws
    func releaseRuntime()
}
@objc public protocol HJRuntimeFactory { static func makeRuntime() throws -> HJRuntimePort }

@objc public final class HJGameSDK: NSObject {
    private static var process: HJGameConfig?
    private static var owner: UUID?
    private static var maintenance = false
    private static var cleanupCallbacks: [(LocalDevelopmentCleanupResult) -> Void]?
    @objc(clearLocalDevelopmentCacheWithCompletion:)
    public static func clearLocalDevelopmentCache(completion: @escaping (LocalDevelopmentCleanupResult) -> Void) {
        guard Thread.isMainThread else { DispatchQueue.main.async { clearLocalDevelopmentCache(completion: completion) }; return }
        if cleanupCallbacks != nil { cleanupCallbacks?.append(completion); return }
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
              let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
            completion(LocalDevelopmentCleanupResult("failed", "mode_write_failed")); return
        }
        guard PlatformLocalDelivery.hasCleanupData(support, legacyDocuments: documents) else { completion(LocalDevelopmentCleanupResult("cleared")); return }
        cleanupCallbacks = [completion]; maintenance = true
        let busy = owner != nil
        DispatchQueue.global(qos: .utility).async {
            let result = PlatformLocalDelivery.clear(support, legacyDocuments: documents, busy: busy)
            DispatchQueue.main.async {
                let callbacks = cleanupCallbacks ?? []
                cleanupCallbacks = nil; maintenance = false
                callbacks.forEach { $0(result) }
            }
        }
    }
    @objc public static var sdkVersion: String { EmbeddedSDKBuildInfo.sdkVersion }
    /// Host Debug opt-in, independent of the Framework's build configuration.
    @objc(enableLocalDevelopmentForDebugHost:error:)
    public static func enableLocalDevelopment(forDebugHost: Bool) throws {
        try requireMain()
        guard forDebugHost else { return }
        guard process == nil, owner == nil else { throw GameError(.alreadyInitialized, "Enable USB before SDK initialization") }
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { throw GameError(.storage, "App Application Support unavailable") }
        PlatformLocalDelivery.enable(root: support)
    }
    @objc(prepareLocalDevelopmentForDebugHost:completion:)
    public static func prepareLocalDevelopment(forDebugHost: Bool, completion: @escaping (Bool, NSError?) -> Void) {
        do {
            try enableLocalDevelopment(forDebugHost: forDebugHost)
            completion(forDebugHost, nil)
        } catch { completion(false, error as NSError) }
    }
    @objc public static func runtimeInfoJSON() -> String { "{\"platform\":\"ios\",\"sdkVersion\":\"\(sdkVersion)\"}" }
    @objc public static func initialize(_ config: HJGameConfig) throws {
        try requireMain()
        if let process = process {
            guard process === config else { throw GameError(.alreadyInitialized, "HJGameSDK is already initialized") }; return
        }
        process = config
    }
    /// The V2 facade owns default process setup. Repeated application sessions
    /// reuse Core and preserve any process configuration already supplied.
    @objc(ensureInitializedAndReturnError:)
    public static func ensureInitialized() throws {
        try requireMain()
        if process == nil { try initialize(HJGameConfig()) }
    }
    @objc public static func createSession(_ host: UIViewController, request: HJGameRequest, listener: HJSessionListener) throws -> HJGameSession {
        return try createSession(request: request, listener: listener)
    }
    /// The embeddable V2 facade owns a UIView; Core does not require a host controller.
    @objc(createSessionWithRequest:listener:error:)
    public static func createSession(request: HJGameRequest, listener: HJSessionListener) throws -> HJGameSession {
        try requireMain()
        guard let process = process else { throw GameError(.notInitialized, "Initialize HJGameSDK first") }
        guard owner == nil, !maintenance else { throw GameError(.sessionBusy, "Previous game session or USB maintenance has not finished") }
        let identity = UUID(); owner = identity
        let implementation = SessionImplementation(request: request, listener: listener, config: process) {
            if owner == identity { owner = nil }
        }
        return HJGameSession(implementation)
    }
    static func requireMain() throws { guard Thread.isMainThread else { throw GameError(.wrongThread, "Game session APIs require the main thread") } }
}

/// A plain embeddable view. Does not own the host window, audio routing or login.
@objc public final class HJGameSession: NSObject {
    private let implementation: SessionImplementation
    fileprivate init(_ implementation: SessionImplementation) { self.implementation = implementation }
    @objc public var view: UIView { implementation.container }
    @objc(setRuntimeInfoVisible:environment:) public func setRuntimeInfoVisible(_ visible: Bool, environment: String) { implementation.setRuntimeInfoVisible(visible, environment: environment) }
    @objc public func runtimeInfoJSON() -> String { implementation.runtimeInfoJSON() }
    @objc public func configurePlatform(_ optionsJSON: String) throws { try implementation.configure(json: optionsJSON) }
    @objc public func sendPlatformEvent(_ event: String, payloadJSON: String) throws { try implementation.send(event: event, json: payloadJSON) }
    // SDK-internal observer; HJSessionListener retains its historical callback order.
    @objc(observeStartupEventsDrained:error:) public func observeStartupEventsDrained(_ observer: @escaping () -> Void) throws {
        try implementation.observeStartupEventsDrained(observer)
    }
    @objc public func setLoadingSafeInsets(_ insets: UIEdgeInsets) { implementation.setLoadingSafeInsets(insets) }
    @objc public func load() throws { try implementation.load() }
    @objc public func pause() throws { try implementation.pause(true) }
    @objc public func resume() throws { try implementation.pause(false) }
    @objc public func destroy() throws { try implementation.destroy(nil) }
    @objc(destroyWithCompletion:error:) public func destroyWithCompletion(_ released: @escaping () -> Void) throws { try implementation.destroy(released) }
    deinit {
        let state = implementation
        if Thread.isMainThread { try? state.destroy(nil) }
        else { DispatchQueue.main.async { try? state.destroy(nil) } }
    }
}

private final class SessionImplementation {
    let container = UIView()
    private let request: HJGameRequest, config: HJGameConfig, onReleased: () -> Void
    private let io = DispatchQueue(label: "dev.gameplatform.delivery"), cancelQueue = DispatchQueue(label: "dev.gameplatform.cancel")
    private weak var listener: HJSessionListener?
    private var loading: HJLoadingController?
    private var releasingSelf: SessionImplementation?
    private var destroyed = false, released = false, started = false, retryable = false, paused = false, closing = false, ready = false
    private var jobs = 0, sequence = 0
    private var token: OperationToken?, runtimeToken: OperationToken?, runtime: HJRuntimePort?, nativeListener: RuntimeCallbacks?
    private var engine: DeliveryEngine? // I/O only.
    private var selected: DeliveryEngine.Prepared?, afterRelease: (() -> Void)?
    private var infoView: RuntimeInfoView?
    private var infoEnvironment = ""
    private var options: [String: Any] = [:], earlyEvents: [String] = []
    private var completions: [() -> Void] = []
    private var startupEventsDrained: (() -> Void)?
    func observeStartupEventsDrained(_ observer: @escaping () -> Void) throws {
        try alive(); precondition(!started, "Observe startup before loading")
        startupEventsDrained = observer
    }
    func setLoadingSafeInsets(_ insets: UIEdgeInsets) {
        guard Thread.isMainThread, !destroyed else { return }
        // The V2 controller already merged system and host insets in View coordinates.
        // UIKit would otherwise add the loading view's safe area a second time.
        loading?.view.insetsLayoutMarginsFromSafeArea = false
        loading?.view.layoutMargins = insets
    }
    private let sessionID = UUID().uuidString
    init(request: HJGameRequest, listener: HJSessionListener, config: HJGameConfig, onReleased: @escaping () -> Void) {
        self.request = request; self.listener = listener; self.config = config; self.onReleased = onReleased
        let loading = config.loadingViewFactory?.createLoadingView() ?? DefaultLoadingController(); self.loading = loading
        add(loading.view)
    }
    private func infoSnapshot() -> [String: Any] {
        var value: [String: Any] = ["platform": "ios", "sdkVersion": HJGameSDK.sdkVersion, "gameId": request.gameID,
                                   "manifestReady": selected != nil, "source": selected?.source ?? "preparing", "cacheHit": selected?.cacheHit ?? false, "usbMiss": selected?.usbMiss ?? false]
        value["usbPath"] = PlatformLocalDelivery.packagePath(request.gameID)
        if let prepared = selected {
            value["resourceVersion"] = prepared.installed.manifest.version
            value["minSdkVersion"] = prepared.installed.manifest.minSdkVersion
            value["sha256"] = prepared.installed.selection.artifact.sha256
            value["archivePath"] = prepared.installed.directory.appendingPathComponent("archive.zip").path
            value["bundlePath"] = prepared.installed.content.appendingPathComponent("bundle").path
        }
        return value
    }
    func runtimeInfoJSON() -> String {
        do { return String(decoding: try JSONSerialization.data(withJSONObject: infoSnapshot(), options: [.sortedKeys]), as: UTF8.self) }
        catch { return "{\"diagnosticError\":\"serialization_failed\"}" }
    }
    func setRuntimeInfoVisible(_ visible: Bool, environment: String) {
        precondition(Thread.isMainThread); infoEnvironment = environment
        if !visible { infoView?.removeFromSuperview(); infoView = nil; return }
        if infoView == nil {
            let label = RuntimeInfoView(); label.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(label)
            NSLayoutConstraint.activate([label.leadingAnchor.constraint(equalTo: container.leadingAnchor), label.trailingAnchor.constraint(equalTo: container.trailingAnchor), label.topAnchor.constraint(equalTo: container.topAnchor)])
            infoView = label
        }
        infoView?.render(infoSnapshot(), environment: environment, stage: "checking")
    }
    private func add(_ view: UIView, below: Bool = false) {
        view.translatesAutoresizingMaskIntoConstraints = false
        if below { container.insertSubview(view, at: 0) } else { container.addSubview(view) }
        NSLayoutConstraint.activate([view.leadingAnchor.constraint(equalTo: container.leadingAnchor), view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            view.topAnchor.constraint(equalTo: container.topAnchor), view.bottomAnchor.constraint(equalTo: container.bottomAnchor)])
    }
    private func alive() throws { try HJGameSDK.requireMain(); if destroyed { throw GameError(.sessionDestroyed, "Game session is destroyed") } }
    private func valid(_ generation: Int) -> Bool { !destroyed && sequence == generation && token?.isCancelled != true }
    private func json(_ value: String) throws -> [String: Any] {
        let bytes = Data(value.utf8); _ = try ContentJSON.read(bytes, code: .packageFormat, maximum: 8192)
        guard let result = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw GameError(.packageFormat, "Expected platform JSON object") }; return result
    }
    private func encode(_ value: [String: Any]) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self) }
    func configure(json value: String) throws {
        try alive(); guard !started else { throw GameError(.runtimeStart, "Configure platform before load") }
        options = try json(value)
    }
    func send(event: String, json value: String) throws {
        try alive()
        guard ready, !closing, ContentRules.matches(event, "[a-z0-9_.-]{1,64}") else { throw GameError(.runtimeStart, "Platform is not ready") }
        try runtime?.sendEvent(encode(["type": "platform", "event": event, "payload": json(value)]))
    }
    func load() throws {
        try alive(); guard (!started || retryable) && jobs == 0 && runtime == nil else { return }
        started = true; retryable = false; let attempt = OperationToken(); token = attempt; sequence += 1; let generation = sequence
        publish(generation, .checking); guard valid(generation) else { return }
        work({
            try attempt.check()
            let engine: DeliveryEngine
            if let existing = self.engine { engine = existing }
            else {
                let parent = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).resolvingSymlinksInPath()
                var root = parent.appendingPathComponent("hjgame-runtime")
                let disk = try ContentDisk(root)
                var values = URLResourceValues(); values.isExcludedFromBackup = true; try root.setResourceValues(values)
                let catalogs: CatalogRepository? = self.request.contentSource.resource == nil ? CatalogRepository(disk: disk, keys: self.config.trustedCatalogKeys, channel: self.request.contentSource.catalogChannel) : nil
                engine = DeliveryEngine(config: self.config, catalogs: catalogs, packages: PackageStore(disk: disk, catalogs: catalogs, quota: self.config.cacheQuotaBytes))
                self.engine = engine
            }
            return try engine.prepare(self.request, token: attempt) { state, done, total in
                DispatchQueue.main.async { if self.valid(generation) { self.publish(generation, state, done: done, total: total) } }
            }
        }) { result in
            switch result {
            case .success(let prepared): if self.valid(generation) { self.launch(generation, prepared) } else { self.discard(prepared) }
            case .failure(let error): if self.valid(generation) { self.fail(generation, self.failure(error)) }
            }
        }
    }
    private func launch(_ generation: Int, _ prepared: DeliveryEngine.Prepared) {
        selected = prepared
        let manifest = prepared.installed.manifest
        publish(generation, .launching)
        guard valid(generation) else { discardSelected(); return }
        let launchToken = OperationToken(); runtimeToken = launchToken; token?.onCancel { launchToken.cancel() }
        ready = false; earlyEvents.removeAll()
        let callbacks = RuntimeCallbacks(owner: self, generation: generation, prepared: prepared, token: launchToken); nativeListener = callbacks
        do {
            guard let factory = NSClassFromString("HJGameNativeRuntime") as? HJRuntimeFactory.Type else { throw GameError(.runtimeStart, "Native Runtime is missing from this SDK distribution") }
            let port = try factory.makeRuntime(); runtime = port
            let context = try encode(["protocolVersion": 1, "gameId": request.gameID, "launchId": request.launchID, "sessionId": sessionID, "seq": generation,
                "version": manifest.version, "sdkVersion": EmbeddedSDKBuildInfo.sdkVersion, "bundleRoot": prepared.installed.content.appendingPathComponent("bundle").path, "bundleName": manifest.bundle,
                "entryScene": manifest.scene, "platform": options])
            add(port.view, below: true); port.setPaused(paused); try port.start(context, listener: callbacks)
        } catch {
            let original = failure(error, defaultCode: .runtimeStart)
            closeRuntime { if self.valid(generation) { self.recover(generation, prepared: prepared, error: original) } }
        }
    }
    private final class RuntimeCallbacks: NSObject, HJRuntimeListener {
        weak var owner: SessionImplementation?
        let generation: Int, prepared: DeliveryEngine.Prepared, token: OperationToken
        private var receivedReady = false
        init(owner: SessionImplementation, generation: Int, prepared: DeliveryEngine.Prepared, token: OperationToken) {
            self.owner = owner; self.generation = generation; self.prepared = prepared; self.token = token
        }
        private var current: SessionImplementation? {
            guard Thread.isMainThread, let owner = owner, owner.valid(generation), owner.nativeListener === self, !owner.closing else { return nil }; return owner
        }
        func runtimeReady() {
            guard let owner = current, !receivedReady else { return }; receivedReady = true
            owner.work({ try owner.engine!.markReady(self.prepared, token: self.token) }) { result in
                guard let owner = self.current else { return }
                switch result {
                case .success:
                    owner.ready = true; owner.publish(self.generation, .ready)
                    if owner.valid(self.generation) { owner.listener?.gameReady?(owner.request.gameID, version: self.prepared.installed.manifest.version) }
                    let events = owner.earlyEvents; owner.earlyEvents.removeAll()
                    for event in events where owner.valid(self.generation) { owner.listener?.gameEvent?(event) }
                    if self.current === owner, !owner.closing { owner.startupEventsDrained?() }
                case .failure(let error): self.runtimeFailed(owner.failure(error) as NSError)
                }
            }
        }
        func runtimeEvent(_ json: String) {
            guard let owner = current else { return }
            guard json.utf8.count <= 64 * 1024 else { runtimeFailed(GameError(.runtimeStart, "Runtime event is too large") as NSError); return }
            if owner.ready { owner.listener?.gameEvent?(json) }
            else if owner.earlyEvents.count < 64 { owner.earlyEvents.append(json) }
            else { runtimeFailed(GameError(.runtimeStart, "Too many Runtime events before ready") as NSError) }
        }
        func runtimeFailed(_ error: NSError) {
            guard let owner = current else { return }
            let mayRecover = !owner.ready
            owner.closeRuntime {
                guard owner.valid(self.generation) else { return }
                if mayRecover { owner.recover(self.generation, prepared: self.prepared, error: owner.failure(error, defaultCode: .runtimeStart)) }
                else { owner.fail(self.generation, owner.failure(error, defaultCode: .runtimeStart)) }
            }
        }
        func runtimeReleased() {
            guard Thread.isMainThread, let owner = owner, owner.closing, owner.nativeListener === self else { return }
            owner.runtime?.view.removeFromSuperview(); owner.runtime = nil; owner.nativeListener = nil; owner.runtimeToken = nil; owner.closing = false; owner.ready = false
            let then = owner.afterRelease; owner.afterRelease = nil
            owner.discardSelected { if !owner.destroyed { then?() }; owner.maybeRelease() }
        }
    }
    private func recover(_ generation: Int, prepared: DeliveryEngine.Prepared, error: GameError) {
        if let original = prepared.originalFailure { fail(generation, original); return }
        work({ try self.engine!.fallback(self.request.gameID, token: self.token!, original: error, failedHash: prepared.installed.selection.artifact.sha256) }) { result in
            switch result {
            case .success(let prepared): if self.valid(generation) { self.launch(generation, prepared) } else { self.discard(prepared) }
            case .failure(let failure): if self.valid(generation) { self.fail(generation, self.failure(failure)) }
            }
        }
    }
    private func closeRuntime(_ then: (() -> Void)? = nil) {
        guard !closing else { return }; runtimeToken?.cancel(); afterRelease = then
        guard let runtime = runtime else { afterRelease = nil; discardSelected { then?(); self.maybeRelease() }; return }
        closing = true; runtime.releaseRuntime() // Timeout is not permission to reuse the engine.
    }
    private func discardSelected(_ then: @escaping () -> Void = {}) {
        let selected = selected; self.selected = nil
        if let selected = selected { discard(selected, then) } else { then() }
    }
    private func discard(_ prepared: DeliveryEngine.Prepared, _ then: @escaping () -> Void = {}) {
        work({ prepared.installed.close() }) { _ in then() }
    }
    private func work<T>(_ action: @escaping () throws -> T, queue: DispatchQueue? = nil, completed: @escaping (Result<T, Error>) -> Void) {
        jobs += 1
        (queue ?? io).async {
            let result = Result(catching: action)
            DispatchQueue.main.async { self.jobs -= 1; completed(result); self.maybeRelease() }
        }
    }
    private func failure(_ error: Error, defaultCode: HJGameErrorCode = .storage) -> GameError {
        if let known = error as? GameError { return known }
        let ns = error as NSError
        if ns.domain == GameError.errorDomain, let code = HJGameErrorCode(rawValue: ns.code) {
            return GameError(code, ns.localizedDescription, retryable: ns.userInfo["retryable"] as? Bool ?? false)
        }
        return GameError(defaultCode, "Game operation failed", retryable: true)
    }
    private func publish(_ generation: Int, _ state: HJContentState, done: Int64 = 0, total: Int64 = 0, error: GameError? = nil) {
        guard valid(generation) else { return }
        if let info = infoView { info.render(infoSnapshot(), environment: infoEnvironment, stage: String(describing: state)); container.bringSubviewToFront(info) }
        let retry: (() -> Void)? = state == .retryableError ? { [weak self] in try? self?.load() } : nil
        loading?.render(state, completedBytes: done, totalBytes: total, error: error.map { $0 as NSError }, retry: retry)
        guard valid(generation) else { return }
        config.telemetrySink?.record("hjgame.content.state", fields: ["gameId": request.gameID, "state": String(state.rawValue)])
        if valid(generation) { listener?.contentStateChanged?(state, completedBytes: done, totalBytes: total) }
    }
    private func fail(_ generation: Int, _ error: GameError) {
        guard valid(generation), error.code != .cancelled else { return }
        retryable = error.retryable; publish(generation, retryable ? .retryableError : .terminalError, error: error)
        if valid(generation) { listener?.gameFailed(error as NSError) }
    }
    func pause(_ paused: Bool) throws { try alive(); self.paused = paused; runtime?.setPaused(paused) }
    func destroy(_ completion: (() -> Void)?) throws {
        try HJGameSDK.requireMain()
        if let completion = completion { if released { completion(); return }; completions.append(completion) }
        guard !destroyed else { return }
        releasingSelf = self // Wrapper/host can disappear while actual cleanup is still asynchronous.
        destroyed = true; sequence += 1; listener = nil; startupEventsDrained = nil
        token?.cancel { hooks in self.work({ hooks() }, queue: self.cancelQueue) { _ in } }
        options.removeAll(); earlyEvents.removeAll(); loading = nil
        infoView?.text = ""; infoView = nil; infoEnvironment = ""
        container.removeFromSuperview(); closeRuntime(); container.subviews.forEach { $0.removeFromSuperview() }; maybeRelease()
    }
    private func maybeRelease() {
        guard destroyed, !released, jobs == 0, runtime == nil, selected == nil else { return }
        released = true; onReleased()
        let callbacks = completions; completions.removeAll(); callbacks.forEach { $0() }; releasingSelf = nil
    }
}
#endif
