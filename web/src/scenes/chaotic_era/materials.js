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
// 三層材質依坡度與地形貼圖混合：岩壁（cliff_side，側向投影、水平層理）、龜裂地殼（rock_boulder_cracked）、積沙（sandy_gravel_02）。
// maps：export_web.py 的 terrain_maps.bin（第 0、1 層 = 俯視法線 xy／積沙／凹處，第 2 層 = 可重複的龜裂網），meta 見 ground_meta.json
export const MAPS_BYTES = 2048 * 2048 * 3 * 4;
export function terrainMaps(buf, aniso) {
  const dim = Math.round(Math.sqrt(buf.byteLength / 12));
  if (dim * dim * 12 !== buf.byteLength || (dim !== 2048 && dim !== 1024)) {
    throw new Error(`terrain_maps 大小不符：${buf.byteLength} 位元組`);
  }
  const t = new THREE.DataArrayTexture(new Uint8Array(buf), dim, dim, 3);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

export function groundMaterial(csm, aniso, maps, meta) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  // 各向異性 8：地面多為掠射角，16 與 8 在畫面上看不出差別
  const a = Math.min(8, aniso);
  const u = {
    sandD: { value: tex('sandy_gravel_02', 'diff', a) }, sandN: { value: tex('sandy_gravel_02', 'nor_gl', a) },
    crustD: { value: tex('rock_boulder_cracked', 'diff', a) }, crustN: { value: tex('rock_boulder_cracked', 'nor_gl', a) },
    cliffD: { value: tex('cliff_side', 'diff', a) }, cliffN: { value: tex('cliff_side', 'nor_gl', a) },
    tMaps: { value: maps },
    uMapSize: { value: new THREE.Vector3(2 * meta.half[0], 2 * meta.half[1], meta.crack_tile) },
  };
  Object.assign(u, { uContact: contact.map, uContactHalf: contact.half, uContactOn: contact.on });
  return hook(mat, csm, (shader) => {
    Object.assign(shader.uniforms, u);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', `
uniform sampler2D uContact; uniform float uContactHalf, uContactOn;
uniform sampler2D sandD, sandN, crustD, crustN, cliffD, cliffN;
uniform highp sampler2DArray tMaps; uniform vec3 uMapSize;
// 取樣一層貼圖（顏色＋法線）並依權重 w 累加，w = 0 不取樣。p 為世界公尺、px / py 為其螢幕導數；貼圖轉 ang、一張 size 公尺。
// 尺度必須是常數：把 size 寫成隨相機距離變化的話，鏡頭一動貼圖就在地面上滑動。法線轉回世界軸向後才能混合
void layer(sampler2D tD, sampler2D tN, vec2 p, vec2 px, vec2 py, float ang, float size, vec2 off, float w, inout vec3 c, inout vec3 n) {
  if (w <= 0.0) return;
  mat2 R = rot2(ang); vec2 uv = R * p / size + off, dx = R * px / size, dy = R * py / size;
  c += w * textureGrad(tD, uv, dx, dy).rgb;
  vec3 t = textureGrad(tN, uv, dx, dy).rgb * 2.0 - 1.0;
  n += w * vec3(rot2(-ang) * t.xy, t.z);
}
// 風紋（Blender Wave：bands X、scale 0.9、distortion 6）高度沿 x 的斜率；扭曲項變化慢，斜率只取主波
float rippleSlope(vec3 p) { return 9.0 * cos(p.x * 18.0 + 6.0 * (fbm(p * 0.9, 3) * 2.0 - 1.0)); }`)
      .replace('#include <map_fragment>', `
  vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);          // Blender 座標（Z 向上）
  float dist = length(vWPos - cameraPosition), pxl = max(length(dFdx(P.xy)), length(dFdy(P.xy)));
  // --- 俯視地形圖：近圖 6 cm、中圖 1.5 m 一格；網格頂點間的溝與階在這裡補回來
  float ext = max(abs(P.x), abs(P.y));
  float inNear = 1.0 - smoothstep(0.80, 0.97, ext * 2.0 / uMapSize.y), inMid = 1.0 - smoothstep(0.80, 0.97, ext * 2.0 / uMapSize.x);
  vec4 tm = mix(texture(tMaps, vec3(P.xy / uMapSize.x + 0.5, 0.0)), texture(tMaps, vec3(P.xy / uMapSize.y + 0.5, 1.0)), inNear);
  vec3 nMap = vec3(tm.x * 2.0 - 1.0, 0.0, -(tm.y * 2.0 - 1.0)); nMap.y = sqrt(max(1.0 - dot(nMap, nMap), 0.02));
  vec3 Ng = normalize(mix(normalize(vWNormal), nMap, inMid));
  float relief = mix(0.5, tm.w, inMid), openness = mapr(relief, 0.22, 0.62);
  // --- 分層：坡度 → 岩壁；淤積與凹處 → 沙；其餘是地殼
  float n1 = fbm(P * 0.11, 4), n2 = fbm(vec3(P.xy * 0.011, 3.0), 4);
  float slope = 1.0 - Ng.y;
  float rock = smoothstep(0.035, 0.16, slope + (n1 - 0.5) * 0.10 + (relief - 0.5) * 0.12);
  float sand = mapr(tm.z * inMid + (n1 - 0.5) * 1.1 + (n2 - 0.5) * 1.3, 0.06, 0.42) * (1.0 - rock);
  float farT = smoothstep(25.0, 160.0, dist);          // 遠處淡到放大的同一張圖，不露重複；兩個尺度都固定
  // --- 沙
  float vari = mapr(n1, 0.35, 0.65);
  vec2 dPx = dFdx(P.xy), dPy = dFdy(P.xy);
  vec3 cSand = vec3(0.0), nSand = vec3(0.0), cCrust = vec3(0.0), nCrust = vec3(0.0), cRock = vec3(0.0), tRock = vec3(0.0);
  if (sand > 0.0) {
    layer(sandD, sandN, P.xy, dPx, dPy, 0.0, 2.53, vec2(0.0), 1.0 - vari, cSand, nSand);
    layer(sandD, sandN, P.xy, dPx, dPy, 0.9, 7.84, vec2(0.37, 0.71), vari, cSand, nSand);
    cSand *= vec3(1.42, 1.16, 0.90);
  }
  // --- 地殼
  float kMix = 0.25 + 0.5 * vari;
  layer(crustD, crustN, P.xy, dPx, dPy, 0.4, 2.6, vec2(0.0), (1.0 - farT) * (1.0 - kMix), cCrust, nCrust);
  layer(crustD, crustN, P.xy, dPx, dPy, 2.0, 8.7, vec2(0.0), (1.0 - farT) * kMix, cCrust, nCrust);
  layer(crustD, crustN, P.xy, dPx, dPy, 2.0, 41.0, vec2(0.0), farT, cCrust, nCrust);
  cCrust *= vec3(0.62, 0.58, 0.55);
  // --- 岩壁：沿較陡的水平軸側投影，v = 高度，層理保持水平
  vec2 sw = pow(abs(Ng.zx) + 1e-3, vec2(4.0)); sw /= sw.x + sw.y;       // x：法線朝北南（投影到 x-z）、y：朝東西
  vec2 pX = vec2(P.x, P.z + 0.35 * n1), pY = vec2(P.y, pX.y), xx = dFdx(pX), xy = dFdy(pX), yx = dFdx(pY), yy = dFdy(pY);
  if (rock > 0.0) {
    layer(cliffD, cliffN, pX, xx, xy, 0.0, 3.4, vec2(0.0), sw.x * (1.0 - farT), cRock, tRock);
    layer(cliffD, cliffN, pY, yx, yy, 0.0, 3.4, vec2(0.31), sw.y * (1.0 - farT), cRock, tRock);
    layer(cliffD, cliffN, pX, xx, xy, 0.0, 27.0, vec2(0.0), sw.x * farT, cRock, tRock);
    layer(cliffD, cliffN, pY, yx, yy, 0.0, 27.0, vec2(0.31), sw.y * farT, cRock, tRock);
    cRock = mix(vec3(lum3(cRock)), cRock, 0.55) * vec3(1.02, 0.88, 0.76);  // 原圖偏橘紅，收斂成赭褐
    // 大尺度岩層：整座山同一高度同一色帶；遠處淡到較寬的一組
    float farS = smoothstep(300.0, 2500.0, dist), zS = P.z + 6.0 * n2;
    float strata = farS < 1.0 ? fbm(vec3(P.xy * 0.004, zS * 0.55), 4) : 0.0;
    if (farS > 0.0) strata = mix(strata, fbm(vec3(P.xy * 0.004, zS * 0.07), 4), farS);
    cRock *= mix(vec3(0.60, 0.55, 0.52), vec3(1.30, 1.20, 1.06), mapr(strata, 0.33, 0.67));
  }
  // --- 龜裂網：板塊深淺不一、縫裡暗。寬度下限取像素大小並等比例變淡，遠處不閃
  vec4 ck = texture(tMaps, vec3(P.xy / uMapSize.z, 2.0));
  float cellPx = pxl * ${(16 / 48).toFixed(4)};
  float e1 = ck.x * 0.25, e2 = ck.y * 0.25;
  float crackZone = mapr(n2 + 0.35 * (n1 - 0.5), 0.36, 0.52) * (1.0 - rock);
  float cw = 0.010 + 0.022 * n1;
  float line1 = (1.0 - smoothstep(cw * 0.4, max(cw, cellPx), e1)) * min(1.0, cw / max(cellPx, 1e-4));
  float line2 = (1.0 - smoothstep(0.02, max(0.06, cellPx * 4.0), e2)) * min(1.0, 0.06 / max(cellPx * 4.0, 1e-4));
  float cracks = max(line1, 0.55 * line2 * mapr(n1, 0.45, 0.6)) * crackZone * (1.0 - 0.8 * sand);
  cCrust *= mix(1.0, 0.80 + 0.40 * ck.z, crackZone) * mix(1.0, 0.92 + 0.16 * ck.w, crackZone);
  // --- 混合：地殼與沙以貼圖明暗當高度，沙先填低處
  sand = smoothstep(0.25, 0.75, sand + (0.5 - mapr(lum3(cCrust), 0.05, 0.30)) * 0.55 * sand * (1.0 - sand) * 4.0);
  vec3 col = mix(cCrust, cSand, sand);
  col = mix(col, cRock, rock);
  col *= mix(vec3(1.10, 1.02, 0.94), vec3(0.72, 0.66, 0.62), mapr(fbm(P * 0.004, 4), 0.3, 0.7));   // 250 m 尺度色調起伏
  float streak = fbm(vec3(rot2(0.35) * P.xy * vec2(0.09, 0.55), 2.0), 3);     // 風吹走細沙的長條
  col *= mix(1.0, mix(0.80, 1.14, mapr(streak, 0.3, 0.7)), 1.0 - rock);
  col *= mix(0.50, 1.18, openness) * (1.0 - 0.80 * cracks);                  // 稜線亮、溝與縫暗
  float cold = coldBand(), hot = hotBand();
  // 岩塊落地陰影：俯視烘的岩塊投影（模糊後），岩塊邊的地面變暗，不再像浮在地上
  vec2 cuv = vWPos.xz / (2.0 * uContactHalf) + 0.5;
  float occ = 0.0;
  if (all(greaterThan(cuv, vec2(0.0))) && all(lessThan(cuv, vec2(1.0)))) occ = texture2D(uContact, cuv).r * uContactOn;
  float frost = 0.0;
  if (cold > 0.0) {   // 霜：朝上的面與凹處先積，陡壁露出岩層
    float cavity = 0.5 * (1.0 - openness) + 0.5 * (1.0 - mapr(lum3(col), 0.04, 0.28));
    frost = frostCover(P, 0.88 * smoothstep(0.60, 0.97, Ng.y), cavity * 0.8 + 0.35 * fbm(vec3(rot2(0.35) * P.xy * vec2(0.25, 1.1), 7.0), 3)) * (1.0 - 0.85 * cracks);
  }
  col = mix(col, vec3(0.055, 0.042, 0.036) * (0.4 + 0.7 * lum3(col) / 0.2), hot);   // 焦黑但保留地面紋理
  diffuseColor.rgb = mix(col, frostCol(P) * mix(0.75, 1.0, openness), frost) * (1.0 - 0.72 * occ);
  float gRough = mix(mix(0.92, 0.97, sand), 0.86, rock);
  // 冰面：多數是粉霜（粗糙），零星亮冰
  if (frost > 0.0) gRough = mix(gRough, mix(0.85, 0.28, mapr(fbm(P * 0.45 + 40.0, 4), 0.56, 0.68)), frost);
  gRough = max(gRough, 0.85 * smoothstep(30.0, 250.0, dist));   // 遠處法線細於像素，光滑面會閃成亮點
  // 熔岩：沿同一張龜裂網（e1 主縫、e2 細縫）。寬度、亮度隨位置變化，部分區域已冷卻；中心橙黃、邊緣暗紅。
  // 陡壁上少，寬度下限取像素大小並等比例降低亮度：遠處不閃爍、也不會變成滿地亮點
  vec3 gEmis = vec3(0.0);
  if (hot > 0.001) {
    float heatN = mapr(fbm(P * 0.045 + 3.0, 4), 0.38, 0.66);
    float wd = 0.004 + 0.022 * fbm(P * 0.9 + 9.0, 3) * heatN;
    float wm = max(cellPx, 0.014);   // 龜裂網一格像素 0.008：比這細的縫取樣時會斷成一點一點
    float c1 = (1.0 - smoothstep(0.0, max(wd, wm), e1)) * min(1.0, 1.4 * wd / wm);
    float px2 = cellPx * 4.0, c2 = (1.0 - smoothstep(0.0, max(0.02, px2), e2)) * min(1.0, 0.02 / max(px2, 1e-4));
    float glow = exp(-e1 * 22.0) * 0.02 * step(e1, 0.249);                    // 裂縫旁被烤紅的岩殼
    float I = (c1 + 0.22 * c2 * heatN + glow) * (0.12 + 0.88 * heatN) * hot * (1.0 - 0.75 * rock) * inMid;
    gEmis = mix(vec3(0.9, 0.10, 0.006), vec3(1.0, 0.52, 0.07), smoothstep(0.15, 0.7, c1 * heatN)) * I * 12.0;
  }
  // --- 法線：俯視貼圖的切線 = 東、副切線 = 北；岩壁的切線 = 水平、副切線 = 朝上
  vec3 T = normalize(vec3(1, 0, 0) - Ng * Ng.x), B = cross(Ng, T);
  vec3 nTop = mix(nCrust, nSand, sand);
  vec3 dTop = (T * nTop.x + B * nTop.y) * mix(mix(1.15, 1.0, sand), 0.7, frost) * (1.0 - 0.55 * smoothstep(8.0, 60.0, dist));   // 低角度太陽下太強會碎成黑白雜點
  vec3 dSide = (vec3(sw.x, 0.0, -sw.y) * tRock.x + vec3(0, 1, 0) * tRock.y) * mix(2.2, 1.4, frost);
  vec3 nW = normalize(Ng + mix(dTop, dSide, rock));
  if (dist < 40.0 && crackZone > 0.0) {   // 板塊邊緣下彎：對龜裂網的高度取差分
    vec2 e = vec2(max(0.03, pxl), 0.0);
    vec2 g = vec2(textureLod(tMaps, vec3((P.xy + e.xy) / uMapSize.z, 2.0), 0.0).x - textureLod(tMaps, vec3((P.xy - e.xy) / uMapSize.z, 2.0), 0.0).x,
                  textureLod(tMaps, vec3((P.xy + e.yx) / uMapSize.z, 2.0), 0.0).x - textureLod(tMaps, vec3((P.xy - e.yx) / uMapSize.z, 2.0), 0.0).x);
    nW = normalize(nW - (T * g.x + B * g.y) * exp(-e1 * 38.0) * 2.4 * crackZone * (1.0 - 0.7 * sand) * (1.0 - smoothstep(20.0, 40.0, dist)));
  }
  float zone = sand * (1.0 - 0.45 * cold) * (1.0 - smoothstep(40.0, 90.0, dist));   // 風紋只在積沙上（冰封後仍在）
  if (zone > 0.01) nW = normalize(nW - 0.010 * zone * rippleSlope(P) * T);`)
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
  const u = { rockD: { value: tex('rock_face_03', 'diff', aniso) },
    rockR: { value: tex('rock_face_03', 'rough', aniso) } };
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

// C8：巨擺多股粗麻繩（原著第 4 章「一大束繩索」）：粗糙纖維棕褐＋細絞紋凹凸，隨溫度結霜／焦黑
export function cableMaterial(csm) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x4a3826, metalness: 0, roughness: 0.92 });
  return hook(mat, csm, (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
  float rFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float twist = 0.5 + 0.5 * sin(P.z * 14.0 + P.x * 8.0 + fbm(P * 3.0, 3) * 4.0);
    diffuseColor.rgb *= 0.68 + 0.52 * twist;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.04, 0.03, 0.025), hotBand());
    rFrost = frostCover(P, 0.5, 0.6);
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), rFrost);
  }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.65, rFrost);`);
  }, 'hemp-rope');
}

