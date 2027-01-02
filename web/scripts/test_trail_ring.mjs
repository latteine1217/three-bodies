// 太空視角軌跡的取樣環測試。
// 1. 純 CPU：TrailRing 標出的上傳範圍，套用後 GPU 端的內容與 CPU 相同，上傳量只有新取樣。上傳以替身模擬（依 three 的做法：空的範圍代表整份重傳，上傳後清空）。
// 2. 瀏覽器：真正的 storage buffer 與著色器。用 compute 跑 makeTrailSourceGPU 的同一段展開，讀回每個頂點的位置、切線、時間、側別，
//    與 CPU 參考實作比較。參考實作是改用取樣環之前的 fillTrail，資料由獨立的 NBody 從初值重新推演，不讀模擬器的取樣環。
//    compute 不經過 makeTrailGPU，所以另外把四條軌跡畫進浮點 render target、讀回像素：各天體畫在自己的取樣上、帶子有寬度、亮度隨時間淡出。
// 用法：node scripts/test_trail_ring.mjs [--node]（--node 只跑第 1 部分；其餘需 dev server，HC_URL 可指定位址）
import { chromium } from 'playwright';
import { TRAIL, TRAIL_STRIDE, TrailRing } from '../src/scenes/chaotic_era/space_data.js';
import { STEP } from '../src/scenes/chaotic_era/nbody.js';
import { buildPreset, encodeConfigHash } from '../src/scenes/simulator/presets.js';

const SAMPLE = 20, N = Math.ceil(TRAIL / (SAMPLE * STEP)) + 2;   // 與 simulator/index.js 相同
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };

// ---- 1. 純 CPU ----
{
  const n = 7;
  const make = () => {
    const attr = { array: new Float32Array(n * TRAIL_STRIDE), updateRanges: [], clearUpdateRanges() { this.updateRanges.length = 0; }, addUpdateRange(start, count) { this.updateRanges.push({ start, count }); } };
    const ring = new TrailRing(attr), gpu = new Float32Array(attr.array.length), log = [];
    const upload = () => {
      if (!attr.needsUpdate) return 0;
      const ranges = attr.updateRanges.length ? attr.updateRanges : [{ start: 0, count: gpu.length }];
      let sent = 0;
      for (const { start, count } of ranges) { gpu.set(attr.array.subarray(start, start + count), start); sent += count; }
      attr.clearUpdateRanges(); attr.needsUpdate = false;
      return sent / TRAIL_STRIDE;
    };
    let id = 0;
    const next = () => Array.from({ length: 12 }, (_, i) => ++id * 100 + i);
    const reset = () => { const x = next(); ring.reset(x); log.length = 0; for (let i = 0; i < n; i++) log.push(x); };
    const push = () => { const x = next(); ring.push(x); log.shift(); log.push(x); };
    const same = () => gpu.every((v, i) => v === attr.array[i]) && log.every((x, i) => [0, 1, 2, 3].every((b) => { const o = ring.offset(i) + b * 4; return gpu[o] === x[b * 3] && gpu[o + 1] === x[b * 3 + 2] && gpu[o + 2] === -x[b * 3 + 1]; }));
    return { attr, reset, push, upload, same };
  };
  const bad = [];
  // 每個起始位置 × 一次上傳前的取樣數（含跨圈、剛好一圈、超過一圈）
  for (let at = 0; at < n; at++) for (let k = 1; k <= 2 * n + 1; k++) {
    const r = make(); r.reset(); r.upload();
    for (let i = 0; i < at; i++) r.push();
    r.upload();
    for (let i = 0; i < k; i++) r.push();
    const pieces = r.attr.updateRanges.length, sent = r.upload();
    if (!r.same() || sent !== Math.min(k, n) || pieces > 2) bad.push({ at, k, sent, pieces });
  }
  check('上傳範圍：任意起點與取樣數，只傳新取樣且最多兩段', bad.length === 0, bad.length ? JSON.stringify(bad.slice(0, 5)) : `${n * (2 * n + 1)} 組`);
  const r = make(), lost = [];
  r.reset(); for (let i = 0; i < 3; i++) r.push(); r.upload();
  if (!r.same()) lost.push('重設後未上傳就取樣');
  for (let i = 0; i < 2; i++) r.push(); r.reset(); r.push(); r.upload();
  if (!r.same()) lost.push('取樣後未上傳就重設');
  let seed = 1; const rnd = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  for (let i = 0; i < 20000; i++) { const q = rnd(); if (q < 0.01) r.reset(); else if (q < 0.6) r.push(); else { r.upload(); if (!r.same()) { lost.push(`隨機第 ${i} 步`); break; } } }
  check('上傳範圍：延後上傳、重設交錯與隨機序列都不漏資料', lost.length === 0, lost.join('、'));
}
if (process.argv.includes('--node')) { console.log(failed ? `${failed} 項失敗` : '全部通過'); process.exit(failed ? 1 : 0); }

