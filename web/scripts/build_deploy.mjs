// 公開靜態網站打包腳本：輸出可直接部署至 Cloudflare Pages / Vercel / GitHub Pages 的精簡 dist-deploy/。
// 用法：node scripts/build_deploy.mjs [--include-hc] [--out dist-deploy]
// 預設只有三體模擬器（所有單檔皆 < 25 MB），首頁直接進入；加 --include-hc 另打包人列計算機，首頁改為選單。
// 亂紀元電影版不部署：地表共用它的 scenes/chaotic_era/ 素材，但 timeline.json 與 orbits.* 只有電影版需要，不輸出。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const includeHc = args.includes('--include-hc');
const outIdx = args.indexOf('--out');
const outName = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : 'dist-deploy';

const WEB = path.resolve(import.meta.dirname, '..');
const PUB = path.join(WEB, 'public');
const OUT = path.resolve(WEB, outName);

const CE_TEX = [
  'sandy_gravel_02',
  'rock_boulder_cracked',
  'cliff_side',
  'rock_face_03',
  'sandstone_blocks_05',
  'rock_face',
];
const HC_TEX = [
  'dirt', 'aerial_grass_rock', 'brown_mud_dry', 'dry_ground_01',
  'ground100', 'stone_pavers', 'clay_plaster', 'brick_wall_08', 'pavement_01',
  'rough_wood', 'rough_wood_paint', 'clay_roof_tiles_02_grey',
  'rough_linen', 'crepe_satin', 'brown_leather', 'leather_red_02', 'leather_white', 'velour_velvet',
];

const ensureDir = (p) => fs.mkdirSync(p, { recursive: true });
const fmtMB = (b) => `${(b / 1e6).toFixed(2)} MB`;

// 2048×2048×3 RGBA uint8 → 1024×1024×3 RGBA uint8（2×2 盒濾，法線 xy/積沙/凹處/龜裂網保真）
function downsampleTerrainMaps(buf) {
  const src = new Uint8Array(buf);
  const S = 2048, D = 1024;
  const dst = new Uint8Array(D * D * 3 * 4);
  for (let layer = 0; layer < 3; layer++) {
    const sOff = layer * S * S * 4;
    const dOff = layer * D * D * 4;
    for (let y = 0; y < D; y++) {
      const sy0 = (y * 2) * S * 4;
      const sy1 = (y * 2 + 1) * S * 4;
      const dy = y * D * 4;
      for (let x = 0; x < D; x++) {
        const sx0 = x * 8;
        const dx = dOff + dy + x * 4;
        const a = sOff + sy0 + sx0;
        const b = a + 4;
        const c = sOff + sy1 + sx0;
        const d = c + 4;
        for (let k = 0; k < 4; k++) {
          dst[dx + k] = (src[a + k] + src[b + k] + src[c + k] + src[d + k] + 2) >> 2;
        }
      }
    }
  }
  return dst;
}

function writeGzip(srcBuf, dstPath) {
  ensureDir(path.dirname(dstPath));
  const gz = zlib.gzipSync(srcBuf, { level: 9 });
  fs.writeFileSync(dstPath, gz);
  return gz.byteLength;
}

function compressTextureDir(id) {
  const srcDir = path.join(PUB, 'common/textures', id);
  if (!fs.existsSync(srcDir)) return 0;
  const dstDir = path.join(OUT, 'common/textures', id);
  ensureDir(dstDir);
  let bytes = 0;
  for (const name of fs.readdirSync(srcDir)) {
    const src = path.join(srcDir, name);
    const dst = path.join(dstDir, name);
    if (!fs.statSync(src).isFile()) continue;
    if (/\.(jpe?g|png)$/i.test(name)) {
      // macOS sips 縮至 1024px 並以 JPEG quality 80 壓縮，檔名維持原路徑以免改動 shaderlib.js
      execFileSync('/usr/bin/sips', ['-Z', '1024', '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', src, '--out', dst], { stdio: 'ignore' });
    } else {
      fs.copyFileSync(src, dst);
    }
    bytes += fs.statSync(dst).size;
  }
  return bytes;
}

const scenes = includeHc ? 'simulator,human_computer' : 'simulator';
console.log(`=== 建置公開部署版 → ${outName}（scenes: ${scenes}）===`);
fs.rmSync(OUT, { recursive: true, force: true });

// 1. Vite build（只編譯前端程式，不整份複製 323 MB public/）
execFileSync('npx', ['vite', 'build'], {
  cwd: WEB,
  stdio: 'inherit',
  env: { ...process.env, DEPLOY_NO_PUBLIC: '1', DEPLOY_OUT_DIR: outName, DEPLOY_SCENES: scenes },
});

