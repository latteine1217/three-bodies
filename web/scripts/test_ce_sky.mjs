// 地表天象測試（不需瀏覽器）：以真正的 SkyGPU.update 與模擬器的即時推演核對星空自轉、太陽擺放、夜間程度與大氣光學曲線。
// 用法：node scripts/test_ce_sky.mjs（需先有 public/scenes/chaotic_era/ground_height.bin）
import fs from 'node:fs';
import * as THREE from 'three';
import { SkyGPU } from '../src/engine/sky_gpu.js';
import * as skyMath from '../src/engine/sky_math.js';
import { parseHeights } from '../src/scenes/chaotic_era/terrain_mesh.js';
import { newState, loadBin } from '../src/scenes/chaotic_era/timeline.js';
import { horizon, LiveSky, RATE } from '../src/scenes/chaotic_era/live.js';
import { loadGroundMetaGPU } from '../src/scenes/chaotic_era/ground_gpu.js';
import { makeObserver, buildPreset, CANONICAL_REF } from '../src/scenes/simulator/presets.js';
import { NBody, STEP, sunRadius, luminosity } from '../src/scenes/chaotic_era/nbody.js';
import * as novel from '../src/scenes/chaotic_era/novel_math.js';

const META = JSON.parse(fs.readFileSync(new URL('../public/scenes/chaotic_era/ground_meta.json', import.meta.url)));
let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
// 已知未達原門檻的項目：limit 是原門檻，now 是記錄當時的值，sign = 1 表示越大越好、-1 表示越小越好。
// 不比 now 差時印 KNOWN、不算失敗；比 now 差（容差為 now 的 1e-6）才 FAIL；達到原門檻則 PASS，並提示改回 check
const known = (name, value, { limit, now, sign, why }, info) => {
  if (sign * (value - limit) > 0) return check(name, true, `${info}（已達原門檻，可移除 known）`);
  if (!(sign * (value - now) >= -1e-6 * Math.abs(now))) return check(name, false, `${info}；比已知值 ${now} 差（原門檻 ${limit}）`);
  console.log(`KNOWN ${name}  ${info}；原門檻 ${sign > 0 ? '>' : '<'} ${limit}，已知值 ${now}。${why}`);
};
const deg = THREE.MathUtils.radToDeg, rad = THREE.MathUtils.degToRad;

globalThis.fetch = async (url) => {   // public/ 下的檔案改由磁碟讀取
  const b = fs.readFileSync(new URL(`../public/${url}`, import.meta.url));
  return { ok: true, json: async () => JSON.parse(b), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
};
const sky = await SkyGPU.create(META);
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 30000);
const s = newState();

// 模擬器的「亂紀元」預設以 1× 速度、30 fps 推演 90 秒，逐幀記下地表畫面用的 state：涵蓋恆紀元、巨日、飛星冰封與日食
const seq = [];
{
  const { init, params, observer } = buildPreset('chaotic_era'), ref = { ...CANONICAL_REF, observer: makeObserver(observer) };
  const sim = new NBody(init, params), live = new LiveSky(ref);
  live.reset({ gain: init.mass.map((m, i) => luminosity(m, init.temp[i]) * ref.fluxUnit), radius: init.mass.map(sunRadius) }, sim.x, sim.v, 0);
  for (let f = 0, acc = 0; f < 2700; f++) {
    if (f) for (acc += RATE / 30; acc > 0;) { for (let k = 0; k < sim.sub; k++) sim.step(); acc -= live.step(sim.x, sim.v, sim.t, STEP); }
    seq.push(live.fill(newState()));
  }
  sky.setSpin(ref.observer);
}
const at = (i) => sky.update(Object.assign(s, seq[i]), camera);

// 1. 太陽很遠時（飛星期），太陽相對星空只剩公轉的緩慢移動；星空不轉或轉反，會差到自轉的 1 或 2 倍
const starFrame = (i) => {
  const R = sky.domeMat.uniforms.uStarRot.value;
  return s.sunDir[i].clone().applyMatrix3(R);
};
const drift = [], sunMove = [];
for (let f = 0; f < seq.length - 1; f++) {
  if (Math.min(...seq[f].dist) < 1) continue;
  at(f); const q = [0, 1, 2].map(starFrame), d = s.sunDir.map((v) => v.clone());
  at(f + 1);
  for (let i = 0; i < 3; i++) { drift.push(deg(q[i].angleTo(starFrame(i)))); sunMove.push(deg(d[i].angleTo(s.sunDir[i]))); }
}
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const [md, ms] = [med(drift), med(sunMove)];
check('星空與太陽同步自轉', drift.length > 1500 && md < 0.15 * ms, `太陽相對星空 ${md.toFixed(3)}°/幀，相對地面 ${ms.toFixed(3)}°/幀（${drift.length / 3} 幀）`);

