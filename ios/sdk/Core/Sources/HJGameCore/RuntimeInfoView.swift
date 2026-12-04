#if canImport(UIKit)
import UIKit

/// Local host opt-in overlay. It neither intercepts touches nor changes the game viewport.
final class RuntimeInfoView: UILabel {
    init() {
        super.init(frame: .zero)
        textColor = .white; backgroundColor = UIColor.black.withAlphaComponent(0.7)
        font = .monospacedSystemFont(ofSize: 10, weight: .regular)
        numberOfLines = 0; lineBreakMode = .byCharWrapping
        isUserInteractionEnabled = false; accessibilityElementsHidden = true
    }
    required init?(coder: NSCoder) { fatalError("RuntimeInfoView is created by the SDK") }
    func render(_ values: [String: Any], environment: String, stage: String) {
        func value(_ key: String, _ fallback: String = "") -> String { values[key] as? String ?? fallback }
        let cache = values["cacheHit"] as? Bool == true ? " / 缓存" : ""
        let minimum = values["manifestReady"] as? Bool == true ? value("minSdkVersion", "未声明（旧包规则）") : "尚未读取"
        var lines = ["SDK \(value("sdkVersion")) | \(value("gameId")) \(value("resourceVersion", "准备中"))",
                     "\(environment) | \(value("source"))\(cache) | \(stage)",
                     "最低 SDK: \(minimum)",
                     "USB 路径: \(value("usbPath", "未启用"))",
                     "ZIP: \(value("archivePath", "尚未选定"))",
                     "Bundle: \(value("bundlePath", "尚未准备"))",
                     "SHA-256: \(value("sha256", "尚未选定"))"]
        if values["usbMiss"] as? Bool == true { lines.append("USB 未命中，使用正常网络资源") }
        text = lines.joined(separator: "\n")
    }
}
#endif
