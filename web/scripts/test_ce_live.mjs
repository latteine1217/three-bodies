// 地面即時天象測試。第一部分在 node：LiveSky 與影片資料（fixtures/film_frames.json）等價、調速、取景、極端情況。
// 第二部分在瀏覽器：模擬器的地表畫面與固定資料比對、切換視角時推演連續、暫停與變速、顏色依溫度、極端情況不黑屏、主控台乾淨。
// 用法：node scripts/test_ce_live.mjs [--node]（--node 只跑第一部分；第二部分需 dev server，HC_URL 可指定位址）
import fs from 'node:fs';
import { newState } from '../src/scenes/chaotic_era/timeline.js';
import { NBody, STEP, figure8, randomBound, sunRadius, luminosity, blackbody } from '../src/scenes/chaotic_era/nbody.js';
import { LiveSky, aimSun, RATE, horizon, NIGHT_EV } from '../src/scenes/chaotic_era/live.js';
import { CANONICAL_REF, buildPreset, makeObserver } from '../src/scenes/simulator/presets.js';
import { parseHeights } from '../src/scenes/chaotic_era/terrain_mesh.js';
import { FILM, groundUrl, installFrames } from './ce_page.mjs';

let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const DEG = 180 / Math.PI, ref = CANONICAL_REF;
const film = { gain: FILM.mass.map((m) => m ** 3.5 * ref.fluxUnit), radius: [0.02, 0.02, 0.02] };   // 影片的光度用 m^3.5
const caseAt = (c) => ({ mass: FILM.mass, temp: [5400, 3900, 8000], pos: c.pos, vel: c.vel });
const lit = (q) => ({ gain: q.mass.map((m, i) => luminosity(m, q.temp[i]) * ref.fluxUnit), radius: q.mass.map(sunRadius) });
const tick = (sim, live, t0) => { for (let k = 0; k < sim.sub; k++) sim.step(); return live.step(sim.x, sim.v, t0 + sim.t, STEP); };
// 以 atan2 算夾角：固定資料的方向只存 4 位小數，acos 在 1 附近會把捨入誤差放大到 0.8°
const angle = (a, b) => Math.atan2(Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * DEG;
const finite = (s) => [s.t, s.temp, s.ev, s.night, s.dark, ...s.ang, ...s.flux, ...s.energy, ...s.sunDir.flatMap((v) => v.toArray())].every(Number.isFinite);

// 1. 等價：影片每隔 1 單位取一個起點（位置、速度、溫度），推演 1 單位，在每 10 幀的 t 比對。光度用影片的 m^3.5（模擬器實際使用溫度換算的光度）。
// 影片不含日食減光：照度比不計日食的 full；溫度、夜間程度與調速比到第一次日食為止
{
  const e = { formula: 0, dir: 0, ang: 0, flux: 0, temp: 0, night: 0, pos: 0, drift: 0 }, rate = [];
  let n = 0, clear = 0;
  for (const { start: s0, samples } of FILM.runs) {
    const sim = new NBody(caseAt(s0)), live = new LiveSky(ref);
    live.reset(film, sim.x, sim.v, s0.t);
    live.heat = 10 ** s0.temp * ref.groundRef;   // 接續影片的地表溫度
    for (const w of samples) {
      // sky.py 取的是 t 之後第一個 1e-4 格點的位置：退回同一時刻再比，否則巨日掠過時一格就差 0.3°
      const at = Math.ceil(w.t / 1e-4 - 1e-6) * 1e-4;
      while (s0.t + sim.t < at - 1e-9) tick(sim, live, s0.t);
      const over = at - s0.t - sim.t, x = sim.x.map((c, k) => c + sim.v[k] * over);
      live.evaluate(x, sim.v, at); n++;
      const pure = new LiveSky(ref); pure.stars = film; pure.evaluate(w.pos.flat(), w.vel.flat(), at);   // 不經積分：只驗公式
      w.pos.forEach((p, b) => { e.pos = Math.max(e.pos, Math.hypot(...p.map((v, k) => v - x[b * 3 + k]))); });
      for (let i = 0; i < 3; i++) {
        e.formula = Math.max(e.formula, angle(pure.sun[i], w.sun[i]));
        e.dir = Math.max(e.dir, angle(live.sun[i], w.sun[i])); e.ang = Math.max(e.ang, Math.abs(live.ang[i] - w.ang[i]) * DEG);
        e.flux = Math.max(e.flux, Math.abs(live.full[i] - w.flux[i]) / Math.max(w.flux[i], 0.05));
      }
      e.drift = Math.max(e.drift, Math.abs(sim.drift()));
      if (w.next) rate.push((w.next - w.t) * live.density * DEG);
      if (w.eclipsed) continue;
      clear++;
      e.temp = Math.max(e.temp, Math.abs(live.temp - w.temp)); e.night = Math.max(e.night, Math.abs(live.night - w.night));
    }
  }
  const med = rate.sort((x, y) => x - y)[Math.floor(0.5 * (rate.length - 1))];
  check('等價：太陽方向（公式，直接代入影片位置）', e.formula < 0.2, `${n} 幀，最大差 ${e.formula.toFixed(3)}°`);
  // 初速由軌跡取樣差分而來，巨日近掠後誤差被混沌軌道放大，所以比公式本身寬
  check('等價：太陽方向（推演 1 單位）', e.dir < 0.5, `最大差 ${e.dir.toFixed(3)}°`);
  check('等價：視半徑', e.ang < 0.05, `最大差 ${e.ang.toFixed(4)}°`);
  check('等價：照度', e.flux < 0.02, `最大相對差 ${(e.flux * 100).toFixed(2)}%`);
  check('等價：地表溫度', e.temp < 0.01, `${clear} 幀，最大差 ${e.temp.toFixed(4)}（log10）`);
  check('等價：夜間程度', e.night < 0.05, `${clear} 幀，最大差 ${e.night.toFixed(4)}`);
  check('等價：時間重映射與影片同速', Math.abs(med - 2.61) < 0.05, `影片每幀的可見運動 中位 ${med.toFixed(3)}°`);
  // 影片的軌跡由另一個積分器（DOP853，sim/simulate.py）算出
  check('推演 1 單位與獨立積分的軌跡相符', e.pos < 0.01 && e.drift < 1e-6, `最大位置差 ${e.pos.toExponential(1)}，能量漂移 ${e.drift.toExponential(1)}`);
}

// 2. 調速：由片頭與多組初始條件以 30 fps 推演；看得見的太陽（上緣在地平線上）與星空每幀轉角 ≤ 2.6°（＋容差），巨日時放慢
{
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const cases = [...[['t9', ''], ['t11.8', '（巨日）'], ['t17.8', '（巨日）']].map(([k, note]) => [`影片 ${k}${note}`, caseAt(FILM.cases[k]), FILM.cases[k].t]), ['8 字形', figure8(), 0], ...[1, 2, 3, 4, 5, 6].map((i) => [`隨機 ${i}`, randomBound(rnd), 0])];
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

// 2b. 第一次進地表的取景：對準照度最高且露出地平線的太陽，都不在天上時朝東；俯仰固定 18°
{
  const at = (y, x) => [x, y, -Math.sqrt(1 - x * x - y * y)], az = (v) => Math.atan2(v[0], -v[2]), a = at(0.3, 0.6), c = at(0.5, -0.4), low = at(-0.5, 0.2);
  const sky = (sun, flux) => ({ sun, flux, el: sun.map((v) => Math.asin(v[1]) * DEG), ang: [0.01, 0.01, 0.01] });
  const off = [[[a, c, low], [1, 3, 50], az(c)], [[a, c, low], [4, 3, 50], az(a)], [[low, low, low], [4, 3, 50], Math.PI / 2]].map(([sun, flux, want]) => { const g = aimSun(sky(sun, flux)); return Math.abs(g.yaw - want) + Math.abs(g.pitch - 18 / DEG); });
  check('取景：對準最亮的太陽，沒有太陽時朝東', Math.max(...off) < 1e-9, `最大差 ${Math.max(...off).toExponential(1)}`);
}

// 2c. 顯示時刻：一步的天空轉角大於一幀時，畫面取步與步之間的時刻。暫停時不可漂移，慢速時不可倒退。
// 三體星以 28 單位／秒在 0.05 外掠過太陽 A，太陽正由地平線下升起，density 逐步上升（用錯 density 換算時會一路往回退）
function risingPass(t0) {
  const q = figure8(), { east, up } = horizon(ref.observer, t0), el = -30 / DEG;
  const u = east.map((e, k) => e * Math.cos(el) + up[k] * Math.sin(el)), rise = east.map((e, k) => -e * Math.sin(el) + up[k] * Math.cos(el));
  q.pos[3] = q.pos[0].map((c, k) => c - 0.05 * u[k]); q.vel[3] = q.vel[0].map((c, k) => c - 28 * rise[k]);
  return q;
}
const T885 = FILM.frames[885].t;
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

// 2d. 暗夜程度 dark 只由推演過的天空轉角決定：各種更新率與倍速在同一推演步的值相同；日落、日出都確實走完（不是停住才平滑）；
// 暫停時不變；換軌道（reset）立即就位
{
  const c = FILM.cases.t9, begin = () => { const sim = new NBody(caseAt(c)), live = new LiveSky(ref); live.reset(lit(caseAt(c)), sim.x, sim.v, c.t); return { sim, live, s: newState() }; };
  const play = (fps, speed) => { const o = begin(), at = new Map(); let acc = 0;
    for (let f = 0; f < 10 * fps / speed; f++) { for (acc += RATE / fps * speed; acc > 0;) acc -= tick(o.sim, o.live, c.t); o.live.settle(o.sim.x, o.sim.v, c.t + o.sim.t, acc); at.set(o.sim.steps, o.live.fill(o.s).dark); }
    return { ...o, at }; };
  const base = play(60, 0.25), all = [...base.at.values()]; let gap = 0, same = Infinity;
  for (const [fps, speed] of [[30, 0.25], [30, 1], [60, 1], [30, 4], [60, 4]]) { let n = 0;
    for (const [k, v] of play(fps, speed).at) if (base.at.has(k)) { gap = Math.max(gap, Math.abs(v - base.at.get(k))); n++; }
    same = Math.min(same, n); }
  check('暗夜程度與幀率、倍速無關', gap === 0 && same > 20 && Math.min(...all) < 0.02 && Math.max(...all) > 0.98, `0.25×～4×、30／60 fps：至少 ${same} 個相同時刻，最大差 ${gap.toExponential(1)}；範圍 ${Math.min(...all).toFixed(2)}~${Math.max(...all).toFixed(2)}`);
  const o = begin(); while (!(Math.abs(o.live.rawDark - o.live.dark) > 0.4)) tick(o.sim, o.live, c.t);   // 停在轉換途中
  const mid = o.live.dark; let held = 0;
  for (let i = 0; i < 30; i++) { o.live.settle(o.sim.x, o.sim.v, c.t + o.sim.t, 0); held = Math.max(held, Math.abs(o.live.fill(o.s).dark - mid)); }
  o.live.reset(o.live.stars, o.sim.x, o.sim.v, c.t + o.sim.t);
  check('暗夜程度：暫停時不變、換軌道立即就位', held === 0 && Math.abs(o.live.rawDark - mid) > 0.4 && o.live.dark === o.live.rawDark, `轉換途中 ${mid.toFixed(2)}，暫停 30 幀變化 ${held}；重設後 ${o.live.dark.toFixed(2)}（目標 ${o.live.rawDark.toFixed(2)}）`);
}

// 2e. 日落、日出：以 1×、30 fps 逐幀推演三個情境預設，找出所有轉換（暗夜目標越過 0.5）。瀏覽器部分（4b）用同一份資料實際算圖
const DAWN = ['chaotic_era', 'binary_distant', 'three_suns'].map((id) => {
  const { init, params, observer } = buildPreset(id), at = { ...ref, observer: makeObserver(observer) }, sim = new NBody(init, params), live = new LiveSky(at), seq = [], turns = [];
  live.reset(lit({ ...init }), sim.x, sim.v, 0);
  for (let f = 0, acc = 0; f < 2700 && sim.crashed < 0 && !sim.collision; f++) {
    if (f) for (acc += RATE / 30; acc > 0 && sim.crashed < 0 && !sim.collision;) acc -= tick(sim, live, 0);
    seq.push({ t: live.t, temp: live.temp, ev: live.ev, night: live.night, dark: live.dark, raw: live.rawEv + NIGHT_EV * live.rawDark, rawDark: live.rawDark, el: [...live.el],
      sunDir: live.sun.map((v) => [...v]), ang: [...live.ang], dist: [...live.dist], flux: [...live.flux], energy: [...live.energy] });
    if (f && (seq[f].rawDark > 0.5) !== (seq[f - 1].rawDark > 0.5)) turns.push({ f, set: seq[f].rawDark > 0.5 });
  }
  return { id, seq, turns, temp: init.temp };
});
{
  // 實際算圖量到的「畫面平均亮度 30／255 所需總曝光」（單一太陽，列 = 照度、欄 = 仰角；見 live.js 的 nightExposure）。多顆太陽時亮度相加
  const EL = [-14, -10, -8, -6, -4, -2, 0, 2, 5, 8, 14, 25, 50], FLUX = [0.01, 0.03, 0.1, 0.3, 1, 5], NIGHT = 0.032;   // NIGHT：沒有太陽時的亮度
  const NEED = [[4.94, 4.94, 4.97, 4.97, 4.97, 4.91, 4.77, 4.56, 4.24, 4.06, 3.83, 3.62, 3.48], [4.94, 4.97, 5, 5.03, 5, 4.85, 4.5, 4.03, 3.42, 3.1, 2.75, 2.45, 2.22],
    [4.97, 5.09, 5.15, 5.21, 5.12, 4.71, 3.89, 3.04, 2.07, 1.63, 1.16, 0.78, 0.52], [5.06, 5.44, 5.67, 5.85, 5.56, 4.36, 2.83, 1.57, 0.46, -0.1, -0.59, -0.98, -1.21],
    [4.97, 5.29, 5.38, 5.32, 4.42, 2.66, 0.93, -0.36, -1.5, -2.29, -2.88, -3.38, -3.2], [4.65, 4.74, 4.44, 3.86, 2.22, 0.11, -1.71, -3.08, -4.37, -5.14, -5.99, -5.99, -5.99]];
  const find = (a, x) => { const c = Math.min(Math.max(x, a[0]), a.at(-1)); let k = 1; while (c > a[k]) k++; return [k - 1, (c - a[k - 1]) / (a[k] - a[k - 1])]; }, mix = (a, b, u) => a + (b - a) * u, LOG = FLUX.map(Math.log);
  const need = (s) => -Math.log2(NIGHT + s.flux.reduce((y, f, i) => { const [r, u] = find(LOG, Math.log(f)), [c, w] = find(EL, s.el[i]);
    return y + Math.max(2 ** -mix(mix(NEED[r][c], NEED[r][c + 1], w), mix(NEED[r + 1][c], NEED[r + 1][c + 1], w), u) - NIGHT, 0) * (f / Math.min(Math.max(f, FLUX[0]), FLUX.at(-1))); }, 0));   // 超出量測範圍的照度按比例
  let low = 0, where = '', jump = 0, n = 0;
  for (const { id, seq, turns } of DAWN) {
    n += turns.length;
    for (const { f } of turns) for (let k = Math.max(f - 6, 0); k < Math.min(f + 20, seq.length); k++) { const d = need(seq[k]) - (seq[k].ev + NIGHT_EV * seq[k].dark); if (d > low) { low = d; where = `${id} 第 ${k} 幀`; } }
    for (let k = 1; k < seq.length; k++) jump = Math.max(jump, Math.abs(seq[k].dark - seq[k - 1].dark));
  }
  // 0.5 EV 約為平均亮度 30 → 23／255
  check('日落、日出：曝光足以維持夜晚的亮度', n > 100 && low < 0.5, `${n} 次轉換，曝光最多不足 ${low.toFixed(2)} EV（${where || '無'}）`);
  check('日落、日出：三個情境的 dark 都平滑', jump < 0.15, `單幀最大變化 ${jump.toFixed(3)}`);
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
  const q = make(), sim = new NBody(q), live = new LiveSky(ref), s = newState(); live.reset(lit(q), sim.x, sim.v, 0);
  let ok = finite(live.fill(s)), ang = 0, lo = Infinity, hi = -Infinity, night = 0;
  for (let k = 0; k < 20000 && sim.crashed < 0; k++) {
    const d = tick(sim, live, 0); if (sim.crashed >= 0) break;
    ok &&= finite(live.fill(s)) && d > 0 && Number.isFinite(aimSun(live).yaw);
    ang = Math.max(ang, ...s.ang.map((a) => a * DEG)); lo = Math.min(lo, s.temp); hi = Math.max(hi, s.temp); night = Math.max(night, s.night);
  }
  const want = { 墜入太陽: sim.crashed === 0 && ang > 30, 貼近太陽: ang > 30, 被甩出: night === 1 && lo < -2, 極熱: hi > 2, 極冷: lo < -2 }[name] ?? true;
  check(`極端：${name}`, ok && want && sim.steps > 100, `t = ${sim.t.toFixed(2)}，視半徑最大 ${ang.toFixed(1)}°，溫度 ${lo.toFixed(2)}~${hi.toFixed(2)}，夜 ${night.toFixed(2)}`);
}
if (process.argv[2] === '--node') process.exit(failed ? 1 : 0);

// === 瀏覽器 ===
const { chromium } = await import('playwright');
const BASE = process.env.HC_URL ?? 'http://localhost:5173', PNG = { style: 'body > :not(#view) { visibility: hidden !important; }' };
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] }), errs = [];
const open = async (url, width = 1280, height = 720) => {
  const p = await b.newPage({ viewport: { width, height } });
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' || /WebGPU.*(error|invalid)|validation/i.test(m.text())) errs.push(m.text()); });
  await p.goto(url);
  await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
  return p;
};
// 兩張圖（data URL）的 PSNR、最大差、平均亮度（在頁面裡解碼）
const diff = (p, a, c) => p.evaluate(async ([a, c]) => {
  const px = async (s) => { const i = await createImageBitmap(await (await fetch(s)).blob()), g = new OffscreenCanvas(i.width, i.height).getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
  const [x, y] = [await px(a), await px(c)]; let se = 0, max = 0, m = [0, 0];
  for (let i = 0; i < x.length; i++) if (i % 4 < 3) { const d = x[i] - y[i]; se += d * d; max = Math.max(max, Math.abs(d)); m[0] += x[i]; m[1] += y[i]; }
  const n = x.length * 0.75; return { psnr: se ? 10 * Math.log10(65025 * n / se) : Infinity, max, mean: m.map((v) => v / n) };
}, [a, c]);
const show = (d) => `PSNR ${d.psnr === Infinity ? 'inf' : d.psnr.toFixed(1)} dB、最大差 ${d.max}、平均亮度 ${d.mean.map((v) => v.toFixed(1)).join(' / ')}`;

// 4. 同一鏡頭比對地表畫面：由前 60 幀的起點推演到第 f 幀的時間，與固定資料的天空狀態各畫一次。曝光用影片的值，只剩推演與公式的差
{
  const p = await open(groundUrl(BASE, 1280, 720)), shot = (f) => p.evaluate((f) => { window.__ce.draw(f); return document.querySelector('#view').toDataURL(); }, f);
  for (const f of [300, 885, 1700]) {
    const c = FILM.cases[`f${f - 60}`], w = FILM.frames[f], sim = new NBody(caseAt(c)), live = new LiveSky(ref);
    live.reset(film, sim.x, sim.v, c.t); live.heat = 10 ** c.temp * ref.groundRef;
    while (c.t + sim.t < w.t - 1e-9) tick(sim, live, c.t);
    const over = w.t - c.t - sim.t; live.evaluate(sim.x.map((q, k) => q + sim.v[k] * over), sim.v, w.t);
    const run = { ...w, sun: live.sun, ang: live.ang, flux: live.flux, energy: live.energy, temp: live.temp, night: live.night };
    await installFrames(p, FILM.frames); const data = await shot(f);
    await installFrames(p, { [f]: run }); const same = await diff(p, data, await shot(f));
    check(`地面畫面 f${f} 與影片資料相符`, same.psnr > 35, show(same));
  }
  await p.close();
}

// 4b. 日落、日出實際算圖：每次轉換前 3 幀到後 14 幀，朝轉換中的太陽與背向各畫一張，取平均亮度（0~255）
{
  const p = await open(groundUrl(BASE, 320, 180), 320, 180), file = fs.readFileSync(new URL('../public/scenes/chaotic_era/ground_height.bin', import.meta.url));
  const eye = parseHeights(new Uint8Array(file).buffer).height.at(-1) + 1.7;   // 站在地形中心；視窗須與畫布同大，雪片大小依視窗高度計算
  const bright = (id, jobs) => p.evaluate(([colors, jobs, eye]) => {
    const { ground: G, groundState: s, camera: c, renderer } = window.trisolaris.debug, g = new OffscreenCanvas(320, 180).getContext('2d', { willReadFrequently: true });
    G.setSunColors(colors); c.fov = 60; c.updateProjectionMatrix(); G.csm.updateFrustums();
    return jobs.map(({ s: r, az, k: frame }) => {
      r.sunDir.forEach((v, i) => s.sunDir[i].set(...v));
      for (const k of ['ang', 'dist', 'flux', 'energy']) s[k] = [...r[k]];
      for (const k of ['t', 'temp', 'ev', 'night', 'dark']) s[k] = r[k];
      c.position.set(0, eye, 0); c.rotation.set(8 * Math.PI / 180, -az, 0, 'YXZ');
      renderer.updateFrame(1 / 30); G.applyState(s, frame, true); G.composer.render(); g.drawImage(renderer.domElement, 0, 0, 320, 180);
      const a = g.getImageData(0, 0, 320, 180).data; let y = 0; for (let i = 0; i < a.length; i += 4) y += a[i] + a[i + 1] + a[i + 2];
      return y / (a.length * 0.75); });
  }, [DAWN.find((d) => d.id === id).temp.map(blackbody), jobs, eye]);
  let dip = { r: Infinity }, glare = { y: 0 }, n = 0;
  for (const { id, seq, turns } of DAWN) {
    const calm = seq.map((s, k) => k).filter((k) => seq[k].rawDark > 0.99 && Math.max(...seq[k].el) < -20 && Math.max(...seq[k].flux) < 3 && 3 + NIGHT_EV - seq[k].ev - NIGHT_EV * seq[k].dark < 0.1);   // 穩定的夜晚：太陽都在 -20° 以下（相撞前照度數十倍的巨日除外，天空仍亮）、曝光已適應
    for (const { f, set } of turns) {
      const near = seq[f], q = seq[Math.max(f - 3, 0)], score = (i) => (Math.abs(near.el[i]) < 12 && (near.el[i] < q.el[i]) === set ? near.flux[i] : -1), hero = [0, 1, 2].reduce((a, i) => (score(i) > score(a) ? i : a), 0);
      const v = near.sunDir[hero], az = Math.atan2(v[0], -v[2]), ks = Array.from({ length: 18 }, (_, i) => f - 3 + i).filter((k) => k >= 0 && k < seq.length);
      ks.push(calm.reduce((a, k) => (Math.abs(k - f) < Math.abs(a - f) ? k : a), calm[0]));   // 最後一張：時間最近的穩定夜晚
      const y = await bright(id, ks.flatMap((k) => [0, Math.PI].map((d) => ({ s: seq[k], az: az + d, k })))), m = ks.map((_, i) => (y[2 * i] + y[2 * i + 1]) / 2), night = m.pop(); ks.pop(); n++;
      ks.forEach((k, i) => { const over = seq[k].ev + NIGHT_EV * seq[k].dark - seq[k].raw;
        if (m[i] / night < dip.r) dip = { r: m[i] / night, y: m[i], night, at: `${id} 第 ${k} 幀` };
        if (!set && over > 0.6 && m[i] > glare.y) glare = { y: m[i], over, at: `${id} 第 ${k} 幀` }; });
    }
  }
  // 門檻 0.75：穩定夜晚本身隨積雪與殘餘星光就在約 33~49 之間變動，低 25% 仍在這個範圍附近；只靠低通時最低只有 0.01~0.1
  check('日落、日出畫面：不比穩定的夜晚暗', n > 100 && dip.r > 0.75, `${n} 次轉換，最低 ${dip.y.toFixed(1)}，鄰近夜晚 ${dip.night.toFixed(1)}（比例 ${dip.r.toFixed(2)}，${dip.at}）`);
  // 曝光還高於已適應值 0.6 EV 以上時，畫面不該已是白晝的亮度（一般白晝 100~120）
  check('日出畫面：曝光適應前不過曝', glare.y < 100, `曝光未適應時最亮 ${glare.y.toFixed(1)}（${glare.at ?? '無'}，高 ${glare.over?.toFixed(2) ?? 0} EV）`);
  await p.close();
}

// 5. 模擬器：切換視角時推演連續、暫停、變速
const p = await open(`${BASE}/?scene=simulator&view=ground`), settle = (ms = 500) => p.waitForTimeout(ms);
const grab = async () => `data:image/png;base64,${(await p.locator('#view').screenshot(PNG)).toString('base64')}`;
const drawn = () => p.evaluate(async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); });   // 等畫面真的更新過，不靠固定時間
const ui = () => p.evaluate(() => { const D = window.trisolaris.debug, q = (s) => document.querySelector(s); return { t: D.sim.t, running: D.running, view: D.view, era: q('#era').textContent, text: q('#clock').textContent, now: performance.now(), clock: D.ground.sky.domeMat.uniforms.uTime.value }; });
// 由參數面板填入任意初值並套用（套用後即開始推演）
await p.evaluate(() => { window.__apply = (q) => {
  const put = (k, v) => { document.querySelector(`[data-key="${k}"]`).value = v; };
  q.mass.forEach((v, i) => put(`mass.${i}`, v)); q.temp.forEach((v, i) => put(`temp.${i}`, v));
  for (const f of ['pos', 'vel']) q[f].forEach((r, i) => r.forEach((v, j) => put(`${f}.${i}.${j}`, v)));
  document.querySelector('[data-key="mass.0"]').dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('[data-act="apply"]').click();
  const got = window.trisolaris.debug.config.init;
  if (JSON.stringify(got.vel) !== JSON.stringify(q.vel) || JSON.stringify(got.temp) !== JSON.stringify(q.temp)) throw new Error('初值沒有套用');
}; });
const apply = async (q) => { await p.evaluate((q) => window.__apply(q), q); await drawn(); };
{
  const log = await p.evaluate(async () => {   // 逐幀記錄推演時間，期間來回切換兩次
    const D = window.trisolaris.debug, out = [], t1 = performance.now(), keys = [300, 1100, 1900, 2700];
    while (performance.now() - t1 < 3400) { const now = await new Promise(requestAnimationFrame); if (performance.now() - t1 > keys[0]) { keys.shift(); dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV' })); }
      out.push([D.sim.t, now, D.view]); }
    return out; });
  // 每幀的推演量不超過這段時間該走的量；取前後共 3 幀的時間，容許記錄與動畫迴圈的先後次序
  const step = log.slice(3).map((x, i) => [x[0] - log[i + 2][0], (x[1] - log[i][1]) / 1000]);
  check('切換視角時推演時間連續', step.every(([d, s]) => d >= 0 && d <= s * RATE / ref.observer.omega + 2e-4) && log.some((x) => x[2] === 'space') && log.some((x) => x[2] === 'ground') && log.at(-1)[0] > log[0][0],
    `${log.length} 幀，每幀最多 ${Math.max(...step.map((x) => x[0])).toFixed(4)} 單位，t ${log[0][0].toFixed(3)} → ${log.at(-1)[0].toFixed(3)}`);
  await settle();
  const g1 = await ui(); await settle(); const g2 = await ui();
  check('地面推演：時鐘前進、介面顯示紀元與模擬時間', g2.view === 'ground' && g2.t > g1.t && g1.running && g2.text.includes('模擬時間') && g2.era.includes('紀元'), `${g2.era}｜${g2.text}`);
  await p.keyboard.press('KeyP'); await drawn(); const h1 = await ui(); await settle(300); const h2 = await ui();
  check('地面暫停', !h1.running && h1.t === h2.t, `t = ${h1.t.toFixed(3)}`);
  await p.keyboard.press('KeyP');
  const rate = async () => { const a = await ui(); await settle(1000); const c = await ui(); return (c.clock - a.clock) / (c.now - a.now) * 1000; };
  const r1 = await rate(); await p.keyboard.press('BracketRight'); const r2 = await rate(); await p.keyboard.press('BracketLeft');
  check('地面 [ ] 變速', Math.abs(r2 / r1 - 2) < 0.3, `${r1.toFixed(2)} → ${r2.toFixed(2)} 倍`);
}

// 5b. 高密度近掠：畫面用的 state 在暫停時不動、0.25× 時不倒退（同步逐幀算，不受動畫迴圈影響）
{
  const q = risingPass(0), pass = await p.evaluate((q) => { const T = window.trisolaris, D = T.debug, sp = document.querySelector('#speed'), snap = () => ({ t: D.groundState.t, d: D.groundState.sunDir[0].toArray() });
    const key = () => dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP' }));
    sp.value = '0.25'; window.__apply(q); T.renderFrame(1); key(); const running = D.running, paused = []; for (let i = 0; i < 30; i++) { T.renderFrame(1); paused.push(snap()); }
    window.__apply(q); const slow = []; let held = 0; for (let i = 0; i < 60; i++) { const n = D.sim.steps; T.renderFrame(1); if (D.sim.steps === n) held++; slow.push(snap()); } sp.value = '1';
    return { running, held, paused, slow }; }, q);
  const drift = Math.max(...pass.paused.map((s) => Math.abs(s.t - pass.paused[0].t))), sway = Math.max(...pass.paused.map((s) => angle(s.d, pass.paused[0].d))), rewind = Math.max(...pass.slow.slice(1).map((s, i) => pass.slow[i].t - s.t));
  check('畫面：暫停時天象不動', !pass.running && drift === 0 && sway < 1e-9, `30 幀：t 漂移 ${drift.toExponential(1)}、太陽移動 ${sway.toFixed(3)}°`);
  check('畫面：0.25× 時地面時間不倒退', rewind <= 0 && pass.slow.at(-1).t > pass.slow[0].t, `60 幀（${pass.held} 幀沒有推進整步）最大倒退 ${rewind.toExponential(1)}`);
}

// 5c. 太陽顏色依溫度套用到天空、太陽本體與光源；換回原預設後還原
const TINTS = [40000, 1000, 6000], tint = (cs) => cs.map((c) => ({ sun: [...c], sky: c.map((x) => 0.4 + 0.6 * x), light: [...c] }));
{
  const colors = () => p.evaluate(() => { const G = window.trisolaris.debug.ground; return [0, 1, 2].map((i) => ({ sun: G.sky.suns[i].material.uniforms.uCol.value.toArray(), sky: G.sky.domeMat.uniforms.uSunTint.value[i].toArray(), light: G.sunLights[i].color.toArray() })); });
  const off = (a, c) => Math.max(...a.flatMap((x, i) => ['sun', 'sky', 'light'].flatMap((k) => x[k].map((v, j) => Math.abs(v - c[i][k][j])))));
  const preset = async () => { await p.evaluate(() => window.trisolaris.debug.selectPreset('chaotic_era')); await drawn(); return off(await colors(), tint([5400, 3900, 8000].map(blackbody))); };
  const base = await preset(); await apply({ ...figure8(), temp: TINTS }); const on = off(await colors(), tint(TINTS.map(blackbody))), back = await preset();
  check('地面太陽顏色依溫度套用並還原', Math.max(base, on, back) < 1e-6, `${TINTS.join('／')} K：與黑體色最大差 ${on.toExponential(1)}；預設 ${base.toExponential(1)}、換回預設 ${back.toExponential(1)}`);
}

// 5d. 大氣光學的恆星本色（uSunCol：暮光、冰晶、飛星微暈）與低空沙塵的雙色暮光。
// 暮光色由畫面用的 uDustTint 反推：開、關 dual 各畫一次，差值 = 權重 k ×（照度加權的恆星色 − 原色）。照度改為 1/d²（各星光度相同），讓 1000 K 的太陽也有份量
{
  const optics = () => p.evaluate(() => { const D = window.trisolaris.debug, G = D.ground, st = D.groundState, ss = D.THREE.MathUtils.smoothstep;
    window.trisolaris.renderFrame(1); st.flux = st.dist.map((d) => 1 / (d * d));
    const draw = (dual) => { G.opts.dual = dual; G.applyState(st, 1, true); return G.sky.domeMat.uniforms.uDustTint.value.toArray(); }, t0 = draw(0), t1 = draw(1);
    const k = 0.42 * (1 - 0.7 * Math.min(Math.max((st.temp - 0.1) / 0.5, 0), 1)), cols = (m) => m.uniforms.uSunCol.value.map((v) => v.toArray());
    return { dome: cols(G.sky.domeMat), cube: cols(G.sky.cubeMat), dusk: t0.map((v, i) => v + (t1[i] - v) / k), w: st.flux.map((f, i) => Math.min(f, 4) * ss(st.sunDir[i].y, -0.15, 0.35)) }; });
  const LUMA = [0.2126, 0.7152, 0.0722], far = (a, c) => Math.max(...a.flat().map((v, i) => Math.abs(v - c.flat()[i])));
  const duskOf = (w, cs) => { const c = [0, 1, 2].map((k) => w.reduce((s, x, i) => s + x * cs[i][k], 0)), y = c.reduce((s, v, k) => s + v * LUMA[k], 0); return c.map((v) => v / y); };
  const seen = [];
  for (const T of [[40000, 40000, 40000], [1000, 1000, 1000], TINTS]) {
    await apply({ ...figure8(), temp: T });
    const o = await optics(), cs = T.map(blackbody); seen.push({ T, tone: o.dusk, col: Math.max(far(o.dome, cs), far(o.cube, cs)), dusk: far(o.dusk, duskOf(o.w, cs)), w: o.w.reduce((a, x) => a + x) });
  }
  check('大氣光學：uSunCol（天空與照明 cube）依溫度套用', seen.every((x) => x.col < 1e-6), seen.map((x) => `${x.T.join('／')} K 差 ${x.col.toExponential(1)}`).join('、'));
  check('大氣光學：雙色暮光依溫度套用', seen.every((x) => x.dusk < 1e-4 && x.w > 0.02), seen.map((x) => `${x.T.join('／')} K 暮光 ${x.tone.map((v) => v.toFixed(2))}（差 ${x.dusk.toExponential(1)}）`).join('、'));
}

// 5e. 大氣光學的動畫時間：推演時一起前進，暫停時畫面逐像素凍結。取酷熱、煙雲可見的時刻，畫面才對時間敏感
{
  await apply(EXTREME.極熱()); await p.evaluate(() => window.trisolaris.debug.advance(0.3));
  const anim = () => p.evaluate(() => { const G = window.trisolaris.debug.ground, u = G.sky.domeMat.uniforms; return { now: performance.now(), t: u.uTime.value, sun: G.sky.suns[0].material.uniforms.uT.value, lens: G.lens.uniforms.uTime.value, ember: u.uEmber.value }; });
  await drawn(); const a1 = await anim(); await settle(); const a2 = await anim(), dt = a2.t - a1.t, real = (a2.now - a1.now) / 1000;
  await p.keyboard.press('KeyP'); await drawn();
  const a3 = await anim(), p1 = await grab(); await settle(); const a4 = await anim(), p2 = await grab();
  const thawed = await p.evaluate(async () => { const sky = window.trisolaris.debug.ground.sky, u = sky.domeMat.uniforms, t = u.uTime.value; sky.setLook = ((f) => (s, c, e, time, d) => f.call(sky, s, c, e, time + 5, d))(Object.getPrototypeOf(sky).setLook); for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame); return u.uTime.value - t; });
  const p3 = await grab(); await p.evaluate(() => { delete window.trisolaris.debug.ground.sky.setLook; });
  check('大氣光學：動畫時間跟著推演時鐘', dt > 0 && Math.abs(dt - real) < 0.1 && a2.sun === a2.t && a2.lens === a2.t, `經過 ${real.toFixed(3)} 秒、動畫 +${dt.toFixed(3)} 秒`);
  check('大氣光學：暫停時畫面凍結', a3.t === a4.t && a3.ember > 0.5 && p1 === p2 && p1 !== p3, `兩次截圖${p1 === p2 ? '相同' : '不同'}；煙雲 ${a3.ember.toFixed(2)}；對照：動畫時間 +${thawed.toFixed(0)} 秒時${p1 === p3 ? '相同（截圖對時間不敏感）' : '不同'}`);
}

// 6. 極端情況的畫面：不黑屏、主控台乾淨（NaN 會讓整個畫面變黑）
for (const [name, at] of Object.entries({ 墜入太陽: 5, 貼近太陽: 0.05, 被甩出: 1, 極熱: 0.3, 極冷: 0.3 })) {
  await apply(EXTREME[name]()); await p.evaluate((at) => window.trisolaris.debug.advance(at), at);
  await settle(800);
  const g = await grab(), d = await diff(p, g, g), u = await ui();
  check(`極端畫面：${name}`, d.mean[0] > 1.5 && u.running, `${u.era}，平均亮度 ${d.mean[0].toFixed(1)}`);
}
await p.close();
check('主控台無錯誤', errs.length === 0, errs.slice(0, 3).join('｜') || '0 則');
await b.close();
process.exit(failed ? 1 : 0);
