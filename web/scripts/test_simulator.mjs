// 三體模擬器核心單元測試（零瀏覽器依賴）：預設軌道物理守恆、三日凌空偵測、觀測者參數、遙測統計、組態分享編解碼、
// 紀元與溫度的一致性、日食減光、墜毀與太陽相撞。
import fs from 'node:fs';
import zlib from 'node:zlib';
import { NBody, STEP, DRIFT_LIMIT, T_RANGE, FIG8_PERIOD, luminosity, sunRadius, blackbody } from '../src/scenes/chaotic_era/nbody.js';
import {
  PRESETS, CANONICAL_REF, buildPreset, parseSimInput, makeObserver,
  serializeConfig, deserializeConfig, encodeConfigHash, decodeConfigHash,
} from '../src/scenes/simulator/presets.js';
import { PERIODIC, SOURCES, DATA_SOURCES, periodicSuns } from '../src/scenes/simulator/periodic.js';
import { UNIT } from '../src/scenes/simulator/orbit_gallery.js';
import { orbitDigest } from './orbit_digest.mjs';
import { ERA_META, Telemetry, HABITABLE, HABITABLE_MARGIN, HOLD, sunFlux, groundEra, groundTempC } from '../src/scenes/simulator/telemetry.js';
import { LiveSky, horizon, discOverlap, sunVisibility } from '../src/scenes/chaotic_era/live.js';
import { surfaceGain } from '../src/scenes/chaotic_era/space.js';
import { newState } from '../src/scenes/chaotic_era/timeline.js';

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`);
  if (!ok) failed++;
};

const seeded = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// 1. 所有預設軌道：通過輸入檢查、推演 2.0 模擬單位不發散且能量漂移 < 1e-3
for (const p of PRESETS) {
  const cfg = buildPreset(p.id, seeded(42));
  const raw = {
    mass: cfg.init.mass,
    temp: cfg.init.temp,
    pos: cfg.init.pos,
    vel: cfg.init.vel,
    ...cfg.params,
    ...cfg.observer,
  };
  const parsed = parseSimInput(raw);
  check(`預設 ${p.id} 通過輸入驗證`, parsed.errors.length === 0, parsed.errors[0]?.msg ?? 'ok');

  const sim = new NBody(parsed.init, parsed.params);
  const stars = {
    gain: parsed.init.mass.map((m, i) => luminosity(m, parsed.init.temp[i]) * CANONICAL_REF.fluxUnit),
    radius: parsed.init.mass.map(sunRadius),
    color: parsed.init.temp.map(blackbody),
  };
  const tel = new Telemetry();
  tel.reset(1);
  let sawTriple = false;
  const h = 20 * STEP;
  for (let n = 0; n < 1000; n++) {
    for (let s = 0; s < 20; s++) for (let k = 0; k < sim.sub; k++) sim.step();
    tel.step({ sim, stars, h });
    if (tel.latest.eraKind === 'triple') sawTriple = true;
  }
  const finite = sim.x.every(Number.isFinite);
  const drift = Math.abs(sim.drift());
  check(
    `預設 ${p.id} 推演 t=2.0 守恆`,
    finite && drift < 1e-3,
    `drift=${drift.toExponential(1)}, T=${Math.round(tel.latest.tempC)}°C, era=${tel.latest.eraLabel}, stable=${tel.summary().stablePct.toFixed(0)}%`,
  );
  if (p.id === 'three_suns') {
    check('三日凌空預設觸發三日凌空事件', sawTriple, `events=${tel.events.map((e) => e.text).slice(0, 3).join('｜')}`);
  }
  if (p.id === 'binary_distant') {
    check('雙星＋遠星具長恆紀元', tel.summary().longestStable > 0.5, `longestStable=${tel.summary().longestStable.toFixed(2)}`);
  }
}

// 1b. 週期解閉合：每組以 NBody 推演一個週期（8 字形 5 個）回到起點，之後行星至少活到第 3 個週期。
// 取樣間隔 1e-4 本身就有 ~5e-5 的位置差，用步末速度內插到最接近起點的時刻再比。
// Butterfly II 與 Yarn 的來源只有 6 位小數，閉合誤差（1e-6、1e-5 量級）來自初始條件而非積分，仍在共同門檻內
for (const { id, T: period } of PERIODIC) {
  const [T, n, tol] = id === 'figure8' ? [FIG8_PERIOD, 5, 1e-5] : [period, 1, 1e-4];
  const cfg = buildPreset(id), sim = new NBody(cfg.init, cfg.params), x0 = sim.x.slice(0, 9), v0 = sim.v.slice(0, 9);
  const still = v0.every((v) => Math.abs(v) < 1e-5);   // 自由落體解由靜止（重新收斂過的為 ~1e-6）出發：起點附近的位移是時間的二次項（~1e-8），不需內插
  let best = Infinity, at = 0, inner = 0, peak = 0;
  const advance = sim.advance.bind(sim);
  sim.advance = (h) => { inner++; advance(h); };
  while (sim.t < n * T + 0.01 && !sim.collision) {
    const before = inner;
    for (let k = 0; k < 20; k++) {   // 1×、60 fps 每幀最多 20 個基準步長
      sim.step();
      if (sim.t < n * T - 0.01) continue;
      const d = still ? 0 : x0.reduce((s, x, i) => s + (x - sim.x[i]) * v0[i], 0) / v0.reduce((s, v) => s + v * v, 0);
      const err = Math.max(...x0.map((x, i) => Math.abs(sim.x[i] + d * sim.v[i] - x)));
      if (Math.abs(d) <= STEP && err < best) { best = err; at = sim.t + d; }
    }
    peak = Math.max(peak, inner - before);
  }
  check(`週期解 ${id} ${n} 週期閉合 ≤ ${tol}`, best <= tol && peak <= 5000, `${best.toExponential(1)}，t = ${at.toFixed(4)}，每幀最多 ${peak} 步`);
  while (sim.t < 3 * T && sim.crashed < 0 && !sim.collision) sim.step();
  check(`週期解 ${id} 行星活過 3 個週期`, sim.crashed < 0 && !sim.ejected() && !sim.collision && sim.t >= 3 * T, `t = ${sim.t.toFixed(1)}`);
}

// 1b-2. 太陽維持週期軌道：3 個週期內位置誤差 ≤ 1e-3、能量漂移 ≤ 1e-6；
// holds ≤ 3 的只要求前 holds − 1 個週期，因為最後一個可維持的週期已在偏離途中（誤差 1e-3～0.1）。
// 標示的 holds 與實際推演相符：第 holds 個週期誤差 ≤ 0.1，再下一個週期 > 0.1
{
  const errorAt = (sim, x0, t) => Math.max(...x0.map((x, i) => Math.abs(sim.x[i] - (sim.t - t) * sim.v[i] - x)));
  for (const { id, T, holds } of PERIODIC) {
    const cfg = buildPreset(id), sim = new NBody(cfg.init, cfg.params), x0 = sim.x.slice(0, 9), err = [0], n = holds <= 3 ? holds - 1 : 3, last = holds ? holds + 1 : n;
    let drift = 0;
    for (let k = 1; k <= last && !sim.collision; k++) {
      while (sim.t < k * T && !sim.collision) { sim.step(); if (k <= n) drift = Math.max(drift, Math.abs(sim.drift())); }
      err.push(errorAt(sim, x0, k * T));
    }
    check(`週期解 ${id} 太陽維持 ${n} 個週期`, !sim.collision && err.length === last + 1 && Math.max(...err.slice(0, n + 1)) <= 1e-3 && drift <= 1e-6, `位置誤差 ${err[n]?.toExponential(1)}、漂移 ≤ ${drift.toExponential(1)}`);
    if (holds) check(`週期解 ${id} 標示的 ${holds} 個週期與推演相符`, Math.max(...err.slice(0, holds + 1)) <= 0.1 && err[holds + 1] > 0.1, `第 ${holds} 個 ${err[holds]?.toExponential(1)}、第 ${holds + 1} 個 ${err[holds + 1]?.toExponential(1)}`);
  }
}

// 1c. 雙星＋遠星：總動量為 0，行星 40 單位內不墜毀、不甩出
{
  const { init, params } = buildPreset('binary_distant'), sim = new NBody(init, params);
  const P = Math.hypot(...[0, 1, 2].map((k) => init.mass.reduce((s, m, i) => s + m * init.vel[i][k], 0)));
  let far = 0;
  while (sim.t < 40 && sim.crashed < 0 && !sim.collision) { sim.step(); far = Math.max(far, sim.sunDistance(0)); }
  check('雙星＋遠星總動量 ≤ 1e-12，行星 40 單位內繞著太陽 A', P <= 1e-12 && sim.crashed < 0 && !sim.collision && far < 0.5, `|P| = ${P.toExponential(1)}，離太陽 A ≤ ${far.toFixed(3)}`);
}

// 1d. 原著亂紀元：判定甩出後不翻回（飛遠的行星與某顆太陽速度碰巧接近時，兩體能量會短暫為負）
{
  const { init, params } = buildPreset('chaotic_era'), sim = new NBody(init, params), flips = [];
  while (sim.t < 30 && !sim.collision) { for (let k = 0; k < 20 * sim.sub; k++) sim.step(); if (sim.ejected() !== (flips.length % 2 === 1)) flips.push(sim.t); }
  check('原著亂紀元判定甩出後不翻回', flips.length === 1, `t = ${flips.map((t) => t.toFixed(2)).join('、')}`);
}

// 2. 觀測者參數驗證與換算
const badObs = parseSimInput({
  ...buildPreset('figure8').init,
  ...buildPreset('figure8').params,
  spinScale: 9,
  latDeg: 100,
});
check('觀測者超界輸入被擋下', badObs.errors.length === 2, badObs.errors.map((e) => e.key).join(','));
const obs = makeObserver({ spinScale: 2, latDeg: -30 });
check('觀測者自轉與緯度換算正確',
  Math.abs(obs.omega - CANONICAL_REF.observer.omega * 2) < 1e-9 && Math.abs(obs.lat - (-30 * Math.PI / 180)) < 1e-9,
  `omega=${obs.omega.toFixed(2)}, lat=${(obs.lat * 180 / Math.PI).toFixed(1)}°`);

// 3. 組態序列化與 URL hash 編解碼往返
const sample = buildPreset('moth1');
sample.observer = { spinScale: 1.5, latDeg: -15 };
sample.params.contain = false;
const token = encodeConfigHash({ ...sample, preset: 'moth1' });
const decoded = decodeConfigHash(token);
const sameMass = decoded.init.mass.every((m, i) => Math.abs(m - sample.init.mass[i]) < 1e-5);
const sameObs = Math.abs(decoded.observer.spinScale - 1.5) < 1e-5 && Math.abs(decoded.observer.latDeg - (-15)) < 1e-5;
const sameContain = decoded.params.contain === false;
check('URL hash 分享編解碼往返一致',
  decoded.errors.length === 0 && sameMass && sameObs && sameContain && decoded.preset === 'moth1',
  `tokenLen=${token.length}`);

// 分享連結與 JSON：逐位元還原初值與參數，重現同一條軌道；舊的 5 位小數連結仍可解
for (const id of PRESETS.map((p) => p.id)) {
  const cfg = buildPreset(id, seeded(42)), cfgs = [cfg, decodeConfigHash(encodeConfigHash({ ...cfg, preset: id })), deserializeConfig(JSON.parse(JSON.stringify(serializeConfig({ ...cfg, preset: id }))))];
  const [a, ...rest] = cfgs.map((c) => { const s = new NBody(c.init, c.params); for (let k = Math.round(3 / s.dt); k > 0; k--) s.step(); return s; });
  check(`分享 ${id}：double 往返、軌道相同`, rest.every((s, i) => JSON.stringify([cfg.init.mass, cfg.init.pos, cfg.init.vel]) === JSON.stringify([cfgs[i + 1].init.mass, cfgs[i + 1].init.pos, cfgs[i + 1].init.vel])
    && s.p.collide === a.p.collide && s.p.contain === a.p.contain && s.steps === a.steps && s.x.every((x, k) => x === a.x[k])), `t = ${a.t.toFixed(2)}`);
}
{
  // 改版前 encodeConfigHash 對 Moth I 的輸出（5 位小數、收束開啟）
  const old = decodeConfigHash('eyJ2IjoxLCJwcmVzZXQiOiJtb3RoMSIsIm0iOlsxLDEsMV0sIlQiOls2MjAwLDQyMDAsOTIwMF0sInAiOltbLTEsMCwwXSxbMSwwLDBdLFswLDAsMF0sWy0wLjg1MTQ0LDAuMTAxMzEsMC4wMDgxMl1dLCJ1IjpbWzAuNDY0NDQsMC4zOTYwNiwwXSxbMC40NjQ0NCwwLjM5NjA2LDBdLFstMC45Mjg4OSwtMC43OTIxMiwwXSxbLTAuODY2NDMsMi4zMzUxNywwLjE1NTQ2XV0sImMiOlszLDEsMC41XSwibyI6WzEsMjVdfQ');
  check('舊的 5 位小數連結可解', old.errors.length === 0 && old.preset === 'moth1' && old.init.vel[0][0] === 0.46444 && old.params.contain === true && old.params.containR === 3 && old.params.collide === false, `errors=${old.errors.length}`);
}

// collide 欄位：可省略；自訂初值的點質量、以及預設名稱與實際值不同時都要能往返
{
  const cfg = buildPreset('butterfly1'), at = (preset, collide) => ({ ...cfg, preset, params: { ...cfg.params, collide } });
  const rows = [[null, false], [null, true], ['butterfly1', false], ['butterfly1', true], ['three_suns', false], ['three_suns', true]].map(([p, c]) => [p, c, 'collide' in serializeConfig(at(p, c)), decodeConfigHash(encodeConfigHash(at(p, c))).params.collide]);
  check('collide 欄位往返，判定碰撞時省略', rows.every(([p, c, out, back]) => back === c && out === (!c || p === 'butterfly1')), rows.map((r) => r.join('/')).join('、'));
}

const brokenHash = decodeConfigHash('not-valid-base64!!!');
check('損毀分享連結回報錯誤', brokenHash.errors.length > 0, brokenHash.errors[0]?.msg);

const jsonRound = deserializeConfig(serializeConfig(sample));
check('JSON 序列化往返一致', jsonRound.errors.length === 0 && jsonRound.params.contain === false, 'ok');

// 4. 週期解：資料完整、舊分享連結用到的 id 都在、點質量參數、質心靜止，分享連結與 JSON 都能還原
// （初始條件另由 scripts/verify_periodic.py 以獨立積分器驗證）
check('週期解 id 不重複且保留舊 id', new Set(PRESETS.map((p) => p.id)).size === PRESETS.length
  && ['figure8', 'moth1', 'butterfly1'].every((id) => PERIODIC.some((o) => o.id === id)), `${PERIODIC.length} 組`);
const flaws = [];
// 線性穩定的前 5 組列在 Dmitrašinović et al. 2018 Table II，hs_60 出自 Hristov et al. 2026；來源逐一對照原論文（Broucke 為資料集條目）。改動任何一項都要重新查證
const STABLE = ['figure8', 'butterfly3', 'moth1', 'moth2', 'bumblebee', 'hs_60'];
const FROM = {
  LL17: ['figure8', 'butterfly1', 'butterfly3', 'moth1', 'moth2', 'moth3', 'goggles', 'dragonfly', 'bumblebee', 'yinyang1', 'iia_4'],
  SD13: ['butterfly2', 'yarn'], B75: ['broucke_a1', 'broucke_a7', 'broucke_a11', 'broucke_r7'], LJL18: ['unequal_a2', 'unequal_b1'], LL19: ['freefall44', 'freefall55'],
  DHSS18: ['viii_8a'], HHT26: ['hs_60'], TBO26: ['unequal_r4'],
};
const FROM_TBO = ['viii_8a', 'iia_4', 'hs_60', 'unequal_r4', 'freefall55'];
check('線性穩定的標示與來源對照', PERIODIC.filter((o) => o.stable).map((o) => o.id).join() === STABLE.join() && PERIODIC.every((o) => FROM[o.src]?.includes(o.id)) && Object.values(FROM).flat().length === PERIODIC.length
  && PERIODIC.every((o) => !(o.stable && o.holds)), PERIODIC.filter((o) => o.stable || !FROM[o.src]?.includes(o.id)).map((o) => `${o.id} ${o.src}`).join('、'));
check('穩定性與數值來源的出處', PERIODIC.every((o) => (o.id === 'hs_60' ? o.stableSrc === 'HHT26' : !o.stableSrc))
  && PERIODIC.filter((o) => o.data).map((o) => o.id).join() === FROM_TBO.join() && PERIODIC.every((o) => !o.data || DATA_SOURCES[o.data]), FROM_TBO.join('、'));
for (const o of PERIODIC) {
  const cfg = buildPreset(o.id), { mass, pos, vel } = cfg.init;
  if (!SOURCES[o.src] || !o.at || !(o.T > 0)) flaws.push(`${o.id} 缺來源或週期`);
  if (cfg.params.collide !== false || cfg.params.contain !== false) flaws.push(`${o.id} 不是點質量模式`);
  for (const q of [pos, vel]) for (const k of [0, 1, 2]) {
    if (Math.abs(mass.reduce((s, m, i) => s + m * q[i][k], 0)) > 1e-9) flaws.push(`${o.id} 質心不靜止或不在原點`);
  }
  const json = JSON.parse(JSON.stringify(serializeConfig({ ...cfg, preset: o.id }))), { collide, ...old } = json;   // old：沒有 collide 欄位，只能靠預設名稱還原
  for (const back of [decodeConfigHash(encodeConfigHash({ ...cfg, preset: o.id })), deserializeConfig(json), deserializeConfig(old)]) {
    if (back.errors.length || back.preset !== o.id || back.params.contain !== false || back.params.collide !== false
      || JSON.stringify(back.init) !== JSON.stringify(cfg.init)) flaws.push(`${o.id} 還原不一致`);
  }
}
check('週期解資料完整，分享連結與 JSON 可還原（含依名稱還原 collide: false）', flaws.length === 0, flaws.join('；') || `${PERIODIC.length} 組`);

// 4a. 圖鑑的軌跡縮圖（orbit_paths.json）與初始條件同步；不符時重跑 scripts/build_orbit_paths.mjs
{
  const file = fs.readFileSync(new URL('../src/scenes/simulator/orbit_paths.json', import.meta.url)), paths = JSON.parse(file), bad = [];
  let gap = 0;
  for (const o of PERIODIC) {
    const p = paths[o.id], { pos } = periodicSuns(o);
    if (!p || p.suns.length !== 3) { bad.push(`${o.id} 缺軌跡`); continue; }
    if (p.digest !== orbitDigest(o)) bad.push(`${o.id} 的初始條件改過，軌跡未重新產生`);
    let edge = 0;
    p.suns.forEach((s, i) => {
      const q = [s[0], s[1]], start = [0, 1].map((k) => (pos[i][k] - p.center[k]) / p.half * UNIT);
      if (s.length < 40 || Math.hypot(q[0] - start[0], q[1] - start[1]) > 1) bad.push(`${o.id} 太陽 ${'ABC'[i]} 起點不符`);
      for (let k = 2; k < s.length; k++) { q[k % 2] += s[k]; edge = Math.max(edge, Math.abs(q[k % 2])); }
      gap = Math.max(gap, Math.hypot(q[0] - s[0], q[1] - s[1]));
    });
    if (edge !== UNIT) bad.push(`${o.id} 沒有畫滿外框（${edge}）`);
  }
  const kb = zlib.gzipSync(file).length / 1024;
  check('每組週期解都有軌跡縮圖，起點與初始條件一致', bad.length === 0 && Object.keys(paths).length === PERIODIC.length, bad.join('；') || `${PERIODIC.length} 組`);
  check('軌跡縮圖首尾閉合（≤ 外框的 0.1%），gzip ≤ 200 KB', gap <= 2 && kb <= 200, `最大 ${gap.toFixed(1)} / ${2 * UNIT}，${kb.toFixed(0)} KB`);
}

// 4b. 推演所有預設到 t = 10：紀元名稱、溫度與畫面說同一件事
const starsOf = (init) => ({ gain: init.mass.map((m, i) => luminosity(m, init.temp[i]) * CANONICAL_REF.fluxUnit), radius: init.mass.map(sunRadius) });
const begin = (cfg, opt = { eclipse: true }) => {
  const sim = new NBody(cfg.init, cfg.params), stars = starsOf(cfg.init), live = new LiveSky({ ...CANONICAL_REF, observer: makeObserver(cfg.observer) }, opt), tel = new Telemetry();
  live.reset(stars, sim.x, sim.v, 0);
  tel.reset(live.full[0] + live.full[1] + live.full[2]);
  tel.step({ sim, stars, h: 0 });
  return { sim, stars, live, tel };
};
const advance = ({ sim, stars, live, tel }) => {
  for (let s = 0; s < 20 && !sim.collision; s++) { for (let k = 0; k < sim.sub; k++) sim.step(); if (sim.crashed < 0) live.step(sim.x, sim.v, sim.t, STEP); }
  tel.step({ sim, stars, h: 20 * STEP });
};
// 獨立於 telemetry.js 重算：行星比三顆太陽都離質心遠，且相對質心的能量為負
const circles = (sim) => {
  const rel = (q) => [0, 1, 2, 3].map((b) => [0, 1, 2].map((k) => q[b * 3 + k] - (sim.m[0] * q[k] + sim.m[1] * q[3 + k] + sim.m[2] * q[6 + k]) / sim.M));
  const r = rel(sim.x).map((p) => Math.hypot(...p)), w = Math.hypot(...rel(sim.v)[3]);
  return r[3] > Math.max(r[0], r[1], r[2]) && w * w / 2 - [0, 1, 2].reduce((s, i) => s + sim.m[i] / sim.sunDistance(i), 0) < 0;
};
{
  const hot = [], unbound = [], differ = [], early = [], sub = [], kinds = new Set();
  let giantEvents = 0, samples = 0;
  for (const p of PRESETS) for (const seed of p.id === 'random' ? [42, 1, 2] : [42]) {
    const o = begin(buildPreset(p.id, seeded(seed))), { sim, live, tel } = o, push = tel.pushEvent.bind(tel);
    tel.pushEvent = (t, kind, text) => {
      if (kind === 'giant') giantEvents++;
      if (text.includes('酷熱')) hot.push(+text.match(/約 (-?\d+) °C/)[1]);
      push(t, kind, text);
    };
    let left = false;   // 因溫度離開宜居區間後，尚未回到界內
    while (sim.t < 10 && sim.crashed < 0 && !sim.collision) {
      advance(o);
      const s = tel.latest, g = groundEra(s, live), T = s.tempK;
      samples++;
      kinds.add(s.eraKind);
      if ((s.eraKind === 'hot') !== (s.tempC >= 100) && !['triple', 'ejected', 'crashed'].includes(s.eraKind)) sub.push(s.eraLabel);
      if (T <= HABITABLE[0] || T >= HABITABLE[1]) left = true;
      else if (T > HABITABLE[0] + HABITABLE_MARGIN && T < HABITABLE[1] - HABITABLE_MARGIN) left = false;
      if (s.eraKind === 'stable') {
        if (left) early.push(`${p.id} ${s.tempC.toFixed(1)}`);
        const w = [0, 1, 2].map((k) => sim.v[9 + k] - sim.v[s.host * 3 + k]);
        const free = 0.5 * (w[0] ** 2 + w[1] ** 2 + w[2] ** 2) - sim.m[s.host] / s.sunDists[s.host] >= 0;
        if (s.circling ? !circles(sim) : free) unbound.push(p.id);
      }
      // 天上的巨日都在地平線下時，地面不說巨日；其餘情況兩邊必須相同
      const hidden = s.giants.some(Boolean) && !s.giants.some((v, i) => v && live.el[i] + live.ang[i] * 180 / Math.PI > 0);
      if (hidden ? g.eraLabel.includes('巨日') : g.eraLabel !== s.eraLabel) differ.push(`${p.id} ${s.eraLabel}→${g.eraLabel}`);
    }
  }
  check('「酷熱」事件的溫度都 ≥ 100 °C', hot.length > 0 && Math.min(...hot) >= 100, `${hot.length} 筆，最低 ${Math.min(...hot)} °C；巨日事件 ${giantEvents} 筆`);
  check('酷熱只看溫度', sub.length === 0 && kinds.has('hot') && kinds.has('giant'), `${samples} 個取樣，不符 ${sub.length}`);
  check('地面與儀表板紀元一致（巨日須露出地平線除外）', differ.length === 0, differ.slice(0, 3).join('｜') || `${samples} 個取樣全部一致`);
  check('恆紀元時行星受主星束縛，或在三顆太陽之外受整個系統束縛', unbound.length === 0, `不符 ${unbound.length} 個取樣`);
  check('宜居界限遲滯：回到界內 5 K 才再算恆紀元', early.length === 0, early.slice(0, 3).join('｜') || 'ok');
}

// 4c. 繞整個系統的週期解：溫度宜居時是恆紀元（標示環繞三日），不因離太陽遠就算飛星；繞單顆太陽的不受影響
{
  const share = [], single = [], warm = [], labels = [new Set(), new Set()];
  for (const { id, T, planet } of PERIODIC) {
    const { init, params } = buildPreset(id), sim = new NBody(init, params), stars = starsOf(init), tel = new Telemetry();
    tel.reset(sunFlux(sim, stars).reduce((a, b) => a + b));
    while (sim.t < Math.max(10, Math.min(3 * T, 60)) && !sim.collision) {
      for (let k = 0; k < 20; k++) sim.step();
      tel.step({ sim, stars, h: 20 * STEP });
      if (tel.latest.eraKind === 'flying' && tel.latest.tempC > -20) warm.push(id);
      if (tel.latest.eraKind === 'stable') labels[+(planet.host === null)].add(tel.latest.eraLabel);
    }
    (planet.host === null ? share : single).push([id, tel.summary().stablePct]);
  }
  check('繞系統的週期解恆紀元佔比 ≥ 45%（舊分類最高 39%）', share.length === 17 && share.every(([, v]) => v >= 45), share.map(([id, v]) => `${id} ${v.toFixed(0)}`).join('、'));
  check('繞單顆太陽的週期解全程恆紀元', single.length === 7 && single.every(([, v]) => v === 100), single.map(([id]) => id).join('、'));
  check('環繞三日的標示不與一般恆紀元來回切換', [...labels[1]].join() === '恆紀元・環繞三日' && [...labels[0]].join() === '恆紀元', labels.map((l) => [...l].join('／')).join('；'));
  check('溫暖時不標飛星', warm.length === 0, warm.slice(0, 3).join('、') || 'ok');
  // 界線：同一位置只改溫度。-20 °C 以下是飛星，其上是一般亂紀元；達酷熱門檻仍是酷熱
  const live = { el: [30, 30, 30], ang: [0, 0, 0] }, base = { collision: null, crashedInto: -1, giants: [false, false, false], flying: true };
  const kinds = [-60, -20, -19.9, 99, 100].map((tempC) => groundEra({ ...base, tempC }, live).eraLabel);
  check('飛星的溫度界線', kinds.join() === ['亂紀元・飛星，嚴寒', ERA_META.flying.label, ERA_META.chaotic.label, ERA_META.chaotic.label, ERA_META.hot.label].join(), kinds.join('、'));
}

// 4d. 環繞三日要連續成立滿 HOLD：非階層系統中行星只是暫時離質心最遠，不算環繞
{
  const seen = [];
  let runs = 0;
  for (const [id, seed] of [['chaotic_era', 0], ['three_suns', 0], ...Array.from({ length: 50 }, (_, i) => ['random', i + 1])]) {
    const { init, params } = buildPreset(id, seeded(seed)), sim = new NBody(init, params), stars = starsOf(init), tel = new Telemetry();
    tel.reset(sunFlux(sim, stars).reduce((a, b) => a + b));
    while (sim.t < 30 && sim.crashed < 0 && !sim.collision && !tel.latest.ejected) {
      for (let k = 0; k < 20 * sim.sub; k++) sim.step();
      tel.step({ sim, stars, h: 20 * STEP });
      if (tel.latest.eraLabel.includes('環繞三日')) { seen.push(`${id}#${seed} t = ${sim.t.toFixed(2)}`); break; }
    }
    runs++;
  }
  check('原著亂紀元、三日凌空與隨機預設不出現環繞三日', runs === 52 && seen.length === 0, seen.join('、') || `${runs} 組，各 30 單位`);

  // 靜止的構型，直接餵給 Telemetry。太陽 A 在外側、行星在它外面 d 處並與它同速：離 A 小於 A 與最近鄰間距的一半時屬於 A，超過才是環繞整個系統
  // speed：行星的切向速度。此處對整個系統的脫離速度約 1.48
  const label = (ratio, held, speed = 0) => {
    const near = Math.hypot(3, 0.3), d = ratio * near;
    const sim = new NBody({ mass: [1, 1, 1], pos: [[2, 0, 0], [-1, 0.3, 0], [-1, -0.3, 0], [2 + d, 0, 0]], vel: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, speed, 0]] }, { contain: false }), tel = new Telemetry();
    for (let n = Math.round(held / 0.01); n > 0; n--) tel.step({ sim, stars: { gain: [d * d, 0, 0], radius: [0.02, 0.02, 0.02] }, h: 0.01 });
    return tel.latest.circling;
  };
  const edge = [[0.49, 2 * HOLD], [0.51, 2 * HOLD], [0.51, HOLD - 0.05], [0.51, HOLD + 0.05], [0.51, 2 * HOLD, 1.45], [0.51, 2 * HOLD, 1.5]].map((a) => label(...a));
  check('環繞三日的界線：勢力範圍為最近鄰間距的一半，連續滿 HOLD 且受系統束縛才採用', edge.join() === 'false,true,false,true,true,false', edge.join('、'));
}

