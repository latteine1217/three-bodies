// 材質：以 MeshStandardMaterial 為底，onBeforeCompile 注入與 Blender 版（blender/build_pov.py）相同的
// 貼圖混合、風化與溫度效果。座標：three.js Y 向上；Blender 的世界 (x, y) = three (x, -z)。
import * as THREE from 'three';

// 所有材質共用的 uniform：溫度（結霜／焦黑／熔岩）、空氣透視用的天空 cube map
export const shared = {
  temp: { value: 0 },
  skyCube: { value: null },
  hazeLength: { value: 4000 },
};

const loader = new THREE.TextureLoader();
const texCache = new Map();
const texPending = [];   // 每張貼圖下載完成（或失敗）的 promise
function tex(id, kind, maxAniso) {
  const key = `${id}/${kind}`;
  if (!texCache.has(key)) {
    const url = `textures/${id}/${id}_${kind}_2k.jpg`;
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
const NOISE = /* glsl */ `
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
uniform float uTemp;
uniform samplerCube uSkyCube;
uniform float uHazeLength;
varying vec3 vWPos;
varying vec3 vWNormal;
// 溫度 → 冰封程度、灼燒程度（與 temperature_bands 相同區間）
float coldBand() { return mapr(uTemp, -0.3, -1.2); }
float hotBand() { return mapr(uTemp, 0.25, 0.65); }
vec3 weather(vec3 c, vec3 burnt) { c = mix(c, vec3(0.8, 0.88, 0.95), coldBand()); return mix(c, burnt, hotBand()); }
`;

// 空氣透視：依距離融入「物體背後那片天空」的顏色（天空 cube 已平滑、不含星點），L = 4 km
const FOG = /* glsl */ `
{
  vec3 toFrag = vWPos - cameraPosition;
  float fogF = 1.0 - exp(-length(toFrag) / uHazeLength);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, textureLod(uSkyCube, normalize(toFrag), 0.0).rgb, fogF);
}`;

function patchCommon(shader) {
  shader.uniforms.uTemp = shared.temp;
  shader.uniforms.uSkyCube = shared.skyCube;
  shader.uniforms.uHazeLength = shared.hazeLength;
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
    .replace('#include <common>', '#include <common>\n' + NOISE + '\n//__MAT_DECL__')
    .replace('#include <fog_fragment>', FOG);
}

// CSM 的 setupMaterial 會覆寫 onBeforeCompile，故先讓 CSM 設定、再把自己的修改包在外層
function hook(mat, csm, fn, key) {
  csm.setupMaterial(mat);
  const csmHook = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    csmHook(shader, renderer);
    patchCommon(shader);
    fn(shader);
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

// ---------------------------------------------------------------- 地表
export function groundMaterial(csm, aniso) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const u = {
    sandD: { value: tex('sandy_gravel_02', 'diff', aniso) }, sandR: { value: tex('sandy_gravel_02', 'rough', aniso) },
    sandN: { value: tex('sandy_gravel_02', 'nor_gl', aniso) },
    dryD: { value: tex('dry_ground_01', 'diff', aniso) }, dryR: { value: tex('dry_ground_01', 'rough', aniso) },
    dryN: { value: tex('dry_ground_01', 'nor_gl', aniso) },
  };
  return hook(mat, csm, (shader) => {
    Object.assign(shader.uniforms, u);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', `
uniform sampler2D sandD, sandR, sandN, dryD, dryR, dryN;
float rippleH(vec3 p, float zone) {   // Blender Wave（bands X, scale 0.9, distortion 6, detail 3）
  float n = p.x * 0.9 * 20.0 + 6.0 * (fbm(p * 0.9, 3) * 2.0 - 1.0);
  return (0.5 + 0.5 * sin(n)) * zone;
}`)
      .replace('#include <map_fragment>', `
  vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);          // Blender 座標（Z 向上）
  vec2 uv = P.xy;
  vec2 uvA = uv / 2.53;
  vec2 uvB = rot2(0.9) * (uv / (2.53 * 3.1)) + vec2(0.37, 0.71);   // 同圖大尺度旋轉再取樣，消除重複
  vec2 uvC = rot2(0.4) * (uv / 4.0);
  float vari = mapr(fbm(P * 0.12, 4), 0.35, 0.65);
  float crackZone = mapr(fbm(P * 0.012, 4), 0.58, 0.63);   // 零星乾裂泥地
  vec3 col = mix(texture2D(sandD, uvA).rgb, texture2D(sandD, uvB).rgb, vari);
  col = mix(col, texture2D(dryD, uvC).rgb * vec3(1.05, 0.78, 0.6), crackZone);
  float m = fbm(P * 0.004, 4);
  col *= mix(vec3(1.05, 0.95, 0.9), vec3(0.72, 0.62, 0.58), mapr(m, 0.3, 0.7));   // 250 m 尺度色調起伏
  float gRough = mix(mix(texture2D(sandR, uvA).r, texture2D(sandR, uvB).r, vari), texture2D(dryR, uvC).r, crackZone);
  vec3 nTex = mix(mix(texture2D(sandN, uvA).rgb, texture2D(sandN, uvB).rgb, vari), texture2D(dryN, uvC).rgb, crackZone) * 2.0 - 1.0;
  float cold = coldBand(), hot = hotBand();
  diffuseColor.rgb = weather(col, vec3(0.03, 0.02, 0.02));
  gRough = mix(gRough, 0.35, cold);
  // 熔岩裂縫：扭曲座標上的 Voronoi 格邊
  // uTemp 是 uniform，分支一致；不熱時省掉 2 組 fbm＋Voronoi（剖析：地面 shader 佔 1080p 每幀 ~9 ms）
  vec3 gEmis = vec3(0.0);
  if (hot > 0.001) {
    vec2 warp = vec2(fbm(P * 0.6, 4), fbm(P * 0.6 + 31.0, 4));
    float crack = mapr(voronoiEdge((P.xy + warp) * 0.35), 0.02, 0.0);
    gEmis = vec3(1.0, 0.16, 0.02) * crack * hot * 6.0;
  }
  // 法線：照片 normal map（切線 = Blender +X、副切線 = Blender +Y = three -Z），再疊沙紋凹凸
  vec3 Ng = normalize(vWNormal);
  vec3 T = normalize(vec3(1, 0, 0) - Ng * Ng.x);
  vec3 B = cross(Ng, T);
  vec3 nW = normalize(T * nTex.x + B * nTex.y + Ng * nTex.z);
  // 這裡是 value noise、Blender 是 Perlin，圖樣本來就對不上；門檻（Blender 0.45–0.6）放寬到 0.3–0.5，
  // 座標再平移，讓鏡頭集中的原點附近落在沙紋區，覆蓋率接近 v4（未平移時 f103 前景整片沒有沙紋）
  float zone = mapr(fbm(P * 0.02 + vec3(3.7, 8.2, 0.0), 3), 0.3, 0.5) * (1.0 - crackZone) * (1.0 - cold);
  if (zone > 0.001) {
    float e = 0.02, h0 = rippleH(P, zone);
    vec2 g = vec2(rippleH(P + vec3(e, 0, 0), zone) - h0, rippleH(P + vec3(0, e, 0), zone) - h0) / e;
    nW = normalize(nW - 1.5 * 0.2 * 0.05 * (T * g.x + B * g.y));   // ×1.5：EEVEE 版的沙紋在同幀明顯較強
  }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(nW, 0.0)).xyz);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += gEmis;');
  }, 'ground');
}

