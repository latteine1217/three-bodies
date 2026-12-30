import Foundation
import simd

// 平面三體：G = 1，質量約 1，初始間距約 1，質心靜止在原點。

typealias Vec = SIMD2<Double>

/// 可重現的亂數（SplitMix64）
struct Seeded: RandomNumberGenerator {
    var state: UInt64
    init(_ seed: UInt64) { state = seed }
    mutating func next() -> UInt64 {
        state &+= 0x9e3779b97f4a7c15
        var z = state
        z = (z ^ (z >> 30)) &* 0xbf58476d1ce4e5b9
        z = (z ^ (z >> 27)) &* 0x94d049bb133111eb
        return z ^ (z >> 31)
    }
}

/// 不能再播下去的原因
enum Blowup { case escaped, collided, nonFinite }

struct System {
    /// 平時的固定步長；兩體靠近時縮到該對自由落體時間的 stepRatio 倍
    static let step = 0.004, stepRatio = 0.02
    /// 步長小到這裡，或相對能量漂移超過 maxDrift，表示近距離碰撞已經算不準
    static let minStep = 1e-8, maxDrift = 1e-5
    /// 離另外兩體的質心超過 escapeRadius、能量為正且仍在遠離，就不會回來。
    /// 能量略小於零時雖會回來，但要等很久；超過 lostRadius 時畫面上早已看不到，同樣視為離開
    static let escapeRadius = 4.0, lostRadius = 15.0

    var m: (Double, Double, Double)
    var x: (Vec, Vec, Vec)
    var v: (Vec, Vec, Vec)
    var t = 0.0
    private(set) var energy0 = 0.0
    var refine = 1.0   // 步長除以這個倍數（測試收斂用）

    init(m: (Double, Double, Double), x: (Vec, Vec, Vec), v: (Vec, Vec, Vec)) {
        (self.m, self.x, self.v) = (m, x, v)
        energy0 = energy
    }

    var energy: Double {
        let kinetic = 0.5 * (m.0 * length_squared(v.0) + m.1 * length_squared(v.1) + m.2 * length_squared(v.2))
        return kinetic - m.0 * m.1 / distance(x.0, x.1) - m.1 * m.2 / distance(x.1, x.2) - m.0 * m.2 / distance(x.0, x.2)
    }
    var drift: Double { abs((energy - energy0) / energy0) }

    @inline(__always) private func acceleration() -> (Vec, Vec, Vec) {
        let a = x.1 - x.0, b = x.2 - x.1, c = x.2 - x.0
        func pull(_ d: Vec) -> Vec { let r2 = length_squared(d); return d / (r2 * r2.squareRoot()) }
        let p = pull(a), q = pull(b), r = pull(c)
        return (m.1 * p + m.2 * r, m.2 * q - m.0 * p, -m.0 * r - m.1 * q)
    }

    /// 下一步的步長
    @inline(__always) var nextStep: Double {
        func fall(_ a: Vec, _ b: Vec, _ mass: Double) -> Double { let r2 = distance_squared(a, b); return r2 * r2.squareRoot() / mass }
        let shortest = min(fall(x.0, x.1, m.0 + m.1), fall(x.1, x.2, m.1 + m.2), fall(x.0, x.2, m.0 + m.2)).squareRoot()
        return min(Self.step, Self.stepRatio * shortest) / refine
    }

    /// 走一步，回傳步長。PEFRL 四階積分（Omelyan, Mryglod & Folk 2002）
    @discardableResult
    mutating func advance() -> Double {
        let xi = 0.1786178958448091, lambda = -0.2123418310626054, chi = -0.06626458266981849
        let h = nextStep
        @inline(__always) func move(_ s: inout System, _ c: Double) { let k = c * h; s.x.0 += k * s.v.0; s.x.1 += k * s.v.1; s.x.2 += k * s.v.2 }
        @inline(__always) func kick(_ s: inout System, _ c: Double) { let k = c * h, a = s.acceleration(); s.v.0 += k * a.0; s.v.1 += k * a.1; s.v.2 += k * a.2 }
        move(&self, xi); kick(&self, (1 - 2 * lambda) / 2)
        move(&self, chi); kick(&self, lambda)
        move(&self, 1 - 2 * (chi + xi)); kick(&self, lambda)
        move(&self, chi); kick(&self, (1 - 2 * lambda) / 2)
        move(&self, xi)
        t += h
        return h
    }