// 5. 日食：遠太陽依未遮比例減少照度、平行光與加熱
{
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  check('圓盤交集面積', discOverlap(1, 1, 2) === 0 && discOverlap(1, 2, 0.5) === 1 && near(discOverlap(2, 1, 0), 0.25) && near(discOverlap(1, 1, 1), (2 * Math.PI / 3 - Math.sqrt(3) / 2) / Math.PI), '相離 0、全遮 1、環食 0.25、半徑相同且相距一個半徑 0.391');
  const ob = CANONICAL_REF.observer, h = horizon(ob, 0), dir = h.up.map((u, k) => 0.6 * u + 0.8 * h.east[k]), at = (d) => dir.map((c) => c * d);
  const x = [...at(1.5), ...at(0.1), ...h.up.map((u) => -9 * u), 0, 0, 0], v = new Array(12).fill(0), stars = { gain: [1, 0.02, 0.01], radius: [0.02, 0.02, 0.02] };
  const on = new LiveSky(CANONICAL_REF, { eclipse: true }), off = new LiveSky(CANONICAL_REF);
  on.reset(stars, x, v, 0); off.reset(stars, x, v, 0);
  check('全食：被遮太陽的照度與平行光歸零', on.flux[0] === 0 && on.energy[0] === 0 && on.flux[1] === off.flux[1] && near(off.ground - on.ground, off.flux[0] * on.sun[0][1]), `太陽 A 照度 ${off.flux[0].toFixed(3)} → ${on.flux[0]}，地面受照 ${off.ground.toFixed(3)} → ${on.ground.toFixed(3)}`);
  check('日食開關預設關閉（電影版沙盒不變）', near(off.flux[0], 1 / 1.5 ** 2), `照度 ${off.flux[0].toFixed(3)}`);
  const fake = { x, sunDistance: (i) => Math.hypot(...[0, 1, 2].map((k) => x[i * 3 + k])) };
  check('儀表板與地面用同一個照度', sunFlux(fake, stars).every((f, i) => near(f, on.flux[i])), sunFlux(fake, stars).map((f) => f.toFixed(3)).join(' / '));
  // 逐漸移入：可見比例由 1 單調降到 0，沒有跳變
  let prev = 1, jump = 0, mono = true;
  for (let a = 0.25; a >= 0; a -= 0.0005) { const y = [...x], e = h.north; for (let k = 0; k < 3; k++) y[k] = 1.5 * (Math.cos(a) * dir[k] + Math.sin(a) * e[k]); const s = sunVisibility(y, stars.radius)[0]; jump = Math.max(jump, Math.abs(s - prev)); mono &&= s <= prev + 1e-12; prev = s; }
  check('偏食連續變化', mono && prev === 0 && jump < 0.05, `每 0.03° 最大變化 ${jump.toFixed(3)}`);
}

