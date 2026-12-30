import Metal
import QuartzCore
import simd

struct Palette {
    let id, name: String
    let background: SIMD3<Float>
    let bodies: (SIMD3<Float>, SIMD3<Float>, SIMD3<Float>)
    let light: Bool   // 淺色背景：一般混合；深色背景：相加

    private init(_ id: String, _ name: String, _ background: UInt32, _ a: UInt32, _ b: UInt32, _ c: UInt32, light: Bool = false) {
        func rgb(_ v: UInt32) -> SIMD3<Float> { SIMD3(Float(v >> 16 & 255), Float(v >> 8 & 255), Float(v & 255)) / 255 }
        (self.id, self.name, self.background, bodies, self.light) = (id, name, rgb(background), (rgb(a), rgb(b), rgb(c)), light)
    }

    static let all = [
        Palette("ember", "餘燼", 0x100d0c, 0xff3b3b, 0xff9c8a, 0xfff4ef),
        Palette("ice", "冰藍", 0x0a0e14, 0x3d8bff, 0x8fc7ff, 0xf1f7ff),
        Palette("gold", "墨金", 0x0f0e0b, 0xd99a2b, 0xf0cf8a, 0xfbf6ea),
        Palette("mono", "單色", 0x0e0e0f, 0x85858a, 0xbdbdc2, 0xffffff),
        Palette("trio", "三色", 0x0d0d12, 0xff6b5e, 0xf4c95d, 0x6fb7ff),
        Palette("paper", "紙本", 0xf1eee8, 0xc8402f, 0x23211f, 0x8a8378, light: true),
    ]
    static func named(_ s: String?) -> Palette? { all.first { $0.id == s || $0.name == s } }
}

/// 鏡頭：固定看質心，只有縮放跟著三個天體的範圍平滑變化。拉遠較快，拉近很慢
struct Zoom {
    private static let fill = 0.74, range = 0.9...4.5   // 天體最遠到畫面半高、半寬的比例；畫面半高對應的長度
    private static let relax = 12.0, stiff = 1.2         // 拉近的時間常數（秒）；彈簧的角頻率（臨界阻尼）
    private(set) var halfHeight = 0.0
    private var goal = 0.0, velocity = 0.0, generation = -1
    private var last: Double?   // 這個螢幕自己的上一幀。模擬由所有螢幕共用，它的時間差會被各螢幕瓜分，不能拿來用

    /// 把共用的模擬推進到 now，再讓這個螢幕的鏡頭跟上
    mutating func advance(_ engine: Engine, to now: Double, aspect: Double) {
        engine.advance(to: now)
        let dt = last.map { min(max(now - $0, 0), Engine.maxFrame) } ?? 0
        last = now
        update(dt, engine.positions, aspect: aspect, generation: engine.generation)
    }

    /// 這個螢幕停止時呼叫：恢復後從當下繼續，不追趕
    mutating func pause() { last = nil }

    mutating func update(_ dt: Double, _ p: (Vec, Vec, Vec), aspect: Double, generation: Int) {
        func need(_ v: Vec) -> Double { max(abs(v.y), abs(v.x) / aspect) }
        let want = min(max(max(need(p.0), need(p.1), need(p.2)) / Self.fill, Self.range.lowerBound), Self.range.upperBound)
        if generation != self.generation {   // 換組時畫面全暗，直接就定位
            (self.generation, goal, halfHeight, velocity) = (generation, want, want, 0)
            return
        }
        goal = max(want, goal + (want - goal) * (1 - exp(-dt / Self.relax)))
        // 臨界阻尼彈簧的解析解：任何 dt 都穩定
        let x = halfHeight - goal, b = velocity + Self.stiff * x, e = exp(-Self.stiff * dt)
        halfHeight = goal + (x + b * dt) * e
        velocity = (velocity - Self.stiff * b * dt) * e
    }
}

/// 與著色器的 Uniforms 相同
private struct Uniforms {
    var heads: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)      // xy：位置
    var colors: (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)
    var newest: SIMD4<UInt32>                                   // 各天體最新一筆的編號；w：最多幾筆
    var available: SIMD4<UInt32>                                // 各天體可畫的筆數；w：環狀緩衝大小
    var background: SIMD4<Float>
    var scale: SIMD2<Float>                                     // 模擬座標 → 裁切座標
    var viewport: SIMD2<Float>                                  // 像素
    var now, span, wrap, unit, opacity, light: Float
}

final class Renderer {
    static let pixelFormat = MTLPixelFormat.bgra8Unorm   // 直接在 sRGB 編碼值上混合，與樣稿的 canvas 相同
    let device: MTLDevice
    let knots: MTLBuffer
    private let queue: MTLCommandQueue
    private let darkLine, lightLine, dot: MTLRenderPipelineState
    private let pass = MTLRenderPassDescriptor()

