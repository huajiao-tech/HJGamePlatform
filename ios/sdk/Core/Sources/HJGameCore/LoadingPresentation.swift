import Foundation

/// A download fraction is not overall game readiness. Other stages never fabricate a percentage.
struct LoadingPresentation {
    let fraction: Double?
    let caption: String
    let message: String
    let failed: Bool
    let canRetry: Bool
    init(state: HJContentState, completed: Int64, total: Int64, code: String?, hasRetry: Bool) {
        fraction = state == .downloading && total > 0 ? min(1, max(0, Double(completed) / Double(total))) : nil
        failed = state == .retryableError || state == .terminalError
        canRetry = state == .retryableError && hasRetry
        switch state {
        case .checking: caption = "检查中"; message = "正在检查游戏资源…"
        case .downloading:
            caption = fraction.map { "下载中 \(Int($0 * 100))%" } ?? "下载中"
            message = "正在下载游戏资源…"
        case .verifying: caption = "校验中"; message = "正在校验游戏资源…"
        case .installing: caption = "准备中"; message = "正在准备游戏资源…"
        case .launching: caption = "启动中"; message = "正在启动游戏…"
        case .ready: caption = "已就绪"; message = "游戏已就绪"
        case .retryableError:
            caption = ""
            message = code == "STORAGE" ? "存储空间不足或不可用，请检查后重试" : "游戏加载失败，请重试"
        case .terminalError:
            caption = ""
            if code == "GAME_DISABLED" { message = "游戏暂不可用" }
            else if ["CAPABILITY_UNSUPPORTED", "CAPABILITY_MISSING", "CAPABILITY_VERSION_MISMATCH", "INCOMPATIBLE_ENGINE", "INCOMPATIBLE_RUNTIME"].contains(code ?? "") {
                message = "当前客户端暂不支持此游戏，请升级客户端"
            } else { message = "游戏资源验证失败，暂时无法进入" }
        }
    }
}
