import AppKit
import simd

let args = CommandLine.arguments
if args.count == 8, args[1] == "record" {
    let shot = try Offscreen(seed: UInt64(args[2])!, width: Int(args[6])!, height: Int(args[7])!), palette = Palette.named(args[5])!
    shot.run(Double(args[3])!)
    for _ in 0..<Int(Double(args[4])! * 60) { shot.run(1.0 / 60); FileHandle.standardOutput.write(try shot.pixels(palette)) }
    exit(0)
}

var failed = 0
func check(_ name: String, _ ok: Bool, _ info: String = "") { print("\(ok ? "PASS" : "FAIL")  \(name)  \(info)"); if !ok { failed += 1 } }
func f(_ x: Double) -> String { String(format: "%.1e", x) }

// MARK: 物理
do {
    // 等質量 8 字形解：走完一個週期回到原點
    let p = Vec(0.97000436, -0.24308753), w = Vec(-0.93240737, -0.86473146)
    let eight = System(m: (1, 1, 1), x: (p, -p, .zero), v: (-w / 2, -w / 2, w))
    func after(_ T: Double, _ s: System, _ refine: Double) -> System {
        var s = s; s.refine = refine
        while s.t < T - System.step / refine { s.advance() }
        s.refine = max(s.nextStep * s.refine / (T - s.t), 1); s.advance()   // 最後一步剛好停在 T
        return s
    }
    func gap(_ a: System, _ b: System) -> Double { max(distance(a.x.0, b.x.0), distance(a.x.1, b.x.1), distance(a.x.2, b.x.2)) }
    let back = gap(after(6.32591398, eight, 1), eight)
    check("8 字形解走完一個週期回到原點", back < 1e-6, "差 \(f(back))")

    // 步長減半：四階方法的誤差應縮小約 16 倍
    var ratios: [Double] = [], gaps: [Double] = []
    for seed in 0..<15 {
        var rng = Seeded(UInt64(seed)); let s = System.lasting(&rng)
        let a = after(6, s, 1), b = after(6, s, 2), c = after(6, s, 4)
        gaps.append(gap(a, b)); ratios.append(gap(a, b) / max(gap(b, c), 1e-15))
    }
    ratios.sort(); gaps.sort()   // 混沌會放大近距交會時的誤差，少數種子還沒進入四階的漸近區，所以看中位數、多數與「每一組都縮小」
    check("步長減半後結果收斂", gaps[7] < 1e-5 && ratios[7] > 12 && ratios[2] > 8 && ratios[0] > 1, "15 組在 t = 6 的位置差：中位 \(f(gaps[7]))、最多 \(f(gaps[14]))；誤差縮小倍數：中位 \(String(format: "%.1f", ratios[7]))、最少 \(String(format: "%.1f", ratios[0]))")
}

do {
    var rng = Seeded(7), legal = true, near = 9.0
    for _ in 0..<2000 {
        let s = System.random(&rng), total = s.m.0 + s.m.1 + s.m.2
        let com = (s.m.0 * s.x.0 + s.m.1 * s.x.1 + s.m.2 * s.x.2) / total, drift = (s.m.0 * s.v.0 + s.m.1 * s.v.1 + s.m.2 * s.v.2) / total
        near = min(near, distance(s.x.0, s.x.1), distance(s.x.1, s.x.2), distance(s.x.0, s.x.2))
        legal = legal && length(com) < 1e-12 && length(drift) < 1e-12 && s.energy < 0 && [s.m.0, s.m.1, s.m.2].allSatisfy { (0.8...1.2).contains($0) }
    }
    check("2000 組隨機初始條件：質心靜止、總能量為負、不重疊", legal && near >= System.minSeparation, "最近距離 \(String(format: "%.2f", near))")
    var a = Seeded(5), b = Seeded(5), c = Seeded(6)
    let same = System.lasting(&a), again = System.lasting(&b), other = System.lasting(&c)
    check("同種子結果相同，不同種子不同", same.x.0 == again.x.0 && same.x.0 != other.x.0)

    var drift = 0.0, moved = 0.0, short = 0
    for seed in 0..<20 {
        var r = Seeded(UInt64(100 + seed)); var s = System.lasting(&r); var n = 0
        while s.t < 60 { s.advance(); n += 1; if n % 16 == 0, s.blowup != nil { break } }   // 標準速度約 110 秒
        if s.t < 40 { short += 1 }
        drift = max(drift, s.drift)
        moved = max(moved, length((s.m.0 * s.x.0 + s.m.1 * s.x.1 + s.m.2 * s.x.2) / (s.m.0 + s.m.1 + s.m.2)))
    }
    check("20 組各播 110 秒：能量守恆、質心不動、沒有一開場就爆", drift < System.maxDrift && moved < 1e-9 && short == 0, "能量漂移最多 \(f(drift))，質心位移 \(f(moved))")
}

