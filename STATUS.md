# STATUS

## 目標
把《三體》的場景在 Blender 重建（寫實材質與光影），再用 three.js 復原成可互動的網頁場景（使用者 2026-12-27 定調；
僅本機使用，不公開發布）。每個場景一個垂直切片：Blender 建模 → 匯出 → 網頁互動（專屬互動）→ 網頁錄影。
- 場景一：三體遊戲・亂紀元（已完成）：站在三體星地表看天空，太陽不規則升落、巨日灼燒、飛星冰封。
- 場景二：三體遊戲・人列計算機（第二輪進行中）：秦始皇的三千萬大軍組成計算機，士兵舉旗運算。

## 結構
- `blender/common/`：共用工具（`paths`、`nodes`＝NodeKit 材質節點、`geometry`＝公尺方塊與 UV、`web`＝座標轉換、
  GN 實例匯出、貼圖複製）。`blender/scenes/<id>/`：各場景的 build / export。`blender/tools/`：天空查表等。
- `web/src/engine/`：renderer、天空、CSM 以外的共用元件（後製、第一人稱、分塊、shaderlib、播放介面）。
  `web/src/scenes/<id>/index.js` 匯出 `setup(engine)`，回傳 `{ title, frames, fps, update, hud, player, composer, onResize, debug }`；
  於 `web/src/scenes/index.js` 登記。素材：`web/public/common/`（天空查表、貼圖）、`web/public/scenes/<id>/`。

## 流程
1. `uv run python sim/simulate.py [--seed 352 143]` → `data/frames.npz`（俯瞰逐幀）、`data/frames_dense.npz`（dt=1e-4 密集軌跡）
2. `uv run python sim/sky.py` → `data/frames_sky.npz`（地面視角逐幀：太陽方位、視半徑、照度、地表溫度）
3. 亂紀元：`blender --background --factory-startup --python blender/scenes/chaotic_era/build.py -- --preview 697 --percent 50`；
   `--animation` → `renders/pov_frames/`，ffmpeg 合成 `renders/draft_pov.mp4`
4. 俯瞰（副產品）：`blender/scenes/orbit_overview/build.py`，同樣參數 → `renders/draft_figure8.mp4`
5. 互動網頁（three.js，`web/`）：
   - 匯出（場景改了才需重跑）：`blender --background renders/pov_frames.blend --python blender/scenes/chaotic_era/export_web.py`
     → `web/public/scenes/chaotic_era/`（scene.glb、rocks.glb＋rocks.bin、terrain_maps.bin、timeline.json）與 `web/public/common/textures/`；
     `blender --background --factory-startup --python blender/tools/export_sky_lut.py` → `web/public/common/sky_lut.*`
   - 貼圖：Poly Haven CC0 2k（diff / nor_gl / rough）放在 `assets/textures/<id>/`：sandy_gravel_02、dry_ground_01、
     worn_rock_natural_01、sandstone_blocks_05、rock_face、
     rock_boulder_cracked（龜裂地殼）、cliff_side（層理岩壁）、rock_face_03（岩塊）；人列計算機另用 dirt、excavated_soil_wall、dark_wood、
     clay_roof_tiles_02、concrete_layers（夯土）、brick_wall_08、pavement_01、grey_roof_tiles_02、oak_wood_planks、
     aerial_grass_rock、brown_mud_dry（不進 git）。
   - 開發：`cd web && npx -y pnpm@9 install && npx vite` → http://localhost:5173（場景選單；?scene=<id> 直接進入）
     （P 播放、C 切自由視角、[ ] 變速）。不可直接開 index.html（file:// 無法載入模組）。
   - 錄影：`node scripts/shoot.mjs --scene chaotic_era --range 1 2700 --mb 8 --out ../renders/web_frames`，再 ffmpeg 合成
     （磁碟小：依鏡頭分段錄，每段壓成 mp4 後刪 PNG，最後 concat；RGB → yuv420p 指定 bt709）
   - 測試：`node scripts/walk_test.mjs DIR [scene]`（自由視角走/跑/跳）、`node scripts/bench.mjs [W H 幀]`（交錯 A/B 剖析）
   - 重構驗收：網頁算圖與 Blender 匯出都是確定性的（同輸入逐像素／逐位元組相同），重構後以 PSNR = inf 與 cmp 驗證。
6. 人列計算機：
   - 建模：`blender --background --factory-startup --python blender/scenes/human_computer/build.py -- --preview`
     → `renders/human_computer.blend` 與預覽圖；匯出：`blender --background renders/human_computer.blend --python
     blender/scenes/human_computer/export_web.py` → `web/public/scenes/human_computer/`（soldier.glb、platform.glb、meta.json）；
     騎兵與鼓樓另由 `blender --background --factory-startup --python blender/scenes/human_computer/extras.py` → cavalry.glb、clock.glb。
     城樓在 `tower.py`（build.py 匯入）；城樓上的人物、傳令兵與旗手在 `figures.py`，讀 `assets/models/hc_figures/*.npz`
     （不進 git）。人物快取由 `figures_gen.py` 產生（人物或服飾改了才需重跑，約 10 分鐘）：
     `BLENDER_USER_RESOURCES=assets/models/mpfb2/blender_user blender --background --python
     blender/scenes/human_computer/figures_gen.py -- [--only emperor,guard0] [--preview DIR]`（不可加 --factory-startup：
     要載入 MPFB2 擴充；MPFB2 v2.0.18 解壓安裝在 `assets/models/mpfb2/`，資產 CC0）。
     人物為 MPFB2 寫實人體＋game_engine 骨架擺姿勢（解析式兩骨 IK），服飾：下裳與寬袖以 Blender 布料模擬垂墜（袖子截面為
     上緣固定在手臂的水滴形；大圓袖筒模擬會塌、滑落，已否決），上衣與甲衣為人體外推的殼，甲片貼在甲衣殼上；
     傳令兵（每人 ~1k 三角形）為整個人體依部位外推後減面（薄殼分開減面會碎、體素重建會丟薄殼，皆已否決）。
   - 測試（`web/`）：`npm test`（電路：8 位元加法器全部 131072 組輸入、轉態、示範門、確定性）；
     `node scripts/test_hc_interact.mjs`（需 dev server：面板下令、準星點兵、行走碰撞與上大階梯、主控台無錯誤）；
     `node scripts/test_hc_shots.mjs`（不需 dev server：鏡頭表各鏡的速度曲線符合宣告的 ease）；
     `node scripts/bench_hc.mjs`（1080p 交錯剖析）。
   - 錄影：`node scripts/shoot.mjs --scene human_computer --range 1 3660 --out ../renders/web_hc_frames`（122 s），ffmpeg 合成
     `renders/web_human_computer.mp4`。
   - 分鏡（`web/src/scenes/human_computer/shots.js`：事件時間 SCRIPT、鏡頭 SHOTS；index.js 只接線）：17 個鏡頭、五幕，
     依原著第十八章：一、黎明待命（巨毯空拍→城樓仰拍→秦始皇近景→越肩看全陣，0~27 s）；二、示範（加法器輸入兵→
     升空跟進位鏈→牛頓與馮·諾伊曼，27~48 s，下令 t = 27.5）；三、啟動（鼓樓與啟動波 t = 52→越肩看波湧來→東端長焦看
     綠旗進度條，48~74.5 s）；四、鎖死（t = 77.5 停止＋紅色警報：顯示陣列空拍→靜止的全陣→秦始皇長焦特寫，74.5~88 s）；
     五、熱啟動 t = 88（主幹內跟拍騎兵→繞鼓樓→硬碟文士→自城樓拉升收尾、標籤 114.5~119.5 s，88~122 s）。
     頭尾各 2 s 淡入淡出（曝光）。熱啟動時騎兵回到起跑位置（cavalry.js 電影模式不累計里程），切點在秦始皇特寫，畫面看不到。

## 決策紀錄
- 否決：完全隨機的三體初始條件。600 組全數淘汰；診斷顯示 ~90% 太陽近乎相撞、~98% 行星在 t≈4 內被甩出。
- 採用（使用者建議）：以已驗證的週期解（figure-eight、moth I）為基底，加擾動 ε∈[1e-3, 0.2]，
  讓系統先有序、後混沌。第一階段依 ε 等距挑太陽系統（依安全距離挑會全是無戲的小 ε）。
- 搜尋與最終輸出必須用相同積分設定（RTOL=1e-10），否則混沌軌道無法重現。

