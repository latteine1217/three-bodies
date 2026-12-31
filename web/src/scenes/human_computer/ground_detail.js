// 近處地面的立體細節：鏡頭周圍的草叢、碎石與土塊（instanced；位置、大小、顏色全在 vertex shader 依世界座標決定）。
// 每一層是以鏡頭為中心、G × G 個槽位的格網（槽位間距 SP）：槽位對到的世界格子 = 鏡頭所在格子 + 槽位偏移，
// 格子的雜湊決定有沒有東西、種類、抖動、方向與大小。同一位置每次都長得一樣（錄影可重現），鏡頭移動時也不會滑動。
// 分布依 groundZone（army.js 的 GROUND，與地面的 groundSurf 共用）：草叢只長在地面畫成草的地方，方陣內只有零星的
// 碎石土塊、總線主幹多翻起的土塊、道路多碎石；士兵腳下不放。離鏡頭 R 的 70%~100% 間縮小消失；鏡頭高過 R 時整層不畫。
import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, instanceIndex, normalGeometry, positionGeometry, uniform, varying, vec4 } from 'three/tsl';
import { HcMaterial, toView } from './materials_gpu.js';
import { chunk, entry, priv } from './wgsl_util.js';

// 每層：SP 槽位間距（m）、G 每邊槽位數（半徑 R = G·SP/2）
const LAYERS = {
  tufts: { SP: 0.4, G: 120 },    // R = 24 m（再遠草葉不到一個像素寬，會閃）
  stones: { SP: 0.26, G: 96 },   // R ≈ 12.5 m
};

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

// 每層的 WGSL：由 groundZone 的結果 z（x 草、y 道路、z 地面種類）與雜湊 h 決定這一格有沒有東西、大小與顏色。
// 回傳 scale（0 = 沒有）；p、col 為輸出
const PLACE = {
  tufts: /* wgsl */ `
fn place(z: vec3f, h: vec4f, p: ptr<function, vec3f>, col: ptr<function, vec3f>, aT: f32) -> f32 {
  // 方陣外：草的覆蓋率越高越密，處處有零星幾叢；方陣內只有通道邊偶有一叢
  let prob = select(select(0.0, 0.02, z.z == 2.0), 0.08 + 0.9 * z.x, z.z == 0.0);
  if (h.z >= prob) { return 0.0; }
  let s = mix(0.12, 0.38, h.w * h.w) * select(0.6, mix(0.7, 1.0, z.x), z.z == 0.0);
  // 葉尖隨風擺動（依場景時間，錄影可重現）
  let w = (0.04 + 0.03 * sin(render.uTime * 2.1 + h.x * 31.0)) * aT * aT / s;
  *p += vec3f(0.8, 0.0, 0.6) * w;
  *col = mix(C_STRAW * 1.6, C_OLIVE * 1.7, smoothstep(0.6, 0.95, h.y)) * mix(0.8, 1.15, fract(h.w * 7.3));
  *col *= mix(0.55, 1.1, aT);   // 根部被葉片遮住
  return s;
}`,
  stones: /* wgsl */ `
fn place(z: vec3f, h: vec4f, p: ptr<function, vec3f>, col: ptr<function, vec3f>, aT: f32) -> f32 {
  let prob = select(select(select(0.08, 0.12, z.z == 2.0), 0.4, z.z == 3.0), 0.08 + 0.2 * z.y, z.z == 0.0);
  if (h.z >= prob) { return 0.0; }
  // 土塊（主幹上馬蹄翻起的、平原上的）或碎石（道路多碎石）
  let clod = h.y < select(select(0.5, 0.2, z.y > 0.5), 0.85, z.z == 3.0);
  let h3 = h.w * h.w * h.w;
  let s = select(mix(0.015, 0.06, h3), mix(0.025, 0.09, h3), clod);
  *p *= select(vec3f(1.0, 0.6, 0.75), vec3f(1.0, 0.55, 0.85), clod);
  p.y -= 0.25;   // 一部分埋在土裡
  let r = fract(h.x * 13.1);
  *col = select(mix(vec3f(0.16, 0.145, 0.13), vec3f(0.34, 0.31, 0.27), r), mix(C_TAN, C_LOESS, r) * 0.85, clod);
  return s;
}`,
};

