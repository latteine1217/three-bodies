// 人列計算機的電影鏡頭表（shots.js）：不需 dev server，直接在 node 求值。
//   1. spline：兩個關鍵點時精確等於線性插值；多點時兩端切線等於第一段／最後一段的弦（不被重複端點壓半）
//   2. 每個鏡頭的實際速度曲線符合宣告的 ease：兩點鏡頭的位置進度、變焦進度、環繞角度進度都等於 ease(x)，
//      x = (t − t0) / (t1 − t0)。ease 公式在此獨立寫出，不讀 shots.js 的實作（review hc-cinematic Finding 1）
//   3. 運鏡（v8）：呼吸雜訊的幅度與確定性、焦段、scribes 俯角、高空鏡起訖速度、注視點滯後不跨剪輯點
// 用法：node scripts/test_hc_shots.mjs
import * as THREE from 'three';
import * as shotsMod from '../src/scenes/human_computer/shots.js';
import { createRiders } from '../src/scenes/human_computer/cavalry.js';

let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };
const REF = {
  linear: (x) => x,
  inout: (x) => x * x * (3 - 2 * x),
  out: (x) => 1 - (1 - x) * (1 - x),
  in: (x) => x * x,
  heavy: (x) => 6 * x ** 5 - 15 * x ** 4 + 10 * x ** 3,
  soft: (x) => 0.5 * x + 0.5 * x * x * (3 - 2 * x),
};
const V = (x, y, z) => new THREE.Vector3(x, y, z);

console.log('=== spline ===');
const { spline } = shotsMod;
if (typeof spline !== 'function') check(false, 'shots.js 沒有匯出 spline');
else {
  const a = V(1, 2, 3), b = V(7, -4, 11), o = new THREE.Vector3();
  let e2 = 0;
  for (let k = 0; k <= 100; k++) e2 = Math.max(e2, spline([a, b], k / 100, o).distanceTo(a.clone().lerp(b, k / 100)));
  check(e2 < 1e-9, `兩個關鍵點：spline 與線性插值的最大差 ${e2.toExponential(2)}（< 1e-9）`);
  const P = [V(0, 0, 0), V(10, 0, 0), V(10, 10, 0), V(30, 10, 5)], n = P.length - 1, h = 1e-6;
  const d0 = spline(P, h, new THREE.Vector3()).sub(spline(P, 0, new THREE.Vector3())).divideScalar(h * n);
  const d1 = spline(P, 1, new THREE.Vector3()).sub(spline(P, 1 - h, new THREE.Vector3())).divideScalar(h * n);
  const c0 = P[1].clone().sub(P[0]), c1 = P[n].clone().sub(P[n - 1]);
  check(d0.distanceTo(c0) < 1e-3 && d1.distanceTo(c1) < 1e-3,
    `四個關鍵點：起點切線 (${d0.toArray().map((v) => v.toFixed(2))}) = 第一段弦 (${c0.toArray()})；終點切線 (${d1.toArray().map((v) => v.toFixed(2))}) = 最後一段弦 (${c1.toArray()})`);
}