// ---- 2. 瀏覽器 ----
const BASE = (process.env.HC_URL ?? 'http://localhost:5173').replace(/\/$/, '');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const errs = [], worst = { pos: 0, px: 0, angle: 0, tanRel: 0, time: 0 };

async function install() {
  // 場景用的同一份 three/tsl：vite 給的網址帶版本參數，從轉換後的場景原始碼取得，否則會載入另一份實例
  const TSL = await import(/["']([^"']*three_tsl[^"']*)["']/.exec(await (await fetch('/src/scenes/chaotic_era/space_gpu.js')).text())[1]);
  const { NBody } = await import('/src/scenes/chaotic_era/nbody.js');
  const { debug: D } = window.trisolaris, { trail, renderer, stage, THREE } = D, { ring, samples: N } = trail;
  const { Fn, storage, instanceIndex, uint, vec4 } = TSL, SAMPLE = 20, STEP = 1e-4, DT = SAMPLE * STEP;
  const meshes = stage.source.group.children.filter((o) => o.geometry?.index?.count === (N - 1) * 6);
  // 展開後的頂點寫進 out：每個頂點兩個 vec4（位置＋時間、切線＋側別）
  const probes = [0, 1, 2, 3].map((body) => {
    const out = new THREE.StorageBufferAttribute(new Float32Array(N * 2 * 8), 4), dst = storage(out, 'vec4');
    const node = Fn(() => {
      const p = trail.vertex(instanceIndex, uint(body));
      dst.element(instanceIndex.mul(2)).assign(vec4(p.position, p.time));
      dst.element(instanceIndex.mul(2).add(1)).assign(vec4(p.tangent, p.side));
    })().compute(N * 2);
    return { out, node };
  });
  // 改用取樣環之前的 fillTrail，逐行照抄
  const fillTrail = ({ pos, tan, info }, { t0, dt, data }, body) => {
    const p = (i, k) => data[(Math.min(Math.max(i, 0), N - 1) * 4 + body) * 3 + k];
    for (let i = 0; i < N; i++) for (let s = 0; s < 2; s++) {
      for (let k = 0; k < 3; k++) { pos[i * 6 + s * 3 + k] = p(i, k); tan[i * 6 + s * 3 + k] = (p(i + 1, k) - p(i - 1, k)) / dt; }
      info[i * 4 + s * 2] = t0 + i * dt;
      info[i * 4 + s * 2 + 1] = s * 2 - 1;
    }
  };
  // 從初值重新推演到同一步，照原本的方式整份搬移
  let cache = null;
  const track = () => {
    const { sim, config } = D;
    if (!cache || cache.config !== config || cache.ref.steps > sim.steps) {
      const ref = new NBody(config.init, config.params), rows = [], row = () => [0, 1, 2, 3].flatMap((i) => [ref.x[i * 3], ref.x[i * 3 + 2], -ref.x[i * 3 + 1]]);
      cache = { config, ref, rows, row, first: row() };
    }
    const { ref, rows, row, first } = cache;
    while (ref.steps < sim.steps) {
      for (let k = 0; k < ref.sub; k++) ref.step();
      if (ref.collision || ref.imprecise()) break;
      if (ref.steps % (SAMPLE * ref.sub) === 0) rows.push(row());
    }
    const shown = rows.slice(-N), data = new Float32Array([...Array(N - shown.length).fill(first), ...shown].flat());
    return { t0: (rows.length - N + 1) * SAMPLE * STEP, dt: DT, data, taken: rows.length, same: ref.steps === sim.steps };
  };
  // 帶子邊緣在畫面上的位置（px），與 makeTrailGPU 的頂點著色器同式，double 計算
  const edge = (pos, tan, side) => {
    const v = pos.applyMatrix4(stage.camera.matrixWorldInverse), t = tan.transformDirection(stage.camera.matrixWorldInverse);
    const s = t.cross(v.clone().normalize());
    v.addScaledVector(s, side / Math.max(s.length(), 0.15) * stage.uPixel.value * Math.max(-v.z, 0));
    const front = v.z < -stage.camera.near;
    v.applyMatrix4(stage.camera.projectionMatrix);
    return { x: v.x * innerWidth / 2, y: v.y * innerHeight / 2, on: front && Math.abs(v.x) < 1 && Math.abs(v.y) < 1 };
  };
  // 呼叫前畫面須已畫過且推演停住
  window.__verify = async () => {
    // 只複製 GPU 上的內容，不會觸發上傳。少於兩個取樣時軌跡不畫，three 也就不上傳（或還沒建立 buffer）；等到畫的那一幀才比對
    const gpu = meshes.some((m) => m.visible) ? new Float32Array(await renderer.getArrayBufferAsync(ring.attr)) : ring.data;
    const stale = gpu.reduce((n, v, i) => n + (v !== ring.data[i]), 0);
    const ref = track(), want = { pos: new Float32Array(N * 6), tan: new Float32Array(N * 6), info: new Float32Array(N * 4) };
    const r = { taken: ref.taken, replay: ref.same, stale, side: 0, pos: 0, tanRel: 0, angle: 0, time: 0, px: 0, nan: 0 };
    const count = Math.min(ref.taken + 1, N), A = new THREE.Vector3(), B = new THREE.Vector3();
    r.range = meshes.length === 4 && meshes.every((m) => m.visible === count > 1 && m.geometry.drawRange.start === (N - count) * 6 && m.geometry.drawRange.count === (count - 1) * 6);
    for (let body = 0; body < 4; body++) {
      fillTrail(want, ref, body);
      await renderer.computeAsync(probes[body].node);
      const got = new Float32Array(await renderer.getArrayBufferAsync(probes[body].out));
      for (let v = 0; v < N * 2; v++) {
        const g = v * 8, w = v * 3;
        for (let k = 0; k < 3; k++) { const e = Math.abs(got[g + k] - want.pos[w + k]); r.pos = Math.max(r.pos, e); if (!(e >= 0)) r.nan++; }
        const te = Math.abs(got[g + 3] - want.info[v * 2]); r.time = Math.max(r.time, te); if (!(te >= 0)) r.nan++;
        if (got[g + 7] !== want.info[v * 2 + 1]) r.side++;
        A.fromArray(got, g + 4); B.fromArray(want.tan, w);
        const len = B.length(), d = A.distanceTo(B);
        if (len === 0) { if (d !== 0) r.nan++; continue; }   // 前置重複的取樣：切線必須同樣是 0
        r.tanRel = Math.max(r.tanRel, d / len); if (!(d >= 0)) r.nan++;
        r.angle = Math.max(r.angle, A.angleTo(B));
        if ((v >> 1) < N - count) continue;
        const a = edge(new THREE.Vector3().fromArray(got, g), A, got[g + 7]), b = edge(new THREE.Vector3().fromArray(want.pos, w), B, want.info[v * 2 + 1]);
        if (a.on && b.on) r.px = Math.max(r.px, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    return r;
  };
  // 真正的軌跡材質畫出的像素。四條同在一次 render 裡畫，只有受測的一條是白色、其餘為黑（加法混合，黑色沒有貢獻）：
  // 分開畫會測不到「四條共用同一個 uniform 值」。線寬放大 WIDE 倍，才量得出帶子的橫向剖面
  const WIDE = 5, TRAIL = 1.6;
  window.__draw = async () => {
    const W = innerWidth, H = innerHeight, { uPixel, camera } = stage, { sim } = D;
    const ref = track(), count = Math.min(ref.taken + 1, N), want = { pos: new Float32Array(N * 6), tan: new Float32Array(N * 6), info: new Float32Array(N * 4) };
    const group = stage.source.group, hidden = [...stage.scene.children.filter((o) => o !== group), ...group.children.filter((o) => !meshes.includes(o))].filter((o) => o.visible);
    const colors = meshes.map((m) => m.material.uniforms.uColor.value), saved = colors.map((c) => c.clone()), px0 = uPixel.value;
    const rt = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: true });
    const out = [];
    hidden.forEach((o) => { o.visible = false; }); uPixel.value = px0 * WIDE;
    try {
      for (let body = 0; body < 4; body++) {
        colors.forEach((c, i) => c.setRGB(...(i === body ? [1, 1, 1] : [0, 0, 0]), THREE.LinearSRGBColorSpace));
        renderer.setRenderTarget(rt); renderer.render(stage.scene, camera); renderer.setRenderTarget(null);
        const raw = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, W, H);
        const lum = Float32Array.from({ length: W * H }, (_, i) => (raw instanceof Uint16Array ? THREE.DataUtils.fromHalfFloat(raw[i * 4 + 1]) : raw[i * 4 + 1]));
        const at = (x, y) => { const u = x - 0.5, v = y - 0.5, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, g = (p, q) => lum[q * W + p]; return (g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b) + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b; };
        fillTrail(want, ref, body);
        const rows = [];
        for (let k = N - count, len = 0; k < N; k++) {
          const e = [0, 1].map((q) => edge(new THREE.Vector3().fromArray(want.pos, (k * 2 + q) * 3), new THREE.Vector3().fromArray(want.tan, (k * 2 + q) * 3), q * 2 - 1));
          const c = { x: W / 2 + (e[0].x + e[1].x) / 2, y: H / 2 - (e[0].y + e[1].y) / 2 }, last = rows.at(-1);
          if (last) len += Math.hypot(c.x - last.x, c.y - last.y);
          const nx = (e[1].x - e[0].x) / 2, ny = -(e[1].y - e[0].y) / 2, age = sim.t - want.info[k * 4];
          rows.push({ ...c, len, nx, ny, half: Math.hypot(nx, ny), fade: 0.8 * Math.max(1 - age / TRAIL, 0) ** 1.6, age, on: e[0].on && e[1].on && c.x > 20 && c.y > 20 && c.x < W - 20 && c.y < H - 20 });
        }
        // 只在軌跡沒有與自己交疊的地方量：附近的取樣在路徑上也必須相近
        const R = 14, r = { n: 0, center: 0, half: 0, outside: 0, ages: [Infinity, 0], width: [Infinity, 0], stray: 0, lit: 0 };
        for (const p of rows) {
          if (!p.on || p.half < 2 || p.len < R || rows.at(-1).len - p.len < R) continue;
          if (rows.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < R && Math.abs(p.len - q.len) > R * 1.2)) continue;
          const v = (s) => at(p.x + p.nx * s, p.y + p.ny * s);
          r.n++; r.ages = [Math.min(r.ages[0], p.age), Math.max(r.ages[1], p.age)]; r.width = [Math.min(r.width[0], p.half), Math.max(r.width[1], p.half)];
          r.center = Math.max(r.center, Math.abs(v(0) - p.fade));
          for (const s of [-1, 1]) { r.half = Math.max(r.half, Math.abs(v(0.7 * s) - p.fade / 2)); r.outside = Math.max(r.outside, v(1.6 * s)); }
        }
        // 亮點都要在這個天體的路徑旁
        const near = new Uint8Array(W * H);
        for (const [k, p] of rows.entries()) {
          const q = rows[k + 1] ?? p, steps = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y)) || 1;
          for (let s = 0; s <= steps; s++) { const x = p.x + (q.x - p.x) * s / steps, y = p.y + (q.y - p.y) * s / steps, d = 7;
            for (let j = Math.max(Math.floor(y) - d, 0); j <= Math.min(Math.floor(y) + d, H - 1); j++) for (let i = Math.max(Math.floor(x) - d, 0); i <= Math.min(Math.floor(x) + d, W - 1); i++) near[j * W + i] = 1; }
        }
        lum.forEach((v, i) => { if (v > 0.004) { r.lit++; if (!near[i]) r.stray++; } });
        out.push(r);
      }
    } finally {
      hidden.forEach((o) => { o.visible = true; }); colors.forEach((c, i) => c.copy(saved[i])); uPixel.value = px0; renderer.setRenderTarget(null); rt.dispose();
    }
    return out;
  };
  // 這段期間對取樣環的 writeBuffer
  window.__writes = (run) => {
    const { buffer } = renderer.backend.get(ring.attr), write = GPUQueue.prototype.writeBuffer, out = { n: 0, bytes: 0 };
    GPUQueue.prototype.writeBuffer = function (b, o, d, s, n) { if (b === buffer) { out.n++; out.bytes += n === undefined ? d.byteLength : n * d.BYTES_PER_ELEMENT; } return write.apply(this, arguments); };
    try { run(); } finally { GPUQueue.prototype.writeBuffer = write; }
    return out;
  };
  return { N, meshes: meshes.length };
}
const open = async (query) => {
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && /THREE|TSL|WGSL|GPU|validation|attribute/i.test(m.text()) && !/THREE\.Clock/.test(m.text())) errs.push(m.text()); });
  await p.goto(`${BASE}/?scene=simulator${query}`);
  await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
  const got = await p.evaluate(install);
  if (got.N !== N || got.meshes !== 4) throw new Error(`取樣數或軌跡數不符：${JSON.stringify(got)}`);
  return p;
};
// f32 在 |座標| < 8 的捨入為 2.4e-7；時間為 t0 與 i·dt 兩次捨入後相加，容許 2 ulp
const verify = async (p, name, taken, t) => {
  const r = await p.evaluate(() => window.__verify());
  for (const k of Object.keys(worst)) worst[k] = Math.max(worst[k], r[k]);
  const ulp = 2 ** (Math.floor(Math.log2(Math.max(t ?? 0, 2))) - 23);
  check(name, r.replay && r.stale === 0 && r.range && r.side === 0 && r.nan === 0 && r.pos === 0 && r.px < 0.05 && r.time <= 2 * ulp && (taken === undefined || r.taken === taken),
    `取樣 ${r.taken}，位置誤差 ${r.pos.toExponential(1)}、切線相對 ${r.tanRel.toExponential(1)}（${r.angle.toExponential(1)} rad）、時間 ${r.time.toExponential(1)}、畫面 ${r.px.toExponential(1)} px${r.stale ? `、GPU 有 ${r.stale} 個值未更新` : ''}${r.range ? '' : '、drawRange 不符'}${r.replay ? '' : '、參考推演步數不符'}${r.nan ? `、異常 ${r.nan}` : ''}`);
};

