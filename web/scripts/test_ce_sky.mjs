// 亂紀元天象測試（不需瀏覽器）：以真正的 Sky.update 與匯出的 timeline.json 核對星空自轉、太陽擺放與介面文字。
// 用法：node scripts/test_ce_sky.mjs（需先有 public/scenes/chaotic_era/timeline.json）
import fs from 'node:fs';
import * as THREE from 'three';
import * as skyMod from '../src/engine/sky.js';
import * as timeline from '../src/scenes/chaotic_era/timeline.js';
import { horizon, LiveSky } from '../src/scenes/chaotic_era/live.js';
import { makeObserver, CANONICAL_REF } from '../src/scenes/simulator/presets.js';
import { sunRadius } from '../src/scenes/chaotic_era/nbody.js';
import * as novelFx from '../src/scenes/chaotic_era/novel_fx.js';

globalThis.fetch = async (url) => {   // public/ 下的檔案改由磁碟讀取
  const b = fs.readFileSync(new URL(`../public/${url}`, import.meta.url));
  return { json: async () => JSON.parse(b), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
};
let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const deg = THREE.MathUtils.radToDeg;

const { Sky } = skyMod;
const tl = await timeline.Timeline.load('scenes/chaotic_era/timeline.json');
const sky = await Sky.create(tl.meta);
const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 30000);
const s = timeline.newState();
const at = (f) => { tl.state(f, s); sky.update(s, camera); };

// 1. 太陽很遠時（飛星期），太陽相對星空只剩公轉的緩慢移動；星空不轉或轉反，會差到自轉的 1 或 2 倍
const starFrame = (i) => {
  const R = sky.domeMat.uniforms.uStarRot?.value ?? new THREE.Matrix3();
  return s.sunDir[i].clone().applyMatrix3(R);
};
const drift = [], sunMove = [];
for (let f = 1100; f < 2300; f++) {
  at(f); const q = [0, 1, 2].map(starFrame), d = s.sunDir.map((v) => v.clone());
  at(f + 1);
  for (let i = 0; i < 3; i++) { drift.push(deg(q[i].angleTo(starFrame(i)))); sunMove.push(deg(d[i].angleTo(s.sunDir[i]))); }
}
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const [md, ms] = [med(drift), med(sunMove)];
check('星空與太陽同步自轉', md < 0.15 * ms, `太陽相對星空 ${md.toFixed(3)}°/幀，相對地面 ${ms.toFixed(3)}°/幀`);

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
  check('setSpin(null) 還原場景資料的觀測者', sky.spin === tl.meta.spin, `omega ${sky.spin.omega.toFixed(2)}`);
}

// 1c. 即時推演的 state 帶真實距離：飛星在 d = 1.0 開始縮小、1.6 完全成為亮核，與質量無關；遮擋順序看距離而不是視半徑
{
  const bad = [];
  for (const m of [0.1, 0.45, 1, 3, 6]) {
    const a = (d) => Math.asin(sunRadius(m) / d), k = (d) => skyMod.drawnRadius(a(d), d) / a(d);
    if (k(0.5) !== 1 || k(1) !== 1 || !(k(1.05) < 1) || Math.abs(deg(skyMod.drawnRadius(a(1.6), 1.6)) - 0.09) > 1e-9) bad.push(m);
  }
  check('飛星起點在 d = 1.0（質量 0.1 ~ 6）', bad.length === 0, `不符的質量：${bad.join(' ') || '無'}`);
  // 巨日（真實視半徑 > 5°）不縮小；離開 5° 後連續縮小，沒有跳變
  const at8 = (d) => { const a = Math.asin(sunRadius(8) / d); return [deg(a), deg(skyMod.drawnRadius(a, d))]; }, [real, drawn] = at8(1.1);
  let pop = 0, wrong = 0;
  for (let d = 0.9; d < 3; d *= 1.005) { const [a, r] = at8(d), [, next] = at8(d * 1.005); pop = Math.max(pop, Math.log(r / next)); if (a > 5 && r !== a) wrong++; }
  check('巨日不套用飛星縮小（質量 8、d = 1.1）', real > 5 && drawn === real && wrong === 0 && pop < 0.1 && at8(3)[1] < 0.1, `真實 ${real.toFixed(2)}°、畫出 ${drawn.toFixed(2)}°；每 0.5% 距離最大變化 ${(100 * pop).toFixed(1)}%，d = 3 時 ${at8(3)[1].toFixed(2)}°`);
  const live = timeline.newState();
  live.sunDir.forEach((v) => v.set(0.6, 0.8, 0));
  live.dist = [0.5, 0.8, 3]; live.ang = [sunRadius(0.1) / 0.5, sunRadius(10) / 0.8, 0.007];   // 近的 A 看起來比遠的 B 小
  sky.update(live, camera);
  const D = sky.suns.map((m) => m.position.length()), occ = sky.suns.map((m) => m.material.uniforms.uOcc.value.filter((v) => v.w <= 1).length);
  check('近的小太陽在遠的大太陽之前', D[0] < D[1] && D[1] < D[2] && occ.join() === '0,1,2', `擺放距離 ${D.map(Math.round).join(' / ')}、遮擋者數 ${occ}`);
  tl.state(1, live);
  check('回到影片資料時清掉真實距離', live.dist === null, `dist = ${live.dist}`);
}

