#!/bin/bash
# 建置 wallpaper/build/ThreeBodyWallpaper.app：打包單一檔案的桌布網頁、產生圖示、編譯 Swift、組成 app 並做本機簽章（ad-hoc）。
# 需要 Node.js 與 Xcode（或 Command Line Tools）。用法：wallpaper/build.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WEB="$HERE/../web"
OUT="$HERE/build"
APP="$OUT/ThreeBodyWallpaper.app"

echo "=== Web ==="
[ -d "$WEB/node_modules" ] || (cd "$WEB" && npx -y pnpm@9 install --frozen-lockfile)
(cd "$WEB" && npm run build:wallpaper)

echo "=== Bundle ==="
rm -rf "$OUT"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$OUT/AppIcon.iconset"
cp "$WEB/dist-wallpaper/index.html" "$APP/Contents/Resources/index.html"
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
