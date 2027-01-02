# STATUS

網頁的啟動、按鍵與錄影指令見 [README.md](README.md)。本檔記錄現況、素材重建流程、陷阱、決策歷程與下一步。

## 目標
把《三體》的場景在 Blender 重建（寫實材質與光影），再用 three.js 復原成可互動的網頁場景（使用者 2026-12-27 定調）。三體模擬器對外公開
（使用者 2026-12-30 決定，GitHub Pages）；人列計算機與錄影流程在本機使用。每個場景一個垂直切片：Blender 建模 → 匯出 → 網頁互動（專屬互動）→ 網頁錄影。敘述以小說為準。

| 場景 | 內容 | 現況 |
|---|---|---|
| 三體模擬器（`simulator`） | 獨立即時三體軌道推演：週期解軌跡圖鑑、紀元儀表板、太空與三體星寫實地表無縫切換、靜態網站部署版 | Phase 1、2、4 已併入 `main`（含 `dist-deploy` 靜態打包，約 20 MB）；已公開，線上版更新於 2026-12-31 |
| 三體遊戲・人列計算機（`human_computer`） | 秦始皇的三千萬大軍組成計算機，士兵舉旗運算 | 影片 v8 使用者認可（2026-12-29）；電視劇劇照三階段改版完成第 1 階段，未錄新片 |

## 結構
- `sim/`：軌道模擬與資料匯出（`simulate.py`、`sky.py`）。
- `blender/common/`：共用工具（`paths`、`nodes`＝NodeKit 材質節點、`geometry`＝公尺方塊與 UV、`web`＝座標轉換、GN 實例匯出、貼圖複製）。
  `blender/scenes/<id>/`：各場景的 build／export。`blender/tools/export_sky_lut.py`：天空查表。
  `blender/scenes/orbit_overview/`：早期的軌道俯瞰，獨立的副產品，網頁不使用。
- `web/src/engine/`：各場景共用（`engine_gpu` renderer 與網址參數、`shell` 播放介面與快捷鍵、`player` 第一人稱、`post_gpu` 後製與錄影運動模糊、`sky_gpu` 天空與大氣光學、
  `sky_math` 天空的純計算、`chunks` 地形分塊、`shaderlib` 貼圖快取）。
- `web/src/scenes/<id>/index.js` 匯出 `setup(engine)`，回傳 `{ title, frames, fps, update, hud, player, composer, onResize, debug }`，
  可選 `view`、`hold`、`onShell`（見 `shell.js` 開頭）；在 `web/src/scenes/index.js` 登記。
- 三體模擬器：`web/src/scenes/simulator/`（`index.js` 獨立場景與按需載入地表、`presets.js` 4 組情境預設（面板無按鈕，供開場與 `?preset=` 使用）、週期解的行星配置與分享連結／JSON 編解碼、`periodic.js` 24 組週期解的初始條件與來源、`orbit_gallery.js` 彈出式軌跡圖鑑、`orbit_paths.json` 預先算好的縮圖軌跡、`telemetry.js` 恆／亂紀元統計與事件日誌、`dashboard.js` 響應式參數抽屜與 Canvas2D 折線圖）；地表、太空舞台與物理在 `web/src/scenes/chaotic_era/`（見下）。
- 三體星地表與太空舞台：`web/src/scenes/chaotic_era/`，供模擬器使用，本身不是場景（電影版已移除，資料夾沿用原名）。`ground_gpu.js`（地表場景、天空、CSM、原著地標、物件名稱檢查與透明 `.gz` 載入）、`terrain_mesh.js`（由高度重建地面網格、細節圖的打包與還原）、`timeline.js`（`newState`、`loadBin`）、`materials_gpu.js`（地形、岩石、建築、湖面，人列計算機也用）、`novel_fx_gpu.js`（三階段降雪、篝火與洞門火炬、湖泊水蒸氣雲）、`space_gpu.js`（太空舞台）、
  `space_data.js`、`novel_math.js`、`engine/sky_math.js`（不含材質的純計算）、
  `nbody.js`（即時積分、恆星性質、輸入檢查）、`live.js`（地面天象與第一次進地表的朝向）。
- 人列計算機：`circuit.js`（加法器電路）、`components.js`（部件配置與佔位的唯一來源）、`army.js`（士兵，近景網格＋遠景 DDA）、`cavalry.js`（騎兵、鼓樓）、
  `shots.js`（事件時間與分鏡）、`labels.js`、`sky_hc.js`、`smoke_hc.js`、`horizon.js`、`ground_detail.js`、`weathering.js`（建築風化）、`figtex.js`（人物貼圖）。
  原生 WebGPU：`army_wgsl.js`（士兵與遠景 DDA 的 WGSL）、`materials_gpu.js`（建築與人物的節點材質 `HcMaterial`）、`wgsl_util.js`。
- 素材：`web/public/common/`（天空查表、貼圖）、`web/public/scenes/<id>/`。

## 流程
指令都在專案根目錄執行，`blender` 指 Blender 5.3.1 的執行檔（macOS：`/Applications/Blender.app/Contents/MacOS/Blender`）。

### 1. 模擬資料
1. `uv run python sim/simulate.py --seed 352 143` → `data/frames.npz`（俯瞰逐幀）、`data/frames_dense.npz`（密集軌跡）、`data/frames.json`。
   `--seed` 直接重現現用軌道；省略則重新搜尋。
2. `uv run python sim/sky.py` → `data/frames_sky.npz`（地面視角逐幀：太陽方位、視半徑、照度、地表溫度、時間、自轉）。
   素材重建用不到；改了開場軌道或自轉時，把其中的 `spin`、`stable_end` 更新到 `export_web.py` 的常數。

### 2. 三體星地表：Blender → 網頁
改地形或地標後，在 `web/` 執行 `npm run rebuild:assets -- ground`（約 2 分鐘，不需要 `data/*.npz`）。
- 開始前核對 `assets/textures/` 是否齊全，缺檔就列出檔名並停止；任一步失敗也會停止，結束碼 1。Blender 路徑可用 `BLENDER` 指定。流程 3 相同。
- 依序執行 `build.py`（只有幾何與純色，產出 `renders/pov_frames.blend`）、`export_web.py`，輸出
  `ground_height.bin`（地面高度）、`scene.glb`（地標）、`rocks.glb`、`rocks.bin`、`terrain_maps.bin`、`ground_meta.json`（進 git），並把 `assets/textures/` 複製到 `web/public/common/textures/`。
- 新增物件時，`ground_gpu.js` 的 `PARTS` 要登記名稱與數量，否則網頁拒載並列出問題。

天空查表與場景無關，天空模型改了才需重跑：`blender --background --factory-startup --python blender/tools/export_sky_lut.py` →
`web/public/common/sky_lut.bin`、`sky_lut.json`。

### 3. 人列計算機：Blender → 網頁
1. 在 `web/` 執行 `npm run rebuild:assets -- human_computer`（約 6 秒），依序執行 `blender/scenes/human_computer/` 的：
   - `build.py` → `renders/human_computer.blend`。城樓在 `tower.py`，城樓上的人物、傳令兵與旗手在 `figures.py`，讀 `assets/models/hc_figures/*.npz`。
   - `export_web.py` → `soldier.glb`、`platform.glb`、`meta.json`，並複製貼圖。
   - `extras.py` → `cavalry.glb`、`clock.glb`（騎兵、鼓樓）。

   要預覽圖時，直接以 `blender --background --factory-startup --python <build.py 或 extras.py> -- --preview` 執行。
2. 人物或服飾改了才需重跑（約 10 分鐘）：`BLENDER_USER_RESOURCES=assets/models/mpfb2/blender_user blender --background --python
   blender/scenes/human_computer/figures_gen.py -- [--only emperor,guard0] [--preview DIR]` → `assets/models/hc_figures/`。
   不可加 `--factory-startup`（要載入 MPFB2 擴充）。
3. 天空照片（已進 git，換照片才需重跑）：`uv run blender/scenes/human_computer/sky_hdri.py <sunflowers_puresky_8k.hdr>` →
   `sky_photo.jpg`、`sky_photo.json`。

### 4. 網頁開發、測試、錄影
- 開發：`cd web && npx -y pnpm@9 install && npx vite` → http://localhost:5173（固定 port，被占用時直接報錯；`npx vite --port N` 換 port）。
- 測試與效能腳本都在 `web/` 下執行。需要 dev server 的預設連 http://localhost:5173，以環境變數 `HC_URL` 改位址，並使用本機 Google Chrome 與 GPU。

| 指令 | dev server | 用途 |
|---|---|---|
| `npm test` | 不需 | 依序執行七項：`test_circuit`、`test_hc_shots`、`test_ce_sky`、`test_ce_ground`、`test_ce_nbody`、`test_ce_live --node`、`test_simulator` |
| `node scripts/test_simulator.mjs` | 不需 | 三體模擬器核心：所有預設守恆、週期解閉合、維持的週期數與行星存活、數值失效偵測、週期解資料完整與還原、三日凌空與雙星長恆紀元偵測、觀測者參數、URL hash／JSON 組態往返 |
| `uv run --with scipy python scripts/verify_periodic.py` | 不需 | 週期解的獨立驗證（DOP853，約 2 分鐘）：一週期回歸誤差、能量、最近距離、行星存活；改 `periodic.js` 後要跑 |
| `node scripts/test_simulator_ui.mjs [DIR]` | 需要（測部署版時加 `DEPLOY=1`） | 三體模擬器瀏覽器整合：選單入口（部署版為直接進入）、不預載地表大檔、圖表繪製、預設切換、輸入驗證、分享還原、按需載入地表、行動端收合 |
| `npm run build:deploy` | 不需 | 打包精簡靜態部署版至 `web/dist-deploy/`（預設只有模擬器，約 20 MB、單檔 < 7 MB；加 `-- --include-hc` 另包人列計算機） |
| `node scripts/test_circuit.mjs [--ascii]` | 不需 | 加法器電路：佈局、全部 131072 組輸入、轉態、示範門、確定性 |
| `node scripts/test_hc_shots.mjs` | 不需 | 人列計算機分鏡：速度曲線符合宣告的 ease、呼吸雜訊、焦段、騎兵掠過步距、注視點滯後 |
| `node scripts/test_ce_sky.mjs` | 不需 | 模擬器天象：星空自轉、太陽擺放、大氣光學與原著動態曲線、地表參數缺漏時拒載 |
| `node scripts/test_ce_ground.mjs` | 不需 | 地面網格重建（頂點、三角形、法線加權）、物件名稱檢查、細節圖打包與還原 |
| `node scripts/test_ce_nbody.mjs` | 不需 | 即時積分：守恆、週期解、收束折返、墜毀與甩出判定、輸入檢查 |
| `node scripts/test_ce_live.mjs [--node \| DIR]` | `--node` 不需，其餘需要 | 地面天象：與固定資料等價、與獨立積分相符、調速；瀏覽器部分測兩視角共用時鐘、換回預設後還原、極端情況 |
| `node scripts/test_hc_figures.mjs [glb 資料夾]` | 不需（需要 Blender，`BLENDER` 可指定路徑） | 人物、建築、鼓樓的 glb 幾何與貼圖 |
| `node scripts/test_ce_look.mjs` | 需要 | 地表外觀（在模擬器重播 `fixtures/film_frames.json` 的固定幀）：太陽、巨日天空、星星、霜、熔岩、熱浪、地形、大氣光學與原著細節 |
| `node scripts/test_ce_rock_shadow.mjs` | 需要 | 地表岩石陰影的 GPU 剔除與凸包 LOD：每層名單涵蓋實際取樣（漏影 0）、只剔除時逐位元相同、凸包不漏影不閃動、缺 `indirect-first-instance` 的退路；開頭核對 three 淡出公式雜湊，設 `REF_URL` 另與改動前版本比對 |
| `node scripts/test_ce_env.mjs [--shots DIR]` | 需要 | 地表環境光預濾：六面方向、各級粗糙度與 maxLod、常數 HDR、亮點跨接縫、GGX 取樣表依 three `PMREMUtils` 獨立重算、無二次 PMREM、重算逐位元相同、與 `PMREMGenerator` 前後對照 |
| `node scripts/test_ce_space.mjs [DIR]` | 需要 | 太空視角：切換後地面不變、天體位置與推演一致、快捷鍵、缺檔報錯、效能 |
| `node scripts/test_trail_ring.mjs [--node]` | `--node` 不需，其餘需要 | 太空軌跡取樣環：0／1／N±1 個取樣、跨圈、重設、暫停、切到地表再回來；GPU 展開與原 `fillTrail` 對照；實際軌跡材質的畫面剖面；發散／相撞／失效停在取樣步與取樣間時環、`uT0` 與天體位置一致 |
| `node scripts/test_hc_interact.mjs` | 需要 | 面板下令、準星點兵、行走碰撞、上大階梯與鼓樓 |
| `node scripts/test_hc_layout.mjs` | 需要 | 電路板版圖的空格在遠景、近景、陰影、碰撞一致；人數減少 ≤ 12% |
| `node scripts/test_hc_look.mjs [段名…]` | 需要 | 顏色、軍陣微擾、顯示陣列、標註、揚塵、布料透光 |
| `node scripts/test_hc_render.mjs [段名…]` | 需要 | 陰影、跨載入確定性（偶爾失敗，見「已知陷阱」）、遠近景 LOD 亮度、地平線、旗色、貼圖、摩爾紋、電影感效果 |
| `node scripts/walk_test.mjs [DIR] [場景]` | 需要 | 自由視角煙霧測試：走、跑、跳（印出位置，不判定 PASS） |
| `node scripts/bench_backend.mjs <WebGL 位址> <WebGPU 位址> [--scene simulator\|human_computer] [--views …] [--rounds 5] [--out DIR]` | 兩個（各自的版本） | 兩個後端逐輪交錯量測並比對同一幀：各輪 ms／幀、中位數、比值、平均差、PSNR、並排圖與放大差異圖；超過 `--max`（1.05）或有主控台錯誤時結束碼為 1。GPU 必須空閒 |
| `node scripts/bench_realtime.mjs <WebGL 位址> <WebGPU 位址> [舊版 WebGPU 位址] [--rounds 3] [--modes fresh,cached,fps] [--trace]` | 兩或三個（各自的版本） | 模擬器實際播放：首頁載入、第一次切到地表的等待、進地表後 3 秒的最慢幀與 p95（限幀；無快取與有快取），以及不限幀的穩定後 fps。GPU 必須空閒 |
| `node scripts/bench_hc.mjs [W H]` | 需要 | 人列計算機的交錯效能剖析；GPU 必須空閒 |
| `node scripts/measure_hc_lod.mjs [DIR] [標籤]`、`node scripts/views_hc.mjs 前綴 'JSON'` | 需要 | 近景士兵 LOD 跳變量測；自由視角固定機位截圖 |

