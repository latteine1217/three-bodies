// 建築風化：城樓與鼓樓的照片貼圖材質（glTF 匯入的 MeshStandardMaterial）依世界座標疊加
//   1. 大尺度色差（3 m 與 16 m 兩個尺度）：貼圖每 1~4 m 重複一次，遠處 mipmap 平均後整面是同一個顏色
//   2. 牆腳髒污：離下方台面（meta.levels）0.4~1.3 m（× max(grime, 1)）內壓暗偏褐（雨水濺泥、積塵），上緣不規則
//   3. 雨痕：牆面在上方台緣下幾公尺內的垂直暗紋
//   4. 朝上面的積塵（台面、瓦面、欄杆頂）：混入黃土色
//   5. 夯層與版築（只有夯土）：每 0.11 m 一道夯層細線（逐層微小明暗，不錯縫：舊版逐層錯縫看起來像砌磚）；
//      版築格網 WX_GRID 上每版（0.9 m 高、3 m 長、上下錯半版）頂部一道漸層陰影、整層為主的深淺、淡淡的豎縫，與
//      tower.py rammed_wall 的版塊幾何在同一格上。線條小於像素時換成其週期平均（不出摩爾紋）；逐版的深淺與鼓出在一版不到 ~5 像素時淡回平均（中遠景不閃）
// 2、3 以世界座標的水平分量 (x, z) 取樣，不依賴法線：圓柱上也不會混疊
// 不需要的材質（人物、旗、青銅）不在 WEATHER 表內，維持原樣。本檔不匯入 three，給 scripts/test_hc_figures.mjs 直接讀表。

// 各材質的強度：macro 色差、grime 牆腳髒污（> 1 時髒污帶加高，夯土牆腳在 1.2 m 高的包磚台基之上）、
// streak 雨痕、dust 積塵；lifts 夯層；
// rvar 粗糙度依世界座標雜訊在 RVAR 之間變化的比重（hc-look-color：1 = 取代，紅柱的漆面有亮有啞；0.5 = 與貼圖各半，石磚）；
// bump 法線貼圖的凹凸倍率（石磚的縫與鑿痕在黃昏斜光下要更立體）
export const WEATHER = {
  RammedEarth: { macro: 0.45, grime: 1.6, streak: 1.0, dust: 0.3, lifts: true },
  Stone: { macro: 0.24, grime: 0.8, streak: 0.4, dust: 0.5, rvar: 0.5, bump: 2.0 },
  Plaster: { macro: 0.16, grime: 1.0, streak: 0.5, dust: 0.2 },
  GreyBrick: { macro: 0.22, grime: 1.0, streak: 0.6, dust: 0.5, rvar: 0.5, bump: 2.0 },
  Paving: { macro: 0.24, grime: 0.0, streak: 0.0, dust: 0.6, rvar: 0.5, bump: 1.5 },
  Wood: { macro: 0.18, grime: 0.6, streak: 0.3, dust: 0.5 },
  LacquerRed: { macro: 0.14, grime: 0.6, streak: 0.3, dust: 0.5, rvar: 1.0 },
  LacquerBlack: { macro: 0.10, grime: 0.3, streak: 0.0, dust: 0.4 },
  RoofTiles: { macro: 0.30, grime: 0.0, streak: 0.0, dust: 0.35 },
  ClockStone: { macro: 0.22, grime: 1.0, streak: 0.6, dust: 0.5, rvar: 0.5, bump: 2.0 },
  ClockWood: { macro: 0.18, grime: 0.6, streak: 0.3, dust: 0.5 },
  ClockRoof: { macro: 0.30, grime: 0.0, streak: 0.0, dust: 0.35 },
  ClockRidge: { macro: 0.20, grime: 0.0, streak: 0.0, dust: 0.3 },
  ClockColumn: { macro: 0.14, grime: 0.6, streak: 0.3, dust: 0.5, rvar: 1.0 },
  ClockLacquer: { macro: 0.10, grime: 0.0, streak: 0.0, dust: 0.3 },
  ClockHide: { macro: 0.10, grime: 0.0, streak: 0.0, dust: 0.0 },
  ClockPlaster: { macro: 0.16, grime: 1.0, streak: 0.5, dust: 0.2 },
};

// 版築格網（tower.py LIFT0、LIFT、PANEL_L；test_hc_figures 第 7 節核對兩邊一致）：版界在世界 y = lift0 + k·lift，
// 豎縫在 s / panel + (k 的奇偶) / 2 為整數處，s = 世界 (x, z) 在牆面水平切向 (−n.z, n.x) 上的投影
export const WX_GRID = { lift0: 0.65, lift: 0.9, panel: 3.0 };
// 牆面水平切向 tw（h = (−n.z, n.x)，GLSL 運算式；test_hc_figures 第 7 節在 JS 求值，以 platform.glb 的版塊頂點核對豎縫）。
// 不可寫成 normalize(h + 1e-5)：兩個分量都加 1e-5 使切向偏 1e-5 rad，城樓在 z ≈ 3281 m，s 偏 3.3 cm（review hc-polish 第 6 項）
export const WX_TANGENT = 'dot(h, h) > 1e-8 ? normalize(h) : vec2(1.0, 0.0)';

const MAX_LEVELS = 6;
const DUST = [0.36, 0.28, 0.19];   // 黃土塵（線性 RGB，約為方陣地面亮處的顏色）
export const RVAR = [0.35, 0.80];   // 粗糙度雜訊的範圍（rvar）

