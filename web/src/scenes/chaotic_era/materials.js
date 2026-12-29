// 亂紀元材質：以 MeshStandardMaterial 為底，onBeforeCompile 注入與 Blender 版（blender/scenes/chaotic_era/build.py）
// 相同的貼圖混合、風化與溫度效果。座標：three.js Y 向上；Blender 的世界 (x, y) = three (x, -z)。
import * as THREE from 'three';
import { tex, hook as baseHook } from '../../engine/shaderlib.js';

// 地表溫度（結霜／焦黑／熔岩），本場景所有材質共用
export const temp = { value: 0 };
// 近地沙塵（與 engine/sky.js 的 uDust 同一組數值）、岩塊落地陰影（index.js 啟動時烘一次）
export const dust = { value: new THREE.Vector4(0, 80, 0, 0) };
export const contact = { map: { value: null }, half: { value: 64 }, on: { value: 1 } };
const TEMP = {
  uniforms: { uTemp: temp, uDust: dust },
  glsl: /* glsl */ `uniform float uTemp; uniform vec4 uDust;
// 溫度 → 冰封程度、灼燒程度（與 temperature_bands 相同區間）
float coldBand() { return mapr(uTemp, -0.3, -1.2); }
float hotBand() { return mapr(uTemp, 0.25, 0.65); }
// 霜：先積在朝上、凹處與雜訊較高的地方，完全冰封時仍露出約兩成原本的材質（全白一片會失去質感）
// up = 朝上程度、cavity = 0~1 凹處；回傳覆蓋率
float frostCover(vec3 P, float up, float cavity) {
  float cold = coldBand(); if (cold <= 0.0) return 0.0;
  float n = 0.55 * fbm(P * 0.35, 4) + 0.45 * fbm(P * 2.7 + 11.0, 3);
  float v = 0.42 * n + 0.30 * cavity + 0.40 * up;
  return smoothstep(1.02 - 0.62 * cold, 1.22 - 0.62 * cold, v + 0.12) * min(1.0, cold * 3.0);
}
vec3 frostCol(vec3 P) { return mix(vec3(0.50, 0.62, 0.74), vec3(0.84, 0.89, 0.93), fbm(P * 0.9 + 5.0, 4)); }
float lum3(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`,
  // 空氣透視：整層薄霧（uHazeLength）＋近地沙塵（指數高度分布的解析積分，濃度隨大尺度雜訊起伏）。顏色取視線方向的天空，
  // 地平線以下取地平線（y = 0）：與 sky.js 在地平線的沙塵色相同，遠景沒有切邊
  fog: /* glsl */ `
{
  vec3 toFrag = vWPos - cameraPosition; float fd = length(toFrag); vec3 fdir = toFrag / fd;
  float hx = toFrag.y / uDust.y;
  float hInt = abs(hx) < 1e-3 ? 1.0 : (1.0 - exp(-hx)) / hx;
  float tau = uDust.x * fd * exp(-max(cameraPosition.y, 0.0) / uDust.y) * hInt * (0.55 + 0.9 * vnoise(vec3(vWPos.xz * 0.006, uDust.z)));
  vec3 fc = textureLod(uSkyCube, vec3(fdir.x, max(fdir.y, 0.0), fdir.z), 0.0).rgb;
  gl_FragColor.rgb = mix(fc, gl_FragColor.rgb, exp(-fd / uHazeLength - tau));
}`,
};
const hook = (mat, csm, fn, key) => baseHook(mat, csm, fn, key, TEMP);