// MARK: 換組與恢復
final class Rig {
    let memory = UnsafeMutablePointer<Knot>.allocate(capacity: 3 * Engine.capacity)
    var rng: Seeded, engine: Engine!, now = 0.0
    init(_ seed: UInt64) { rng = Seeded(seed); engine = Engine(knots: memory, first: System.lasting(&rng)) { [unowned self] in System.lasting(&rng) }; engine.advance(to: 0) }
    func run(_ seconds: Double, fps: Double = 60) { for _ in 0..<Int((seconds * fps).rounded()) { now += 1 / fps; engine.advance(to: now) } }
}
do {
    let q = 1.0
    let cases: [(String, Blowup, System)] = [
        ("甩出", .escaped, System(m: (1, 1, 1), x: (Vec(-0.5, 0), Vec(0.5, 0), Vec(5, 0)), v: (Vec(0, -0.7), Vec(0, 0.7), Vec(3, 0)))),
        ("正面對撞", .collided, System(m: (1, 1, 1), x: (Vec(-0.05, 0), Vec(0.05, 0), Vec(0, 2)), v: (.zero, .zero, Vec(q, 0)))),
        ("非有限值", .nonFinite, System(m: (1, 1, 1), x: (Vec(.nan, 0), Vec(0.5, 0), Vec(0, 2)), v: (.zero, .zero, .zero))),
    ]
    for (name, why, bad) in cases {
        let r = Rig(3); r.run(3)
        let before = r.engine.generation; r.engine.replace(bad)
        var low: Float = 1, jump: Float = 0, last = r.engine.opacity, took = 0.0, finite = true
        while took < 6 { r.run(1.0 / 60); took += 1.0 / 60; let o = r.engine.opacity; low = min(low, o); jump = max(jump, abs(o - last)); last = o
            if why != .nonFinite || r.engine.generation > before { let p = r.engine.positions; finite = finite && p.0.x.isFinite && p.1.x.isFinite && p.2.x.isFinite } }
        check("\(name)：淡出、換組、淡入", r.engine.lastBlowup == why && r.engine.generation == before + 1 && low == 0 && jump < 0.02 && last == 1 && finite, "判定 \(r.engine.lastBlowup.map { "\($0)" } ?? "無")")
    }
    let r = Rig(4); r.run(2)
    let t0 = r.engine.simulatedTime; r.engine.resume(); r.now += 8 * 3600; r.engine.advance(to: r.now); let t1 = r.engine.simulatedTime
    r.run(1.0 / 60); let t2 = r.engine.simulatedTime
    check("暫停 8 小時後恢復：不追趕", t1 == t0 && t2 - t1 < 0.02, "恢復後第一幀前進 \(String(format: "%.4f", t2 - t1))")
    r.now += 30; r.engine.advance(to: r.now)
    check("卡頓 30 秒：最多只補 0.1 秒", r.engine.simulatedTime - t2 < Engine.maxFrame * Engine.baseRate + 1e-9)

    let a = Rig(8), b = Rig(8), c = Rig(8); a.run(20, fps: 60); b.run(20, fps: 144); c.run(20, fps: 24)
    let d = max(distance(a.engine.positions.0, b.engine.positions.0), distance(a.engine.positions.0, c.engine.positions.0))
    check("畫面更新率不影響軌道（24、60、144 fps）", d < 1e-6, "20 秒後位置差 \(f(d))")
    a.engine.advance(to: a.now); let same = a.engine.simulatedTime; a.engine.advance(to: a.now)
    check("多個螢幕在同一時刻各呼叫一次，只前進一次", a.engine.simulatedTime == same)
}

// MARK: 各螢幕的鏡頭
do {
    let aspect = 1470.0 / 956
    for late in [0, 0.001, 0.008] {
        var worst = 0.0
        for seed in 0..<8 {
            let alone = Rig(UInt64(seed)), shared = Rig(UInt64(seed))
            var one = Zoom(), a = Zoom(), b = Zoom()
            for i in 1...(60 * 60) {
                let now = Double(i) / 60
                one.advance(alone.engine, to: now, aspect: aspect)
                a.advance(shared.engine, to: now, aspect: aspect)
                b.advance(shared.engine, to: now + late, aspect: aspect)
                // 錯開的螢幕可能早一幀換組，那一幀不比
                guard alone.engine.generation == shared.engine.generation else { continue }
                worst = max(worst, abs(a.halfHeight / one.halfHeight - 1), abs(b.halfHeight / one.halfHeight - 1))
            }
        }
        check("兩個螢幕相差 \(Int(late * 1000)) ms：鏡頭與單螢幕一致", worst < 0.03, "畫面半高最多差 \(String(format: "%.1f", worst * 100))%")
    }
    // 一個螢幕停住、另一個繼續播：恢復的第一幀鏡頭不動，之後照常跟
    let r = Rig(2); var a = Zoom(), b = Zoom()
    for i in 1...300 { a.advance(r.engine, to: Double(i) / 60, aspect: aspect); b.advance(r.engine, to: Double(i) / 60, aspect: aspect) }
    b.pause()
    let held = b.halfHeight, group = r.engine.generation
    for i in 301...600 { a.advance(r.engine, to: Double(i) / 60, aspect: aspect) }
    b.advance(r.engine, to: 10 + 1.0 / 60, aspect: aspect)
    let first = b.halfHeight
    b.advance(r.engine, to: 10 + 2.0 / 60, aspect: aspect)
    check("單一螢幕暫停後恢復：鏡頭不追趕", r.engine.generation == group && first == held && b.halfHeight != held, "第一幀差 \(f(abs(first - held)))")
}