## 結果
- `data/frames.npz`（預設搜尋）：figure8, ε=0.0044, sun=352 planet=143。恆紀元 t∈[0,12]，之後易手 10 次；
  能量漂移 8e-10。缺點：太陽全程維持 8 字形（figure-eight 是穩定解，小擾動不會混沌），
  無三日凌空（8 字形太陽最小間距 0.69，幾何上不可能）。
- 1800 組行星軌道僅 11 組通過硬性條件，行星多半被甩出。

- 地面視角：30 模擬單位約 85 個太陽日，要讓太陽每幀只動 1~2° 只能取時間窗；預設 t∈[9,19]
  （恆紀元尾聲 → t≈12 被掠過甩出 → 13~16 飛星冰封 → 18.2 巨日 17.6° 從地平線升起）。自轉 = 1.3 × 恆紀元公轉角速度。
- 照度/溫度基準取片中恆紀元段 [t_start, 11]：恆紀元軌道外漂且偏心，用全段平均會把開頭判成嚴寒。
- 鏡頭：太陽隨自轉 ~48°/s 劃過，跟拍會跟不上（實測巨日不在畫面中）→ 改為每 150 幀固定機位、轉角 >60° 硬切。

- 算圖效能（2026-12-26 初版，50% 解析度）：陰影占每幀 ~70%；當時採 `shadow_resolution_scale=0.5`。
  → 已被下方 1080p 品質剖析推翻（0.5 會讓低角度長影消失），現行設定見該條。
  先前「越算越慢」是誤判：第 900 幀後內容本身較重（中位數 0.8→1.2 s），另有成群尖峰（~3.5 s），與陰影警告無關；
  同機重複量測雜訊約 ±30%（有其他程式在跑）。

- 場景內容（2026-12-26 使用者要求）：加強地表紋理（多尺度色塊、局部沙紋、礫石凹凸、8~400 m 環帶碎石），
  加入依小說文字自行設計的階梯金字塔（750 m，140 m 高）與三座巨擺（380 m，120 m 高、擺週期 4 s 藝術化）。
  地標方位取鏡頭最常朝向的方向（白晝加權）。溫度改為場景自訂屬性 `temperature`，所有材質以 Attribute(VIEW_LAYER) 共用。
  草稿 v2 → `renders/draft_pov_v2.mp4`；v1 幀保留於 `renders/pov_frames_v1/`。

- 真實感與運鏡（2026-12-26 使用者要求）：多重散射天空、夜間氣輝（鏡頭直視天空壓到 40%）、半補償曝光適應
  EV [-2.5,+3]、徑向加密地形（近處沙丘真實幾何）、Mist+Environment 後製空氣透視（L=4 km）、動態模糊（START，
  切鏡不抹開）、色散與暗角；分鏡依內容選 push（巨日）/ dolly / stars / crane·dolly·reveal 輪替，疊加手持晃動。
  草稿 v3 → `renders/draft_pov_v3.mp4`；v2 幀保留於 `renders/pov_frames_v2/`。
- 否決：EEVEE 體積大氣。anisotropy 0.6 時背光方向出現大暗盤（關燈即消失），anisotropy 0 時天空泛青綠。
- 空氣透視陷阱：霧色須用模糊過的 Environment（否則亮星以霧化比例疊印在物體上），且天空像素（Mist=1）不可霧化。
  草稿 v3 只算到 2000 幀即因下列修改中止：`renders/draft_pov_v3_partial.mp4`，幀在 `renders/pov_frames_v3partial/`。

- 照片級材質（2026-12-26 使用者要求）：Poly Haven CC0 掃描材質（`assets/textures/`，2k diff/nor_gl/rough）：
  地面 sandy_gravel_02（同圖 3.1 倍尺度旋轉再取樣以消除重複）＋零星 dry_ground_01 乾裂區；碎石 worn_rock_natural_01
  （box projection、亮度凹凸）；金字塔與巨擺 sandstone_blocks_05；擺錘 rock_face。建築方塊改以公尺建模＋依法線主軸投影 UV
  ＋倒角，另加垂直流痕與基部積沙。碎石改為 6 種「雜訊球 × 14 刀隨機平面切削 × 不等比拉伸」的崩裂岩塊，60 m 內換 subdiv 4。
- 品質／效能剖析（1080p，`profile_pov.py --save-dir`，各設定獨立程序，對 64 samples＋最高陰影的參考圖算 PSNR）：
  | 設定 | s/幀 | PSNR | 結論 |
  |---|---|---|---|
  | 陰影 0.5、16 samples（舊） | 1.8 | 30~44 dB | 巨日低角度岩石長影消失 |
  | 陰影 1.0 + 2 rays/12 steps | 2.3 | 58~59 dB | **採用** |
  | samples 8 / 32 | 1.4 / 2.6 | 與 16 差 ≤0.1 dB | 16 即可（保留給動態模糊與細索的反鋸齒） |
  | 陰影 0.25、steps 3 | 不變 | -2~-5 dB | 不省時間 |
  | 只讓最亮太陽投影、關 compositor、關碎石 | 不變 | — | 這些都不是成本來源 |
  | 碎石全 subdiv 4 | +30~48% | — | 只在 60 m 內使用 |
  | raytracing | +25% | ~0 | 不採用 |
  量測雜訊約 ±20%（`no_fast_gi` 輸出與 baseline 逐像素相同，時間仍差 20%）。
  完整版 v4（1080p）→ `renders/draft_pov_v4.mp4`。

- 改走 Blender → three.js（2026-12-26 使用者決定）：Blender 只負責場景、材質與天空，動畫改在網頁播放，
  可切自由視角像玩家一樣走動，影片由網頁逐幀錄製。完成標準：1080p ≥30 fps、與 v4 同幀構圖一致、網頁錄出 1080p30 影片。
  - 材質不經 glTF：在 three.js 依物件名重建 Blender 節點邏輯（地面雙尺度取樣＋乾裂區＋熔岩裂縫＋沙紋、岩塊三平面投影）。
    GN 實例 glTF 匯不出 → 岩塊另存 12 種網格＋實例矩陣。天空用 Blender 多重散射天空預算 40 個仰角的全景查表。
  - 陰影：CSM 4 層、只讓最亮太陽投影。`shadow.radius` 不可大於 ~3：r188 PCF 半徑過大時陰影整個消失（曾用 10）。
  - 色調：AgX 與 Blender 的 AgX 不同，曝光 -0.35 EV、飽和度 ×1.15 對齊 v4（平均亮度差：f103 1%、f915 6%）。
  - 效能（M3、1080p、交錯 A/B 中位數）：最初 35 ms → 26 ms（≈38 fps）。地形切成 24 方位 × 6 環、岩塊依 150 m 格切塊
    讓視錐剔除生效；投影者限 500 m（地形）/250 m（岩塊）；PMREM 重用 render target、互動模式每 3 幀更新（每幀 11 ms）；
    地面熔岩只在高溫時計算。錄影模式每幀更新環境光（約 32 ms/幀）。
  - 量測陷阱：效能量測時 GPU 不可有 Blender 在算圖（曾只暫停到外層 shell，數字雜訊 ±50% 全部作廢）；
    Chrome/ANGLE 的 gl.finish 不同步，須讀回像素。
  - 夜晚（2026-12-27 使用者：夜晚太黑）：v4 的自動曝光在暗夜卡在 +3 EV 上限。網頁版在暗夜額外 +1.5 EV，並加冷色、
    無陰影的斜向補光（強度 0.02，類似月光的藝術化處理），星星亮度等比例壓回維持點狀。暗夜程度 = night × (1 − 太陽總照度/0.3)：
    只看 night 會拉亮太陽還在地平線的黃昏（f1426），看曝光是否到上限則日落後 ~20 幀近乎全黑。第一夜峰值平均亮度 ~4 → 33。
  - 載入：貼圖等待曾誤用 `texture.onUpdate`（上傳 GPU 才觸發），每次都卡滿 20 s 逾時；改等圖片下載後約 1 s 可用。
    必須經 http 伺服器開啟，直接開 index.html（file://）無法載入模組與資料。