const GLSL = /* glsl */ `
uniform vec4 uWx;                       // macro, grime, streak, dust
uniform float uWxLevels[${MAX_LEVELS}];  // 台面高度（世界 y），未用的填 -1e4
uniform vec3 uWxDust;
uniform vec2 uWxRvar;                   // rvar、bump
float hcWxRough = 0.0;
float hcWxRv = 0.5;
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
    vec2 h = vec2(-Nw.z, Nw.x);
    vec2 tw = ${WX_TANGENT};
    float s = dot(P.xz, tw);
    float ly = P.y / 0.11;
    float fw = fwidth(ly);
    float a = (1.0 - smoothstep(0.3, 0.7, fw)) * vert;
    // 夯層與版縫都是週期線條：像素足跡大於線寬時改畫它的平均值（整體明暗不變、不出摩爾紋），不是淡出成一片平色
    float layer = hash13(vec3(floor(ly), 0.0, 7.0)) - 0.5;
    float seam = 1.0 - smoothstep(0.0, 0.15 + fw, min(fract(ly), 1.0 - fract(ly)));
    c *= 1.0 + a * 0.09 * layer - vert * 0.10 * mix(0.2, seam, a);   // 0.2 ≈ seam 的週期平均（a 已含 vert）
    // 版築：版序 li、沿牆版號 floor(sp)
    float L = (P.y - ${WX_GRID.lift0.toFixed(4)}) / ${WX_GRID.lift.toFixed(4)};
    float li = floor(L);
    float sp = s / ${WX_GRID.panel.toFixed(4)} + 0.5 * mod(li, 2.0);
    // 垂直與水平方向分開淡出：斜看牆面時 fs 大，不可連帶抹掉水平的版底陰影。fs 取連續的 s（sp 含錯半版的跳階，
    // 2×2 像素跨版界時 fwidth 跳到 ≥ 0.5，把版界旁的豎縫誤淡出）
    float fl = fwidth(L), fs = fwidth(s / ${WX_GRID.panel.toFixed(4)});
    // 版底陰影帶：每版頂部 0.2 版（約 18 cm）由亮漸暗，是上一版底緣鼓出投下的影子；帶寬約 1 像素以上（fl < 0.2）才畫出。
    // 鼓出量沿牆不一（fbm，數公尺尺度），陰影時深時淺：整齊等寬的暗線會像橫釘的木板
    float bed = mix(0.1, smoothstep(0.8, 1.0, fract(L)), 1.0 - smoothstep(0.2, 0.5, fl));   // 0.1 = 週期平均
    // 版序 li、版號 floor(sp) 是離散的：像素跨過 0.2 版以上時，逐版的鼓出與深淺淡回平均（否則中遠景鏡頭一動就閃）
    float kl = 1.0 - smoothstep(0.2, 0.5, fl), ks = 1.0 - smoothstep(0.2, 0.5, fs);
    float bulge = mix(0.9, 0.35 + 1.1 * fbm(vec3(s * 0.22, li * 1.73, 9.0), 2), kl);   // 0.9 ≈ 平均（fbm 平均 0.5）
    float joint = (1.0 - smoothstep(0.0, 0.012 + fs, min(fract(sp), 1.0 - fract(sp)))) * (1.0 - smoothstep(0.1, 0.3, fs));
    // 每版深淺：整層一致的成分（同一天夯的土，遠看是水平分層）為主、單版成分為輔，避免像錯縫砌塊
    float tone = 0.65 * kl * (hash13(vec3(li, 0.0, 5.0)) - 0.5) + 0.35 * kl * ks * (hash13(vec3(li, floor(sp), 3.0)) - 0.5);
    // 夾板接縫在夯土上只是淡淡的豎痕；版與版之間的水平陰影與分層深淺才是版築遠看的主要紋理
    c *= (1.0 + 0.34 * tone * vert) * (1.0 - vert * (0.06 * joint + 0.28 * bulge * bed));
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
  // 粗糙度雜訊：~1.5 m 與 ~0.3 m 兩個尺度（漆面一塊亮一塊啞、石面磨光與粗鑿）
  hcWxRv = clamp(0.65 * fbm(P * 0.7 + 23.1, 2) + 0.35 * vnoise(P * 3.3 + 5.7), 0.0, 1.0);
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
    shader.uniforms.uWxRvar = { value: { x: w.rvar ?? 0, y: w.bump ?? 1 } };
    const fs = shader.fragmentShader;
    for (const tag of ['//__MAT_DECL__', '#include <color_fragment>', '#include <roughnessmap_fragment>', '#include <normal_fragment_maps>']) {
      if (!fs.includes(tag)) throw new Error(`weathering：${name} 的 shader 找不到 ${tag}`);
    }
    shader.fragmentShader = fs
      .replace('//__MAT_DECL__', (w.lifts ? '#define HC_WX_LIFTS\n' : '') + GLSL + '//__MAT_DECL__')
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + APPLY)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, mix(${RVAR[0].toFixed(2)}, ${RVAR[1].toFixed(2)}, smoothstep(0.25, 0.75, hcWxRv)), uWxRvar.x);
        roughnessFactor = clamp(roughnessFactor + hcWxRough, 0.0, 1.0);`)
      // 凹凸加強：把法線貼圖造成的偏轉放大 bump 倍（nonPerturbedNormal：three 的 normal_fragment_begin 在套法線貼圖前的法線）
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (uWxRvar.y != 1.0) normal = normalize(nonPerturbedNormal + uWxRvar.y * (normal - nonPerturbedNormal));`);
  };
}

// 斜看的台面、牆面：GLTFLoader 的貼圖 anisotropy 預設 1，掠射角下三線性濾波把磚縫與夯層糊成一片均勻色
export function setAnisotropy(material, aniso) {
  for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) {
    const t = material[k];
    if (t && t.anisotropy !== aniso) { t.anisotropy = aniso; t.needsUpdate = true; }
  }
}
