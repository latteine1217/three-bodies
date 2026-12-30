// 三體模擬器核心單元測試（零瀏覽器依賴）：預設軌道物理守恆、三日凌空偵測、觀測者參數、遙測統計、組態分享編解碼、
// 紀元與溫度的一致性、日食減光、墜毀與太陽相撞。
import { NBody, STEP, T_RANGE, luminosity, sunRadius, blackbody } from '../src/scenes/chaotic_era/nbody.js';
import {
  PRESETS, CANONICAL_REF, buildPreset, parseSimInput, makeObserver,
  serializeConfig, deserializeConfig, encodeConfigHash, decodeConfigHash,
} from '../src/scenes/simulator/presets.js';
import { Telemetry, HABITABLE, HABITABLE_MARGIN, sunFlux, groundEra, groundTempC } from '../src/scenes/simulator/telemetry.js';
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

// 4. 推演 7 組預設到 t = 10：紀元名稱、溫度與畫面說同一件事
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
        if (0.5 * (w[0] ** 2 + w[1] ** 2 + w[2] ** 2) - sim.m[s.host] / s.sunDists[s.host] >= 0) unbound.push(p.id);
      }
      // 天上的巨日都在地平線下時，地面不說巨日；其餘情況兩邊必須相同
      const hidden = s.giants.some(Boolean) && !s.giants.some((v, i) => v && live.el[i] + live.ang[i] * 180 / Math.PI > 0);
      if (hidden ? g.eraLabel.includes('巨日') : g.eraLabel !== s.eraLabel) differ.push(`${p.id} ${s.eraLabel}→${g.eraLabel}`);
    }
  }
  check('「酷熱」事件的溫度都 ≥ 100 °C', hot.length > 0 && Math.min(...hot) >= 100, `${hot.length} 筆，最低 ${Math.min(...hot)} °C；巨日事件 ${giantEvents} 筆`);
  check('酷熱只看溫度', sub.length === 0 && kinds.has('hot') && kinds.has('giant'), `${samples} 個取樣，不符 ${sub.length}`);
  check('地面與儀表板紀元一致（巨日須露出地平線除外）', differ.length === 0, differ.slice(0, 3).join('｜') || `${samples} 個取樣全部一致`);
  check('恆紀元時行星受主星束縛', unbound.length === 0, `不符 ${unbound.length} 個取樣`);
  check('宜居界限遲滯：回到界內 5 K 才再算恆紀元', early.length === 0, early.slice(0, 3).join('｜') || 'ok');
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
  while (o.sim.t < 2) { advance(o); if (o.live.el.every((e) => e < 0)) { night++; if (o.live.ground === 0 && o.tel.latest.flux > 0.5) dark++; } }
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

// 9. 太陽相撞（sim.collision 由 NBody 提供；這裡手動設定）：紀元、事件各一次，之後不再累積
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

console.log(failed ? `\nFAIL (${failed})` : '\nALL PASS');
process.exit(failed ? 1 : 0);
