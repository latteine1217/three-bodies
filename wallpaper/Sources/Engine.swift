import Foundation
import simd

/// 軌跡的一個取樣，與著色器共用。t 對 Engine.timeWrap 取餘數，Float 才有足夠精度
struct Knot { var position: SIMD2<Float>; var time: Float; var pad: Float = 0 }

/// 所有螢幕共用的一份模擬：推進、軌跡取樣、換組與淡入淡出。
/// 記憶體在建立時就配置好（knots 是 GPU 可直接讀的環狀緩衝），之後每幀不再配置
final class Engine {
    static let baseRate = 0.55          // 標準速度：每秒推進的模擬時間
    static let maxFrame = 0.1           // 單幀最多推進的秒數：卡頓之後從當下繼續，不補算
    static let fade = 1.0               // 淡出、淡入各幾秒
    static let trailSpan = 12.0         // 軌跡長度（模擬時間，標準速度約 22 秒）
    static let timeWrap = 1024.0
    static let capacity = 4096          // 每個天體的取樣數
    static let drawn = capacity - 256   // 最多畫這麼多筆：最舊的格子可能正被覆寫，而 GPU 還在讀上一幀
    /// 走完這個角度或距離就取一筆，折線與真正曲線的差距不到半個像素
    private static let maxTurn = cos(0.05), maxGap = 0.03

    let knots: UnsafeMutablePointer<Knot>
    /// 各天體寫入過的總筆數；最新一筆在 (count - 1) % capacity
    private(set) var counts = (0, 0, 0)
    private(set) var system: System
    private(set) var opacity: Float = 0
    private(set) var generation = 0     // 換過幾組
    private(set) var lastBlowup: Blowup?
    var rate = 1.0                      // 相對標準速度

    private enum Phase { case fadeIn, play, fadeOut, waiting }
    private var phase = Phase.fadeIn
    private var frozen = false          // 數值已不可信：停在原地等淡出
    private var before: System          // 上一步的狀態，畫面在兩步之間內插
    private var clock = 0.0             // 畫面目前的模擬時間，介於 before.t 與 system.t
    private var lastTime: Double?
    private var steps = 0
    private var lastKnot = (Knot(position: .zero, time: 0), Knot(position: .zero, time: 0), Knot(position: .zero, time: 0))
    private var lastDirection = (Vec.zero, Vec.zero, Vec.zero)
    private let supply: () -> System?

    /// supply：取得下一組，還沒準備好時回傳 nil（畫面維持全暗，下一幀再問）。knots 要能放 3 × capacity 筆
    init(knots: UnsafeMutablePointer<Knot>, first: System, supply: @escaping () -> System?) {
        (self.knots, self.supply, system, before) = (knots, supply, first, first)
        start(first)
    }

    /// 畫面目前的天體位置：前後兩步以 Hermite 曲線內插
    var positions: (Vec, Vec, Vec) {
        let h = system.t - before.t
        guard h > 0 else { return system.x }
        let s = min(max((clock - before.t) / h, 0), 1), s2 = s * s, s3 = s2 * s
        func at(_ a: Vec, _ u: Vec, _ b: Vec, _ w: Vec) -> Vec {
            let start = (2 * s3 - 3 * s2 + 1) * a + (s3 - 2 * s2 + s) * h * u
            return start + (3 * s2 - 2 * s3) * b + (s3 - s2) * h * w
        }
        return (at(before.x.0, before.v.0, system.x.0, system.v.0), at(before.x.1, before.v.1, system.x.1, system.v.1), at(before.x.2, before.v.2, system.x.2, system.v.2))
    }
    var time: Float { Float(clock.truncatingRemainder(dividingBy: Self.timeWrap)) }
    var simulatedTime: Double { clock }

    // MARK: 推進

    /// 推進到 now（秒，單調時鐘）。多個螢幕各自呼叫也只會前進一次
    func advance(to now: Double) {
        guard let last = lastTime else { lastTime = now; return }
        guard now > last else { return }
        lastTime = now
        let dt = min(now - last, Self.maxFrame)
        updatePhase(dt)
        if !frozen, phase != .waiting { run(to: clock + dt * rate * Self.baseRate) }
    }