    init() throws {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(maxCommandBufferCount: 4),
              let knots = device.makeBuffer(length: 3 * Engine.capacity * MemoryLayout<Knot>.stride, options: .storageModeShared) else { throw CocoaError(.featureUnsupported) }
        (self.device, self.queue, self.knots) = (device, queue, knots)
        // 執行時編譯：不需要另外安裝 Metal Toolchain
        let library = try device.makeLibrary(source: Self.shaders, options: nil)
        func pipeline(_ vertex: String, _ fragment: String, _ operation: MTLBlendOperation = .add) throws -> MTLRenderPipelineState {
            let d = MTLRenderPipelineDescriptor()
            d.vertexFunction = library.makeFunction(name: vertex)
            d.fragmentFunction = library.makeFunction(name: fragment)
            let c = d.colorAttachments[0]!
            c.pixelFormat = Self.pixelFormat
            // 預乘 alpha：著色器輸出 alpha 0 就是相加，否則是一般混合，圓點的兩種配色共用一條管線
            c.isBlendingEnabled = true
            (c.rgbBlendOperation, c.alphaBlendOperation) = (operation, operation)
            c.sourceRGBBlendFactor = .one
            c.destinationRGBBlendFactor = .oneMinusSourceAlpha
            c.sourceAlphaBlendFactor = .zero
            c.destinationAlphaBlendFactor = .one
            return try device.makeRenderPipelineState(descriptor: d)
        }
        // 軌跡取最亮（淺色背景取最暗）而不是相加：急轉彎處三角形帶會重疊在自己身上，相加會冒出亮點
        darkLine = try pipeline("lineVertex", "lineFragment", .max)
        lightLine = try pipeline("lineVertex", "lineFragment", .min)
        dot = try pipeline("dotVertex", "dotFragment")
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
    }

    func makeEngine(first: System, supply: @escaping () -> System?) -> Engine {
        Engine(knots: knots.contents().bindMemory(to: Knot.self, capacity: 3 * Engine.capacity), first: first, supply: supply)
    }

