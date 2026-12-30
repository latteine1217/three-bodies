// 產生 app 圖示：深色圓角底上三顆不同色溫的太陽與一顆行星。用法：swift icon.swift <輸出的 .iconset 資料夾>
import AppKit

let out = URL(fileURLWithPath: CommandLine.arguments[1])
let space = CGColorSpace(name: CGColorSpace.sRGB)!
func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(colorSpace: space, components: [CGFloat(hex >> 16 & 255) / 255, CGFloat(hex >> 8 & 255) / 255, CGFloat(hex & 255) / 255, alpha])!
}

/// 座標以 1024 為準，再縮放到實際大小
func draw(_ px: Int) -> Data {
    let c = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.scaleBy(x: CGFloat(px) / 1024, y: CGFloat(px) / 1024)
    c.addPath(CGPath(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 185, cornerHeight: 185, transform: nil))   // macOS 圖示格線
    c.clip()
    func radial(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat, _ stops: [(CGColor, CGFloat)]) {
        let g = CGGradient(colorsSpace: space, colors: stops.map(\.0) as CFArray, locations: stops.map(\.1))!
        c.drawRadialGradient(g, startCenter: CGPoint(x: x, y: y), startRadius: 0, endCenter: CGPoint(x: x, y: y), endRadius: r, options: [])
    }
    func disc(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat, _ hex: UInt32) {
        c.setFillColor(color(hex))
        c.fillEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
    }
    c.setFillColor(color(0x05070d))
    c.fill(CGRect(x: 0, y: 0, width: 1024, height: 1024))
    radial(512, 560, 620, [(color(0x1b2540), 0), (color(0x05070d), 1)])
    for (x, y, r, hex) in [(390, 610, 120, 0xffd9a0), (668, 520, 88, 0xff8a4c), (470, 330, 66, 0xa9c8ff)] as [(CGFloat, CGFloat, CGFloat, UInt32)] {
        radial(x, y, r * 2.4, [(color(hex, 0.55), 0), (color(hex, 0.16), 0.5), (color(hex, 0), 1)])
        disc(x, y, r, hex)
        radial(x, y, r * 0.75, [(color(0xffffff), 0), (color(0xffffff, 0), 1)])
    }
    disc(716, 316, 22, 0x8fe8cf)
    return NSBitmapImageRep(cgImage: c.makeImage()!).representation(using: .png, properties: [:])!
}

for pt in [16, 32, 128, 256, 512] {
    try draw(pt).write(to: out.appendingPathComponent("icon_\(pt)x\(pt).png"))
    try draw(pt * 2).write(to: out.appendingPathComponent("icon_\(pt)x\(pt)@2x.png"))
}