- 重構驗收：網頁算圖可重現，以 PSNR = inf 驗證（人列計算機遠景地平線有 1~3 個像素的例外，見 2026-12-27 第三輪）。
  Blender 匯出以 `cmp` 比對時，`ground_meta.json`、`rocks.*`、`terrain_maps.bin`、`platform.glb`、`meta.json` 逐位元組相同；`scene.glb`、`soldier.glb`、
  `cavalry.glb`、`clock.glb` 重建後只有三角形順序不同。`scene.glb` 可能是 1134008 或約 1128112 bytes，取決於擺錘索引是否剛好共用，不代表改壞。
- 錄影：`node scripts/shoot.mjs --scene <id> --range 起 訖 --mb 8 --out DIR` 逐幀存 PNG，再用 ffmpeg 合成（完整指令見 README.md）。
  人列計算機 3660 幀（122 s），30 fps。`--mb` 為運動模糊子幀數，人列計算機騎兵鏡（幀 2641~2880）用 16。
  磁碟小：依鏡頭分段錄，每段壓成 mp4 並檢查後刪 PNG，最後 concat；RGB → yuv420p 要指定 bt709。

### 5. 不進 git 的素材
換機器或新 worktree 要從主 repo 複製，或依下表重建。

| 素材 | 來源 |
|---|---|
| `data/*.npz` | 流程 1 |
| `web/public/scenes/chaotic_era/`：`ground_height.bin`、`scene.glb`、`rocks.glb`、`rocks.bin`、`terrain_maps.bin`（50 MB） | 流程 2 |
| `web/public/scenes/human_computer/`：`soldier.glb`、`platform.glb`、`meta.json` | 流程 3 第 1 步 |
| 同上：`cavalry.glb`、`clock.glb` | 流程 3 第 1 步 |
| `web/public/common/sky_lut.bin` | `export_sky_lut.py` |
| `web/public/common/textures/` | 任一場景的 `export_web.py` 由 `assets/textures/` 整份複製（會先刪除目的資料夾） |
| `assets/textures/` | 手動下載，清單如下 |
| `assets/models/hc_figures/*.npz` | 流程 3 第 2 步 |
| `assets/models/mpfb2/` | MPFB2 v2.0.18 解壓安裝（資產 CC0）；目前不在磁碟上，重跑 `figures_gen.py` 前要重新安裝 |
| `sunflowers_puresky_8k.hdr` | Poly Haven，CC0；網址與 md5 在 `sky_hdri.py`；目前不在磁碟上 |

`assets/textures/<id>/` 的 CC0 貼圖（diff、nor_gl、rough；`brown_leather` 等人物貼圖為 1k，其餘 2k）：
- 亂紀元：sandy_gravel_02、rock_boulder_cracked（龜裂地殼）、cliff_side（層理岩壁）、rock_face_03（岩塊）、sandstone_blocks_05（建築，鼓樓也用）、
  rock_face（擺錘）；worn_rock_natural_01 已無程式引用。
- 人列計算機地面：dirt、aerial_grass_rock、brown_mud_dry、dry_ground_01。
- 人列計算機建築：ground100（夯土，ambientCG）、stone_pavers、clay_plaster、brick_wall_08、pavement_01、rough_wood、clay_roof_tiles_02_grey。
- 人物與馬：rough_linen、crepe_satin、brown_leather、leather_red_02、leather_white、velour_velvet。
- 除 ground100、ground104 來自 ambientCG，其餘來自 Poly Haven。ground104 已無程式引用。
- 手工變體沒有產生腳本，遺失就要重做：`rough_wood_paint`（去色、降對比）、`clay_plaster` 的 lime 變體（改成石灰牆米白）、
  `clay_roof_tiles_02_grey`（clay_roof_tiles_02 去色）。

### 6. renders/ 現有成品（不進 git）
- 影片：`web_human_computer_v8.mp4`（122 s，1080p30）。歷程中提到的其他影片與 PNG 序列都已刪除。
- 場景檔：`pov_frames.blend`（現用；各次改版前的備份已於 2026-12-30 依使用者決定刪除）；
  `human_computer.blend`（2026-12-27 的舊檔，匯出前要重建）。
- 預覽：`ce_preview/`（atmo 大氣光學前後、novel 原著細節、live 地面即時、sandbox）、`sim_preview/` 與 `sim_preview_deploy/`（三體模擬器桌面與行動端截圖）、`tv_preview/board/`（劇照第 1 階段前後）、`v8_preview/`（assets、camera、final）。
- 參考：`ref_tv_human_computer/`（使用者提供的 13 張劇照）。

## 三體星地表現況
- **開場軌道**：figure-eight 解加擾動 ε = 0.0044（sun 352、planet 143）。
  自轉 Ω = 11.78 rad/模擬單位（1.72 × 恆紀元公轉角速度 6.85），緯度 25°；恆星日 0.53、繞主星一圈 0.92、平均太陽日 1.27 單位。
- **地形**：`terrain.py`（純 numpy、確定性）產生高度場：遠山三圈、±1536 m 水滴侵蝕的丘陵與台地、近景岩脊；地標處整平並留視線走廊（`terrain.PADS`，
  地標換方位時 build 會報錯）。網頁材質依坡度混合岩壁、龜裂地殼、積沙，溝與階的法線取自 `terrain_maps.bin`，熔岩沿同一張龜裂網。
  地標含階梯金字塔（基座黑暗洞門、火炬與開放式青銅渾天儀／望遠鏡觀星台）、三座同步巨擺（擺週期 4 s，多股麻繩與地樁拉索，藝術化）、5 座厚石乾倉、溫控湖泊（水／結冰／龜裂乾泥）、近景枯樹與脫水人皮卷。外觀材質只在網頁，Blender 端只有辨識用的純色。
- **原著動態細節**（`novel_fx_gpu.js`，各有 `opts` 開關）：嚴寒三階段降雪（水雪 → 乾冰片 → 藍白色氧氮雲母結晶）、恆紀元篝火與洞門火炬、酷熱湖泊水蒸氣雲。
- **巨日天空**：日暈隨視半徑擴大，天空依照度與溫度去飽和偏暖白，揚塵隨溫度變濃；恆紀元白晝與日落維持藍天。
- **大氣光學**（`sky_gpu.js`，由連續物理量驅動，各有 `opts` 開關）：降溫時的懸浮冰晶（22° 暈、幻日、光柱）與深度冰封的大氣塌縮（星點轉銳利）；巨日低仰角的折射壓扁、
  熱浪、日冕流線與炙烤後的煙雲、焦土底照；多日冷暖暮光；飛星前向散射微暈。地面使用當下太陽的顏色。
- **夜晚**：暗夜程度（`live.js` 的 `darkness`）決定額外 +1.9 EV 與 0.06 的冷色補光；星星依總照度 2%~12% 淡出，飛星在距離 1.0~1.6 縮成 0.09° 的亮核。
- **太空視角**（`space_gpu.js`）：與地面共用推演時鐘；太陽放大 2.5 倍、行星為示意大小（畫面有標示）。
- **即時推演**（`nbody.js`）：輸入三顆太陽與三體星的位置、速度，以及太陽的質量、溫度，即時積分（PEFRL，基準步長 1e-4，依最大兩體質量和縮小；
  Plummer 軟化 0.005；每幀最多 5000 步）。減速折返（邊界收束）出自使用者的舊 GitHub 專案 latteine1217/three-bodies（MIT，已由本專案取代；
  本機備份在主 repo 旁的 `three-bodies-github-backup-20261230.git`，commit 3fb2774）的 `js/physics.js`：
  太陽離質心超過收束半徑時加彈簧回復力與只對向外運動的阻尼；與該專案不同的是反作用力依質量分攤，以守恆總動量。行星不受收束力。
  假設：半徑 = 0.02·M^0.8、光度 = M^1.6·(T/7400 K)^4、照度 1 = 原電影版恆紀元中位數（`CANONICAL_REF`）。
- **地面即時模式**（`live.js`）：公式移植自 `sky.py` 與 `build.py`。兩視角共用推演時鐘，速度以天空最快的可見運動每 1/30 秒 2.6° 為準，巨日掠過時自動放慢；
  Ω 與緯度沿用原電影版。曝光只看過去的平滑。

