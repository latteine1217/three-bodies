// 三體動態桌布：每個螢幕一個桌面層視窗，內容是 app 內的桌布網頁（web/ 的 npm run build:wallpaper）。
// 命令列：--snapshot <檔案.png> [--after <秒>]：存下播放到第幾秒的畫面後結束（預設 5 秒）。
import AppKit
import ServiceManagement

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private static let speeds: [(name: String, ratio: Double)] = [("慢", 0.5), ("標準", 1), ("快", 2)]
    private enum Hold { case user, locked, displaySleep, systemSleep, session, lowPower }

    private var windows: [CGDirectDisplayID: WallpaperWindow] = [:]
    private var holds: Set<Hold> = [] { didSet { windows.values.forEach { $0.suspended = !holds.isEmpty } } }
    private var presets: [Preset] = []
    private var statusItem: NSStatusItem!
    private var settings = Settings(preset: UserDefaults.standard.string(forKey: "preset"), speed: UserDefaults.standard.object(forKey: "speed") as? Double ?? 1) {
        didSet {
            UserDefaults.standard.set(settings.preset, forKey: "preset")
            UserDefaults.standard.set(settings.speed, forKey: "speed")
            windows.values.forEach { $0.apply(settings) }
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if !Self.speeds.contains(where: { $0.ratio == settings.speed }) { settings.speed = 1 }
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
    }

    private func syncPower() {
        if ProcessInfo.processInfo.isLowPowerModeEnabled { holds.insert(.lowPower) } else { holds.remove(.lowPower) }
    }

    /// 讓視窗與目前的螢幕一致：新螢幕開視窗、消失的關掉、其餘對齊大小
    private func syncScreens() {
        var gone = windows
        for screen in NSScreen.screens {
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID else { continue }
            if let window = gone.removeValue(forKey: id) {
                window.setFrame(screen.frame, display: true)
                continue
            }
            let window = WallpaperWindow(screen: screen, settings: settings)
            window.suspended = !holds.isEmpty
            window.onReady = { [unowned self] list in
                presets = list
                if let id = settings.preset, !list.contains(where: { $0.id == id }) { settings.preset = nil }   // 記住的那組在新版已移除：改回自動輪播
            }
            windows[id] = window
        }
        for (id, window) in gone {
            window.close()
            windows[id] = nil
        }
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
        if holds.contains(.lowPower) {
            add("低耗電模式中，已自動暫停", nil, to: menu).isEnabled = false
            menu.addItem(.separator())
        }
        add(holds.contains(.user) ? "繼續" : "暫停", #selector(togglePause), to: menu)
        // 固定某組時「下一組」仍是同一組，照實標示
        add(settings.preset == nil || settings.preset == "random" ? "下一組" : "重播這一組", #selector(next), to: menu)
        menu.addItem(.separator())

        let choices = submenu("起始條件")
        add("自動輪播", #selector(choosePreset), checked: settings.preset == nil, to: choices)
        choices.addItem(.separator())
        for p in presets { add(p.name, #selector(choosePreset), checked: settings.preset == p.id, value: p.id, to: choices) }
        let pace = submenu("速度")
        for s in Self.speeds { add(s.name, #selector(chooseSpeed), checked: settings.speed == s.ratio, value: s.ratio, to: pace) }
        menu.addItem(.separator())

        add("登入時啟動", #selector(toggleLogin), checked: SMAppService.mainApp.status == .enabled, to: menu)
        add("結束", #selector(quit), to: menu)
    }

    @objc private func togglePause() { if holds.remove(.user) == nil { holds.insert(.user) } }
    @objc private func next() { windows.values.forEach { $0.next() } }
    @objc private func choosePreset(_ item: NSMenuItem) { settings.preset = item.representedObject as? String }
    @objc private func chooseSpeed(_ item: NSMenuItem) { settings.speed = item.representedObject as! Double }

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

/// --snapshot：只開主螢幕一個視窗，不建立選單列圖示
final class SnapshotDelegate: NSObject, NSApplicationDelegate {
    private let url: URL, seconds: Double
    private var window: WallpaperWindow?

    init(url: URL, seconds: Double) { (self.url, self.seconds) = (url, seconds) }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let screen = NSScreen.main else { fail("沒有螢幕") }
        window = WallpaperWindow(screen: screen, settings: Settings(preset: UserDefaults.standard.string(forKey: "preset"), speed: 1))
        window!.onReady = { [unowned self] _ in
            window!.onReady = nil
            window!.snapshot(after: seconds, to: url) { [unowned self] error in
                if let error { fail("快照失敗：\(error)") }
                print(url.path)
                exit(0)
            }
        }
        Timer.scheduledTimer(withTimeInterval: 60, repeats: false) { _ in fail("快照逾時") }
    }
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

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate: NSApplicationDelegate
if let path = option("--snapshot") {
    guard let seconds = Double(option("--after") ?? "5"), seconds >= 0, seconds <= 3600 else { fail("--after 要是 0 到 3600 的秒數") }
    delegate = SnapshotDelegate(url: URL(fileURLWithPath: path), seconds: seconds)
} else {
    guard acquireInstanceLock() else { fail("三體動態桌布已在執行") }
    delegate = AppDelegate()
}
app.delegate = delegate
app.run()
