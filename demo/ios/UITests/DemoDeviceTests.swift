import XCTest

// Real-device acceptance driver. Commands stay in this signed test runner's
// private Documents container, transferred by devicectl. No network/test hook
// or synthetic game protocol is added to the product.
@MainActor final class DemoDeviceTests: XCTestCase {
    func testRealDeviceUI() throws {
        continueAfterFailure = false
        executionTimeAllowance = 3600
        let app = XCUIApplication(bundleIdentifier: "dev.gameplatform.demo")
        let directory = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let commandURL = directory.appendingPathComponent("command.json")
        try? FileManager.default.removeItem(at: commandURL)
        let resultURL = directory.appendingPathComponent("result.json")
        func save(_ id: Int, _ error: String? = nil) throws {
            let foreground = app.state == .runningForeground
            let frame = foreground ? app.frame : .zero
            let result: [String: Any] = ["id": id, "ok": error == nil, "error": error ?? "", "ui": app.state == .runningForeground ? app.debugDescription : "app is not foreground", "width": frame.width, "height": frame.height]
            try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]).write(to: resultURL, options: .atomic)
            if app.state == .runningForeground { try app.screenshot().pngRepresentation.write(to: directory.appendingPathComponent("screen.png"), options: .atomic) }
        }
        try save(0)
        var last = 0
        let deadline = Date().addingTimeInterval(3500)
        while Date() < deadline {
            guard let bytes = try? Data(contentsOf: commandURL), let command = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any], let id = command["id"] as? Int, id > last, let action = command["action"] as? String else { RunLoop.current.run(until: Date().addingTimeInterval(0.2)); continue }
            last = id
            switch action {
            case "launch": app.launch()
            case "activate": app.activate()
            case "home": XCUIDevice.shared.press(.home)
            case "status": break
            case "finish": try save(id); return
            case "tap":
                guard let identifier = command["identifier"] as? String else { try save(id, "identifier required"); continue }
                let element = app.descendants(matching: .any).matching(identifier: identifier).firstMatch
                guard element.waitForExistence(timeout: 5), element.isHittable else { try save(id, "element not hittable"); continue }; element.tap()
            case "type":
                guard let text = command["text"] as? String, text.count <= 512 else { try save(id, "invalid room input"); continue }
                let field = app.textFields["demo-room-input"]
                guard field.waitForExistence(timeout: 5), field.isHittable else { try save(id, "room field not hittable"); continue }
                field.tap(); field.typeText(text)
            case "allowDemoWLAN":
                let alert = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
                guard alert.waitForExistence(timeout: 3), alert.staticTexts.allElementsBoundByIndex.contains(where: { $0.label.contains("游戏平台 Demo") }), alert.buttons["WLAN Only"].exists else { try save(id, "expected Demo wireless-data prompt not found"); continue }
                alert.buttons["WLAN Only"].tap()
            case "gesture":
                guard let x = command["x"] as? Double, let y = command["y"] as? Double, let dx = command["toX"] as? Double, let dy = command["toY"] as? Double, let seconds = command["seconds"] as? Double, [x, y, dx, dy].allSatisfy({ (0...1).contains($0) }), (0.05...2).contains(seconds) else { try save(id, "invalid gesture"); continue }
                app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).press(forDuration: seconds, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: dx, dy: dy)))
            case "coordinate":
                guard let x = command["x"] as? Double, let y = command["y"] as? Double, (0...1).contains(x), (0...1).contains(y) else { try save(id, "invalid coordinate"); continue }
                app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).tap()
            default: try save(id, "unknown UI action"); continue
            }
            try save(id)
        }
    }
}
