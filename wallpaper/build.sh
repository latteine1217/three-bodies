#!/bin/bash
# 建置 wallpaper/build/ThreeBodyWallpaper.app：產生圖示、編譯 Swift、組成 app 並做本機簽章（ad-hoc）。
# 需要 Xcode 或 Command Line Tools。用法：wallpaper/build.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/build"
APP="$OUT/ThreeBodyWallpaper.app"

echo "=== Bundle ==="
rm -rf "$OUT"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$OUT/AppIcon.iconset"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist"
swift "$HERE/icon.swift" "$OUT/AppIcon.iconset"
iconutil -c icns "$OUT/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"
rm -r "$OUT/AppIcon.iconset"

echo "=== Swift ==="
swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14.0" "$HERE"/Sources/*.swift -o "$APP/Contents/MacOS/ThreeBodyWallpaper"
codesign --force --sign - "$APP"
codesign --verify --strict "$APP"
echo "完成：$APP"
