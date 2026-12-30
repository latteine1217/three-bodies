// 三體動態桌布：每個螢幕一個桌面層視窗，畫同一份即時推演的隨機三體。
// 命令列：--snapshot <檔案.png> [--after <秒>] [--palette <名稱>] [--seed <整數>]：存下播放到第幾秒的畫面後結束。
//         --stats：每 10 秒在標準輸出印出幀數與掉幀數。
import AppKit
import ServiceManagement

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private static let speeds: [(name: String, ratio: Double)] = [("慢", 0.5), ("標準", 1), ("快", 2)]
    private enum Hold { case user, locked, displaySleep, systemSleep, session, lowPower }

    private var windows: [CGDirectDisplayID: WallpaperWindow] = [:]
    private var holds: Set<Hold> = [] { didSet { syncPause() } }
    private var watcher: Timer?
    private var statusItem: NSStatusItem!
    private let renderer: Renderer, engine: Engine
    private var palette = Palette.named(UserDefaults.standard.string(forKey: "palette")) ?? Palette.all[0] {
        didSet {
            UserDefaults.standard.set(palette.id, forKey: "palette")
            windows.values.forEach { $0.palette = palette }
        }
    }
    private var speed = UserDefaults.standard.object(forKey: "speed") as? Double ?? 1 {
        didSet {
            UserDefaults.standard.set(speed, forKey: "speed")
            engine.rate = speed
        }
    }

    init(renderer: Renderer) {
        let supply = Supply(seed: UInt64.random(in: 0...UInt64.max))
        self.renderer = renderer
        engine = renderer.makeEngine(first: supply.first()) { supply.take() }
        super.init()
        supply.prepare()
        if !Self.speeds.contains(where: { $0.ratio == speed }) { speed = 1 }
        engine.rate = speed
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "circles.hexagonpath", accessibilityDescription: "三體動態桌布")
        statusItem.menu = NSMenu()
        statusItem.menu!.delegate = self
        statusItem.menu!.autoenablesItems = false

        observe()
        syncPower()
        syncScreens()
    }

    // MARK: 暫停條件與螢幕

    private func observe() {
        let app = NotificationCenter.default, workspace = NSWorkspace.shared.notificationCenter, system = DistributedNotificationCenter.default()
        func hold(_ center: NotificationCenter, _ on: Notification.Name, _ off: Notification.Name, _ reason: Hold) {
            center.addObserver(forName: on, object: nil, queue: .main) { [unowned self] _ in holds.insert(reason) }
            center.addObserver(forName: off, object: nil, queue: .main) { [unowned self] _ in holds.remove(reason) }
        }
        hold(workspace, NSWorkspace.screensDidSleepNotification, NSWorkspace.screensDidWakeNotification, .displaySleep)
        hold(workspace, NSWorkspace.willSleepNotification, NSWorkspace.didWakeNotification, .systemSleep)
        hold(workspace, NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification, .session)
        // 沒有公開的鎖定 API；這兩個分散式通知是通行做法
        hold(system, .init("com.apple.screenIsLocked"), .init("com.apple.screenIsUnlocked"), .locked)
        app.addObserver(forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main) { [unowned self] _ in syncPower() }
        app.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [unowned self] _ in syncScreens() }
        app.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: nil, queue: .main) { [unowned self] _ in syncPause() }
        // 切換 app 或 Space 時立即檢查，不等下一次輪詢
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
            workspace.addObserver(forName: name, object: nil, queue: .main) { [unowned self] _ in syncPause() }
        }
    }

    /// 有共同的暫停原因時全部停止，否則各螢幕看桌面有沒有露出來。桌布連選單列後方都被完全蓋住時會收到通知，連輪詢也停；
    /// 還露出一條時，其他視窗的移動沒有通知可用，所以每 0.5 秒查一次
    private func syncPause() {
        let active = holds.isEmpty && windows.values.contains { $0.occlusionState.contains(.visible) }
        if active != (watcher != nil) {
            watcher?.invalidate()
            watcher = active ? Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [unowned self] _ in syncPause() } : nil
            watcher?.tolerance = 0.1
        }
        let covers = active ? coveringRects() : []
        for screen in NSScreen.screens {
            guard let id = screen.displayID, let window = windows[id] else { continue }
            let show = active && window.occlusionState.contains(.visible) && !isCovered(screen.visibleFrame, by: covers)
            if show, windows.values.allSatisfy(\.paused) { engine.resume() }   // 全部停過之後第一個恢復的：不追趕
            window.paused = !show
        }
        // 停下的螢幕都要留著全亮的畫面。上次沒畫成功的也在這裡補
        if !windows.isEmpty, windows.values.allSatisfy(\.paused) { engine.settle() }
        for window in windows.values where window.paused && window.dim { window.redraw() }
    }

    private func syncPower() {
        if ProcessInfo.processInfo.isLowPowerModeEnabled { holds.insert(.lowPower) } else { holds.remove(.lowPower) }
    }

    /// 讓視窗與目前的螢幕一致：新螢幕開視窗、消失的關掉、其餘對齊大小
    private func syncScreens() {
        var gone = windows
        for screen in NSScreen.screens {
            guard let id = screen.displayID else { continue }
            if let window = gone.removeValue(forKey: id) {
                window.fit(to: screen)
                continue
            }
            let window = WallpaperWindow(screen: screen, engine: engine, renderer: renderer, palette: palette)
            if args.contains("--stats") { window.stats = FrameStats() }
            windows[id] = window
        }
        for (id, window) in gone {
            window.close()
            windows[id] = nil
        }
        syncPause()
    }

    // MARK: 選單（每次打開時重建，狀態一律取當下的）

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        @discardableResult
        func add(_ title: String, _ action: Selector?, checked: Bool = false, value: Any? = nil, to target: NSMenu) -> NSMenuItem {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            item.state = checked ? .on : .off
            item.representedObject = value
            target.addItem(item)
            return item
        }
        func submenu(_ title: String) -> NSMenu {
            let sub = NSMenu()
            sub.autoenablesItems = false
            add(title, nil, to: menu).submenu = sub
            return sub
        }
        if let reason = pauseReason(lowPower: holds.contains(.lowPower), held: !holds.isEmpty, paused: windows.values.map(\.paused)) {
            add(reason, nil, to: menu).isEnabled = false
            menu.addItem(.separator())
        }
        add(holds.contains(.user) ? "繼續" : "暫停", #selector(togglePause), to: menu)
        add("換一組", #selector(next), to: menu)
        menu.addItem(.separator())

        let colors = submenu("配色")
        for p in Palette.all { add(p.name, #selector(choosePalette), checked: palette.id == p.id, value: p.id, to: colors) }
        let pace = submenu("速度")
        for s in Self.speeds { add(s.name, #selector(chooseSpeed), checked: speed == s.ratio, value: s.ratio, to: pace) }
        menu.addItem(.separator())

        add("登入時啟動", #selector(toggleLogin), checked: SMAppService.mainApp.status == .enabled, to: menu)
        add("結束", #selector(quit), to: menu)
    }

    @objc private func togglePause() { if holds.remove(.user) == nil { holds.insert(.user) } }
    @objc private func next() {
        // 停止中沒有動畫可以淡出，直接換好並重畫；還沒準備好下一組時改為恢復後再換
        if windows.values.allSatisfy(\.paused), engine.nextImmediately() { windows.values.forEach { $0.redraw() } } else { engine.next() }
    }
    @objc private func choosePalette(_ item: NSMenuItem) { palette = Palette.named(item.representedObject as? String)! }
    @objc private func chooseSpeed(_ item: NSMenuItem) { speed = item.representedObject as! Double }

    @objc private func toggleLogin() {
        let service = SMAppService.mainApp
        do {
            if service.status == .enabled { try service.unregister() } else { try service.register() }
        } catch {
            NSApp.activate()
            NSAlert(error: error).runModal()
        }
        if service.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }   // 使用者曾在系統設定關掉，須由本人重新允許
    }

    @objc private func quit() { NSApp.terminate(nil) }
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

/// 取得獨占鎖，直到程序結束才釋放；已有另一個執行個體時回傳 false。用檔案鎖而不是查詢程序清單：同時開啟兩份也只有一份成功
func acquireInstanceLock() -> Bool {
    let dir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(Bundle.main.bundleIdentifier!)
    do { try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) } catch { fail("無法建立 \(dir.path)：\(error)") }
    let fd = open(dir.appendingPathComponent("instance.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
    guard fd >= 0 else { fail("無法開啟 instance.lock：\(String(cString: strerror(errno)))") }
    return flock(fd, LOCK_EX | LOCK_NB) == 0
}

let args = CommandLine.arguments
func option(_ name: String) -> String? {
    guard let i = args.firstIndex(of: name) else { return nil }
    guard i + 1 < args.count else { fail("\(name) 缺少參數") }
    return args[i + 1]
}

if let path = option("--snapshot") {
    guard let seconds = Double(option("--after") ?? "0"), seconds >= 0, seconds <= 36000 else { fail("--after 要是 0 到 36000 的秒數") }
    guard let seed = option("--seed").map({ UInt64($0) }) ?? UInt64.random(in: 0...UInt64.max) else { fail("--seed 要是 0 以上的整數") }
    let name = option("--palette") ?? UserDefaults.standard.string(forKey: "palette") ?? Palette.all[0].id
    guard let palette = Palette.named(name) else { fail("沒有這個配色：\(name)。可用：\(Palette.all.map { "\($0.id)（\($0.name)）" }.joined(separator: "、"))") }
    let screen = NSScreen.main, scale = screen?.backingScaleFactor ?? 2, size = screen?.frame.size ?? CGSize(width: 1470, height: 956)
    do {
        let shot = try Offscreen(seed: seed, width: Int(size.width * scale), height: Int(size.height * scale))
        shot.run(seconds)
        try shot.writePNG(palette, to: URL(fileURLWithPath: path))
    } catch { fail("快照失敗：\(error)") }
    print("\(path)（種子 \(seed)）")
    exit(0)
}

guard acquireInstanceLock() else { fail("三體動態桌布已在執行") }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate: AppDelegate
do { delegate = AppDelegate(renderer: try Renderer()) } catch { fail("無法使用 Metal：\(error)") }
app.delegate = delegate
app.run()