// 6. 太空視角的太陽亮度只看溫度，可輸入的整個範圍都是較熱者較亮。顯示亮度 = 增益 × 顏色本身的相對亮度
{
  const [lo, hi] = T_RANGE, ratio = [], shown = (T) => { const [r, g, b] = blackbody(T); return surfaceGain(T) * (0.2126 * r + 0.7152 * g + 0.0722 * b); };
  for (let T = lo; T * 1.25 <= hi * 1.0001; T *= 1.25) ratio.push(shown(T * 1.25) / shown(T));
  check('太空的太陽亮度由溫度決定，1000~40000 K 都可分辨', surfaceGain.length === 1 && Math.min(...ratio) > 1.1,
    `${[1000, 2000, 3400, 7400, 15000, 40000].map((T) => `${T} K ${shown(T).toFixed(2)}`).join('、')}；溫度差 25% 時最小 ${Math.min(...ratio).toFixed(3)} 倍`);
}

// 6b. state 帶出的距離：模擬器（trueDist）是真實距離，預設（電影版沙盒）為 null
{
  const { sim, stars, live } = begin(buildPreset('chaotic_era'), { trueDist: true }), out = live.fill(newState()), film = new LiveSky(CANONICAL_REF);
  film.reset(stars, sim.x, sim.v, 0);
  check('fill() 帶出真實距離', out.dist?.length === 3 && out.dist.every((d, i) => Math.abs(d - sim.sunDistance(i)) < 1e-12), out.dist?.map((d) => d.toFixed(3)).join(' / '));
  check('fill() 預設不帶距離（電影版沙盒不變）', film.fill(newState()).dist === null, 'dist = null');
}