// 1d. 電影版沙盒（LiveSky 預設選項）：質量不是 1 時，畫出的半徑仍是原本的算法（以質量 1 的半徑 0.02 由視半徑反推距離，1.0 ~ 1.6 縮成 0.09°）
{
  const old = (a) => { const x = THREE.MathUtils.clamp((0.02 / Math.sin(a) - 1) / 0.6, 0, 1), k = x * x * (3 - 2 * x); return a * Math.pow(THREE.MathUtils.degToRad(0.09) / a, k); };
  const film = new LiveSky(CANONICAL_REF), out = timeline.newState(), rows = [];
  for (const [m, d] of [[3, 1.3], [3, 2.2], [0.3, 0.5], [1, 1.3], [8, 1.1]]) {
    film.reset({ gain: [1, 1, 1], radius: [m, 1, 1].map(sunRadius) }, [d, 0, 0, 0, 5, 0, 0, -5, 0, 0, 0, 0], new Array(12).fill(0), 0);
    film.fill(out);
    rows.push({ m, d, a: out.ang[0], r: skyMod.drawnRadius(out.ang[0], out.dist?.[0]) });
  }
  check('電影版沙盒的太陽大小與修改前相同', rows[0].r === rows[0].a && rows.every((q) => Math.abs(q.r - old(q.a)) < 1e-12), rows.map((q) => `質量 ${q.m}、d = ${q.d}：${(q.r / q.a).toFixed(3)}`).join('；'));
}

