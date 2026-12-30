// 由 periodic.js 的初始條件推演一個週期，產生週期解圖鑑的軌跡縮圖資料 src/scenes/simulator/orbit_paths.json。
// 改了 periodic.js 的初始條件或新增條目後要重跑（在 web/）：node scripts/build_orbit_paths.mjs
// 忘記重跑時 test_simulator.mjs 會失敗。
import fs from 'node:fs';
import zlib from 'node:zlib';
import { NBody } from '../src/scenes/chaotic_era/nbody.js';
import { PERIODIC } from '../src/scenes/simulator/periodic.js';
import { buildPreset } from '../src/scenes/simulator/presets.js';
import { UNIT } from '../src/scenes/simulator/orbit_gallery.js';
import { orbitDigest } from './orbit_digest.mjs';

const TOLERANCE = 0.8;   // 折線簡化的最大偏差（UNIT 的單位）；縮圖寬 340 裝置像素時約 0.14 像素

// Douglas–Peucker 折線簡化；points 為 [x, y, x, y, …]
function simplify(points, tol) {
  const n = points.length / 2, keep = new Uint8Array(n), stack = [[0, n - 1]];
  keep[0] = keep[n - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop(), ax = points[a * 2], ay = points[a * 2 + 1], dx = points[b * 2] - ax, dy = points[b * 2 + 1] - ay, len2 = dx * dx + dy * dy;
    let far = tol * tol, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = points[i * 2] - ax, py = points[i * 2 + 1] - ay;
      const u = len2 ? Math.min(1, Math.max(0, (px * dx + py * dy) / len2)) : 0;   // 到線段（不是直線）的距離：首尾重合時仍正確
      const d = (px - u * dx) ** 2 + (py - u * dy) ** 2;
      if (d > far) { far = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return points.filter((_, i) => keep[i >> 1]);
}

const out = {};
for (const o of PERIODIC) {
  const { init, params } = buildPreset(o.id), sim = new NBody(init, params), raw = [[], [], []];
  const record = (dt = 0) => raw.forEach((r, i) => r.push(sim.x[i * 3] + dt * sim.v[i * 3], sim.x[i * 3 + 1] + dt * sim.v[i * 3 + 1]));
  record();
  while (sim.t < o.T) { sim.step(); record(Math.min(0, o.T - sim.t)); }   // 最後一步內插回恰好一個週期
  const range = [0, 1].map((k) => raw.reduce(([lo, hi], r) => { for (let i = k; i < r.length; i += 2) { lo = Math.min(lo, r[i]); hi = Math.max(hi, r[i]); } return [lo, hi]; }, [Infinity, -Infinity]));
  const center = range.map(([lo, hi]) => (lo + hi) / 2), half = Math.max(...range.map(([lo, hi]) => (hi - lo) / 2));
  const suns = raw.map((r) => {
    const q = simplify(r.map((c, i) => (c - center[i % 2]) / half * UNIT), TOLERANCE).map(Math.round);
    return q.map((c, i) => (i < 2 ? c : c - q[i - 2]));   // 差分編碼：第一點為座標，其後為位移
  });
  out[o.id] = { digest: orbitDigest(o), center, half, suns };
  console.log(`${o.id.padEnd(12)} ${suns.map((s) => s.length / 2).join(' / ')} 點`);
}
const json = `{\n${Object.entries(out).map(([id, p]) => `${JSON.stringify(id)}:${JSON.stringify(p)}`).join(',\n')}\n}\n`;
fs.writeFileSync(new URL('../src/scenes/simulator/orbit_paths.json', import.meta.url), json);
console.log(`共 ${PERIODIC.length} 組，${(json.length / 1024).toFixed(0)} KB，gzip ${(zlib.gzipSync(json).length / 1024).toFixed(0)} KB`);
