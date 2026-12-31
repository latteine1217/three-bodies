# 三體模擬器

在瀏覽器裡即時推演三顆太陽與一顆行星的運動：調整質量、位置與速度，看恆紀元與亂紀元交替，再切換到行星地表看同一片天空。以 three.js 製作，場景在 Blender 建模。

線上版：https://latteine1217.github.io/three-bodies/ （需要支援 WebGPU 的瀏覽器，見「環境需求」；首次切換到地表約下載 17 MB）

> 非官方聲明：本專案是粉絲自製作品，靈感來自劉慈欣的小說《三體》，與劉慈欣及《三體》版權方無關。

線上版只有三體模擬器；亂紀元電影版、人列計算機與錄影流程的原始碼也在這裡，但只在本機使用。

| 場景 | 內容 |
|---|---|
| 三體模擬器 | 即時三體軌道推演：從軌跡圖鑑挑選 24 組已知的三體週期解、即時紀元儀表板與溫度／距離折線圖，一鍵切換太空與三體星寫實地表，支援連結分享與靜態網站部署 |
| 亂紀元 | 站在三體星地表看三顆太陽不規則升落；可切到太空視角，也可自訂三顆太陽即時推演（電影分鏡版） |
| 人列計算機 | 秦始皇的三千萬大軍舉旗組成計算機；可走進方陣，親手對 8 位元加法器下令 |

本檔說明安裝、操作與錄影。素材重建、陷阱、決策與下一步見 [STATUS.md](STATUS.md)。

## 快速開始

```bash
cd web
npx -y pnpm@9 install     # 第一次才需要
npx vite                  # 開啟 dev server
```

瀏覽器開啟：
- http://localhost:5173 ：場景選單
- http://localhost:5173/?scene=simulator ：三體模擬器（預設即時推演太空視角，按 `V` 按需載入並切換至三體星地表，在地表以第一人稱走動）
- http://localhost:5173/?scene=chaotic_era ：亂紀元（電影分鏡版）
- http://localhost:5173/?scene=human_computer ：人列計算機

直接開 `web/index.html`（`file://`）無法載入。port 5173 被占用時 vite 會直接報錯，可用 `npx vite --port 5174` 換一個。

網址可加的參數：

| 參數 | 作用 |
|---|---|
| `&frame=900` | 從第 900 幀開始 |
| `&view=space` | 亂紀元：從太空視角開始 |
| `&labels` | 人列計算機：電影鏡頭全程顯示部件標籤 |

## 環境需求

| 工具 | 用途 | 目前使用的版本 |
|---|---|---|
| Node.js | 網頁與測試（pnpm 由 `npx -y pnpm@9` 執行，不必另裝） | 26.15 |
| Google Chrome | 瀏覽；錄影與瀏覽器測試也用本機的 Chrome 與 GPU | — |
| uv | 模擬腳本（Python ≥ 3.11，套件自動安裝） | 0.9 |
| Blender | 只有重建模型、`test_hc_figures` 需要 | 5.3.1 |
| ffmpeg | 只有合成影片需要 | — |

