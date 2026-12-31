// 地面即時天象測試。第一部分在 node：即時產生器與影片資料等價、調速、極端情況。第二部分在瀏覽器：地面畫面與資料播放比對、
// 兩視角共用推演時鐘、離開後地面逐像素還原、極端情況不黑屏、主控台乾淨。
// 用法：node scripts/test_ce_live.mjs [--node | 截圖輸出資料夾]（--node 只跑第一部分；第二部分需 dev server，HC_URL 可指定位址）
import fs from 'node:fs';
import { newState, Timeline } from '../src/scenes/chaotic_era/timeline.js';
import { Orbits } from '../src/scenes/chaotic_era/space.js';
import { stateAt } from '../src/scenes/chaotic_era/sandbox.js';
import { NBody, STEP, figure8, randomBound, sunRadius, luminosity, blackbody } from '../src/scenes/chaotic_era/nbody.js';
import { LiveSky, AutoAim, REFRAME_GAP, RATE, filmReference, horizon } from '../src/scenes/chaotic_era/live.js';

let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const DEG = 180 / Math.PI, DIR = new URL('../public/scenes/chaotic_era/', import.meta.url);
const realFetch = globalThis.fetch;
globalThis.fetch = async (f) => { const b = fs.readFileSync(new URL(f, DIR)); return { ok: true, json: async () => JSON.parse(b), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
const tl = await Timeline.load('timeline.json'), orbits = await Orbits.load('');
globalThis.fetch = realFetch;
const ref = filmReference(orbits, tl), film = { gain: orbits.meta.mass.map((m) => m ** 3.5 * ref.fluxUnit), radius: [0.02, 0.02, 0.02] };
const lit = (q) => ({ gain: q.mass.map((m, i) => luminosity(m, q.temp[i]) * ref.fluxUnit), radius: q.mass.map(sunRadius) });
const tick = (sim, live, t0) => { for (let k = 0; k < sim.sub; k++) sim.step(); return live.step(sim.x, sim.v, t0 + sim.t, STEP); };
// 以 atan2 算夾角：timeline.json 的方向只存 4 位小數，acos 在 1 附近會把捨入誤差放大到 0.8°
const angle = (a, b) => Math.atan2(Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * DEG;
const finite = (s) => [s.t, s.temp, s.ev, s.night, s.dark, ...s.ang, ...s.flux, ...s.energy, ...s.sunDir.flatMap((v) => v.toArray())].every(Number.isFinite);

// 1. 等價：片長內每隔 1 單位以「目前時刻」帶入初始條件（位置、速度、溫度），推演 1 單位，在影片每一幀的 t 比對。
// 光度用影片的 m^3.5（沙盒實際使用溫度換算的光度，兩者的差異見 result）
{
  const e = { formula: 0, dir: 0, ang: 0, flux: 0, energy: 0, temp: 0, night: 0 }, ev = [], dark = [], out = newState();
  let n = 0, rate = [];
  for (let start = 9; start < 19; start++) {
    const f0 = tl.frames.findIndex((f) => f.t >= start), s0 = tl.state(f0 + 1), q = stateAt(orbits, s0.t), sim = new NBody(q), live = new LiveSky(ref);
    live.reset(film, sim.x, sim.v, s0.t, s0);
    for (let f = f0; f < tl.F && tl.frames[f].t < start + 1; f++) {
      const w = tl.frames[f];
      // sky.py 取的是 t 之後第一個 1e-4 格點的位置：退回同一時刻再比（同沙盒 ground() 的做法），否則巨日掠過時一格就差 0.3°
      const at = Math.ceil(w.t / 1e-4 - 1e-6) * 1e-4;
      while (s0.t + sim.t < at - 1e-9) tick(sim, live, s0.t);
      const over = at - s0.t - sim.t;
      live.evaluate(sim.x.map((c, k) => c + sim.v[k] * over), sim.v, at); live.fill(out); n++;
      const q1 = stateAt(orbits, at), pure = new LiveSky(ref); pure.stars = film; pure.evaluate(q1.pos.flat(), q1.vel.flat(), at);   // 不經積分：只驗公式
      for (let i = 0; i < 3; i++) {
        e.formula = Math.max(e.formula, angle(pure.sun[i], w.sun[i]));
        e.dir = Math.max(e.dir, angle(out.sunDir[i].toArray(), w.sun[i])); e.ang = Math.max(e.ang, Math.abs(out.ang[i] - w.ang[i]) * DEG);
        e.flux = Math.max(e.flux, Math.abs(out.flux[i] - w.flux[i]) / Math.max(w.flux[i], 0.05)); e.energy = Math.max(e.energy, Math.abs(out.energy[i] - w.energy[i]) / 4);
      }
      e.temp = Math.max(e.temp, Math.abs(out.temp - w.temp)); e.night = Math.max(e.night, Math.abs(out.night - w.night));
      ev.push(Math.abs(out.ev - w.ev)); dark.push(Math.abs(out.dark - tl.dark[f]));
      if (f + 1 < tl.F) rate.push((tl.frames[f + 1].t - w.t) * live.density * DEG);
    }
  }
  const pct = (a, p) => a.sort((x, y) => x - y)[Math.floor(p * (a.length - 1))];
  check('等價：太陽方向（公式，直接代入影片位置）', e.formula < 0.2, `${n} 幀，最大差 ${e.formula.toFixed(3)}°`);
  // 初速由 orbits.bin 差分而來，巨日近掠後誤差被混沌軌道放大（t = 18.99 行星位置差 6e-3），所以比公式本身寬
  check('等價：太陽方向（推演 1 單位）', e.dir < 0.5, `最大差 ${e.dir.toFixed(3)}°`);
  check('等價：視半徑', e.ang < 0.05, `最大差 ${e.ang.toFixed(4)}°`);
  check('等價：照度', e.flux < 0.02, `最大相對差 ${(e.flux * 100).toFixed(2)}%`);
  check('等價：地表溫度', e.temp < 0.01, `最大差 ${e.temp.toFixed(4)}（log10）`);
  check('等價：夜間程度', e.night < 0.05, `最大差 ${e.night.toFixed(4)}`);
  console.log(`      光源強度最大差 ${e.energy.toFixed(3)}（恆紀元 = 1）；曝光差（因果平滑）中位 ${pct(ev, 0.5).toFixed(2)}、p95 ${pct(ev, 0.95).toFixed(2)}、最大 ${pct(ev, 1).toFixed(2)} EV；dark 差 p95 ${pct(dark, 0.95).toFixed(2)}、最大 ${pct(dark, 1).toFixed(2)}`);
  check('等價：時間重映射與影片同速', Math.abs(pct(rate, 0.5) - 2.61) < 0.05, `影片每幀的可見運動 中位 ${pct(rate, 0.5).toFixed(3)}°、p95 ${pct(rate, 0.95).toFixed(3)}°`);
}

// 2. 調速：由片頭與多組初始條件以 30 fps 推演；看得見的太陽（上緣在地平線上）與星空每幀轉角 ≤ 2.6°（＋容差），巨日時放慢
{
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const cases = [['影片 t=9', stateAt(orbits, 9), 9], ['影片 t=11.8（巨日）', stateAt(orbits, 11.8), 11.8], ['影片 t=17.8（巨日）', stateAt(orbits, 17.8), 17.8], ['8 字形', figure8(), 0], ...[1, 2, 3, 4, 5, 6].map((i) => [`隨機 ${i}`, randomBound(rnd), 0])];
  let worst = 0, where = '', star = 0; const giant = [], normal = [];
  for (const [name, q, t0] of cases) {
    const sim = new NBody(q), live = new LiveSky(ref); live.reset(lit(q), sim.x, sim.v, t0);
    let acc = 0, prev = null, tp = t0;
    for (let f = 0; f < 900 && sim.crashed < 0 && !sim.collision; f++) {   // 太陽相撞後時間停住，不能計入每秒推進量
      for (acc += RATE / 30; acc > 0 && sim.crashed < 0;) acc -= tick(sim, live, t0);
      const s = live.sun.map((v) => [...v]), up = live.el.map((el, i) => el + live.ang[i] * DEG > 0), t = t0 + sim.t;
      if (prev) for (let i = 0; i < 3; i++) if (up[i] && prev.up[i]) { const m = angle(s[i], prev.s[i]); if (m > worst) { worst = m; where = `${name} 第 ${f} 幀`; } }
      star = Math.max(star, (t - tp) * ref.observer.omega * DEG);
      (live.ang.some((a, i) => up[i] && a * DEG > 5) ? giant : normal).push((t - tp) * 30);
      prev = { s, up }; tp = t;
    }
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  // 容差：地平線附近的太陽權重未滿（sky.py 的 -8°~2° 過渡，上緣 0° 時 0.896 → 2.9°）；另加整步的 0.1°
  check('調速：每幀可見角位移', worst <= 2.6 / 0.896 + 0.1 && star <= 2.6 + 0.1, `太陽最大 ${worst.toFixed(2)}°（${where}）、星空最大 ${star.toFixed(2)}°`);
  check('調速：巨日時放慢', giant.length > 30 && mean(giant) < 0.6 * mean(normal), `平常 ${mean(normal).toFixed(3)}、巨日 ${mean(giant).toFixed(3)}（最慢 ${Math.min(...giant).toFixed(4)}）單位／秒`);
}

// 2b. 自動鏡頭：正常速度 60 fps，每 10 秒內只切換 ≤ 2 次、間隔 ≥ 6 秒，其餘每一幀完全不動；取景當下對準最亮太陽或正東
{
  let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let most = 0, gap = Infinity, off = 0, total = 0, pitch = new Set(), secs = 0;
  for (const [q, t0] of [[stateAt(orbits, 9), 9], [stateAt(orbits, 11.8), 11.8], [stateAt(orbits, 14), 14], [figure8(), 0], [randomBound(rnd), 0], [randomBound(rnd), 0]]) {
    const sim = new NBody(q), live = new LiveSky(ref), aim = new AutoAim(), cuts = []; live.reset(lit(q), sim.x, sim.v, t0); aim.update(live, 0, true);
    for (let f = 1, acc = 0; f <= 1800 && sim.crashed < 0; f++, secs += 1 / 60) {
      for (acc += RATE / 60; acc > 0 && sim.crashed < 0;) acc -= tick(sim, live, t0);
      const old = aim.yaw; aim.update(live, 1 / 60); pitch.add(aim.pitch);
      if (aim.yaw === old) continue;
      cuts.push(f / 60);
      const s = live.sun[aim.best], az = s ? Math.atan2(s[0], -s[2]) : Math.PI / 2; off = Math.max(off, Math.abs(az - aim.yaw) * DEG);
    }
    cuts.forEach((c, i) => { if (i) gap = Math.min(gap, c - cuts[i - 1]); most = Math.max(most, cuts.filter((d) => d >= c && d < c + 10).length); }); total += cuts.length;
  }
  check('自動鏡頭：10 秒內方位變化次數', total > 0 && most <= 2 && gap >= REFRAME_GAP - 1e-6 && off < 1e-6 && pitch.size === 1, `${secs.toFixed(0)} 秒共 ${total} 次，任 10 秒最多 ${most} 次，最短間隔 ${gap.toFixed(2)} 秒，俯仰固定`);
}

// 2c. 顯示時刻：一步的天空轉角大於一幀時，畫面取步與步之間的時刻。暫停時不可漂移，慢速時不可倒退。
// 三體星以 28 單位／秒在 0.05 外掠過太陽 A，太陽正由地平線下升起，density 逐步上升（用錯 density 換算時會一路往回退）
function risingPass(t0) {
  const q = figure8(), { east, up } = horizon(ref.observer, t0), el = -30 / DEG;
  const u = east.map((e, k) => e * Math.cos(el) + up[k] * Math.sin(el)), rise = east.map((e, k) => -e * Math.sin(el) + up[k] * Math.cos(el));
  q.pos[3] = q.pos[0].map((c, k) => c - 0.05 * u[k]); q.vel[3] = q.vel[0].map((c, k) => c - 28 * rise[k]);
  return q;
}
const T885 = tl.state(885).t;
{
  const q = risingPass(T885), begin = () => { const sim = new NBody(q), live = new LiveSky(ref); live.reset(lit(q), sim.x, sim.v, T885); return { sim, live, acc: 0, s: newState() }; };
  const frame = (o, turn) => { for (o.acc += turn; o.acc > 0;) o.acc -= tick(o.sim, o.live, T885); o.live.settle(o.sim.x, o.sim.v, T885 + o.sim.t, o.acc); return o.live.fill(o.s); };
  const o = begin(), first = frame(o, RATE / 60), a = { t: first.t, d: first.sunDir[0].toArray() }, peak = o.live.stepDensity;
  let dt = 0, move = 0;
  for (let i = 0; i < 30; i++) { const s = frame(o, 0); dt = Math.max(dt, Math.abs(s.t - a.t)); move = Math.max(move, angle(s.sunDir[0].toArray(), a.d)); }
  check('暫停時地面天象不動', peak > 100 && dt === 0 && move < 1e-9, `density ${peak.toFixed(0)}，30 幀：t 漂移 ${dt.toExponential(1)}、太陽移動 ${move.toFixed(3)}°`);
  const r = begin(); let back = 0, prev = T885, held = 0;
  for (let i = 0; i < 400; i++) { const n = r.sim.steps, s = frame(r, RATE / 60 / 4); if (r.sim.steps === n) held++; back = Math.max(back, prev - s.t); prev = s.t; }
  check('0.25× 時地面時間不倒退', back <= 0 && held > 20 && prev > T885, `400 幀中 ${held} 幀沒有推進整步，最大倒退 ${back.toExponential(1)}`);
}

// 3. 極端情況：全程數值有限，時鐘不停住
const EXTREME = {
  墜入太陽: () => { const q = figure8(); q.vel[3] = [...q.vel[0]]; return q; },
  貼近太陽: () => { const q = figure8(), r = 0.037; q.pos[3] = [q.pos[0][0] - r, q.pos[0][1], 0]; q.vel[3] = [q.vel[0][0], q.vel[0][1] - Math.sqrt(1 / r), 0]; return q; },
  被甩出: () => { const q = figure8(); q.pos[3] = [0, 9, 0]; q.vel[3] = [0, 30, 0]; return q; },
  極熱: () => ({ ...figure8(), temp: [40000, 40000, 40000] }),
  極冷: () => ({ ...figure8(), temp: [1000, 1000, 1000] }),
  質量懸殊: () => { const q = figure8(); q.mass = [10, 0.001, 1]; q.pos[3] = [0, 2, 0]; q.vel[3] = [2, 0, 0]; return q; },
};
for (const [name, make] of Object.entries(EXTREME)) {
  const q = make(), sim = new NBody(q), live = new LiveSky(ref), aim = new AutoAim(), s = newState(); live.reset(lit(q), sim.x, sim.v, 0);
  let ok = finite(live.fill(s)), ang = 0, lo = Infinity, hi = -Infinity, night = 0;
  for (let k = 0; k < 20000 && sim.crashed < 0; k++) {
    const d = tick(sim, live, 0); if (sim.crashed >= 0) break;
    aim.update(live, 1 / 60); ok &&= finite(live.fill(s)) && d > 0 && Number.isFinite(aim.yaw + aim.pitch);
    ang = Math.max(ang, ...s.ang.map((a) => a * DEG)); lo = Math.min(lo, s.temp); hi = Math.max(hi, s.temp); night = Math.max(night, s.night);
  }
  const want = { 墜入太陽: sim.crashed === 0 && ang > 30, 貼近太陽: ang > 30, 被甩出: night === 1 && lo < -2, 極熱: hi > 2, 極冷: lo < -2 }[name] ?? true;
  check(`極端：${name}`, ok && want && sim.steps > 100, `t = ${sim.t.toFixed(2)}，視半徑最大 ${ang.toFixed(1)}°，溫度 ${lo.toFixed(2)}~${hi.toFixed(2)}，夜 ${night.toFixed(2)}`);
}
if (process.argv[2] === '--node') process.exit(failed ? 1 : 0);

// === 瀏覽器 ===
const { chromium } = await import('playwright');
const OUT = process.argv[2], PNG = { style: 'body > :not(#view) { visibility: hidden !important; }' };
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] }), errs = [];
const open = async (frame, w, h) => {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' || /WebGPU.*(error|invalid)|validation/i.test(m.text())) errs.push(m.text()); });
  await p.goto(`${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=chaotic_era&frame=${frame}`);
  await p.waitForFunction(() => document.querySelector('#fps').textContent, null, { timeout: 120000 });
  return p;
};
const p = await open(300, 1280, 720), settle = (ms = 500) => p.waitForTimeout(ms), grab = () => p.locator('#view').screenshot(PNG);
const seek = (f) => p.evaluate((v) => { const s = document.querySelector('#time'); s.value = v; s.dispatchEvent(new Event('input')); }, f);
const start = (f, setup) => p.evaluate(([f, src]) => { const D = window.trisolaris.debug, S = D.sandbox; S.open(); if (src) new Function('S', 'D', src)(S, D); }, [f, setup]);
// 兩張 PNG 的 PSNR、最大差、平均亮度（在頁面裡解碼）
const diff = (a, c) => p.evaluate(async ([a, c]) => {
  const px = async (s) => { const i = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob()), g = new OffscreenCanvas(i.width, i.height).getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
  const [x, y] = [await px(a), await px(c)]; let se = 0, max = 0, m = [0, 0];
  for (let i = 0; i < x.length; i++) if (i % 4 < 3) { const d = x[i] - y[i]; se += d * d; max = Math.max(max, Math.abs(d)); m[0] += x[i]; m[1] += y[i]; }
  const n = x.length * 0.75; return { psnr: se ? 10 * Math.log10(65025 * n / se) : Infinity, max, mean: m.map((v) => v / n) };
}, [a.toString('base64'), c.toString('base64')]);
const show = (d) => `PSNR ${d.psnr === Infinity ? 'inf' : d.psnr.toFixed(1)} dB、最大差 ${d.max}、平均亮度 ${d.mean.map((v) => v.toFixed(1)).join(' / ')}`;

// 4. 同一鏡頭（自由視角站定）比對地面畫面：由前 60 幀的「目前時刻」推演到第 f 幀的時間。
// 影片光度＋影片曝光 → 只剩推演與公式的差；影片光度＋即時曝光 → 因果平滑的差；沙盒實際光度 → 溫度換算的差（僅列出）
await p.keyboard.press('KeyP');
for (const f of [300, 885, 1700]) {
  await seek(f); await settle(); await p.keyboard.press('KeyC'); await settle();
  const data = await grab();
  await seek(f - 60);
  const w = tl.state(f), t0 = tl.state(f - 60).t;
  const run = `S.advance(${w.t - t0});`, filmStars = `Object.assign(S.stars, ${JSON.stringify({ ...film, color: tl.meta.sun_colors })}); S.live.reset(S.stars, S.sim.x, S.sim.v, ${t0}, ${JSON.stringify({ temp: tl.state(f - 60).temp, ev: tl.state(f - 60).ev, dark: tl.state(f - 60).dark })});`;
  const shot = async (src) => { await start(f, src); await seek(f); await settle(); const g = await grab(); await p.evaluate(() => window.trisolaris.debug.sandbox.close()); await seek(f - 60); await settle(200); return g; };
  const same = await diff(data, await shot(`${filmStars}${run} S.live.ev = ${w.ev}; S.live.dark = ${w.dark};`)), causal = await diff(data, await shot(filmStars + run)), real = await diff(data, await shot(run));
  check(`地面畫面 f${f} 與資料播放相符`, same.psnr > 35, show(same));
  console.log(`      即時曝光：${show(causal)}\n      沙盒實際光度與顏色：${show(real)}`);
  await p.keyboard.press('KeyC');
}

// 5. 地面推演、切換視角、離開後還原
await seek(885); await settle();
const before = await grab(), ui = () => p.evaluate(() => { const S = window.trisolaris.debug.sandbox, q = (s) => document.querySelector(s); return { t: S.sim?.t, clock: S.clock, mode: S.mode, space: document.body.classList.contains('space'), era: q('#era').textContent, text: q('#clock').textContent, btn: q('#mode').textContent, yaw: S.live.sun, now: performance.now() }; });
await p.keyboard.press('KeyV'); await settle(); await p.click('#sandbox-open'); await p.click('[data-act=go]'); await settle();
const log = await p.evaluate(async () => {   // 逐幀記錄推演時間，期間來回切換兩次
  const S = window.trisolaris.debug.sandbox, out = [], t1 = performance.now();
  let keys = [300, 1100, 1900, 2700];
  while (performance.now() - t1 < 3400) { await new Promise(requestAnimationFrame); if (performance.now() - t1 > keys[0]) { keys.shift(); dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' })); }
    out.push([S.sim.t, S.clock, document.body.classList.contains('space')]); }
  return out; });
const step = log.slice(1).map((x, i) => [x[0] - log[i][0], x[1] - log[i][1]]);
check('切換視角時推演時間連續', step.every(([d, c]) => d >= 0 && d <= c * RATE / ref.observer.omega + 2e-4) && log.some((x) => x[2]) && log.some((x) => !x[2]), `${log.length} 幀，每幀最多 ${Math.max(...step.map((x) => x[0])).toFixed(4)} 單位，t ${log[0][0].toFixed(3)} → ${log.at(-1)[0].toFixed(3)}`);
await settle();
await p.keyboard.press('KeyV'); await settle();
const g1 = await ui(); await settle(); const g2 = await ui();
check('地面推演：時鐘前進、介面顯示紀元與推演時間', !g1.space && g2.t > g1.t && g1.mode === 'run' && g2.text.includes('推演時間') && g2.era.includes('紀元'), `${g2.era}｜${g2.text}`);
await p.keyboard.press('KeyP'); const h1 = await ui(); await settle(300); const h2 = await ui();
check('地面暫停', h1.mode === 'pause' && h1.t === h2.t, `t = ${h1.t.toFixed(3)}`);
await p.keyboard.press('KeyP'); await p.keyboard.press('KeyC'); await settle(200); const c1 = await ui(); await p.keyboard.press('KeyC'); await settle(200); const c2 = await ui();
check('自由視角與對準太陽', c1.btn === '對準太陽 (C)' && c2.btn === '自由視角 (C)', `${c1.btn} → ${c2.btn}`);
// 實際畫面的鏡頭：逐幀記錄 10 秒。硬切是單幀跳到新方位；切換以外的角速度應為 0
const cam = await p.evaluate(async () => { const c = window.trisolaris.debug.camera, out = [], t = performance.now(), v = new window.trisolaris.debug.THREE.Vector3();
  while (performance.now() - t < 10000) { await new Promise(requestAnimationFrame); c.getWorldDirection(v); out.push([performance.now(), v.x, v.y, v.z]); } return out; });
const turns = cam.slice(1).map((x, i) => ({ t: x[0], dt: x[0] - cam[i][0], a: angle(x.slice(1), cam[i].slice(1)) })), cuts = turns.filter((x, i) => x.a > 1e-3 && !(turns[i - 1]?.a > 1e-3)), moving = turns.filter((x) => !cuts.includes(x));
const spin = Math.max(...moving.map((x) => x.a / x.dt * 1000));
check('自動鏡頭實測 10 秒：只硬切、不轉動', cuts.length >= 1 && cuts.length <= 2 && spin < 0.01, `方位變化 ${cuts.length} 次（${cuts.map((x) => `${x.a.toFixed(0)}°`).join('、')}），其餘 ${moving.length} 幀最大角速度 ${spin.toFixed(3)} °/s`);
const rate = async () => { const a = await ui(); await settle(1000); const c = await ui(); return (c.clock - a.clock) / (c.now - a.now) * 1000; };
const r1 = await rate(); await p.keyboard.press('BracketRight'); const r2 = await rate(); await p.keyboard.press('BracketLeft');
check('地面 [ ] 變速', Math.abs(r2 / r1 - 2) < 0.3, `${r1.toFixed(2)} → ${r2.toFixed(2)} 倍`);
await p.click('[data-act=close]'); await settle();
const after = await grab();
check('在地面離開沙盒：畫面逐像素還原', after.equals(before), show(await diff(before, after)));

// 5b. 高密度近掠：實際畫面用的 state 在暫停時不動、0.25× 時不倒退（同步逐幀算，不受動畫迴圈影響）
const fillIn = `const put = (q) => { for (const [k, v] of [...q.mass.map((v, i) => ['mass.' + i, v]), ...q.temp.map((v, i) => ['temp.' + i, v]), ...['pos', 'vel'].flatMap((f) => q[f].flatMap((r, i) => r.map((v, j) => [[f, i, j].join('.'), v])))]) document.querySelector('[data-key="' + k + '"]').value = v;
  document.querySelector('#sandbox').dispatchEvent(new Event('input')); };`;
await seek(885); await settle(300);
const pass = await p.evaluate(([q, src]) => { const T = window.trisolaris, D = T.debug, S = D.sandbox, go = document.querySelector('[data-act=go]'), sp = document.querySelector('#speed'), snap = () => ({ t: D.state.t, d: D.state.sunDir[0].toArray() });
  const put = new Function(`${src} return put;`)(), begin = (speed) => { S.open(); put(q); sp.value = speed; go.click(); };
  begin('0.25'); T.renderFrame(885); const dens = S.live.stepDensity; go.click(); const mode = S.mode, paused = []; for (let i = 0; i < 30; i++) { T.renderFrame(885); paused.push(snap()); } S.close();
  begin('0.25'); const slow = []; for (let i = 0; i < 60; i++) { T.renderFrame(885); slow.push(snap()); } S.close(); sp.value = '1';
  return { mode, dens, paused, slow }; }, [risingPass(T885), fillIn]);
const drift = Math.max(...pass.paused.map((s) => Math.abs(s.t - pass.paused[0].t))), sway = Math.max(...pass.paused.map((s) => angle(s.d, pass.paused[0].d))), rewind = Math.max(...pass.slow.slice(1).map((s, i) => pass.slow[i].t - s.t));
check('畫面：暫停時天象不動', pass.mode === 'pause' && drift === 0 && sway < 1e-9, `30 幀：t 漂移 ${drift.toExponential(1)}、太陽移動 ${sway.toFixed(3)}°`);
check('畫面：0.25× 時地面時間不倒退', rewind <= 0 && pass.slow.at(-1).t > pass.slow[0].t, `60 幀最大倒退 ${rewind.toExponential(1)}`);

// 5c. 太陽顏色依溫度套用到天空、太陽本體與光源；在地面離開、經太空離開都還原
const drawn = () => p.evaluate(async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); });   // 等畫面真的更新過，不靠固定時間
const TINTS = [40000, 1000, 6000], tint = (cs) => cs.map((c) => ({ sun: [...c], sky: c.map((x) => 0.4 + 0.6 * x), light: [...c] }));
const colors = () => p.evaluate(() => { const D = window.trisolaris.debug; return [0, 1, 2].map((i) => ({ sun: D.sky.suns[i].material.uniforms.uCol.value.toArray(), sky: D.sky.domeMat.uniforms.uSunTint.value[i].toArray(), light: D.sunLights[i].color.toArray() })); });
const off = (a, c) => Math.max(...a.flatMap((x, i) => ['sun', 'sky', 'light'].flatMap((k) => x[k].map((v, j) => Math.abs(v - c[i][k][j])))));
const paint = async () => { await p.evaluate(([q, src]) => { window.trisolaris.debug.sandbox.open(); new Function(`${src} return put;`)()(q); }, [{ ...figure8(), temp: TINTS }, fillIn]); await drawn(); return off(await colors(), tint(TINTS.map(blackbody))); };
const leave = async () => { await p.evaluate(() => window.trisolaris.debug.sandbox.close()); await drawn(); };
const base = off(await colors(), tint(tl.meta.sun_colors)), on1 = await paint(); await leave(); const off1 = off(await colors(), tint(tl.meta.sun_colors));
const on2 = await paint(); await p.keyboard.press('KeyV'); await settle(); await leave(); await p.keyboard.press('KeyV'); await settle(); const off2 = off(await colors(), tint(tl.meta.sun_colors));
check('地面太陽顏色依溫度套用並還原', Math.max(base, on1, off1, on2, off2) < 1e-6, `${TINTS.join('／')} K：與黑體色最大差 ${Math.max(on1, on2).toExponential(1)}；進入前 ${base.toExponential(1)}、在地面離開後與資料色差 ${off1.toExponential(1)}、經太空離開 ${off2.toExponential(1)}`);

