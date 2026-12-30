// 三體模擬器核心單元測試（零瀏覽器依賴）：預設軌道物理守恆、三日凌空偵測、觀測者參數、遙測統計、組態分享編解碼。
import { NBody, STEP, luminosity, sunRadius, blackbody } from '../src/scenes/chaotic_era/nbody.js';
import {
  PRESETS, CANONICAL_REF, buildPreset, parseSimInput, makeObserver,
  serializeConfig, deserializeConfig, encodeConfigHash, decodeConfigHash,
} from '../src/scenes/simulator/presets.js';
import { PERIODIC, SOURCES } from '../src/scenes/simulator/periodic.js';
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

const brokenHash = decodeConfigHash('not-valid-base64!!!');
check('損毀分享連結回報錯誤', brokenHash.errors.length > 0, brokenHash.errors[0]?.msg);

const jsonRound = deserializeConfig(serializeConfig(sample));
check('JSON 序列化往返一致', jsonRound.errors.length === 0 && jsonRound.params.contain === false, 'ok');

// 4. 週期解：資料完整、舊分享連結用到的 id 都在、點質量參數、質心靜止，分享連結與 JSON 都能還原
// （週期閉合由 scripts/verify_periodic.py 以獨立積分器驗證）
check('週期解 id 不重複且保留舊 id', new Set(PRESETS.map((p) => p.id)).size === PRESETS.length
  && ['figure8', 'moth1', 'butterfly1'].every((id) => PERIODIC.some((o) => o.id === id)), `${PERIODIC.length} 組`);
const flaws = [];
for (const o of PERIODIC) {
  const cfg = buildPreset(o.id), { mass, pos, vel } = cfg.init;
  if (!SOURCES[o.src] || !o.at || !(o.T > 0)) flaws.push(`${o.id} 缺來源或週期`);
  if (cfg.params.collide !== false || cfg.params.contain !== false) flaws.push(`${o.id} 不是點質量模式`);
  for (const q of [pos, vel]) for (const k of [0, 1, 2]) {
    if (Math.abs(mass.reduce((s, m, i) => s + m * q[i][k], 0)) > 1e-9) flaws.push(`${o.id} 質心不靜止或不在原點`);
  }
  for (const back of [decodeConfigHash(encodeConfigHash({ ...cfg, preset: o.id })), deserializeConfig(JSON.parse(JSON.stringify(serializeConfig({ ...cfg, preset: o.id }))))]) {
    const off = back.errors.length ? Infinity : Math.max(...['pos', 'vel'].flatMap((f) => back.init[f].flat().map((v, i) => Math.abs(v - cfg.init[f].flat()[i]))));
    if (back.preset !== o.id || back.params.contain !== false || off > 1e-5) flaws.push(`${o.id} 還原不一致`);
  }
}
check('週期解資料完整，分享連結與 JSON 可還原', flaws.length === 0, flaws.join('；') || `${PERIODIC.length} 組`);

console.log(failed ? `\nFAIL (${failed})` : '\nALL PASS');
process.exit(failed ? 1 : 0);