三體模擬器、亂紀元與人列計算機都只用 WebGPU 繪圖（錄影也是），不支援時會顯示原因，不會改用 WebGL。[支援 WebGPU 的瀏覽器](https://web.dev/blog/webgpu-supported-major-browsers)（本專案只在 macOS 的 Chrome 上測試）：

| 瀏覽器 | 版本 |
|---|---|
| Chrome、Edge | 113 以上（Windows、macOS、ChromeOS）；Android 12 以上的 Chrome 121 |
| Safari | 26 以上（macOS、iOS、iPadOS） |
| Firefox | Windows 141 以上；macOS 26 的 Apple 晶片機型 145 以上 |

網頁必須以 https 或 localhost 開啟，否則瀏覽器不提供 WebGPU。

### 準備素材

模型、貼圖與模擬資料不進 git，剛 clone 下來時場景無法載入。已有素材的機器可直接複製下表的資料夾；否則在專案根目錄依序重建模擬器與亂紀元所需的部分（`blender` 指 Blender 的執行檔，人列計算機的步驟見 [STATUS.md](STATUS.md) 的「流程」）：

| 順序 | 指令或動作 | 產生 |
|---|---|---|
| 1 | 從 [Poly Haven](https://polyhaven.com/textures)（CC0）下載 2k JPG 的 diff、nor_gl、rough，清單見 STATUS.md「不進 git 的素材」 | `assets/textures/<id>/` |
| 2 | `uv run python sim/simulate.py --seed 352 143`，再執行 `uv run python sim/sky.py` | `data/*.npz` |
| 3 | `uv run python sim/orbits.py` | `web/public/scenes/chaotic_era/orbits.*` |
| 4 | `blender --background --factory-startup --python blender/tools/export_sky_lut.py` | `web/public/common/sky_lut.*` |
| 5 | `blender --background --factory-startup --python blender/scenes/chaotic_era/build.py` | `renders/pov_frames.blend` |
| 6 | `blender --background renders/pov_frames.blend --python blender/scenes/chaotic_era/export_web.py` | `web/public/scenes/chaotic_era/` 其餘檔案、`web/public/common/textures/` |

## 操作：三體模擬器

按 **V** 或右上角按鈕在太空與地表之間切換，**P** 暫停或繼續推演，**[** 和 **]** 調整倍速。太空視角拖曳旋轉、滾輪縮放。

地表一律是第一人稱自由視角。第一次進入時站在原點、面向最亮的太陽（沒有太陽時朝東）；之後來回太空，位置與朝向都會保留。

| 動作 | 桌面 | 觸控 |
|---|---|---|
| 轉視角 | 點擊畫面鎖定滑鼠後移動滑鼠，Esc 釋放 | 拖曳畫面 |
| 移動 | W A S D | 左下搖桿 |
| 奔跑 | 按住 Shift | 搖桿推到底 |
| 跳躍 | Space | 右下「跳」 |

「參數」面板的「轉視角靈敏度」可調 0.3~2.5 倍，瀏覽器會記住。

### 週期解

「參數」面板的「週期解」按鈕會開啟軌跡圖鑑，以縮圖挑選 24 組三體週期解：8 字形、蝴蝶、飛蛾、其他零角動量解、Broucke、不等質量與自由落體。其中「不等質量 R4」出自 Three Body Orbits 網站的研究筆記，未經正式論文發表，其餘出自已發表或公開於 arXiv 的論文。選取後顯示週期與來源；標示「線性穩定」的是文獻明確列為穩定的解，沒有標示不代表不穩定。標示「不穩定解，約 N 個週期後偏離」的，是在模擬器中量到太陽能維持週期軌道的週期數；之後離開軌道是解本身的性質，推演會繼續。

這些解把太陽當成點質量，有些會靠近到小於太陽直徑，因此忽略碰撞與邊界收束。太陽近距離交會到超出數值精度時（能量漂移超過 1e-4），推演會停止並說明原因。初始條件在 `web/src/scenes/simulator/periodic.js`，以獨立的高精度積分驗證（在 `web/` 執行）：

```bash
uv run --with scipy python scripts/verify_periodic.py
```

圖鑑的軌跡縮圖由同一份初始條件預先算好，存在 `web/src/scenes/simulator/orbit_paths.json`。修改初始條件或新增週期解後要重新產生（在 `web/` 執行；忘記時 `npm test` 會失敗）：

```bash
node scripts/build_orbit_paths.mjs
```

## 動態桌布

macOS 桌布 app：三個亮點拖著細長的軌跡，沿即時推演的三體軌道運行。每次都是新的隨機系統；有天體被甩出或近距交會讓數值不再可信時，淡出並換下一組。畫面在桌面圖示下方，涵蓋每個螢幕（含選單列後方）。需要 macOS 14 以上與 Apple 晶片；建置只需要 Xcode 或 Command Line Tools。

```bash
wallpaper/build.sh
open wallpaper/build/ThreeBodyWallpaper.app
```

打開就會顯示，所有操作都在選單列的三體圖示。如果用了會收合選單列圖示的工具，圖示可能在收合區。

| 選單 | 作用 |
|---|---|
| 暫停／繼續 | 暫停時保留全亮的靜止畫面 |
| 換一組 | 淡出後換一組新的隨機系統 |
| 配色 | 餘燼（預設）、冰藍、墨金、單色、三色、紙本。立即套用，會記住 |
| 速度 | 慢、標準、快（0.5、1、2 倍）。會記住 |
| 登入時啟動 | 預設關閉。開啟前先把 app 移到固定位置（例如「應用程式」），之後不要搬動 |
| 結束 | 關閉後恢復原本的桌布 |

跟隨螢幕更新率，上限 60 fps。桌布被一般視窗遮住或只露出選單列後方、螢幕鎖定、睡眠或低耗電模式時停止推演與繪製，留下全亮的靜止畫面，之後從停下的地方繼續；正在換組時停下，會直接換成下一組。因為被遮住或低耗電模式而停止時，選單最上方會寫明原因。

不開視窗，直接存下一張畫面後結束：

```bash
wallpaper/build/ThreeBodyWallpaper.app/Contents/MacOS/ThreeBodyWallpaper --snapshot out.png --after 20 --palette 冰藍 --seed 7
```

`--after` 是播放秒數（預設 0），存下的畫面一律全亮，不含淡入淡出；`--palette` 省略時用目前設定的配色，`--seed` 省略時隨機；同一個種子得到同一組軌道。平常執行時加 `--stats` 會每 10 秒印出幀數與掉幀數。

測試：`wallpaper/test.sh`。

## 操作：亂紀元與人列計算機共用

開啟後自動播放電影鏡頭。底部播放列平時半透明，滑鼠移上去就變清楚。

| 按鍵 | 播放列 | 作用 |
|---|---|---|
| P | 暫停／播放 | 暫停或繼續 |
| — | 拖曳時間滑桿 | 跳到任一時刻；播到結尾會從頭開始 |
| [ 和 ] | 倍速選單 | 降低、提高播放速度：0.25、0.5、1、2、4 倍 |
| C | 自由視角／電影鏡頭 | 切換自由視角與電影鏡頭 |

自由視角從電影鏡頭當下的位置接手：

| 操作 | 作用 |
|---|---|
| 點擊畫面 | 鎖定滑鼠，移動滑鼠轉頭 |
| W A S D | 移動 |
| Shift | 奔跑 |
| Space | 跳躍 |
| Esc | 釋放滑鼠（釋放後才能點按鈕） |

## 操作：亂紀元

自由視角時太陽仍照時間軸升落，按 P 可以停在某一刻慢慢走。左上角顯示目前的紀元名稱與模擬時間。

### 太空視角
按 **V** 或右上角「從太空看」切換，再按一次回到地面。兩個視角是同一時刻。

| 操作 | 作用 |
|---|---|
| 拖曳 | 旋轉 |
| 滾輪 | 縮放 |
| F | 跟隨行星／對準質心 |
| T | 顯示整段軌跡／只顯示近期軌跡 |

太陽放大了 2.5 倍，行星是示意大小；綠色圓盤是觀測者的地平面，箭頭指向天頂。太空視角中 C 鍵不作用。

### 推演沙盒：自訂三顆太陽
1. 按 V 到太空視角，點右上角「自訂三顆太陽」。
2. 選一組起始條件，或直接改數字。畫面會立即顯示位置，箭頭是速度，細圈是收束半徑。
3. 按「開始推演」。面板會自動收合，按「展開」可再看數值。
4. 按 P 或面板按鈕暫停、繼續；「重置」回到輸入狀態；「離開沙盒」回到原本的影片時間軸。

起始條件：

| 按鈕 | 內容 |
|---|---|
| 目前時刻（預設） | 取影片目前這一刻的位置、速度與質量；溫度是假設值 5400、3900、8000 K |
| 8 字形解 | 三顆等質量太陽的穩定週期軌道 |
| 隨機 | 隨機但受束縛的三顆太陽 |

欄位（重力常數 G = 1，x、y 是軌道面，z 向上）：

| 欄位 | 範圍 | 說明 |
|---|---|---|
| 質量（三顆太陽） | 大於 0，至多 10 | 也決定太陽大小與亮度 |
| 溫度 K（三顆太陽） | 1000~40000 | 決定顏色與亮度 |
| 位置 xyz（太陽與三體星） | ±10 | 天體不可重疊 |
| 速度 xyz（太陽與三體星） | ±30 | |

三體星沒有質量，不影響太陽。輸入超出範圍時欄位變紅，面板下方說明原因，修正後才能開始。

「飛太遠時減速折返」讓飛離的太陽減速並折返，不會一去不回。只作用在太陽，三體星仍可能被甩出：

| 參數 | 預設 | 範圍 | 作用 |
|---|---|---|---|
| （勾選框） | 開 | | 關閉後太陽可以逃逸 |
| 半徑 | 3 | 0.5~20 | 太陽離質心超過這個距離才開始作用 |
| 強度 | 1 | 0~10 | 拉回的力，越大折返越快 |
| 阻尼 | 0.5 | 0~5 | 向外飛時的減速，每次越界會損失部分能量 |

點任何一個起始條件按鈕都會把這四項恢復成預設。沙盒中的倍速、F 與 V 照常可用；T 與時間滑桿停用。

### 從地面看沙盒的天空
沙盒中按 **V** 回到地面，看到的就是這組太陽的天空；推演不中斷，兩個視角共用同一個時鐘。

- 推演速度以地面為準：太陽掠過天空太快時會自動放慢。倍速選單仍有效。
- 自動鏡頭固定在原地，朝向最亮的太陽；太陽離開畫面中央或換了一顆才切換方向，至少間隔 6 秒，不會跟著轉。
- 按 C 改成自由視角走動，再按一次（按鈕顯示「對準太陽」）回到自動鏡頭。
- 左上角顯示照度、地表溫度、各太陽離質心的距離與能量漂移。

## 操作：人列計算機

右上角面板在電影鏡頭時停用，按 **C** 進入自由視角後才能操作。

| 操作 | 作用 |
|---|---|
| A、B 與「下令運算」 | 輸入 0~255，讓士兵舉旗算出 A + B；下方以二進位顯示，未算完的顯示 `?` |
| 全體放旗 | 清除加法器 |
| 傳令反應 | 每名士兵的反應時間：0.1、0.2、0.3 秒；最長需要 238 倍的時間算完。更改時會清除加法器 |
| 全陣啟動／全陣待命 | 啟動或停止整個方陣，啟動波從中央向外擴散 |
| 部件標籤，或按 **L** | 顯示、隱藏計算機各部件的名稱 |
| 位置：城樓、加法器前、陣中 | 直接移動到該處 |
| 滑鼠鎖定後，準星對準加法器第三排的輸入兵點擊 | 切換該位元（白旗 0、黑旗 1）並重新運算；示範門的輸入兵也可以點 |

要注意：
- 自由視角時場景照實際時間進行，P、倍速與時間滑桿只影響電影鏡頭。
- 按 C 回到電影鏡頭會依分鏡重播，自由視角中下過的命令不保留。

## 錄影

先開著 dev server，再於 `web/` 執行。錄影期間不要修改 `web/` 下的檔案，否則頁面會重新載入。

```bash
# 只算幾幀來看
node scripts/shoot.mjs --scene chaotic_era --frames 300 900 --out ../renders/preview

# 錄一整段（亂紀元 1~2700，人列計算機 1~3660）
node scripts/shoot.mjs --scene chaotic_era --range 1 2700 --mb 8 --out ../renders/web_frames

# 合成 mp4
ffmpeg -framerate 30 -start_number 1 -i ../renders/web_frames/f_%04d.png \
  -vf scale=out_color_matrix=bt709:out_range=tv,format=yuv420p \
  -c:v libx264 -crf 16 -colorspace bt709 -color_primaries bt709 -color_trc bt709 ../renders/out.mp4
```

| 參數 | 預設 | 說明 |
|---|---|---|
| `--scene` | `chaotic_era` | 場景 id |
| `--frames 幀 幀 …` | — | 只算指定的幀 |
| `--range 起 訖` | — | 算連續的一段，含頭尾 |
| `--out` | `shots` | 輸出資料夾，檔名為 `f_0001.png` 格式 |
| `--mb` | 8 | 運動模糊子幀數（三體模擬器沒有運動模糊，忽略此參數）；1 表示不模糊，人列計算機的騎兵鏡（幀 2641~2880）用 16 |
| `--view space` | 地面 | 亂紀元改錄太空視角 |
| `--w`、`--h` | 1920、1080 | 解析度 |
| `--bench 幀數`、`--start 幀` | 不量測、900 | 量測每幀耗時 |

整段 1080p PNG 約需 10 GB。磁碟空間不足時分段錄（合成時 `-start_number` 改為該段的第一幀），每段合成並檢查後刪除 PNG，再把各段接起來。

現有影片：`renders/web_chaotic_era_v2.mp4`（90 秒）、`renders/web_human_computer_v8.mp4`（122 秒）。

## 靜態網站打包（公開部署）

在 `web/` 執行：

```bash
npm run build:deploy                    # 輸出 web/dist-deploy/（只有模擬器，約 20 MB，單檔 < 7 MB）
npm run build:deploy -- --include-hc    # 另包含人列計算機，首頁改為選單
npm run preview:deploy                  # 本機預覽打包結果
```

部署版的首頁直接進入模擬器，不含亂紀元電影版；輸出另附 `THIRD_PARTY_LICENSES.txt`（three.js、three-mesh-bvh、週期解資料）與 GitHub Pages 用的 `.nojekyll`。

`web/dist-deploy/` 可直接部署至 Cloudflare Pages、Vercel、Netlify 或 GitHub Pages（已使用相對路徑 `base: './'`）；太空模擬器啟動不需先下載地表大檔，切換地表時才按需載入並顯示進度條。

## 測試

在 `web/` 執行：

```bash
npm test                              # 電路、分鏡、天象、地表素材、沙盒物理、模擬器核心；不需 dev server
node scripts/test_simulator_ui.mjs    # 三體模擬器瀏覽器整合測試
node scripts/test_ce_space.mjs        # 太空視角
node scripts/test_ce_sandbox.mjs      # 沙盒面板
node scripts/test_ce_live.mjs         # 沙盒的地面天象
node scripts/test_ce_look.mjs         # 亂紀元外觀
node scripts/test_hc_interact.mjs     # 人列計算機互動
node scripts/bench_backend.mjs <WebGL 位址> <WebGPU 位址>   # 雙後端效能與畫面比對，預設三體模擬器，加 --scene chaotic_era 或 human_computer 測另外兩個場景；GPU 必須空閒
node scripts/bench_realtime.mjs <WebGL 位址> <WebGPU 位址>  # 三體模擬器切到地表的等待、卡頓與穩定後 fps；GPU 必須空閒
```

`npm test` 以外的這幾項要先開 dev server；server 不在 5173 時，在指令前加 `HC_URL=http://localhost:5174`。`test_simulator_ui` 要測部署版時，把 `HC_URL` 指向它並加 `DEPLOY=1`。全部測試與效能腳本的清單、已知失敗見 STATUS.md「網頁開發、測試、錄影」。

## 重建資料與素材

平常看網頁不需要重建，改了模擬、模型或分鏡才要。順序如下，各步的指令與輸出見 [STATUS.md](STATUS.md) 的「流程」：

1. `sim/simulate.py`：積分軌道
2. `sim/sky.py`：換算成地面看到的天空
3. `sim/orbits.py`：匯出太空視角的軌跡。**每次重跑 `sky.py` 後都要跟著重跑**
4. Blender 建模與匯出：亂紀元 `build.py` → `export_web.py`；人列計算機 `build.py` → `export_web.py`，另加 `extras.py`

Python 腳本在專案根目錄以 `uv run python sim/<檔名>` 執行。Blender 在 macOS 的執行檔是 `/Applications/Blender.app/Contents/MacOS/Blender`，不在 PATH 時要寫完整路徑。

## 授權

- 程式碼：[MIT](LICENSE)。
- 貼圖與天空照片：來自 [Poly Haven](https://polyhaven.com/license)，CC0；人列計算機另用 [ambientCG](https://docs.ambientcg.com/license/) 的貼圖，也是 CC0。
- 週期解的初始條件：其中 5 組（第八序列、第二類 A4、Hristov 60、不等質量 R4、自由落體 F55）取自 [Three Body Orbits](https://www.threebodyorbits.com)，[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)；其餘取自 Ricky Reusser 整理的 [Periodic Three-Body Initial Conditions](https://observablehq.com/@rreusser/periodic-three-body-initial-conditions)，MIT，Copyright 2025 Ricky Reusser；授權全文與原始論文書目見 [periodic.LICENSE.txt](web/src/scenes/simulator/periodic.LICENSE.txt)。原始論文：Broucke & Boggs 1975、[Šuvakov & Dmitrašinović 2013](https://arxiv.org/abs/1303.0181)、[Li & Liao 2017](https://arxiv.org/abs/1705.00527)、[Li, Jing & Liao 2018](https://arxiv.org/abs/1709.04775)、[Li & Liao 2019](https://arxiv.org/abs/1805.07980)、[Dmitrašinović et al. 2018](https://arxiv.org/abs/1705.03728)、[Hristov, Hristova & Tanikawa 2026](https://arxiv.org/abs/2510.22802)；不等質量 R4 出自 Three Body Orbits 的[研究筆記](https://www.threebodyorbits.com/papers/new-unequal-mass-families-2026.html)。
- 《三體》的名稱與設定屬原權利人所有，不在本專案的授權範圍內。
