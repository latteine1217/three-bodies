// 人列計算機的天空：Poly Haven 照片天空（sunflowers_puresky，CC0）取代引擎的多重散射 LUT。
// 貼圖由 blender/scenes/human_computer/sky_hdri.py 產生：上半球等距柱狀投影，太陽在正中央一欄、仰角已重映射到場景的 22°，
// 像素 = sRGB(x / (1 + x))。這裡依太陽方位旋轉，畫天空穹頂、太陽圓盤，並由同一張照片產生兩個 64² cube map：
//   haze：空氣透視取色（shared.skyCube；地平線以下 = 地平線色）
//   env ：環境光（PMREM；地平線以下 = 地面反光，sky_photo.json 的 ground）
//
// 太陽仰角 SUN.elev（照片是 22° 的午後天空）：仰角非線性重映射，讓照片的太陽落在場景的太陽仰角（skyUV）。
// 塵天（hc-tv-board，電視劇劇照 1、7、11、12）：照片只提供明暗與淡淡的雲影，顏色由 dusk 給定（天頂褐、地平線與太陽附近
// 橘黃）；三種模式共用，空氣透視、環境光（地面與軍陣的受光）、遠景地形與鏡頭看到的天空同一個色調。
// 沙塵（DUST）：所有材質（materials_gpu.js）、遠景（horizon.js）與天空共用同一個解析霧：
//   密度 σ(p) = σ0 · exp(−y / H) · 低頻雜訊（世界 xz、尺度 DUST.scale，0.4~1.6 倍，隨風緩慢平移）
//   光學深度沿視線解析積分（指數高度霧），雜訊取視線上三點的平均；
//   入射光 = 塵色 ×（天光 amb + 太陽 sun × Henyey-Greenstein 相位（g = 0.6，正規化成等向 = 1））：逆光方向較亮。
import * as THREE from 'three/webgpu';
import { cameraPosition, positionGeometry, varying, vec4, cameraProjectionMatrix, modelViewMatrix } from 'three/tsl';
import { named, namedTex, namedCube, chunk, entry } from './wgsl_util.js';

const DIR = 'scenes/human_computer/';