// MARK: 靜止畫面
do {
    let palette = Palette.all[0]
    /// 與背景不同的像素數，超過三個光點的面積總和（dots）就代表也有軌跡；畫面不是全亮（光點中心不是白色）時回傳 0
    func lit(_ shot: Offscreen, still: Bool = false) throws -> Int {
        let data = [UInt8](try shot.pixels(palette, still: still))   // BGRA；餘燼的背景是 0x100d0c
        guard stride(from: 0, to: data.count, by: 4).contains(where: { min(data[$0], data[$0 + 1], data[$0 + 2]) >= 250 }) else { return 0 }
        return stride(from: 0, to: data.count, by: 4).filter { abs(Int(data[$0]) - 12) > 2 || abs(Int(data[$0 + 1]) - 13) > 2 || abs(Int(data[$0 + 2]) - 16) > 2 }.count
    }
    let dots = Int(3 * Double.pi * pow(26 * 400.0 / 900, 2))
    let moments: [(String, (Offscreen) -> Void)] = [
        ("啟動", { _ in }), ("淡入", { $0.run(0.3) }), ("淡出", { $0.run(3); $0.engine.next(); $0.run(0.7) }),
        ("等待下一組", { $0.run(3); $0.engine.next(); while $0.engine.opacity > 0 { $0.run(1.0 / 60) } }),
    ]
    for (name, reach) in moments {
        let one = try Offscreen(seed: 7, width: 640, height: 400); reach(one)
        let dim = one.engine.opacity, n = try lit(one, still: true)
        check("\(name)時單一螢幕停下：全亮、有軌跡，不影響其他螢幕", dim < 1 && n > dots && one.engine.opacity == dim, "\(n) 個像素（光點最多 \(dots)）")
        let all = try Offscreen(seed: 7, width: 640, height: 400); reach(all)
        all.engine.settle()
        let opacity = all.engine.opacity
        let m = try lit(all)
        all.engine.resume(); all.run(0.5)
        check("\(name)時全部停下：全亮、有軌跡，恢復後接著播", opacity == 1 && m > dots && all.engine.opacity == 1, "\(m) 個像素")
    }
    // 下一組還沒準備好：留住目前這組，恢復後才從全亮開始淡出
    for wait in [0.5, 1.5] {
        var rng = Seeded(3), next: System?
        let memory = UnsafeMutablePointer<Knot>.allocate(capacity: 3 * Engine.capacity)
        let e = Engine(knots: memory, first: System.lasting(&rng)) { next }
        var now = 0.0
        func run(_ s: Double) { for _ in 0..<Int(s * 60) { now += 1.0 / 60; e.advance(to: now) } }
        run(3); e.next(); run(wait); e.settle()
        let still = e.opacity
        e.settle(); e.resume(); run(0.5)
        let fading = e.opacity
        next = System.lasting(&rng); run(3)
        check("\(wait < 1 ? "淡出" : "等待")時停下但沒有下一組：先留住這組，恢復後換組", still == 1 && fading > 0.4 && fading < 0.6 && e.generation == 2 && e.opacity == 1)
    }
}