- 人列計算機（2026-12-27 使用者：先做人列計算機，互動做專屬的，不公開發布）：
  - 規模：5400 × 5400 = 2916 萬人（三千萬大軍），格距 1.2 m，方陣 6.48 km 見方，每 290 × 290 人一個模組、模組間留 10 格走道，
    南方 55 m 外為觀陣台（夯土台、木柱、瓦頂、黑色旗幟）。中央 2 × 2 模組為 CPU，其餘依雜湊分為記憶體（35%）與一般模組，
    各自以區塊一致的旗語圖樣運算；啟動波以 400 m/s 從 CPU 向外擴散。
  - 原著對照（研究員 agy 整理，`~/.local/state/agent-team/runs/research-human-computer/result.md`；引文出自第十八章，
    搜尋引擎抽查未能直接命中原句，尚未獨立確認）：
    - 與現行設計一致：白旗 = 0、黑旗 = 1；三人一閘（入 1、入 2 在底邊，出在頂端，呈楔形），非門 2 人；三千萬人。
    - 與現行設計不同、待使用者決定：方陣邊長 6 km（現為 6.48 km）；觀看處是大金字塔頂（東方樣式，塔頂平台有天文儀器、
      四角青銅大鼎，坡面站滿傳令兵），不是觀陣台；計算機名「秦一號」、作業系統「秦 1.0」；部件依功能分區：CPU 在中心
      （五個精銳軍團）、記憶體在 CPU 外圍（多色旗）、總線是貫穿陣列的通道（輕騎兵）、硬碟是最遠一邊的三百萬文士、
      顯示陣列在最靠近金字塔處（綠色大旗進度條、紅色警報）；時段為黎明至日出，夜間有火炬。原著未寫士兵間距與甲冑顏色。
  - 電路（`circuit.js`）：每個閘 3 人（兩名輸入兵、一名輸出兵），以傳令兵接線，事件驅動、確定性模擬，反應時間 τ。
    8 位元漣波進位加法器位於台前（136 × 12 格），旁邊有 AND/OR/XOR/NOT 示範閘。最壞情況 238 τ 收斂
    （τ = 0.3 s 時 71.4 s）；電影版用 τ = 0.1 s，181 + 107 在 ~24 s 內算完。
  - 算圖：近景 48 × 48 格用一個 instanced draw（姿勢在 vertex shader 計算）；遠景以一個方盒的 fragment shader 對格網做 DDA
    光線行進，每格用代理幾何（身體圓柱、頭球、兩面旗）求交，太陽陰影也用 DDA 解析計算。遠處依 `lodMix` 改為均勻介質
    （覆蓋率 1 − exp(−密度 × 路徑)），以消除摩爾紋。
  - 陷阱：
    - 地面網格不可在方陣內與 DDA 同時畫：3 km 外 24 位元深度只剩 5~20 m 解析度，地面會整塊蓋過士兵（高空鏡頭出現整塊沒有士兵的
      棕色區域）。現在地面只畫方陣外與近景窗口，方陣內的地面由 DDA 畫；camera.near 改為 0.2。
    - LOD 只看像素足跡時，門檻低到能消除觀陣台視角 100~400 m 的摩爾紋，30 m 處的士兵就已經糊掉；改為兩個條件取大者
      （士兵寬 < ~3 px，或前後排相距 < ~1.5 px）。
    - 體積模式的等效法線若只取視線反方向，側光、逆光時整片全黑；改為加入太陽水平方向的近似。
    - GLSL：結構不可用三元運算子；非一致控制流程內不可用 dFdx（改用解析的像素足跡）。
  - 效能（M3、1080p、交錯量測中位數）：26.9 / 19.1 / 18.3 / 28.2 / 20.2 ms（幀 150 / 600 / 1500 / 1700 / 2300），全部 < 33 ms。
  - 獨立 review（codex，`~/.local/state/agent-team/runs/review-hc-scene/`）：首輪 7 項（回電影鏡頭時例外、HUD 沿用舊答案、
    進位漏顯示、接手後輸入不同步、首次點兵不收斂、奔跑穿過士兵、空走道視線被填成漆甲色）與次輪 1 項（點示範門隱藏加法器
    結果）均已修正並各有回歸測試（4c50010、a201dfc）。陷阱：錄影或量測期間不可修改 `web/` 下的檔案，vite 會重新載入頁面
    （曾因此中斷錄影）。
  - 引擎改動：`Player` 新增 `extraBlocked`（格網碰撞）、`shell` 新增 `onShell` 回呼；亂紀元幀 103、915 與先前錄影逐像素相同（PSNR inf）。

- 第二輪（2026-12-27 使用者：貼圖太簡陋、城樓要更精緻且台上有秦始皇與隨從、士兵不必改、處理器該有的部件都要出現）：
  - 保留「城樓」形式（使用者指定），不改成原著的金字塔；方陣維持 6.48 km。
  - 部件配置唯一來源 `web/src/scenes/human_computer/components.js`（deb4c81）：中央 4 × 4 部件為 CPU（運算器、控制器、
    寄存器組、狀態寄存器、堆棧），外圈快取，再外內存；南兩排顯示陣列（台前加法器所在為輸入輸出）、其後顯示控制器與唯讀記憶體；
    北兩排硬碟（36 部件 ≈ 303 萬文士，恰合原著三百萬）、其前硬碟控制器；西側三個插件（差分、有限元、譜方法），
    東側浮點協處理器與備用擴展槽；總線為中線南北、東西兩條 36 m 主幹（地址、數據、控制三線）與快取外圍環線，交叉口為鼓樓時鐘。
    原著沒寫的部件（控制器、快取、時鐘、ROM、I/O、控制器類、協處理器）依一般計算機結構補上，標記 novel: false。
  - 分派（worktree 在 `~/.herdr/worktrees/three-bodies/agent-<id>`）：w-hc-tower（城樓、人物、材質）、
    w-hc-zones（各部件外觀、總線清空、地面與補給道路）、w-hc-cavalry（騎兵、鼓樓、WebGL 標籤）。
    合併後由 orchestrator 重編電影鏡頭（加入部件巡覽）、重錄影片、派 codex reviewer。
  - 結果：城樓為三層收分夯土高台（頂面 28 m，北面觀台），重檐廡殿主殿、青銅大鼎、渾儀、圭表；人物 13 名（秦始皇、華蓋侍從、
    衛士 4、文官 3、信號官、牛頓、馮·諾伊曼）合計 7.7 萬三角形，另有 254 名傳令兵與 16 名旗手。各部件有各自的旗色與圖樣
    （內存 6 色、快取暖色、運算器最快、ROM 固定、顯示陣列大旗：啟動後 12~22 s 綠色進度條、之後彩色標誌、`army.alarm(t)` 紅旗）；
    硬碟文士不持旗、持竹簡書寫。輕騎兵 5755 名（主幹三線＋環線，啟動波到達後奔馳），鼓樓時脈 1 s。標籤畫在 canvas 內。
  - 標籤錨點不可取分區矩形中心（環狀的內存、快取會落在 CPU 上）；大分區另指定偏離中線的錨點，否則標籤疊成一欄。
  - 部件巡覽鏡頭在 1300 m 高時空氣透視讓部件幾乎分不出來，改為 650 m。
  - 自由視角走階梯：`Player.blocked` 的擋路射線在腳上 0.5 m，兩階合計須 < 0.5 m 才走得上去（城樓踏步 0.245 m）。
  - 尚未接上：鏡頭腳本沒有呼叫 `army.alarm`（目前只有開始時間、沒有結束）。
  - 效能（w-hc-perf，148093f）：部件外觀讓遠景 DDA 變慢（幀 600／3300 達 35／36 ms）。剖析：寫 gl_FragDepth 使 early-z 失效（幀 600
    約 7 ms 花在被城樓地板遮住的像素）、Prim 陣列插入排序 3~4 ms、陰影 DDA 4~7 ms、待命時視線在頭頂上方空走二三十格。
    修法：格網參數改編譯期常數、碰不到身體／頭／旗面的格子整格跳過、旗面碰得到才算圖樣、四個 Prim 以名次選取合成、陰影依射線高度剔除。
    參考幀 PSNR 67 dB~inf。GPU 空閒時八幀（120 330 600 1100 1850 2400 2850 3300）11.0~27.8 ms。
  - 第二輪 review（agy，`~/.local/state/agent-team/runs/review-hc-round2-agy/`；codex 額度用完改用 agy）六項：extras.py 呼叫已刪除的
    build.battered（合併後鼓樓無法重建）、騎兵停啟後瞬移 13 m 與步態相位凍結（Float32 存 1e9 s 里程）、鼓樓未接碰撞且台階 0.30 m
    爬不上、小旗相位 t·(7+8g) 加速時頻閃、勾選框搶走 C 鍵焦點、顯示陣列 T = 24 s 單幀突變。均已修並各有回歸測試（舊碼 5 FAILED）。
    小旗頻閃以推算驗證（全速每幀 1.07 rad < π），沒有自動測試。
  - 修正的再審查（agy，`runs/review-hc-round2-fix/`）：六項確認修好、錄影逐幀確定性確認；另找到兩項並已修（7c1cf5d）：
    鼓手手臂（每幀擺動）不可加入 Player 碰撞（擊鼓時把玩家抬到 4.3 m）；鼓樓階梯須嵌進收分台基頂緣（對齊底緣會在頂階後留
    0.32 m 深縫、玩家掉入受困）。Round 2 判定 approve。

