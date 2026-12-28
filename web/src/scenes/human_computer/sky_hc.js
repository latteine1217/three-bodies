// 人列計算機的天空：Poly Haven 照片天空（sunflowers_puresky，CC0）取代引擎的多重散射 LUT。
// 貼圖由 blender/scenes/human_computer/sky_hdri.py 產生：上半球等距柱狀投影，太陽在正中央一欄、仰角已重映射到場景的 22°，
// 像素 = sRGB(x / (1 + x))。這裡依太陽方位旋轉，畫天空穹頂、太陽圓盤，並由同一張照片產生兩個 64² cube map：
//   haze：空氣透視取色（shared.skyCube；地平線以下 = 地平線色）
//   env ：環境光（PMREM；地平線以下 = 地面反光，sky_photo.json 的 ground）
//
// 黃昏（電影感升級，2026-12-29）：太陽仰角 SUN.elev（照片仍是 22° 的午後天空）。仰角非線性重映射，讓照片的太陽落在
// 場景的太陽仰角（skyUV），再依仰角與太陽夾角調色（dusk：高處冷藍、地平線與太陽附近暖橘，整體壓暗）；三種模式共用，
// 空氣透視、環境光與鏡頭看到的天空一致。
// 沙塵（DUST）：所有材質（army.js fixHaze）、遠景（horizon.js）與天空共用同一個解析霧：
//   密度 σ(p) = σ0 · exp(−y / H) · 低頻雜訊（世界 xz、尺度 DUST.scale，0.4~1.6 倍，隨風緩慢平移）
//   光學深度沿視線解析積分（指數高度霧），雜訊取視線上三點的平均；
//   入射光 = 塵色 ×（天光 amb + 太陽 sun × Henyey-Greenstein 相位（g = 0.6，正規化成等向 = 1））：逆光方向較亮。
import * as THREE from 'three';

const DIR = 'scenes/human_computer/';

// 太陽（Blender 預覽 render_look.py 的 LOOK：仰角 10°、方位 215°（自北順時針，西南偏南）、≈ 3200 K）。
// 照度 3.4：低角度的大氣衰減（午後 meta.sun.light = 4.0；Blender 用 3.2，網頁無體積散射補光，略高）
export const SUN = { elev: 10, azim: 215, color: [1.0, 0.66, 0.40], light: 3.4 };
export function sunDirection() {
  const e = THREE.MathUtils.degToRad(SUN.elev), a = THREE.MathUtils.degToRad(SUN.azim);
  // three：+X 東、−Z 北
  return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e));
}

// 沙塵參數。σ0、H 依「遠景模組仍可辨」調低：Blender 提案的 0.006 /m、H 45 m 從 650 m 高空看，1.5 km 外的全陣
// 已被蓋住（blender_result.md）。這裡地面 σ0 = 0.0005 /m（0.0007 時鼓樓鏡 30 m 高看 300 m 外的模組已整片發白）：
// 城樓（30 m）看 1 km 外 τ ≈ 0.3、6 km 外 τ ≈ 2（地平線融進霧）；650 m 高空俯看 2 km 外的地面 τ ≈ 0.1（模組圖樣清楚）
export const DUST = {
  sigma: 0.0005, H: 70, scale: 350, wind: [2.5, 1.0],   // σ0 [1/m]、H [m]、雜訊尺度 [m]、風 [m/s]
  color: [0.86, 0.72, 0.55], g: 0.6, amb: 0.14, sun: 0.08,
};
export const dustUniforms = {
  uDustSigma: { value: DUST.sigma }, uDustH: { value: DUST.H }, uDustScale: { value: 1 / DUST.scale },
  uDustOff: { value: new THREE.Vector2() },
  uDustCol: { value: new THREE.Vector3(...DUST.color) }, uDustG: { value: DUST.g },
  uDustAmb: { value: DUST.amb }, uDustSun: { value: new THREE.Vector3() }, uDustSunDir: { value: new THREE.Vector3(0, 1, 0) },
};
// 從 ro 到 p 的沙塵穿透率（JS 版 dustTau，雜訊取平均 1.0）：給不經材質的發光體（鼓樓燈火的光暈）。
// 讀 uniform 的現值，與著色器的沙塵一起開關
export function dustT(ro, p) {
  const H = dustUniforms.uDustH.value, sigma = dustUniforms.uDustSigma.value;
  const L = ro.distanceTo(p), y0 = Math.max(ro.y, 0), y1 = Math.max(p.y, 0), dy = (y1 - y0) / H, e0 = Math.exp(-y0 / H);
  const k = Math.abs(dy) < 1e-3 ? e0 : (e0 - Math.exp(-y1 / H)) / dy;
  return Math.exp(-sigma * L * k);
}
// t：場景時間（雜訊隨風平移，確定性）
export function setDustTime(t) { dustUniforms.uDustOff.value.set(DUST.wind[0] * t, DUST.wind[1] * t); }