// 2. 太陽在地形之外、視半徑正確、近的太陽整顆在遠的前面且會把遠的挖掉
// Ground 是以原點為中心的圓盤：自由視角站在邊緣看對側 = 直徑。半徑取自 scene.glb 的頂點範圍
const glb = fs.readFileSync(new URL('../public/scenes/chaotic_era/scene.glb', import.meta.url));
const gj = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
const gb = gj.meshes[gj.nodes.find((n) => n.name.startsWith('Ground')).mesh].primitives.map((p) => gj.accessors[p.attributes.POSITION]);
const TERRAIN_R = 2 * Math.max(...gb.flatMap((a) => [a.max[0], -a.min[0], a.max[2], -a.min[2]]));
const rad = THREE.MathUtils.degToRad;
let nearest = Infinity, angErr = 0, badOrder = 0, badOcc = 0, flyMin = Infinity, flyMax = 0;
for (let f = 1; f <= tl.F; f++) {
  at(f);
  const D = sky.suns.map((m) => m.position.length()), r = sky.suns.map((m) => m.scale.x);
  for (let i = 0; i < 3; i++) {
    nearest = Math.min(nearest, D[i] - r[i]);
    const drawn = deg(Math.asin(r[i] / D[i])), dist = 0.02 / Math.sin(s.ang[i]);
    if (dist <= 1.0) angErr = Math.max(angErr, Math.abs(drawn - deg(s.ang[i])));          // 近的太陽維持真實大小
    if (dist >= 1.6) { flyMin = Math.min(flyMin, drawn); flyMax = Math.max(flyMax, drawn); }   // 飛星只剩亮核
    const occ = sky.suns[i].material?.uniforms?.uOcc?.value.filter((v) => v.w <= 1) ?? [];
    if (occ.length !== s.ang.filter((a, k) => a > s.ang[i] || (a === s.ang[i] && k < i)).length) badOcc++;
    for (let j = 0; j < 3; j++) if (s.ang[i] > s.ang[j] && D[i] + r[i] >= D[j] - r[j]) badOrder++;
  }
}
check('太陽在地形之外', nearest > TERRAIN_R, `最近 ${nearest.toFixed(0)} m，地形最遠視距 ${TERRAIN_R.toFixed(0)} m`);
check('近的太陽視半徑等於資料', angErr < 0.01, `最大誤差 ${angErr.toFixed(3)}°`);
check('日食時近的太陽在前', badOrder === 0 && badOcc === 0, `順序錯誤 ${badOrder} 次、遮擋名單錯誤 ${badOcc} 次`);
check('飛星只畫亮核', flyMax < 0.1 && flyMin > 0.05, `視半徑 ${flyMin.toFixed(3)}~${flyMax.toFixed(3)}°（真實最小 0.31°）`);
// 縮小過程平滑：距離每遠 0.5%，畫出的半徑變化不超過 6%，且越遠越小
let jump = 0, mono = true;
for (let d = 0.9; d < 1.8; d *= 1.005) {
  const a = skyMod.drawnRadius?.(Math.asin(0.02 / d)), b = skyMod.drawnRadius?.(Math.asin(0.02 / (d * 1.005)));
  jump = Math.max(jump, Math.abs(Math.log(b / a))); mono &&= b <= a * (1 + 1e-9);
}
check('飛星平滑過渡', mono && jump < 0.06, `每 0.5% 距離最大變化 ${(100 * jump).toFixed(1)}%`);

// 3. 星星依總照度淡出：同樣的 night，暗時看得到、亮時看不到
const starsAt = (lit) => { tl.state(1661, s); s.night = 1; s.energy = [lit * tl.meta.sun_light_gain, 0, 0]; sky.update(s, camera); return sky.domeMat.uniforms.uStars.value; };
const [s0, s3, s15] = [starsAt(0), starsAt(0.03), starsAt(0.15)];
check('星星依總照度淡出', s0 === 8 && s3 > 0.8 * s0 && s15 === 0, `照度 0 / 0.03 / 0.15 → ${s0} / ${s3.toFixed(2)} / ${s15}`);