## 人列計算機現況
- **規模**：5400 × 5400 格、格距 1.2 m、方陣 6.48 km 見方；扣除電路板空格與通道後步兵 23,950,338 人，騎兵 5755 名。南方是三層夯土高台上的城樓。
- **部件**（`components.js`）：18 × 18 個部件，每個週期 300 格（士兵 290 × 290、西南側 10 格通道）。中央 4 × 4 為 CPU（運算器、控制器、寄存器組、狀態寄存器、堆棧），
  外圈快取，再外內存；南兩排顯示陣列（台前是輸入輸出與加法器），其後顯示控制器與唯讀記憶體；北兩排硬碟（文士），其前硬碟控制器；
  西側三個插件，東側浮點協處理器與備用擴展槽；總線為南北、東西兩條主幹與快取外圍環線，交叉口是鼓樓時鐘。原著沒寫的部件標記 `novel: false`。
- **旗色**：白旗 0、黑旗 1；內存用多色旗（依原著）；顯示陣列為玄黑對米白，只有鎖死警報是暗朱色（v8，見歷程）；其餘黑白。
- **電路**（`circuit.js`）：每個閘 3 人，以傳令兵接線的 8 位元漣波進位加法器與 AND/OR/XOR/NOT 示範閘；事件驅動、確定性，最壞 238 τ 收斂；電影版 τ = 0.1 s 算 181 + 107。
- **算圖**：近景 instanced 士兵；遠景以方盒的 fragment shader 對格網做 DDA，遠處依 `lodMix` 改為體積模式。天空是 Poly Haven 照片（黃昏斜光），
  遠景 `horizon.js` 到 160 km。
- **人物**：城樓 12 名主要人物為 MPFB2 寫實人體＋game_engine 骨架擺姿勢（兩骨 IK）；下裳與寬袖以布料模擬垂墜，上衣與甲衣為人體外推的殼。另有傳令兵與旗手。
- **分鏡**（`shots.js`：事件 `SCRIPT`、鏡頭 `SHOTS`）：17 鏡、122 s、五幕，依原著第十八章；頭尾各 2 s 淡入淡出。

  | 幕 | 時間 | 鏡頭 | 事件 |
  |---|---|---|---|
  | 一、黎明待命 | 0~27 s | carpet、tower、emperor、his-view | — |
  | 二、示範 | 27~48 s | gate、ripple、scholars | 27.5 s 對加法器下令 |
  | 三、啟動 | 48~74.5 s | heart、wave、progress | 52 s 啟動波（400 m/s） |
  | 四、鎖死 | 74.5~88 s | alarm、frozen、verdict | 77.5 s 停止與警報 |
  | 五、熱啟動與運算 | 88~122 s | cavalry、fire、scribes、finale | 88 s 第二道啟動波；114.5~119.5 s 部件標籤 |

- **效能**：WebGPU 版，1080p、record 模式，五輪中位數（幀：ms）：120：20.4、720：47.9（錄影專用景深）、1650：38.9、2760：25.7、3000：38.7、3500：34.0；自由視角（陣中）23.5。
  與 WebGL 版的比值 0.92~1.03，見歷程「2026-12-31 人列計算機改用原生 WebGPU」。

## 公開發布（GitHub）
- 線上版：https://latteine1217.github.io/three-bodies/（`gh-pages` 分支＝`web/dist-deploy` 內容）；原始碼：https://github.com/latteine1217/three-bodies（`main`）。
- 本機 repo 沒有設 remote，也不改本機 git email（使用者決定）。每次發布都在暫存複本中改寫後推送：
  `git clone --no-local --single-branch --branch main <本 repo> repo && cd repo && git filter-repo --mailmap ../mailmap --replace-text ../replace.txt`，
  規則檔在 `.git/publish/`（mailmap：作者與提交者 email 換成 GitHub noreply；replace.txt：清掉歷史中 `.gitignore` 的小說資料夾名稱）。改寫是確定性的，同一份歷史得到同樣的 hash，所以之後的推送可以直接快轉。
- 因此公開 repo 的 commit hash 與本機不同；STATUS 內引用的 hash 指本機歷史。
- 部署：`cd web && npm run build:deploy`，把 `dist-deploy/` 的內容（含 `.nojekyll`）以單一 commit 推到 `gh-pages`（作者同樣用 noreply）。
- 舊的同名 repo（另一個三體專案，9 個 commit）已於 2026-12-30 刪除，完整備份在 `../three-bodies-github-backup-20261230.git`。

## 已知陷阱
**模擬**
- 搜尋與最終輸出必須用相同積分設定（RTOL = 1e-10），否則混沌軌道無法重現。
- `NBody` 相撞後 `step()` 不再前進，`sim.t` 停住：以 `while (sim.t < T)` 推演的程式必須同時檢查 `sim.collision`，否則是無窮迴圈。
- 點質量模式（`collide: false`）每個基準步長最多 250 個內部步，質量 1 時最近距離小於約 1e-3 就解析不了（1e-4 時能量誤差約 9%），質量越大門檻越遠，正面相撞的初值沒有意義。能量漂移超過 `DRIFT_LIMIT`（1e-4）時 `imprecise()` 為真，由呼叫端停止推演；`step()` 本身不會停。
- 量週期解的閉合誤差時要內插到最接近起點的時刻：取樣間隔 1e-4 本身就有約 5e-5 的位置差。

**Blender**
- Sky 節點 sun_rotation：0 → +Y，90° → +X（EXR 實測；sun_direction 屬性不隨之更新，不可用來推算）。
- 5.x 的 action 為 layered：fcurves 在 action.layers[].strips[].channelbag(slot).fcurves。
- Geometry Nodes 產生的幾何不沿用物件材質，須在節點內 Set Material；GN 實例 glTF 匯不出，須另存矩陣。
- `create_cone` 的 calc_uvs 需先有 UV 層；端面與側面共用頂點會讓柱面法線傾斜。
- 空氣透視的霧色須用模糊過的 Environment（否則亮星疊印在物體上），天空像素（Mist = 1）不可霧化。

**three.js 與著色器**
- r188 的 PCF `shadow.radius` 大於約 3 時陰影整個消失。
- 貼圖等待不可用 `texture.onUpdate`（上傳 GPU 才觸發）；要等圖片下載完成。
- GLSL：結構不可用三元運算子；非一致控制流程內不可用 dFdx。
- GLB 材質非同步建立使 material.id 順序不定，深度平手處勝負翻轉；依名稱給固定 renderOrder。
- 陰影相機對齊 texel 時，三個分量要在覆寫 center 之前讀完（曾把陰影貼圖丟到 2.8 km 外）。

**人列計算機遠景**
- 地面網格不可在方陣內與 DDA 同時畫：3 km 外的深度解析度只有 5~20 m，地面會整塊蓋過士兵。
- LOD 要看兩個條件取大者（士兵寬 < ~3 px，或前後排相距 < ~1.5 px）；只看像素足跡會讓 30 m 處糊掉。
- 體積模式的等效法線要加入太陽水平方向的近似，否則側光、逆光整片全黑；身體顏色用依穿透率加權的色帶平均，用格內中點取色會出現同心圓。
- DDA 每格約 200 個運算、佔幀時間 ~20 ms，每格多 5% 運算就多 ~1 ms；暫存器壓力也會變慢（快取貼圖、跨迴圈全域值都已否決）。
- 標籤錨點不可取分區矩形中心（環狀的內存、快取會落在 CPU 上）。
- WGSL 的 `select` 兩邊都會算；由 GLSL 的三元或 `&&` 短路改寫時，昂貴的分支要用 `if`（旗面精篩每格都算曾讓遠景慢 10~15%）。
- 遠景視線起點在近景窗口內時直接跳到離開窗口的那一格；這段與下面的 DDA 迴圈必須走同樣的格序，改動後以逐像素比對驗證。
- WebGPU 重算同一幀不保證逐位元相同（1080p 幀 540 約 2~3% 的重算有差異，多為 ±1，少數像素達 65／255；CPU 送出的資料相同，只有 three.js 的最小場景也會發生，WebGL 沒有）。`test_hc_render` 的 determinism 段因此偶爾失敗。

**自由視角**
- 擋路射線在腳上 0.5 m，兩階合計須 < 0.5 m 才走得上去；每幀擺動的物件（鼓手手臂）不可加入碰撞。
- 沿牆滑動有兩種：有網格法線時沿切線；沒有法線的阻擋（士兵、過高的台面）沿兩軸以原速繞開，改成只取分量會讓方陣中的步行慢一半以上。撞擊後改寫速度也只限有法線的牆面，否則方陣中奔跑慢 27%（`test_hc_interact` 有距離檢查）。
- 地面上的高度變化一律經 `player.setFeetY`（眼高彈簧吸收），直接改 `feet.y` 會讓鏡頭跳動；下坡靠貼地而不是重力，否則鏡頭逐幀抖動。

**量測、測試與錄影**
- 長時間執行、經過多次合併的 dev server 可能讓測試以 `import()` 取得的模組與頁面用的不是同一份：2027-01-02 在 5173 上 `test_ce_look` 的沙塵濃度與接觸陰影兩項固定失敗（讀到 0），同一份 `main` 開新 server 則全過。測試結果可疑時先用新開的 server 重跑。
- 效能量測時 GPU 不可有其他工作（同機雜訊可達 ±30% 以上）；Chrome/ANGLE 的 gl.finish 不同步，須讀回像素。
- 錄影或量測期間不可修改 `web/` 下的檔案：vite 會重新載入頁面。
- 改過 `web/src/` 後，跑瀏覽器測試前要重啟 dev server：vite 會給改過的模組加 `?t=`，測試在頁面內以原路徑 `import()` 會拿到另一份模組實例（`test_hc_look` 的布料透光段曾因此得到 NaN）。
- 驗收前先確認 dev server 的 port 屬於這個 worktree（曾連到別的分支而測錯程式）。
- `test_hc_interact` 的「沿格線走道前進 3 s」依幀率，GPU 忙或 vite 剛重新載入時會失敗，重跑即過。
- 網頁必須經 http 伺服器開啟，`file://` 無法載入模組。
- 2026-12-28 晚，Herdr Core 底下的程式一度讀不到 ~/Documents（macOS 隱私權限失效），使用者在系統設定重設後恢復。

## 下一步
- WebGPU 全面遷移（2026-12-30 起）：目標是三個場景都只用原生 WebGPU（不支援時顯示原因、不退回 WebGL），功能、錄影、部署測試通過，Apple M3 無頭 Chrome 1080p 開發版五輪中位數不比 WebGL 慢超過 5%，核對畫面後才合併。回滾以合併提交為單位。
  第 1～3 階段已併入 `main`（2026-12-31）：模擬器 `7488444`＋載入期預先編譯 `372ebc1`、亂紀元 `6f3d7d8`、人列計算機 `eea262d`，所有場景都只用 WebGPU。見歷程各段。量測工具：`bench_backend.mjs`（固定視角吞吐量與畫面比對）、`bench_realtime.mjs`（實際播放的載入、卡頓、fps，必須限幀）；WebGL 對照原是 `~/.herdr/worktrees/three-bodies/baseline-webgl`，已於 2027-01-02 刪除；需要時以 `git worktree add --detach <目錄> d8b479f` 重建，再裝 `web/node_modules` 並複製 `web/public` 素材。
  使用者要求盡快收尾：亂紀元最後一輪吞吐量量測中止；第 4 階段合併前在最終程式碼上重跑全部瀏覽器測試（模擬器 dev／部署版、`test_ce_*`、`test_hc_*`）全過。`bench_backend`、`bench_realtime` 未在最終程式碼上重跑。
  第 4 階段已併入 `main`（`11f3783`）：WebGL 舊檔已刪除，人列計算機改用共用 `renderAccum`，見歷程「2026-12-31 移除 WebGL 執行路徑」。
