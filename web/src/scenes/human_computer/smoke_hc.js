// 主板上的煙（電視劇劇照 8、10、13）：幾處細長的煙縷，彎曲上升、越高越散，受斜光照亮，其餘地方是清的；主板格局不可被蓋住。
// 每一縷是一張繞自身軸轉向鏡頭的四邊形（軸朝上並順風傾斜），濃淡在著色器裡以雜訊隨煙上升的座標算出。
// 只依場景時間（dustUniforms.uDustOff = 風速 × t），錄影可重現；與沙塵同一個開關（uDustSigma = 0 時不畫）。
import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, cross, length, max, positionGeometry, varying, vec3, vec4 } from 'three/tsl';
import { chunk, entry } from './wgsl_util.js';
import { DUST, DUST_WGSL, dustUniforms } from './sky_hc.js';

const WIND = new THREE.Vector2(...DUST.wind).normalize();
// 煙源 [x, z, 煙縷數, 濃度]（m）：每處一兩縷，處與處之間留白；鼓樓（原點）附近與台前教學區沒有煙；
// 顯示陣列（最南兩列部件）只在邊上放淡的，圖樣要讀得出來
const SITES = [
  [-330, -260, 2, 1.0], [380, -420, 2, 1.0], [-820, 260, 1, 0.9], [620, 460, 1, 0.9], [-1250, -900, 2, 1.0], [1300, -1150, 2, 1.0],
  [-380, -1500, 2, 1.0], [1750, 500, 1, 0.9], [-2050, 700, 2, 0.9], [420, 1500, 1, 0.8], [-900, 1550, 1, 0.8], [-420, 2420, 1, 0.5], [330, 2330, 1, 0.5],
];
const rand = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

const SMOKE = entry(/* wgsl */ `fn smokeMain(vW: vec3f, vR: vec3f, vP: vec2f, vI: vec3f, vSide: f32, cam: vec3f) -> vec4f {
  let t = render.uDustOff.x * ${(1 / DUST.wind[0]).toFixed(3)}; let v = clamp(vP.y, 0.0, 1.0); let seed = vI.x;
  let qy = v * vI.z - t * 0.07 + seed;   // 沿軸的座標（每半寬一格），隨煙上升（約 5 m/s）
  // 一縷：根部窄、往上漸寬漸散；中心線以兩個尺度擺動，越高擺得越開
  let x = vP.x + ((smokeNoise(vec2f(qy * 1.1, seed)) - 0.5) * 1.05 + (smokeNoise(vec2f(qy * 2.9, seed + 4.0)) - 0.5) * 0.36) * smoothstep(0.0, 0.45, v);
  let w = mix(0.045, 0.24, v);
  // 沿軸拉長的細絲（山脊雜訊），不是一團一團的塊
  let p = vec2f(x * 6.0 + seed, qy * 1.9) + (vec2f(smokeNoise(vec2f(x * 3.0, qy * 2.6)), smokeNoise(vec2f(x * 3.0 + 8.0, qy * 2.6))) - 0.5) * 1.5;
  let f1 = 1.0 - abs(2.0 * smokeNoise(p) - 1.0); let f2 = 1.0 - abs(2.0 * smokeNoise(p * vec2f(2.2, 1.7) + 7.3) - 1.0);
  let n = 0.6 * f1 * f1 + 0.4 * f2 * f2;
  let body = exp(-x * x / (w * w)); let ends = smoothstep(0.0, 0.05, v) * (1.0 - smoothstep(0.15, 1.0, v));
  let edge = (1.0 - smoothstep(0.45, 1.0, abs(vP.x))) * smoothstep(0.0, 10.0, vW.y);   // 四邊形的邊、與地面的交線都不可看見
  let dist = length(vW - cam);
  // 最濃處也透出一半以上的主板；離鏡頭越遠越淡（與空氣透視、沙塵一起退進霾裡）
  var a = 0.95 * body * mix(0.12, 1.0, n) * ends * edge * vI.y * smoothstep(0.15, 0.5, vSide) * smoothstep(60.0, 200.0, dist) * exp(-dist / 3000.0);
  a *= min(render.uDustSigma * ${(1 / DUST.sigma).toFixed(1)}, 1.0);
  a = min(a, 0.45);
  if (a < 0.003) { discard; }
  // 受光：朝太陽的一側與較薄處亮、背光側暗；薄煙的前向散射以沙塵的相位函數近似
  let rd = (vW - cam) / dist;
  let side = clamp(0.5 + 0.9 * x * dot(vR, render.uDustSunDir) + 0.7 * (n - 0.5), 0.0, 1.0);
  let c = render.uDustCol * vec3f(0.96, 1.05, 1.25) * (render.uDustAmb * 0.9 + render.uDustSun * (0.5 + 0.5 * dustPhase(dot(rd, render.uDustSunDir))) * mix(0.4, 3.4, side));
  return vec4f(dustApply(c, cam, vW), a);
}`, [DUST_WGSL, chunk(/* wgsl */ `
fn smokeNoise(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(dustHash(i), dustHash(i + vec2f(1, 0)), u.x), mix(dustHash(i + vec2f(0, 1)), dustHash(i + vec2f(1, 1)), u.x), u.y);
}
`)]);

export function createSmoke() {
  const base = [], dat = [], axis = [];
  let k = 0;
  for (const [x, z, n, den] of SITES) for (let i = 0; i < n; i++, k++) {
    const r = (j) => rand(k * 7 + j), lean = 0.30 + 0.35 * r(6);
    base.push(x + (r(3) - 0.5) * 200, 0, z + (r(4) - 0.5) * 200, 170 + 130 * r(1));
    const a = new THREE.Vector3(WIND.x * lean, 1, WIND.y * lean).normalize();
    axis.push(a.x, a.y, a.z, 62 + 26 * r(2));
    dat.push(k * 13.7, den);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(new Float32Array(base), 4));   // 底部 xyz、長度
  geo.setAttribute('iAxis', new THREE.InstancedBufferAttribute(new Float32Array(axis), 4));   // 軸向、半寬
  geo.setAttribute('iDat', new THREE.InstancedBufferAttribute(new Float32Array(dat), 2));     // 亂數、濃度
  geo.instanceCount = k;
  const mat = new THREE.NodeMaterial();
  mat.transparent = true; mat.depthWrite = false; mat.side = THREE.DoubleSide; mat.fog = false;
  const iBase = attribute('iBase', 'vec4'), iAxis = attribute('iAxis', 'vec4'), iDat = attribute('iDat', 'vec2');
  const toCam = iBase.xyz.add(iAxis.xyz.mul(iBase.w).mul(0.5)).sub(cameraPosition).normalize();
  const r0 = cross(iAxis.xyz, toCam), side = length(r0), right = r0.div(max(side, 1e-3)).toVar();
  const world = iBase.xyz.add(iAxis.xyz.mul(iBase.w).mul(positionGeometry.y)).add(right.mul(iAxis.w).mul(positionGeometry.x)).toVar();
  mat.vertexNode = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(world, 1));
  mat.fragmentNode = SMOKE({ vW: varying(world), vR: varying(right), vP: varying(positionGeometry.xy),
    vI: varying(vec3(iDat, iBase.w.div(iAxis.w))), vSide: varying(side), cam: cameraPosition });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'Smoke';
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;   // 不透明物件與騎兵的揚塵之後
  return { mesh, update() { mesh.visible = dustUniforms.uDustSigma.value > 0; } };
}