// 金字塔洞門與乾倉門洞深暗石口
export function portalVoidMaterial(csm) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x0b0908, metalness: 0, roughness: 0.96 });
  return hook(mat, csm, () => {}, 'portal-void');
}

// C8：觀星台青銅器（墨子雙殼大銅球、外環與望遠鏡）：暗褐鏽青銅，隨溫度結霜／焦黑
export function bronzeMaterial(csm) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x4d3d24, metalness: 0.72, roughness: 0.46 });
  return hook(mat, csm, (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
  float bFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float pat = mapr(fbm(P * 0.45, 4), 0.35, 0.72);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.24, 0.20), pat * 0.45);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08, 0.04, 0.03), hotBand() * 0.8);
    bFrost = frostCover(P, smoothstep(-0.1, 0.85, normalize(vWNormal).y), 0.4);
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), bFrost);
  }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.62, bFrost);`);
  }, 'bronze-obs');
}

// C7：隨溫度變化的湖泊（第 4、12 章）：恆紀元是反映天空的晶瑩鏡面水體；嚴寒結成落滿沙塵的暗裂冰面融入荒原；
// 巨日酷熱蒸發乾涸成龜裂暗泥床（搭配 novel_fx 的雪白水蒸氣雲）
export function lakeMaterial(csm) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x0e1820, metalness: 0.05, roughness: 0.08 });
  return hook(mat, csm, (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
  float lRough = 0.08, lSpec = 1.0;
  vec3 lNormal = vec3(0.0, 1.0, 0.0), lEmis = vec3(0.0);
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float ice = smoothstep(-0.22, -0.68, uTemp);
    float deepIce = smoothstep(-0.55, -1.08, uTemp);
    float dry = smoothstep(0.22, 0.62, uTemp);
    float water = (1.0 - ice) * (1.0 - dry);
    float t = uDust.z * 6.0;
    // 液態水：深色清澈湖面＋微風細波法線＋強烈天空鏡面反射
    vec3 waterCol = vec3(0.025, 0.048, 0.068);
    float w1 = fbm(vec3(P.xy * 0.22 + vec2(t * 0.35, -t * 0.2), t * 0.08), 3);
    float w2 = fbm(vec3(P.xy * 0.65 - vec2(t * 0.25, t * 0.4), t * 0.12), 3);
    vec2 rip = vec2(w1 - 0.5, w2 - 0.5) * 0.075 * water;
    // 冰封湖面：裂冰混合風吹沙塵，極寒時與周圍荒原融為一體
    float iceN = fbm(P * 0.14, 4);
    float dustCover = mix(0.32, 0.78, deepIce) * (0.65 + 0.55 * iceN);
    vec3 iceBase = mix(vec3(0.46, 0.56, 0.66), vec3(0.30, 0.22, 0.16), dustCover);
    // 酷熱乾涸泥床：暗褐龜裂泥鹼，極高溫裂縫隱約泛紅
    float mudN = fbm(P * 0.25 + 4.0, 4);
    float ck = 1.0 - smoothstep(0.0, 0.08, voronoiEdge(P.xy * 0.32 + mudN * 0.5));
    vec3 dryCol = mix(vec3(0.18, 0.13, 0.09), vec3(0.05, 0.035, 0.03), ck * 0.75);
    dryCol = mix(dryCol, vec3(0.045, 0.035, 0.03), hotBand() * 0.6);
    diffuseColor.rgb = mix(mix(waterCol, iceBase, ice), dryCol, dry);
    lRough = mix(mix(0.06 + 0.05 * w1, mix(0.35, 0.82, dustCover), ice), 0.92, dry);
    lNormal = normalize(vec3(rip.x, 1.0, rip.y));
    // 鏡面湖水額外補菲涅耳天空反射（讓低俯角從原點看過去呈「晶瑩閃亮的鏡面」）
    if (water > 0.01) {
      vec3 V = normalize(cameraPosition - vWPos);
      vec3 R = reflect(-V, lNormal);
      float F = 0.04 + 0.96 * pow(1.0 - clamp(dot(V, lNormal), 0.0, 1.0), 4.0);
      vec3 refl = textureLod(uSkyCube, vec3(R.x, max(R.y, 0.02), R.z), 0.0).rgb;
      lEmis += refl * F * water * 0.72;
    }
    lEmis += vec3(0.85, 0.14, 0.015) * ck * smoothstep(0.45, 0.85, uTemp) * dry * 1.4;
  }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = lRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(lNormal, 0.0)).xyz);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += lEmis;');
  }, 'lake');
}

// C9：曠野枯樹（灰褐風化老木，隨溫度結霜／焦黑）
export function woodMaterial(csm) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x3b2f24, metalness: 0, roughness: 0.92 });
  return hook(mat, csm, (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
  float wFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float bark = fbm(vec3(P.xy * 6.0, P.z * 1.4), 4);
    diffuseColor.rgb *= 0.65 + 0.75 * bark;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.025, 0.02), hotBand());
    wFrost = frostCover(P, smoothstep(-0.1, 0.85, normalize(vWNormal).y), 0.55);
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), wFrost);
  }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.65, wFrost);`);
  }, 'dead-wood');
}

// C9：廢棄脫水人皮卷（乾纖維羊皮紙質色調＋細皺紋，隨溫度結霜／焦黑）
export function dryFiberMaterial(csm) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x7a6248, metalness: 0, roughness: 0.88, side: THREE.DoubleSide });
  return hook(mat, csm, (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
  float fFrost = 0.0;
  {
    vec3 P = vec3(vWPos.x, -vWPos.z, vWPos.y);
    float grain = fbm(P * 8.0, 4);
    diffuseColor.rgb *= 0.72 + 0.55 * grain;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.04, 0.03, 0.025), hotBand());
    fFrost = frostCover(P, smoothstep(0.0, 0.9, abs(normalize(vWNormal).y)), 0.5);
    diffuseColor.rgb = mix(diffuseColor.rgb, frostCol(P), fFrost);
  }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.62, fFrost);`);
  }, 'dry-fiber');
}
