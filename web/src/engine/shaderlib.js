// 各場景共用的材質工具：照片貼圖快取、GLSL 雜訊函式、空氣透視、CSM 包裝。
// 場景材質以 MeshStandardMaterial 為底，用 hook() 注入 GLSL；Blender 的世界 (x, y, z) = three (x, -z, y)。
import * as THREE from 'three';

// 所有 hook 材質共用的 uniform：空氣透視用的天空 cube map 與能見長度
export const shared = {
  skyCube: { value: null },
  hazeLength: { value: 4000 },
};

const loader = new THREE.TextureLoader();
const texCache = new Map();
const texPending = [];   // 每張貼圖下載完成（或失敗）的 promise
// Poly Haven 2k 貼圖（public/common/textures/<id>/<id>_<kind>_2k.jpg；kind = diff / rough / nor_gl）
export function tex(id, kind, maxAniso) {
  const key = `${id}/${kind}`;
  if (!texCache.has(key)) {
    const url = `common/textures/${id}/${id}_${kind}_2k.jpg`;
    let t;
    texPending.push(new Promise((res, rej) => {
      t = loader.load(url, res, undefined, () => rej(new Error(`貼圖載入失敗：${url}`)));
    }));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = kind === 'diff' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = maxAniso;
    texCache.set(key, t);
  }
  return texCache.get(key);
}
// 等圖片下載完成。注意不可等 onUpdate：那是上傳到 GPU 時才觸發，第一次算圖前永遠不會發生（曾因此每次載入都卡滿 20 s 逾時）
export function texturesLoaded() {
  return Promise.all(texPending);
}

// ---------------------------------------------------------------- GLSL 共用函式
export const NOISE = /* glsl */ `
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec2 hash22(vec2 p) { vec3 a = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); a += dot(a, a.yzx + 33.33);
  return fract((a.xx + a.yz) * a.zy); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x), u.y),
             mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x), u.y), u.z);
}
// Blender Noise Texture 的近似：fBm，輸出約落在 [0,1]、平均 0.5
float fbm(vec3 p, int oct) {
  float a = 0.5, s = 0.0, n = 0.0;
  for (int i = 0; i < 8; i++) { if (i >= oct) break; s += a * vnoise(p); n += a; p = p * 2.03 + 17.1; a *= 0.5; }
  return s / n;
}
float mapr(float v, float a, float b) { return clamp((v - a) / (b - a), 0.0, 1.0); }
mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
// Voronoi 到格邊的距離（Blender DISTANCE_TO_EDGE）：iq 的兩階段演算法
float voronoiEdge(vec2 x) {
  vec2 n = floor(x), f = fract(x), mg = vec2(0), mr = vec2(0); float md = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(i, j), r = g + hash22(n + g) - f; float d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = g; } }
  md = 8.0;
  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {
    vec2 g = mg + vec2(i, j), r = g + hash22(n + g) - f;
    if (dot(mr - r, mr - r) > 1e-5) md = min(md, dot(0.5 * (mr + r), normalize(r - mr))); }
  return md;
}
uniform samplerCube uSkyCube;
uniform float uHazeLength;
varying vec3 vWPos;
varying vec3 vWNormal;
`;

// 空氣透視：依距離融入「物體背後那片天空」的顏色（天空 cube 已平滑、不含星點）
const FOG = /* glsl */ `
{
  vec3 toFrag = vWPos - cameraPosition;
  float fogF = 1.0 - exp(-length(toFrag) / uHazeLength);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, textureLod(uSkyCube, normalize(toFrag), 0.0).rgb, fogF);
}`;

// extra：場景層共用的 { uniforms, glsl, fog }（例如亂紀元的溫度風化），接在 NOISE 之後、材質宣告之前；fog 取代預設的空氣透視
function patchCommon(shader, extra) {
  shader.uniforms.uSkyCube = shared.skyCube;
  shader.uniforms.uHazeLength = shared.hazeLength;
  if (extra) Object.assign(shader.uniforms, extra.uniforms);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNormal;')
    .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
      {
        vec4 wp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp;
        #endif
        vWPos = (modelMatrix * wp).xyz;
        vec3 on = objectNormal;
        #ifdef USE_INSTANCING
          on = mat3(instanceMatrix) * on;
        #endif
        vWNormal = normalize(mat3(modelMatrix) * on);
      }`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', '#include <common>\n' + NOISE + (extra ? extra.glsl : '') + '\n//__MAT_DECL__')
    .replace('#include <fog_fragment>', extra?.fog ?? FOG);
}

// 注入共用 GLSL 後再執行 fn(shader)；fn 以 '//__MAT_DECL__' 標記插入自己的宣告。
// CSM 的 setupMaterial 會覆寫 onBeforeCompile，故先讓 CSM 設定、再把自己的修改包在外層（csm 可為 null）
export function hook(mat, csm, fn, key, extra = null) {
  if (csm) csm.setupMaterial(mat);
  const csmHook = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    csmHook(shader, renderer);
    patchCommon(shader, extra);
    fn(shader);
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}