// 共用 GLSL：dustTau(ro, p)：從 ro 到 p 的光學深度（含雜訊）；dustScatter(rd)：入射光；dustApply(c, ro, p)
export const DUST_GLSL = /* glsl */ `
uniform float uDustSigma, uDustH, uDustScale, uDustG, uDustAmb;
uniform vec2 uDustOff;
uniform vec3 uDustCol, uDustSun, uDustSunDir;
float dustHash(vec2 p) { vec3 a = fract(vec3(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
float dustNoise(vec2 p) {
  p = p * uDustScale + uDustOff * uDustScale;
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(dustHash(i), dustHash(i + vec2(1, 0)), u.x), mix(dustHash(i + vec2(0, 1)), dustHash(i + vec2(1, 1)), u.x), u.y);
  p = p * 2.03 + 17.1; i = floor(p); f = fract(p); u = f * f * (3.0 - 2.0 * f);
  float b = mix(mix(dustHash(i), dustHash(i + vec2(1, 0)), u.x), mix(dustHash(i + vec2(0, 1)), dustHash(i + vec2(1, 1)), u.x), u.y);
  return (a + 0.5 * b) / 1.5;
}
// 指數高度霧的光學深度：σ0 · L · (e^(−y0/H) − e^(−y1/H)) / ((y1 − y0) / H)；兩端高度相近時退化為 σ0 · L · e^(−y0/H)
float dustTau(vec3 ro, vec3 p) {
  float L = length(p - ro);
  float y0 = max(ro.y, 0.0), y1 = max(p.y, 0.0), dy = (y1 - y0) / uDustH;
  float e0 = exp(-y0 / uDustH);
  float k = abs(dy) < 1e-3 ? e0 : (e0 - exp(-y1 / uDustH)) / dy;
  // 雜訊：視線上 4 km 內三點的平均（遠處的雜訊在畫面上太細，平均後只剩整體濃淡）
  vec3 rd = (p - ro) / max(L, 1e-3);
  float s = min(L, 4000.0);
  float n = (dustNoise(ro.xz + rd.xz * s * 0.3) + dustNoise(ro.xz + rd.xz * s * 0.6) + dustNoise(ro.xz + rd.xz * s * 0.95)) / 3.0;
  return uDustSigma * L * k * mix(0.4, 1.6, n);
}
// Henyey-Greenstein，正規化成等向散射 = 1（球面平均為 1）
float dustPhase(float c) { float g = uDustG; return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }
vec3 dustScatter(vec3 rd) { return uDustCol * (uDustAmb + uDustSun * dustPhase(dot(rd, uDustSunDir))); }
vec3 dustApply(vec3 c, vec3 ro, vec3 p) {
  float T = exp(-dustTau(ro, p));
  return mix(dustScatter(normalize(p - ro)), c, T);
}
`;

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;   // 永遠在最遠處
}`;

const FRAG = () => /* glsl */ `
uniform sampler2D uSky;
uniform float uScale;
uniform vec3 uSunH, uSunR;   // 太陽的水平方向、其右手方向（照片方位 u 向右遞增）
uniform float uMode;         // 0 鏡頭直視；1 空氣透視 cube；2 環境光 cube
uniform vec3 uGround;
uniform samplerCube uHaze;
uniform vec2 uElev;          // 場景太陽仰角、照片太陽仰角（rad）
uniform vec3 uSunD;          // 指向太陽
uniform float uSkyGain;
varying vec3 vDir;
const float PI = 3.14159265;
vec2 skyUV(vec3 d) {
  float az = atan(dot(d.xz, uSunR.xz), dot(d.xz, uSunH.xz));
  // 仰角重映射：[0, 場景太陽仰角] → [0, 照片太陽仰角]，其上線性接到天頂（照片的太陽、雲的相對位置不變）
  float e = asin(clamp(d.y, 0.0, 1.0));
  float ep = e < uElev.x ? e * uElev.y / uElev.x : uElev.y + (e - uElev.x) * (0.5 * PI - uElev.y) / (0.5 * PI - uElev.x);
  return vec2(0.5 + az / (2.0 * PI), ep / (0.5 * PI));
}
// 黃昏調色：照片是午後藍天。高處保留冷藍（冷色天光），地平線與太陽附近轉暖橘
vec3 dusk(vec3 c, vec3 d) {
  float e = max(d.y, 0.0), cs = max(dot(d, uSunD), 0.0);
  float w = clamp(0.8 * exp(-e / 0.22) + 0.6 * pow(cs, 6.0), 0.0, 1.0);
  return c * uSkyGain * mix(vec3(0.80, 0.92, 1.12), vec3(1.30, 0.80, 0.50), w);
}
vec3 decode(vec3 t) { t = min(t, vec3(0.998)); return t / (1.0 - t) * uScale; }
${DUST_GLSL}
// 天空方向 d 的沙塵層：從 ro 沿 d 穿過指數高度層（往上看只到層外；水平方向以 40 km 為限）
vec3 skyDust(vec3 c, vec3 ro, vec3 d) {
  vec3 p = ro + d * min(40000.0, d.y > 1e-4 ? (max(ro.y, 0.0) + 6.0 * uDustH) / d.y : 40000.0);
  return dustApply(c, ro, p);
}
void main() {
  vec3 d = normalize(vDir);
  vec2 uv = skyUV(d);
  vec3 c;
  if (uMode < 0.5) {
    // 方位角在太陽正對面（u = 0 / 1）跳一圈：導數要扣掉整數，否則該處會取到最模糊的 mip 而出現一條直線
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    dx.x -= floor(dx.x + 0.5);
    dy.x -= floor(dy.x + 0.5);
    c = dusk(decode(textureGrad(uSky, uv, dx, dy).rgb), d);
    // 地平線以下（高空鏡頭在遠景外緣與地平線之間看得到）：與遠方地面、遠景的空氣透視同色（army.js 的 hazeDir 取 1.7°）。
    // 沙塵在混合之後才加（haze cube 不含沙塵，與材質相同：先空氣透視、再即時的沙塵）
    vec3 hz = textureLod(uHaze, normalize(vec3(d.x, max(d.y, 0.03), d.z)), 0.0).rgb;
    c = mix(hz, c, smoothstep(-0.004, 0.03, d.y));
    c = skyDust(c, cameraPosition, vec3(d.x, max(d.y, 0.0), d.z));
  } else if (uMode < 1.5) {
    // 空氣透視：霾的顏色只隨太陽方位平滑變化、不含個別的雲。直接取照片的話，地平線附近的小雲會沿方位照到整片遠方地面，
    // 出現一條條直紋（原本 LUT 版地平線的直條紋也是這個機制：LUT 地平線那列的取樣雜訊）。
    // 第 7 層 mip（64 × 16，每格 5.6°）再沿方位 ±17° 平均 13 點
    vec3 s = vec3(0.0);
    for (int i = -6; i <= 6; i++) s += decode(textureLod(uSky, uv + vec2(float(i) * 0.008, 0.0), 7.0).rgb);
    // 不含沙塵：材質（fixHaze、horizon.js）混向這個顏色之後才以即時的 uniform 加沙塵，烘進來的話會重複一次，
    // 且關掉沙塵（uDustSigma = 0）時仍殘留
    c = dusk(s / 13.0, d);
  } else {
    // 環境光：64² cube 每格約 1.4°，照片 8192 寬每格 0.044°，取第 5 層 mip（256 寬）免得疊頻；PMREM 再做模糊
    c = d.y < 0.0 ? uGround * uSkyGain : skyDust(dusk(decode(textureLod(uSky, uv, 5.0).rgb), d), vec3(0.0), d);
  }
  gl_FragColor = vec4(c, 1.0);
}`;

// 太陽圓盤穿過沙塵層的穿透率（地面看；雜訊取平均 1.0）：exp(−σ0 · H / sin(仰角))，讀 uniform 的現值
const sunDiskT = (sunDir) => Math.exp(-dustUniforms.uDustSigma.value * dustUniforms.uDustH.value / Math.max(sunDir.y, 0.02));
// 照片天空的整體亮度（照片是午後；黃昏的天光較弱，Blender 預覽的天空強度 0.022 / 0.04）
const SKY_GAIN = 0.62;

export async function createSky({ renderer, sunDir, sunColor }) {
  dustUniforms.uDustSunDir.value.copy(sunDir);
  dustUniforms.uDustSun.value.set(...sunColor).multiplyScalar(SUN.light * DUST.sun);
  const [info, img] = await Promise.all([
    fetch(DIR + 'sky_photo.json').then((r) => r.json()),
    new THREE.TextureLoader().loadAsync(DIR + 'sky_photo.jpg'),
  ]);
  img.colorSpace = THREE.SRGBColorSpace;   // GPU 解 sRGB → t；再於 shader 反解 Reinhard
  img.wrapS = THREE.RepeatWrapping;
  img.wrapT = THREE.ClampToEdgeWrapping;
  img.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const sunH = new THREE.Vector3(sunDir.x, 0, sunDir.z).normalize();
  const sunR = new THREE.Vector3().crossVectors(sunH, new THREE.Vector3(0, 1, 0));
  const mk = (mode, haze) => new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG(), side: THREE.BackSide, depthWrite: false,
    uniforms: {
      uSky: { value: img }, uScale: { value: info.scale }, uSunH: { value: sunH }, uSunR: { value: sunR },
      uMode: { value: mode }, uGround: { value: new THREE.Vector3(...info.ground) }, uHaze: { value: haze },
      uElev: { value: new THREE.Vector2(Math.asin(sunDir.y), THREE.MathUtils.degToRad(info.sun_elev_scene)) },
      uSunD: { value: sunDir }, uSkyGain: { value: SKY_GAIN }, ...dustUniforms,
    },
  });

  // 兩個 cube map：太陽不動，載入時算一次。算完即釋放只在載入時用到的資源（暫用材質、環境光 cube、PMREM 產生器的
  // 內部緩衝與著色器）；留下的只有空氣透視 cube（每幀取樣）與 PMREM 的輸出（scene.environment）
  const geo = new THREE.SphereGeometry(1, 64, 32);
  const cube = (mode) => {
    const rt = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType, generateMipmaps: false });
    const mat = mk(mode, null);
    const s = new THREE.Scene();
    s.add(new THREE.Mesh(geo, mat));   // geo 與穹頂共用，不釋放
    new THREE.CubeCamera(0.1, 10, rt).update(renderer, s);
    mat.dispose();
    return rt;
  };
  const hazeCube = cube(1).texture;
  const envRt = cube(2);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromCubemap(envRt.texture).texture;   // 輸出的 render target 不屬於產生器，dispose 後仍有效
  pmrem.dispose();
  envRt.dispose();

  const dome = new THREE.Mesh(geo, mk(0, hazeCube));
  dome.frustumCulled = false;
  dome.renderOrder = -2;
  // 太陽本體：與引擎 Sky 相同，放在 3000 m、角半徑 0.0047 rad、亮度 40 倍太陽色
  const D = 3000;
  const sun = new THREE.Mesh(new THREE.SphereGeometry(D * Math.tan(0.0047), 32, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(...sunColor).multiplyScalar(40 * sunDiskT(sunDir)), fog: false }));
  sun.frustumCulled = false;

  return {
    hazeCube, environment, eSky: info.e_sky.map((v) => v * SKY_GAIN), objects: [dome, sun],
    update(camera) {
      dome.position.copy(camera.position);
      dome.scale.setScalar(camera.far * 0.9);
      sun.position.copy(sunDir).multiplyScalar(D).add(camera.position);
      sun.material.color.setRGB(...sunColor).multiplyScalar(40 * sunDiskT(sunDir));
    },
  };
}
