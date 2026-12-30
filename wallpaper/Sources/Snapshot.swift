import CoreGraphics
import Foundation
import ImageIO
import Metal

/// 不開視窗，直接畫到貼圖：--snapshot 與測試用
final class Offscreen {
    let renderer: Renderer, engine: Engine, texture: MTLTexture
    private var zoom = Zoom(), now = 0.0

    init(seed: UInt64, width: Int, height: Int) throws {
        renderer = try Renderer()
        var rng = Seeded(seed)
        let first = System.lasting(&rng)
        engine = renderer.makeEngine(first: first) { System.lasting(&rng) }
        let d = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: Renderer.pixelFormat, width: width, height: height, mipmapped: false)
        d.usage = .renderTarget
        d.storageMode = .shared
        guard let t = renderer.device.makeTexture(descriptor: d) else { throw CocoaError(.featureUnsupported) }
        texture = t
        engine.advance(to: 0)
        zoom.update(0, engine.positions, aspect: Double(width) / Double(height), generation: engine.generation)
    }

    /// 以 60 fps 的步調推進 seconds 秒
    func run(_ seconds: Double) {
        for _ in 0..<Int((seconds * 60).rounded()) {
            now += 1.0 / 60
            zoom.update(engine.advance(to: now), engine.positions, aspect: Double(texture.width) / Double(texture.height), generation: engine.generation)
        }
    }

    /// 畫出目前這一幀，回傳 BGRA 像素
    func pixels(_ palette: Palette) throws -> Data {
        guard let buffer = renderer.draw(engine, zoom: zoom, palette: palette, to: texture) else { throw CocoaError(.featureUnsupported) }
        buffer.waitUntilCompleted()
        if let error = buffer.error { throw error }
        let row = texture.width * 4
        var data = Data(count: row * texture.height)
        data.withUnsafeMutableBytes { texture.getBytes($0.baseAddress!, bytesPerRow: row, from: MTLRegionMake2D(0, 0, texture.width, texture.height), mipmapLevel: 0) }
        return data
    }

    func writePNG(_ palette: Palette, to url: URL) throws {
        let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        guard let provider = CGDataProvider(data: try pixels(palette) as CFData),
              let image = CGImage(width: texture.width, height: texture.height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: texture.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: info, provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent),
              let out = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else { throw CocoaError(.fileWriteUnknown) }
        CGImageDestinationAddImage(out, image, nil)
        guard CGImageDestinationFinalize(out) else { throw CocoaError(.fileWriteUnknown) }
    }
}