// 5d. 大氣光學的恆星本色（uSunCol：暮光、冰晶、飛星微暈）與低空沙塵的雙色暮光：沙盒中取即時顏色，離開後還原。
// 暮光色由畫面用的 uDustTint 反推：開、關 dual 各畫一次，差值 = 權重 k ×（照度加權的恆星色 − 原色）。照度固定為 1，讓 1000 K 的太陽也有份量
const optics = (gain) => p.evaluate((gain) => { const T = window.trisolaris, D = T.debug, S = D.sandbox, st = D.state, ss = D.THREE.MathUtils.smoothstep;
  if (gain) { S.stars.gain.splice(0, 3, ...gain); S.live.reset(S.stars, S.sim.x, S.sim.v, S.live.t); }
  const draw = (dual) => { D.opts.dual = dual; T.renderFrame(885); return D.sky.domeMat.uniforms.uDustTint.value.toArray(); }, t0 = draw(0), t1 = draw(1);
  const k = 0.42 * (1 - 0.7 * Math.min(Math.max((st.temp - 0.1) / 0.5, 0), 1)), cols = (m) => m.uniforms.uSunCol.value.map((v) => v.toArray());
  return { dome: cols(D.sky.domeMat), cube: cols(D.sky.cubeMat), dusk: t0.map((v, i) => v + (t1[i] - v) / k), w: st.flux.map((f, i) => Math.min(f, 4) * ss(st.sunDir[i].y, -0.15, 0.35)) }; }, gain);
