// 三體模擬器的實際播放體感：WebGL 版與 WebGPU 版輪流開新瀏覽器，量首頁載入、第一次切到地表的等待、進地表後 3 秒的卡頓、穩定後 fps。
// 用法：node scripts/bench_realtime.mjs <WebGL 位址> <WebGPU 位址> [對照的舊版 WebGPU 位址] [--rounds 3] [--modes fresh,cached,fps]
//        [--only webgl|webgpu|old] [--uncapped] [--trace] [--out report.json]
// 位址各自由 `vite --port <埠> --strictPort` 提供；GPU 上不能有其他工作。與 bench_backend.mjs（固定視角的吞吐量）互補。
//
// 模式：
// - fresh：限幀（與一般使用者相同），每輪用新的瀏覽器 profile，並把著色器裡的小數常數乘上每輪不同的 1 + 1e-5 量級。
//   macOS 的 Metal 另有以 App 為單位的系統快取，不隨 profile 清除；只換 profile 時，第二輪起就不是第一次造訪的使用者看到的時間。
// - cached：限幀，不改常數、沿用同一個 profile 再開一次（先暖機一次，不計入）。
// - fps：不限幀，直接從地表啟動（?view=ground），量穩定後的地表與太空 fps。
// fresh、cached 一定要限幀才有意義：解除限幀後太空畫面以兩百多 fps 空轉，同一份 50 MB 素材的下載由約 0.5 秒變成數十秒，
// 量到的是下載被餓死，而且算圖越快的一方越吃虧。--uncapped 可重現這個現象。
// 等待時間從按下按鈕算到地表第一幀送出（含那一幀在主執行緒的停頓）；之後 3 秒的逐幀間隔另計。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    rounds: { type: 'string', default: '3' }, modes: { type: 'string', default: 'fresh,cached,fps' },
    only: { type: 'string' }, trace: { type: 'boolean', default: false }, uncapped: { type: 'boolean', default: false }, out: { type: 'string' },
    settle: { type: 'string', default: '3000' },   // 按下切換前在太空停留的時間（ms）
  },
});
if (positionals.length < 2 || positionals.length > 3) throw new Error('需要位址：<WebGL 位址> <WebGPU 位址> [舊版 WebGPU 位址]');
const ROUNDS = +opt.rounds, MODES = opt.modes.split(',');
for (const m of MODES) if (!['fresh', 'cached', 'fps'].includes(m)) throw new Error(`未知模式 ${m}（可用：fresh, cached, fps）`);
const SIDES = [['webgl', 'WebGL'], ['webgpu', 'WebGPU'], ['old', 'WebGPU 舊']].slice(0, positionals.length)
  .map(([id, name], i) => ({ id, name, base: positionals[i].replace(/\/$/, '') })).filter((s) => !opt.only || s.id === opt.only);
if (!SIDES.length) throw new Error(`未知後端 ${opt.only}（可用：webgl, webgpu, old）`);

