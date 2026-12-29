// 天空：三顆太陽各自查 Blender 多重散射天空 LUT（blender/export_sky_lut.py）後疊加，
// 再加星空（只在鏡頭直視時）與夜間氣輝。與 build_world() 的組成一致：
//   sky = Σ_i LUT(view, sun_i) · mix(1, sunColor_i, 0.6) · SKY_GAIN · min(flux_i, 60)
//       + airglow · NIGHT_GLOW · night（鏡頭直視時 ×0.4）+ (stars + 銀河) · 8 · night，再疊近地沙塵層（setLook）
import * as THREE from 'three';

const SKY_GLSL = /* glsl */ `
precision highp sampler3D;
uniform sampler3D uLut;
uniform vec3 uSunDir[3];
uniform vec3 uSunTint[3];
uniform float uSunGain[3];
uniform float uGlow;
uniform float uStars;
uniform mat3 uStarRot;       // 地平座標 → 慣性座標（星空固定在慣性座標，隨行星自轉轉動）
uniform float uCamView;      // 1 = 鏡頭直視（加星空、氣輝 ×0.4）；0 = 照明用 cube map
uniform float uNElev, uEMin, uPow;
varying vec3 vDir;
const float PI = 3.14159265;

vec3 skyOne(vec3 d, vec3 s) {
  float es = max(asin(clamp(s.y, -1.0, 1.0)), uEMin);
  float ev = asin(clamp(d.y, -1.0, 1.0));
  vec2 dh = d.xz, sh = s.xz;
  float daz = (dot(dh, dh) < 1e-8 || dot(sh, sh) < 1e-8) ? 0.0 : acos(clamp(dot(normalize(dh), normalize(sh)), -1.0, 1.0));
  float kf = (uNElev - 1.0) * pow(clamp((es - uEMin) / (PI * 0.5 - uEMin), 0.0, 1.0), 1.0 / uPow);
  return texture(uLut, vec3(0.5 + daz / (2.0 * PI), ev / PI + 0.5, (kf + 0.5) / uNElev)).rgb;
}
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) { return vec3(hash13(p), hash13(p + 19.19), hash13(p + 47.7)); }
// 星星：把天球附近的 3D 格點投影到視線上，以「像素」為單位畫成固定大小的點（半徑 ~0.8 px，不隨解析度或鏡頭變成光斑，
// 也不會小於一個像素而閃爍）。亮度分布 N(>F) ∝ F^-1.5（均勻分布的恆星），色溫由紅到藍隨機
vec3 stars(vec3 d) {
  vec3 x = d * 140.0, n = floor(x), acc = vec3(0.0);
  float px = max(length(fwidth(d)) * 0.7, 1e-5);
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 g = n + vec3(i, j, k); float h = hash13(g + 101.0);
    if (h < 0.965) continue;
    vec3 q = g + hash33(g);
    if (abs(length(q) - 140.0) > 0.5) continue;
    float r = length(normalize(q) - d) / px;
    float F = min(pow((h - 0.965) / 0.035 + 1e-4, -0.667), 18.0), t = hash13(g + 7.0);
    acc += F * exp(-r * r * 1.6) * mix(vec3(1.0, 0.72, 0.5), vec3(0.65, 0.8, 1.0), t);
  }
  return acc;
}
float vn(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fb(vec3 p) { return 0.5 * vn(p) + 0.25 * vn(p * 2.1 + 5.0) + 0.125 * vn(p * 4.3 + 9.0) + 0.0625 * vn(p * 8.7 + 3.0); }
// 銀河：斜跨天空的亮帶，中央有塵埃暗帶
vec3 galaxy(vec3 d) {
  float s = dot(d, normalize(vec3(0.55, 0.45, -0.7))), n = fb(d * 5.0);
  float band = exp(-pow((s + (n - 0.47) * 0.16) / 0.17, 2.0));
  float lane = smoothstep(0.42, 0.62, fb(d * 9.0 + 20.0)) * exp(-pow(s / 0.07, 2.0));
  return mix(vec3(0.55, 0.65, 0.95), vec3(0.95, 0.88, 0.82), band * band) * band * (0.35 + 1.3 * n) * (1.0 - 0.45 * lane);
}
uniform vec4 uDust;        // 近地沙塵：x = 地面消光係數（1/m）、y = 標高（m）、z = 鏡頭高度、w = 染色比例
uniform vec3 uDustTint;
uniform float uKnee;       // 曝光後亮度 1 對應的場景亮度（1 / 曝光）
uniform float uHaze[3];    // 懸浮微粒主導天空的程度 0~1（見 setLook）
uniform float uSunAng[3];  // 視半徑（rad）
uniform vec3 uHazeCol[3];  // 微粒散射光的顏色（亮度 1）
// 太陽很近時的天空：LUT 是點狀太陽、乾淨大氣（Rayleigh 主導，偏藍）。揚塵的 Mie 散射幾乎與波長無關，天空改成陽光本身的
// 顏色（白～淡黃）且更亮；前向散射的日暈由圓盤邊緣算起，寬度隨視半徑變大。遠離太陽的一側微粒散射較弱，留一點藍
vec3 hazy(vec3 c, vec3 d, int i) {
  float th = acos(clamp(dot(d, uSunDir[i]), -1.0, 1.0)), a = uSunAng[i];
  // 貼近地平線時直射光穿過長氣柱被消光，日暈由圓盤露出開始、到仰角 20° 才全亮（自轉每幀 2~5°，太窄會在日出時跳亮）
  float up = smoothstep(-a, 0.35, asin(clamp(uSunDir[i].y, -1.0, 1.0)));
  float au = 10.0 * uSunGain[i] * up * exp(-max(th - a, 0.0) / (2.5 * a + 0.14))   // 10：LUT 在太陽旁的亮度量級（每單位 gain）
    * smoothstep(-0.08, 0.02, d.y);   // 地平線以下是地面反光，日暈不可漏進照明 cube map 的下半球
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return mix(c, uHazeCol[i] * (y * (1.0 + 0.4 * up) + au), uHaze[i] * (1.0 - 0.35 * smoothstep(0.9, 2.4, th)));
}
vec3 skyAll(vec3 d) {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    vec3 s = skyOne(d, uSunDir[i]) * uSunTint[i] * uSunGain[i];
    c += uHaze[i] > 0.0 ? hazy(s, d, i) : s;
  }
  // 太陽周圍的散射光在曝光後遠超過白：對數壓縮（保色相），讓巨日的圓盤從光暈裡分得出來
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722)) / uKnee;
  if (l > 0.5) c *= (0.5 + 0.22 * log(1.0 + (l - 0.5) / 0.22)) / l;
  return c;
}
void main() {
  vec3 d = normalize(vDir);
  vec3 c = skyAll(d) + vec3(0.32, 0.42, 0.75) * uGlow * (1.0 - 0.6 * uCamView);
  if (uCamView > 0.5 && uStars > 0.0) c += (stars(uStarRot * d) * 0.0018 + galaxy(uStarRot * d) * 0.0011 * smoothstep(0.04, 0.45, d.y)) * uStars;
  // 沙塵層：往地平線光程變長，天空逐漸變成沙塵色；材質的空氣透視取 y = 0 的同一個顏色，地面與天空在地平線融合。
  // 照明用 cube map 的地平線以下維持 LUT 原值（地面反光，不改變照明）
  if (uCamView > 0.5 || d.y > -0.08) {
    float tau = uDust.x * uDust.y * exp(-uDust.z / uDust.y) / max(d.y, 1e-3) * exp(-8.0 * max(d.y, 0.0));   // 高仰角不混入地平線色（地平線亮很多，少量混入就成直條）
    vec3 h = skyAll(normalize(vec3(d.x, 0.04, d.z))) + vec3(0.32, 0.42, 0.75) * uGlow * 0.6;
    h = mix(h, dot(h, vec3(0.2126, 0.7152, 0.0722)) * uDustTint, uDust.w);
    c = mix(h, c, exp(-tau));
  }
  gl_FragColor = vec4(c, 1.0);
}`;