const LUMA = [0.2126, 0.7152, 0.0722], far = (a, c) => Math.max(...a.flat().map((v, i) => Math.abs(v - c.flat()[i])));
const duskOf = (w, cs) => { const c = [0, 1, 2].map((k) => w.reduce((s, x, i) => s + x * cs[i][k], 0)), y = c.reduce((s, v, k) => s + v * LUMA[k], 0); return c.map((v) => v / y); };
const judge = (o, cs) => ({ col: Math.max(far(o.dome, cs), far(o.cube, cs)), dusk: far(o.dusk, duskOf(o.w, cs)), w: o.w.reduce((a, x) => a + x) });
await seek(885); await drawn();
const film0 = await optics(), seen = [];
for (const T of [[40000, 40000, 40000], [1000, 1000, 1000], TINTS]) {
  await p.evaluate(([q, src]) => { window.trisolaris.debug.sandbox.open(); new Function(`${src} return put;`)()(q); }, [{ ...figure8(), temp: T }, fillIn]); await drawn();
  const o = await optics([1, 1, 1]); seen.push({ T, tone: o.dusk, ...judge(o, T.map(blackbody)) }); await leave();
}
const film1 = await optics(), back = judge(film1, tl.meta.sun_colors);
check('大氣光學：uSunCol（天空與照明 cube）依溫度套用', seen.every((x) => x.col < 1e-6), seen.map((x) => `${x.T.join('／')} K 差 ${x.col.toExponential(1)}`).join('、'));
check('大氣光學：雙色暮光依溫度套用', seen.every((x) => x.dusk < 1e-4 && x.w > 0.02), seen.map((x) => `${x.T.join('／')} K 暮光 ${x.tone.map((v) => v.toFixed(2))}（差 ${x.dusk.toExponential(1)}）`).join('、'));
check('大氣光學：離開沙盒後還原', back.col < 1e-6 && far(film1.dusk, film0.dusk) < 1e-9, `uSunCol 差 ${back.col.toExponential(1)}、暮光差 ${far(film1.dusk, film0.dusk).toExponential(1)}`);