// 2. 共用天空查表
ensureDir(path.join(OUT, 'common'));
for (const f of ['sky_lut.bin', 'sky_lut.json']) {
  fs.copyFileSync(path.join(PUB, 'common', f), path.join(OUT, 'common', f));
}

// 3. 壓縮貼圖
const texIds = includeHc ? [...new Set([...CE_TEX, ...HC_TEX])] : CE_TEX;
let texTotal = 0;
for (const id of texIds) texTotal += compressTextureDir(id);
console.log(`貼圖壓縮完成（${texIds.length} 組）：${fmtMB(texTotal)}`);

// 4. 模擬器地表素材（gzip + 1024 地形貼圖）
const ceSrc = path.join(PUB, 'scenes/chaotic_era');
const ceOut = path.join(OUT, 'scenes/chaotic_era');
ensureDir(ceOut);

const tl = JSON.parse(fs.readFileSync(path.join(ceSrc, 'timeline.json'), 'utf8'));
const assets = {
  scene: 'scene.glb.gz',
  ground_height: 'ground_height.bin.gz',
  rocks_glb: 'rocks.glb.gz',
  rocks_bin: 'rocks.bin.gz',
  terrain_maps: 'terrain_maps_1k.bin.gz',
  terrain_maps_dim: 1024,
};
tl.meta.assets = assets;
fs.writeFileSync(path.join(ceOut, 'ground_meta.json'), JSON.stringify(tl.meta));

const sceneGz = writeGzip(fs.readFileSync(path.join(ceSrc, 'scene.glb')), path.join(ceOut, assets.scene));
const heightGz = writeGzip(fs.readFileSync(path.join(ceSrc, 'ground_height.bin')), path.join(ceOut, assets.ground_height));
const rocksGlbGz = writeGzip(fs.readFileSync(path.join(ceSrc, 'rocks.glb')), path.join(ceOut, assets.rocks_glb));
const rocksBinGz = writeGzip(fs.readFileSync(path.join(ceSrc, 'rocks.bin')), path.join(ceOut, assets.rocks_bin));
const map1k = downsampleTerrainMaps(fs.readFileSync(path.join(ceSrc, 'terrain_maps.bin')));
const mapsGz = writeGzip(map1k, path.join(ceOut, assets.terrain_maps));
console.log(`地表素材壓縮完成：scene=${fmtMB(sceneGz)}, ground_height=${fmtMB(heightGz)}, terrain_maps_1k=${fmtMB(mapsGz)}, rocks=${fmtMB(rocksGlbGz + rocksBinGz)}`);

// 5. 若指定 --include-hc，複製人列計算機素材
if (includeHc) {
  const hcSrc = path.join(PUB, 'scenes/human_computer');
  const hcOut = path.join(OUT, 'scenes/human_computer');
  ensureDir(hcOut);
  for (const f of fs.readdirSync(hcSrc)) {
    const p = path.join(hcSrc, f);
    if (fs.statSync(p).isFile()) fs.copyFileSync(p, path.join(hcOut, f));
  }
}

// 6. 第三方授權聲明（打包後的 JS 不含註解，MIT 要求散布時附上）；.nojekyll 讓 GitHub Pages 原樣提供檔案
const licenses = ['three', 'three-mesh-bvh'].map((name) => {
  const dir = path.join(WEB, 'node_modules', name);
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return `${name} ${version}\n\n${fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8').trim()}\n`;
});
licenses.push(`${fs.readFileSync(path.join(WEB, 'src/scenes/simulator/periodic.LICENSE.txt'), 'utf8').trim()}\n`);   // 週期解初始條件的資料集與原始論文
fs.writeFileSync(path.join(OUT, 'THIRD_PARTY_LICENSES.txt'), licenses.join(`\n${'-'.repeat(72)}\n\n`));
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

// 7. 統計產物大小與單檔上限檢查（Cloudflare Pages 25 MB 限制）
let totalBytes = 0, maxBytes = 0, maxFile = '';
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else {
      const sz = fs.statSync(p).size;
      totalBytes += sz;
      if (sz > maxBytes) { maxBytes = sz; maxFile = path.relative(OUT, p); }
    }
  }
};
walk(OUT);
console.log(`=== 完成 ===\n總大小：${fmtMB(totalBytes)}\n最大單檔：${maxFile} (${fmtMB(maxBytes)})`);
if (!includeHc && maxBytes > 25 * 1024 * 1024) {
  console.error('警告：有單檔超過 25 MB（Cloudflare Pages 上限）');
  process.exit(1);
}