    /// 畫一幀到 texture；有 drawable 時畫完後顯示。still：靜止畫面，不管淡入淡出到哪裡都畫成全亮
    @discardableResult
    func draw(_ engine: Engine, zoom: Zoom, palette: Palette, still: Bool = false, to texture: MTLTexture, present drawable: CAMetalDrawable? = nil) -> MTLCommandBuffer? {
        let w = Float(texture.width), h = Float(texture.height), p = engine.positions, n = engine.counts, opacity = still ? 1 : engine.opacity, half = Float(zoom.halfHeight)
        func head(_ v: Vec) -> SIMD4<Float> { SIMD4(Float(v.x), Float(v.y), 0, 0) }
        func color(_ c: SIMD3<Float>) -> SIMD4<Float> { SIMD4(c, 1) }
        func have(_ c: Int) -> UInt32 { UInt32(min(c, Engine.drawn)) }
        let most = max(have(n.0), have(n.1), have(n.2))
        var u = Uniforms(
            heads: (head(p.0), head(p.1), head(p.2)), colors: (color(palette.bodies.0), color(palette.bodies.1), color(palette.bodies.2)),
            newest: SIMD4(UInt32(n.0 - 1), UInt32(n.1 - 1), UInt32(n.2 - 1), most), available: SIMD4(have(n.0), have(n.1), have(n.2), UInt32(Engine.capacity)),
            background: color(palette.background), scale: SIMD2(h / w, 1) / half, viewport: SIMD2(w, h),
            now: engine.time, span: Float(Engine.trailSpan), wrap: Float(Engine.timeWrap), unit: min(w, h) / 900, opacity: opacity, light: palette.light ? 1 : 0)
        let bg = palette.background
        pass.colorAttachments[0].texture = texture
        pass.colorAttachments[0].clearColor = MTLClearColor(red: Double(bg.x), green: Double(bg.y), blue: Double(bg.z), alpha: 1)
        defer { pass.colorAttachments[0].texture = nil }   // 不留住畫布
        guard let buffer = queue.makeCommandBufferWithUnretainedReferences(), let e = buffer.makeRenderCommandEncoder(descriptor: pass) else { return nil }
        if opacity > 0 {
            e.setVertexBytes(&u, length: MemoryLayout<Uniforms>.stride, index: 0)
            e.setFragmentBytes(&u, length: MemoryLayout<Uniforms>.stride, index: 0)
            e.setVertexBuffer(knots, offset: 0, index: 1)
            e.setRenderPipelineState(palette.light ? lightLine : darkLine)
            e.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: Int(most + 1) * 2, instanceCount: 3)
            e.setRenderPipelineState(dot)
            e.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: 3)
        }
        e.endEncoding()
        if let drawable { buffer.present(drawable) }
        buffer.commit()
        return buffer
    }

    // 線寬、透明度、光暈大小都照配色樣稿（wp-palette/preview.html）；unit 是「畫面短邊 / 900」個像素
    private static let shaders = """
    #include <metal_stdlib>
    using namespace metal;
    struct Knot { float2 position; float time; float pad; };
    struct Uniforms { float4 heads[3]; float4 colors[3]; uint4 newest; uint4 available; float4 background; float2 scale, viewport; float now, span, wrap, unit, opacity, light; };

    struct Line { float4 position [[position]]; float side [[center_no_perspective]]; float half_width; float age; float3 color [[flat]]; };

    // 第 k 個點：0 是天體目前的位置，往後依序是越來越舊的取樣。比畫面時間還新的取樣（模擬會超前不到一步）併到天體位置。xy：像素座標，z：距今多久
    static float3 point_at(uint k, uint body, constant Uniforms &u, device const Knot *knots) {
        float2 to_pixels = u.scale * u.viewport * 0.5;
        float2 head = u.heads[body].xy;
        if (k == 0) return float3(head * to_pixels, 0);
        uint size = u.available.w, slot = (u.newest[body] - min(k, u.available[body]) + 1) % size;
        Knot s = knots[body * size + slot];
        float age = u.now - s.time;
        if (age < -0.5 * u.wrap) age += u.wrap;
        if (age > 0.5 * u.wrap) age -= u.wrap;
        return age <= 0 ? float3(head * to_pixels, 0) : float3(s.position * to_pixels, age);
    }

    // 整條軌跡是一條連續的三角形帶，相鄰線段共用頂點，所以沒有接縫，也沒有重疊的珠狀亮點
    vertex Line lineVertex(uint id [[vertex_id]], uint body [[instance_id]], constant Uniforms &u [[buffer(0)]], device const Knot *knots [[buffer(1)]]) {
        uint k = id / 2;
        float3 p = point_at(k, body, u, knots), newer = point_at(k == 0 ? 0 : k - 1, body, u, knots), older = point_at(k + 1, body, u, knots);
        float2 a = newer.xy - p.xy, b = p.xy - older.xy;
        float la = length(a), lb = length(b);
        a = la > 1e-3 ? a / la : float2(0);
        b = lb > 1e-3 ? b / lb : float2(0);
        float2 d = a + b;
        d = length(d) > 1e-3 ? normalize(d) : float2(1, 0);
        float head = saturate(1 - p.z / 1.7);                       // 亮的尾段：最近 1.7 個時間單位
        float width = max(1.0, (0.8 + 2.2 * head) * u.unit);
        float reach = width * 0.5 + 1;                              // 多 1 像素給邊緣抗鋸齒
        float side = (id & 1) ? reach : -reach;
        Line o;
        o.position = float4((p.xy + float2(-d.y, d.x) * side) / (u.viewport * 0.5), 0, 1);
        o.side = side;
        o.half_width = width * 0.5;
        o.age = p.z;
        o.color = u.colors[body].rgb;
        return o;
    }

    fragment float4 lineFragment(Line in [[stage_in]], constant Uniforms &u [[buffer(0)]]) {
        float cover = saturate(in.half_width + 0.5 - abs(in.side));
        float head = saturate(1 - in.age / 1.7), rest = saturate(1 - in.age / u.span);
        float faint = (u.light > 0 ? 0.4 : 0.3) * smoothstep(0.0, 0.75, rest), bright = head * head * 0.95;
        float alpha = cover * u.opacity * (u.light > 0 ? 1 - (1 - faint) * (1 - bright) : faint + bright);
        // 混合方式是取最亮或最暗，所以輸出疊上背景之後的顏色
        return float4(u.light > 0 ? mix(u.background.rgb, in.color, alpha) : u.background.rgb + in.color * alpha, 1);
    }

    struct Dot { float4 position [[position]]; float2 offset; float3 color [[flat]]; };

    vertex Dot dotVertex(uint id [[vertex_id]], uint body [[instance_id]], constant Uniforms &u [[buffer(0)]]) {
        float2 corner = float2(id & 1, id >> 1) * 2 - 1;
        Dot o;
        o.offset = corner * 26 * u.unit;
        o.position = float4(u.heads[body].xy * u.scale + o.offset / (u.viewport * 0.5), 0, 1);
        o.color = u.colors[body].rgb;
        return o;
    }

    fragment float4 dotFragment(Dot in [[stage_in]], constant Uniforms &u [[buffer(0)]]) {
        float r = length(in.offset), x = r / (26 * u.unit);
        float glow = (x < 0.35 ? mix(1.0, 0.25, x / 0.35) : mix(0.25, 0.0, saturate((x - 0.35) / 0.65))) * (u.light > 0 ? 0.18 : 0.55);
        float core = saturate((u.light > 0 ? 5.0 : 3.6) * u.unit + 0.5 - r);
        float3 center = u.light > 0 ? in.color : float3(1);
        float alpha = (glow + core * (1 - glow)) * u.opacity;
        return float4((in.color * glow * (1 - core) + center * core) * u.opacity, u.light * alpha);
    }
    """
}
