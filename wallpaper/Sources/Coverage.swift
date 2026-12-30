import AppKit

// 判斷桌面有沒有露出來。不用 NSWindow.occlusionState，因為它只把不透明的像素算成遮住：
// 最大化的視窗在圓角處、或本身帶半透明材質（例如 Dia）時，後方的視窗一律回報可見。這裡改看各視窗的外框。

/// 目前畫面上會遮住桌面的視窗外框，座標同 NSScreen（原點在主螢幕左下）。讀外框不需要螢幕錄製權限
func coveringRects() -> [NSRect] {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[CFString: Any]] ?? []
    let top = NSScreen.screens.first?.frame.maxY ?? 0
    return list.compactMap { info in
        // 一般視窗與浮動面板。Dock（20）以上多是系統或工具的透明覆蓋層，不代表真的遮住
        guard let layer = info[kCGWindowLayer] as? Int, (0..<Int(CGWindowLevelForKey(.dockWindow))).contains(layer),
              let alpha = info[kCGWindowAlpha] as? Double, alpha > 0.99,
              let bounds = info[kCGWindowBounds] as? NSDictionary, let r = CGRect(dictionaryRepresentation: bounds) else { return nil }
        return NSRect(x: r.minX, y: top - r.maxY, width: r.width, height: r.height)
    }
}

/// area 是否被 rects 的聯集完全蓋住：逐一扣掉，剩下的都是不到 1 pt 的細縫就算蓋住
func isCovered(_ area: NSRect, by rects: [NSRect]) -> Bool {
    var rest = [area]
    for r in rects where !rest.isEmpty { rest = rest.flatMap { subtract($0, r) } }
    return rest.isEmpty
}

private func subtract(_ a: NSRect, _ b: NSRect) -> [NSRect] {
    let i = a.intersection(b)
    if i.isEmpty { return [a] }
    return [
        NSRect(x: a.minX, y: a.minY, width: i.minX - a.minX, height: a.height),
        NSRect(x: i.maxX, y: a.minY, width: a.maxX - i.maxX, height: a.height),
        NSRect(x: i.minX, y: a.minY, width: i.width, height: i.minY - a.minY),
        NSRect(x: i.minX, y: i.maxY, width: i.width, height: a.maxY - i.maxY),
    ].filter { $0.width >= 1 && $0.height >= 1 }
}

extension NSScreen {
    var displayID: CGDirectDisplayID? { deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID }
}
