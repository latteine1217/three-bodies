// 動態桌布邏輯測試（零瀏覽器依賴）：換組條件、輪播與固定預設、淡入淡出、幀率節流與恢復後不追趕、鏡頭構圖與平順度。
import { NBody, STEP } from '../src/scenes/chaotic_era/nbody.js';
import { RATE } from '../src/scenes/chaotic_era/live.js';
import { PRESETS, CANONICAL_REF, buildPreset } from '../src/scenes/simulator/presets.js';
import {
  DEFAULT_SPEED, Director, FADE, FPS, FrameClock, MAX_DT, OrbitRig, PLAY_LIMIT, buildWallpaperPreset, endReason, parseSpeed,
} from '../src/scenes/simulator/wallpaper_logic.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const seeded = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const make = (id = 'figure8') => { const c = buildPreset(id, seeded(1)); return new NBody(c.init, c.params); };

// 1. 四種結束條件，用真正的積分器走到該狀態
const crash = make(), eject = make(), lost = make(), nan = make();
for (let k = 0; k < 3; k++) { crash.x[9 + k] = crash.x[k] + (k === 0 ? 0.06 : 0); crash.v[9 + k] = crash.v[k] - (k === 0 ? 1 : 0); }
while (crash.crashed < 0 && crash.t < 1) crash.step();
eject.v.set([0, 0, 30], 9);   // 垂直軌道面飛出，不會撞上太陽
while (!eject.ejected() && eject.t < 1) eject.step();
lost.x[0] = 30;
nan.x[0] = NaN; nan.step();
const reasons = [endReason(crash, false, 0), endReason(eject, false, 0), endReason(lost, false, 0), endReason(nan, !nan.x.every(Number.isFinite), 0),
  endReason(make(), false, PLAY_LIMIT), endReason(make(), false, PLAY_LIMIT - 1)];
check('結束條件：墜毀、行星甩出、太陽甩出、發散、逾時、正常', reasons.join() === 'crashed,ejected,ejected,broken,timeout,', reasons.map(String).join('、'));

// 2. 每種條件都會淡出到全黑、換組、再淡入；換組只發生在全黑時
const play = (preset, sim, broken = false, limit = 30) => {
  const loads = [], seen = [];
  const d = new Director({ preset, rnd: () => 0, load: (id) => loads.push({ id, opacity: d0.opacity }) });
  function step() { d0.opacity = d.opacity; d.update(1 / FPS, loads.length === 1 ? sim : make(), broken && loads.length === 1); seen.push(d.opacity); }
  let n = 0;
  while (loads.length < 2 && n < limit * FPS) { step(); n++; }
  const at = n / FPS;
  for (let k = 0; k < (FADE + 0.5) * FPS; k++) step();
  const jump = Math.max(...seen.slice(1).map((o, i) => Math.abs(o - seen[i])));
  return { d, ids: loads.map((l) => l.id), at, jump, dark: Math.min(...seen) === 0, back: d.opacity === 1 && d.phase === 'play' };
};
const d0 = { opacity: 1 };
for (const [name, sim, broken, limit] of [['墜毀', crash, false, 30], ['甩出', eject, false, 30], ['發散', nan, true, 30], ['逾時', make(), false, PLAY_LIMIT + 30]]) {
  const r = play(null, sim, broken, limit);
  check(`${name}後淡出、換下一組、淡入`, r.ids.length === 2 && r.ids[0] !== r.ids[1] && r.dark && r.back && r.jump <= 1 / FPS / FADE + 1e-9, `${r.ids.join(' → ')}，${r.at.toFixed(1)} s 換組`);
  const f = play('moth1', sim, broken, limit);
  check(`${name}後固定預設重播同一組`, f.ids.join() === 'moth1,moth1' && f.dark && f.back, f.ids.join(' → '));
}

// 3. 輪播：預設與隨機束縛解交替，每個預設都輪得到；不認得的預設視為輪播
const order = [], dd = new Director({ preset: 'nope', rnd: () => 0.4, load: (id) => order.push(id) });
for (let k = 0; k < 11; k++) { dd.phase = 'out'; dd.opacity = 0; dd.update(1, make(), false); }
check('輪播交替預設與隨機解，涵蓋所有預設', order.every((id, i) => (id === 'random') === (i % 2 === 1)) && new Set(order).size === PRESETS.length, order.join(' '));
dd.phase = 'out'; dd.opacity = 0.3; const before = order.length; dd.settle();
check('淡出途中暫停：換好下一組並恢復全亮', dd.opacity === 1 && dd.phase === 'play' && order.length === before + 1);

// 手動換組：走完淡出才載入；固定、解除固定與不合法的 id
{
  const ids = [], d = new Director({ rnd: () => 0, load: (id) => ids.push(id) }), run = (s) => { for (let k = 0; k < s * FPS; k++) d.update(1 / FPS, make(), false); };
  d.next(); run(FADE / 2);
  const mid = d.opacity > 0 && d.opacity < 1 && ids.length === 1;
  d.next(); run(FADE * 2);   // 淡出途中再按一次不會多跳一組
  check('下一組：淡出後換組再淡入，連按只換一次', mid && ids.length === 2 && d.opacity === 1 && d.phase === 'play', ids.join(' → '));
  d.setPreset('moth1'); run(FADE * 2 + 0.5);
  const fixed = d.id === 'moth1' && ids.length === 3;
  d.setPreset('moth1'); const same = d.phase === 'play';
  d.setPreset('figure8'); run(FADE / 2); d.setPreset('butterfly1'); run(FADE * 2);
  check('固定某組：淡入淡出切換，重複指定不打斷，途中改選以最後為準', fixed && same && d.id === 'butterfly1' && ids.length === 4, ids.join(' → '));
  d.setPreset(null); run(FADE * 2 + 0.5);
  const auto = d.fixed === null && ids.length === 5 && d.id !== 'butterfly1', current = d.id;
  d.setPreset(current);
  check('改回自動輪播立即換組；固定正在播放的那組不打斷', auto && d.fixed === current && d.phase === 'play', ids.join(' → '));
  let threw = false;
  try { d.setPreset('nope'); } catch (e) { threw = e instanceof RangeError; }
  check('不認得的 id 丟出錯誤，不改變狀態', threw && d.fixed === current && d.phase === 'play');
}