// 太陽（Blender 預覽 render_look.py 的 LOOK：仰角 10°、方位 215°（自北順時針，西南偏南）、≈ 3200 K）。
// 照度 4.6：高於午後的 meta.sun.light（4.0）是為了光比，不是物理值：環境補光壓低（ENV_GAIN）、斜照的受光面提亮，暗部才沉得下去
export const SUN = { elev: 10, azim: 215, color: [1.0, 0.66, 0.40], light: 4.6 };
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
  color: [0.95, 0.64, 0.39], g: 0.6, amb: 0.085, sun: 0.060,
};
export const dustUniforms = {
  uDustSigma: named('uDustSigma', DUST.sigma), uDustH: named('uDustH', DUST.H), uDustScale: named('uDustScale', 1 / DUST.scale),
  uDustOff: named('uDustOff', new THREE.Vector2()),
  uDustCol: named('uDustCol', new THREE.Vector3(...DUST.color)), uDustG: named('uDustG', DUST.g),
  uDustAmb: named('uDustAmb', DUST.amb), uDustSun: named('uDustSun', new THREE.Vector3()), uDustSunDir: named('uDustSunDir', new THREE.Vector3(0, 1, 0)),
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

// 共用 WGSL：dustTau(ro, p)：從 ro 到 p 的光學深度（含雜訊）；dustScatter(rd)：入射光；dustApply(c, ro, p)
export const DUST_WGSL = chunk(/* wgsl */ `
fn dustHash(p: vec2f) -> f32 { var a = fract(vec3f(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
fn dustNoise(p_in: vec2f) -> f32 { var p = p_in;
  p = p * render.uDustScale + render.uDustOff * render.uDustScale;
  var i = floor(p); var f = fract(p); var u = f * f * (3.0 - 2.0 * f);
  let a = mix(mix(dustHash(i), dustHash(i + vec2f(1, 0)), u.x), mix(dustHash(i + vec2f(0, 1)), dustHash(i + vec2f(1, 1)), u.x), u.y);
  p = p * 2.03 + 17.1; i = floor(p); f = fract(p); u = f * f * (3.0 - 2.0 * f);
  let b = mix(mix(dustHash(i), dustHash(i + vec2f(1, 0)), u.x), mix(dustHash(i + vec2f(0, 1)), dustHash(i + vec2f(1, 1)), u.x), u.y);
  return (a + 0.5 * b) / 1.5;
}
// 指數高度霧的光學深度：σ0 · L · (e^(−y0/H) − e^(−y1/H)) / ((y1 − y0) / H)；兩端高度相近時退化為 σ0 · L · e^(−y0/H)
fn dustTau(ro: vec3f, p: vec3f) -> f32 {
  let L = length(p - ro);
  let y0 = max(ro.y, 0.0); let y1 = max(p.y, 0.0); let dy = (y1 - y0) / render.uDustH;
  let e0 = exp(-y0 / render.uDustH);
  let k = select((e0 - exp(-y1 / render.uDustH)) / dy, e0, (abs(dy) < 1e-3));
  // 雜訊：視線上 4 km 內的中點取一次（濃淡的尺度 350 m，一點已足夠；三點平均在 1080p 多花 ~1.5 ms，
  // 每個片段都要算，見 result.md 效能一節）
  let rd = (p - ro) / max(L, 1e-3);
  let n = dustNoise(ro.xz + rd.xz * min(L, 4000.0) * 0.5);
  return render.uDustSigma * L * k * mix(0.4, 1.6, n);
}
// Henyey-Greenstein，正規化成等向散射 = 1（球面平均為 1）
fn dustPhase(c: f32) -> f32 { let g = render.uDustG; return (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * c, 1.5); }
fn dustScatter(rd: vec3f) -> vec3f { return render.uDustCol * (render.uDustAmb + render.uDustSun * dustPhase(dot(rd, render.uDustSunDir))); }
fn dustApply(c: vec3f, ro: vec3f, p: vec3f) -> vec3f {
  let T = exp(-dustTau(ro, p));
  return mix(dustScatter(normalize(p - ro)), c, T);
}
`, Object.values(dustUniforms));

// 空氣透視取色的 cube（createSky 產生後換上），所有材質與穹頂共用
export const SKY_CUBE = namedCube('uSkyCube');

// 三種模式共用：uSunH、uSunR：太陽的水平方向、其右手方向（照片方位 u 向右遞增）；uElev：場景太陽仰角、照片太陽仰角（rad）。
// uSunD：指向太陽
const SKY = /* wgsl */ `
const PI = 3.14159265;
fn skyUV(d: vec3f) -> vec2f {
  let az = atan2(dot(d.xz, render.uSunR.xz), dot(d.xz, render.uSunH.xz));
  // 仰角重映射：[0, 場景太陽仰角] → [0, 照片太陽仰角]，其上線性接到天頂（照片的太陽、雲的相對位置不變）
  let e = asin(clamp(d.y, 0.0, 1.0));
  let ep = select(render.uElev.y + (e - render.uElev.x) * (0.5 * PI - render.uElev.y) / (0.5 * PI - render.uElev.x), e * render.uElev.y / render.uElev.x, (e < render.uElev.x));
  return vec2f(0.5 + az / (2.0 * PI), ep / (0.5 * PI));
}
// 塵天調色：照片的藍天白雲只留 12% 的彩度；天頂褐、地平線與太陽附近橘黃。彩度以高空鏡頭的門檻為限
// （test_hc_look sat：sRGB max − min < 64）
fn dusk(c_in: vec3f, d: vec3f) -> vec3f { var c = c_in;
  let e = max(d.y, 0.0); let cs = max(dot(d, render.uSunD), 0.0);
  let w = clamp(0.8 * exp(-e / 0.30) + 0.6 * pow(cs, 6.0), 0.0, 1.0);
  // 塵把天空的明暗拉平：深藍的天頂（亮度約 0.1）提到接近均勻的塵色 0.34，雲與太陽附近的亮處保留六成五
  const FLAT = 0.34;
  let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  var k = FLAT + (l - FLAT) * (select(0.3, 0.65, (l > FLAT)));
  // 太陽四周約 45°：照片的雲塊換成平滑的塵天光暈（劇照 1、7：逆光的天空是均勻的亮橘色）
  let halo = FLAT + 0.30 * pow(cs, 8.0) + 0.25 * pow(cs, 60.0) + 0.3 * pow(cs, 700.0);
  k = mix(k, halo, smoothstep(0.62, 0.86, cs));
  c = mix(vec3f(1.0), c / max(l, 1e-4), 0.12) * k;
  return c * render.uSkyGain * mix(vec3f(1.51, 0.87, 0.44), vec3f(1.65, 0.92, 0.43), w);
}
fn decode(t_in: vec3f) -> vec3f { var t = t_in; t = min(t, vec3f(0.998)); return t / (1.0 - t) * render.uScale; }

// 天空方向 d 的沙塵層：從 ro 沿 d 穿過指數高度層（往上看只到層外；水平方向以 40 km 為限）
fn skyDust(c: vec3f, ro: vec3f, d: vec3f) -> vec3f {
  let p = ro + d * min(40000.0, select(40000.0, (max(ro.y, 0.0) + 6.0 * render.uDustH) / d.y, (d.y > 1e-4)));
  return dustApply(c, ro, p);
}
`;
// 鏡頭直視
const DOME = /* wgsl */ `fn skyDome(vDir: vec3f, cam: vec3f) -> vec4f {
  let d = normalize(vDir);
  let uv = skyUV(d);
  // 方位角在太陽正對面（u = 0 / 1）跳一圈：導數要扣掉整數，否則該處會取到最模糊的 mip 而出現一條直線
  var dx = dpdx(uv); var dy = dpdy(uv);
  dx.x -= floor(dx.x + 0.5);
  dy.x -= floor(dy.x + 0.5);
  // 雲影六成取模糊版（第 5 層 mip，每格 1.4°）：塵後的雲只剩淡淡的明暗
  var c = dusk(mix(decode(textureSampleGrad(uSky, uSky_sampler, uv, dx, dy).xyz), decode(textureSampleLevel(uSky, uSky_sampler, uv, 5.0).xyz), 0.6), d);
  // 地平線以下（高空鏡頭在遠景外緣與地平線之間看得到）：與遠方地面、遠景的空氣透視同色（materials_gpu.js 的 hazeDir 取 1.7°）。
  // 沙塵在混合之後才加（haze cube 不含沙塵，與材質相同：先空氣透視、再即時的沙塵）。cube 取樣的 x 取負：WebGPU 的 cube 是左手座標
  let hz = textureSampleLevel(uSkyCube, uSkyCube_sampler, normalize(vec3f(-d.x, max(d.y, 0.03), d.z)), 0.0).xyz;
  c = mix(hz, c, smoothstep(-0.004, 0.03, d.y));
  c = skyDust(c, cam, vec3f(d.x, max(d.y, 0.0), d.z));
  return vec4f(c, 1.0);
}`;
// 空氣透視 cube：霾的顏色只隨太陽方位平滑變化、不含個別的雲。直接取照片的話，地平線附近的小雲會沿方位照到整片遠方地面，
// 出現一條條直紋（原本 LUT 版地平線的直條紋也是這個機制：LUT 地平線那列的取樣雜訊）。
// 第 7 層 mip（64 × 16，每格 5.6°）再沿方位 ±17° 平均 13 點。
// 不含沙塵：材質（materials_gpu.js、horizon.js）混向這個顏色之後才以即時的 uniform 加沙塵，烘進來的話會重複一次，
// 且關掉沙塵（uDustSigma = 0）時仍殘留。
// 比看得到的天空暗近四成：霾與天空一樣亮的話，1 km 外的暗部被抬成灰，方陣與城牆都沒了層次
const HAZE_CUBE = /* wgsl */ `fn skyHaze(vDir: vec3f) -> vec4f {
  let d = normalize(vDir);
  let uv = skyUV(d);
  var s = vec3f(0.0);
  for (var i = -6; i <= 6; i++) { s += decode(textureSampleLevel(uSky, uSky_sampler, uv + vec2f(f32(i) * 0.008, 0.0), 7.0).xyz); }
  return vec4f(dusk(s / 13.0, d) * 0.62, 1.0);
}`;
// 環境光 cube：64² 每格約 1.4°，照片 8192 寬每格 0.044°，取第 5 層 mip（256 寬）免得疊頻；PMREM 再做模糊。
// 彩度取一半：全彩的橘色天光加上 3200 K 的太陽會把白旗、黃旗照成高飽和的橘（高空鏡頭 test_hc_look sat），黑白旗也分不出來
const ENV_CUBE = /* wgsl */ `fn skyEnv(vDir: vec3f) -> vec4f {
  let d = normalize(vDir);
  var c = render.uGround * render.uSkyGain;
  if (d.y >= 0.0) { c = skyDust(dusk(decode(textureSampleLevel(uSky, uSky_sampler, skyUV(d), 5.0).xyz), d), vec3f(0.0), d); }
  return vec4f(mix(vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722))), c, 0.5) * render.uEnvGain, 1.0);
}`;

// 太陽圓盤穿過沙塵層的穿透率（地面看；雜訊取平均 1.0）：exp(−σ0 · H / sin(仰角))，讀 uniform 的現值
const sunDiskT = (sunDir) => Math.exp(-dustUniforms.uDustSigma.value * dustUniforms.uDustH.value / Math.max(sunDir.y, 0.02));
// 照片天空的整體亮度（照片是午後；黃昏的天光較弱，Blender 預覽的天空強度 0.022 / 0.04）
const SKY_GAIN = 0.74;
const ENV_GAIN = 0.68;   // 環境光相對於看得到的天空：壓低補光讓背光面沉下去，光比交給斜照的太陽
const E_SKY = 0.63;   // 照片天空照度的亮度（sky_photo.json 的 e_sky）；遠景地形的天光 = 它 × 塵天的平均色調（dusk）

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
  img.anisotropy = renderer.getMaxAnisotropy();
  const sunH = new THREE.Vector3(sunDir.x, 0, sunDir.z).normalize();
  const sunR = new THREE.Vector3().crossVectors(sunH, new THREE.Vector3(0, 1, 0));
  const lib = chunk(SKY, [DUST_WGSL, namedTex('uSky', img), named('uScale', info.scale), named('uSunH', sunH), named('uSunR', sunR),
    named('uGround', new THREE.Vector3(...info.ground)), named('uSunD', sunDir), named('uSkyGain', SKY_GAIN), named('uEnvGain', ENV_GAIN),
    named('uElev', new THREE.Vector2(Math.asin(sunDir.y), THREE.MathUtils.degToRad(info.sun_elev_scene)))]);
  const vDir = varying(positionGeometry);
  const mk = (color) => {
    const m = new THREE.NodeMaterial();
    m.side = THREE.BackSide; m.depthWrite = false; m.fog = false;
    m.vertexNode = cameraProjectionMatrix.mul(modelViewMatrix).mul(vec4(positionGeometry, 1)).xyww;   // 永遠在最遠處
    m.fragmentNode = color;
    return m;
  };

  // 兩個 cube map：太陽不動，載入時算一次。算完即釋放只在載入時用到的資源（暫用材質、環境光 cube、PMREM 產生器的
  // 內部緩衝與著色器）；留下的只有空氣透視 cube（每幀取樣）與 PMREM 的輸出（scene.environment）
  const geo = new THREE.SphereGeometry(1, 64, 32);
  const cube = (src) => {
    const rt = new THREE.CubeRenderTarget(64, { type: THREE.HalfFloatType, generateMipmaps: false, depthBuffer: false });
    const mat = mk(entry(src, [lib])({ vDir }));
    const s = new THREE.Scene();
    s.add(new THREE.Mesh(geo, mat));   // geo 與穹頂共用，不釋放
    new THREE.CubeCamera(0.1, 10, rt).update(renderer, s);
    mat.dispose();
    return rt;
  };
  const hazeCube = cube(HAZE_CUBE).texture;
  const envRt = cube(ENV_CUBE);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const environment = pmrem.fromCubemap(envRt.texture).texture;   // 輸出的 render target 不屬於產生器，dispose 後仍有效
  pmrem.dispose();
  envRt.dispose();

  SKY_CUBE.value = hazeCube;
  const dome = new THREE.Mesh(geo, mk(entry(DOME, [lib, SKY_CUBE])({ vDir, cam: cameraPosition })));
  dome.frustumCulled = false;
  dome.renderOrder = -2;
  // 太陽本體：與引擎 Sky 相同，放在 3000 m、角半徑 0.0047 rad、亮度 40 倍太陽色
  const D = 3000;
  const sun = new THREE.Mesh(new THREE.SphereGeometry(D * Math.tan(0.0047), 32, 16),
    new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(...sunColor).multiplyScalar(40 * sunDiskT(sunDir)), fog: false }));
  sun.frustumCulled = false;

  return {
    hazeCube, environment, eSky: [1.58, 0.895, 0.435].map((v) => v * E_SKY * SKY_GAIN * ENV_GAIN), objects: [dome, sun],
    update(camera) {
      dome.position.copy(camera.position);
      dome.scale.setScalar(camera.far * 0.9);
      sun.position.copy(sunDir).multiplyScalar(D).add(camera.position);
      sun.material.color.setRGB(...sunColor).multiplyScalar(40 * sunDiskT(sunDir));
    },
  };
}