- WebGPU 原生優化（2027-01-01 起，使用者要求）：遷移只是逐行翻譯，沒有用到 compute shader、storage buffer、indirect draw、render bundle、timestamp query。
  目標是全專案改用 WebGPU 原生做法，不只盯耗時。流程：量測與盤點 → Codex 審查設計 → 分切片實作（同時最多 2 個 worker，各自分支，驗收後合併）。
  驗收：全部瀏覽器測試、`npm test`、建置通過；`?record` 重跑 0 幀差異；目標畫面的 CPU 或 GPU 耗時下降、其他畫面不變慢。
  畫面標準（使用者 2027-01-01 決定）：不要求逐像素相同，肉眼看不出差異即可，每片附改動前後截圖給使用者看。
  盤點已完成（`scripts/profile_frame.mjs`，每 pass GPU 時間與 CPU 分項；結果 `~/.local/state/agent-team/runs/_keep/gpu-native-audit/result.md`）：重的畫面都卡在 GPU，浪費在畫看不到的東西。
  Codex 設計審查：`~/.local/state/agent-team/runs/gpu-native-design/result.md`。切片與順序：
  S1 近景士兵有序名單（storage buffer，主畫面／陰影各一份）、S2a 岩石陰影 GPU 剔除＋indirect（保真）→ S2b 遠處小岩石降細節（使用者看圖決定）、
  S3 環境光 compute 預濾（S2 之後）、T 軌跡單一資料來源（storage 環形緩衝，只傳新樣本）、S4a 遠景 DDA 步數統計（S1 之後，限時半天，通過才做 S4b）。
  不做（理由見審查）：騎兵 compute、N-body、render bundle、bloom／DOF／運動模糊 compute、player 碰撞、標籤與儀表板。模擬器錄影決定性以固定狀態驗證，不改時間軸。
  S1 已併入 `main`（`d61cd1a`）：錄影 14 個畫面與即時 3 個畫面逐位元相同；burst hc_rim 35.0 → 31.0 ms、hc_cavalry 20.6 → 16.0 ms（orchestrator 重量）。
  three 0.188 會在物件的 `onBeforeRender` 之後、draw 之前巢狀畫陰影貼圖，在 `onBeforeRender` 改 `instanceCount` 時要在陰影的 `onAfterRender` 還原。
  S2 已併入 `main`（`e3f0d40`，`rock_shadow_gpu.js`）：每層 cascade 以 compute 只留影子會被取樣到的岩石（照抄 three 0.188 CSMShadowNode 的淡出範圍，外擴 normalBias 與 PCF 半徑），每款一次 indirect draw；投影不到 2 texel 的岩石改用 30~46 面凸包。
  陰影四層合計 ground_day 8.4 → 3.2 ms、三日凌空約 −4.5 ms、低仰角 −1.5~2 ms。只剔除時逐位元相同；凸包最差 48 像素差 > 2/255（最大 15/255），使用者 2027-01-02 看圖決定保留（`LOD_TEXELS=2`）。
  測試 `scripts/test_ce_rock_shadow.mjs`（87 項）開頭核對 three `_setupFade` 的雜湊：升級 three 後失敗時，重看 `rock_shadow_gpu.js` 的 lo、hi 再更新雜湊。缺 `indirect-first-instance` 時退回原分塊投影。
  S2 過程中發現 `profile_frame.mjs` 的獨占時間算法錯誤（compute 夾在陰影 pass 間時會把陰影誤報成近 0），已修正。
  S4a 結論不做 S4b：即使 8×8 tile 的共同空格前綴免費得知，rim、far 也省不到 0.5 ms（空格只查 occupancy，本來就便宜）。
  統計另發現純體積模式下頭頂以上的格子仍算完整個 `shadeCell`，加高度帶剔除後併入 `main`（`328195b`）：錄影第 0～3660 幀每 10 幀逐位元相同，hc_rim 31.5 → 24.1 ms（orchestrator 重量）。工具 `scripts/dda_stats.mjs`。
  DDA 剩下最大的一塊是主射線旗面（f1650、f3000 約 7~9 ms）；快取貼圖已否決，不要重做。
  T 已併入 `main`（`95368ed`）：軌跡改為 storage 取樣環（每取樣 4 體 × vec4），只上傳新格，頂點由 `vertexIndex` 展開；太空視角每幀上傳 202 KiB → 1.4 KiB、CPU −0.2 ms，畫面最多 28 像素差 1/255。
  數值發散時天體停在最新取樣（與軌跡前端一致），`uT0` 由最後取樣的步數推算。待辦：`test_trail_ring --node` 尚未列入 `npm test`；`profile_frame.mjs` 的「軌跡頂點 fillTrail」分類已無對應函式。
  S3 已併入 `main`（`dabc818`，`engine/env_prefilter_gpu.js`）：64² 天空 cube 以 2 個 compute pass＋7 次 GPU 複製產生 64/32/16/8 四級預濾 cube（`isPMREMTexture`，maxLod 3），取代 `PMREMGenerator`；天空、霧、湖面與更新頻率不變。
  一次環境更新 9 → 1 ms；地表 burst 中位數 day 17.5 → 13.0、night_snow 19.1 → 14.3、chaos 15.1 → 11.5 ms（orchestrator 跨頁交錯 6 輪）。
  正式畫面最大差 2/255；測試用金屬粗糙度球最多 22/255（級數 6 → 4，落在兩級之間的粗糙度暗部略亮，平均 < 1/255）。暫停且視角不變時仍每 3 幀重算，改動前即如此，可另案省掉。
  下一步候選：地形與建築陰影的取樣範圍剔除（沿用 `rock_shadow_gpu.js`）、遠景主射線旗面（f1650、f3000 約 7~9 ms）、暫停時跳過環境更新。
  `agent/sim-ui-polish`、`agent/sim-sky-polish`（改 `space_gpu.js`、`simulator/`、`ground_gpu.js`、`live.js`、`sky_math.js`）已於 2027-01-01 併入 `main`，實作切片以新的 `main` 為基礎。

**進行中（2026-12-30）：三體模擬器物理優化與自由視角**
- 第一輪唯讀稽核（結果在 `~/.local/state/agent-team/runs/<id>/result.md`）：`audit-sim-orbit`（軌道積分與預設初始條件）、`audit-sim-planet`（恆星性質、照度與溫度、紀元判定、地平座標）、
  `audit-sim-render`（物理量到太空、地表、儀表板畫面）、`research-sim-physics`（週期解原始數值、正則化積分、主序星關係、行星溫度、黑體色的文獻）。
  已收齊並抽查重現（週期解閉合、星空與觀測者錯開、溫度標籤、太空亮度）。重點：積分器本身準確（與 DOP853 差 1e-12），誤差來自 Plummer 軟化 0.005——
  Butterfly I 一週期不閉合（0.37）、Moth I 第 2 圈進混沌、原著預設與電影版 t ≈ 9 分歧；太陽重疊直接穿過（隨機預設 30 單位內 69%）；
  分享連結只存 5 位小數，結局可能不同。行星端：星空不隨自轉／緯度、巨日被標成「酷熱」、地面與儀表板兩套溫度與門檻、飛星以固定半徑反推、日食不減光。
  畫面：太空視角太陽亮度用行星處照度而非光度。不需要正則化或 IAS15（太陽有半徑，到不了奇異點）；REBOUND 為 GPL 不能併入。等使用者決定修正範圍。
- 第一批物理修正已全部併入 `main`（sim-orbit、sim-sky、sim-periodic，2026-12-30）。週期解庫 24 組（19 組為 Reusser MIT 整理＋原始論文，5 組取自 threebodyorbits.com，CC BY 4.0），見歷程「2026-12-31 週期解軌跡圖鑑」。新增紀元規則：繞整個系統且宜居為「恆紀元・環繞三日」、飛星須全球平均 ≤ −20 °C。sim-periodic 的審查發現已修正（見歷程「2026-12-30 週期解庫審查修正」）。待辦：第二批（熱模型、可見光效率、第二陰影、天空、三日凌空重搜）未決定。
- 自由視角改版已併入 `main`（76a8708）：見歷程「2026-12-30 模擬器地表改為自由視角」。待使用者試走（眼高緩衝的手感）與實體手機確認。

- 動態桌布：原生 macOS app（`wallpaper/`），已併入 `main`，見歷程「2026-12-30 動態桌布改為原生 app」。待使用者實際使用確認；播放 CPU 5~6%、記憶體 114 MB 未達目標（3%、80 MB）。

**待使用者決定**
- 人列計算機電路板版圖與調色是否定案（第 1 階段，預覽在 `renders/tv_preview/board/`）。
- 人列計算機遠景幀 35~38 ms（目標 33 ms）：旗影改體積可省 1.5~2 ms，但遠景方陣旗影變平；是否只在即時瀏覽時簡化。
- 城樓光照是否改用 Blender 烘焙。
- 三張手工貼圖變體（`rough_wood_paint`、`clay_plaster` 的 lime、`clay_roof_tiles_02_grey`）沒有產生腳本，遺失無法重建：補腳本或在專案外備份。

**待做**
- 地表暫停時近景偶爾有細微變化（鏡頭不動），使 `test_ce_space`「暫停時切換來回：時間與畫面不變」偶發失敗；介面改善前就有（重現 14 次中 7 次），原因未查，可能與「已知陷阱」的 MSAA 不可重現性有關。
- 素材管線已評估不做：共用 `materials.json`、完整 `manifest.json`、城樓拆件 instancing（屋頂加木構只占 70 MB 中約 10 MB）。KTX2、Meshopt 等公開人列計算機時再評估。
- 人列計算機劇照改版第 2 階段（建築）：觀台擴成東方樣式大金字塔（城樓留在頂上）、垛口、紅毯、羽扇。
- 第 3 階段：近景士兵與文士重做（高冠、身形）、依新場景重排構圖、錄 v9。每階段先給使用者看預覽。
- 錄 v9 前：鼓樓鏡（幀 1650）兩縷煙交叉成 X、收尾鏡煙太淡；調色定案後的窄縫閃爍重測。
- GPU 空閒時的效能：劇照第 1 階段（負載下與 v8 交錯比較，中位數最多慢約 2%）、地表大氣光學與原著細節之後的整幀時間。
- `test_hc_interact` 的「前進 3 s」改成依模擬時間判定。
- `test_simulator_ui` 的「觸控搖桿移動」以固定等待時間量位移，負載高時偶發失敗。
- 可清理：`blender/common/nodes.py` 無人呼叫的函式、`export_sky_lut.py:22` 指向已刪 `build_world` 的註解。
- 過時註解：`web/src/scenes/index.js` 選單文字仍寫「觀陣台」；`export_sky_lut.py` 檔頭輸出路徑少了 `common/`。

**已知未解（低優先）**
- maxTextureSize < 8192 時人列計算機陰影 x 軸 texel 對齊錯半格；自由視角距城樓約 440~500 m 順光看時遠平面裁掉陰影。
- 皇帝玄色絲袍褶痕在亮環境光下不明顯；文官長冠形制沒有實物尺寸對照；30 m 斜看地面略有橫向拖影。

## 歷程

### 2027-01-02 更新公開網站
- 依使用者指示推送 `main`（公開 commit `79ebf57`，對應本機 `012a488`）與 `gh-pages`（`d2cf4c9`）。線上版加入 2027-01-01 的模擬器介面與天空改善。
- 驗證：線上 36 個檔案與本機打包結果逐位元組相同；`test_simulator_ui`（`DEPLOY=1`，連線上網址）136 項全過，用的是改了攔截檔名的暫存版測試；專案的測試已於同日改為依 `DEPLOY` 選檔名（部署版 136、開發版 137 項全過）。推送前在本機測打包結果時，「觸控搖桿移動」失敗過 1 次，重跑通過。

