// 建築風化：城樓與鼓樓的照片貼圖材質（glTF 匯入的 MeshStandardMaterial）依世界座標疊加
//   1. 大尺度色差（3 m 與 16 m 兩個尺度）：貼圖每 1~4 m 重複一次，遠處 mipmap 平均後整面是同一個顏色
//   2. 牆腳髒污：離下方台面（meta.levels）0.4~1.3 m（× max(grime, 1)）內壓暗偏褐（雨水濺泥、積塵），上緣不規則
//   3. 雨痕：牆面在上方台緣下幾公尺內的垂直暗紋
//   4. 朝上面的積塵（台面、瓦面、欄杆頂）：混入黃土色
//   5. 夯層（只有夯土）：每 0.11 m 一層、每 2.6 m 一版，各自略深略淺；一層不到兩個像素時淡出，遠處不出摩爾紋
// 2、3 以世界座標的水平分量 (x, z) 取樣，不依賴法線：圓柱上也不會混疊
// 不需要的材質（人物、旗、青銅）不在 WEATHER 表內，維持原樣。本檔不匯入 three，給 scripts/test_hc_figures.mjs 直接讀表。

// 各材質的強度：macro 色差、grime 牆腳髒污（> 1 時髒污帶加高，夯土牆腳在 1.2 m 高的包磚台基之上）、
// streak 雨痕、dust 積塵；lifts 夯層
export const WEATHER = {
  RammedEarth: { macro: 0.45, grime: 1.6, streak: 1.0, dust: 0.3, lifts: true },
  GreyBrick: { macro: 0.22, grime: 1.0, streak: 0.6, dust: 0.5 },
  Paving: { macro: 0.24, grime: 0.0, streak: 0.0, dust: 0.6 },
  Wood: { macro: 0.18, grime: 0.6, streak: 0.3, dust: 0.5 },
  LacquerRed: { macro: 0.14, grime: 0.6, streak: 0.3, dust: 0.5 },
  LacquerBlack: { macro: 0.10, grime: 0.3, streak: 0.0, dust: 0.4 },
  RoofTiles: { macro: 0.30, grime: 0.0, streak: 0.0, dust: 0.35 },
  ClockStone: { macro: 0.22, grime: 1.0, streak: 0.6, dust: 0.5 },
  ClockWood: { macro: 0.18, grime: 0.6, streak: 0.3, dust: 0.5 },
  ClockRoof: { macro: 0.30, grime: 0.0, streak: 0.0, dust: 0.35 },
  ClockRidge: { macro: 0.20, grime: 0.0, streak: 0.0, dust: 0.3 },
  ClockColumn: { macro: 0.14, grime: 0.6, streak: 0.3, dust: 0.5 },
  ClockLacquer: { macro: 0.10, grime: 0.0, streak: 0.0, dust: 0.3 },
  ClockHide: { macro: 0.10, grime: 0.0, streak: 0.0, dust: 0.0 },
};

const MAX_LEVELS = 6;
const DUST = [0.36, 0.28, 0.19];   // 黃土塵（線性 RGB，約為方陣地面亮處的顏色）

const GLSL = /* glsl */ `
uniform vec4 uWx;                       // macro, grime, streak, dust
uniform float uWxLevels[${MAX_LEVELS}];  // 台面高度（世界 y），未用的填 -1e4
uniform vec3 uWxDust;
float hcWxRough = 0.0;
// 下方最近的台面、上方最近的台面（沒有時回傳 ±1e4）
vec2 hcWxSpan(float y) {
  float lo = -1e4, hi = 1e4;
  for (int i = 0; i < ${MAX_LEVELS}; i++) {
    float l = uWxLevels[i];
    if (l <= y + 0.02) lo = max(lo, l); else hi = min(hi, l);
  }
  return vec2(lo, hi);
}
`;

