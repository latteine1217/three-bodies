// 三體模擬器核心單元測試（零瀏覽器依賴）：預設軌道物理守恆、三日凌空偵測、觀測者參數、遙測統計、組態分享編解碼。
import { NBody, STEP, FIG8_PERIOD, luminosity, sunRadius, blackbody } from '../src/scenes/chaotic_era/nbody.js';
import {
  PRESETS, CANONICAL_REF, buildPreset, parseSimInput, makeObserver,
  serializeConfig, deserializeConfig, encodeConfigHash, decodeConfigHash,
} from '../src/scenes/simulator/presets.js';
import { Telemetry } from '../src/scenes/simulator/telemetry.js';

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

// 1b. 週期解閉合。取樣間隔 1e-4 本身就有 ~5e-5 的位置差，用步末速度內插到最接近起點的時刻再比
for (const [id, T, n, tol] of [['figure8', FIG8_PERIOD, 5, 1e-5], ['moth1', 14.8939, 1, 1e-4], ['butterfly1', 6.2356, 1, 1e-4]]) {
  const cfg = buildPreset(id), sim = new NBody(cfg.init, cfg.params), x0 = sim.x.slice(0, 9), v0 = sim.v.slice(0, 9);
  let best = Infinity, at = 0, inner = 0, peak = 0;
  const advance = sim.advance.bind(sim);
  sim.advance = (h) => { inner++; advance(h); };
  while (sim.t < n * T + 0.01) {
    const before = inner;
    for (let k = 0; k < 20; k++) {   // 1×、60 fps 每幀最多 20 個基準步長
      sim.step();
      if (sim.t < n * T - 0.01) continue;
      const d = x0.reduce((s, x, i) => s + (x - sim.x[i]) * v0[i], 0) / v0.reduce((s, v) => s + v * v, 0);
      const err = Math.max(...x0.map((x, i) => Math.abs(sim.x[i] + d * sim.v[i] - x)));
      if (Math.abs(d) <= STEP && err < best) { best = err; at = sim.t + d; }
    }
    peak = Math.max(peak, inner - before);
  }
  check(`週期解 ${id} ${n} 週期閉合 ≤ ${tol}`, best <= tol && peak <= 5000, `${best.toExponential(1)}，t = ${at.toFixed(4)}，每幀最多 ${peak} 步`);
}

// 1c. 雙星＋遠星：總動量為 0，行星 40 單位內不墜毀、不甩出
{
  const { init, params } = buildPreset('binary_distant'), sim = new NBody(init, params);
  const P = Math.hypot(...[0, 1, 2].map((k) => init.mass.reduce((s, m, i) => s + m * init.vel[i][k], 0)));
  let far = 0;
  while (sim.t < 40 && sim.crashed < 0) { sim.step(); far = Math.max(far, sim.sunDistance(0)); }
  check('雙星＋遠星總動量 ≤ 1e-12，行星 40 單位內繞著太陽 A', P <= 1e-12 && sim.crashed < 0 && !sim.collision && far < 0.5, `|P| = ${P.toExponential(1)}，離太陽 A ≤ ${far.toFixed(3)}`);
}

// 1d. 原著亂紀元：判定甩出後不翻回（飛遠的行星與某顆太陽速度碰巧接近時，兩體能量會短暫為負）
{
  const { init, params } = buildPreset('chaotic_era'), sim = new NBody(init, params), flips = [];
  while (sim.t < 30) { for (let k = 0; k < 20 * sim.sub; k++) sim.step(); if (sim.ejected() !== (flips.length % 2 === 1)) flips.push(sim.t); }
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

console.log(failed ? `\nFAIL (${failed})` : '\nALL PASS');
process.exit(failed ? 1 : 0);