### 2027-01-01 素材重建指令與 `build.py` 清理（2027-01-02 併入 `main`）
- 新增 `npm run rebuild:assets -- <ground|human_computer>`（`web/scripts/rebuild_assets.mjs`），取代手動逐步執行 Blender。
- 移除「移除亂紀元電影版」（2026-12-31）當時留下的分鏡、鏡頭、動畫、節點材質與算圖設定，`build.py` 1057 → 551 行；刪除只量算圖速度的 `profile.py`。匯出用的天象數值改為 `export_web.py` 的具名常數。
- 驗證：兩個場景重建後與原素材幾何相同，差異見「重構驗收」；`scene.glb` 另有 4 個網頁不用的內部網格名稱不同。`npm test` 全過，`test_ce_look` 57、`test_ce_live` 45、`test_hc_figures` 75，無失敗。審查發現的「貼圖不齊仍回報成功並覆蓋網頁貼圖」已修正並實測，未再送審。
- 已否決：繼續壓縮 `terrain_maps.bin`。線上版尚未更新。

### 2027-01-01 模擬器介面與天空改善
- 太空視角自動取景（`space_gpu.js` 的 `fit`／`refit`）：週期解用圖鑑軌跡、其他組態試推 6 單位，把三顆太陽放進介面沒遮住的區域；使用者動過鏡頭就不再調整。光暈直徑上限為畫面邊長的 20%，鏡頭距離上限 220（250 時 `freefall44` 後段太陽會全部消失）。標籤互不重疊，也不壓日面。
- 停止、墜毀、地表載入失敗改為畫面上的提示，附重跑、選擇其他軌道或重試；`?view=ground` 失敗時退回太空，錄影模式照舊中止。面板先顯示目前軌道，天體初值收合，暫停鈕移到底部列。
- 重試前要清掉失敗的貼圖（`dropFailedTextures`），且貼圖要在建立 `Player` 之前等完，否則重試後輸入監聽有兩份、轉頭變兩倍快。
- 日落、日出：`live.js` 的 `nightExposure` 由當下的太陽仰角、照度與溫度限制總曝光，消除日落先掉到近全黑再亮回的凹陷（第 414 幀那次的最低平均亮度 1.0 → 27.3）；`dark` 每影片幀最多變 0.14。已否決：只限制 `dark` 的變化率，日落反而更黑。
- `SUN_DISTANCES` 改為 48／72／96 km。更正：先前記為「巨日下緣可能跑到遠山前」，但太陽深度寫在最遠處，實際畫面不會出現，這項只修正幾何擺放。`test_ce_sky` 的兩項 `KNOWN` 以原門檻通過，已移除該機制。
- 驗證：`npm test` 全過；`test_simulator_ui` 137、`test_ce_space` 15、`test_ce_look` 57、`test_ce_live` 45、`test_hc_interact` 85，無失敗。審查提出的 5 項程式問題都已修正，修正後未再送審。限制：取景只保證三顆太陽，遠行星可能在畫面外；未在實體手機測試。線上版尚未更新。

### 2026-12-31 移除 WebGL 執行路徑（第 4 階段）
- 刪除 WebGL 版的 `engine`、`post`、`sky`、`ground`、`materials`、`novel_fx` 與人列計算機的 `accum_gpu.js`；`shaderlib.js` 只留貼圖快取、`chunks.js` 只留地形分塊（WebGPU 版仍在用）。`main.js` 不再分後端，無 WebGPU 時仍顯示原因。`_gpu` 檔名未改。
- 人列計算機改用共用 `renderAccum`：1080p、`--mb 8` 的幀 120、720、1650、2760、3500 與 `accum_gpu.js` 逐位元相同。
- `measure_hc_lod.mjs` 改用 WebGPU 讀回，並還原第 1 幀淡入時為 0 的曝光、關閉景深（原本畫面全黑）。現值：每 2 cm 升高最大 525 px，步行每步最大 231 px。
- 驗證（PASS 數）：`npm test` 全過；`test_simulator_ui` 開發版 75、部署版 74、`test_ce_look` 57、`test_ce_space` 15、`test_ce_live` 39、`test_hc_interact` 85、`test_hc_look` 82、`test_hc_render` 118、`test_hc_figures` 75、`test_hc_layout` 27、`test_hc_shots` 55，無失敗。未重跑 `bench_backend`、`bench_realtime`。

### 2026-12-31 更新公開網站
- 依使用者指示推送 `main` 與 `gh-pages`（公開 commit `521f89f`）。相較 2026-12-30 的版本，線上版改用 WebGPU，並加入物理修正、週期解圖鑑、自由視角與地表瘦身。
- 線上驗證：所有檔案可下載，`test_simulator_ui`（`DEPLOY=1`，連線上網址）74 項全過。

### 2026-12-31 移除亂紀元電影版
- 使用者決定只留三體模擬器與人列計算機。刪除分鏡播放、逐幀資料的太空視角、推演沙盒、`sim/orbits.py` 與 `bench.mjs`；影片 `web_chaotic_era_v2.mp4` 依使用者決定刪除。`?scene=chaotic_era` 回到選單並顯示找不到場景。
- `web/src/scenes/chaotic_era/` 保留給模擬器共用；`build.py` 仍有分鏡與動畫，網頁不使用。地表參數改由進 git 的 `ground_meta.json` 提供。
- 原本借電影版檢查共用程式的測試移到模擬器，固定幀資料在 `web/scripts/fixtures/film_frames.json`。其中兩項未達原標準，列為 `KNOWN`，見「待使用者決定」。
- 驗證：模擬器 6 個、人列計算機 2 個視角改動前後逐像素相同；`npm test`、`test_simulator_ui`（開發版 75、部署版 74）、`test_ce_look` 57、`test_ce_space` 15、`test_ce_live` 39、`test_hc_interact` 86、`test_hc_layout` 28 全過；審查無發現。`test_hc_render` 只跑 bloom 段，`test_hc_look`、`test_hc_figures` 未跑。
- 移除的素材與舊 `scene.glb` 備份在 `~/.local/share/three-bodies-backup/2026-12-31/`。

### 2026-12-31 地表素材瘦身
- 公開版整站 39.87 → 20.20 MB。地面只傳 float32 高度，載入時重建網格：頂點與三角形和舊 `scene.glb` 完全相同，法線最大差 0.006°（`scene.glb.gz` 18.84 MB → 0.16 MB 加高度檔 2.31 MB）。不用 16-bit：一階 2.3 cm。
- 物件名稱不認得或數量不足時拒載並一次列出；先前會靜默套上巨擺塔架的材質。
- 部署版細節圖改為逐通道量化加差分，10.19 → 6.88 MB；16 個視角與 2048 原圖的平均差都比舊部署版小。
- 載入時重建網格約 74 ms、還原細節圖約 38 ms（單次量測）；幀率未量。
- `test_simulator_ui` 先前在觸控裝置載入地表時的逾時，GPU 空閒時完整重跑多次未再出現；推測為 GPU 競爭，未證實。

### 2026-12-31 人列計算機改用原生 WebGPU（第 3 階段）
- `?scene=human_computer` 的錄影與自由視角只用 WebGPU，不支援時顯示原因，不退回 WebGL。士兵數量、LOD、陰影、揚塵、旗幟與後製都保留；瀏覽器測試的檢查項數不少於 WebGL 版。
- Apple M3、無頭 Chrome、1080p，與 WebGL 版五輪交錯，WebGPU／WebGL 中位數比值：幀 120 0.940、720 1.010、1650 1.025、2760 0.923、3000 1.010、3500 0.971、自由視角 0.983。平均差 0.05~1.01／255，平均亮度相差 ≤ 0.1／255。
- 達標靠兩項遠景修正：旗面精篩只在需要時計算；起點在近景窗口內的視線不再逐格走過窗口。
- 剩餘差異：幀 720 的 1.01 主要來自共用 `post_gpu.js` 景深取樣螺旋上下相反（關掉景深為 0.16）；其餘為半影抖動雜訊的 y 方向與 MSAA 取樣點。
- 已否決：遠景盒子的 `frag_depth, greater`（Chrome 159 預設不開放）；以 compute 預算士兵外觀（上限約 0.5 ms）。

### 2026-12-31 亂紀元改用原生 WebGPU（第 2 階段）
- 電影時間軸、太空視角、沙盒與錄影（含運動模糊 `renderAccum`）只用 WebGPU，不支援時顯示原因，不退回 WebGL。已併入 `main`（最後一輪吞吐量量測依使用者要求中止，數字取自前一輪）。
- Apple M3、無頭 Chrome、1080p，與 WebGL 版五輪交錯，14 個視角中位數比值 0.43~0.96（電影地面 0.85~0.96、沙盒地面 0.62、太空 0.43~0.44、運動模糊 0.77~0.80）；平均差 ≤ 0.51／255。影片沒有三日凌空的時刻，以三顆太陽最接近的幀 1407 代替。錄影 870~929 幀（`--mb 8`，含一次切鏡）逐幀 PSNR 43.5~53.0 dB。
- **同一幀的可重現性只在 `?record` 保證**：Apple M3 在 4× MSAA 下會把共用邊的相鄰三角形在同一像素內合併成一次著色，哪些像素被合併每次可能不同（原生 Metal 也能重現），未修時同一幀重算偶爾在物體邊緣不同，錄影中會變成單幀閃動。`engine_gpu.js` 在 `?record` 讓每個 fragment shader 讀一個恆為 0 的 `flat` varying，合併就停用；所有 WebGPU 場景共用。即時模式不啟用（亂紀元每幀慢約 5~12%），所以即時畫面的逐像素比較仍可能間歇不同。
  限制：修法只對 MSAA pass 有效；主場景若改成沒有 MSAA 且材質使用螢幕導數，`flat` 無效，只有 `discard` 有效。實驗紀錄在 `~/.local/state/agent-team/runs/diag-gpu-determinism/`。
- 地面下緣比 WebGL 版亮約 0.8／255：WebGL 版 `bakeContact` 把雪花 `Points` 烘進接觸陰影，WebGPU 版沒有。`ground.js` 是舊檔，不修，第 4 階段移除。
- WebGPU 的坑：scene pass、bloom 與陰影每個 `frameId` 只畫一次，不經動畫迴圈直接呼叫 `composer.render()` 時要先 `renderer.updateFrame()`；`frameId` 從 0 開始且 0 視為已畫過，載入後第一幀也要先呼叫。`normalWorldGeometry` 用反轉置矩陣，非等比縮放的物件與 WebGL 版的 `mat3(modelMatrix)` 不同，風化改用 `axisNormal`。

### 2026-12-31 移除情境預設按鈕，「原著亂紀元」改名「亂紀元」
- 使用者決定：面板只留週期解圖鑑。四組情境的資料保留，開場軌道、`?preset=<id>` 與既有分享連結依賴它們；「雙星＋遠星」「三日凌空」「隨機束縛」在介面上不再有入口。
- **更正**：`chaotic_era` 的初值不是原著設定，是 `sim/simulate.py` 以已知週期解加擾動、依自訂分數搜尋出來的（`--seed 352 143`）。較早的歷程仍寫舊名「原著亂紀元」，指同一組。
- 驗證：併入最新 `main` 後 `npm test` 通過；瀏覽器整合測試 68 項 PASS、0 FAIL，尾段未執行，見「待做」第一項。

### 2026-12-31 三體星維持無質量（已否決：行星有質量）
- 試做過行星質量 = 太陽質量中位數 × 1e-5（與太陽完整互相吸引，能量計入行星，漂移 ≤ 2e-8）。結果：週期解一週期閉合由 ≤ 4e-8 變為 1e-4～3e-3（8 字形 5 週期 3.1e-3），不穩定解提早偏離（護目鏡 6 → 4、F44 4 → 2 個週期）；原著亂紀元的行星不再於 t ≈ 23.7 被甩出，預設簡介失效。
- 使用者決定維持無質量：系統本來就難穩定，加上質量使用體驗更差。分支已捨棄，不再提出。