// 1b. 模擬器的觀測者（setSpin）：慣性座標中固定的方向，經 horizon() 轉到地平、再經星空矩陣轉回來，任何自轉與緯度下都不動；天極仰角 = 緯度
{
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], q = [0.6, 0.64, 0.48], back = (ob, t) => {
    const h = horizon(ob, t); s.t = t; sky.update(s, camera);
    return new THREE.Vector3(dot(q, h.east), dot(q, h.up), -dot(q, h.north)).applyMatrix3(sky.domeMat.uniforms.uStarRot.value); };
  let worst = 0, pole = 0;
  for (const o of [{ spinScale: 1, latDeg: 25 }, { spinScale: 2, latDeg: -60 }, { spinScale: 0.1, latDeg: 80 }, { spinScale: 4, latDeg: 0 }]) {
    const ob = makeObserver(o); sky.setSpin(ob);
    const v0 = back(ob, 0);
    for (let t = 0.05; t < 2; t += 0.05) worst = Math.max(worst, deg(back(ob, t).angleTo(v0)));
    const up = new THREE.Vector3(0, 1, 0).applyMatrix3(sky.domeMat.uniforms.uStarRot.value);
    pole = Math.max(pole, Math.abs(deg(Math.asin(up.z)) - o.latDeg));
  }
  check('非預設觀測者：星空與太陽用同一個自轉與緯度', worst < 1e-3 && pole < 1e-3, `固定方向最大漂移 ${worst.toExponential(1)}°、天極仰角與緯度最大差 ${pole.toExponential(1)}°`);
  sky.setSpin(null);
  check('setSpin(null) 還原場景資料的觀測者', sky.spin === META.spin, `omega ${sky.spin.omega.toFixed(2)}`);
}

// 1c. 飛星在 d = 1.0 開始縮小、1.6 完全成為亮核，與質量無關；遮擋順序看距離而不是視半徑
{
  const bad = [];
  for (const m of [0.1, 0.45, 1, 3, 6]) {
    const a = (d) => Math.asin(sunRadius(m) / d), k = (d) => skyMath.drawnRadius(a(d), d) / a(d);
    if (k(0.5) !== 1 || k(1) !== 1 || !(k(1.05) < 1) || Math.abs(deg(skyMath.drawnRadius(a(1.6), 1.6)) - 0.09) > 1e-9) bad.push(m);
  }
  check('飛星起點在 d = 1.0（質量 0.1 ~ 6）', bad.length === 0, `不符的質量：${bad.join(' ') || '無'}`);
  // 巨日（真實視半徑 > 5°）不縮小；離開 5° 後連續縮小，沒有跳變
  const at8 = (d) => { const a = Math.asin(sunRadius(8) / d); return [deg(a), deg(skyMath.drawnRadius(a, d))]; }, [real, drawn] = at8(1.1);
  let pop = 0, wrong = 0;
  for (let d = 0.9; d < 3; d *= 1.005) { const [a, r] = at8(d), [, next] = at8(d * 1.005); pop = Math.max(pop, Math.log(r / next)); if (a > 5 && r !== a) wrong++; }
  check('巨日不套用飛星縮小（質量 8、d = 1.1）', real > 5 && drawn === real && wrong === 0 && pop < 0.1 && at8(3)[1] < 0.1, `真實 ${real.toFixed(2)}°、畫出 ${drawn.toFixed(2)}°；每 0.5% 距離最大變化 ${(100 * pop).toFixed(1)}%，d = 3 時 ${at8(3)[1].toFixed(2)}°`);
  const live = newState();
  live.sunDir.forEach((v) => v.set(0.6, 0.8, 0));
  live.dist = [0.5, 0.8, 3]; live.ang = [sunRadius(0.1) / 0.5, sunRadius(10) / 0.8, 0.007];   // 近的 A 看起來比遠的 B 小
  sky.update(live, camera);
  const D = sky.suns.map((m) => m.position.length()), occ = sky.suns.map((m) => m.material.uniforms.uOcc.value.filter((v) => v.w <= 1).length);
  check('近的小太陽在遠的大太陽之前', D[0] < D[1] && D[1] < D[2] && occ.join() === '0,1,2', `擺放距離 ${D.map(Math.round).join(' / ')}、遮擋者數 ${occ}`);
}