// army：createArmy 的結果（groundLib：ARMY 與 GROUND 的 WGSL 及其 uniform）
export function createGroundDetail({ army }) {
  const group = new THREE.Group();
  const layers = Object.entries(LAYERS).map(([key, { SP, G }]) => {
    const base = key === 'tufts' ? tuftGeometry() : stoneGeometry();
    const geo = new THREE.InstancedBufferGeometry();
    for (const [k, v] of Object.entries(base.attributes)) geo.setAttribute(k, v);
    geo.instanceCount = G * G;
    const R = (G * SP) / 2;
    const uOrigin = uniform(new THREE.Vector2());   // 槽位 (0, 0) 對到的世界格子（整數；格子 = 世界 xz / SP）
    // 第 inst 個槽位的一個頂點 → 世界座標（沒有東西時整個實例縮到地底一點，退化三角形不會被畫出）
    const vs = entry(/* wgsl */ `fn detailWorld(pos: vec3f, nrm: vec3f, aT: f32, inst: u32, origin: vec2f, cam: vec3f) -> vec3f {
  let id = i32(inst);
  let cell = vec2i(origin) + vec2i(id % ${G}, id / ${G});
  let h = vec4f(hashc(cell, 1), hashc(cell, 2), hashc(cell, 3), hashc(cell, 4));
  let xz = (vec2f(cell) + 0.1 + 0.8 * h.xy) * ${SP.toFixed(3)};
  let none = vec3f(0.0, -1.0e4, 0.0);
  dNrm = nrm; dCol = vec3f(0.0);
  let fade = 1.0 - smoothstep(${(0.7 * R).toFixed(2)}, ${R.toFixed(2)}, length(vec3f(xz.x, 0.0, xz.y) - cam));
  if (fade <= 0.0) { return none; }
  // 士兵腳下（有人的格子中心 0.4 m 內）不放
  let c = cellAt(vec3f(xz.x, 0.0, xz.y));
  if (abs(xz.x) < render.uHalf && abs(xz.y) < render.uHalf && occupied(c) && length(xz - cellCenter(c).xz) < 0.4) { return none; }
  var p = pos; var col: vec3f;
  let s = place(groundZone(xz), h, &p, &col, aT) * fade;
  if (s <= 1e-3) { return none; }
  dCol = col;
  let yaw = hashc(cell, 5) * 6.2832;
  let Ry = mat3x3f(cos(yaw), 0.0, -sin(yaw), 0.0, 1.0, 0.0, sin(yaw), 0.0, cos(yaw));
  dNrm = Ry * nrm;
  return Ry * p * s + vec3f(xz.x, 0.0, xz.y);
}`, [chunk('var<private> dNrm: vec3f; var<private> dCol: vec3f;' + PLACE[key], [army.groundLib, army.U.uTime])])({
      pos: positionGeometry, nrm: normalGeometry, aT: attribute('aT', 'float'), inst: instanceIndex, origin: uOrigin, cam: cameraPosition }).toVar();
    const mat = new HcMaterial({ roughness: 0.95, side: key === 'tufts' ? THREE.DoubleSide : THREE.FrontSide });
    mat.positionNode = vs;
    mat.colorNode = vec4(varying(priv(vs, 'dCol', 'vec3')), 1);
    mat.hcVertexN = priv(vs, 'dNrm', 'vec3');
    // 雙面的草葉：背面不翻轉法線（法線已朝上，翻轉後背面整片變黑）
    mat.normalNode = mat.hcGeoN = toView(varying(mat.hcVertexN));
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
