import AppKit
import QuartzCore

/// 一個螢幕的桌布視窗：Metal 圖層加上跟著該螢幕更新率的計時器。模擬與繪製資源由所有螢幕共用。
/// 播放時的 CPU 幾乎都花在系統送出畫布的流程，與畫了什麼無關。試過自備 IOSurface 直接當圖層內容：兩張會隔幀才畫，
/// 三張多 22 MB 且偶爾掉幀，CPU 沒有明顯較低
final class WallpaperWindow: NSWindow {
    private static let maxFrameRate: Float = 60
    private let layer = CAMetalLayer()
    private let engine: Engine, renderer: Renderer
    private var link: CADisplayLink?
    private var zoom = Zoom()
    var palette: Palette { didSet { if paused { draw(0) } } }
    var stats: FrameStats?

    /// 停止計時器與繪製，保留靜止畫面
    var paused = true {
        didSet {
            guard paused != oldValue else { return }
            link?.isPaused = paused
            stats?.pause()
        }
    }

    init(screen: NSScreen, engine: Engine, renderer: Renderer, palette: Palette) {
        (self.engine, self.renderer, self.palette) = (engine, renderer, palette)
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
        backgroundColor = NSColor(red: CGFloat(palette.background.x), green: CGFloat(palette.background.y), blue: CGFloat(palette.background.z), alpha: 1)

        layer.device = renderer.device
        layer.pixelFormat = Renderer.pixelFormat
        layer.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        layer.framebufferOnly = true
        layer.isOpaque = true
        layer.maximumDrawableCount = 2   // 每張全螢幕畫布約 22 MB，用最少的張數
        let view = NSView(frame: NSRect(origin: .zero, size: screen.frame.size))
        view.layer = layer               // 先設 layer 再設 wantsLayer：由這裡提供圖層，AppKit 不另建畫布
        view.wantsLayer = true
        contentView = view
        fit(to: screen)
        orderFrontRegardless()

        link = view.displayLink(target: self, selector: #selector(tick))
        link!.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: Self.maxFrameRate, preferred: Self.maxFrameRate)
        link!.isPaused = true
        link!.add(to: .main, forMode: .common)   // common：打開選單時也繼續動
        draw(0)
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    /// 不讓 AppKit 為了避開選單列而移動或縮小視窗
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    override func close() {
        link?.invalidate()   // 計時器強引用 self
        link = nil
        super.close()
    }

    func fit(to screen: NSScreen) {
        let size = CGSize(width: screen.frame.width * screen.backingScaleFactor, height: screen.frame.height * screen.backingScaleFactor)
        if frame != screen.frame { setFrame(screen.frame, display: false) }
        guard layer.drawableSize != size else { return }
        layer.contentsScale = screen.backingScaleFactor
        layer.drawableSize = size
        if paused, link != nil { draw(0) }
    }

    /// 停止期間換組或換配色後重畫一幀
    func redraw() { draw(0) }

    @objc private func tick(_ link: CADisplayLink) {
        stats?.record(link)
        draw(engine.advance(to: link.targetTimestamp))
    }

    private func draw(_ dt: Double) {
        autoreleasepool {
            guard let drawable = layer.nextDrawable() else { stats?.skip(); return }
            zoom.update(dt, engine.positions, aspect: layer.drawableSize.width / layer.drawableSize.height, generation: engine.generation)
            renderer.draw(engine, zoom: zoom, palette: palette, to: drawable.texture, present: drawable)
        }
    }
}

/// --stats：每 10 秒印出幀數與掉幀數：回呼晚到而錯過的，加上拿不到畫布的
final class FrameStats {
    private var last: Double?, start = 0.0, frames = 0, dropped = 0

    func pause() { last = nil; frames = 0; dropped = 0 }

    func skip() { dropped += 1 }

    func record(_ link: CADisplayLink) {
        let now = link.timestamp, period = link.targetTimestamp - link.timestamp
        guard let last else { (self.last, start) = (now, now); return }
        self.last = now
        frames += 1
        dropped += max(Int(((now - last) / period).rounded()) - 1, 0)
        guard now - start >= 10 else { return }
        print(String(format: "%.1f fps，%d 幀，掉 %d 幀", Double(frames) / (now - start), frames, dropped))
        fflush(stdout)
        (start, frames, dropped) = (now, 0, 0)
    }
}