console.log('=== 各鏡速度曲線符合宣告的 ease ===');
// 場景幾何只影響座標，不影響進度；取與 index.js 相同的公式
const HALF = 3240, S = 1.2, zi0 = 2630, zoneX = (x) => (zi0 + 2 + x + 0.5) * S - HALF;
const riders = createRiders({ spacing: S, half: HALF });
const shots = shotsMod.createShots({ riders, HALF, bitX: (k) => zoneX(16 + (7 - k) * 15 + 7), zoneZ: HALF - 17 * S, DRUM: V(6.6, 6, -6.6) });
const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.2, 90000);
for (const s of shots.SHOTS) {
  const ease = REF[s.ease ?? 'inout'];
  const T = (x) => s.t0 + x * (s.t1 - s.t0) * (1 - 1e-12);   // 終點仍屬本鏡
  let err = 0, what;
  if (s.orbit) {
    const c = s.orbit.c, A = s.orbit.a, ang = (p) => Math.atan2(p.z - c.z, p.x - c.x);
    const a0 = THREE.MathUtils.degToRad(A[0]), a1 = THREE.MathUtils.degToRad(A[1]);
    for (let k = 0; k <= 200; k++) {
      shots.place(cam, T(k / 200));
      let q = ang(cam.position) - a0;
      q = Math.atan2(Math.sin(q), Math.cos(q)) / (a1 - a0);
      err = Math.max(err, Math.abs(q - ease(k / 200)));
    }
    what = '環繞角度';
  } else if (s.pos.length === 1) {
    for (let k = 0; k <= 200; k++) { shots.place(cam, T(k / 200)); err = Math.max(err, cam.position.distanceTo(s.pos[0])); }
    what = '固定機位的位移';
  } else if (s.pos.length === 2) {
    const p0 = s.pos[0], d = s.pos[1].clone().sub(p0), L2 = d.lengthSq();
    for (let k = 0; k <= 200; k++) {
      shots.place(cam, T(k / 200));
      const want = ease(k / 200);
      err = Math.max(err, Math.abs(cam.position.clone().sub(p0).dot(d) / L2 - want));
      if (Array.isArray(s.fov)) err = Math.max(err, Math.abs((cam.fov - s.fov[0]) / (s.fov[1] - s.fov[0]) - want));
    }
    what = Array.isArray(s.fov) ? '位置與變焦進度' : '位置進度';
  } else {
    // 多點鏡頭：經過第 k 個關鍵點的時刻 = ease 的反函數在 k / n 的值（二分求）
    const n = s.pos.length - 1;
    for (let k = 0; k <= n; k++) {
      let lo = 0, hi = 1;
      for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (ease(m) < k / n) lo = m; else hi = m; }
      shots.place(cam, T((lo + hi) / 2));
      err = Math.max(err, cam.position.distanceTo(s.pos[k]) / s.pos[0].distanceTo(s.pos[n]));
    }
    what = `經過 ${n + 1} 個關鍵點的時刻`;
  }
  check(err < 1e-6, `${s.name.padEnd(9)} ease ${(s.ease ?? 'inout').padEnd(6)}：${what}與 ease(x) 的最大差 ${err.toExponential(2)}（< 1e-6）`);
}

