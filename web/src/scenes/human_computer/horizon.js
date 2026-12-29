// 人列計算機的遠景：地面平面（army.js，60 km 見方）之外一圈程序生成的地形，接到 160 km，
// 北方是黃土塬、南方是山脈、東西是低丘，並依地球曲率下沉。從城樓（30 m）與高空（1400 m）看都不會露出地面平面的邊。
//
// 畫法：當作背景，在天空穹頂之後、其他物件之前畫，不讀寫深度（30 km 外 24 位元深度只剩數百公尺的解析度，
// 山脊彼此會閃爍）。頂點由外圈往內圈排列，鏡頭在地面平面內時「後畫者較近」恆成立（射線離開方陣後半徑單調增加），
// 背面剔除處理同一圈內的山脊背坡；之後畫的地面、方陣、城樓一律蓋在遠景之上（它們都在地面平面內，必定較近）。
// 頂點的 z 固定在遠平面前，不受 camera.far 裁切。
// 前提：鏡頭在地面平面（±30 km）之內。鏡頭腳本都在 ±5 km 內；自由視角是步行（engine/player.js），地面射線打不到
// 地面平面（groundAt 為 null）的位置走不過去（scripts/test_hc_render.mjs horizon 驗證）。鏡頭若在平面外，射線先經過
// 遠景再進入地面平面，「後畫者較近」不成立，遠方的地面平面會蓋住較近的山（review Finding 6）
//
// 光照：太陽直射（Lambert）＋天空照度；空氣透視與地面相同（shared.hazeLength、army.js 的 hazeDir 取色），
// 但濃度隨高度以 exp(−y / HAZE_H) 遞減：地面平面邊緣（y ≈ 0）與地面的霧完全一致，高處的山頂露出霾層。
// 之後再疊上與方陣相同的沙塵（sky_hc.js DUST）。
import * as THREE from 'three';
import { shared } from '../../engine/shaderlib.js';
import { DUST_GLSL, dustUniforms } from './sky_hc.js';

const EDGE = 30000;        // 地面平面半寬（army.js 的 PlaneGeometry(60000, 60000)）
const R_OUT = 160000;      // 遠景外緣：曲率下沉 2 km，從 1400 m 高看已在地平線之下
const R_EARTH = 6371000;
const N_A = 1440;          // 方位分格 0.25°：方形邊的四個角（45° 的倍數）剛好落在格點上
const N_R = 110;
const HAZE_H = 600;        // 霾層的高度尺度（m）

// ---------------------------------------------------------------- 地形高度（確定性：固定雜湊，無亂數狀態）
function hash2(ix, iz) {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}
function fbm(x, z, oct) {
  let s = 0, n = 0, a = 1;
  for (let i = 0; i < oct; i++) { s += a * vnoise(x, z); n += a; x = x * 2.03 + 17.1; z = z * 2.03 - 9.7; a *= 0.5; }
  return s / n;
}
// 山脊雜訊：1 − |2n − 1| 的平方，疊加時以上一層調制（尖稜、谷地平緩）
function ridged(x, z, oct) {
  let s = 0, n = 0, a = 1, w = 1;
  for (let i = 0; i < oct; i++) {
    const r = 1 - Math.abs(2 * vnoise(x, z) - 1), v = r * r * w;
    s += a * v; n += a; w = Math.min(1, v * 1.6);
    x = x * 2.1 + 31.7; z = z * 2.1 - 5.3; a *= 0.5;
  }
  return s / n;
}
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// 地面平面邊緣到 (x, z) 方向的距離
const edgeR = (x, z) => EDGE / Math.max(Math.abs(x), Math.abs(z)) * Math.hypot(x, z);

