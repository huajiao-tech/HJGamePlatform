import Foundation

/// Attempt-local, never reset. Host callbacks are invalidated separately on main.
final class OperationToken {
    let id = UUID().uuidString.lowercased()
    private let lock = NSLock()
    private var stopped = false
    private var hooks: [UUID: () -> Void] = [:]
    var isCancelled: Bool { lock.lock(); defer { lock.unlock() }; return stopped }
    func check() throws { if isCancelled { throw GameError(.cancelled, "Content operation cancelled") } }
    @discardableResult func onCancel(_ action: @escaping () -> Void) -> UUID {
        let id = UUID()
        lock.lock()
        let runNow = stopped
        if !runNow { hooks[id] = action }
        lock.unlock()
        if runNow { action() }
        return id
    }
    func removeHook(_ id: UUID) { lock.lock(); hooks.removeValue(forKey: id); lock.unlock() }
    func cancel(dispatch: (@escaping () -> Void) -> Void = { $0() }) {
        lock.lock()
        guard !stopped else { lock.unlock(); return }
        stopped = true
        let actions = Array(hooks.values); hooks.removeAll()
        lock.unlock()
        if !actions.isEmpty { dispatch { actions.forEach { $0() } } }
    }
}