// 3b. 四項大氣光學的物理曲線：常溫不觸發、對應溫區與仰角平滑生效
{
  const a0 = skyMod.atmoDensity(0), aCold = skyMod.atmoDensity(-1.22), aMid = skyMod.atmoDensity(-1.0);
  check('極寒大氣塌縮曲線', a0 === 1 && aCold > 0.2 && aCold < 0.3 && aMid > aCold && aMid < a0,
    `T=0 / -1.0 / -1.22 → ${a0.toFixed(2)} / ${aMid.toFixed(2)} / ${aCold.toFixed(2)}`);
  const i0 = skyMod.iceAmount(0), iPeak = skyMod.iceAmount(-0.8), iDeep = skyMod.iceAmount(-1.24);
  check('懸浮冰晶溫區曲線', i0 === 0 && iPeak > 0.95 && iDeep > 0.1 && iDeep < 0.5,
    `T=0 / -0.8 / -1.24 → ${i0.toFixed(2)} / ${iPeak.toFixed(2)} / ${iDeep.toFixed(2)}`);
  const e0 = skyMod.emberAmount(0), eHot = skyMod.emberAmount(0.7);
  check('炙烤煙雲溫區曲線', e0 === 0 && eHot === 1, `T=0 / 0.7 → ${e0} / ${eHot}`);
  const r0 = skyMod.refractLift(0), r5 = skyMod.refractLift(rad(5)), r20 = skyMod.refractLift(rad(20));
  check('地平線大氣折射壓扁曲線', r0 > r5 && r5 > 0 && r20 === 0,
    `0° / 5° / 20° → ${deg(r0).toFixed(2)}° / ${deg(r5).toFixed(2)}° / ${deg(r20).toFixed(2)}°`);
  // 3c. 原著細節（C1 巨擺同步、C2 三階段降雪、C4 恆紀元篝火、C7 湖泊蒸汽、C6/C8 地標匯出）
  check('C1 巨擺完全同步', tl.meta.pendulum.phase_step === 0, `phase_step = ${tl.meta.pendulum.phase_step}`);
  const sw0 = novelFx.snowWeights(0), swW = novelFx.snowWeights(-0.60), swD = novelFx.snowWeights(-0.90), swM = novelFx.snowWeights(-1.08), swV = novelFx.snowWeights(-1.24);
  check('C2 三階段極寒降雪曲線', sw0.total === 0 && swW.water > 0.8 && swD.dryIce > 0.8 && swM.mica > 0.8 && swV.mica < 0.3,
    `水雪 ${swW.water.toFixed(2)} / 乾冰 ${swD.dryIce.toFixed(2)} / 氧氮 ${swM.mica.toFixed(2)} / 極寒衰減 ${swV.mica.toFixed(2)}`);
  const cfSt = novelFx.campfireStrength(10.0, tl.meta.stable_end, 1.0), cfCh = novelFx.campfireStrength(12.0, tl.meta.stable_end, 1.0), cfDay = novelFx.campfireStrength(10.0, tl.meta.stable_end, 0.0);
  check('C4 恆紀元夜篝火曲線', cfSt > 0.9 && cfCh === 0 && cfDay === 0, `恆紀元夜 ${cfSt.toFixed(2)} / 亂紀元夜 ${cfCh} / 白晝 ${cfDay}`);
  check('C7 湖泊蒸汽曲線', novelFx.steamStrength(0) === 0 && novelFx.steamStrength(0.7) === 1, `T=0→${novelFx.steamStrength(0)} / T=0.7→${novelFx.steamStrength(0.7)}`);
  check('C6/C7/C8 原著地標匯出', tl.meta.novel?.torches?.length === 2 && tl.meta.novel?.campfires?.length >= 30 && !!tl.meta.novel?.lake,
    `火炬 ${tl.meta.novel?.torches?.length}、篝火 ${tl.meta.novel?.campfires?.length}、湖泊 ${!!tl.meta.novel?.lake}`);
}

// 4. 介面文字（index.js 的 hud 直接用 hudText）
const hs = timeline.newState(), hud = (f) => timeline.hudText(tl, f, hs);
let missed = 0, wrong = 0, seenBig = 0;
const end = tl.frames.findIndex((f) => f.t >= tl.meta.stable_end) + 1;   // 恆紀元結束後的第一幀
for (let f = 1; f <= tl.F; f++) {
  const label = hud(f).era;
  const seen = f >= end && hs.ang.some((a, i) => a > rad(5) && Math.asin(hs.sunDir[i].y) + a > 0);
  if (seen) seenBig++;
  if (seen && label !== '亂紀元・巨日') missed++;
  if (!seen && label.includes('巨日')) wrong++;
}
check('巨日標示', seenBig > 20 && missed === 0 && wrong === 0, `看得見 ${seenBig} 幀，漏標 ${missed}、誤標 ${wrong}`);
check('恆紀元邊界', hud(end - 1).era === '恆紀元' && hud(end).era !== '恆紀元', `f${end - 1} ${hud(end - 1).era} → f${end} ${hud(end).era}`);
let clock = 0;   // 幀與時間不成線性：逐半幀核對顯示的時間 = 前後幀的內插
for (let f = 1; f < tl.F; f += 0.5) {
  const k = Math.floor(f), a = tl.frames[k - 1].t, b = tl.frames[k].t;
  clock = Math.max(clock, Math.abs(+hud(f).clock.split('t = ')[1] - (a + (b - a) * (f - k))));
}
check('模擬時間取自資料', clock <= 0.0051, `最大誤差 ${clock.toFixed(4)}（顯示到小數 2 位）`);