    /// 暫停後恢復時呼叫：從當下繼續，不追趕
    func resume() { lastTime = nil }

    /// 淡出後換下一組
    func next() { if phase != .waiting { phase = .fadeOut } }

    /// 畫面停止時換組：沒有動畫可以淡出，直接換好。下一組還沒準備好時回傳 false
    func nextImmediately() -> Bool {
        guard let s = supply() else { return false }
        start(s)
        (phase, opacity) = (.play, 1)
        return true
    }

    /// 所有螢幕都停下時呼叫：收成全亮的畫面。恢復後從這個畫面接著播，不會突然變暗
    func settle() {
        guard opacity < 1 else { return }
        if phase == .fadeIn { (phase, opacity) = (.play, 1); return }
        // 正要換組：直接換好。下一組還沒準備好時先留住這組，恢復後再淡出
        if !nextImmediately() { (phase, opacity) = (.fadeOut, 1) }
    }

    private func updatePhase(_ dt: Double) {
        let d = Float(dt / Self.fade)
        switch phase {
        case .play: break
        case .fadeIn:
            opacity = min(opacity + d, 1)
            if opacity == 1 { phase = .play }
        case .fadeOut:
            opacity = max(opacity - d, 0)
            if opacity == 0 { phase = .waiting }
        case .waiting:
            if let s = supply() { start(s) }
        }
    }

    private func start(_ s: System) {
        (system, before, counts, steps, frozen) = (s, s, (0, 0, 0), 0, false)
        clock = 0
        generation += 1
        (phase, opacity) = (.fadeIn, 0)
        record(force: true)
        run(to: Self.trailSpan)   // 先走一段，淡入時已有完整的軌跡
    }

    private func run(to target: Double) {
        while system.t < target {
            before = system
            system.advance()
            steps += 1
            // 距離太近時步長極小，每步都檢查；平時隔幾步查一次
            if system.nextStep < System.minStep * 4 || steps % 16 == 0, let why = system.blowup {
                lastBlowup = why
                if why != .escaped { (system, frozen) = (before, true) }
                next()
                if frozen { clock = system.t; return }
            }
            record(force: false)
        }
        clock = target
    }

    private func record(force: Bool) {
        let t = Float(system.t.truncatingRemainder(dividingBy: Self.timeWrap))
        record(0, system.x.0, system.v.0, t, &counts.0, &lastKnot.0, &lastDirection.0, force)
        record(1, system.x.1, system.v.1, t, &counts.1, &lastKnot.1, &lastDirection.1, force)
        record(2, system.x.2, system.v.2, t, &counts.2, &lastKnot.2, &lastDirection.2, force)
    }

    @inline(__always)
    private func record(_ body: Int, _ x: Vec, _ v: Vec, _ t: Float, _ count: inout Int, _ last: inout Knot, _ direction: inout Vec, _ force: Bool) {
        let p = SIMD2<Float>(x), u = v / max(length(v), 1e-12)
        guard force || dot(u, direction) < Self.maxTurn || distance(p, last.position) > Float(Self.maxGap) else { return }
        last = Knot(position: p, time: t)
        direction = u
        knots[body * Self.capacity + count % Self.capacity] = last
        count += 1
    }

    /// 測試用：把天體換成指定狀態
    func replace(_ s: System) { (system, before, clock) = (s, s, s.t) }
}

/// 在背景預先找好下一組，換組時不必等
final class Supply {
    private var rng: Seeded
    private var ready: System?
    private var busy = false

    init(seed: UInt64) { rng = Seeded(seed) }

    func first() -> System { System.lasting(&rng) }

    /// 取走準備好的一組並開始找再下一組（只在主執行緒呼叫）
    func take() -> System? {
        let s = ready
        ready = nil
        prepare()
        return s
    }

    func prepare() {
        guard ready == nil, !busy else { return }
        busy = true
        var copy = rng
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let s = System.lasting(&copy)
            DispatchQueue.main.async { guard let self else { return }; (self.rng, self.ready, self.busy) = (copy, s, false) }
        }
    }
}