// 剖面：中心為 0.8·(1 − age/TRAIL)^1.6，半寬 0.7 處為一半，帶子外為 0
const drawn = async (p, name) => {
  const all = await p.evaluate(() => window.__draw());
  all.forEach((r, i) => check(`${name}：${['太陽 A', '太陽 B', '太陽 C', '行星'][i]}的軌跡`, r.n >= 20 && r.center < 0.03 && r.half < 0.08 && r.outside < 0.004 && r.stray === 0 && r.ages[1] - r.ages[0] > 0.1,
    `量 ${r.n} 處，半寬 ${r.width.map((v) => v.toFixed(1)).join('～')} px，年齡 ${r.ages.map((v) => v.toFixed(2)).join('～')}；最大差：中心 ${r.center.toFixed(3)}、半寬 0.7 處 ${r.half.toFixed(3)}，帶子外 ${r.outside.toFixed(3)}；亮點 ${r.lit}，不在路徑旁 ${r.stray}`));
};

{
  // 錄影模式沒有動畫迴圈；倍速設成極小停住時鐘，只由 advance 推進，取樣數完全受控
  const p = await open('&record&w=1280&h=720');
  const step = (k, parts = 1) => p.evaluate(([k, parts]) => {
    const T = window.trisolaris;
    for (let i = 0; i < parts; i++) if (k) T.debug.advance(k * 0.002);
    return window.__writes(() => T.renderFrame(1));
  }, [k, parts]);
  const reset = (id) => p.evaluate((id) => { document.querySelector('#speed').replaceChildren(new Option('stop', '1e-12', true, true)); window.trisolaris.debug.selectPreset(id); }, id);
  await reset('chaotic_era');
  let total = 0;
  const seq = [[0, '0 個取樣'], [1, '1 個取樣'], [1, '2 個取樣'], [N - 3, `N−1 = ${N - 1} 個取樣`], [1, `N = ${N} 個取樣`], [1, `N+1 = ${N + 1} 個取樣`], [37, '單幀 37 次取樣']];
  for (const [k, name] of seq) { await step(k); total += k; await verify(p, name, total, total * 0.002); }
  const one = await step(1); total++;
  check('單一取樣只上傳 64 bytes', one.n === 1 && one.bytes === 64, JSON.stringify(one));
  const idle = await step(0);
  check('沒有新取樣時不上傳', idle.n === 0, JSON.stringify(idle));
  await step(N - (total % N) - 3); total += N - (total % N) - 3;
  const wrap = await step(8); total += 8;
  check('跨圈的 8 個取樣分兩段上傳，共 512 bytes', wrap.n === 2 && wrap.bytes === 512, JSON.stringify(wrap));
  await verify(p, '跨圈', total, total * 0.002);
  await step(9, 3); total += 27; await verify(p, '多次推進後才畫一次', total, total * 0.002);
  await drawn(p, '畫面（走滿一圈）');
  const lap = await step(N + 5); total += N + 5;
  check('單幀超過一圈：整份上傳一次', lap.n === 1 && lap.bytes === N * 64, JSON.stringify(lap));
  await verify(p, '單幀取樣超過一圈', total, total * 0.002);

  await reset('chaotic_era'); await step(0); await verify(p, '重設', 0);
  await step(5); await reset('chaotic_era'); await step(3); await verify(p, '重設後未畫就取樣', 3);
  for (const id of ['figure8', 'three_suns']) { await reset(id); await step(50); await verify(p, `切換預設 ${id}`, 50); await step(N); await verify(p, `${id} 走滿一圈`, undefined, (N + 50) * 0.002); }
  // 長時間推演：f32 的時間捨入隨 t 變大（t0 與原本的頂點屬性同為 f32）
  await reset('figure8'); await step(20000); await verify(p, '長時間推演 t = 40', 20000, 40);

  await reset('chaotic_era'); await step(300); await drawn(p, '畫面（不到一圈）');

  // 同一幀內先有取樣、後停止推演，經由正常的每幀更新（4 倍速，一幀約 150 步）。停在取樣步（offset 0）時那一步沒有寫進環，時間不可多算一格
  for (const [kind, label] of [['nan', '數值發散'], ['collision', '太陽相撞'], ['imprecise', '數值失效']]) for (const offset of [0, 10]) {
    await reset('chaotic_era'); await step(100);
    const r = await p.evaluate(async ([kind, offset]) => {
      const T = window.trisolaris, D = T.debug, { sim, trail, stage, THREE } = D, { ring, samples: N } = trail, step = sim.step.bind(sim);
      const from = sim.steps / sim.sub, stop = (Math.ceil(from / 20) * 20 + 100 + offset) * sim.sub, taken = Math.floor((stop / sim.sub - 1) / 20) * 20;
      if (kind === 'imprecise') sim.imprecise = () => sim.steps >= stop;
      sim.step = () => { step(); if (sim.steps >= stop) { if (kind === 'nan') sim.x[0] = NaN; if (kind === 'collision') sim.collision = { i: 0, j: 1, t: sim.t }; } };
      document.querySelector('#speed').replaceChildren(new Option('4', '4', true, true));
      for (let f = 2; f < 5; f++) T.renderFrame(f);   // 停止後再畫兩幀，位置不可再變
      const gpu = new Float32Array(await D.renderer.getArrayBufferAsync(ring.attr)), o = ring.offset(N - 1);
      const gap = Math.max(...stage.source.bodies.map((b, i) => b.position.distanceTo(new THREE.Vector3().fromArray(gpu, o + i * 4))));
      return { stopped: !D.running && sim.steps === stop, sync: ring.oldest === trail.uOldest.value && gpu.every((v, i) => v === ring.data[i] && Number.isFinite(v)),
        tip: trail.uT0.value + (N - 1) * 0.002, want: taken * 1e-4, t: trail.uT.value, simT: sim.t, gap, center: stage.source.center.toArray().every(Number.isFinite) };
    }, [kind, offset]);
    const info = `前端時間 ${r.tip.toFixed(4)}（應為 ${r.want.toFixed(4)}），天體與前端相距 ${r.gap.toExponential(1)}`;
    // 相撞與失效時天體停在停止的那一步，比最新取樣晚不到一個取樣間隔
    check(`${label}，停在${offset ? '兩次取樣之間' : '取樣步'}：環、時間與天體一致`, r.stopped && r.sync && r.center && Math.abs(r.tip - r.want) < 1e-9 && r.t === r.simT && (kind === 'nan' ? r.gap === 0 : r.gap < 0.02), info + (r.stopped && r.sync ? '' : ` ${JSON.stringify(r)}`));
  }
  await p.close();
}
{
  // 兩顆太陽正面相撞
  const c = buildPreset('chaotic_era');
  Object.assign(c.init, { pos: [[-0.4, 0, 0], [0.4, 0, 0], [0, 2, 0], [0, -1.5, 0]], vel: [[0.3, 0, 0], [-0.3, 0, 0], [0, 0, 0], [0.5, 0, 0]] });
  const p = await open(`&record&w=1280&h=720#cfg=${encodeConfigHash({ ...c, preset: null })}`);
  const hit = await p.evaluate(() => { const D = window.trisolaris.debug; for (let i = 0; i < 400 && !D.sim.collision; i++) { D.advance(0.0213); window.trisolaris.renderFrame(1); } return { hit: !!D.sim.collision, t: D.sim.t }; });
  check('情境：太陽相撞', hit.hit, `t = ${hit.t.toFixed(3)}`);
  await verify(p, '相撞後', undefined, hit.t);
  await p.close();
}
{
  // 即時模式：動畫迴圈、鍵盤、視角
  const p = await open('');
  const running = () => p.evaluate(() => window.trisolaris.debug.running);
  const hold = async (on) => { if (await running() === on) await p.keyboard.press('KeyP'); await p.waitForTimeout(150); };
  const view = (v) => p.evaluate((v) => window.trisolaris.debug.setView(v), v);
  const t = () => p.evaluate(() => window.trisolaris.debug.sim.t);
  const look = async (name) => { await hold(true); await verify(p, name, undefined, await t()); };
  await p.waitForTimeout(800); await look('即時推演後暫停');
  await hold(false); await p.waitForTimeout(500); await look('恢復再暫停');
  await p.keyboard.press('KeyF'); await hold(false); await p.waitForTimeout(1200); await look('跟隨行星');
  await p.mouse.move(640, 300); await p.mouse.down(); await p.mouse.move(820, 360, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(600);
  await p.keyboard.press('KeyF'); await p.waitForTimeout(1000); await look('轉動視角、對準質心');
  await p.evaluate(() => window.trisolaris.debug.ensureGround());
  for (const [k, name] of [[30, '不到一圈'], [N + 40, '超過一圈']]) {
    await view('ground'); await hold(false);
    await p.evaluate((k) => window.trisolaris.debug.advance(k * 0.002), k); await p.waitForTimeout(300);
    await hold(true); await view('space'); await p.waitForTimeout(200);
    await verify(p, `在地表期間取樣${name}，回太空`, undefined, await t());
  }
  await p.close();
}
console.log(`最大誤差：位置 ${worst.pos}、切線相對 ${worst.tanRel.toExponential(2)}（${worst.angle.toExponential(2)} rad）、時間 ${worst.time.toExponential(2)}、帶子邊緣 ${worst.px.toExponential(2)} px`);
check('沒有頁面錯誤與 GPU 驗證錯誤', errs.length === 0, errs.slice(0, 5).join(' | ').slice(0, 1500));
await browser.close();
console.log(failed ? `${failed} 項失敗` : '全部通過');
process.exit(failed ? 1 : 0);