// 4b. 分鏡：頭尾相接、每鏡夠長、焦距統一 14 mm、鏡內轉速 ≤ 1°/s；切鏡處不內插
{
  const S = tl.meta.shots, len = S.map(([a, b]) => b - a + 1);
  check('分鏡涵蓋全片', S[0][0] === 1 && S.at(-1)[1] === tl.F && S.every(([a], i) => !i || a === S[i - 1][1] + 1) && S.length >= 6 && S.length <= 10 && Math.min(...len) >= 420,
    `${S.length} 鏡，長度 ${len.join(' ')} 幀`);
  const q = tl.frames.map((f) => new THREE.Quaternion(...f.cam.slice(3, 7)).normalize()), rate = S.map(([a, b]) => {   // 跨 15 幀量：四元數只存 5 位小數，逐幀差有捨入雜訊
    let m = 0; for (let f = a; f + 15 <= b; f++) m = Math.max(m, deg(q[f - 1].angleTo(q[f + 14])) * tl.meta.fps / 15); return m; });
  check('鏡內緩慢平穩', Math.max(...rate) <= 1 && tl.frames.every((f) => f.cam[7] === 14), `各鏡最大角速度 ${rate.map((v) => v.toFixed(2)).join(' ')} °/s，焦距 14 mm`);
  const c = timeline.newState(); let mix = 0;
  for (const [, b] of S.slice(0, -1)) { tl.state(b + 0.5, c); mix = Math.max(mix, c.camPos.distanceTo(new THREE.Vector3(...tl.frames[b - 1].cam))); }
  check('切鏡不內插', mix < 1e-6, `切點半幀處鏡頭偏離前一鏡 ${mix.toFixed(6)} m`);
}
// 4c. 夜間程度逐幀平滑：氣輝用 night、夜間曝光用 dark（× 1.9 EV）。舊版 f868→869 的 night 由 1 直接到 0
const step = (g) => { let m = 0, at = 0; for (let f = 1; f < tl.F; f++) { const v = Math.abs(g(f + 1) - g(f)); if (v > m) { m = v; at = f; } } return [m, at]; };
const [nj, nf] = step((f) => tl.frames[f - 1].night), [dj, df] = step((f) => tl.state(f, hs).dark);
check('夜間程度平滑', nj < 0.4 && dj < 0.15, `night 單幀最大變化 ${nj.toFixed(2)}（f${nf}）、dark ${dj.toFixed(2)}（f${df}）`);

// 5. 舊版 timeline 拒載：新欄位缺任何一個都要丟錯
const good = { meta: tl.meta, frames: tl.frames.slice(0, 2) }, realFetch = globalThis.fetch;
for (const [name, bad] of [['spin', { ...good, meta: { ...tl.meta, spin: undefined } }], ['stable_end', { ...good, meta: { ...tl.meta, stable_end: undefined } }],
  ['terrain_maps', { ...good, meta: { ...tl.meta, terrain_maps: undefined } }],
  ['shots', { ...good, meta: { ...tl.meta, shots: undefined } }],
  ['t', { ...good, frames: good.frames.map((f) => ({ ...f, t: undefined })) }]]) {
  globalThis.fetch = async () => ({ json: async () => bad });
  const err = await timeline.Timeline.load('x').then(() => null, (e) => e.message);
  check(`缺 ${name} 時拒載`, !!err?.includes('舊版'), err ?? '沒有丟錯');
}
// 6. 二進位素材：缺檔、截斷都要丟錯，完整時照常回傳
const bin = (ok, n) => { globalThis.fetch = async () => ({ ok, status: ok ? 200 : 404, arrayBuffer: async () => new ArrayBuffer(n) });
  return timeline.loadBin('x.bin', 64).then((b) => b.byteLength, (e) => e.message); };
const [miss, short, full] = [await bin(false, 64), await bin(true, 16), await bin(true, 64)];
check('二進位素材缺檔或截斷時拒載', /404/.test(miss) && /大小不符/.test(short) && full === 64, `${miss}｜${short}｜完整 ${full}`);
globalThis.fetch = realFetch;
process.exit(failed ? 1 : 0);
