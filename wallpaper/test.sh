#!/bin/bash
# 桌布的測試：物理、換組、暫停恢復、記憶體、遮蔽判斷。用法：wallpaper/test.sh
# 另可輸出影格（BGRA 原始像素，給 ffmpeg）：wallpaper/test.sh record <種子> <略過秒數> <秒數> <配色> <寬> <高>
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HERE/build"
swiftc -O -swift-version 5 "$HERE"/Sources/{Simulation,Engine,Renderer,Snapshot,Coverage}.swift "$HERE/tests/main.swift" -o "$HERE/build/tests" >&2
"$HERE/build/tests" "$@"
