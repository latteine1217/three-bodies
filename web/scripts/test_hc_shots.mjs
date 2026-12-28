// 人列計算機的電影鏡頭表（shots.js）：不需 dev server，直接在 node 求值。
//   1. spline：兩個關鍵點時精確等於線性插值；多點時兩端切線等於第一段／最後一段的弦（不被重複端點壓半）
//   2. 每個鏡頭的實際速度曲線符合宣告的 ease：兩點鏡頭的位置進度、變焦進度、環繞角度進度都等於 ease(x)，
//      x = (t − t0) / (t1 − t0)。ease 公式在此獨立寫出，不讀 shots.js 的實作（review hc-cinematic Finding 1）
// 用法：node scripts/test_hc_shots.mjs
import * as THREE from 'three';
import * as shotsMod from '../src/scenes/human_computer/shots.js';

let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };
const REF = {
  linear: (x) => x,
  inout: (x) => x * x * (3 - 2 * x),
  out: (x) => 1 - (1 - x) * (1 - x),
  in: (x) => x * x,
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
const shots = shotsMod.createShots({ HALF, bitX: (k) => zoneX(16 + (7 - k) * 15 + 7), zoneZ: HALF - 17 * S, DRUM: V(6.6, 6, -6.6) });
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
console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
