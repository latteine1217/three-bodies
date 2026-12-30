import AppKit
import WebKit

struct Preset: Equatable { let id, name: String }

/// 選單的選擇，所有螢幕共用
struct Settings { var preset: String?; var speed: Double }

/// 一個螢幕的桌布視窗。網頁畫好第一幀之前（含當掉後重新載入期間）完全透明，露出使用者原本的桌布。
final class WallpaperWindow: NSWindow, WKNavigationDelegate, WKScriptMessageHandler {
    private static let page = Bundle.main.url(forResource: "index", withExtension: "html")!
    private let webView: WKWebView
    private var settings: Settings
    private var ready = false
    private var failures = 0
    private var retry: Timer?
    private var occlusion: NSObjectProtocol?
    var onReady: (([Preset]) -> Void)?
    /// 整個 app 共同的暫停原因（使用者、鎖定、睡眠、低耗電）；被遮住則由各視窗自行判斷
    var suspended = false { didSet { syncPause() } }

    init(screen: NSScreen, settings: Settings) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: NSRect(origin: .zero, size: screen.frame.size), configuration: config)
        self.settings = settings
        super.init(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)

        // 系統桌布在 desktopWindow 這一層以下，桌面圖示在它上方 20 層
        level = NSWindow.Level(Int(CGWindowLevelForKey(.desktopWindow)) + 1)
        collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenNone]
        ignoresMouseEvents = true
        isReleasedWhenClosed = false
        hasShadow = false
        canHide = false
        isExcludedFromWindowsMenu = true
        animationBehavior = .none
        backgroundColor = .black
        alphaValue = 0

        webView.autoresizingMask = [.width, .height]
        webView.underPageBackgroundColor = .black
        webView.navigationDelegate = self
        config.userContentController.add(self, name: "wallpaper")   // 強引用 self，close() 時移除
        contentView = webView
        occlusion = NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification, object: self, queue: .main) { [weak self] _ in self?.syncPause() }
        setFrame(screen.frame, display: true)
        orderFrontRegardless()
        load()
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    /// 不讓 AppKit 為了避開選單列而移動或縮小視窗
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    override func close() {
        retry?.invalidate()
        if let occlusion { NotificationCenter.default.removeObserver(occlusion) }
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "wallpaper")
        super.close()
    }

    // MARK: 操作（網頁還沒準備好時只記住設定，準備好後一次套用）

    func apply(_ new: Settings) {
        settings = new
        guard ready else { return }
        call("setPreset", settings.preset.map { "'\($0)'" } ?? "null")
        call("setSpeed", "\(settings.speed)")
    }

    func next() { if ready { call("next", "") } }

    private func syncPause() {
        if ready { call("setPaused", "\(suspended || !occlusionState.contains(.visible))") }
    }

    private func call(_ function: String, _ argument: String) {
        // 末尾的 0：不把函式回傳值傳回來
        webView.evaluateJavaScript("window.trisolaris.wallpaper.\(function)(\(argument)); 0") { _, error in
            if let error { NSLog("%@(%@) 失敗：%@", function, argument, "\(error)") }
        }
    }

    // MARK: 載入與恢復

    private func load() {
        var url = URLComponents(url: Self.page, resolvingAgainstBaseURL: false)!
        if let preset = settings.preset { url.queryItems = [URLQueryItem(name: "preset", value: preset)] }
        webView.loadFileURL(url.url!, allowingReadAccessTo: Self.page)
    }

    /// 網頁程序當掉或載入失敗：重新載入，連續失敗時間隔加倍（1 秒到 1 分鐘）。WebGL 失敗由網頁自己重載
    private func recover(_ why: String) {
        ready = false
        alphaValue = 0
        let delay = min(pow(2, Double(failures)), 60)
        failures += 1
        NSLog("%@，%.0f 秒後重新載入", why, delay)
        schedule(after: delay) { [weak self] in self?.load() }
    }

    private func schedule(after delay: TimeInterval, _ body: @escaping () -> Void) {
        retry?.invalidate()
        retry = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { _ in body() }
    }

    /// 唯一的訊息：第一幀已畫好，內容是起始條件清單。網頁自行重載後也會再送一次
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let list = message.body as? [[String: String]] else { return }
        ready = true
        alphaValue = 1
        schedule(after: 60) { [weak self] in self?.failures = 0 }   // 穩定執行一分鐘才算恢復，避免一載入就當掉時不斷重試
        onReady?(list.compactMap { p in p["id"].flatMap { id in p["name"].map { Preset(id: id, name: $0) } } })
        apply(settings)
        syncPause()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { recover("網頁程序結束") }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        recover("載入失敗：\(error.localizedDescription)")
    }

    // MARK: 快照

    /// 直接推進 seconds 秒（不必等待，也不受視窗被遮住影響）並存成 PNG
    func snapshot(after seconds: Double, to url: URL, done: @escaping (Error?) -> Void) {
        webView.evaluateJavaScript("window.trisolaris.wallpaper.setPaused(true); window.trisolaris.debug.advance(\(seconds)); 0") { [webView] _, error in
            if let error { return done(error) }
            webView.takeSnapshot(with: nil) { image, error in
                guard let tiff = image?.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else {
                    return done(error ?? CocoaError(.fileWriteUnknown))
                }
                do { try png.write(to: url); done(nil) } catch { done(error) }
            }
        }
    }
}