// ---------------------------------------------------------------- 地表
export function groundMaterial(csm, aniso) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const u = {
    sandD: { value: tex('sandy_gravel_02', 'diff', aniso) }, sandR: { value: tex('sandy_gravel_02', 'rough', aniso) },
    sandN: { value: tex('sandy_gravel_02', 'nor_gl', aniso) },
    dryD: { value: tex('dry_ground_01', 'diff', aniso) }, dryR: { value: tex('dry_ground_01', 'rough', aniso) },
    dryN: { value: tex('dry_ground_01', 'nor_gl', aniso) },
  };
  Object.assign(u, { uContact: contact.map, uContactHalf: contact.half, uContactOn: contact.on });
  return hook(mat, csm, (shader) => {
    Object.assign(shader.uniforms, u);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', `
uniform sampler2D uContact; uniform float uContactHalf, uContactOn;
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
  // 中尺度（1~10 m）的明暗與色相起伏：風把細沙吹成淺色條、露出深色硬地
  float streak = fbm(vec3(rot2(0.35) * P.xy * vec2(0.09, 0.55), 2.0), 4);
  col *= mix(vec3(0.74, 0.70, 0.68), vec3(1.16, 1.12, 1.05), mapr(streak, 0.3, 0.7));
  col *= 0.82 + 0.36 * fbm(P * 7.0, 3);                    // 分米級碎屑
  // 岩塊落地陰影：俯視烘的岩塊投影（模糊後），岩塊邊的地面變暗，不再像浮在地上
  vec2 cuv = vWPos.xz / (2.0 * uContactHalf) + 0.5;
  float occ = 0.0;
  if (all(greaterThan(cuv, vec2(0.0))) && all(lessThan(cuv, vec2(1.0)))) occ = texture2D(uContact, cuv).r * uContactOn;
  float cavity = 1.0 - mapr(lum3(col), 0.08, 0.34);
  float frost = frostCover(P, 0.88, cavity * 0.8 + 0.35 * fbm(vec3(rot2(0.35) * P.xy * vec2(0.25, 1.1), 7.0), 3));
  col = mix(col, vec3(0.055, 0.042, 0.036) * (0.4 + 0.7 * lum3(col) / 0.2), hot);   // 焦黑但保留地面紋理
  diffuseColor.rgb = mix(col, frostCol(P), frost) * (1.0 - 0.72 * occ);
  // 冰面：多數是粉霜（粗糙），零星亮冰
  gRough = mix(gRough, mix(0.85, 0.28, mapr(fbm(P * 0.45 + 40.0, 4), 0.56, 0.68)), frost);
  gRough = max(gRough, 0.85 * smoothstep(30.0, 250.0, length(vWPos - cameraPosition)));   // 遠處法線細於像素，光滑面會閃成亮點
  // 熔岩裂縫：扭曲座標上的 Voronoi 格邊
  // uTemp 是 uniform，分支一致；不熱時省掉 2 組 fbm＋Voronoi（剖析：地面 shader 佔 1080p 每幀 ~9 ms）
  vec3 gEmis = vec3(0.0);
  if (hot > 0.001) {
    vec2 warp = vec2(fbm(P * 0.6, 4), fbm(P * 0.6 + 31.0, 4));
    // 裂縫寬度、亮度隨位置變化，部分區域已冷卻；另疊一層細裂。中心橙黃、邊緣暗紅（溫度梯度）。
    // 寬度下限取像素大小並等比例降低亮度：遠處不閃爍、也不會變成滿地亮點
    float heatN = mapr(fbm(P * 0.045 + 3.0, 4), 0.38, 0.66);
    vec2 cp = (P.xy + warp * 1.6) * 0.35;
    float px = length(fwidth(P.xy)) * 0.35, wd = 0.004 + 0.022 * fbm(P * 0.9 + 9.0, 3) * heatN;
    float e1 = voronoiEdge(cp), a1 = min(1.0, wd / max(px, 1e-4));
    float c1 = (1.0 - smoothstep(0.0, max(wd, px), e1)) * a1;
    float px2 = px * 3.3, e2 = voronoiEdge(cp * 3.3 + warp), c2 = (1.0 - smoothstep(0.0, max(0.02, px2), e2)) * min(1.0, 0.02 / max(px2, 1e-4));
    float glow = exp(-e1 * 22.0) * 0.02;                    // 裂縫旁被烤紅的岩殼
    float I = (c1 + 0.22 * c2 * heatN + glow) * (0.12 + 0.88 * heatN) * hot;
    gEmis = mix(vec3(0.9, 0.10, 0.006), vec3(1.0, 0.52, 0.07), smoothstep(0.15, 0.7, c1 * heatN)) * I * 12.0;
  }
  // 法線：照片 normal map（切線 = Blender +X、副切線 = Blender +Y = three -Z），再疊沙紋凹凸
  vec3 Ng = normalize(vWNormal);
  vec3 T = normalize(vec3(1, 0, 0) - Ng * Ng.x);
  vec3 B = cross(Ng, T);
  vec3 nW = normalize((T * nTex.x + B * nTex.y) * mix(1.7, 0.9, frost) + Ng * nTex.z);
  // 這裡是 value noise、Blender 是 Perlin，圖樣本來就對不上；門檻（Blender 0.45–0.6）放寬到 0.3–0.5，
  // 座標再平移，讓鏡頭集中的原點附近落在沙紋區，覆蓋率接近 v4（未平移時 f103 前景整片沒有沙紋）
  float zone = mapr(fbm(P * 0.02 + vec3(3.7, 8.2, 0.0), 3), 0.3, 0.5) * (1.0 - crackZone) * (1.0 - 0.45 * cold);   // 冰封後沙紋仍在（積霜的風紋）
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
  float sFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    ${weathering ? `
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.62, 0.55, 0.48), mapr(fbm(P * 0.05, 6), 0.35, 0.75));     // 大塊污漬
    diffuseColor.rgb *= mix(vec3(1.0), vec3(0.6, 0.55, 0.5), mapr(fbm(P * vec3(0.4, 0.4, 0.033), 4), 0.45, 0.7)); // 垂直流痕
    float sandLine = mapr(vWPos.y + fbm(P * 0.3, 4) * 2.0, 4.0, 0.5);                                    // 基部積沙
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.3, 0.17), sandLine);` : ''}
    vec3 Nw = normalize(vWNormal);
    ${weathering ? `
    // 風化：階面與樑頂積沙（朝上的面）、一塊塊石材深淺不一、崩落的淺色斷面、棱邊下方的雨痕
    float block = hash13(floor(vec3(P.xy / 3.0, P.z / 1.5) + 0.01));
    diffuseColor.rgb *= 0.78 + 0.44 * block;
    float chip = mapr(fbm(P * 1.3 + 50.0, 4), 0.60, 0.68);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.55 + vec3(0.03, 0.02, 0.01), chip * 0.6);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.46, 0.30, 0.18), smoothstep(0.6, 0.95, Nw.y) * (0.45 + 0.55 * mapr(fbm(P * 0.8, 3), 0.35, 0.6)));` : ''}
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.055, 0.042, 0.036) * (0.5 + 2.0 * lum3(diffuseColor.rgb)), hotBand());
    sFrost = frostCover(P, smoothstep(-0.1, 0.9, Nw.y), 1.0 - mapr(lum3(diffuseColor.rgb), 0.05, 0.4));
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), sFrost);
  }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.6, sFrost);`);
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
      .replace('#include <common>', '#include <common>\nvarying vec3 vLocal;\nvarying vec3 vLocalN;\nvarying float vRnd;\nvarying float vBase;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLocal = position; vLocalN = normal;
        vRnd = fract(sin(dot(instanceMatrix[3].xyz, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
        vBase = (mat3(instanceMatrix) * position).y;   // 相對岩塊落地點的高度（公尺）`);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', `
