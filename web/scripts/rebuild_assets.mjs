// 重建一個場景的網頁素材：依序執行該場景的 Blender 建模與匯出，任何一步失敗就停止並以非 0 結束。
// 用法（在 web/ 執行）：npm run rebuild:assets -- <ground|human_computer>
//       BLENDER=/path/to/Blender 可覆寫 Blender 路徑
// 匯出會以 assets/textures/ 整份取代 web/public/common/textures/，所以先核對來源齊全才開始。
// 一律整個場景重建：岩塊與地標的高度取決於地形，只更新一部分會懸空或埋進地裡。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '../..');
const BLENDER = process.env.BLENDER || '/Applications/Blender.app/Contents/MacOS/Blender';

// 每步：[腳本, 先開啟的 .blend（上一步的輸出；省略則從空場景開始）]，皆相對於專案根目錄
const SCENES = {
  ground: [
    ['blender/scenes/chaotic_era/build.py'],
    ['blender/scenes/chaotic_era/export_web.py', 'renders/pov_frames.blend'],
  ],
  human_computer: [
    ['blender/scenes/human_computer/build.py'],
    ['blender/scenes/human_computer/export_web.py', 'renders/human_computer.blend'],
    ['blender/scenes/human_computer/extras.py'],
  ],
};

// 網頁會載入的貼圖 [id, 種類, 尺寸]。Blender 不讀（或只讀一部分），缺了也會顯示重建成功，要在這裡擋；網頁換貼圖時同步修改。
// 人列計算機的建築貼圖不列：build.py、extras.py 會讀，缺檔時該步就失敗
const TEXTURES = {
  // web/src/scenes/chaotic_era/materials_gpu.js（groundTexturesGPU、stoneMaterialGPU、rockMaterialGPU）、ground_gpu.js（mats）
  ground: [
    ...['sandy_gravel_02', 'rock_boulder_cracked', 'cliff_side'].map((id) => [id, ['diff', 'nor_gl'], '2k']),
    ...['sandstone_blocks_05', 'rock_face'].map((id) => [id, ['diff', 'rough', 'nor_gl'], '2k']),
    ['rock_face_03', ['diff', 'rough'], '2k'],
  ],
  // web/src/scenes/human_computer/index.js（ph）、figtex.js（FIG_LAYERS）
  human_computer: [
    ...['dirt', 'aerial_grass_rock', 'brown_mud_dry', 'dry_ground_01'].map((id) => [id, ['diff', 'nor_gl'], '2k']),
    ...['rough_linen', 'crepe_satin', 'brown_leather', 'leather_red_02', 'leather_white', 'velour_velvet'].map((id) => [id, ['diff', 'nor_gl', 'rough'], '1k']),
  ],
};

function fail(msg) {
  console.error(`錯誤：${msg}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const steps = Object.hasOwn(SCENES, args[0] ?? '') ? SCENES[args[0]] : null;
if (args.length !== 1 || !steps) {
  fail(`${args.length ? `不認得的參數「${args.join(' ')}」` : '沒有指定場景'}。用法：npm run rebuild:assets -- <場景>，可用場景：${Object.keys(SCENES).join('、')}`);
}

// 貼圖核對，不符就不動任何檔案
const files = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }) : [])
  .filter((e) => !e.isDirectory() && e.name !== '.DS_Store').map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
const source = new Set(files(path.join(ROOT, 'assets/textures')));
const missing = TEXTURES[args[0]].flatMap(([id, kinds, res]) => kinds.map((k) => path.join(id, `${id}_${k}_${res}.jpg`))).filter((f) => !source.has(f));
const lost = files(path.join(ROOT, 'web/public/common/textures')).filter((f) => !source.has(f));
const list = (title, names) => (names.length ? [`${title}：`, ...names.map((f) => `  ${f}`)] : []);
if (missing.length || lost.length) {
  fail(['assets/textures/ 不完整，沒有執行任何步驟。',
    ...list('網頁需要但缺少（下載清單見 STATUS.md「不進 git 的素材」）', missing),
    ...list('只存在 web/public/common/textures/，重建會刪掉（要保留就複製到 assets/textures/，不要就先刪除）', lost)].join('\n'));
}
fs.mkdirSync(path.join(ROOT, 'renders'), { recursive: true });   // 不進 git，剛 clone 時沒有；Blender 存檔不會自己建

const seconds = (t0) => `${((Date.now() - t0) / 1000).toFixed(0)} 秒`;
const start = Date.now();
steps.forEach(([script, blend], k) => {
  const label = `第 ${k + 1}/${steps.length} 步 ${script}`;
  console.log(`=== ${label} ===`);
  const t0 = Date.now();
  // --python-exit-code：Blender 遇到 Python 例外預設仍回傳 0；必須放在 --python 之前才有效
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', ...(blend ? [blend] : []), '--python-exit-code', '1', '--python', script],
    { cwd: ROOT, stdio: 'inherit' });
  if (r.error) fail(`${label} 無法執行 Blender（${BLENDER}）：${r.error.message}。以環境變數 BLENDER 指定路徑`);
  if (r.status !== 0) fail(`${label} 失敗（${r.signal ? `被 ${r.signal} 中止` : `結束碼 ${r.status}`}），原因見上方 Blender 的輸出；後面的步驟沒有執行`);
  console.log(`=== ${label} 完成，${seconds(t0)} ===`);
});
console.log(`=== ${args[0]} 重建完成，共 ${seconds(start)} ===`);