// 5e. 大氣光學的動畫時間：推演時跟著推演時鐘走，暫停時畫面逐像素凍結。取酷熱、煙雲可見的時刻，畫面才對時間敏感
await p.evaluate(([q, src]) => { const S = window.trisolaris.debug.sandbox; S.open(); new Function(`${src} return put;`)()(q); document.querySelector('[data-act=go]').click(); S.advance(0.3); }, [EXTREME.極熱(), fillIn]);
const anim = () => p.evaluate(() => { const D = window.trisolaris.debug, u = D.sky.domeMat.uniforms; return { t: u.uTime.value, sun: D.sky.suns[0].material.uniforms.uT.value, lens: D.lens.uniforms.uTime.value, clock: D.sandbox.clock, ember: u.uEmber.value }; });
await drawn(); const a1 = await anim(); await settle(); const a2 = await anim();
await p.keyboard.press('KeyP'); await drawn();
const a3 = await anim(), p1 = await grab(); await settle(); const a4 = await anim(), p2 = await grab();
const thawed = await p.evaluate(async () => { const T = window.trisolaris, u = T.debug.sky.domeMat.uniforms, t = u.uTime.value; T.debug.sky.setLook = ((f) => (s, c, e, time, d) => f.call(T.debug.sky, s, c, e, time + 5, d))(Object.getPrototypeOf(T.debug.sky).setLook); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); return u.uTime.value - t; });
const p3 = await grab(); await p.evaluate(() => { delete window.trisolaris.debug.sky.setLook; }); await leave();
check('大氣光學：動畫時間跟著推演時鐘', a2.clock > a1.clock && Math.abs(a2.t - a1.t - (a2.clock - a1.clock)) < 1e-6 && a2.sun === a2.t && a2.lens === a2.t, `時鐘 +${(a2.clock - a1.clock).toFixed(3)} 秒、動畫 +${(a2.t - a1.t).toFixed(3)} 秒`);
check('大氣光學：暫停時畫面凍結', a3.t === a4.t && a3.ember > 0.5 && p1.equals(p2) && !p1.equals(p3), `兩次截圖${p1.equals(p2) ? '相同' : '不同'}；煙雲 ${a3.ember.toFixed(2)}；對照：動畫時間 +${thawed.toFixed(0)} 秒時${p1.equals(p3) ? '相同（截圖對時間不敏感）' : '不同'}`);

