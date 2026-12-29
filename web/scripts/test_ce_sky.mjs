// 亂紀元天象測試（不需瀏覽器）：以真正的 Sky.update 與匯出的 timeline.json 核對星空自轉、太陽擺放與介面文字。
// 用法：node scripts/test_ce_sky.mjs（需先有 public/scenes/chaotic_era/timeline.json）
import fs from 'node:fs';
import * as THREE from 'three';
import { Sky } from '../src/engine/sky.js';
import * as timeline from '../src/scenes/chaotic_era/timeline.js';

globalThis.fetch = async (url) => {   // public/ 下的檔案改由磁碟讀取
  const b = fs.readFileSync(new URL(`../public/${url}`, import.meta.url));
  return { json: async () => JSON.parse(b), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
};
let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const deg = THREE.MathUtils.radToDeg;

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

// 2. 太陽在地形之外、視半徑正確、近的太陽整顆在遠的前面
const TERRAIN_R = 6728;   // scene.glb Ground 的 POSITION max 6727.2 m
let nearest = Infinity, angErr = 0, badOrder = 0;
for (let f = 1; f <= tl.F; f++) {
  at(f);
  const D = sky.suns.map((m) => m.position.length()), r = sky.suns.map((m) => m.scale.x);
  for (let i = 0; i < 3; i++) {
    nearest = Math.min(nearest, D[i] - r[i]);
    angErr = Math.max(angErr, Math.abs(deg(Math.asin(r[i] / D[i]) - s.ang[i])));
    for (let j = 0; j < 3; j++) if (s.ang[i] > s.ang[j] && D[i] + r[i] >= D[j] - r[j]) badOrder++;
  }
}
check('太陽在地形之外', nearest > TERRAIN_R, `最近 ${nearest.toFixed(0)} m，地形半徑 ${TERRAIN_R} m`);
check('太陽視半徑等於資料', angErr < 0.01, `最大誤差 ${angErr.toFixed(3)}°`);
check('日食時近的太陽在前', badOrder === 0, `順序錯誤 ${badOrder} 次`);

// 3. 介面：巨日沒入地平線後不再標示；模擬時間取自資料
let hidden = 0;
for (let f = 1; f <= tl.F; f++) {
  tl.state(f, s);
  const seen = s.ang.some((a, i) => a > Math.PI / 36 && Math.asin(s.sunDir[i].y) + a > 0);
  if (timeline.era(s, tl.meta.stable_end).includes('巨日') && !seen) hidden++;
}
check('看不見的巨日不標示', hidden === 0, `${hidden} 幀`);
const mid = Math.max(...tl.frames.map((f, i) => { tl.state(i + 1, s); return Math.abs(s.t - f.t); }));
check('模擬時間取自資料', mid < 1e-9, `最大誤差 ${mid}`);
process.exit(failed ? 1 : 0);