// 7. 夜裡地面受照為 0；當地溫度由 live.temp 換算
{
  const o = begin(buildPreset('chaotic_era'));
  let night = 0, dark = 0;
  while (o.sim.t < 2 && !o.sim.collision) { advance(o); if (o.live.el.every((e) => e < 0)) { night++; if (o.live.ground === 0 && o.tel.latest.flux > 0.5) dark++; } }
  check('夜裡地面受照歸零、軌道照度不變', night > 50 && dark === night, `${night} 個夜間取樣`);
  o.live.heat = CANONICAL_REF.groundRef;
  const usual = groundTempC(o.live);
  o.live.heat = 16 * CANONICAL_REF.groundRef;   // T ∝ 受熱^(1/4)：16 倍 → 絕對溫度 2 倍（288 → 576 K）
  const hot = groundTempC(o.live);
  check('當地溫度換算', Math.abs(usual - 14.85) < 1e-9 && Math.abs(hot - 302.85) < 1e-9, `恆紀元平均受照 → ${usual.toFixed(2)} °C，16 倍 → ${hot.toFixed(2)} °C`);
}

// 8. 墜毀後保留最後的真實值，歷史不再累積
{
  const o = begin(buildPreset('random', seeded(42)));
  let last = null;
  while (o.sim.crashed < 0 && o.sim.t < 5) { last = o.tel.latest; advance(o); }
  const n = o.tel.history.length, end = o.tel.latest;
  for (let k = 0; k < 200; k++) advance(o);
  const s = o.tel.summary();
  check('墜毀後儀表板停在最後的真實值', o.sim.crashed >= 0 && s.crashed && end.flux === last.flux && s.flux === last.flux && s.flux > 1 && s.tempC === last.tempC && s.sunDists.every((d, i) => d === last.sunDists[i]) && s.history.length === n,
    `照度 ${s.flux.toFixed(1)}、${s.tempC.toFixed(0)} °C、歷史 ${n} 筆不變`);
}