// 6. 極端情況的畫面：不黑屏、主控台乾淨（NaN 會讓整個畫面變黑）
for (const [name, at] of Object.entries({ 墜入太陽: 5, 貼近太陽: 0.05, 被甩出: 1, 極熱: 0.3, 極冷: 0.3 })) {
  const q = EXTREME[name]();
  await p.evaluate(([q, at]) => { const S = window.trisolaris.debug.sandbox; S.open();
    for (const [k, v] of [...q.mass.map((v, i) => [`mass.${i}`, v]), ...q.temp.map((v, i) => [`temp.${i}`, v]), ...['pos', 'vel'].flatMap((f) => q[f].flatMap((r, i) => r.map((v, j) => [`${f}.${i}.${j}`, v])))]) document.querySelector(`[data-key="${k}"]`).value = v;
    document.querySelector('#sandbox').dispatchEvent(new Event('input')); document.querySelector('[data-act=go]').click(); S.advance(at); }, [q, at]);
  await settle(800);
  const d = await diff(await grab(), await grab()), u = await ui();
  check(`極端畫面：${name}`, d.mean[0] > 1.5 && u.mode === 'run', `${u.era}，平均亮度 ${d.mean[0].toFixed(1)}`);
  await p.evaluate(() => window.trisolaris.debug.sandbox.close()); await settle(200);
}
await p.close();