// three.js 座標：−Z 北、+Z 南、−X 西。高度（m，未含曲率）
function height(x, z) {
  const r = Math.hypot(x, z), re = edgeR(x, z);
  const north = -z / r, south = z / r;
  // 平原的起伏：與地面平面接壤處為 0，4 km 內漸增
  let h = 30 * (fbm(x / 5000, z / 5000, 3) - 0.5);
  // 四周低丘（35 km 起）
  h += sstep(re + 3000, re + 30000, r) * 260 * Math.max(0, fbm(x / 9000 + 7, z / 9000, 4) - 0.35) / 0.65;
  // 北：黃土塬（45~55 km 起），塬面平緩，邊緣被溝壑切開
  const tbl = sstep(44000, 56000, r + 8000 * (fbm(x / 20000, z / 20000, 2) - 0.5)) * sstep(-0.1, 0.5, north);
  if (tbl > 0) {
    const gully = Math.pow(1 - Math.abs(2 * fbm(x / 4000 + 3, z / 4000, 3) - 1), 6);   // 溝壑：細長的谷
    h += tbl * (520 + 160 * fbm(x / 15000, z / 15000, 3)) * (1 - 0.75 * gully);
  }
  // 北的第二、三層（hc-tv-board，電視劇劇照 1、12：遠方地形是一層淡過一層的剪影）：塬後的山嶺，高 900~2200 m
  const ridge = sstep(58000, 68000, r) * sstep(-0.35, 0.25, north);
  if (ridge > 0) h += ridge * (300 + 1500 * ridged(x / 17000 + 23, z / 17000, 5)) * (1 + 0.5 * sstep(82000, 95000, r));
  // 南：山脈（55~65 km 起），以山脊雜訊造峰，高 1500~3200 m
  const mtn = sstep(52000, 68000, r + 10000 * (fbm(x / 25000 + 5, z / 25000, 2) - 0.5)) * sstep(0.05, 0.45, south);
  if (mtn > 0) h += mtn * (500 + 2700 * ridged(x / 14000, z / 14000, 6));
  // 更遠處一圈山影（100 km 起）：在任何方向都有一道淡淡的稜線
  h += sstep(95000, 135000, r) * (300 + 1300 * ridged(x / 20000 + 11, z / 20000 + 3, 5));
  return h * sstep(re, re + 4000, r);
}