// ---- 頁面端 ----
// 每輪讓著色器內容略有不同，避開系統的 Metal 快取。只動三位以上小數的常數，相對變化 1e-5，畫面看不出差別
function saltShaders(salt) {
  const k = 1 + salt * 1e-5;
  const edit = (s) => s.replace(/\b\d+\.\d{3,}(?![\d.eE])/g, (x) => (x * k).toPrecision(9).replace(/e.*/, ''));
  if (window.GPUDevice) {
    const make = GPUDevice.prototype.createShaderModule;
    GPUDevice.prototype.createShaderModule = function (d) { return make.call(this, { ...d, code: edit(d.code) }); };
  }
  const src = WebGL2RenderingContext.prototype.shaderSource;
  WebGL2RenderingContext.prototype.shaderSource = function (sh, s) { return src.call(this, sh, edit(s)); };
}
// --trace：記錄時間花在哪裡（下載、進度文字、主執行緒長工作、pipeline／program 建立）
function traceCalls() {
  const T = window.__trace = { long: [], labels: [], pipelines: [], modules: [] };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) T.long.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: true });
  const wrap = (proto, name, list, label) => {
    const fn = proto[name];
    proto[name] = function (...a) {
      const t = performance.now(), r = fn.apply(this, a), row = [t, performance.now() - t, name, label?.(a) ?? ''];
      list.push(row);
      if (r instanceof Promise) r.then(() => { row[4] = performance.now() - t; }, () => {});
      return r;
    };
  };
  if (window.GPUDevice) {
    for (const n of ['createRenderPipeline', 'createRenderPipelineAsync']) wrap(GPUDevice.prototype, n, T.pipelines, ([d]) => `${d.label ?? ''} x${d.multisample?.count ?? 1}`);
    wrap(GPUDevice.prototype, 'createShaderModule', T.modules, ([d]) => `${d.label ?? ''} ${d.code.length}`);
  }
  wrap(WebGL2RenderingContext.prototype, 'linkProgram', T.pipelines);
  for (const n of ['getProgramParameter', 'getProgramInfoLog', 'getShaderInfoLog']) wrap(WebGL2RenderingContext.prototype, n, T.modules);
  const text = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent');
  Object.defineProperty(Node.prototype, 'textContent', { ...text, set(v) { if (/地表|地形|著色器|就緒|查表|預先/.test(v)) T.labels.push([performance.now(), String(v)]); text.set.call(this, v); } });
}
const frameStats = (d) => {
  const s = [...d].sort((a, b) => a - b), sum = d.reduce((a, b) => a + b, 0);
  return { fps: 1000 * d.length / sum, p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s.at(-1) };
};
// 量 ms 毫秒內相鄰 rAF 的間隔
const sample = (page, ms) => page.evaluate((ms) => new Promise((ok) => {
  const d = [];
  let first, last;
  const f = (t) => {
    if (first === undefined) first = t; else d.push(t - last);
    last = t;
    if (t - first < ms) requestAnimationFrame(f); else ok(d);
  };
  requestAnimationFrame(f);
}), ms).then(frameStats);
// 按下切換按鈕，回傳等待時間、等待中太空畫面的最慢幀、地表第一幀之後 3 秒的逐幀間隔
const enterGround = (page) => page.evaluate(() => new Promise((ok) => {
  const D = window.trisolaris.debug, waiting = [], after = [];
  const t0 = performance.now();
  let last, entered, tEnter;
  const f = () => {
    const t = performance.now();
    if (last !== undefined) (entered ? after : waiting).push(t - last);
    last = t;
    if (!entered && D.view === 'ground' && D.ground) { entered = true; tEnter = t; }
    if (entered && t - tEnter >= 3000) ok({ t0, wait: tEnter - t0, waiting, after });
    else requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
  document.querySelector('#view-toggle').click();
}));

// ---- 執行 ----
async function run(side, profile, { salt = 0, uncapped = opt.uncapped, steady = false } = {}) {
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: true, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2,
    args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', ...(uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [])],
  });
  const problems = [];
  try {
    const page = ctx.pages()[0] ?? await ctx.newPage();
    page.setDefaultTimeout(300000);
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    if (salt) await page.addInitScript(saltShaders, salt);
    if (opt.trace) await page.addInitScript(traceCalls);
    const t = Date.now();
    await page.goto(`${side.base}/?scene=simulator${steady ? '&view=ground' : ''}`);
    await page.waitForFunction(() => document.body.dataset.backendError || (document.body.classList.contains('ready') && window.trisolaris?.debug?.sim));
    const failed = await page.evaluate(() => document.body.dataset.backendError);
    if (failed) throw new Error(`${side.name}：${failed}`);
    const home = Date.now() - t;
    if (steady) {
      await page.waitForTimeout(5000);
      const ground = await sample(page, 6000);
      await page.click('#view-toggle');
      await page.waitForFunction(() => window.trisolaris.debug.view === 'space');
      await page.waitForTimeout(2000);
      return { spaceFps: (await sample(page, 4000)).fps, groundFps: ground.fps, problems };
    }
    await page.waitForTimeout(+opt.settle);
    const g = await enterGround(page), enter = frameStats(g.after);
    const trace = opt.trace ? await page.evaluate(() => ({ ...window.__trace, res: performance.getEntriesByType('resource').map((e) => [e.startTime, e.duration, e.name.split('/').pop(), e.transferSize]) })) : undefined;
    return { home, wait: g.wait, waitMax: Math.max(...g.waiting), enterMax: enter.max, enterP95: enter.p95, t0: g.t0, trace, problems };
  } finally {
    await ctx.close();
  }
}