console.log('=== 運鏡：呼吸、焦段、俯角、起訖速度、注視點滯後 ===');
const byName = Object.fromEntries(shots.SHOTS.map((s) => [s.name, s]));
const CRANE = ['progress', 'alarm', 'frozen', 'finale'];
const EPS = 1e-6;
const times = (s, n = 400) => Array.from({ length: n + 1 }, (_, k) => s.t0 + (s.t1 - s.t0 - EPS) * k / n);
// 相機實際朝向與「無雜訊的注視方向」的夾角 [rad]：由畫面結果量，不讀 sway 的回傳值
const fwd = new THREE.Vector3(), aim = new THREE.Vector3();
const offAxis = (s, t) => {
  shots.place(cam, t);
  if (s.orbit) aim.copy(s.orbit.c); else shots.lookAt(s, t, aim);
  return cam.getWorldDirection(fwd).angleTo(aim.sub(cam.position));
};
for (const s of shots.SHOTS) {
  const amp = Math.max(...times(s).map((t) => offAxis(s, t)));
  if (CRANE.includes(s.name)) { check(!s.breath && amp < 1e-6, `${s.name.padEnd(9)} 高空搖臂：無手持晃動（偏角 ${amp.toExponential(1)} rad）`); continue; }
  // 兩軸各不超過 breath，合成 ≤ √2 倍；地面震動另計
  const lim = Math.SQRT2 * (s.breath + (s.quake?.amp ?? 0));
  check(s.breath >= 0.002 && s.breath <= 0.005 && amp <= lim + 1e-6 && amp > 0.3 * s.breath,
    `${s.name.padEnd(9)} 呼吸強度 ${s.breath} rad（0.002~0.005），實際最大偏角 ${amp.toFixed(4)}（≤ ${lim.toFixed(4)}、> 0.3 倍強度）`);
}
{
  const pose = (t) => { shots.place(cam, t); return [...cam.position.toArray(), ...cam.quaternion.toArray(), cam.fov].join(); };
  const ts = shots.SHOTS.flatMap((s) => times(s, 10));
  const a = ts.map(pose), b = [...ts].reverse().map(pose).reverse();
  check(a.every((v, k) => v === b[k]), `確定性：${ts.length} 個時刻依序與倒序求值，位置、朝向、視角完全相同`);
  const c = byName.cavalry, { noise } = shotsMod, N = Array.from({ length: 5000 }, (_, k) => noise(k / 30, 31, 1));
  const d = Math.max(...N.slice(1).map((v, k) => Math.abs(v - N[k])));
  check(Math.max(...N.map(Math.abs)) <= 1 && d < 0.08, `呼吸雜訊平滑：值域在 ±1 內，相鄰幀最大變化 ${d.toFixed(3)}（< 0.08）`);
  // 掠過時刻的晃動（相鄰幀的朝向變化）明顯大於起跑前
  const jit = (t0, t1) => { let m = 0; for (let t = t0; t < t1; t += 1 / 30) {
    shots.place(cam, t); const q = cam.quaternion.clone(); shots.place(cam, t + 1 / 30); m = Math.max(m, q.angleTo(cam.quaternion)); } return m; };
  const quiet = jit(c.t0, c.t0 + 2), hit = Math.min(...c.quake.at.map((h) => jit(h - 0.2, h + 0.2)));
  check(hit > 2 * quiet, `cavalry 地面震動：每次掠過的逐幀轉動 ≥ ${hit.toFixed(4)} rad，起跑前 ${quiet.toFixed(4)}（> 2 倍）`);
}
{
  // 錄影的子幀重影：1080p、16 子幀、180° 快門時，畫面內騎兵相鄰子幀的位移。鏡頭取 place 的實際姿態（含呼吸與震動）。
  // 中心點（馬背高 1.4 m）≤ 4 px；身體外框的角點（長 ±1.2、寬 ±0.3、高 0.1~2.4 m）離鏡頭更近、在畫面角落，放寬到 5 px
  const s = byName.cavalry, MBN = 16, h = 1 / 60 / MBN, { start, stop } = shotsMod.arrayAt(s.t0), v = new THREE.Vector3();
  const near = Array.from({ length: riders.count }, (_, k) => k).filter((k) => {
    const a = riders.riderAt(k, s.t0, start, stop); return Math.hypot(a.x - s.pos[0].x, a.z - s.pos[0].z) < 130; });
  const box = [[0, 0, 1.4], ...[-1.2, 1.2].flatMap((l) => [-0.3, 0.3].flatMap((w) => [0.1, 1.4, 2.4].map((y) => [l, w, y])))];
  const at = (t) => { shots.place(cam, t); cam.updateMatrixWorld(); return near.map((k) => { const a = riders.riderAt(k, t, start, stop);
    return box.map(([l, w, y]) => { v.set(a.x + a.hx * l - a.hz * w, y, a.z + a.hz * l + a.hx * w).project(cam); return [v.x * 960, v.y * 540, v.z]; }); }); };
  const seen = (p) => Math.abs(p[0]) <= 960 && Math.abs(p[1]) <= 540 && p[2] < 1;
  let mid = 0, edge = 0, when = 0;
  for (let t = s.t0 + 1 / 30; t < s.t1 - 1 / 30; t += 1 / 60) {
    const A = at(t - h / 2), B = at(t + h / 2);
    A.forEach((r, i) => r.forEach((a, j) => { const b = B[i][j]; if (!seen(a) || !seen(b)) return;
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (j === 0) { if (d > mid) { mid = d; when = t; } } else edge = Math.max(edge, d); }));
  }
  check(mid > 0.5 && mid <= 4 && edge <= 5, `cavalry 子幀步距（1080p、mb ${MBN}）：騎兵中心最大 ${mid.toFixed(2)} px（≤ 4，t = ${when.toFixed(2)} s）、外框角點最大 ${edge.toFixed(2)} px（≤ 5）`);
  console.log(`      掠過時刻（由騎兵配置算出）：${s.quake.at.map((t) => t.toFixed(2)).join('、')}`);
}
const mm = (fov) => 12 / Math.tan(fov * Math.PI / 360);
for (const [name, f] of [['cavalry', 24], ['emperor', 85], ['his-view', 85], ['verdict', 85]]) {
  const e = Math.max(...times(byName[name]).map((t) => { shots.place(cam, t); return Math.abs(mm(cam.fov) - f); }));
  check(e < 1e-6, `${name.padEnd(9)} 全片幅等效焦距 ${f} mm（全鏡最大差 ${e.toExponential(1)}）`);
}
{
  const EMP = V(0, 29.7, HALF + 18.4);
  for (const name of ['emperor', 'his-view', 'verdict']) {
    const s = byName[name], d = times(s).map((t) => { shots.place(cam, t); return cam.position.distanceTo(EMP); });
    const v = (d[0] - d.at(-1)) / (s.t1 - s.t0);
    let out = 0;
    for (const t of times(s)) { shots.place(cam, t); cam.updateMatrixWorld(); const p = EMP.clone().project(cam); if (Math.abs(p.x) > 0.6 || Math.abs(p.y) > 0.6) out++; }
    check(v > 0 && v < 0.2 && d.every((x, k) => k === 0 || x <= d[k - 1] + 1e-9) && out === 0,
      `${name.padEnd(9)} 單調推近 ${v.toFixed(3)} m/s（0~0.2），秦始皇頭部全程在畫面中央 60% 內`);
  }
  const p = times(byName.scribes).map((t) => { shots.place(cam, t); return -Math.asin(cam.getWorldDirection(fwd).y) * 180 / Math.PI; });
  check(Math.min(...p) >= 35 && Math.max(...p) <= 45, `scribes 俯角（含呼吸）${Math.min(...p).toFixed(1)}~${Math.max(...p).toFixed(1)}°（35~45°）`);
}
for (const name of CRANE) {
  const s = byName[name], h = 1 / 30, T = s.t1 - EPS;
  const vel = (a, b) => { shots.place(cam, a); const q = cam.position.clone(); shots.place(cam, b); return cam.position.distanceTo(q) / (b - a); };
  const ts = times(s, 200), v = ts.slice(1).map((t, k) => vel(ts[k], t)), peak = Math.max(...v);
  shots.place(cam, s.t0); const y0 = cam.position.y; shots.place(cam, T); const dy = cam.position.y - y0;
  const e = Math.max(vel(s.t0, s.t0 + h), vel(T - h, T)) / peak;
  check(e < 0.02 && dy > 0, `${name.padEnd(9)} 拉升 ${dy.toFixed(0)} m，首末幀速度為峰值的 ${(100 * e).toFixed(2)}%（< 2%）`);
}
{
  // 滯後：注視點落在「無滯後的現值」之後，且只取本鏡的注視點。跨剪輯點時會混入鏡頭開始前的值：
  // 鏡頭第一刻必須恰為第一個注視關鍵點；把上一鏡的注視點換掉，本鏡結果不變
  let e0 = 0, behind = true;
  for (const s of shots.SHOTS.filter((x) => x.look)) {
    e0 = Math.max(e0, shots.lookAt(s, s.t0, new THREE.Vector3()).distanceTo(s.look[0]));
    const a = s.look[0], d = s.look.at(-1).clone().sub(a);
    if (s.look.length === 2 && d.length() > 0) {
      const x = 0.5, p = shots.lookAt(s, s.t0 + x * (s.t1 - s.t0), new THREE.Vector3()).sub(a).dot(d) / d.lengthSq();
      behind &&= p < REF[s.ease ?? 'inout'](x) - 1e-4 && p > REF[s.ease ?? 'inout'](x) - 0.35;
    }
  }
  check(e0 < 1e-9, `各鏡第一刻的注視點 = 該鏡第一個關鍵點（最大差 ${e0.toExponential(1)} m）：滯後不跨剪輯點`);
  check(behind, '各鏡中點的注視進度都落後機位進度（滯後存在且輕微）');
  const s = byName.gate, prev = byName['his-view'], keep = prev.look;
  const before = shots.lookAt(s, s.t0 + 0.1, new THREE.Vector3());
  prev.look = [V(1e6, 0, 0), V(-1e6, 0, 0)];
  const after = shots.lookAt(s, s.t0 + 0.1, new THREE.Vector3());
  prev.look = keep;
  check(before.equals(after), 'gate 開始 0.1 s 的注視點與上一鏡（his-view）的注視點無關');
}
console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