// 8b. 三顆太陽都在 1 單位外，但其中一顆（質量 8、d = 1.1）視半徑仍 > 5°：是巨日，不是飛星；它落到地平線下時地面也不說飛星
{
  const init = { mass: [8, 1, 1], temp: [3000, 3900, 3900], pos: [[1.1, 0, 0], [0, 6, 0], [0, -6, 0], [0, 0, 0]], vel: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 6, 0]] };
  const { tel, live } = begin({ init, params: { contain: false }, observer: { spinScale: 1, latDeg: 25 } }), s = { ...tel.latest, stable: false };
  const says = (el) => groundEra(s, { el: [el, -40, -40], ang: live.ang }).eraLabel;
  check('質量 8、d = 1.1 的太陽是巨日而非飛星', s.giants[0] && !s.flying && says(30).includes('巨日') && !says(-40).includes('巨日') && !says(-40).includes('飛星'), `地平線上「${says(30)}」、地平線下「${says(-40)}」`);
}

// 9. 太陽相撞的記錄（手動設定 sim.collision）：紀元、事件各一次，之後不再累積
{
  const o = begin(buildPreset('figure8'));
  for (let k = 0; k < 50; k++) advance(o);
  const total = o.tel.totalT;
  check('未相撞時不受影響', o.tel.latest.collision === null && o.tel.latest.eraKind === 'stable', o.tel.latest.eraLabel);
  o.sim.collision = { i: 0, j: 2, t: o.sim.t };
  o.tel.step({ sim: o.sim, stars: o.stars, h: 0 });
  const n = o.tel.history.length;
  for (let k = 0; k < 20; k++) o.tel.step({ sim: o.sim, stars: o.stars, h: 20 * STEP });
  const ev = o.tel.events.filter((e) => e.kind === 'collision');
  check('太陽相撞的紀元與事件', o.tel.latest.eraKind === 'collision' && groundEra(o.tel.latest, o.live).eraLabel === '太陽 A 與太陽 C 相撞，推演停止' && ev[0].text === '太陽 A 與太陽 C 相撞' && ev.length === 1 && o.tel.totalT === total && o.tel.history.length === n, `${ev.map((e) => e.text)}`);
}

