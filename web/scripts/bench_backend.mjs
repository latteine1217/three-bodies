// 雙後端 A/B：同一視角分別在 WebGL 版與 WebGPU 版固定狀態，逐輪交錯量測，並比對同一幀的畫面。
// 用法：node scripts/bench_backend.mjs <WebGL 位址> <WebGPU 位址> [--scene simulator] [--views day,night] [--rounds 5] [--frames 30]
//        [--w 1920] [--h 1080] [--max 1.05] [--out <資料夾>] [--no-bench] [--no-shots]
// 兩個位址各自由 `vite --port <埠> --strictPort` 提供；量測時 GPU 上不能有其他工作，否則數字無效。
//
// 計時公平性：
// - 兩邊都是「同步 → 連續提交 N 幀 → 同步一次」，總時間 ÷ N。CPU 提交與 GPU 執行可以重疊，量到的是穩態吞吐，不含逐幀等待的往返延遲。
// - 同步各用該後端真正等 GPU 完成的方法：WebGL 讀回 1 像素（Chrome/ANGLE 的 gl.finish 不保證等待），WebGPU 用 queue.onSubmittedWorkDone()。
//   空同步的耗時另外列出（sync），它只除以 N 計入，遠小於一幀。
// - 頁面自己的 requestAnimationFrame 迴圈停用，GPU 上只有被計時的幀；每輪輪流先後，讓溫度與時脈漂移平均落在兩邊。
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { buildPreset, encodeConfigHash } from '../src/scenes/simulator/presets.js';
import { DEFAULTS } from '../src/scenes/chaotic_era/nbody.js';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    scene: { type: 'string', default: 'simulator' }, views: { type: 'string' },
    rounds: { type: 'string', default: '5' }, frames: { type: 'string', default: '30' },
    w: { type: 'string', default: '1920' }, h: { type: 'string', default: '1080' },
    max: { type: 'string', default: '1.05' }, out: { type: 'string', default: 'bench_out' },
    bench: { type: 'boolean', default: true }, shots: { type: 'boolean', default: true },
  },
});
if (positionals.length !== 2) throw new Error('需要兩個位址：<WebGL 位址> <WebGPU 位址>');
const W = +opt.w, H = +opt.h, ROUNDS = +opt.rounds, FRAMES = +opt.frames, MAX = +opt.max;
const SIDES = [{ name: 'WebGL', base: positionals[0] }, { name: 'WebGPU', base: positionals[1] }];

// ---- 場景與視角 ----
// 每個場景提供 views：{ 名稱: { query, hash?, ...給 setup 的資料 } } 與在頁面內執行的 setup(view)。
// setup 把狀態固定好，並設定 window.__bench.frame(i)（畫第 i 幀）；只能用兩個後端共有的 window.trisolaris 介面。

// 全食：S1 在 S2 正後方，觀測者在行星背側，t = 0
const zero3 = () => [0, 0, 0];
const ECLIPSE = encodeConfigHash({
  init: { mass: [1, 1, 1], temp: [6000, 5000, 4000], pos: [[2, 0, 0], [0.3, 0, 0], [0, -4, 0], [0, 0, 0]], vel: [0, 0, 0, 0].map(zero3) },
  params: { ...DEFAULTS, contain: false }, observer: { spinScale: 4, latDeg: -60 },
});
const preset = (id) => { const p = buildPreset(id); return encodeConfigHash({ init: p.init, params: p.params, observer: p.observer, preset: id }); };
const CHAOS = preset('chaotic_era'), THREE_SUNS = preset('three_suns');

// t：推進到的模擬時間；look：'sun' 面向最高的太陽，或 [方位角, 仰角]（度，0 = 北、90 = 東）；run：量測時推演照常進行；walk：每幀前進的公尺數
const SIMULATOR = {
  space: { cfg: CHAOS, t: 6, view: 'space' },
  day: { cfg: CHAOS, t: 1.28, look: [40, 2], run: true },
  night: { cfg: THREE_SUNS, t: 0.412, look: [40, 8] },
  sunrise: { cfg: THREE_SUNS, t: 0.454, look: 'sun' },
  moving: { cfg: CHAOS, t: 1.28, look: [40, 2], walk: 0.05 },
  paused: { cfg: CHAOS, t: 1.28, look: [220, 0] },
  eclipse: { cfg: ECLIPSE, t: 0, look: 'sun', pitch: 25 },
  giant_hot: { cfg: THREE_SUNS, t: 2.98, look: 'sun', pitch: 25 },
  snow: { cfg: CHAOS, t: 8.32, look: [40, 0] },
};
for (const v of Object.values(SIMULATOR)) Object.assign(v, { query: `scene=simulator&view=${v.view ?? 'ground'}`, hash: `cfg=${v.cfg}` });