uniform sampler2D rockD, rockR;
varying vec3 vLocal; varying vec3 vLocalN; varying float vRnd; varying float vBase;
vec4 triplanar(sampler2D t, vec3 p, vec3 w) {
  return texture2D(t, p.yz) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z;
}`)
      .replace('#include <map_fragment>', `
  vec3 rp = (vLocal + vRnd * 37.0) / 1.2;
  vec3 tw = pow(abs(normalize(vLocalN)), vec3(4.0)); tw /= (tw.x + tw.y + tw.z);
  vec3 rc = triplanar(rockD, rp, tw).rgb * vec3(0.95, 0.72, 0.58);
  vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y), Nw = normalize(vWNormal);
  // 層理（沉積岩水平紋）＋大小兩級凹凸；每塊岩石深淺與色相不同
  float strata = fbm(vec3(vLocal.xy * 0.7, vLocal.z * 9.0 + vRnd * 20.0), 4);
  float rLum = 0.8 * dot(rc, vec3(0.3, 0.59, 0.11)) + 0.7 * fbm(vLocal * 3.0, 6) + 0.6 * fbm(vLocal * 11.0 + 4.0, 4) + 0.5 * strata;
  rc *= mix(vec3(0.72, 0.66, 0.64), vec3(1.18, 1.08, 0.98), vRnd) * mix(0.66, 1.22, mapr(strata, 0.3, 0.7));
  rc *= mix(0.6, 1.0, mapr(fbm(vLocal * 5.0 + 8.0, 4), 0.32, 0.52));                                   // 凹處積垢
  float sand = max(smoothstep(0.55, 0.95, Nw.y) * 0.75 * mapr(fbm(P * 1.6, 4), 0.35, 0.6),              // 頂面積沙
                   mapr(vBase + 0.35 * fbm(P * 2.5, 3), 0.42, 0.12) * 0.85);                            // 落地處埋沙
  rc = mix(rc, vec3(0.27, 0.17, 0.11), sand);
  rc = mix(rc, vec3(0.055, 0.042, 0.036) * (0.5 + 2.0 * lum3(rc)), hotBand());
  float rFrost = frostCover(P, smoothstep(-0.15, 0.85, Nw.y), 1.0 - mapr(rLum, 0.7, 1.4));
  diffuseColor.rgb = mix(rc, frostCol(P), rFrost);
  float gRough = mix(triplanar(rockR, rp, tw).r, 0.6, rFrost);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', `
  {  // 亮度凹凸（Blender：Bump strength 0.8、distance 0.03），以螢幕空間導數計算
    vec3 vSigmaX = dFdx(-vViewPosition), vSigmaY = dFdy(-vViewPosition);
    vec3 vN = normal;
    vec3 R1 = cross(vSigmaY, vN), R2 = cross(vN, vSigmaX);
    float fDet = dot(vSigmaX, R1) * faceDirection;
    vec2 dH = vec2(dFdx(rLum), dFdy(rLum)) * 0.045 * (1.0 - smoothstep(0.03, 0.12, length(fwidth(vLocal))));   // 像素大於紋理時淡出，遠處小石不閃爍
    // 高度單位為公尺（Blender 0.8 × 0.03；加強到 0.045，岩面原本像塑膠）
    vec3 vGrad = sign(fDet) * (dH.x * R1 + dH.y * R2);
    normal = normalize(abs(fDet) * vN - vGrad);
  }`);
  }, 'rock');
}

export function cableMaterial(csm) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x0d0d0d, metalness: 1, roughness: 0.4 });
  return hook(mat, csm, () => {}, 'cable');
}