const APPLY = /* glsl */ `
{
  vec3 P = vWPos;
  vec3 Nw = normalize(vWNormal);
  float up = Nw.y, vert = 1.0 - abs(Nw.y);
  vec3 c = diffuseColor.rgb;
  // 1. 大尺度色差：亮度 ±、遠尺度再帶一點去飽和（日曬褪色）
  float m1 = fbm(P * 0.33, 3), m2 = vnoise(P * 0.06 + 11.3);
  c *= 1.0 + uWx.x * ((m1 - 0.5) * 1.1 + (m2 - 0.5) * 0.7);
  c = mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), uWx.x * 0.6 * smoothstep(0.45, 0.85, m2));
  vec2 span = hcWxSpan(P.y);
#ifdef HC_WX_LIFTS
  {
    // 沿牆的水平座標 s（夯層的版縫）：只用於平的夯土牆。s 隨法線轉動，在圓柱上 ds/d弧長 ≈ 到原點距離 / 半徑
    // （3.3 km 外 0.34 m 的柱子約 9,700 倍），故髒污與雨痕改以世界座標的水平分量取樣（review r4 Finding 3）
    vec2 tw = normalize(vec2(-Nw.z, Nw.x) + 1e-5);
    float s = dot(P.xz, tw);
    float ly = P.y / 0.11;
    float fw = fwidth(ly);
    float a = (1.0 - smoothstep(0.3, 0.7, fw)) * vert;
    float lift = hash13(vec3(floor(ly), floor(s / 2.6 + 0.5 * floor(ly)), 7.0)) - 0.5;
    float seam = 1.0 - smoothstep(0.0, 0.12 + fw, min(fract(ly), 1.0 - fract(ly)));
    c *= 1.0 + a * (0.16 * lift - 0.10 * seam);
  }
#endif
  // 2. 牆腳髒污：離下方台面 hb 公尺；上緣 0.4~1.3 m 不規則
  float grime = 0.0;
  if (uWx.y > 0.0 && vert > 0.3) {
    float hb = P.y - span.x;
    float edge = (0.4 + 0.9 * fbm(vec3(P.x * 0.9, 3.1, P.z * 0.9), 2)) * max(uWx.y, 1.0);
    grime = (1.0 - smoothstep(0.0, edge, hb)) * vert * min(uWx.y, 1.0);
    grime *= 0.75 + 0.5 * vnoise(vec3(P.x * 6.0, P.y * 9.0, P.z * 6.0) + 1.7);
    c = mix(c, c * vec3(0.58, 0.52, 0.46), clamp(grime, 0.0, 1.0));
  }
  // 3. 雨痕：上方台緣下 ~3.5 m 內最明顯；窄的垂直暗紋 + 台緣正下方一條滴水帶
  if (uWx.z > 0.0 && vert > 0.5 && span.y < 1e3) {
    float below = span.y - P.y;
    float sn = vnoise(vec3(P.x * 2.2, P.y * 0.12, P.z * 2.2) + 3.7) * 0.7 + vnoise(vec3(P.x * 7.0, P.y * 0.3, P.z * 7.0) + 9.1) * 0.3;
    float streak = smoothstep(0.5, 0.82, sn) * exp(-below / 3.5) + 0.35 * exp(-below / 0.5);
    c *= 1.0 - uWx.z * 0.32 * clamp(streak, 0.0, 1.0) * vert;
  }
  // 4. 朝上面的積塵（片狀）
  float dust = 0.0;
  if (uWx.w > 0.0 && up > 0.45) {
    float dn = fbm(vec3(P.x * 0.7, P.y * 0.2, P.z * 0.7) + 5.0, 2);
    dust = smoothstep(0.45, 0.9, up) * smoothstep(0.38, 0.72, dn) * uWx.w;
    c = mix(c, uWxDust, 0.45 * dust);
  }
  diffuseColor.rgb = c;
  hcWxRough = 0.12 * grime + 0.3 * dust;
}
`;

// 回傳給 hook() 的 fn（在 fixHaze 之後執行），名稱不在表內時回傳 null。levels：meta.levels 的其中一組
export function weathering(name, levels) {
  const w = WEATHER[name];
  if (!w) return null;
  if (levels.length > MAX_LEVELS) throw new Error(`weathering：台面高度最多 ${MAX_LEVELS} 個，收到 ${levels.length}`);
  const lv = [...levels, ...Array(MAX_LEVELS - levels.length).fill(-1e4)];
  return (shader) => {
    shader.uniforms.uWx = { value: { x: w.macro, y: w.grime, z: w.streak, w: w.dust } };
    shader.uniforms.uWxLevels = { value: lv };
    shader.uniforms.uWxDust = { value: { x: DUST[0], y: DUST[1], z: DUST[2] } };
    const fs = shader.fragmentShader;
    for (const tag of ['//__MAT_DECL__', '#include <color_fragment>', '#include <roughnessmap_fragment>']) {
      if (!fs.includes(tag)) throw new Error(`weathering：${name} 的 shader 找不到 ${tag}`);
    }
    shader.fragmentShader = fs
      .replace('//__MAT_DECL__', (w.lifts ? '#define HC_WX_LIFTS\n' : '') + GLSL + '//__MAT_DECL__')
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + APPLY)
      .replace('#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + hcWxRough, 0.0, 1.0);');
  };
}

// 斜看的台面、牆面：GLTFLoader 的貼圖 anisotropy 預設 1，掠射角下三線性濾波把磚縫與夯層糊成一片均勻色
export function setAnisotropy(material, aniso) {
  for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) {
    const t = material[k];
    if (t && t.anisotropy !== aniso) { t.anisotropy = aniso; t.needsUpdate = true; }
  }
}