function setupSimulator(v) {
  const T = window.trisolaris, D = T.debug, DEG = Math.PI / 180;
  if (!v.run) document.querySelector('[data-act="run"]').click();
  // 1× 速度下天空每幀轉 2.6°，量測到一半就天黑；降到千分之一，推演與陰影仍每幀更新，畫面維持同一時刻
  else document.querySelector('#speed').replaceChildren(new Option('bench', '0.001', true, true));
  if (v.t > 0) D.advance(v.t);
  let place = () => {};
  if (D.view === 'ground') {
    T.renderFrame(1);   // 讓 groundState 反映推進後的天空
    const cam = D.ground.player.camera, s = D.groundState;
    let [az, el] = v.look === 'sun' ? [0, 0] : v.look;
    if (v.look === 'sun') {
      const top = s.sunDir.reduce((a, b) => (b.y > a.y ? b : a));
      az = Math.atan2(top.x, -top.z) / DEG;
      el = v.pitch ?? Math.max(top.y > 0 ? Math.asin(top.y) / DEG * 0.5 : 0, 4);
    }
    const yaw = -az * DEG;
    place = (i) => {
      const x = -Math.sin(yaw) * v.walk * i || 0, z = -Math.cos(yaw) * v.walk * i || 0;
      cam.position.set(x, D.ground.player.groundAt(x, 50, z) + 1.65, z);
      cam.rotation.set(el * DEG, yaw, 0, 'YXZ');
    };
  }
  let n = 0;
  window.__bench = { frame: () => { place(v.walk ? n++ % 600 : 0); T.renderFrame(1); } };
}

// 固定時間軸場景：錄影模式直接指定影格。兩個位址都還是 WebGL 時，結果就是工具本身的雜訊水準
const recordScene = (id, frames) => ({
  views: Object.fromEntries(frames.map((f) => [`f${f}`, { query: `scene=${id}&record&w=${W}&h=${H}`, f }])),
  setup: (v) => { window.__bench = { frame: () => window.trisolaris.renderFrame(v.f) }; },
});

// 亂紀元：錄影模式的代表影格（景深開啟；mb 未寫的是 1），加上推演沙盒的互動模式。
// 影片裡沒有三顆太陽同時高掛又都入鏡的影格：three_suns 取三顆都在畫面內、最低一顆仰角 13° 的 f1407
const ceFrame = (f, extra = '', mb = 1) => ({ query: `scene=chaotic_era&record&w=${W}&h=${H}&mb=${mb}${extra}`, f });
const CHAOTIC_ERA = {
  ground: ceFrame(900), ground_hot: ceFrame(2500), space: ceFrame(900, '&view=space'),
  sunrise: ceFrame(774), giant: ceFrame(885), snow: ceFrame(1882), flying: ceFrame(1700), eclipse: ceFrame(478), three_suns: ceFrame(1407),
  night: ceFrame(1661), mb: ceFrame(900, '', 8), mb_stars: ceFrame(1661, '', 8),
  sandbox_space: { query: 'scene=chaotic_era&frame=300&view=space', f: 300, sandbox: true },
  sandbox_ground: { query: 'scene=chaotic_era&frame=300', f: 300, sandbox: true },
};
async function setupChaoticEra(v) {
  const T = window.trisolaris;
  if (v.sandbox) {
    while (!document.querySelector('#sandbox-open').onclick) await new Promise((ok) => { setTimeout(ok, 50); });   // 介面晚於場景就緒
    // 理由同模擬器：推演照常每幀進行，但慢到量測期間畫面維持同一時刻
    document.querySelector('#speed').replaceChildren(new Option('bench', '0.001', true, true));
    document.querySelector('#sandbox-open').click();
    document.querySelector('[data-preset=figure8]').click();
    document.querySelector('[data-act=go]').click();
    T.debug.sandbox.advance(1.5);
  }
  window.__bench = { frame: () => T.renderFrame(v.f) };
}