// 7. 預覽截圖
if (OUT) {
  fs.mkdirSync(OUT, { recursive: true });
  const q = await open(1, 1920, 1080);
  await q.keyboard.press('KeyP');
  for (const [name, f, until] of [['stable', 1, 'x.sun[2][1] > 0.35 && x.sun[2][1] < 0.6'], ['giant', 800, 'x.ang.some((a, i) => a > 0.14 && x.sun[i][1] > 0.25)'], ['frozen', 1500, 'x.temp < -1.1 && x.night > 0.98'], ['sunset', 1, 'x.best >= 0 && x.sun[2][1] < 0.12 && x.sun[2][1] > 0.06 && x.down']]) {
    await q.evaluate((f) => { const s = document.querySelector('#time'); s.value = f; s.dispatchEvent(new Event('input')); }, f); await q.waitForTimeout(300);
    const t = await q.evaluate((until) => { const S = window.trisolaris.debug.sandbox, x = S.live, ok = new Function('x', `return ${until}`); S.open(); document.querySelector('[data-act=go]').click(); document.querySelector('[data-act=go]').click();
      x.best = 0; for (let k = 0, y = 0; k < 20000; k++) { y = x.sun[2][1]; S.advance(0.0005); x.down = x.sun[2][1] < y; if (ok(x)) return S.sim.t; } return null; }, until);
    await q.evaluate(() => window.trisolaris.debug.setView('ground')); await q.waitForTimeout(500);   // 進入地面時立即取景
    await q.screenshot({ path: `${OUT}/${name}.png` });
    check(`預覽 ${name}`, t !== null, `f${f} 起推演 ${t?.toFixed(3)}`);
    await q.evaluate(() => window.trisolaris.debug.sandbox.close());
  }
  await q.close();
}
check('主控台無錯誤', errs.length === 0, errs.slice(0, 3).join('｜') || '0 則');
await b.close();
process.exit(failed ? 1 : 0);