## 已知陷阱
- Sky 節點 sun_rotation：0 → +Y，90° → +X（EXR 實測；sun_direction 屬性不隨之更新，不可用來推算）。
- Blender 5.x action 為 layered：fcurves 在 action.layers[].strips[].channelbag(slot).fcurves。
- Geometry Nodes 產生的幾何不沿用物件材質，須在節點內 Set Material（否則軌跡為黑色並遮住太陽）。

## 下一步
- 人列計算機第二輪完成：`renders/web_human_computer_v2.mp4`（1080p30，115 s，幀在 `renders/web_hc_frames_v2/`；第一輪 v1 檔保留）。
  待使用者看片與自由視角試玩。可再提升：人物仍為風格化低多邊形；鏡頭腳本未用 `army.alarm`（只有開始時間）；遠景盒寫
  gl_FragDepth 使 early-z 失效（城樓地板後的像素仍跑 DDA，要救回需 composer 開 stencil，改 engine/post.js）。
- 人列計算機第三輪（寫實度）：三個 worker 都已合併（天空 de9e1f5、地面兩輪、人物兩輪）。正在錄
  `renders/web_hc_frames_v3/` → `renders/web_human_computer_v3.mp4`（v1、v2 保留）。待做：天空與地面的 review
  rv-review-hc-r3-env（agy）changes-requested 10 項＋1 項既有 bug，已全部修正並合併（人物 5bb3fc8、渲染 bb21136），
  各有回歸測試：`node scripts/test_hc_figures.mjs`（離線解析 glb：法線朝外、唇、腰帶、LOD0 腿鞋、色帶）、
  `HC_URL=… node scripts/test_hc_render.mjs`（陰影相機、跨載入確定性、遠景人群兩模式亮度、horizon、PMREM）。
  - 最重要的既有 bug：index.js 陰影相機 snap 先覆寫 center 再讀，陰影貼圖落在 2.8 km 外，城樓與近景從來沒有陰影；修後首次有陰影。
  - 跨載入不確定的根因：GLB 材質非同步建立使 material.id 順序不同，深度平手處勝負翻轉；改依名稱給固定 renderOrder。
  - 修正合併後 bench 幀 3300 為 34~35 ms；w-hc-perf3（3bfd718）剖析後修：遠景盒鏡頭在外時畫正面並用
    layout(depth_greater) gl_FragDepth（EXT_conservative_depth），被城樓與人物擋住的像素在 DDA 前就被剔除（幀 600 遠景
    21.9→9.7 ms）；post.js 的 lens 輸出不再 MSAA、bloom 改在 lens 取樣時相加（少兩次 1080p MSAA resolve，chaotic_era PSNR
    inf／68.3／inf）；近景士兵逐人視錐剔除。已否決：cellPattern 快取貼圖（暫存器壓力淨 +2.5 ms）。
    主 repo bench（GPU 空閒）：120 20.5、330 10.8、600 22.4、1100 17.2、1850 20.7、2400 22.0、2850 23.7、3300 30.3 ms。
  - v4 影片 `renders/web_human_computer_v4.mp4`（陰影生效、人物與遠景修正後；效能修正前錄，畫面差 ≤ PSNR 51 dB）。
    城樓在低太陽下投出約 70 m 的影子，加法器鏡頭（幀 ~860）左半在影中，這是物理正確的結果。
  - 再審查 rv-review-hc-r3-fix（agy）：前次 11 項全部 fixed；新 2 項已修（w-hc-fix-post）：post.js 停用 bloom 時仍疊加
    凍結的 tBloom（加 uBloom）；陰影貼圖光空間 x 軸幾乎沿著看方陣的視線，長影在 ~70 m 一刀切 → 改 8192×4096、±80×±40 m
    （texel 仍 1.95 cm），方陣內最外 6.25% 淡出到 DDA 的解析地面陰影。合併後 bench 10.5~30.0 ms。
  - fitShadow（366183c）：陰影中心移到「剛好蓋住視錐內 500 m 內的城樓、鼓樓、近景窗口」離預設中心最近處（取樣用每 2 m
    體素的光空間極值頂點）。依高度的公式不可行：開場外觀鏡頭與城樓近景都在 30 m 高。全片缺影像素 32564 → 2565，近景 0 px 變化。
  - test_hc_interact「沿格線走道前進 3 s」依幀率，GPU 忙或 vite 剛 HMR 重載時會失敗；重跑即過。
  - 第三輪完成：`renders/web_human_computer_v5.mp4`（唯一保留的影片；v4 與 PNG 已刪）。審查 rv-review-hc-r3-post（agy）approve，
    bench 10.5~30.1 ms。剩兩項 Low 未修（本機與電影鏡頭不觸發）：maxTextureSize < 8192 時陰影 x 軸 texel 對齊錯半格
    （應依實際 mapSize 分軸 snap）；fitShadow 只移光空間 x、y 不移深度，自由視角距城樓 ~440~500 m 順光看時遠平面裁掉陰影。
    加法器鏡頭左半在城樓影中：使用者決定保留，不調太陽。
  - 第四輪（2026-12-28 起，使用者要求）：
    - 旗子只用黑白（原著 0 白 1 黑）：拿掉顯示陣列的彩色幾何標誌、內存／快取多色旗、插件與浮點的彩旗、騎兵彩色小旗。
      已合併（99d5147）：內存／快取改位元塊、顯示陣列改黑白逐列掃描位元圖、警報黑白交替、騎兵黑旗；test_hc_render bwflags 段。審查暫停。
      更正：合併後才發現 research-human-computer 的原著摘錄（第 18 章）寫明內存「多種顏色的旗幟」、顯示陣列「綠色大旗」
      進度條、鎖死時「閃動的紅色」、運行時「各色標誌此起彼伏地閃動」；原著無據的只有插件／浮點協處理器的彩旗與騎兵總線色小旗。
      我先前對使用者說「內存多色旗查無出處」是錯的（只做了一次網搜）。使用者決定依原著還原：內存多色旗、顯示陣列綠色進度條／紅色警報／各色標誌；快取、插件、浮點、騎兵維持黑白（w-hc-flags-novel）。
    - 人物不再補幾何，改做寫實貼圖（CC0 掃描布料、皮革、甲片、皮膚、馬毛）：w-hc-tex-figs（已派）。
    - 建築寫實材質：已合併（87a02d4）。夯土 ambientCG Ground104、木構 rough_wood、漆面去色 rough_wood × 漆色、青灰筒瓦
      clay_roof_tiles_02_grey；鼓樓圓柱原本沒有 UV（create_cone 的 calc_uvs 需先有 UV 層），已修；weathering.js 世界座標風化
      （大尺度色差、牆腳髒污、雨痕、積塵、夯層）；建築貼圖 anisotropy 最大。貼圖在 gitignored 的 assets/textures 與
      public/common/textures，已同步到主 repo。舊的 concrete_layers、oak_wood_planks、grey_roof_tiles_02、dark_wood、
      clay_roof_tiles_02、excavated_soil_wall 已無引用，仍留在主 repo（未追蹤，刪除待確認）。
    - 人物貼圖 w-hc-tex-figs：object-space triplanar、DataArrayTexture 6 層（麻、緞、皮革、漆、皮膚代用、馬毛）。
      已合併（c882f6a）。旗面雜訊的原因是放下的旗被壓到 1/10 寬、剛體假設的凹凸被放大，士兵旗面改回素面（mipmap 正常）。
    - 旗色依原著已合併（b894032）：內存多色旗、顯示陣列綠色進度條／紅色警報／各色標誌；快取、插件、浮點、騎兵黑白。
    - 效能疑點：同時段交替量，合併人物材質與旗色前後，幀 600 約 29 → 35 ms、1850 約 27 → 32 ms（機器整體偏慢，3300 兩者都約
      39 ms）。審查 rv-review-hc-r4（agy）changes-requested，5 項 Medium/Low，我已核對程式位置與截圖屬實
      （~/.local/state/agent-team/runs/review-hc-r4/result.md）：人物貼圖效能（GPU 空閒時實際 +1.0~3.6 ms，全部 < 33 ms）、文官笏被判成金屬、
      主殿朱漆柱腳髒污豎紋、屋瓦 UV 北／東坡倒置與鼓樓屋頂中段對摺、figPlatformPatch 缺錨點檢查。
    - r4 審查五項的修正（w-hc-r4-fix，已合併；platform.glb、clock.glb 重建並複製回主 repo；審查 rv-review-hc-r4-fix（agy）approve）：
      人物貼圖各向異性上限 4、三平面權重 |n|⁸、依像素足跡淡出兩個尺度（遠處不取樣）、騎兵遠景改用不貼圖的材質
      （同時段交錯量測幀 1100 −2.6 ms、1850 −2.3 ms；GPU 有干擾，待空閒複測）；FigLacquer 金屬度加上限（文官的笏不再是青銅）；
      風化的髒污與雨痕改以世界座標 (x, z) 取樣（圓柱上原本放大 R/r 倍而混疊）；屋瓦 UV 四坡沿坡向上 +v、鼓樓屋頂 v = z − |x| 不再對摺；
      figPlatformPatch 錨點缺少時丟錯。回歸測試：test_hc_figures 第 6、7 節、test_hc_render 的 figflags（各向異性 = min(4, 上限)）
      與新段 wxgrime。另發現未修：鼓樓朱漆柱（ClockColumn）的頂點法線上下傾斜約 45°（|n.y| 0.6~0.8，側面與端面共用頂點的平滑著色），
      光照與風化的「垂直度」都受影響，待派。
    - 網頁端瑕疵（俯瞰同心圓紋、地平線彩色雜訊帶）→ worker w-hc-web-artifacts（t11p），先量測根因再修。
    - test_hc_interact「沿格線走道前進 3 s」偶發失敗（依幀率），重跑即過；應改成依模擬時間判定。
    - v6 已錄好：`renders/web_human_computer_v6.mp4`（115 s，唯一保留的影片；v5 mp4 與 v6 PNG 已刪）。
    - 已刪六個未使用的舊貼圖（concrete_layers、oak_wood_planks、grey_roof_tiles_02、dark_wood、clay_roof_tiles_02、
      excavated_soil_wall；assets/textures 與 web/public/common/textures 各 19 個，兩邊一致）。
    - 使用者（2026-12-28）：下一個場景先不選；目前場景仍太粗糙，先在 Blender 打磨。打磨範圍與完成標準待對齊。
      使用者：有現成素材就用現成的。計畫：(1) researcher（agy）rs-assets-figures（人物／騎兵）、rs-assets-arch-env（建築構件／地景）
      找 CC0／CC-BY 素材；(2) 依結果派 worker：建築、人物（含騎兵）、地面環境，各自出固定 8 個鏡頭的前後對照圖；
      網頁端（俯瞰同心圓紋、地平線彩色雜訊帶、人物貼圖效能）另派。驗收：使用者看對照圖點頭、bench ≤ 33 ms、測試全過。
      對照圖用自由視角的固定機位，不用電影幀號（運鏡會重做）。
    - 使用者要求運鏡從零重新設計：worker w-hc-cinematic（t11m，分支 agent/hc-cinematic）依原著第十八章的敘事重寫分鏡，
      鏡頭搬到新檔 shots.js；可調既有事件時間，不加新場景內容；片長 100~130 s；同步更新 bench 與 test_hc_render 的幀號。
      w-hc-cinematic 完成：17 鏡、122 s（3660 幀），依原著加入鎖死（77.5）與熱啟動（88）；
      審查 rv-review-hc-cinematic（agy）changes-requested 6 項
      （雙點 spline 退化多套一層緩動、t<52 切自由視角會漏帶啟動、bench／shadowedge 代表幀失效、鎖死時 HUD 錯、缺切換測試），
      原 worker 修正，各項有舊 FAIL／新 PASS，已合併（88688d4）；新增 test_hc_shots（接進 npm test）。待 GPU 空閒時量 720、1170
      （負載下約主線相近鏡頭 1.5~2.4 倍）。
    - 素材調查完成（~/.local/state/agent-team/runs/assets-figures/、assets-arch-env/ 的 result.md，抽查 Sketchfab API 授權屬實）：
      免登入可用：0 A.D. 漢代步兵與馬（CC-BY-SA 3.0）、MPFB2／MakeHuman（CC0）、Poly Haven／ambientCG 貼圖與散布物、DEM。
      最好的寫實素材（兵馬俑掃描、斗拱、鴟尾、石階、鼎、寫實馬、先秦直裾）在 Sketchfab，下載需使用者登入。
      找不到現成的寫實秦始皇（十二旒冕）與秦代文官，需以 MPFB2 人體＋古裝網格＋自建冠冕組合。使用者決定（2026-12-28）：只用免登入素材。
      → 人物：0 A.D. 漢代步兵與馬、MPFB2／MakeHuman CC0 人體＋自建冠冕；建築：ambientCG／Poly Haven 層理土、石板貼圖，
      斗拱、鴟尾、石階等構件在 Blender 依考古比例自建；地景：Poly Haven 碎石、乾草、灌木與 DEM。
    - w-hc-polish-court（2026-12-29，未合併）：城樓人物換成 MPFB2 寫實人體＋秦漢服飾（流程見第 6 項），站位、服色不變。
      人物部分 368k → 592k 三角形（主要人物 12 人 ~236k、傳令兵與旗手 270 人 ~262k）；併入建築打磨後重建，
      platform.glb 69.8 MB、724k 三角形。新建築的散水石牙（9 cm）在靠上層牆腳的第一排傳令兵腳下，兩排改站牆腳外
      1.45、2.4 m（原 1.0、2.2 m）；全部 282 人與建築無穿插、腳底離地 0~3 cm（Blender BVH 檢查）。
      六組固定機位前後對照（五組人物＋城樓遠景）在 `renders/hc_figures_compare/`。效能由 orchestrator 在 GPU 空閒時量。
      整體審查（review-hc-polish，changes-requested，9 項）Round 3 全修，每項有能抓到舊問題的檢查：鼓樓上檐依斗栱頂高抬
      0.84 m（extras.eave_for；test_hc_figures 第 9 節：構件不穿出瓦面，舊版 3160 點、最多 55 cm）；南面大階梯石縫下加灰漿條、
      player.js 水平移動切成 ≤ 0.3 m 子步（test_hc_interact：步行與奔跑、dt 0.05／0.016 共 6 例上到台頂，舊版 0/6）；
      華蓋侍從改成人、面向皇帝、兩手握點依臂長求得；馮·諾伊曼褲管與袖口不回縮（shell 的 rim、own 只給需要的人物開：
      皇帝開了上衣腋下反面變多）；皇帝佩劍避開寬袖、文官袖不再出尖刺；旗手旗桿落地；人物網格無孤立頂點
      （build 時檢查，有就丟錯）；版築遠景淡出逐版明暗與鼓出、切向不再偏 1e-5（test_hc_render earthfar 幀間穩定度、
      test_hc_figures 第 7 節以 glb 版塊頂點核對豎縫）。platform.glb 70.2 MB、729k 三角形；clock.glb 三角形數不變。
      複審（review-hc-polish-r3，4 項）Round 4 修正：皇帝佩劍貼回左腰（護手投到衣面外 5~8 cm，劍柄避開寬袖與衣身）；
      band() 只取貼著軀幹的連續衣層、collar() 碰不到衣面時貼頸部皮膚（華蓋侍從腰帶前凸、侍從與文官領緣懸空）；
      armor() 窄袖開 rim（衛士、信號官手腕）；灰漿條前後多伸 1 cm（中途平台前緣貫通孔）。檢查在 test_hc_figures 第 9、10 節。
    - 打磨派工（2026-12-28 晚）：w-hc-polish-arch（t120：夯土層理、台基散水、真踏步、斗拱椽子鴟尾、殿內陳設、鼓樓柱法線）、
      w-hc-polish-court（t121：城樓近景人物換 MPFB2／CC0 寫實人體＋秦漢服飾，新檔 figures.py）。士兵與騎兵（0 A.D.）、
      地景散布與 DEM 遠景等 w-hc-web-artifacts（army.js）合併後再派。
      2026-12-29：w-hc-web-artifacts 審查 changes-requested（High：低機位 torsoVolColor 除以 1e-6 使畫面過曝；Medium：flagPairVol 0.02 跳變），已送回修。
      w-hc-polish-arch 完成（版築、石踏步、台基散水、斗拱椽子鴟尾、殿內陳設、鼓樓柱法線；platform +131k、clock +25k 三角形），
      送回修青銅器顏色與中遠景版築可讀性。w-hc-polish-court 完成（MPFB2 寫實人體＋布料模擬袍服；人物 284k→494k 三角形，
      npz 在 assets/models/hc_figures）。兩者都會重建 platform.glb：先合併建築，再把主線併進人物分支由人物 worker 重建，
      之後派一位 reviewer 審合併後的整體，並在 GPU 空閒時量效能。
      整合（efaa934）：傳令兵前兩排移出新散水石牙（原 88 人腳陷 8.6 cm），platform.glb 69.8 MB、724k 三角形。整體審查
      rv-review-hc-polish changes-requested 9 項（High：鼓樓上層斗栱穿出屋頂、南面石階走不上去、華蓋侍從破面與手構不到傘柄、
      馮·諾伊曼腳踝與袖口斷開），全部交 w-hc-polish-court 在同一 worktree 修並補檢查。web-artifacts 已合併（76fc44e）。
      Round 3 修正完成（3672f57）；複審再找出 4 項（佩劍懸空、華蓋侍從腰帶與領片、衛士袖口、平台石縫），Round 4 修正後合併（4e22738）。
      合併後 npm test、test_hc_figures 通過；test_hc_render、test_hc_interact 與秦始皇近景外觀待 GPU 空閒（Blender 量測中）再跑。
    - 電影感升級（2026-12-29，使用者轉貼 Gemini 提案）：提案以 Blender Cycles 為前提，但成片由網頁 ?record 錄製、遠景 DDA 不在 Blender，
      改在網頁端實作；提案的時間碼來自舊版 v6 運鏡，已對應到新鏡頭表。分兩位 worker（打磨合併後派）：hc-look-light（黃昏 8~12° 斜光、
      開場暖色逆光與 record 景深、沙塵霧、鼓樓燈火、bloom 門檻與色散、record 子幀運動模糊）、hc-look-color（v6 70 s 純綠模組根因、
      旗與華蓋降飽和、柱磚粗糙度、軍陣隨機微擾、騎兵揚塵、極簡標註）。先出預覽 PNG 給使用者確認再錄 v7。
      同日使用者改為「用 Blender 進行」，網頁版計畫暫停、未派工。待使用者決定範圍（機器 Apple M3 10 核 GPU、16 GB、磁碟剩 24.5 GB；
      Blender 端沒有三千萬人的運算動畫）。Blender 切片（分支 agent/hc-blender-look，保留作參考、未合併）出了 4 張預覽：
      Cycles 標準檔 107~300 s/幀（全片 8 天以上），霧太濃使旗陣看不清、紅色發褐。使用者看過後決定回到網頁版，以 Blender 預覽為畫面目標
      （Blender 預覽與參數表原放 renders/hc_look_preview/，後來已不在磁碟上；render_look.py 在分支 agent/hc-blender-look），並把顯示陣列的彩色幾何圖形改成點陣螢幕。已派 w-hc-look-light、w-hc-look-color。
      兩批各經審查（光線 6 項、顏色 3 項）修正後合併（9ed800d）；預覽 renders/hc_look/（原 hc_look_merged、hc_look_light、hc_look_color 三個資料夾已不在，只剩這份終版預覽）。已知未過：test_hc_render lod phi 0°（19.3%）、
      nearfar phi 0°/30°（6.1/7.4%，門檻 6%），根因是遠景代理覆蓋率校準在黃昏光下浮現。GPU 空閒 bench：120 21~22、720 31~33、1170 27~28、
      1650 37~39、2160 32~36、2760 26、3000 37、3500 31 ms（1650、2160、3000 超過 33 ms）。效能、鼓樓鏡揚塵過量、校準交 w-hc-look-light。
      後續合併（e616df7）：揚塵改用場景沙塵光照、每騎 5 團、高處淡出；遠景代理漆甲帶依網格投影面積混色（nearfar 1.9/1.7%，通過）；
      效能省 1~2 ms（終版空閒 720 32.3、1650 36.5、2160 33.8、3000 35.0，同時量基準 ec5c513 為 27.9/30.5/28.1/28.8）。
      仍未過：lod phi 0° 18.3%（熱點效應：視線與陽光穿過同一批空隙，需改 volPrep／compPrim 的陰影模型）。
      待使用者決定：旗影改體積（省 1.5~2 ms，遠景方陣旗影變平）是否只用於互動模式；lod phi 0° 是否另開模型修正。
    - v7（2026-12-29）：renders/web_human_computer_v7.mp4（122 s、3660 幀、1080p30、record 運動模糊 8 子幀，分 4 段錄製約 23 分鐘，178 MB）。
      抽查剪輯點 450/451、2640/2641 無重影，分段接縫 915/916 連續。v6 與暫存幀已刪。
    - v8（2026-12-29，使用者再轉貼 Gemini 提案，同樣以 Blender 為前提，改在網頁端做）：w-hc-v8-camera（呼吸雜訊、cavalry 貼地 24/85 mm 與震動、
      高台三鏡 85 mm＋f/2.8＋dolly-in、verdict 側逆光與臉部補光、高空 crane pull-back 重緩動、scribes 35~45° 俯拍、注視點滯後）、
      w-hc-v8-assets（顯示陣列去亮綠改低飽和／暗金、標註不吃後製而銳利、文士與士兵縮放 ±5%／朝向 ±8°／相位延遲）。預覽 renders/v8_preview/。
      兩批各經審查（運鏡 4 項、畫面 4 項）修正後合併（ff0078b）。顯示陣列改玄黑對米白、警報暗底暗朱 ERROR；標註模糊根因是 2 倍貼圖雙線性縮小，改 1:1；
      騎兵鏡移到車道中線，mb 16 子幀步距 ≤ 4 px。bench（GPU 空閒，record）：120 22.1、720 42.8（his-view 改 85 mm 景深，record 專用）、1170 25.5、
      1650 38.3、2160 35.0、2760 27.6、3000 36.8、3500 33.4 ms。lod phi 0° 仍 17.9%。
      v8 已錄：renders/web_human_computer_v8.mp4（122 s、3660 幀，分 5 段約 29 分鐘，騎兵段 mb 16）；剪輯點 2640/2641、2880/2881 乾淨，騎兵掠過無階梯重影。
      關鍵幀在 renders/v8_preview/final/。使用者看過 v8 表示「差不多了」，v7 已刪。
    - 參考電視劇劇照（2026-12-29，使用者提供 13 張，存 renders/ref_tv_human_computer/）：構圖、佈景、人物與場景貼圖參考劇照，
      敘述維持小說。因此不採用燈球（維持黑白旗、內存多色旗）與夜間大殿；金字塔依小說是觀看處，不放在中央 CPU。分三階段，每階段先給使用者看預覽：
      (1) 已合併（2026-12-30）：橘褐塵天與細煙（smoke_hc.js）、電路板式版圖（components.js 的 moduleLayout／buildOccupancy，
          遠景、近景、陰影、碰撞共用一份佔位表）、深色漆甲與文士深衣。步兵 27,044,307 → 23,950,338（−11.44%）。
          預覽 renders/tv_preview/board/（第四輪小修前算的，台前走線略有不同）；報告 ~/.local/state/agent-team/runs/hc-tv-board/、
          審查 runs/review-hc-tv-board/。使用者尚未表示色調與版圖是否定案；沒有錄新影片，成片仍是 v8。
      (2) 未開始，建築：觀台擴成東方樣式大金字塔（城樓留在頂上）、垛口、紅毯、羽扇。
      (3) 未開始：近景士兵與文士重做（高冠、身形）、依新場景重排構圖，錄 v9。
      - 錄 v9 前待辦：鼓樓鏡（幀 1650）兩縷煙交叉成 X、收尾鏡煙太淡；調色定案後的窄縫閃爍未重測；GPU 空閒時量 bench
        （負載下與 v8 交錯比較，中位數最多慢約 2%）。
      - 已知失敗：test_hc_render bloom 的前提檢查（亂紀元幀 900）在合併前的主線就失敗：亂紀元改版後該幀開關 bloom 畫面相同，
        需改選有巨日的幀。
      - 陷阱：驗收用的 dev server 要先確認 port 沒被占用（曾連到別的分支而測錯程式）；test_hc_interact 以 ?raw 取 army.js 的
        DETAIL 原文，裡面不可有 JS 插值。