// 4. 節流與恢復
const rate = (hz) => { const c = new FrameClock(); let n = 0, sum = 0; for (let k = 0; k <= hz * 10; k++) { const dt = c.tick(k * 1000 / hz + (k % 3) * 0.3); if (dt !== null) { n++; sum += dt; } } return { fps: n / 10, sum }; };
const rates = [24, 60, 75, 120, 144].map((hz) => [hz, rate(hz)]);
check('幀率不超過 30，推演時間等於實際時間', rates.every(([, r]) => r.fps <= 30.1 && Math.abs(r.sum - 10) < 0.06) && rates[1][1].fps > 29.5, rates.map(([hz, r]) => `${hz} Hz → ${r.fps.toFixed(1)} fps`).join('、'));
const c = new FrameClock(); c.tick(0); c.tick(34);
const wake = [8 * 3600e3, 8 * 3600e3 + 10, 8 * 3600e3 + 34].map((t) => c.tick(t));
check('暫停 8 小時後恢復只推進一幀，也不連續補幀', wake[0] === MAX_DT && wake[1] === null && wake[2] < 0.04, wake.join('、'));
c.reset();
check('reset 後第一幀不推進', c.tick(1e9) === null);

check('speed 參數', [[null, DEFAULT_SPEED], ['', DEFAULT_SPEED], ['abc', DEFAULT_SPEED], ['2', 2], ['0', 0.05], ['99', 4]].every(([raw, v]) => parseSpeed(raw) === v));

// 5. 鏡頭：以預設速度播放，太陽大致留在畫面內；鏡頭不突然移動
const tan = Math.tan(20 * Math.PI / 180), perSec = RATE / CANONICAL_REF.observer.omega * DEFAULT_SPEED;
for (const [id, aspect, seed] of [...PRESETS.map((p) => [p.id, 1.55, 3]), ['binary_distant', 0.6, 3], ['random', 2.3, 8]]) {
  const cfg = buildWallpaperPreset(id, seeded(seed)), sim = new NBody(cfg.init, cfg.params), rig = new OrbitRig(40);
  let inside = 0, total = 0, prev = null, pv = null, top = 0, jerk = 0;
  for (let f = 0; f < 120 * FPS && !endReason(sim, false, 0); f++) {
    for (let n = Math.round(perSec / FPS / STEP) * sim.sub; n > 0; n--) sim.step();
    const com = sim.centerOfMass(), suns = [0, 3, 6].map((i) => [sim.x[i] - com[0], sim.x[i + 2] - com[2], -(sim.x[i + 1] - com[1])]);
    const pos = rig.update(1 / FPS, suns, aspect), { back, right, up } = rig.axes();
    for (const s of suns) {
      const e = s.map((v, k) => v - pos[k]), dot = (a) => a[0] * e[0] + a[1] * e[1] + a[2] * e[2], z = -dot(back);
      total++;
      if (z > 0 && Math.abs(dot(right)) < z * tan * aspect && Math.abs(dot(up)) < z * tan) inside++;
    }
    const v = prev && pos.map((p, k) => (p - prev[k]) * FPS);
    if (v) top = Math.max(top, Math.hypot(...v));
    if (v && pv) jerk = Math.max(jerk, Math.hypot(...v.map((p, k) => p - pv[k])));
    prev = pos; pv = v;
  }
  check(`鏡頭構圖 ${id}（${aspect}:1）`, inside / total > 0.97 && top < 1.5 && jerk < 0.1, `畫面內 ${(100 * inside / total).toFixed(1)}%、最快 ${top.toFixed(2)} 單位/s、逐幀速度變化 ${jerk.toFixed(3)}、播放 ${(total / 3 / FPS).toFixed(0)} s`);
}

// 6. 視窗尺寸為 0（尚未排版、短暫收起）時 aspect 是 NaN、0 或 Infinity：不可汙染鏡頭狀態，恢復後第一幀就正確
const pts = [[1, 0, 0], [-1, 0.2, 0.5], [0, 0, -1]], want = Math.hypot(...new OrbitRig(40).update(1 / FPS, pts, 1.6));
for (const bad of [NaN, 0, Infinity, -1]) {
  const fresh = new OrbitRig(40), used = new OrbitRig(40);
  used.update(1 / FPS, pts, 1.6);
  const got = [fresh, used].map((rig) => { for (let k = 0; k < 30; k++) rig.update(1 / FPS, pts, bad); const o = rig.update(1 / FPS, pts, 1.6); return o ? Math.hypot(...o) : NaN; });
  check(`aspect 為 ${bad} 之後恢復，鏡頭距離立即正常`, got.every((d) => Math.abs(d - want) < 0.05), got.map((d) => d.toFixed(2)).join('、'));
}

console.log(failed ? `\nFAIL (${failed})` : '\nALL PASS');
process.exit(failed ? 1 : 0);