### 2026-12-31 週期解軌跡圖鑑與新增 5 組（已併入 `main`，`4cfecd4`）
- 使用者要求以懸浮窗展示軌跡供挑選，並從 threebodyorbits.com 選了 5 條：VIII.8.A、II.A.4、HS.60、自由落體 F55、不等質量 R4。
- **更正**「2026-12-30 週期解預設庫」的授權判斷：該站 About 頁載明其計算的資料採 CC BY 4.0，可下載（`https://data.threebodyorbits.com/catalogue.json` 與 `/orbits/<key>.bin`）；「All rights reserved」指網站本身，前端程式碼不可抄用。主站 robots.txt 禁止爬 `/data/orbits/`，大量下載前先知會站方。
- 初始條件為站方重新收斂的雙精度值，逐位照抄；獨立積分 24 組全數閉合。HS.60 推演 40 個週期誤差 ≤ 0.0093；其餘 4 組不穩定，標示可維持 2～4 個週期。
- 改了 `periodic.js` 的初始條件後要在 `web/` 重跑 `node scripts/build_orbit_paths.mjs`，忘記時 `npm test` 會失敗。
- 未做「軌道重播」模式：Simó 編舞解極不穩定，估計 344 條中只有 42 條撐得過一個週期，要收錄需先做重播。
- 已知限制：太空視角拖曳後立刻開窗，鏡頭會因慣性再轉約 1.5 秒；修法是 `simulator/index.js` 傳入 `stage.stopInertia()`。UI 測試在機器高負載時偶有既有項目逾時。

### 2026-12-31 模擬器改用原生 WebGPU（第 1 階段）
- `7488444` 已併入 `main`（agy 移植 `241c9b6`，審查 8 項修正與量測 `9378a43`）。三體模擬器只用 WebGPU，不支援時顯示原因，不退回 WebGL；亂紀元與人列計算機仍用 WebGL。錄影的運動模糊（`renderAccum`）留給第 2 階段。
- Apple M3、無頭 Chrome、1080p，與 WebGL 版五輪交錯，中位數比值 0.46~0.84；九個視角平均差 ≤ 0.71／255。量測中途有桌面程式占用 GPU，受影響的六個視角已重跑。
- 剩餘差異：陰影濾波的逐像素雜訊方向（兩個後端的螢幕 y 軸相反）、MSAA 與 1 px 線的光柵化。地面低頻明暗差來自 WebGL 版 `bakeContact` 把雪花 `Points` 烘進接觸陰影，WebGPU 版沒有這個錯誤，不複製。
- 第 2 階段待辦（亂紀元遷移時處理）：上述 `web/src/scenes/chaotic_era/ground.js` 的 `bakeContact` 只隱藏 Mesh 與 Light，烘焙時也要隱藏 `Points`。
- WebGPU 的坑：貼圖有 mip 時 `LinearFilter` 仍會取用，要關 `generateMipmaps`；跨物件共用的 uniform 要放 `renderGroup`，否則只有第一個物件更新；`CSMShadowNode` 會把 bias 乘上層數。
- 進地表的卡頓（分支 `agent/gpu-warmup`）：原本換場後第一幀才建立約 20 條 pipeline，無快取時停頓約 4.9 s。改在載入期間暖機（`ground_gpu.js` 的 `warmup`）：
  `scenePass.compileAsync` 並行編譯主場景（含平常隱藏的雪、火、蒸氣與視錐外物件），再實際畫一幀補齊陰影與後製（`compileAsync` 不含這兩者），等 GPU 做完才換場；貼圖與地形同時下載。
  Retina 1440×900、限幀、無快取三輪中位數（WebGL／改動前 WebGPU／現在）：等待 14.8／2.4／6.0 s，之後 3 秒最慢幀 0.10／4.88／0.08 s；有快取時等待 2.8／2.0／2.6 s。穩定後 fps 不變。
- 量等待時間不可解除限幀：太空畫面以兩百多 fps 空轉時，本機 50 MB 素材的下載由約 0.5 s 變成 20~135 s，WebGPU 因算得快而更吃虧；先前量到的 21~37 s 等待主要是這個現象。
  下載改放 Worker 沒有改善（57~71 s），已否決。macOS 的 Metal 快取以 App 為單位、不隨瀏覽器 profile 清除，`bench_realtime.mjs` 因此每輪微調著色器常數。

### 2026-12-30 模擬器地表陰影按需更新
- `bf9adb4` 已併入 `main`。模擬器互動地表在暫停且視角與光源不變時重用 4 層 CSM 陰影貼圖，無直射光時略過重繪。首次進入、WebGL 恢復、日出與有光時的移動、轉頭、重設、恢復推演會重繪。錄影仍逐幀更新。
- Apple M3、無頭 Chrome、1080p 本機開發版，五輪交錯量測中位數（ms／幀）：暫停靜止 24.13 → 16.19、夜間無直射光 25.67 → 20.32、暫停移動 24.71 → 24.67、白天推演 24.03 → 24.17。四個情境及恢復推演、日出第一幀的畫面逐像素一致。核心測試、瀏覽器整合、WebGL 恢復與錄影檢查均通過。審查記錄見 `~/.local/state/agent-team/runs/review-shadow-agy/result.md`。
依日期記錄決策與各輪結果。被推翻的項目標明由哪一條取代；影片與預覽若不在「renders/ 現有成品」中即已刪除。

### 2026-12-26 軌道、Blender 版亂紀元、改走網頁
- **初始條件**：否決完全隨機（600 組全數淘汰：~90% 太陽近乎相撞、~98% 行星在 t ≈ 4 內被甩出）。採用使用者建議：以週期解（figure-eight、moth I）為基底加擾動
  ε ∈ [1e-3, 0.2]；第一階段依 ε 等距挑太陽系統（依安全距離挑會全是無戲的小 ε）。
- **搜尋結果**：1800 組行星軌道僅 11 組通過硬性條件。選用 figure8、ε = 0.0044、sun 352、planet 143：恆紀元 t ∈ [0, 12]，之後易手 10 次，能量漂移 8e-10。
  缺點：太陽全程維持 8 字形，最小間距 0.69，幾何上不可能三日凌空。
- **地面視角時間窗**：30 單位含的太陽日太多，太陽每幀只動 1~2° 時只能取一段；選 t ∈ [9, 19]（t ≈ 12 被掠過甩出 → 13~16 冰封 → 18.2 巨日 17.6° 升起）。
  照度與溫度基準取片中恆紀元段（恆紀元軌道外漂且偏心，用全段平均會把開頭判成嚴寒）。
  自轉 1.3 × 公轉 → 2026-12-29 改為 1.72。
- **鏡頭**：跟拍太陽跟不上（~48°/s），改為每 150 幀固定機位、轉角 > 60° 硬切 → 2026-12-30 改為 6 個長鏡。
- **場景與真實感**：階梯金字塔（750 m 遠、140 m 高）與三座巨擺（380 m 遠、120 m 高）；多重散射天空、半補償曝光（EV [-2.5, +3]）、Mist 後製空氣透視（L = 4 km）、動態模糊；
  Poly Haven 掃描材質；碎石為 6 種「雜訊球 × 14 刀平面切削 × 不等比拉伸」。依內容輪替的分鏡與手持晃動 → 2026-12-30 移除。沙地地形 → 2026-12-29 由 `terrain.py` 取代。
- 否決 EEVEE 體積大氣：anisotropy 0.6 時背光方向出現大暗盤，0 時天空泛青綠。
- **EEVEE 品質與效能**（1080p，對 64 samples＋最高陰影的參考圖）：

  | 設定 | s/幀 | PSNR | 結論 |
  |---|---|---|---|
  | 陰影 0.5、16 samples（初版） | 1.8 | 30~44 dB | 巨日低角度岩石長影消失，被下一列取代 |
  | 陰影 1.0 + 2 rays/12 steps | 2.3 | 58~59 dB | 採用 |
  | samples 8 / 32 | 1.4 / 2.6 | 與 16 差 ≤ 0.1 dB | 16 即可 |
  | 陰影 0.25、steps 3 | 不變 | -2~-5 dB | 不省時間 |
  | 只讓最亮太陽投影、關 compositor、關碎石 | 不變 | — | 不是成本來源 |
  | 碎石全 subdiv 4 | +30~48% | — | 只在 60 m 內使用 |
  | raytracing | +25% | ~0 | 不採用 |

  量測雜訊約 ±20~30%；初版「越算越慢」是誤判（第 900 幀後內容本身較重）。
- **改走 Blender → three.js**（使用者決定）：Blender 負責場景、材質與天空，動畫在網頁播放並由網頁逐幀錄製；目標 1080p ≥ 30 fps。
  - 材質不經 glTF，在 three.js 依物件名重建；天空用 40 個仰角的全景查表。
  - 陰影 CSM 4 層，只讓最亮太陽投影（與三顆都投影差 0.1 dB）。
  - 色調：three.js 與 Blender 的 AgX 不同，曝光 -0.35 EV、飽和度 ×1.15 對齊 Blender v4（平均亮度差 f103 1%、f915 6%）。
  - 效能 35 → 26 ms：地形切 24 方位 × 6 環、岩塊依 150 m 格切塊、投影者限距離、PMREM 互動模式每 3 幀更新。

### 2026-12-27 亂紀元網頁版、人列計算機第一至三輪
- **亂紀元**：Blender 版 v4 與網頁版 `web_pov.mp4`（全片平均亮度 75.5 vs 75.1）。使用者覺得夜晚太黑：暗夜額外 +1.5 EV 與強度 0.02 的冷色補光，第一夜峰值平均亮度 ~4 → 33
  → 強度後來調為 +1.9 EV 與 0.06。暗夜程度乘上剩餘太陽照度（只看 night 會拉亮黃昏；看曝光是否到上限則日落後約 20 幀近乎全黑）。
- **場景二選定人列計算機**（使用者）：互動做專屬的，不公開發布 → 2026-12-30 改為三體模擬器對外公開，人列計算機仍在本機使用。
- **第一輪**：每 290 × 290 人一個模組，2916 萬人 → 2026-12-30 電路板版圖減為 2395 萬。觀看處為觀陣台 → 第二輪改城樓。
  電路 8 位元加法器最壞 238 τ。效能 18.3~28.2 ms。獨立審查 8 項已修並有回歸測試（4c50010、a201dfc）。
- **原著對照**（第十八章，研究員整理；引文未逐句確認）：一致的有白旗 0、黑旗 1、三人一閘、非門 2 人、三千萬人。原著另寫：方陣邊長 6 km；觀看處是東方樣式大金字塔頂；
  計算機名「秦一號」、作業系統「秦 1.0」；CPU 在中心、內存在外圍（多色旗）、總線為輕騎兵通道、硬碟是最遠一邊的三百萬文士、顯示陣列最靠近金字塔（綠色大旗進度條、紅色警報）；
  時段黎明至日出。未寫士兵間距與甲冑顏色。
- **第二輪**（使用者：貼圖太簡陋、城樓要精緻且有秦始皇與隨從、處理器部件都要出現）：使用者指定保留城樓、不改金字塔 → 2026-12-29 改為分階段把觀台擴成金字塔，城樓留在頂上。
  - `components.js` 為部件配置唯一來源（deb4c81）；三層夯土高台與重檐廡殿；騎兵與鼓樓時鐘；WebGL 標籤。部件巡覽由 1300 m 改 650 m 高（空氣透視讓部件分不出來）。
  - 效能（148093f）：格網參數改編譯期常數、碰不到的格子整格跳過、陰影依射線高度剔除，11.0~27.8 ms。
  - 審查六項與複審兩項已修（c7aa628、7c1cf5d），包括騎兵停啟瞬移、鼓樓碰撞與階梯。影片 v2（115 s）。