// 太陽本體：周邊減光（邊緣較暗、較紅）、米粒組織與黑子；畫在最遠處，被地形遮擋。亮度以曝光後的白為單位（uLevel），
// 小太陽維持刺眼的亮點，巨日壓低到看得見表面。低仰角的消光使它變暗、變紅
const SUN_VERT = `
varying vec3 vN; varying vec3 vP; varying vec3 vW;
void main() { vP = position; vN = normalize(mat3(modelMatrix) * position); vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz - cameraPosition;
  vec4 p = projectionMatrix * viewMatrix * w; gl_Position = p.xyww; }`;
const SUN_FRAG = `
uniform vec3 uCol; uniform float uLevel, uBig, uT, uDustTau;
uniform vec4 uOcc[2];   // 較近的太陽：xyz = 方向、w = cos(視半徑)，沒有時 w = 2
varying vec3 vN; varying vec3 vP; varying vec3 vW;
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z); }
void main() {
  vec3 v = normalize(vW);
  // 日食：小太陽是加色混合，蓋不住後面的太陽，故由被遮的一方自己挖掉
  if (dot(v, uOcc[0].xyz) > uOcc[0].w || dot(v, uOcc[1].xyz) > uOcc[1].w) discard;
  float mu = clamp(-dot(normalize(vN), v), 0.0, 1.0);
  vec3 limb = mix(vec3(1.0), pow(vec3(max(mu, 0.02)), vec3(0.25, 0.45, 0.75)), uBig);
  float gran = vn(vP * 26.0 + uT * 0.4) * 0.6 + vn(vP * 60.0 - uT * 0.6) * 0.4, cell = vn(vP * 7.0 + 3.0) * 0.6 + vn(vP * 15.0) * 0.4;
  float surf = mix(1.0, (0.72 + 0.56 * gran) * mix(1.0, 0.45, smoothstep(0.72, 0.86, cell)) * (0.85 + 0.3 * cell), uBig);
  vec3 ext = exp(-vec3(0.35, 0.8, 1.7) * uDustTau / max(v.y + 0.06, 0.03));
  // 巨日蓋掉背後的天空（alpha = uBig，預乘），小太陽維持加色
  gl_FragColor = vec4(mix(uCol, pow(uCol, vec3(1.5)), uBig) * uLevel * limb * surf * ext, uBig);
}`;

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;   // 永遠在最遠處
}`;

async function loadLut() {
  const [meta, buf] = await Promise.all([
    fetch('common/sky_lut.json').then((r) => r.json()),
    fetch('common/sky_lut.bin').then((r) => r.arrayBuffer()),
  ]);
  const { n_elev: N, width: W, height: H } = meta;
  const rgb = new Uint16Array(buf);
  const rgba = new Uint16Array(N * W * H * 4);
  const one = THREE.DataUtils.toHalfFloat(1);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    rgba[j] = rgb[i]; rgba[j + 1] = rgb[i + 1]; rgba[j + 2] = rgb[i + 2]; rgba[j + 3] = one;
  }
  const t = new THREE.Data3DTexture(rgba, W, H, N);
  t.type = THREE.HalfFloatType;
  t.format = THREE.RGBAFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return { tex: t, meta };
}

// 太陽本體的擺放距離：地形是半寬 6.7 km 的方形，自由視角站在一角看對角最遠 19.0 km，球面最近點須在此之外；
// 三顆依真實遠近（視半徑大者近）分層。深度寫在最遠處，不受 camera.far 限制
const SUN_DISTANCES = [24000, 36000, 48000];

// 飛星：太陽遠到看不見外層氣體時，只剩一個亮核（原著設定）。距離（模擬單位）由 FLY_NEAR 到 FLY_FAR 之間，畫出的視半徑
// 由真實值平滑縮到 CORE（1080p、14 mm 鏡頭下直徑約 3 px）；照度、溫度與天空仍用真實值
const R_SUN = 0.02, FLY_NEAR = 1.0, FLY_FAR = 1.6;   // R_SUN 同 sim/sky.py；FLY_NEAR 同 simulate.py 的 R_FAR
const CORE = THREE.MathUtils.degToRad(0.09);
const flying = (ang) => THREE.MathUtils.smoothstep(R_SUN / Math.sin(ang), FLY_NEAR, FLY_FAR);
export function drawnRadius(ang) {
  return ang * Math.pow(CORE / ang, flying(ang));   // 對數內插：每段距離縮小的比例均勻
}

// 地平座標（three.js：東 = +X、天頂 = +Y、北 = -Z）→ 慣性座標，與 sim/sky.py 的觀測者座標系相同
export function starMatrix({ omega, lat }, t, out) {
  const c = Math.cos(omega * t), s = Math.sin(omega * t), cl = Math.cos(lat), sl = Math.sin(lat);
  return out.set(-s, c * cl, c * sl, c, s * cl, s * sl, 0, sl, -cl);
}

// 懸浮微粒主導天空的程度（0 = 現在的藍天、1 = 白濛）。照度（恆紀元 ≈ 1，∝ 視半徑²）1.3 倍開始、5 倍（視直徑 ~12°）飽和；
// 地表酷熱（與沙塵的 hot 同區間附近）時熱對流揚塵，最多 0.6。兩者都是逐幀連續的模擬量，不看鏡頭或紀元名稱
function hazeAmount(flux, temp) {
  const big = THREE.MathUtils.smoothstep(flux, 1.3, 5), hot = 0.6 * THREE.MathUtils.smoothstep(temp, 0.25, 0.65);
  return 1 - (1 - big) * (1 - hot);
}
// 第 i 顆太陽實際照亮揚塵的程度：太陽露出地平線才照得到（仰角 -視半徑 → 6° 漸增），夜裡為 0。
// 不用 timeline 的 energy：它在 -1.5°~2° 之間由 0 到滿，太陽每幀升 2~5° 時會單幀跳變
export function sunHaze(state, i, temp) {
  const lit = THREE.MathUtils.smoothstep(Math.asin(THREE.MathUtils.clamp(state.sunDir[i].y, -1, 1)), -state.ang[i], 0.1);
  return hazeAmount(state.flux[i], temp) * lit * (1 - state.night);
}

export class Sky {
  static async create(meta) {
    const s = new Sky();
    await s.init(meta);
    return s;
  }

  async init(meta) {
    this.meta = meta;
    const lut = await loadLut();
    const mk = (camView) => new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: SKY_GLSL, side: THREE.BackSide, depthWrite: false,
      uniforms: {
        uLut: { value: lut.tex }, uSunDir: { value: [0, 1, 2].map(() => new THREE.Vector3(0, 1, 0)) },
        uSunTint: { value: meta.sun_colors.map((c) => new THREE.Vector3(...c.map((x) => 0.4 + 0.6 * x))) },
        uSunGain: { value: [0, 0, 0] }, uGlow: { value: 0 }, uStars: { value: 0 }, uStarRot: { value: new THREE.Matrix3() }, uCamView: { value: camView },
        uNElev: { value: lut.meta.n_elev }, uEMin: { value: lut.meta.e_min }, uPow: { value: lut.meta.power },
        uDust: { value: new THREE.Vector4(0, 80, 0, 0) }, uDustTint: { value: new THREE.Vector3(1, 1, 1) }, uKnee: { value: 1 },
        uHaze: { value: [0, 0, 0] }, uSunAng: { value: [0, 0, 0] }, uHazeCol: { value: [0, 1, 2].map(() => new THREE.Vector3(1, 1, 1)) },
      },
    });
    this.domeMat = mk(1);
    this.cubeMat = mk(0);
    this.cubeMat.uniforms = { ...this.domeMat.uniforms, uCamView: { value: 0 } };  // 共用太陽狀態
    const geo = new THREE.SphereGeometry(1, 48, 24);
    this.dome = new THREE.Mesh(geo, this.domeMat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -1;
    // 照明／空氣透視用的低解析度 cube map（天空平滑、不含星點）
    this.cubeScene = new THREE.Scene();
    this.cubeScene.add(new THREE.Mesh(geo, this.cubeMat));
    this.cubeRT = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cubeCam = new THREE.CubeCamera(0.1, 10, this.cubeRT);
    // 太陽本體：深度寫在最遠處（SUN_VERT），被地形遮擋；亮度見 setLook
    this.suns = meta.sun_colors.map((c) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32),
        new THREE.ShaderMaterial({ vertexShader: SUN_VERT, fragmentShader: SUN_FRAG, transparent: true, blending: THREE.CustomBlending,
          blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
          depthWrite: false, uniforms: { uCol: { value: new THREE.Vector3(...c) }, uLevel: { value: 40 }, uBig: { value: 0 }, uT: { value: 0 },
            uDustTau: { value: 0 }, uOcc: { value: [new THREE.Vector4(0, 0, 0, 2), new THREE.Vector4(0, 0, 0, 2)] } } }));
      m.frustumCulled = false;
      return m;
    });
  }

  addTo(scene) {
    scene.add(this.dome, ...this.suns);
  }

  // 換掉三顆太陽的顏色（線性 RGB）；null = 場景資料的顏色
  setSunColors(colors) {
    (colors ?? this.meta.sun_colors).forEach((c, i) => {
      this.domeMat.uniforms.uSunTint.value[i].set(...c.map((x) => 0.4 + 0.6 * x));
      this.suns[i].material.uniforms.uCol.value.set(...c);
    });
  }

  update(state, camera) {
    const u = this.domeMat.uniforms;
    starMatrix(this.meta.spin, state.t, u.uStarRot.value);
    for (let i = 0; i < 3; i++) {
      u.uSunDir.value[i].copy(state.sunDir[i]);
      u.uSunGain.value[i] = this.meta.sky_gain * Math.min(state.flux[i], 60);
      const nearer = [0, 1, 2].filter((k) => state.ang[k] > state.ang[i] || (state.ang[k] === state.ang[i] && k < i));
      const D = SUN_DISTANCES[nearer.length], r = D * Math.sin(drawnRadius(state.ang[i]));   // 球的視半徑 = asin(r / D)
      this.suns[i].material.uniforms.uOcc.value.forEach((v, j) => {
        const k = nearer[j];
        if (k === undefined) v.set(0, 0, 0, 2); else v.set(...state.sunDir[k], Math.cos(drawnRadius(state.ang[k])));
      });
      this.suns[i].position.copy(state.sunDir[i]).multiplyScalar(D).add(camera.position);
      this.suns[i].scale.setScalar(r);
    }
    u.uGlow.value = this.meta.night_glow * state.night;
    // 平方：晨昏時天空還亮，星星與銀河不該明顯。再依地平線上太陽的總照度（恆紀元 = 1）淡出：
    // 飛星期照度 0.03 以下幾乎全亮，0.12 以上看不見
    const lit = (state.energy[0] + state.energy[1] + state.energy[2]) / this.meta.sun_light_gain;
    u.uStars.value = 8 * state.night * state.night * (1 - THREE.MathUtils.smoothstep(lit, 0.02, 0.12));
    this.dome.position.copy(camera.position);
    this.dome.scale.setScalar(camera.far * 0.9);
  }

  // 外觀（曝光決定後、renderCube 之前呼叫）：exposure = 色調映射的曝光、time = 秒、dust = { sigma, height, mix, tint, haze }（haze：hazeAmount 的倍率）
  setLook(state, camera, exposure, time, dust) {
    const u = this.domeMat.uniforms;
    u.uKnee.value = 1 / exposure;
    u.uDust.value.set(dust.sigma, dust.height, Math.max(camera.position.y, 0), dust.mix);
    u.uDustTint.value.copy(dust.tint);
    for (let i = 0; i < 3; i++) {
      u.uHaze.value[i] = dust.haze * sunHaze(state, i, state.temp);
      u.uSunAng.value[i] = state.ang[i];
      // 陽光色 × 沙塵的淡黃反照率 × 低仰角長氣柱的消光（氣柱長度為天頂的倍數，Kasten-Young 在地平線約 38，圓盤與多重散射使有效值小得多，取上限 10）
      const el = Math.max(state.sunDir[i].y, 0), air = Math.min(1 / (el + 0.06), 10) - 1, t = u.uSunTint.value[i], h = u.uHazeCol.value[i];
      h.set(t.x * 1.1, t.y * Math.exp(-0.05 * air), t.z * 0.92 * Math.exp(-0.14 * air));
      h.divideScalar(0.2126 * h.x + 0.7152 * h.y + 0.0722 * h.z);
      const m = this.suns[i].material.uniforms;
      // 視半徑 1.5°~4.5° 之間由亮點過渡到看得見表面的巨日
      const big = THREE.MathUtils.smoothstep(THREE.MathUtils.radToDeg(state.ang[i]), 1.5, 4.5);
      m.uBig.value = big;
      // 飛星縮成幾個像素，亮度提高才不會被暗角與消光壓成普通星點
      m.uLevel.value = THREE.MathUtils.lerp(THREE.MathUtils.lerp(30, 120, flying(state.ang[i])), 6, big) / exposure;
      m.uT.value = time;
      m.uDustTau.value = dust.sigma * dust.height * 1.5;
    }
  }

  renderCube(renderer) {
    this.cubeCam.update(renderer, this.cubeScene);
    return this.cubeRT.texture;
  }
}