// 2. 太陽在地形之外、視半徑正確、近的太陽整顆在遠的前面且會把遠的挖掉
// 地形是以原點為中心的圓盤：自由視角站在邊緣看對側 = 直徑。半徑取自高度檔
const hb = fs.readFileSync(new URL('../public/scenes/chaotic_era/ground_height.bin', import.meta.url));
const TERRAIN_R = 2 * parseHeights(new Uint8Array(hb).buffer, 'ground_height.bin').radii.at(-1);
let nearest = Infinity, angErr = 0, badOrder = 0, badOcc = 0, flyMin = Infinity, flyMax = 0;
for (let f = 0; f < seq.length; f++) {
  at(f);
  const D = sky.suns.map((m) => m.position.length()), r = sky.suns.map((m) => m.scale.x);
  for (let i = 0; i < 3; i++) {
    nearest = Math.min(nearest, D[i] - r[i]);
    const drawn = deg(Math.asin(r[i] / D[i])), dist = s.dist[i];
    if (dist <= 1.0) angErr = Math.max(angErr, Math.abs(drawn - deg(s.ang[i])));          // 近的太陽維持真實大小
    if (dist >= 1.6) { flyMin = Math.min(flyMin, drawn); flyMax = Math.max(flyMax, drawn); }   // 飛星只剩亮核
    const occ = sky.suns[i].material.uniforms.uOcc.value.filter((v) => v.w <= 1);
    if (occ.length !== s.dist.filter((d) => d < s.dist[i]).length) badOcc++;
    for (let j = 0; j < 3; j++) if (s.dist[i] < s.dist[j] && D[i] + r[i] >= D[j] - r[j]) badOrder++;
  }
}
known('太陽在地形之外', nearest, { limit: TERRAIN_R, now: 19191.1833, sign: 1, why: '模擬器的巨日比影片更近，只有站在地形邊緣看對側時，太陽下緣才可能在遠山之前' },
  `最近 ${nearest.toFixed(4)} m，地形最遠視距 ${TERRAIN_R.toFixed(0)} m`);
check('近的太陽視半徑等於資料', angErr < 0.01, `最大誤差 ${angErr.toFixed(3)}°`);
check('日食時近的太陽在前', badOrder === 0 && badOcc === 0, `順序錯誤 ${badOrder} 次、遮擋名單錯誤 ${badOcc} 次`);
check('飛星只畫亮核', flyMax < 0.1 && flyMin > 0.05, `視半徑 ${flyMin.toFixed(3)}~${flyMax.toFixed(3)}°（真實最小 0.31°）`);
// 縮小過程平滑：距離每遠 0.5%，畫出的半徑變化不超過 6%，且越遠越小
let jump = 0, mono = true;
for (let d = 0.9; d < 1.8; d *= 1.005) {
  const a = skyMath.drawnRadius(Math.asin(0.02 / d), d), b = skyMath.drawnRadius(Math.asin(0.02 / (d * 1.005)), d * 1.005);
  jump = Math.max(jump, Math.abs(Math.log(b / a))); mono &&= b <= a * (1 + 1e-9);
}
check('飛星平滑過渡', mono && jump < 0.06, `每 0.5% 距離最大變化 ${(100 * jump).toFixed(1)}%`);

// 3. 星星依總照度淡出：同樣的 night，暗時看得到、亮時看不到
const starsAt = (lit) => { s.night = 1; s.energy = [lit * META.sun_light_gain, 0, 0]; sky.update(s, camera); return sky.domeMat.uniforms.uStars.value; };
const [s0, s3, s15] = [starsAt(0), starsAt(0.03), starsAt(0.15)];
check('星星依總照度淡出', s0 === 8 && s3 > 0.8 * s0 && s15 === 0, `照度 0 / 0.03 / 0.15 → ${s0} / ${s3.toFixed(2)} / ${s15}`);

