// 近處地面的立體細節：鏡頭周圍的草叢、碎石與土塊（instanced；位置、大小、顏色全在 vertex shader 依世界座標決定）。
// 每一層是以鏡頭為中心、G × G 個槽位的格網（槽位間距 SP）：槽位對到的世界格子 = 鏡頭所在格子 + 槽位偏移，
// 格子的雜湊決定有沒有東西、種類、抖動、方向與大小。同一位置每次都長得一樣（錄影可重現），鏡頭移動時也不會滑動。
// 分布依 groundZone（army.js 的 GROUND，與地面的 groundSurf 共用）：草叢只長在地面畫成草的地方，方陣內只有零星的
// 碎石土塊、總線主幹多翻起的土塊、道路多碎石；士兵腳下不放。離鏡頭 R 的 70%~100% 間縮小消失；鏡頭高過 R 時整層不畫。
import * as THREE from 'three';
import { hook, NOISE } from '../../engine/shaderlib.js';
import { fixHaze } from './army.js';

// 每層：SP 槽位間距（m）、G 每邊槽位數（半徑 R = G·SP/2）
const LAYERS = {
  tufts: { SP: 0.4, G: 120 },    // R = 24 m（再遠草葉不到一個像素寬，會閃）
  stones: { SP: 0.26, G: 96 },   // R ≈ 12.5 m
};
// NOISE 裡雜湊與旋轉等函式（vertex shader 用）：它後半宣告的 varying 與 uniform 由 hook 另外處理，不可重複宣告
const NOISE_FN = NOISE.slice(0, NOISE.indexOf('uniform samplerCube'));

// 一叢草（高 1 的單位大小，實例再縮放）：BLADES 片三角形草葉，自根部向外傾斜。aT = 0（根）..1（葉尖），給顏色漸層與擺動
function tuftGeometry() {
  const BLADES = 14, pos = [], t = [];
  let seed = 7121;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let k = 0; k < BLADES; k++) {
    const a = (k / BLADES + 0.3 * rnd()) * Math.PI * 2, r = 0.22 * Math.sqrt(rnd());
    const lean = 0.2 + 0.6 * rnd(), h = 0.5 + 0.5 * rnd(), w = 0.035 + 0.03 * rnd();
    const bx = Math.cos(a) * r, bz = Math.sin(a) * r;
    const tx = Math.cos(a), tz = Math.sin(a);   // 葉面朝外傾斜的方向
    const sx = -tz * w, sz = tx * w;            // 葉片寬度方向（與傾斜方向垂直）
    pos.push(bx - sx, 0, bz - sz, bx + sx, 0, bz + sz, bx + tx * lean * h, h * Math.cos(lean), bz + tz * lean * h);
    t.push(0, 0, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // 法線一律朝上：細葉片的受光取平均接近地面，不會隨葉片方向整片忽明忽暗
  const nor = new Float32Array(pos.length);
  for (let i = 1; i < nor.length; i += 3) nor[i] = 1;
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(t, 1));
  return g;
}
// 一顆石頭／土塊：頂點隨機內縮的二十面體（半徑 1），每個實例再以不等比縮放與旋轉變形
function stoneGeometry() {
  const g = new THREE.IcosahedronGeometry(1, 0);   // 非索引：每個面各自三個頂點
  const p = g.attributes.position;
  const jitter = new Map();
  let seed = 3301;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;   // 共用頂點同一個內縮量（不裂開）
    if (!jitter.has(key)) jitter.set(key, 0.7 + 0.3 * rnd());
    const s = jitter.get(key);
    p.setXYZ(i, p.getX(i) * s, p.getY(i) * s, p.getZ(i) * s);
  }
  g.computeVertexNormals();
  g.setAttribute('aT', new THREE.Float32BufferAttribute(new Float32Array(p.count).fill(1), 1));
  return g;
}

// 每層的 GLSL：由 groundZone 的結果 z（x 草、y 道路、z 地面種類）與雜湊 h 決定這一格有沒有東西、大小與顏色。
// 回傳 scale（0 = 沒有）；n、col 為輸出
const PLACE = {
  tufts: /* glsl */ `
float place(vec3 z, vec4 h, inout vec3 p, inout vec3 n, out vec3 col, float aT) {
  // 方陣外：草的覆蓋率越高越密，處處有零星幾叢；方陣內只有通道邊偶有一叢
  float prob = z.z == 0.0 ? 0.08 + 0.9 * z.x : z.z == 2.0 ? 0.02 : 0.0;
  if (h.z >= prob) return 0.0;
  float s = mix(0.12, 0.38, h.w * h.w) * (z.z == 0.0 ? mix(0.7, 1.0, z.x) : 0.6);
  // 葉尖隨風擺動（依場景時間，錄影可重現）
  vec2 wd = vec2(0.8, 0.6);
  p.xz += wd * (0.04 + 0.03 * sin(uTime * 2.1 + h.x * 31.0)) * aT * aT / s;
  col = mix(C_STRAW * 1.6, C_OLIVE * 1.7, smoothstep(0.6, 0.95, h.y)) * mix(0.8, 1.15, fract(h.w * 7.3));
  col *= mix(0.55, 1.1, aT);   // 根部被葉片遮住
  return s;
}`,
  stones: /* glsl */ `
float place(vec3 z, vec4 h, inout vec3 p, inout vec3 n, out vec3 col, float aT) {
  float prob = z.z == 0.0 ? 0.08 + 0.2 * z.y : z.z == 3.0 ? 0.4 : z.z == 2.0 ? 0.12 : 0.08;
  if (h.z >= prob) return 0.0;
  // 土塊（主幹上馬蹄翻起的、平原上的）或碎石（道路多碎石）
  bool clod = z.z == 3.0 ? h.y < 0.85 : z.y > 0.5 ? h.y < 0.2 : h.y < 0.5;
  float s = clod ? mix(0.025, 0.09, h.w * h.w * h.w) : mix(0.015, 0.06, h.w * h.w * h.w);
  p *= clod ? vec3(1.0, 0.55, 0.85) : vec3(1.0, 0.6, 0.75);
  p.y -= 0.25;   // 一部分埋在土裡
  col = clod ? mix(C_TAN, C_LOESS, fract(h.x * 13.1)) * 0.85 : mix(vec3(0.16, 0.145, 0.13), vec3(0.34, 0.31, 0.27), fract(h.x * 13.1));
  return s;
}`,
};