// ---------------------------------------------------------------- 建築石材（glb 內 UV 單位為公尺）
export function stoneMaterial(csm, aniso, id, size, tint, normalScale = 1.0, weathering = true) {
  const rep = (t) => { const c = t.clone(); c.repeat.set(1 / size, 1 / size); c.needsUpdate = true; return c; };
  const mat = new THREE.MeshStandardMaterial({
    map: rep(tex(id, 'diff', aniso)), roughnessMap: rep(tex(id, 'rough', aniso)),
    normalMap: rep(tex(id, 'nor_gl', aniso)), normalScale: new THREE.Vector2(normalScale, normalScale),
    color: new THREE.Color(...tint), roughness: 1, metalness: 0,
  });
  return hook(mat, csm, (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    ${weathering ? `
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.62, 0.55, 0.48), mapr(fbm(P * 0.05, 6), 0.35, 0.75));     // 大塊污漬
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.6, 0.55, 0.5), mapr(fbm(P * vec3(0.4, 0.4, 0.033), 4), 0.45, 0.7)); // 垂直流痕
    float sandLine = mapr(vWPos.y + fbm(P * 0.3, 4) * 2.0, 4.0, 0.5);                                    // 基部積沙
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.3, 0.17), sandLine);` : ''}
    diffuseColor.rgb = weather(diffuseColor.rgb, vec3(0.05, 0.035, 0.03));
  }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.35, coldBand());`);
  }, `stone-${id}-${weathering}`);
}

// ---------------------------------------------------------------- 散落岩塊（InstancedMesh，無 UV → 本地座標三向投影）
export function rockMaterial(csm, aniso) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const u = { rockD: { value: tex('worn_rock_natural_01', 'diff', aniso) },
    rockR: { value: tex('worn_rock_natural_01', 'rough', aniso) } };
  return hook(mat, csm, (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLocal;\nvarying vec3 vLocalN;\nvarying float vRnd;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLocal = position; vLocalN = normal;
        vRnd = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', `
uniform sampler2D rockD, rockR;
varying vec3 vLocal; varying vec3 vLocalN; varying float vRnd;
vec4 triplanar(sampler2D t, vec3 p, vec3 w) {
  return texture2D(t, p.yz) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z;
}`)
      .replace('#include <map_fragment>', `
  vec3 rp = (vLocal + vRnd * 37.0) / 1.2;
  vec3 tw = pow(abs(normalize(vLocalN)), vec3(4.0)); tw /= (tw.x + tw.y + tw.z);
  vec3 rc = triplanar(rockD, rp, tw).rgb * vec3(0.95, 0.72, 0.58);
  float rLum = dot(rc, vec3(0.3, 0.59, 0.11)) + 0.5 * fbm(vLocal * 3.0, 6);
  diffuseColor.rgb = weather(rc, vec3(0.05, 0.035, 0.03));
  float gRough = mix(triplanar(rockR, rp, tw).r, 0.35, coldBand());`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', `
  {  // 亮度凹凸（Blender：Bump strength 0.8、distance 0.03），以螢幕空間導數計算
    vec3 vSigmaX = dFdx(-vViewPosition), vSigmaY = dFdy(-vViewPosition);
    vec3 vN = normal;
    vec3 R1 = cross(vSigmaY, vN), R2 = cross(vN, vSigmaX);
    float fDet = dot(vSigmaX, R1) * faceDirection;
    vec2 dH = vec2(dFdx(rLum), dFdy(rLum)) * (0.8 * 0.03);   // 高度單位為公尺：strength × distance
    vec3 vGrad = sign(fDet) * (dH.x * R1 + dH.y * R2);
    normal = normalize(abs(fDet) * vN - vGrad);
  }`);
  }, 'rock');
}

export function cableMaterial(csm) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x0d0d0d, metalness: 1, roughness: 0.4 });
  return hook(mat, csm, () => {}, 'cable');
}