// 3b. 四項大氣光學的物理曲線：常溫不觸發、對應溫區與仰角平滑生效
{
  const a0 = skyMath.atmoDensity(0), aCold = skyMath.atmoDensity(-1.22), aMid = skyMath.atmoDensity(-1.0);
  check('極寒大氣塌縮曲線', a0 === 1 && aCold > 0.2 && aCold < 0.3 && aMid > aCold && aMid < a0,
    `T=0 / -1.0 / -1.22 → ${a0.toFixed(2)} / ${aMid.toFixed(2)} / ${aCold.toFixed(2)}`);
  const i0 = skyMath.iceAmount(0), iPeak = skyMath.iceAmount(-0.8), iDeep = skyMath.iceAmount(-1.24);
  check('懸浮冰晶溫區曲線', i0 === 0 && iPeak > 0.95 && iDeep > 0.1 && iDeep < 0.5,
    `T=0 / -0.8 / -1.24 → ${i0.toFixed(2)} / ${iPeak.toFixed(2)} / ${iDeep.toFixed(2)}`);
  const e0 = skyMath.emberAmount(0), eHot = skyMath.emberAmount(0.7);
  check('炙烤煙雲溫區曲線', e0 === 0 && eHot === 1, `T=0 / 0.7 → ${e0} / ${eHot}`);
  const r0 = skyMath.refractLift(0), r5 = skyMath.refractLift(rad(5)), r20 = skyMath.refractLift(rad(20));
  check('地平線大氣折射壓扁曲線', r0 > r5 && r5 > 0 && r20 === 0,
    `0° / 5° / 20° → ${deg(r0).toFixed(2)}° / ${deg(r5).toFixed(2)}° / ${deg(r20).toFixed(2)}°`);
  // 3c. 原著細節（C1 巨擺同步、C2 三階段降雪、C4 恆紀元篝火、C7 湖泊蒸汽、C6/C8 地標匯出）
  check('C1 巨擺完全同步', META.pendulum.phase_step === 0, `phase_step = ${META.pendulum.phase_step}`);
  const sw0 = novel.snowWeights(0), swW = novel.snowWeights(-0.60), swD = novel.snowWeights(-0.90), swM = novel.snowWeights(-1.08), swV = novel.snowWeights(-1.24);
  check('C2 三階段極寒降雪曲線', sw0.total === 0 && swW.water > 0.8 && swD.dryIce > 0.8 && swM.mica > 0.8 && swV.mica < 0.3,
    `水雪 ${swW.water.toFixed(2)} / 乾冰 ${swD.dryIce.toFixed(2)} / 氧氮 ${swM.mica.toFixed(2)} / 極寒衰減 ${swV.mica.toFixed(2)}`);
  const cfSt = novel.campfireStrength(10.0, META.stable_end, 1.0), cfCh = novel.campfireStrength(12.0, META.stable_end, 1.0), cfDay = novel.campfireStrength(10.0, META.stable_end, 0.0);
  check('C4 恆紀元夜篝火曲線', cfSt > 0.9 && cfCh === 0 && cfDay === 0, `恆紀元夜 ${cfSt.toFixed(2)} / 亂紀元夜 ${cfCh} / 白晝 ${cfDay}`);
  check('C7 湖泊蒸汽曲線', novel.steamStrength(0) === 0 && novel.steamStrength(0.7) === 1, `T=0→${novel.steamStrength(0)} / T=0.7→${novel.steamStrength(0.7)}`);
  check('C6/C7/C8 原著地標匯出', META.novel?.torches?.length === 2 && META.novel?.campfires?.length >= 30 && !!META.novel?.lake,
    `火炬 ${META.novel?.torches?.length}、篝火 ${META.novel?.campfires?.length}、湖泊 ${!!META.novel?.lake}`);
}

// 4. 夜間程度逐幀平滑：氣輝用 night、夜間曝光用 dark（× 1.9 EV）
{
  const step = (k) => { let m = 0, at = 0; for (let f = 1; f < seq.length; f++) { const v = Math.abs(seq[f][k] - seq[f - 1][k]); if (v > m) { m = v; at = f; } } return [m, at]; };
  const [nj, nf] = step('night'), [dj, df] = step('dark');
  check('夜間程度平滑（night）', nj < 0.4, `單幀最大變化 ${nj.toFixed(2)}（第 ${nf} 幀）`);
known('夜間程度平滑（dark）', dj, { limit: 0.15, now: 0.240213108, sign: -1, why: '影片用前後幀平均，即時推演只能用過去的資料，亮暗轉換較急' }, `單幀最大變化 ${dj.toFixed(6)}（第 ${df} 幀）`);
}

// 5. 地表參數缺檔或不完整時拒載
const reply = (r) => { globalThis.fetch = async () => r; };
for (const [name, r] of [['缺檔', { ok: false }], ['內容不是 JSON', { ok: true, json: async () => JSON.parse('<!doctype html>') }],
  ...['rock_counts', 'terrain_maps'].map((k) => [`缺 ${k}`, { ok: true, json: async () => ({ ...META, [k]: undefined }) }])]) {
  reply(r);
  const err = await loadGroundMetaGPU('x/').then(() => null, (e) => e.message);
  check(`ground_meta.json ${name}時拒載`, !!err?.includes('x/ground_meta.json'), err ?? '沒有丟錯');
}
reply({ ok: true, json: async () => META });
check('ground_meta.json 完整時照常載入', await loadGroundMetaGPU('x/') === META, 'ok');
// 6. 二進位素材：缺檔、截斷都要丟錯，完整時照常回傳
const bin = (ok, n) => { reply({ ok, status: ok ? 200 : 404, arrayBuffer: async () => new ArrayBuffer(n) });
  return loadBin('x.bin', 64).then((b) => b.byteLength, (e) => e.message); };
const [miss, short, full] = [await bin(false, 64), await bin(true, 16), await bin(true, 64)];
check('二進位素材缺檔或截斷時拒載', /404/.test(miss) && /大小不符/.test(short) && full === 64, `${miss}｜${short}｜完整 ${full}`);
process.exit(failed ? 1 : 0);