- 亂紀元打磨（2026-12-29 使用者：回頭修三體運動的場景＝亂紀元；重點：畫面質感、運鏡與節奏、物理與天象正確性）：
  先派 w-ce-physics（稽核 sim／sky／timeline，明確錯誤直接修，內容取捨列選項給使用者）與 w-ce-look（網頁外觀，比照人列計算機，
  前後對照在 renders/ce_preview/）。運鏡等物理稽核的內容決定後再派。
  稽核修 7 項（星空改慣性座標隨自轉、太陽依遠近分層、每幀時間寫進 timeline 等）；外觀 9 項（太陽 shader、沙塵層、星點、霜、熔岩、風化、錄影 mb/景深）。
  使用者決定：恆紀元只調自轉速度（不重搜軌道）、飛星遠時只畫亮核、夜間星速減半（sky.py 夜間密度下限 Ω）、星星依總照度淡出；
  三日凌空維持不做（8 字形做不到）、尺度與太陽顏色維持。已合併（審查 approve）：自轉 1.72（恆紀元結霜 137→6 幀、主星日出 2→3 次）、夜間星速 2.60°/幀（A 抵銷 D，只慢 20%）、
  飛星距離 1.0~1.6 平滑縮成 0.09° 亮核、星星照度 2%~12% 淡出、太陽 24/36/48 km、錄影景深只作用 3 m 內且子幀鏡頭不動。
  gitignored 素材已換新（scene.glb、timeline.json、frames_sky.npz、renders/pov_frames.blend；舊 blend 改名 pov_frames_pre_ce.blend）。
  夜景試錄 renders/ce_night_test.mp4（幀 430~729，mb 8，567 ms/幀）：星星呈短星軌，不閃。待辦：運鏡（朝金字塔的鏡頭被前景岩塊擋住）與整段錄影。
  使用者（2026-12-29）：「貼圖太糟了，參考 ref_tv_human_computer 裡面的地形」（renders/ref_tv_human_computer/，使用者提供的參考圖，只取地形整體特徵）。
  派 w-ce-terrain：侵蝕丘陵與台地、岩脊與溝、遠山多層剪影、依坡度混合岩面／龜裂地殼／積沙；前後對照 renders/ce_preview/terrain/。運鏡等地形定案後再派。
  地形完成（agent/ce-terrain 3fbe94b，審查中）；使用者：「新版非常棒，維持現在的藍天，但太陽很近應該不會是藍天」。
  派 w-ce-giantsky：巨日時日暈隨視半徑擴大、天空依照度與溫度去飽和偏暖白、揚塵隨溫度；恆紀元白晝與日落維持。
  地形重做（agent/ce-terrain，2026-12-29，參考 ref_tv_human_computer 的地形）：高度場改由 `blender/scenes/chaotic_era/terrain.py`（純 numpy，
  確定性）產生：遠山三圈＋±1536 m 水滴侵蝕丘陵與台地＋近景岩脊；地標處整平並留視線走廊（terrain.PADS，地標換方位時 build 會報錯）。
  網頁材質改為岩壁／龜裂地殼／積沙三層，溝與階的法線取自 terrain_maps.bin，熔岩沿同一張龜裂網。Blender 版材質未改（EEVEE 預覽仍是舊貼圖）。
  前後對照 renders/ce_preview/terrain/。
  地形（4 項審查修正）與巨日天空（3 項審查修正）已合併主線（40c94f4），npm test 與 test_ce_look 全過；新貼圖 rock_boulder_cracked、cliff_side、rock_face_03，
  terrain_maps.bin（50 MB）已複製；舊 blend 改名 renders/pov_frames_pre_terrain.blend。
  使用者（2026-12-30）：不要一直轉視角，焦距維持約 14mm 超廣角。派 w-ce-camera：6~10 個 15~30 s 長鏡、同鏡不甩、統一 14mm、修 night f868 跳變，
  錄整段 renders/web_chaotic_era_v2.mp4。
  運鏡重做（agent/ce-camera，2026-12-30，使用者：「不要一直轉視角」「維持超廣角 14mm 左右」）：18 個 5 s 鏡頭改為 6 個 14~16 s 長鏡，
  焦距全片 14 mm、無手持晃動，只有緩推／橫移／升降／極緩搖攝（≤ 0.8°/s）。分鏡表在 build.py 的 SHOTS；東向鏡拍升起與巨擺、西向鏡拍落下與金字塔。
  地標方位改取自 terrain.PADS（不再由鏡頭反推）。timeline.json 的 meta.shot_len 改為 meta.shots（[起, 訖] 幀），舊檔拒載。
  night 改為各太陽照度先封頂再乘暮光權重（-18° 起算），夜間曝光 dark 移到 timeline.js 並做 ±4 幀平均（單幀最大跳變 2.0 → 0.2 EV）。
  整段錄影 renders/web_chaotic_era_v2.mp4（取代「待辦：運鏡與整段錄影」），每鏡預覽 renders/ce_preview/camera/，關鍵幀 renders/ce_preview/final/。
  已合併主線；舊 blend 改名 renders/pov_frames_pre_camera.blend。
  運鏡因使用者趕時間先合併，事後審查（diff db33e3e..39de15e）approve，無可行動問題。
  使用者看過 v2：「好非常多，我很滿意」。下一步：網頁加入太空視角／地面視角切換（共用時間軸，orbits.bin 由 frames_dense 匯出），派 w-ce-space。
  太空視角已合併：V 鍵或右上角按鈕切換；太空視角可拖曳旋轉、滾輪縮放、F 跟隨行星、T 整段軌跡；太陽放大 2.5 倍、行星示意大小（畫面有標示）。
  資料：`uv run python sim/orbits.py`（重跑 sky.py 後必須跟著重跑）→ web/public/scenes/chaotic_era/orbits.bin（gitignored）與 orbits.json。
  測試：`node scripts/test_ce_space.mjs`（16 項）。錄太空版：`node scripts/shoot.mjs --view space ...`。事後審查 approve，3 項 Minor（離開時清慣性、淡出期間鎖自由視角按鈕、補測試）已修並合併，test_ce_space 23 項。
  使用者（2026-12-30）：讓用戶輸入三顆太陽的座標、質量、溫度、速度後即時推演；參考使用者 GitHub 專案 latteine1217/three-bodies（MIT，不同內容）
  js/physics.js 的「邊界收束」（只對恆星：超過 containR 施加彈簧回復＋向外徑向阻尼，減速折返）。派 w-ce-sandbox：太空視角內的推演沙盒，地面視角本輪不做。
  沙盒已合併：太空視角右上「自訂三顆太陽」；nbody.js（PEFRL、步長 1e-4、Plummer 0.005；收束半徑 3、k = 1、阻尼 0.5，反作用依質量分攤以守恆總動量，
  與參考專案不同處；審查後步長依最大兩體質量和縮小、每幀上限 5000 步）；假設 R = 0.02·M^0.8、光度 M^1.6·(T/7400 K)^4、照度 1 = 片中恆紀元中位數。測試 test_ce_nbody（npm test）、test_ce_sandbox（18 項）。事後審查 4 項已修並合併。
  地面即時模式（使用者 2026-12-30 決定）：兩視角同速、以地面為準（依當下最快可見運動每幀 ≤ 2.6° 調速，一般約 0.116 單位／秒）；
  不加自轉週期與緯度輸入（沿用 Ω 11.78、緯度 25°）。派 w-ce-liveground，驗收以「目前時刻」對 timeline.json 的等價檢查為主。
  大氣光學強化（2026-12-30，依第一部曲原著細節、使用者決定維持寫實太陽、不做極光）：`web/src/engine/sky.js` 與
  `web/src/scenes/chaotic_era/index.js` 加入四項連續物理量驅動、各自具 `opts` 開關的大氣光學：(1) 降溫懸浮冰晶（22° 暈、幻日、
  光柱，薄冰霧調變）＋深度冰封大氣凝結塌縮（`atmoDensity` 1→0.24，散射／氣輝／空氣透視衰退、星點轉銳利銀白）；(2) 巨日低仰角
  大氣折射壓扁、跨氣柱色溫差、下緣熱浪擾動、外圍微弱金色日冕流線，以及高溫炙烤後的高空水汽煙雲與焦土暗紅底照（遮星）；
  (3) 雙星冷暖暮光色溫分層；(4) 飛星高星等前向散射微暈。前後 12 幀預覽在 `renders/ce_preview/atmo/{before,after}/`。
  驗證：`npm test`（含 `test_ce_sky` 4 條物理曲線）、`test_ce_look`（含新增 `atmo` 6 項）全過，`vite build` 通過；
  1080p 交錯 A/B 成本 f872 +0.06 ms、f1882 +0.48 ms、f2597 +0.51 ms（先以點積快篩與低階雜訊由 +4.1/+10.3 ms 壓回）。
  地面視角跟著沙盒（ce-liveground，審查 2 項已修並合併）：live.js 逐步算地面 state（公式移植自 sky.py／build.py），兩視角共用推演時鐘，
  速度以天空每 1/30 秒轉 2.6° 為準；Ω、緯度沿用影片；預設鏡頭為固定機位、朝向最亮太陽的方位（離開中央 ±35° 或換太陽才硬切，間隔至少 6 s）。曝光改為只看過去的平滑（與影片中位差 0.17 EV）。
  測試 `node scripts/test_ce_live.mjs`（`--node` 部分已併入 npm test）。「目前時刻」的假設溫度（5400／3900／8000 K）使太陽 A、B
  只有影片光度的 0.28、0.08 倍，巨日（B）推演時比影片暗；使用者 2026-12-30 決定維持（顏色與影片一致、光度依溫度與質量）。
  自轉數字（供解說）：Ω = 11.78 rad/模擬單位 = 1.72 × 恆紀元公轉角速度 6.85；恆星日 0.53、繞主星一圈 0.92、平均太陽日 1.27 單位。
    - w-hc-polish-arch（已合併）：城樓與鼓樓建築改寫實。夯土改為版築（每版 0.9 m × 3 m、上下錯半版，
      版塊幾何與 weathering.js 的版色、版縫在同一全域格網 WX_GRID 上，test_hc_figures 第 7 節核對）、磚砌台基與石條壓沿、
      土襯散水；石踏步逐級（踏板挑出、垂帶石欄）；檐下望板、圓檐椽＋方飛椽、大連檐、瓦當，正脊與垂脊加鴟尾；
      一斗三升＋人字栱；殿內床榻、几案、屏風、燈、熏爐、兵器架與帷幔，門扇半開；建築與禮器青銅用暗綠褐鏽色（AGED_BRONZE），人物佩件不變。鼓樓同一套構件（tower.Acc），
      朱漆柱側面法線修正（test_hc_figures 第 8 節，舊 glb FAIL）。貼圖：ambientCG Ground100（夯土）、Poly Haven
      stone_pavers、clay_plaster（CC0）。platform.glb 46.0→55.2 MB（368k→500k 三角形，含人物），clock.glb 22.2→25.3 MB
      （15.5k→40.1k）。bench 量測時 GPU 有其他負載（主線兩次相差達 1.5 倍），正式效能待 GPU 空閒時量。
    - 2026-12-28 晚：Herdr Core 底下的程式一度讀不到 ~/Documents（macOS 隱私權限失效，Downloads 正常）；使用者在系統設定重設後恢復。
    - 網頁遠景瑕疵（w-hc-web-artifacts，分支 agent/hc-web-artifacts，只改 army.js 與 test_hc_render）：
      (1) 650 m 空拍同心圓：體積模式身體以「格內射線段中點高度」取色，斜看時中點落在戰袍或漆甲由格線相位決定 → 摩爾紋。
      改為依穿透率加權的色帶平均（torsoVolColor，與格線無關；向下的視線出口 0.05 m、向上與水平的出口 1.45 m）；
      純體積模式戰袍取期望值（uTunicMean，JS 每幀由 uTunics 算）。
      (2) 地平線彩色雜訊帶：每條視線只合成前幾面旗，像素隨機取到一兩面旗的顏色。改為依像素涵蓋的圖樣塊數 N 把旗色
      與期望值混合（k = 1 − 1/√N，flagMeanK；顯示陣列不做；電路區不另排除）。純體積模式兩面旗合成一個表面
      （flagPairVol），密度為兩面依舉起程度的寬度相加（同 flagPrim 總寬），0.02 以下線性降到 0。
      test_hc_render 新段 moire（自由視角機位）：HEAD 失敗（色度 1.66、亮度 1.31；地平線 5.69 / 12.07），新版通過
      （0.09 / 0.54；0.74 / 1.49）。審查（review-hc-web-artifacts）抓到兩個新引入的問題，已修並加進 moire：
      低機位（0.6 m）過曝（向上視線的分母落到下限，72~75% 像素 ≥ 250 → 0%）；m = 0.999 交界的亮度跳變
      （兩面旗權重用 step(0.02)，CACHE/ALU/RAM +3.02/+1.17/+0.81% → +0.59/+0.05/+0.11%，門檻 1%）。
      效能：第一輪同時段交替量 8 幀與 HEAD 差 −0.5~+0.2 ms；審查修正後量一次，受干擾，見 result.md。
      否決的做法（實測慢 1~2 ms）：權重存成跨 DDA 迴圈的全域值；純體積模式只在單手舉旗時合併兩面旗（分支發散）；
      每格做 inRect 排除電路區。DDA 每格約 200 個運算、佔幀時間 ~20 ms，每格多 5% 運算就多 ~1 ms。
  - 磁碟小：每出新版就刪舊版 PNG 與舊 mp4（目前只留 v6 mp4）。
  - 天空：Poly Haven CC0 `sunflowers_puresky`（8k HDR 不進 git，`sky_hdri.py` 轉成 8192×2048 的 sky_photo.jpg，太陽仰角
    43°→22° 重映射）；同一張照片產生穹頂、霾色 cube（mip 7 加方位平滑，避免小雲在遠方地面拉出直紋）與 PMREM 環境光。
    舊引擎 LUT 每列 2.8°、地平線上下兩列差 10 倍且有取樣雜訊，就是地平線帶直紋橫帶的根因。環境光因此變亮（0.38→0.63）。
  - 遠景：horizon.js 程序生成黃土塬、低丘、山脈到 160 km，當背景畫（不寫深度、外圈先畫），空氣透視濃度乘 exp(−h/600 m)；
    camera.far 30000→60000。
  - 地面：groundSurf 多尺度程序色、照片貼圖只取細節比例（不重複）、三尺度起伏法線；總線蹄印帶、道路車轍；ground_detail.js
    鏡頭 25 m 內的草叢碎石（依世界格雜湊、確定性）。遠景 DDA 地面足跡改用 dFdx(rayDir)，近景窗口接縫平均 6→1/255。
  - 遠方方陣從城樓看呈粉白的根因：volume LOD 比逐人幾何模式亮 30~45%（漆面粗糙度 0.4 把高光攤到整片人群、固定 30%
    頭髮比例使斜看時臉露出 2.5 倍、代理圓柱頂蓋用頸部膚色）。修後兩模式差 ~5%。
  - 人物：tower.py 以 SDF 建頭臉、交領褶袍、札甲鉚釘、秦始皇十二旒冕與下垂的袂、華蓋 16 骨垂簷流蘇；士兵新增高細節層 H
    （鏡頭 < 6 m 時只畫周圍 10×10 格、不投影），細節依像素足跡淡出，接縫不變。platform.glb 359k 三角形。
  - 合併後 bench（GPU 空閒）：120 26.0、330 13.2、600 29.3、1100 18.7、1850 25.9、2400 24.3、2850 25.8、3300 31.5 ms。
  - 確定性：330、1850 兩次渲染逐位元組相同；600、720 地平線處 1~3 個像素在兩值間跳（≤ 11/255，遠景 DDA，第三輪前即有）。
  - 已知未解：皇帝玄色絲袍褶痕在亮環境光下不明顯；文官長冠形制沒有實物尺寸對照；30 m 斜看地面略有橫向拖影；
    遠景人群 0.45 臉部係數是沿行列方向校準，斜看可能略暗。
- 2026-12-27 產出：`renders/draft_pov_v4.mp4`（Blender，1080p30，90 s）與 `renders/web_pov.mp4`（網頁錄製，同規格，
  幀在 `renders/web_frames/`，約 175 ms/幀）。全片平均亮度 YAVG 75.5 vs 75.1；夜晚調亮後重錄，網頁版 80.4。待使用者看片，收集意見：節奏、機位、字幕。
  v4 啟動於岩塊 LOD 修正前，近景岩塊為低細節版本（網頁版已是修正後）。
- 網頁程式碼的獨立 review（codex reviewer rv-review-web-three）停在 Herdr 資料夾信任對話框，待使用者確認後執行。
- 網頁版與 v4 的已知差異：巨日周圍光暈較強、地面在逆光時較亮；沙紋圖樣不同（value noise vs Perlin）。
- 可再提升：近景岩塊的表面細節（目前靠亮度凹凸）、金字塔遠看仍偏平（750 m 外石塊紋理不可見）。
- 未決：三日凌空（片中窗內無三顆太陽同時近距離的時刻，t≈25 有三顆距離 0.75~0.93 的時段可另取時間窗）。