function buildGeometry() {
  const nv = (N_A + 1) * (N_R + 1);
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3);
  const k = 3.2;   // 半徑分佈：內圈密、外圈疏（s 為 0~1 的指數分佈）
  const E = 60;    // 法向量的有限差分步長（m）
  for (let i = 0; i <= N_A; i++) {
    const th = (i / N_A) * Math.PI * 2, cx = Math.cos(th), sz = Math.sin(th);
    const re = EDGE / Math.max(Math.abs(cx), Math.abs(sz));
    for (let j = 0; j <= N_R; j++) {
      const s = j / N_R, f = (Math.exp(k * s) - 1) / (Math.exp(k) - 1);
      const r = re + (R_OUT - re) * f;
      const x = cx * r, z = sz * r;
      const h = j === 0 ? 0 : height(x, z);
      const drop = (r * r - re * re) / (2 * R_EARTH);
      const v = i * (N_R + 1) + j;
      pos[v * 3] = x; pos[v * 3 + 1] = h - drop; pos[v * 3 + 2] = z;
      // 法向量：高度場的中央差分（步長隨半徑放大，取到與格距相當的尺度，遠處不閃）
      const e = E + r * 0.004;
      const dx = (height(x + e, z) - height(x - e, z)) / (2 * e), dz = (height(x, z + e) - height(x, z - e)) / (2 * e);
      const n = Math.hypot(dx, 1, dz);
      nor[v * 3] = -dx / n; nor[v * 3 + 1] = 1 / n; nor[v * 3 + 2] = -dz / n;
    }
  }
  // 三角形由外圈往內圈排（畫家演算法：後畫者較近）。逆時針朝上
  const idx = new Uint32Array(N_A * N_R * 6);
  let p = 0;
  for (let j = N_R - 1; j >= 0; j--) {
    for (let i = 0; i < N_A; i++) {
      const a = i * (N_R + 1) + j, b = a + 1, c = (i + 1) * (N_R + 1) + j, d = c + 1;
      idx[p++] = a; idx[p++] = d; idx[p++] = b;
      idx[p++] = a; idx[p++] = c; idx[p++] = d;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

const VERT = /* glsl */ `
varying vec3 vW, vN;
void main() {
  vW = position;
  vN = normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  gl_Position.z = gl_Position.w * 0.9999;   // 不受遠平面裁切（深度不讀不寫，只為通過裁切）
}`;

const FRAG = /* glsl */ `
uniform vec3 uSunDir, uSunCol, uESky;
uniform samplerCube uSkyCube;
uniform float uHazeLength, uHazeH;
varying vec3 vW, vN;
${DUST_GLSL}
float hash12(vec2 p) { vec3 a = fract(vec3(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
vec3 hazeDir(vec3 v) { v = normalize(v); v.y = max(v.y, 0.03); return normalize(v); }
void main() {
  vec3 n = normalize(vN);
  float slope = 1.0 - n.y;
  // 加回曲率：取地形本身的高度。buildGeometry 下沉 (r² − re²) / 2R（re：該方位到地面平面邊緣的距離，內緣下沉 0），
  // re² = EDGE² · r² / max(|x|, |z|)²。只加 r² / 2R 的話邊緣（h 應為 0）多出 re² / 2R = 71~141 m，霾的光學厚度少 11~21%
  float r2 = dot(vW.xz, vW.xz), mx = max(abs(vW.x), abs(vW.z));
  float h = vW.y + r2 * (1.0 - ${(EDGE * EDGE).toFixed(1)} / (mx * mx)) / (2.0 * ${R_EARTH.toFixed(1)});
  // 反照率：黃土（田地、塬面）與灌木、林地；陡坡與高山較暗、偏綠灰
  float fields = vn(vW.xz / 1800.0) * 0.6 + vn(vW.xz / 450.0) * 0.4;
  vec3 loess = mix(vec3(0.30, 0.24, 0.16), vec3(0.24, 0.22, 0.13), fields);
  vec3 scrub = vec3(0.10, 0.11, 0.07);
  vec3 alb = mix(loess, scrub, clamp(slope * 4.0 + smoothstep(900.0, 2200.0, h) * 0.6, 0.0, 0.85));
  // 起伏的地形退成剪影：越高（越露出霾層）越暗，山體的明暗細節只留一點，層次由霾的濃淡分開
  alb *= mix(1.0, 0.35, smoothstep(60.0, 500.0, h));
  vec3 c = alb / 3.14159265 * (uSunCol * max(dot(n, uSunDir), 0.0) + uESky * (0.5 + 0.5 * n.y));
  vec3 v = vW - cameraPosition;
  float tau = length(v) / uHazeLength * exp(-max(h, 0.0) / uHazeH);
  c = mix(textureLod(uSkyCube, hazeDir(v), 0.0).rgb, c, exp(-tau));
  // 沙塵（與方陣同一個霧）：高度取地形本身（扣掉曲率下沉），地平線附近的遠景整片融進霧裡
  c = dustApply(c, cameraPosition, vec3(vW.x, h, vW.z));
  gl_FragColor = vec4(c, 1.0);
}`;

export function createHorizon({ sunDir, sunColor, sunLight, eSky }) {
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false,
    uniforms: {
      uSunDir: { value: sunDir }, uSunCol: { value: new THREE.Vector3(...sunColor).multiplyScalar(sunLight) },
      uESky: { value: new THREE.Vector3(...eSky) }, uSkyCube: shared.skyCube, uHazeLength: shared.hazeLength,
      uHazeH: { value: HAZE_H }, ...dustUniforms,
    },
  });
  const mesh = new THREE.Mesh(buildGeometry(), mat);
  mesh.name = 'Horizon';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;   // 穹頂（−2）之後、其他物件之前
  return mesh;
}