// 人列計算機：六個錄影幀，加一組自由視角（非錄影頁：沒有景深，從面板的「陣中」位置以 1.7 m 眼高前進，fov 70°）。renderFrame 一律走電影鏡頭，因此改寫兩個後端共有的 shots.place 來擺自由視角的鏡頭；時間固定在全陣運算中
const HUMAN_COMPUTER = recordScene('human_computer', [120, 720, 1650, 2760, 3000, 3500]);
HUMAN_COMPUTER.views.free = { query: 'scene=human_computer', f: 3000, walk: 0.05 };
HUMAN_COMPUTER.setup = (v) => {
  const T = window.trisolaris;
  if (!v.walk) { window.__bench = { frame: () => T.renderFrame(v.f) }; return; }
  const { camera, shots } = T.debug, HALF = 3240, S = 1.2, x = -HALF + 2792 * S;   // index.js 的 ranks：四名士兵之間的格線交點
  let n = 0;
  shots.place = () => {
    const k = v.walk * (n++ % 600) / Math.hypot(90 - x, 80 - 25 * S), z0 = HALF - 25 * S;
    camera.position.set(x + (90 - x) * k, 1.7, z0 + (HALF - 80 - z0) * k);
    camera.fov = 70; camera.updateProjectionMatrix();
    camera.lookAt(90, 1.5, HALF - 80);
  };
  window.__bench = { frame: () => T.renderFrame(v.f) };
};
const SCENES = {
  simulator: { views: SIMULATOR, setup: setupSimulator },
  chaotic_era: { views: CHAOTIC_ERA, setup: setupChaoticEra },
  human_computer: HUMAN_COMPUTER,
};
const scene = SCENES[opt.scene];
if (!scene) throw new Error(`未知場景 ${opt.scene}（可用：${Object.keys(SCENES)}）`);
const names = opt.views ? opt.views.split(',') : Object.keys(scene.views);
for (const n of names) if (!scene.views[n]) throw new Error(`未知視角 ${n}（可用：${Object.keys(scene.views)}）`);

// ---- 頁面端 ----
const SETTLE = 60;   // 固定狀態後先畫的幀數：曝光、環境貼圖與著色器編譯就緒

function installSync() {
  const canvas = document.querySelector('#view'), T = window.trisolaris;
  if (T.backend?.isWebGPUBackend) window.__bench.sync = T.gpuSync;
  else {
    const gl = canvas.getContext('webgl2'), px = new Uint8Array(4);
    window.__bench.sync = async () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
  }
}
async function drawFrames(n) {
  const B = window.__bench;
  await B.sync();
  const t = performance.now();
  for (let i = 0; i < n; i++) B.frame();
  await B.sync();
  return (performance.now() - t) / n;
}
async function emptySync() {
  const t = performance.now();
  for (let i = 0; i < 20; i++) await window.__bench.sync();
  return (performance.now() - t) / 20;
}
// 畫一幀並在同一個 task 內取出畫布內容（之後繪圖緩衝可能已交給合成器）
const capture = () => { window.__bench.frame(); return document.querySelector('#view').toDataURL('image/png'); };

// 逐通道比對兩張 PNG（sRGB 8-bit）：平均絕對差、任一通道差 > 10 的像素比例、PSNR；並排圖與放大 8 倍的差異圖
async function compare([a, b]) {
  const load = async (u) => createImageBitmap(await (await fetch(u)).blob());
  const [ia, ib] = await Promise.all([load(a), load(b)]);
  if (ia.width !== ib.width || ia.height !== ib.height) throw new Error(`尺寸不同：${ia.width}x${ia.height} 與 ${ib.width}x${ib.height}`);
  const w = ia.width, h = ia.height;
  const ctx = (cw) => new OffscreenCanvas(cw, h).getContext('2d', { willReadFrequently: true });
  const read = (im) => { const c = ctx(w); c.drawImage(im, 0, 0); return c.getImageData(0, 0, w, h).data; };
  const pa = read(ia), pb = read(ib), out = new ImageData(w, h);
  let sum = 0, sq = 0, big = 0, ma = 0, mb = 0;
  for (let i = 0; i < pa.length; i += 4) {
    let top = 0;
    for (let k = 0; k < 3; k++) {
      const d = Math.abs(pa[i + k] - pb[i + k]);
      sum += d; sq += d * d; top = Math.max(top, d); ma += pa[i + k]; mb += pb[i + k];
      out.data[i + k] = Math.min(d * 8, 255);
    }
    out.data[i + 3] = 255;
    if (top > 10) big++;
  }
  const n = w * h * 3;
  const url = async (c) => new Promise((ok) => { c.canvas.convertToBlob({ type: 'image/png' }).then((bl) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(bl); }); });
  const side = ctx(w * 2); side.drawImage(ia, 0, 0); side.drawImage(ib, w, 0);
  const diff = ctx(w); diff.putImageData(out, 0, 0);
  return { mad: sum / n, over10: big / (w * h), psnr: sq ? 10 * Math.log10(255 * 255 / (sq / n)) : Infinity, meanA: ma / n, meanB: mb / n, side: await url(side), diff: await url(diff) };
}

