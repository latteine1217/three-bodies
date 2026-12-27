// 人列計算機的天空：Poly Haven 照片天空（sunflowers_puresky，CC0）取代引擎的多重散射 LUT。
// 貼圖由 blender/scenes/human_computer/sky_hdri.py 產生：上半球等距柱狀投影，太陽在正中央一欄、仰角已重映射到場景的 22°，
// 像素 = sRGB(x / (1 + x))。這裡依太陽方位旋轉，畫天空穹頂、太陽圓盤，並由同一張照片產生兩個 64² cube map：
//   haze：空氣透視取色（shared.skyCube；地平線以下 = 地平線色）
//   env ：環境光（PMREM；地平線以下 = 地面反光，sky_photo.json 的 ground）
import * as THREE from 'three';

const DIR = 'scenes/human_computer/';

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;   // 永遠在最遠處
}`;

const FRAG = /* glsl */ `
uniform sampler2D uSky;
uniform float uScale;
uniform vec3 uSunH, uSunR;   // 太陽的水平方向、其右手方向（照片方位 u 向右遞增）
uniform float uMode;         // 0 鏡頭直視；1 空氣透視 cube；2 環境光 cube
uniform vec3 uGround;
uniform samplerCube uHaze;
varying vec3 vDir;
const float PI = 3.14159265;
vec2 skyUV(vec3 d) {
  float az = atan(dot(d.xz, uSunR.xz), dot(d.xz, uSunH.xz));
  return vec2(0.5 + az / (2.0 * PI), asin(clamp(d.y, 0.0, 1.0)) / (0.5 * PI));
}
vec3 decode(vec3 t) { t = min(t, vec3(0.998)); return t / (1.0 - t) * uScale; }
void main() {
  vec3 d = normalize(vDir);
  vec2 uv = skyUV(d);
  vec3 c;
  if (uMode < 0.5) {
    // 方位角在太陽正對面（u = 0 / 1）跳一圈：導數要扣掉整數，否則該處會取到最模糊的 mip 而出現一條直線
    vec2 dx = dFdx(uv), dy = dFdy(uv);
    dx.x -= floor(dx.x + 0.5);
    dy.x -= floor(dy.x + 0.5);
    c = decode(textureGrad(uSky, uv, dx, dy).rgb);
    // 地平線以下（高空鏡頭在遠景外緣與地平線之間看得到）：與遠方地面、遠景的空氣透視同色（army.js 的 hazeDir 取 1.7°）
    vec3 hz = textureLod(uHaze, normalize(vec3(d.x, max(d.y, 0.03), d.z)), 0.0).rgb;
    c = mix(hz, c, smoothstep(-0.004, 0.03, d.y));
  } else if (uMode < 1.5) {
    // 空氣透視：霾的顏色只隨太陽方位平滑變化、不含個別的雲。直接取照片的話，地平線附近的小雲會沿方位照到整片遠方地面，
    // 出現一條條直紋（原本 LUT 版地平線的直條紋也是這個機制：LUT 地平線那列的取樣雜訊）。
    // 第 7 層 mip（64 × 16，每格 5.6°）再沿方位 ±17° 平均 13 點
    vec3 s = vec3(0.0);
    for (int i = -6; i <= 6; i++) s += decode(textureLod(uSky, uv + vec2(float(i) * 0.008, 0.0), 7.0).rgb);
    c = s / 13.0;
  } else {
    // 環境光：64² cube 每格約 1.4°，照片 8192 寬每格 0.044°，取第 5 層 mip（256 寬）免得疊頻；PMREM 再做模糊
    c = d.y < 0.0 ? uGround : decode(textureLod(uSky, uv, 5.0).rgb);
  }
  gl_FragColor = vec4(c, 1.0);
}`;

export async function createSky({ renderer, sunDir, sunColor }) {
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
    vertexShader: VERT, fragmentShader: FRAG, side: THREE.BackSide, depthWrite: false,
    uniforms: {
      uSky: { value: img }, uScale: { value: info.scale }, uSunH: { value: sunH }, uSunR: { value: sunR },
      uMode: { value: mode }, uGround: { value: new THREE.Vector3(...info.ground) }, uHaze: { value: haze },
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
    new THREE.MeshBasicMaterial({ color: new THREE.Color(...sunColor).multiplyScalar(40), fog: false }));
  sun.frustumCulled = false;

  return {
    hazeCube, environment, eSky: info.e_sky, objects: [dome, sun],
    update(camera) {
      dome.position.copy(camera.position);
      dome.scale.setScalar(camera.far * 0.9);
      sun.position.copy(sunDir).multiplyScalar(D).add(camera.position);
    },
  };
}