    var blowup: Blowup? {
        guard energy.isFinite else { return .nonFinite }
        if nextStep * refine < Self.minStep || drift > Self.maxDrift { return .collided }
        func gone(_ i: Int) -> Bool {
            let xs = [x.0, x.1, x.2], vs = [v.0, v.1, v.2], ms = [m.0, m.1, m.2], j = (i + 1) % 3, k = (i + 2) % 3, pair = ms[j] + ms[k]
            let r = xs[i] - (ms[j] * xs[j] + ms[k] * xs[k]) / pair, w = vs[i] - (ms[j] * vs[j] + ms[k] * vs[k]) / pair, far = length(r)
            return far > Self.lostRadius || (far > Self.escapeRadius && dot(r, w) > 0 && length_squared(w) / 2 > (pair + ms[i]) / far)
        }
        // 先用便宜的條件擋掉絕大多數情況：沒有天體離質心夠遠
        guard max(length_squared(x.0), length_squared(x.1), length_squared(x.2)) > 4 else { return nil }
        return (0..<3).contains(where: gone) ? .escaped : nil
    }

    // MARK: 隨機初始條件

    static let minSeparation = 0.6

    /// 質量 0.8~1.2，位置在半徑 1.2 的圓內且彼此相距 minSeparation 以上，質心靜止，動能是位能的 0.2~0.45 倍（總能量必為負）
    static func random(_ rng: inout Seeded) -> System {
        func u(_ a: Double, _ b: Double) -> Double { Double.random(in: a...b, using: &rng) }
        while true {
            let m = (u(0.8, 1.2), u(0.8, 1.2), u(0.8, 1.2)), total = m.0 + m.1 + m.2
            func disc() -> Vec { let r = 1.2 * u(0, 1).squareRoot(), a = u(0, 2 * .pi); return Vec(r * cos(a), r * sin(a)) }
            func centered(_ p: (Vec, Vec, Vec)) -> (Vec, Vec, Vec) { let c = (m.0 * p.0 + m.1 * p.1 + m.2 * p.2) / total; return (p.0 - c, p.1 - c, p.2 - c) }
            let x = centered((disc(), disc(), disc())), w = centered((disc(), disc(), disc())), virial = u(0.2, 0.45)
            guard min(distance(x.0, x.1), distance(x.1, x.2), distance(x.0, x.2)) > minSeparation else { continue }
            let potential = m.0 * m.1 / distance(x.0, x.1) + m.1 * m.2 / distance(x.1, x.2) + m.0 * m.2 / distance(x.0, x.2)
            let kinetic = 0.5 * (m.0 * length_squared(w.0) + m.1 * length_squared(w.1) + m.2 * length_squared(w.2))
            let k = (virial * potential / kinetic).squareRoot()
            return System(m: m, x: x, v: (k * w.0, k * w.1, k * w.2))
        }
    }

    /// 能撐多久（到 limit 為止）。積分是確定性的，正式播放會走出完全相同的軌道
    func lifetime(limit: Double) -> Double {
        var s = self, n = 0
        while s.t < limit { s.advance(); n += 1; if n % 16 == 0, s.blowup != nil { break } }
        return s.t
    }

    /// 逐一試算，取第一組撐得過 lasting 的；都不行就用撐最久的。70 單位在標準速度下約 105 秒（扣掉開場預先走的一段）；
    /// 要求更久時，選出來的多半是「緊密雙星加一顆遠星」這種永遠不散的組合，變化少
    static func lasting(_ rng: inout Seeded, lasting: Double = 70, tries: Int = 200) -> System {
        var best: (System, Double)?
        for _ in 0..<tries {
            let s = random(&rng), life = s.lifetime(limit: lasting)
            if life >= lasting { return s }
            if life > best?.1 ?? -1 { best = (s, life) }
        }
        return best!.0
    }
}