// 9b. 真正推演到相撞：隨機種子 18 直接相撞；三日凌空的行星先墜毀，之後太陽才相撞
for (const [id, seed, t, crashFirst] of [['random', 18, 1.258, false], ['three_suns', 1, 9.836, true]]) {
  const o = begin(buildPreset(id, seeded(seed)));
  while (o.sim.t < 12 && !o.sim.collision) advance(o);
  const hit = o.sim.collision, n = o.tel.history.length, total = o.tel.totalT;
  for (let k = 0; k < 20; k++) advance(o);
  const s = o.tel.summary(), count = (kind) => s.events.filter((e) => e.kind === kind).length;
  check(`真正相撞：${id}`, Math.abs(hit?.t - t) < 0.01 && o.sim.t === hit.t && s.eraLabel.endsWith('相撞，推演停止') && s.events[0].kind === 'collision' && s.events[0].t === hit.t && count('collision') === 1 && count('crashed') === +crashFirst && s.history.length === n && s.totalT === total,
    `t = ${hit?.t.toFixed(3)}，${s.eraLabel}；最近事件 ${s.events.slice(0, 2).map((e) => e.text).join('｜')}`);
}

// 10. 點質量模式的數值失效。自由落體 F27（Li & Liao 2019, Table A3）在第 3 個週期末交會到 7e-5，步長下限解析不了，能量漂移一步跳到數十倍
{
  const s = periodicSuns({ m: [1, 0.8, 0.4], x: [[-0.5, 0], [0.5, 0], [0.0839240210, 0.3307729197]], v: [[0, 0], [0, 0], [0, 0]] });
  const init = { mass: s.mass, temp: [5000, 3900, 6200], pos: [...s.pos, [2.2, 0, 0]], vel: [...s.vel, [0, 1, 0]] };
  const o = begin({ init, params: { collide: false, contain: false }, observer: { spinScale: 1, latDeg: 25 } });
  let before = 0;
  while (o.sim.t < 16 && !o.sim.imprecise()) { before = Math.abs(o.sim.drift()); o.sim.step(); }
  check('數值失效：漂移超過門檻即偵測到', o.sim.imprecise() && Math.abs(o.sim.t - 15.45) < 0.05 && before < 1e-6 && Math.abs(o.sim.drift()) > DRIFT_LIMIT, `t = ${o.sim.t.toFixed(4)}，漂移 ${before.toExponential(1)} → ${Math.abs(o.sim.drift()).toExponential(1)}`);
  for (let k = 0; k < 20; k++) o.tel.step({ sim: o.sim, stars: o.stars, h: 20 * STEP });
  const { latest, events, history, totalT } = o.tel;
  check('數值失效的紀元與事件', latest.eraKind === 'imprecise' && latest.eraLabel === '近距離交會超出數值精度，推演停止' && groundEra(latest, o.live).eraLabel === latest.eraLabel && events.filter((e) => e.kind === 'imprecise').length === 1 && totalT === 0 && history.length === 2,
    `${latest.eraLabel}；事件 ${events.map((e) => e.text).join('｜')}`);
  const c = new NBody(init, { contain: false });
  c.x[0] += 0.1;   // 能量改變，但判定碰撞的模式不使用這個條件
  check('判定碰撞的模式不受數值失效條件影響', Math.abs(c.drift()) > DRIFT_LIMIT && !c.imprecise(), `漂移 ${c.drift().toExponential(1)}`);
}

console.log(failed ? `\nFAIL (${failed})` : '\nALL PASS');
process.exit(failed ? 1 : 0);
