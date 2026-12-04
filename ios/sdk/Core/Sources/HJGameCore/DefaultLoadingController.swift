#if canImport(UIKit)
import UIKit

private final class LoadingBackdrop: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }
    override init(frame: CGRect) {
        super.init(frame: frame)
        if let gradient = layer as? CAGradientLayer {
            gradient.colors = [0x173c18, 0x3f751f, 0x173c18].map { loadingColor($0).cgColor }
            gradient.locations = [0, 0.5, 1]
        }
    }
    required init?(coder: NSCoder) { nil }
}

private func loadingColor(_ rgb: UInt32) -> UIColor {
    UIColor(red: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255, alpha: 1)
}

/// CADisplayLink retains its target. A weak proxy avoids retaining an abandoned loading View.
private final class LoadingAnimationTarget: NSObject {
    weak var view: GameLoadingProgressView?
    @objc func tick(_ link: CADisplayLink) { view?.tick(link) }
}

final class GameLoadingProgressView: UIView {
    private(set) var fraction: Double?
    private let label = UILabel()
    private let animationTarget = LoadingAnimationTarget()
    private var displayLink: CADisplayLink?
    private var phase: CGFloat = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        label.textAlignment = .center; label.textColor = .white
        label.font = .systemFont(ofSize: 14, weight: .semibold)
        label.adjustsFontSizeToFitWidth = true; label.minimumScaleFactor = 0.75
        addSubview(label)
        isAccessibilityElement = true
        animationTarget.view = self
        NotificationCenter.default.addObserver(self, selector: #selector(updateAnimation), name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(suspendAnimation), name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(suspendAnimation), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(updateAnimation), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    }
    required init?(coder: NSCoder) { nil }
    deinit { displayLink?.invalidate(); NotificationCenter.default.removeObserver(self) }
    override func layoutSubviews() { super.layoutSubviews(); label.frame = bounds.insetBy(dx: 6, dy: 2) }
    override func didMoveToWindow() { super.didMoveToWindow(); updateAnimation() }
    override var isHidden: Bool { didSet { updateAnimation() } }

    func render(fraction: Double?, caption: String) {
        self.fraction = fraction.map { min(1, max(0, $0)) }
        label.text = caption; accessibilityLabel = caption
        updateAnimation(); setNeedsDisplay()
    }
    @objc private func suspendAnimation() { displayLink?.invalidate(); displayLink = nil }
    @objc private func updateAnimation() {
        let visible = window != nil && !isHidden && UIApplication.shared.applicationState == .active && !UIAccessibility.isReduceMotionEnabled
        if !visible { suspendAnimation() }
        else if displayLink == nil {
            let link = CADisplayLink(target: animationTarget, selector: #selector(LoadingAnimationTarget.tick(_:)))
            link.preferredFramesPerSecond = 30
            link.add(to: .main, forMode: .common); displayLink = link
        }
    }
    fileprivate func tick(_ link: CADisplayLink) {
        var parent = superview
        while let current = parent {
            if current.isHidden || current.alpha == 0 { return }
            parent = current.superview
        }
        phase = CGFloat(link.timestamp.truncatingRemainder(dividingBy: 1.4) / 1.4)
        setNeedsDisplay()
    }
    override func draw(_ rect: CGRect) {
        guard let context = UIGraphicsGetCurrentContext(), bounds.width > 4, bounds.height > 4 else { return }
        let track = UIBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), cornerRadius: bounds.height / 2)
        loadingColor(0x263122).setFill(); track.fill()
        loadingColor(0xd7d66b).setStroke(); track.lineWidth = 2; track.stroke()
        context.saveGState()
        let inner = bounds.insetBy(dx: 2, dy: 2)
        UIBezierPath(roundedRect: inner, cornerRadius: inner.height / 2).addClip()
        let start = fraction == nil ? inner.minX + phase * inner.width * 1.35 - inner.width * 0.35 : inner.minX
        let width = fraction.map { inner.width * CGFloat($0) } ?? inner.width * 0.35
        context.clip(to: CGRect(x: start, y: inner.minY, width: width, height: inner.height))
        let colors = [loadingColor(0xffbd42).cgColor, loadingColor(0xff8126).cgColor]
        if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 1]) {
            context.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: bounds.width, y: 0), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        }
        context.setFillColor(UIColor.white.withAlphaComponent(0.24).cgColor)
        var x = -bounds.height + phase * 28
        while x < bounds.width + bounds.height {
            context.move(to: CGPoint(x: x, y: inner.maxY))
            context.addLine(to: CGPoint(x: x + bounds.height, y: inner.minY))
            context.addLine(to: CGPoint(x: x + bounds.height + 14, y: inner.minY))
            context.addLine(to: CGPoint(x: x + 14, y: inner.maxY))
            context.closePath(); context.fillPath(); x += 28
        }
        context.restoreGState()
    }
}

final class DefaultLoadingController: NSObject, HJLoadingController {
    let view: UIView = LoadingBackdrop(frame: .zero)
    private let label = UILabel(), progress = GameLoadingProgressView(frame: .zero), button = UIButton(type: .system)
    private var retry: (() -> Void)?
    override init() {
        super.init()
        view.layoutMargins = .zero
        label.textColor = .white; label.numberOfLines = 0; label.textAlignment = .center
        label.font = UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: .systemFont(ofSize: 14))
        label.adjustsFontForContentSizeCategory = true
        button.setTitle("重试", for: .normal); button.setTitleColor(loadingColor(0x263122), for: .normal)
        button.backgroundColor = loadingColor(0xffbd42); button.layer.cornerRadius = 24
        button.addTarget(self, action: #selector(tapped), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [progress, label, button])
        stack.axis = .vertical; stack.spacing = 12; stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(stack)
        let width = stack.widthAnchor.constraint(equalTo: view.layoutMarginsGuide.widthAnchor, multiplier: 0.72)
        width.priority = .defaultHigh
        NSLayoutConstraint.activate([width, stack.widthAnchor.constraint(lessThanOrEqualToConstant: 280),
            stack.centerXAnchor.constraint(equalTo: view.layoutMarginsGuide.centerXAnchor), stack.centerYAnchor.constraint(equalTo: view.layoutMarginsGuide.centerYAnchor),
            progress.widthAnchor.constraint(equalTo: stack.widthAnchor), progress.heightAnchor.constraint(equalToConstant: 30),
            label.widthAnchor.constraint(equalTo: stack.widthAnchor), button.widthAnchor.constraint(equalToConstant: 128), button.heightAnchor.constraint(equalToConstant: 48)])
    }
    @objc private func tapped() { retry?() }
    func render(_ state: HJContentState, completedBytes: Int64, totalBytes: Int64, error: NSError?, retry: (() -> Void)?) {
        let model = LoadingPresentation(state: state, completed: completedBytes, total: totalBytes,
                                        code: error?.userInfo["codeName"] as? String, hasRetry: retry != nil)
        self.retry = model.canRetry ? retry : nil
        label.text = model.message
        button.isHidden = !model.canRetry
        view.isHidden = state == .ready
        progress.isHidden = model.failed || state == .ready
        progress.render(fraction: model.fraction, caption: model.caption)
    }
}
#endif