const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const ENTER = [
  ['home', '首頁載入 s', 1e-3], ['wait', '切地表等待 s', 1e-3], ['waitMax', '等待中最慢幀 s', 1e-3],
  ['enterMax', '進地表 3 s 最慢幀 s', 1e-3], ['enterP95', '進地表 3 s p95 ms', 1],
];
const STEADY = [['spaceFps', '太空 fps', 1], ['groundFps', '地表 fps', 1]];
const TITLE = { fresh: '無快取（新 profile）', cached: '有快取（同一 profile 再開）', fps: '穩定後 fps' };
const profiles = new Set();
const newProfile = () => { const d = mkdtempSync(join(tmpdir(), 'bench-realtime-')); profiles.add(d); return d; };
const drop = (d) => { rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); profiles.delete(d); };
const report = {}, problems = [];
// 先讓兩個伺服器各讀一次大檔：素材第一次從磁碟讀取可能要數十秒，不是要比較的東西
for (const s of SIDES) for (const f of ['scene.glb', 'ground_height.bin', 'terrain_maps.bin', 'rocks.glb', 'rocks.bin']) await (await fetch(`${s.base}/scenes/chaotic_era/${f}`)).arrayBuffer();
try {
  for (const mode of MODES) {
    const cols = mode === 'fps' ? STEADY : ENTER, uncapped = mode === 'fps' || opt.uncapped;
    const line = (get) => cols.map(([k, label, f]) => `${label} ${(get(k) * f).toFixed(2)}`).join('  ');
    const warm = mode === 'cached' ? SIDES.map(newProfile) : null;
    if (warm) for (const [i, s] of SIDES.entries()) await run(s, warm[i]);
    const rows = report[mode] = Object.fromEntries(SIDES.map((s) => [s.id, []]));
    console.log(`=== ${TITLE[mode]}，1440x900 dpr 2，${uncapped ? '不限幀' : '限幀'}，${ROUNDS} 輪 ===`);
    for (let r = 0; r < ROUNDS; r++) {
      for (let k = 0; k < SIDES.length; k++) {
        const i = (r + k) % SIDES.length, side = SIDES[i];   // 每輪換一邊先跑
        const profile = warm ? warm[i] : newProfile();
        const row = await run(side, profile, { salt: mode === 'fresh' ? 1 + Math.floor(Math.random() * 99) : 0, uncapped, steady: mode === 'fps' });
        if (!warm) drop(profile);
        rows[side.id].push(row);
        for (const m of row.problems) problems.push(`${mode}/${side.name}: ${m}`);
        console.log(`${side.name.padEnd(8)} #${r + 1}  ${line((c) => row[c])}`);
      }
    }
    const med = (id, k) => median(rows[id].map((x) => x[k]));
    for (const s of SIDES) console.log(`${s.name.padEnd(8)} 中位數  ${line((c) => med(s.id, c))}`);
    // 門檻：等待與卡頓不比 WebGL 差（只以 fresh 決定結束碼）；fps 不低於舊版（5% 內視為量測雜訊）
    const judge = (label, ok, fatal = true) => { console.log(`${mode} ${label}  ${ok ? 'PASS' : 'FAIL'}`); if (!ok && fatal) process.exitCode = 1; };
    if (rows.webgl && rows.webgpu && mode !== 'fps') {
      for (const [k, label] of [['wait', '切地表等待'], ['enterMax', '進地表 3 s 最慢幀']]) judge(`${label}：WebGPU ≤ WebGL`, med('webgpu', k) <= med('webgl', k), mode === 'fresh');
    }
    if (rows.webgpu && rows.old && mode === 'fps') for (const [k, label] of STEADY) judge(`${label}：不低於舊版`, med('webgpu', k) >= med('old', k) * 0.95);
  }
} finally {
  for (const d of profiles) drop(d);
}
if (opt.out) writeFileSync(opt.out, JSON.stringify({ rounds: ROUNDS, report, problems }, null, 1));
for (const p of new Set(problems)) console.log(`[console error] ${p}`);
if (problems.length) process.exitCode = 1;