- **第三輪**（寫實度，至 12-28）：
  - 天空改用照片 `sunflowers_puresky`（同一張產生穹頂、霾色 cube 與環境光）；引擎 LUT 每列 2.8° 是地平線橫帶的根因。`horizon.js` 遠景、多尺度地面、近景草石。
  - 最重要的既有錯誤：陰影相機 snap 先覆寫 center 再讀，城樓與近景從來沒有陰影，修後首次有陰影。跨載入不確定的根因是 material.id 順序。
  - 遠方方陣偏白的根因：體積 LOD 比逐人模式亮 30~45%，修後差約 5%。
  - 效能（3bfd718）：遠景盒畫正面並用保守深度（EXT_conservative_depth），被城樓擋住的像素在 DDA 前剔除；減少 MSAA resolve；近景逐人剔除。10.5~30.1 ms。
    取代第二輪「寫 gl_FragDepth 使 early-z 失效、需開 stencil」的評估。
  - 陰影貼圖 8192 × 4096、±80 × ±40 m，`fitShadow` 移到蓋住可見的城樓與鼓樓（366183c），全片缺影像素 32564 → 2565。
  - 確定性：幀 330、1850 兩次渲染逐位元組相同；600、720 地平線處有 1~3 個像素在兩值間跳（≤ 11/255）。
  - 加法器鏡頭左半在城樓影中：使用者決定保留。影片 v4、v5。

### 2026-12-28 人列計算機第四輪、運鏡重寫
- **旗色**：先全部改黑白（99d5147）→ 核對原著摘錄後，依使用者決定還原內存多色旗、顯示陣列綠色進度條與紅色警報（b894032）
  → 顯示陣列的亮綠在 2026-12-29 v8 改為黑對米白。先前「內存多色旗查無出處」的說法是錯的。
- **材質**：建築用 CC0 掃描貼圖與 `weathering.js` 世界座標風化（87a02d4）；人物與馬用 object-space triplanar 6 層貼圖（c882f6a）；旗面維持素面。
  審查五項已修（343c40d）：人物貼圖效能、文官笏的金屬度、柱腳髒污、屋瓦 UV、貼圖錨點檢查。影片 v6（115 s）。
- **運鏡從零重寫**（使用者）：17 鏡、122 s，依原著加入鎖死與熱啟動（47ed9ac、88688d4）；審查 6 項已修，新增 `test_hc_shots`。
- **素材**：使用者決定只用免登入素材、有現成就用現成。找不到現成的寫實秦始皇與秦代文官，改以 MPFB2 人體＋自建服飾冠冕；建築構件自建。
- **下一個場景先不選**（使用者）：先把現有場景打磨好。

### 2026-12-29 人列計算機打磨、電影感、v7、v8
- **建築**（769f7f6）：版築夯土（每版 0.9 × 3 m）、磚砌台基與散水、逐級石踏步、斗栱椽子鴟尾、殿內陳設；鼓樓用同一套構件。
- **人物**（5eae384）：MPFB2 寫實人體與秦漢服飾，取代 SDF 人物。否決：大圓袖筒布料模擬（會塌、滑落）；傳令兵薄殼分開減面（碎裂）、體素重建（丟薄殼）。
- **整體審查**：9 項（鼓樓斗栱穿出屋頂、南面石階走不上去、侍從破面等）與複審 4 項全修（3672f57、1318a29、4e22738），檢查在 `test_hc_figures`、`test_hc_interact`、`test_hc_render earthfar`。
  platform.glb 約 70 MB、729k 三角形。
- **遠景瑕疵**（76fc44e）：650 m 同心圓與地平線彩色雜訊帶，根因與修法見「已知陷阱」；審查另抓到低機位過曝與交界跳變，已修，測試為 `test_hc_render moire`。
- **電影感升級**：曾依使用者要求改用 Blender Cycles（107~300 s/幀，全片 8 天以上；霧太濃、紅色發褐）→ 使用者看過後決定回到網頁版，以 Blender 預覽為畫面目標
  （參考程式保留在分支 `agent/hc-blender-look`）。網頁版加入黃昏斜光、沙塵霧、鼓樓燈火、錄影景深與運動模糊、降飽和、軍陣微擾、騎兵揚塵、極簡標註（9ed800d、e616df7）。
- **v7**：122 s、record 運動模糊 8 子幀。
- **v8**（ff0078b）：呼吸式運鏡、騎兵貼地 24 mm、高台三鏡 85 mm；顯示陣列改玄黑對米白、警報暗朱；標註改 1:1 貼圖而銳利；文士與士兵個體差異。使用者：「差不多了」。
- **電視劇劇照**（使用者提供 13 張）：構圖、佈景與貼圖參考劇照，敘述維持小說，因此不採用燈球與夜間大殿，金字塔是觀看處而不放在中央 CPU。分三階段。

### 2026-12-29~30 亂紀元打磨
- **物理稽核與外觀**（d337e0a）：星空改慣性座標隨自轉、太陽依遠近分層、每幀時間寫進 timeline 等 7 項；外觀 9 項。
  使用者決定：恆紀元只調自轉（1.72：結霜 137 → 6 幀、主星日出 2 → 3 次），不重搜軌道；飛星遠時只畫亮核；夜間星速下限 Ω（2.60°/幀）；星星依總照度淡出；不做三日凌空；尺度與太陽顏色維持。
- **地形重做**（3fbe94b、40c94f4）：使用者：「貼圖太糟了」，參考劇照地形的整體特徵。看過後：「新版非常棒，維持現在的藍天，但太陽很近應該不會是藍天」→ 巨日天空（c47af74）。
- **運鏡重做**（bdcb41d）：使用者：不要一直轉視角、維持約 14 mm 超廣角。18 個 5 s 鏡頭 → 6 個長鏡；night 改為各太陽照度封頂後乘暮光權重，暗夜曝光做 ±4 幀平均
  （單幀最大跳變 2.0 → 0.2 EV）。影片 v2，使用者：「好非常多，我很滿意」。
- **太空視角**（d4d7929、117cf12）：地面與太空切換，共用時間軸。
- **推演沙盒**（d53c1e4、759d66e）：使用者要求輸入座標、質量、溫度、速度後即時推演，並採用其專案的邊界收束。
- **地面即時模式**（0770c33、ea3ba3a、5680079）：使用者決定兩視角同速、以地面為準，不加自轉週期與緯度輸入。初版鏡頭追隨太陽 → 改為固定機位、間隔至少 6 s 的硬切。
  「目前時刻」的假設溫度（5400／3900／8000 K）使太陽 A、B 只有影片光度的 0.28、0.08 倍，巨日較暗：使用者決定維持。
- **大氣光學**（aaa1c8c）：依第一部原著細節，維持寫實太陽、不做極光。1080p 交錯量測成本 f872 +0.06 ms、f1882 +0.48 ms、f2597 +0.51 ms。
  沙盒的地面視角改用即時太陽顏色（6163350）。
- **原著細節**（42e2378、2350a6b）：依第一部原著補齊 C1（三座巨擺同步）、C2（嚴寒三階段降雪）、C4（恆紀元篝火）、C6（乾倉）、C7（溫控湖泊與蒸氣雲；1.6 m 眼高下湖面多在中景脊後，以蒸氣雲與高視角呈現）、C8（麻繩索、金字塔基座洞門火炬與開放式青銅觀星台）、C9（枯樹與脫水人皮卷）。1080p 交錯量測成本 f70 −0.66 ms、f1882 +0.22 ms、f2490 −0.09 ms。

### 2026-12-30 模擬器物理優化第一批：行星端與畫面（sim-sky）
依稽核 `audit-sim-planet`、`audit-sim-render` 修正，讓地表、太空、儀表板對同一時刻說同一件事。電影版畫面不變。
- **紀元**：分類只在 `telemetry.js` 的 `classify()`，三處共用；地面只差「巨日須露出地平線」（`groundEra()`）。新增「巨日」與「太陽相撞」；酷熱只看全球平均溫度 ≥ 100 °C。
  恆紀元另要求行星對主星的兩體能量 < 0（之後加入環繞整個系統的情形與飛星的溫度條件，見「週期解預設庫」）。宜居區間 −20~60 °C 的遲滯為 5 K（回到 −15~55 °C 才再算恆紀元）：再放寬會讓 8 字形解的恆紀元佔比由 71% 降到 62%（10 K）、48%（15 K），
  而它的溫度本來就在 35~83 °C 間隨公轉起伏，不是門檻抖動。
- **溫度與照度的名稱**：儀表板與太空為「全球平均」與軌道處照度，地面為「當地」溫度與「地面受照」（地平面實際收到的，夜裡為 0）；兩種照度單位相同（恆紀元軌道處 = 1）。
- **日食**：被遮的太陽依未遮圓盤比例減少照度、平行光與加熱（`live.js` 的 `sunVisibility()`）。`LiveSky` 的 `eclipse` 預設關閉，只有模擬器開啟；起始溫度不計日食。
- **星空**：`ground.setSpin()` 使用模擬器觀測者的自轉與緯度。**飛星**：模擬器的 state 帶真實距離 `dist`（`LiveSky` 的 `trueDist`，預設關閉）；影片與電影版沙盒沒有此欄位，由視半徑反推；遮擋順序也改看距離。
  真實視半徑 > 5° 的太陽是巨日，不縮小也不算飛星（質量約 6.3 以上時，縮小起點延到視半徑降為 5° 的距離）。
- **太空**：太陽亮度只由溫度決定（`surfaceGain()`，表面亮度 ∝ T⁴，取冪次壓縮並補償顏色本身的亮度；1000~40000 K 的日面在螢幕上為 154~244，逐級可辨。增益再高會因 tone mapping 飽和而分不出來）；電影版與其沙盒沿用行星處照度。畫面標示「太陽與行星為放大顯示」。
- **結束狀態**：墜毀後儀表板保留墜毀前的值且停止累積歷史；`sim.collision` 出現時推演停止並顯示「太陽 X 與太陽 Y 相撞，推演停止」，與數值發散的文字分開。

### 2026-12-30 公開發布
- 使用者決定公開三體模擬器：刪除舊的同名 GitHub repo（先完整備份）、新 repo 設公開、MIT 授權、commit email 改用 noreply（只在發布複本中改寫）、部署版只含模擬器、人列計算機原始碼一併公開。
- 發布前稽核：追蹤檔、git 歷史與部署版無金鑰、本機路徑與 email；部署版素材皆 CC0（Poly Haven 原檔 md5 核對）或自產；附 three.js、three-mesh-bvh 的 MIT 聲明；電視劇劇照不在 git 與部署版。
- 線上驗證：`DEPLOY=1 HC_URL=https://latteine1217.github.io/three-bodies node scripts/test_simulator_ui.mjs` 15/15 PASS，0 主控台錯誤；切到地表載入成功。

