// 交錯 A/B 效能剖析：同一頁內輪流切換設定，每輪每設定 30 幀（最後讀回 1 像素同步），取 5 輪中位數。
// 用法：node scripts/bench.mjs [W H 起始幀]；量測時 GPU 上不能有其他工作（例如 Blender 算圖），否則數字無效
import { chromium } from 'playwright';
const W = +(process.argv[2] || 1920), H = +(process.argv[3] || 1080);
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: W, height: H } });
await p.goto(`${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=chaotic_era&w=${W}&h=${H}&frame=900`);
await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
const BASE = +(process.argv[4] || 900);
const r = await p.evaluate((BASE) => {
  const d = window.trisolaris.debug, T = d.THREE;
  const gl = d.renderer.getContext(), px = new Uint8Array(4);
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const chunks = [], rocks = [];
  d.scene.traverse((o) => { if (o.name === 'GroundChunk') chunks.push(o); if (o.isInstancedMesh) rocks.push(o); });
  const groundMat = chunks[0].material;
  const plain = new T.MeshStandardMaterial({ color: 0x996644 }); d.csm.setupMaterial(plain);
  const casterState = new Map(); d.scene.traverse((o) => casterState.set(o, o.castShadow));
  const reset = () => {
    d.opts.envEvery = 3; d.composer.passes[1].enabled = true; d.renderer.shadowMap.autoUpdate = true;
    chunks.forEach((c) => { c.visible = true; c.material = groundMat; }); rocks.forEach((r) => (r.visible = true));
  };
  const cfg = {
    full: () => {},
    'env every frame': () => { d.opts.envEvery = 1; },
    'env every 1000': () => { d.opts.envEvery = 1000; },
    'terrain hidden': () => chunks.forEach((c) => (c.visible = false)),
    'rocks hidden': () => rocks.forEach((r) => (r.visible = false)),
    'ground plain mat': () => chunks.forEach((c) => (c.material = plain)),
    'bloom off': () => { d.composer.passes[1].enabled = false; },
    'shadow map frozen': () => { d.renderer.shadowMap.autoUpdate = false; },
  };
  const res = {}; for (const k in cfg) res[k] = [];
  let f = 860;
  for (const k in cfg) { reset(); cfg[k](); for (let i = 0; i < 10; i++) window.trisolaris.renderFrame(BASE + (f++ % 60)); }   // 暖機＋編譯
  for (let round = 0; round < 5; round++) for (const k in cfg) {
    reset(); cfg[k]();
    window.trisolaris.renderFrame(BASE); sync();
    const t = performance.now();
    for (let i = 0; i < 30; i++) window.trisolaris.renderFrame(BASE + (f++ % 60));
    sync();
    res[k].push((performance.now() - t) / 30);
  }
  const out = {};
  for (const k in res) { const v = res[k].sort((a, b) => a - b); out[k] = `median ${v[2].toFixed(1)}  [${v[0].toFixed(0)}..${v[4].toFixed(0)}]`; }
  return out;
}, BASE);
for (const [k, v] of Object.entries(r)) console.log(`${W}x${H} f${BASE} ${k.padEnd(18)} ${v} ms/frame`);
await b.close();