// army：createArmy 的結果（共用 uniforms U 與 GLSL）
export function createGroundDetail({ army }) {
  const group = new THREE.Group();
  const layers = Object.entries(LAYERS).map(([key, { SP, G }]) => {
    const base = key === 'tufts' ? tuftGeometry() : stoneGeometry();
    const geo = new THREE.InstancedBufferGeometry();
    for (const [k, v] of Object.entries(base.attributes)) geo.setAttribute(k, v);
    geo.instanceCount = G * G;
    const R = (G * SP) / 2;
    const uOrigin = { value: new THREE.Vector2() };
    const mat = hook(new THREE.MeshStandardMaterial({ roughness: 0.95, side: key === 'tufts' ? THREE.DoubleSide : THREE.FrontSide }),
      null, (shader) => {
        Object.assign(shader.uniforms, army.U, { uOrigin });
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>
            ${NOISE_FN}${army.groundGlsl}
            uniform vec2 uOrigin;   // 槽位 (0, 0) 對到的世界格子（整數；格子 = 世界 xz / SP）
            attribute float aT;
            varying vec3 vCol;
            ${PLACE[key]}
            // 第 gl_InstanceID 個槽位的一個頂點 → 世界座標（沒有東西時整個實例縮到地底一點，退化三角形不會被畫出）
            vec3 detailWorld(inout vec3 n, out vec3 col) {
              ivec2 cell = ivec2(uOrigin) + ivec2(gl_InstanceID % ${G}, gl_InstanceID / ${G});
              vec4 h = vec4(hashc(cell, 1), hashc(cell, 2), hashc(cell, 3), hashc(cell, 4));
              vec2 xz = (vec2(cell) + 0.1 + 0.8 * h.xy) * ${SP.toFixed(3)};
              col = vec3(0.0);
              float fade = 1.0 - smoothstep(${(0.7 * R).toFixed(2)}, ${R.toFixed(2)}, length(vec3(xz.x, 0.0, xz.y) - cameraPosition));
              if (fade <= 0.0) return vec3(0.0, -1.0e4, 0.0);
              // 士兵腳下（有人的格子中心 0.4 m 內）不放
              ivec2 c = cellAt(vec3(xz.x, 0.0, xz.y));
              if (abs(xz.x) < uHalf && abs(xz.y) < uHalf && occupied(c) && length(xz - cellCenter(c).xz) < 0.4) return vec3(0.0, -1.0e4, 0.0);
              vec3 p = position;
              float s = place(groundZone(xz), h, p, n, col, aT) * fade;
              if (s <= 1e-3) return vec3(0.0, -1.0e4, 0.0);
              float yaw = hashc(cell, 5) * 6.2832;
              mat3 Ry = mat3(cos(yaw), 0.0, -sin(yaw), 0.0, 1.0, 0.0, sin(yaw), 0.0, cos(yaw));
              n = Ry * n;
              return Ry * p * s + vec3(xz.x, 0.0, xz.y);
            }`)
          .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
            vec3 gCol;
            vec3 gP = detailWorld(objectNormal, gCol);
            vCol = gCol;`)
          .replace('#include <begin_vertex>', 'vec3 transformed = gP;');
        shader.fragmentShader = shader.fragmentShader
          .replace('//__MAT_DECL__', 'varying vec3 vCol;')
          .replace('#include <color_fragment>', 'diffuseColor.rgb = vCol;')
          // 雙面的草葉：背面不翻轉法線（法線已朝上，翻轉後背面整片變黑）
          .replace('#include <normal_fragment_begin>', `float faceDirection = 1.0;
            vec3 normal = normalize(vNormal);
            vec3 nonPerturbedNormal = normal;`);
        fixHaze(shader);
      }, 'hc-detail-' + key);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.receiveShadow = true;
    mesh.name = 'GroundDetail-' + key;
    group.add(mesh);
    return { mesh, SP, G, R, uOrigin };
  });

  // 每幀：槽位格網跟著鏡頭（對齊槽位格線，故已放下的東西不會滑動）；鏡頭高過半徑時整層看不到，不畫
  function update(camera) {
    const p = camera.position;
    for (const L of layers) {
      L.mesh.visible = p.y < L.R;
      L.uOrigin.value.set(Math.floor(p.x / L.SP) - L.G / 2, Math.floor(p.z / L.SP) - L.G / 2);
    }
  }
  return { group, update };
}
