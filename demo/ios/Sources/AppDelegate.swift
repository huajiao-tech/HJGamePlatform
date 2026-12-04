import UIKit
import AVFAudio
import GamePlatformV2

private enum Identity { static var user: String? }
private struct APIError: LocalizedError { let message: String; var errorDescription: String? { message } }

@main final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
        let window = UIWindow(frame: UIScreen.main.bounds); window.rootViewController = DemoController(); window.makeKeyAndVisible(); self.window = window; return true
    }
    func applicationWillResignActive(_ application: UIApplication) { (window?.rootViewController as? DemoController)?.pauseGame(); try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    func applicationDidBecomeActive(_ application: UIApplication) { try? AVAudioSession.sharedInstance().setActive(true); (window?.rootViewController as? DemoController)?.resumeGame() }
}

final class DemoController: UIViewController, GPGameListener {
    private let origin = DemoBuildConfig.origin
    private let sdk = GamePlatformV2()
    private let userLabel = UILabel(), roomLabel = UILabel(), statusLabel = UILabel()
    private let roomInput = UITextField(), gameContainer = UIView()
    private let create = UIButton(type: .system), join = UIButton(type: .system), leave = UIButton(type: .system), close = UIButton(type: .system)
    private var entryRow = UIStackView(), sharingRow = UIStackView(), actionRow = UIStackView()
    private let directory = UIView(), listScroll = UIScrollView(), listRows = UIStackView(), listStatus = UILabel(), refresh = UIButton(type: .system)
    private var listTimer: Timer?, listActive = false, listPending = false, listHealthy = false, foreground = false
    private var listEpoch = 0
    private var listSignature: Data?
    private var listButtons: [(UIButton, Bool)] = []
    private var config: [String: Any] = [:], room: [String: Any]?
    private var controller: GPGameController?
    private var epoch = 0, gameEpoch = 0
    private var busy = false, leaving = false, destroying = false, started = false, codePending = false, terminalFailed = false
    private var snapshot: [String: Any]?
    private var user: String { config["user_id"] as? String ?? "" }
    override func viewDidLoad() {
        super.viewDidLoad(); view.backgroundColor = UIColor(red: 0.08, green: 0.14, blue: 0.18, alpha: 1)
        let title = UILabel(); title.text = "桌球 Demo · TEST"; title.font = .boldSystemFont(ofSize: 21)
        [title, userLabel, roomLabel, statusLabel].forEach { $0.textColor = .white; $0.numberOfLines = 0; $0.font = $0 === title ? .boldSystemFont(ofSize: 21) : .systemFont(ofSize: 13) }
        userLabel.text = "正在创建用户…"; userLabel.accessibilityIdentifier = "demo-user"; roomLabel.text = "尚未进入房间"; roomLabel.accessibilityIdentifier = "demo-room"
        roomInput.placeholder = "完整房号或 HTML 邀请链接"; roomInput.borderStyle = .roundedRect; roomInput.autocapitalizationType = .none; roomInput.autocorrectionType = .no; roomInput.accessibilityIdentifier = "demo-room-input"
        func button(_ button: UIButton, _ text: String, _ id: String, _ action: @escaping () -> Void) { button.setTitle(text, for: .normal); button.accessibilityIdentifier = id; button.addAction(UIAction { _ in action() }, for: .touchUpInside) }
        button(create, "创建房间", "demo-create") { [weak self] in guard let self else { return }; if self.config.isEmpty { self.bootstrap() } else { self.enter(nil) } }; button(join, "加入房间", "demo-join") { [weak self] in guard let self else { return }; do { self.enter(try RoomInput.parse(self.roomInput.text ?? "", origin: self.origin)) } catch { self.show(error.localizedDescription) } }
        let copyID = UIButton(type: .system), copyLink = UIButton(type: .system)
        button(copyID, "复制房号", "demo-copy-room") { [weak self] in UIPasteboard.general.string = self?.room?["room_id"] as? String; self?.show("房号已复制") }
        button(copyLink, "复制邀请", "demo-copy-link") { [weak self] in guard let self, let path = self.room?["invite_path"] as? String else { return }; UIPasteboard.general.string = self.origin + path; self.show("邀请链接已复制") }
        button(leave, "退出房间", "demo-leave") { [weak self] in self?.requestLeave(roomClosed: false) }
        button(close, "关闭整间房", "demo-close") { [weak self] in guard let self, let id = self.room?["room_id"] as? String else { return }; self.confirmClose(id) }
        func row(_ buttons: [UIButton]) -> UIStackView { let row = UIStackView(arrangedSubviews: buttons); row.distribution = .fillEqually; row.spacing = 8; return row }
        entryRow = row([create, join]); sharingRow = row([copyID, copyLink]); actionRow = row([leave, close])
        let listTitle = UILabel(); listTitle.text = "房间列表 · 每5秒刷新"; listTitle.textColor = .white; listTitle.font = .boldSystemFont(ofSize: 16)
        button(refresh, "刷新列表", "demo-refresh") { [weak self] in self?.refreshRooms() }
        let listHeading = UIStackView(arrangedSubviews: [listTitle, refresh]); listHeading.distribution = .fill; listHeading.spacing = 8
        listStatus.text = "正在读取房间…"; listStatus.textColor = .lightGray; listStatus.font = .systemFont(ofSize: 12); listStatus.numberOfLines = 0; listStatus.accessibilityIdentifier = "demo-list-status"
        listRows.axis = .vertical; listRows.spacing = 10; listRows.translatesAutoresizingMaskIntoConstraints = false; listScroll.addSubview(listRows)
        NSLayoutConstraint.activate([listRows.leadingAnchor.constraint(equalTo: listScroll.contentLayoutGuide.leadingAnchor), listRows.trailingAnchor.constraint(equalTo: listScroll.contentLayoutGuide.trailingAnchor), listRows.topAnchor.constraint(equalTo: listScroll.contentLayoutGuide.topAnchor), listRows.bottomAnchor.constraint(equalTo: listScroll.contentLayoutGuide.bottomAnchor), listRows.widthAnchor.constraint(equalTo: listScroll.frameLayoutGuide.widthAnchor)])
        let directoryStack = UIStackView(arrangedSubviews: [listHeading, listStatus, listScroll]); directoryStack.axis = .vertical; directoryStack.spacing = 8; directoryStack.translatesAutoresizingMaskIntoConstraints = false; directory.addSubview(directoryStack)
        NSLayoutConstraint.activate([directoryStack.leadingAnchor.constraint(equalTo: directory.leadingAnchor), directoryStack.trailingAnchor.constraint(equalTo: directory.trailingAnchor), directoryStack.topAnchor.constraint(equalTo: directory.topAnchor), directoryStack.bottomAnchor.constraint(equalTo: directory.bottomAnchor)])
        let stack = UIStackView(arrangedSubviews: [title, userLabel, roomLabel, entryRow, roomInput, sharingRow, actionRow, statusLabel, directory, gameContainer]); stack.axis = .vertical; stack.spacing = 5; stack.translatesAutoresizingMaskIntoConstraints = false; view.addSubview(stack)
        NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 12), stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -12), stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8), stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor)])
        for area in [directory, gameContainer] { area.setContentHuggingPriority(.defaultLow, for: .vertical); let height = area.heightAnchor.constraint(greaterThanOrEqualToConstant: 200); height.priority = .defaultHigh; height.isActive = true }
        buttons(); bootstrap()
    }
    private func show(_ text: String) { statusLabel.text = text }
    private func buttons() {
        let lobby = room == nil
        entryRow.isHidden = !lobby; roomInput.isHidden = !lobby; sharingRow.isHidden = lobby; actionRow.isHidden = lobby
        directory.isHidden = !lobby; gameContainer.isHidden = lobby
        roomInput.isEnabled = lobby && !busy; create.setTitle(config.isEmpty ? "重试连接" : "创建房间", for: .normal); create.isEnabled = lobby && !busy; join.isEnabled = create.isEnabled && !config.isEmpty
        leave.isEnabled = !lobby && !leaving && !destroying; close.isEnabled = !lobby && !busy && !leaving && !destroying
        for (button, open) in listButtons { button.isEnabled = !busy && listHealthy && open }
        updateListPolling()
    }
    private func updateListPolling() {
        let active = foreground && room == nil && !config.isEmpty
        guard active != listActive else { return }; listActive = active; listEpoch += 1; listPending = false; listTimer?.invalidate(); listTimer = nil
        if active { refreshRooms(); listTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refreshRooms() } }
    }
    private func directoryFailed(_ error: Error, _ generation: Int) {
        guard generation == listEpoch, listActive else { return }; listPending = false; listHealthy = false; refresh.isEnabled = true; listStatus.text = "刷新失败 · \(error.localizedDescription) · 可手动重试"; buttons()
    }
    private func refreshRooms() {
        guard listActive, !listPending else { return }; let generation = listEpoch; let expected = config; listPending = true; refresh.isEnabled = false
        api("rooms") { [weak self] result in
            guard let self, generation == self.listEpoch, self.listActive else { return }
            do {
                let data = try result.get()
                guard let boot = data["boot_id"] as? String, let rows = data["rooms"] as? [[String: Any]], rows.count <= 128 else { throw APIError(message: "房间列表响应无效") }
                var seen = Set<String>()
                for r in rows { guard let id = r["room_id"] as? String, (try? RoomInput.parse(id)) == id, id.hasPrefix("d-" + boot + "-"), seen.insert(id).inserted, r["mg_id"] as? String == "20000001", ["open", "closing"].contains(r["state"] as? String ?? ""), let count = r["member_count"] as? Int, count >= 0, let time = r["created_at"] as? Int64, time > 0 else { throw APIError(message: "房间列表响应无效") } }
                if boot != expected["boot_id"] as? String {
                    self.api("bootstrap", ["user_id": self.user]) { [weak self] response in
                        guard let self, generation == self.listEpoch, self.listActive else { return }
                        do { let fresh = try response.get(); guard fresh["user_id"] as? String == self.user, fresh["boot_id"] as? String == boot, ["app_id", "app_key", "environment", "public_origin", "platform_origin"].allSatisfy({ fresh[$0] as? String == expected[$0] as? String }) else { throw APIError(message: "Demo 正在重启，请刷新列表") }; self.config = fresh; try self.applyRooms(rows, generation) } catch { self.directoryFailed(error, generation) }
                    }
                } else { try self.applyRooms(rows, generation) }
            } catch { self.directoryFailed(error, generation) }
        }
    }
    private func applyRooms(_ rows: [[String: Any]], _ generation: Int) throws {
        guard generation == listEpoch, listActive else { return }
        let signature = try JSONSerialization.data(withJSONObject: rows, options: .sortedKeys)
        if signature != listSignature { listSignature = signature; renderRooms(rows) }
        listPending = false; listHealthy = true; refresh.isEnabled = true
        listStatus.text = "\(rows.count) 间房 · 更新于 \(DateFormatter.localizedString(from: Date(), dateStyle: .none, timeStyle: .medium))"; buttons()
    }
    private func renderRooms(_ rows: [[String: Any]]) {
        let offset = listScroll.contentOffset; listRows.arrangedSubviews.forEach { listRows.removeArrangedSubview($0); $0.removeFromSuperview() }; listButtons.removeAll()
        func label(_ text: String, _ size: CGFloat = 13) -> UILabel { let l = UILabel(); l.text = text; l.textColor = .white; l.font = .systemFont(ofSize: size); l.numberOfLines = 0; return l }
        if rows.isEmpty { listRows.addArrangedSubview(label("还没有房间，创建一个邀请朋友加入吧。", 15)) }
        for r in rows {
            guard let id = r["room_id"] as? String else { continue }; let open = r["state"] as? String == "open"
            let card = UIStackView(); card.axis = .vertical; card.spacing = 8; card.isLayoutMarginsRelativeArrangement = true; card.layoutMargins = UIEdgeInsets(top: 14, left: 12, bottom: 14, right: 12); card.backgroundColor = UIColor(red: 0.11, green: 0.19, blue: 0.24, alpha: 1); card.layer.cornerRadius = 8
            card.addArrangedSubview(label((r["created_by"] as? String == user ? "我创建的房间" : "桌球房间") + " · " + (open ? "开放" : "关闭中"), 16)); card.addArrangedSubview(label(id, 11))
            let time = Date(timeIntervalSince1970: Double(r["created_at"] as? Int64 ?? 0) / 1000)
            card.addArrangedSubview(label("\(r["member_count"] as? Int ?? 0) 名成员 · \(DateFormatter.localizedString(from: time, dateStyle: .none, timeStyle: .short))"))
            let actions = UIStackView(); actions.axis = .horizontal; actions.distribution = .fillEqually; actions.spacing = 8
            func button(_ title: String, _ identifier: String, _ action: @escaping () -> Void) { let b = UIButton(type: .system); b.setTitle(title, for: .normal); b.accessibilityIdentifier = identifier; b.addAction(UIAction { _ in action() }, for: .touchUpInside); listButtons.append((b, open)); actions.addArrangedSubview(b) }
            button("加入", "demo-list-join-" + id) { [weak self] in self?.enter(id) }
            button("复制邀请", "demo-list-copy-" + id) { [weak self] in guard let self else { return }; UIPasteboard.general.string = self.origin + "/demo/?mg_id=20000001&room_id=" + id; self.show("邀请链接已复制") }
            button(open ? "关闭" : "关闭中", "demo-list-close-" + id) { [weak self] in self?.confirmClose(id) }
            card.addArrangedSubview(actions); listRows.addArrangedSubview(card)
        }
        view.layoutIfNeeded(); listScroll.setContentOffset(CGPoint(x: 0, y: min(offset.y, max(0, listScroll.contentSize.height - listScroll.bounds.height))), animated: false)
    }
    private func confirmClose(_ id: String) {
        guard !busy else { return }; let alert = UIAlertController(title: "关闭房间", message: "将结束此房间所有参与者的玩法。\n" + id, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel)); alert.addAction(UIAlertAction(title: "关闭", style: .destructive) { [weak self] _ in self?.closeRoom(id) }); present(alert, animated: true)
    }
    private func api(_ path: String, _ body: [String: Any]? = nil, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        var request = URLRequest(url: URL(string: origin + "/demo/api/" + path)!); request.timeoutInterval = 15; request.cachePolicy = .reloadIgnoringLocalCacheData
        do { if let body { request.httpMethod = "POST"; request.setValue("application/json", forHTTPHeaderField: "Content-Type"); request.httpBody = try JSONSerialization.data(withJSONObject: body) } }
        catch { completion(.failure(error)); return }
        URLSession.shared.dataTask(with: request) { data, response, error in
            let result: Result<[String: Any], Error>
            do { if let error { throw error }; guard let data, let response = response as? HTTPURLResponse, let envelope = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw APIError(message: "响应格式无效") }; guard (200..<300).contains(response.statusCode), envelope["ret_code"] as? Int == 0 else { throw APIError(message: envelope["ret_msg"] as? String ?? "HTTP \(response.statusCode)") }; result = .success(envelope["data"] as? [String: Any] ?? [:]) } catch { result = .failure(error) }
            DispatchQueue.main.async { completion(result) }
        }.resume()
    }
    private func failure(_ error: Error) { busy = false; show(error.localizedDescription); buttons() }
    private func bootstrap() { busy = true; buttons(); api("bootstrap", Identity.user.map { ["user_id": $0] } ?? [:]) { [weak self] result in guard let self else { return }; switch result { case .success(let data): self.config = data; Identity.user = self.user; self.userLabel.text = "用户 \(self.user)"; self.busy = false; self.show("创建房间或粘贴房号加入"); self.buttons(); case .failure(let error): self.failure(error) } } }
    private func enter(_ id: String?) {
        guard !busy, room == nil, !config.isEmpty else { return }; view.endEditing(true); epoch += 1; let generation = epoch; busy = true; buttons(); show(id == nil ? "正在创建房间" : "正在加入房间")
        let path = id.map { "rooms/\($0)/join" } ?? "rooms"
        let body: [String: Any] = id == nil ? ["user_id": user, "mg_id": "20000001", "request_id": "ios-" + UUID().uuidString] : ["user_id": user]
        api(path, body) { [weak self] result in guard let self, generation == self.epoch else { return }; switch result { case .success(let member): self.room = member; self.roomLabel.text = "房号 \(member["room_id"] as? String ?? "")"; self.buttons(); self.initialize(generation, member); case .failure(let error): self.failure(error) } }
    }
    private func initialize(_ generation: Int, _ member: [String: Any]) {
        guard let app = config["app_id"] as? String, let key = config["app_key"] as? String else { show("应用身份缺失"); return }; show("平台认证中")
        let params = GPInitParams(appId: app, appKey: key, userId: user, service: GPServiceConfig(baseURL: origin))
        sdk.initSDK(params) { [weak self] code, message in
            guard let self, generation == self.epoch, !self.leaving else { return }; guard code == 0 else { self.failure(APIError(message: "平台认证失败 \(code) · \(message)")); return }
            guard self.sdk.getMGList().contains(where: { $0.mgId == 20000001 }) else { self.failure(APIError(message: "桌球尚未授权")); return }; self.load(generation, member)
        }
    }
    private func credential(_ data: [String: Any], _ member: [String: Any]) throws -> String {
        guard data["user_id"] as? String == user, data["room_id"] as? String == member["room_id"] as? String, data["membership_id"] as? String == member["membership_id"] as? String, data["mg_id"] as? String == "20000001", let code = data["code"] as? String else { throw APIError(message: "凭证作用域不匹配") }; return code
    }
    private func load(_ generation: Int, _ member: [String: Any]) {
        guard let id = member["room_id"] as? String else { return }
        api("codes", ["user_id": user, "room_id": id]) { [weak self] result in
            guard let self, generation == self.epoch, !self.leaving else { return }
            do { let data = try result.get(); let code = try self.credential(data, member); self.show("资源加载中"); self.started = false; self.terminalFailed = false; self.snapshot = nil; self.gameEpoch = generation
                let controller = self.sdk.loadMG(GPLoadParams(userId: self.user, roomId: id, code: code, mgId: 20000001, language: "zh-CN"), listener: self); self.controller = controller
                let game = controller.getGameView(); game.translatesAutoresizingMaskIntoConstraints = false; self.gameContainer.addSubview(game); NSLayoutConstraint.activate([game.leadingAnchor.constraint(equalTo: self.gameContainer.leadingAnchor), game.trailingAnchor.constraint(equalTo: self.gameContainer.trailingAnchor), game.topAnchor.constraint(equalTo: self.gameContainer.topAnchor), game.bottomAnchor.constraint(equalTo: self.gameContainer.bottomAnchor)])
            } catch { self.failure(error) }
        }
    }
    func onGameStarted() { guard gameEpoch == epoch else { return }; started = true; busy = false; show("游戏已连接"); buttons(); NSLog("Demo started uid=%@ room=%@", user, room?["room_id"] as? String ?? "") }
    func onExpireCode() {
        guard !leaving, !codePending, let member = room, let id = member["room_id"] as? String else { return }; codePending = true; let generation = epoch
        api("codes", ["user_id": user, "room_id": id]) { [weak self] result in guard let self else { return }; self.codePending = false; guard generation == self.epoch, !self.leaving else { return }; do { self.controller?.updateCode(try self.credential(result.get(), member)) } catch { self.show("补码失败 · \(error.localizedDescription)") } }
    }
    func onGameStateChange(_ state: String, dataJson json: String) {
        guard gameEpoch == epoch, let data = json.data(using: .utf8), let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        if state == "gp_module_state" { snapshot = value; NSLog("Demo room=%@ state=%@", room?["room_id"] as? String ?? "", json); if leaving && !seated { destroy() } }
        if state == "gp_loading" { show("资源加载 · \(value["stage"] as? String ?? "")") }
        if state == "gp_session", let phase = value["state"] as? String { if phase == "failed" { terminalFailed = true }; if phase == "connected" && started { show("游戏已连接") } else if phase != "connected" { show("连接状态 · \(phase)") } }
    }
    func onPlayerStateChange(_ userId: String, state: String, dataJson json: String) { }
    func onError(_ code: Int, message: String) { guard gameEpoch == epoch else { return }; busy = false; show("游戏提示 \(code) · \(message)"); buttons() }
    func onGameDestroyed() { controller = nil; destroying = false; started = false; gameContainer.subviews.forEach { $0.removeFromSuperview() }; if let room { finishLeave(room) } }
    private var seated: Bool { (snapshot?["seats"] as? [String] ?? []).contains(user) }
    private func requestLeave(roomClosed: Bool) {
        guard let member = room, !leaving, !destroying else { return }; leaving = true; busy = true; buttons(); show("退出中")
        guard let controller else { epoch += 1; sdk.uninitSDK(); finishLeave(member); return }
        if roomClosed || terminalFailed || !started || !seated { destroy(); return }
        controller.notifyStateChange("app_common_self_in", dataJson: "{\"isIn\":false,\"seatIndex\":-1,\"teamId\":1}") { [weak self] code, message in if code != 0 { self?.leaving = false; self?.busy = false; self?.show("离座未确认 \(code) · \(message)"); self?.buttons() } }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in guard let self, self.leaving, !self.destroying, self.controller != nil else { return }; self.leaving = false; self.busy = false; self.show("离座尚未获得权威确认，请重试"); self.buttons() }
    }
    private func destroy() { guard !destroying else { return }; destroying = true; epoch += 1; buttons(); controller?.destroyMG() }
    private func finishLeave(_ member: [String: Any]) {
        guard let id = member["room_id"] as? String, let membership = member["membership_id"] as? String else { return }
        api("rooms/\(id)/leave", ["user_id": user, "membership_id": membership]) { [weak self] result in guard let self, self.room?["membership_id"] as? String == membership else { return }; self.sdk.uninitSDK(); self.leaving = false; self.busy = false
            switch result { case .success: self.room = nil; self.snapshot = nil; self.roomLabel.text = "尚未进入房间"; self.show("已退出")
            case .failure(let error): if ["demo_reset", "demo_room_not_found"].contains(error.localizedDescription) { self.room = nil; self.snapshot = nil; self.roomLabel.text = "尚未进入房间"; self.show("Demo 已重启，请重新建房") } else { self.show("退出资格撤销失败 · \(error.localizedDescription)") } }; if case .failure(let error) = result, error.localizedDescription == "demo_reset" { self.config = [:]; self.bootstrap() } else { self.buttons() }
        }
    }
    private func closeRoom(_ id: String) {
        guard !busy else { return }; busy = true; buttons(); show("正在关闭房间"); let deadline = Date().addingTimeInterval(60)
        api("rooms/\(id)/close", ["user_id": user]) { [weak self] result in self?.closeResult(result, id, deadline) }
    }
    private func closeResult(_ result: Result<[String: Any], Error>, _ id: String, _ deadline: Date) {
        do { let value = try result.get(); if value["state"] as? String == "closing", Date() < deadline { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.api("rooms/\(id)") { [weak self] result in self?.closeResult(result, id, deadline) } }; return }
            guard value["room_id"] as? String == id, value["mg_id"] as? String == "20000001", value["state"] as? String == "closed", !(value["close_operation_id"] as? String ?? "").isEmpty, (value["closed_at"] as? Int64 ?? 0) > 0 else { throw APIError(message: "平台关闭尚未确认，请刷新后重试") }
            busy = false
            if room?["room_id"] as? String == id { requestLeave(roomClosed: true) }
            else { show("房间已关闭"); listSignature = nil; listEpoch += 1; listPending = false; buttons(); refreshRooms() }
        } catch { failure(error); listEpoch += 1; listPending = false; refreshRooms() }
    }
    func pauseGame() { foreground = false; updateListPolling(); controller?.pauseMG() }
    func resumeGame() { foreground = true; if config.isEmpty && !busy && room == nil { bootstrap() } else { controller?.playMG() }; updateListPolling() }
    deinit { listTimer?.invalidate() }
}