// ---- 執行 ----
const median = (v) => { const s = [...v].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const save = (name, url) => writeFileSync(`${opt.out}/${name}`, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
mkdirSync(opt.out, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const problems = [], report = [];

async function open(side, view, name) {
  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const note = (m) => problems.push(`${name}/${side.name}: ${m}`);
  page.on('pageerror', (e) => note(e.message));
  page.on('console', (m) => { if (m.type() === 'error') note(m.text()); });
  await page.addInitScript(() => { window.requestAnimationFrame = () => 0; });
  await page.goto(`${side.base.replace(/\/$/, '')}/?${view.query}${view.hash ? `#${view.hash}` : ''}`);
  await page.waitForFunction(() => window.trisolaris || document.body.dataset.backendError, null, { timeout: 180000, polling: 100 });   // 預設以 rAF 輪詢，這裡 rAF 已停用
  const failed = await page.evaluate(() => document.body.dataset.backendError);
  if (failed) throw new Error(`${side.name}：${failed}`);
  await page.evaluate(scene.setup, view);
  await page.evaluate(installSync);
  await page.evaluate(drawFrames, SETTLE);
  return page;
}

console.log(`=== ${opt.scene} ${W}x${H} dpr 1，${ROUNDS} 輪 × ${FRAMES} 幀（ms/frame）===`);
for (const name of names) {
  const pages = [];
  for (const side of SIDES) pages.push(await open(side, scene.views[name], name));
  const row = { view: name };
  if (opt.shots) {
    const shots = [];
    for (const [i, p] of pages.entries()) { shots.push(await p.evaluate(capture)); save(`${name}_${SIDES[i].name.toLowerCase()}.png`, shots[i]); }
    const { side, diff, ...stat } = await pages[0].evaluate(compare, shots);
    save(`${name}_side.png`, side); save(`${name}_diff_x8.png`, diff);
    Object.assign(row, stat);
    console.log(`${name.padEnd(10)} 畫面  平均差 ${stat.mad.toFixed(3)}  >10 ${(stat.over10 * 100).toFixed(2)}%  PSNR ${stat.psnr.toFixed(1)} dB  平均亮度 ${stat.meanA.toFixed(1)} / ${stat.meanB.toFixed(1)}`);
  }
  if (opt.bench) {
    const ms = [[], []];
    row.sync = [await pages[0].evaluate(emptySync), await pages[1].evaluate(emptySync)];
    for (let r = 0; r < ROUNDS; r++) for (const i of r % 2 ? [1, 0] : [0, 1]) ms[i].push(await pages[i].evaluate(drawFrames, FRAMES));
    const [a, b] = ms.map(median);
    Object.assign(row, { webgl: ms[0], webgpu: ms[1], medians: [a, b], ratio: b / a });
    for (const [i, s] of SIDES.entries()) console.log(`${name.padEnd(10)} ${s.name.padEnd(6)} ${ms[i].map((x) => x.toFixed(2)).join(' ')}  中位數 ${[a, b][i].toFixed(2)}  sync ${row.sync[i].toFixed(2)} ms`);
    console.log(`${name.padEnd(10)} WebGPU/WebGL ${row.ratio.toFixed(3)}  ${row.ratio <= MAX ? 'PASS' : 'FAIL'}（門檻 ${MAX}）`);
  }
  report.push(row);
  for (const p of pages) await p.close();
}
await browser.close();
writeFileSync(`${opt.out}/report.json`, JSON.stringify({ scene: opt.scene, W, H, ROUNDS, FRAMES, MAX, report, problems }, null, 1));
for (const p of new Set(problems)) console.log(`[console error] ${p}`);
const slow = report.filter((r) => r.ratio > MAX).map((r) => r.view);
console.log(`=== 結果：console／validation error ${problems.length}，超過門檻的視角 ${slow.length ? slow.join(', ') : '無'}；圖與 report.json 在 ${opt.out} ===`);
process.exitCode = problems.length || slow.length ? 1 : 0;