// MARK: 軌跡
do {
    var worst = 0.0, spans: [Double] = [], most = 0
    for seed in 0..<12 {
        let r = Rig(UInt64(seed)); r.run(30)
        let counts = [r.engine.counts.0, r.engine.counts.1, r.engine.counts.2]
        for (body, n) in counts.enumerated() {
            let have = min(n, Engine.drawn), at = { (k: Int) -> Knot in r.memory[body * Engine.capacity + (n - 1 - k) % Engine.capacity] }
            most = max(most, (0..<have).filter { Double(r.engine.time - at($0).time) < Engine.trailSpan }.count)
            spans.append(Double(r.engine.time - at(have - 1).time))
            // 相鄰三點的轉角與間距決定折線和曲線的差距（弓形高 ≈ 弦長 × 轉角 / 8），換算成畫面高 1912 像素、半高 0.9 單位（最近的鏡頭）
            for k in 0..<(have - 2) where Double(r.engine.time - at(k + 2).time) < Engine.trailSpan {
                let u = at(k).position - at(k + 1).position, w = at(k + 1).position - at(k + 2).position, l = length(u), m = length(w)
                guard l > 1e-5, m > 1e-5 else { continue }
                worst = max(worst, Double(max(l, m) * acos(min(max(dot(u, w) / (l * m), -1), 1)) / 8) * 1912 / 1.8)
            }
        }
    }
    check("軌跡取樣：折線與曲線的差距不到半個像素，長度足夠", worst < 0.5 && spans.min()! >= Engine.trailSpan, "最多差 \(String(format: "%.2f", worst)) px；一條最多 \(most) 筆")
}

// MARK: 記憶體
func footprint() -> Double {
    var info = task_vm_info_data_t(), count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    _ = withUnsafeMutablePointer(to: &info) { $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count) } }
    return Double(info.phys_footprint) / 1_048_576
}
do {
    let r = Rig(9); r.run(60)
    let m0 = footprint(), t = Date(), g0 = r.engine.generation
    for _ in 0..<60 { r.run(60) }
    let grown = footprint() - m0, cost = Date().timeIntervalSince(t)
    check("連續模擬 1 小時不增加記憶體", grown < 1, "增加 \(String(format: "%.2f", grown)) MB，換過 \(r.engine.generation - g0) 組；1 小時的推演共用 \(String(format: "%.2f", cost)) 秒 CPU（含試算）")
    let shot = try Offscreen(seed: 2, width: 640, height: 400)
    for _ in 0..<300 { shot.run(1.0 / 60); _ = try shot.pixels(Palette.all[0]) }
    let m1 = footprint(); for _ in 0..<3000 { shot.run(1.0 / 60); autoreleasepool { _ = shot.renderer.draw(shot.engine, zoom: Zoom(), palette: Palette.all[0], to: shot.texture)?.waitUntilCompleted() } }
    let more = footprint() - m1
    check("連續繪製 3000 幀不增加記憶體", more < 1, "增加 \(String(format: "%.2f", more)) MB")
}

// MARK: 遮蔽判斷
do {
    let a = NSRect(x: 0, y: 70, width: 1470, height: 853)
    func R(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> NSRect { NSRect(x: x, y: y, width: w, height: h) }
    let cases: [(String, [NSRect], Bool)] = [
        ("沒有視窗", [], false), ("最大化", [R(0, 70, 1470, 853)], true), ("左右並排", [R(0, 70, 735, 853), R(735, 70, 735, 853)], true),
        ("右側露出 5 pt", [R(0, 70, 1465, 853)], false), ("Dock 隱藏後視窗仍停在舊高度", [R(0, 75, 1470, 848)], false),
        ("多個視窗拼滿且重疊", [R(-10, 60, 800, 500), R(700, 60, 800, 500), R(0, 500, 1470, 423)], true), ("中央有洞", [R(0, 70, 1470, 300), R(0, 600, 1470, 323), R(0, 300, 700, 400), R(705, 300, 765, 400)], false),
    ]
    for (name, rects, want) in cases { check("遮蔽判斷：\(name)", isCovered(a, by: rects) == want) }
}

do {
    func window(_ layer: Int, _ alpha: Double = 1) -> [CFString: Any] {
        [kCGWindowLayer: layer, kCGWindowAlpha: alpha, kCGWindowBounds: ["X": 0, "Y": 33, "Width": 1470, "Height": 853] as NSDictionary]
    }
    check("一般視窗算遮住，座標換成左下原點", coveringRects(in: [window(0)], top: 956) == [NSRect(x: 0, y: 70, width: 1470, height: 853)])
    check("浮動層、Dock 以上、桌面層與半透明的視窗不算遮住", coveringRects(in: [window(3), window(8), window(19), window(25), window(-1), window(0, 0.5)], top: 956).isEmpty)
    let covered = pauseReason(lowPower: false, held: false, paused: [true]), part = pauseReason(lowPower: false, held: false, paused: [true, false])
    check("因遮蔽而停止時，選單說明原因", covered?.contains("遮住") == true && part?.contains("遮住") == true && part != covered)
    check("播放中或使用者暫停時不顯示遮蔽，低耗電優先", pauseReason(lowPower: false, held: false, paused: [false]) == nil && pauseReason(lowPower: false, held: true, paused: [true]) == nil
        && pauseReason(lowPower: true, held: true, paused: [true])?.contains("低耗電") == true)
}

print(failed == 0 ? "\nALL PASS" : "\nFAIL (\(failed))")
exit(failed == 0 ? 0 : 1)