### 2026-12-30 獨立三體模擬器（已併入 `main`）
- 使用者決定暫不重錄影片，保留選單架構並將專案改建為可公開部署的「三體模擬器」（Phase 1 → 2 → 4）。
- **Phase 1**：將 `chaotic_era` 地表與太空舞台抽成共用模組（`ground.js`、`space.js` 的 `createSpaceStage`）；`shell.js` 支援非同步 `view.prepare` 與延遲掛載 `player`。新增置頂入口 `simulator`，啟動直接進入即時推演太空視角，切地表才按需載入並顯示進度條。
- **Phase 2**：`presets.js` 內建 7 組預設（原著亂紀元、8 字形解、Moth I、Butterfly I、雙星＋遠星、三日凌空、隨機束縛）、行星自轉倍率與觀測緯度、URL `#cfg=` 分享與 JSON 匯出入；`telemetry.js`＋`dashboard.js` 提供即時紀元時間帶、溫度／太陽距離 Canvas2D 折線圖、最長恆紀元／主星易手統計與事件日誌。
- **Phase 4**：`build_deploy.mjs`（`npm run build:deploy`）以 1024px JPEG q80 貼圖＋1024² `terrain_maps_1k.bin.gz`＋`scene.glb.gz` 產出 `web/dist-deploy/`（323 MB → 41.26 MB，最大單檔 18.84 MB < Cloudflare Pages 25 MB 上限）；`ground.js` 依前兩位元組 gzip magic（`0x1f 0x8b`）自動相容有無 `Content-Encoding: gzip` 的靜態主機；補齊行動端窄螢幕收合與單行底部列。
- **驗證**：`npm test` 6 套全過、`test_ce_sandbox.mjs` 全過（md5 不變）、`test_simulator_ui.mjs` 於 dev server 與 `vite preview --outDir dist-deploy` 兩環境皆 14/14 PASS、0 console errors。

### 2026-12-30 週期解預設庫
- 使用者要求放上已知的穩態解。數值取自 Ricky Reusser 的資料集（MIT）並逐一對照 arXiv 論文；不從 threebodyorbits.com 取資料（授權互相矛盾）。Broucke 1975 未取得原文，只核對資料集。
- 同一條軌道優先用 Li & Liao 的 10 位小數：Šuvakov 圖庫的 6 位小數只能閉合到 1e-5～1e-4。Butterfly II 與 Yarn 沒有更精確的來源，容許 1e-3。
- Broucke 的初始條件準到約 1e-7，但資料集的週期差 1e-5～1e-3，照原週期積分回歸誤差約 1e-3；改用重新擬合的週期，原值留在 `T0`。
- 未收錄：Butterfly IV（最近距離小於 1e-4）、Yin-Yang II（最近距離 2e-4，雙精度回歸誤差 8e-6）、Hénon 族（只在旋轉座標中閉合）。
- 行星：太陽彼此較遠的解繞其中一顆太陽，其餘繞整個系統（半徑 2.5～7，光源溫度調高到照度約 1）；都能活過 3 個週期（`nbody.js` 與獨立積分皆檢查）。更久之後，不穩定解的太陽會離開週期軌道，行星的結局不再有保證。
- 三組舊預設（8 字形、Moth I、Butterfly I）保留 id，初始條件換成上述 10 位小數，取代下一節的舊值。以 `nbody.js` 推演一個週期的閉合誤差：18 組 ≤ 4e-8，Yarn 1.1e-5（受限於來源的 6 位小數）；門檻一律 1e-4。
- 紀元分類隨之調整（`telemetry.js`）：舊規則下，繞整個系統的 12 組有 53~98% 的時間標成「飛星」，全球平均溫度中位數卻是 1~21 °C，因為恆紀元只認單一主星的束縛，飛星只看距離。
  現在行星在三顆太陽之外、相對整個系統的能量為負且溫度宜居（同一套遲滯）時算「恆紀元・環繞三日」（在主星勢力範圍內的不算，否則兩種恆紀元標籤會來回跳）；飛星另需全球平均 ≤ −20 °C。這 12 組的恆紀元佔比由 2~39% 升為 50~100%。
  （後續修正見「2026-12-30 週期解庫審查修正」。）

### 2026-12-30 週期解庫審查修正
- **數值失效**：原本收錄的自由落體 F27 在 2.91 個週期交會到 7e-5，能量漂移一步跳到 59 倍，之後仍繼續播放。現在點質量模式的漂移超過 1e-4 就停止推演，顯示「近距離交會超出數值精度，推演停止」。
  門檻依據：19 組各推演 40 個週期，維持軌道時漂移 ≤ 2e-7，偏離後未失效的最大 1.4e-5，失效時一步跳到 7e-4 以上。
- **F27 換成 F44**：以 `nbody.js` 篩過 Li & Liao 2019 的全部 234 組，F44 (1, 0.8, 0.4) 與另一組 F1 (0.6, 0.8, 1) 同為維持最久（4 個週期），而最近距離較大（4e-3 對 5e-4），離數值極限較遠，數值與論文 Table A3、Reusser 資料集一致。論文沒有列穩定性，其餘多數 2～3 個週期就偏離。
- **不穩定解的標示**：`periodic.js` 的 `holds` 是太陽位置誤差仍 ≤ 0.1 的最後一個週期，面板顯示「約 N 個週期後偏離」：Butterfly I 37、Moth III 31、護目鏡 6、Yarn 6、陰陽 24、不等質量 A2 9、B1 18、F44 4。其餘 11 組 40 個週期內不偏離，不標示。偏離是物理上的不穩定，不停止推演。
- **環繞三日**：環繞條件要連續成立滿 `HOLD`（計時由 0 起算）才採用，原本只看瞬間，原著亂紀元、三日凌空與隨機預設會誤判。開局就在三顆太陽外圍的行星，未滿 `HOLD` 前是一般亂紀元。
  12 組的恆紀元佔比因此少約 2～5 個百分點（現為 48~98%）。隨機預設 500 組各 30 單位，誤判由 66 組降為 9 組（每段 ≤ 0.6 單位）。
- **授權**：Observable API 的筆記本資料載明 `license: mit`、`Copyright 2025 Ricky Reusser`（2026-12-30 查證，版本 437），維持 MIT 聲明。

### 2026-12-30 模擬器軌道改為純牛頓點質量（物理優化第一批，sim-orbit）
- `nbody.js` 的軟化預設改 0，太陽相碰即停止推演（`sim.collision`），取代軟化 0.005 與「重疊直接穿過」。基準步長 1e-4，依接觸距離的自由落體時間等分。
- 週期解（8 字形、Moth I、Butterfly I）改為點質量示範（`collide: false`、不收束），以近似時間可逆的自適應步長計算：8 字形 5 週期閉合 7e-10、Moth I 1 週期 3e-6、Butterfly I 1 週期 2e-7（原為 1e-4、3e-2、0.4）。
  未採用 TTL／對數 Hamiltonian：行星無質量，時間變換函數要另外納入，且輸出要落在固定時刻；本法只需重選步長。Butterfly I 本身不穩定，約 15 週期後偏離。
- 分享連結與 JSON 改存完整 double，舊的 5 位小數連結仍可解。`collide` 是可省略的欄位（判定碰撞時不輸出），沒有此欄位時由預設名稱還原；面板以「點質量（忽略碰撞）」勾選切換。
- 相撞後：模擬器與沙盒都停住（沙盒顯示是哪兩顆），動態桌布立即換下一組。
- 「雙星＋遠星」總動量歸零、行星半長軸 0.34 → 0.25：40 單位內不墜毀，全程恆紀元（原在 t = 7.7 墜毀）。`ejected()` 加上「不受任何一顆太陽束縛」，且只在該太陽的勢力範圍內（與最近鄰太陽間距的一半）才算束縛；不限距離時飛遠的行星會反覆翻轉。
- 輸入質量下限 0.001：更小的太陽接觸距離短於最小步長的位移，會互相穿過而判定不到相撞。

### 2026-12-30 模擬器地表改為自由視角
- 使用者決定模擬器地表直接用自由視角，移除自動鏡頭與 C 鍵（`shell.js` 的 `freeOnly`）；亂紀元沙盒仍保留「對準太陽」。`AutoAim` 在模擬器只用來決定第一次的朝向。
- 移動改為有加減速、下坡貼地、跨階與落地的眼高緩衝，三個場景共用。觸控（左下搖桿、拖曳轉頭、跳躍鈕）由場景以 `player.enableTouch()` 啟用，只有模擬器使用。轉頭不加平滑：延遲會讓人暈。
- 朝 24 個方向以 60 fps 各走 15 s，鏡頭每幀垂直速度變化的 p99：步行 2.35 → 1.04 cm、奔跑 7.62 → 4.42 cm。眼高偏移限制在 ±0.3 m 內（奔跑上下大階梯實測 −0.26~+0.25 m）；不設限時更平滑，但上樓眼睛會降到腳上 1.05 m。

### 2026-12-30 公開發布準備
- 使用者決定把專案放上 GitHub，並以 GitHub Pages 公開三體模擬器（https://latteine1217.github.io/three-bodies/）。README 改為公開介紹，選單頁與模擬器參數面板加上非官方聲明。
- 部署版在子路徑 `/three-bodies/`、伺服器不加 `Content-Encoding` 的條件下實測可用（靠 `ground.js` 的 gzip magic 判斷）。
- 使用者決定：線上版只有模擬器，首頁直接進入、不顯示選單，移除亂紀元電影版（取代 Phase 4 的「模擬器＋亂紀元」打包）；人列計算機原始碼一起公開；保留完整 git 歷史；
  程式碼採 MIT（`LICENSE`），素材為 CC0，《三體》的名稱與設定不在授權範圍。
- `vite.config.js` 的 `__WITH_*__` 在編譯期移除部署版不含的場景，連同其 JS；電影版專用的 `timeline.json`、`orbits.*` 不輸出。部署版 40.84 → 39.12 MB。

### 2026-12-30 動態桌布
- 使用者決定用現成的 Plash 顯示網頁，不做自製 macOS app。已否決：自製 app（能運作但未完成，原始碼備份在 `~/.local/state/agent-team/runs/live-wallpaper-app-backup`）、
  循環影片（要替換 Apple 空拍影片，非官方做法，且混亂軌道不能無縫循環）。
- 產物是單一 HTML，JS 內嵌：WKWebView 以 `file://` 開啟時，外部 ES module 會被 CORS 擋下。WKWebView 重載 `file://` 頁面會清空 `window.name`，重試次數因此存在 `history.state`。
- WKWebView 實測 29.7 fps；CPU（單核心 = 100%）WebContent 13.2%、GPU 程序 11.9%，被完全遮住時約 0%（審查修正前各量一次，非 Plash）。

### 2026-12-30 動態桌布改為原生 app
- 取代上一節的網頁桌布（程式已移除）。使用者試用 Plash 後認為不好用：操作麻煩，且不覆蓋選單列後方。星球質感加星雲的版本（分支 `agent/wp-look`，未併入）也被否決。
- 使用者定案：簡潔粒子風（參考 threebodyorbits.com）、預設「餘燼」、其餘 5 組配色放選單；軌道隨機，爆掉就換新的隨機一組；計算量與記憶體降到最低。
- 改用 Swift 與 Metal，`wallpaper/build.sh` 建置、`wallpaper/test.sh` 測試。CPU 花在系統每秒送出 60 張畫布，不在模擬（模擬 1 小時約 0.36 秒 CPU）；記憶體主要是兩張畫布 44 MB 與 GPU 驅動緩衝約 49 MB。
  試過無效：自備 IOSurface、Metal 4；半解析度可到 76 MB 但會變糊；30 fps 為 3.9%。

### 2026-12-30 人列計算機劇照第 1 階段
- 回歸檢查（2026-12-30，hc-regress）：人列計算機 4 支瀏覽器測試全過（figures 75、interact 82、look 82、render 118）。先前 interact 的 3 項 FAIL 是測試途中主 repo 合併觸發 Vite 重新載入，測試改為偵測重新載入即 ABORT；render bloom 前提改用亂紀元幀 2500（幀 900 在新運鏡下已無巨日）；`lod` phi 0° 在劇照版配色後為 5.1%（原 17.9%，取代「下一步」中的待修項）。人列計算機頁面不顯示太空切換鈕與沙盒按鈕。
- 橘褐塵天與細煙、電路板式版圖（`components.js` 的 `moduleLayout`／`buildOccupancy`，遠景、近景、陰影、碰撞共用一份佔位表）、深色漆甲與文士深衣（56b50ed）。
  步兵 27,044,307 → 23,950,338（−11.44%）。沒有錄新影片。
