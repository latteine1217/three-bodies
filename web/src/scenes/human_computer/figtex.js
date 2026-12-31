// 人物的照片掃描材質（Poly Haven CC0，1k；原檔在 assets/textures/<id>/，由 blender/common/web.py copy_textures() 複製到
// public/common/textures/）。人物網格沒有 UV、近景士兵與騎兵的手臂與腿在 vertex shader 動畫，故以「靜止姿勢的物件座標」
// 做三平面投影（triplanar）：布紋跟著部位走，不會在身上滑動。城樓上的人物不動，也用物件座標（見 figPlatformPatch）。
//
// 每個部位的 albedo 仍由原本的色帶或頂點色決定，貼圖只提供「細節」：
//   R = 亮度比值 / 2（線性亮度 ÷ 整張平均）、GB = 法線 xy（OpenGL）、A = 粗糙度比值 / 2（÷ 整張平均）。
// 三者整張平均都是 1（法線平均為平的），遠處 mipmap 自然退回原本的顏色與粗糙度：近景與遠景 DDA 代理的交界不會跳色。
// 六種材質疊成一張 1024² × 6 的 DataArrayTexture，三平面投影每個投影面只取一次樣（不分 diff／nor／rough 三張）。
import * as THREE from 'three/webgpu';
import { diffuseColor, materialMetalness, materialRoughness, normalGeometry, positionGeometry, positionView, varying, vertexColor } from 'three/tsl';
import { chunk, entry, namedTex, priv } from './wgsl_util.js';

// 圖層順序即 WGSL 的 FIG_* 常數。p = [tile, kA, kR, kN]：tile 為一張貼圖的邊長 [m]（Poly Haven 標示的實際尺寸 0.26~0.6 m；
// 麻布放大成粗麻、皮膚縮小，見各行說明），kA 亮度對比、kR 粗糙度比值的強度、kN 法線強度（見 figApply）
export const FIG_LAYERS = [
  // 麻布：戰袍、文官袍、行縢、旗面、華蓋。實際 0.27 m 是細麻；秦軍的粗麻布紗較粗，放大到 0.5 m
  { key: 'LINEN', id: 'rough_linen', p: [0.5, 0.8, 0.7, 1.4] },
  { key: 'SATIN', id: 'crepe_satin', p: [0.3, 0.5, 0.8, 1.2] },       // 絲：秦始皇的冕服
  { key: 'LEATHER', id: 'brown_leather', p: [0.4, 0.5, 0.6, 0.8] },   // 皮革：鞋、腰帶、鞍韉、轡頭
  // 漆皮甲（半光澤的平滑皮革）：亮度細節壓低，只取皮面起伏與光澤變化
  { key: 'LACQUER', id: 'leather_red_02', p: [0.3, 0.2, 0.7, 0.8] },
  // 皮膚：Poly Haven 與 ambientCG 沒有 CC0 的人體皮膚掃描；以細紋平滑的白皮革縮到 7 cm 一張，當作毛孔與細紋，強度壓低
  { key: 'SKIN', id: 'leather_white', p: [0.07, 0.25, 0.5, 0.35] },
  // 馬毛：短絨面（velour）縮到 0.15 m，沿馬身拉長成順毛的方向（cavalry.js）
  { key: 'COAT', id: 'velour_velvet', p: [0.15, 0.4, 0.6, 0.6] },
];
const S = 1024;

async function loadPixels(url, flip) {
  const blob = await fetch(url).then((r) => { if (!r.ok) throw new Error(`貼圖載入失敗：${url}`); return r.blob(); });
  // 不做色彩空間轉換：亮度比值與法線都要原始的位元組值
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  // Poly Haven 依實際尺寸出圖，非正方形者（如 1024 × 1026）縮放成 S²：比例差 < 4%，tile 依較長邊
  if (Math.abs(bmp.width / S - 1) > 0.04 || Math.abs(bmp.height / S - 1) > 0.04) throw new Error(`${url} 應約 ${S}²，實為 ${bmp.width}×${bmp.height}`);
  const cv = new OffscreenCanvas(S, S), g = cv.getContext('2d', { willReadFrequently: true });
  if (flip) { g.translate(0, S); g.scale(1, -1); }   // 影像第一列是頂端；貼圖資料第一列是 v = 0（底端）
  g.drawImage(bmp, 0, 0, S, S);
  bmp.close();
  return g.getImageData(0, 0, S, S).data;
}

const srgbToLinear = new Float32Array(256).map((_, k) => {
  const c = k / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

// 載入並打包成 DataArrayTexture（mipmap、各向異性過濾）。各向異性上限 4：布、皮的細節多在曲面掠射角，16× 時每次取樣
// 展開成最多 16 個 texel，近景士兵整個 48 × 48 窗口都在付這個成本（review r4 Finding 1）
export async function loadFigTex(maxAniso) {
  const data = new Uint8Array(S * S * 4 * FIG_LAYERS.length);
  const stats = [];
  await Promise.all(FIG_LAYERS.map(async ({ id }, layer) => {
    const url = (k) => `common/textures/${id}/${id}_${k}_1k.jpg`;
    const [d, n, r] = await Promise.all(['diff', 'nor_gl', 'rough'].map((k) => loadPixels(url(k), true)));
    const N = S * S, lum = new Float32Array(N);
    let sl = 0, sr = 0;
    for (let i = 0; i < N; i++) {
      const o = i * 4;
      lum[i] = 0.2126 * srgbToLinear[d[o]] + 0.7152 * srgbToLinear[d[o + 1]] + 0.0722 * srgbToLinear[d[o + 2]];
      sl += lum[i];
      sr += r[o];
    }
    const ml = sl / N, mr = sr / N, base = layer * N * 4;
    for (let i = 0; i < N; i++) {
      const o = i * 4, q = base + o;
      data[q] = Math.min(255, Math.round((lum[i] / ml) * 127.5));
      data[q + 1] = n[o];
      data[q + 2] = n[o + 1];
      data[q + 3] = Math.min(255, Math.round((r[o] / mr) * 127.5));
    }
    stats[layer] = { id, meanLum: ml, meanRough: mr / 255 };
  }));
  const t = new THREE.DataArrayTexture(data, S, S, FIG_LAYERS.length);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = Math.min(4, maxAniso);
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  t.userData.stats = stats;
  return t;
}

// 共用 WGSL：figSurf(p, w, dpx, dpy, layer, tile, ...) 在物件空間 p（三平面權重 w = figW(法線)）做三平面投影，回傳亮度比值、粗糙度比值與
// 高度梯度 g（物件空間，無因次的斜率）。dpx、dpy = dpdx(p)、dpdy(p)：由呼叫端在一致控制流程中先算好（取樣用 textureSampleGrad，
// 可以放在依部位分支的程式裡）。凹凸以 figBump 套用：dpdx(h) = dot(g, dpx)，姿勢是剛體旋轉，物件空間的梯度直接換算成螢幕
// 空間的高度差，不需要切線空間或旋轉矩陣。
export const FIGTEX = /* wgsl */ `
${FIG_LAYERS.map(({ key }, k) => `const FIG_${key} = ${k};`).join('\n')}
const FIG_P = array<vec4f, ${FIG_LAYERS.length}>(${FIG_LAYERS.map(({ p }) => `vec4f(${p.map((x) => x.toFixed(3)).join(', ')})`).join(', ')});
fn figSlope(t: vec4f) -> vec2f {
  let n = t.yz * 2.0 - 1.0;
  return -n / sqrt(max(1.0 - dot(n, n), 0.09));   // 切線空間法線 (−∂h/∂u, −∂h/∂v, 1) 的斜率；斜率上限 ~3.3
}
// 三平面權重 |n|⁸，權重 < 0.05 的投影面不取樣：曲面上多數像素只取 1~2 面（|n|⁴、0.02 時多取 2~3 面，review r4 Finding 1）
fn figW(n: vec3f) -> vec3f {
  var w = abs(n); w *= w; w *= w; w *= w;
  w = step(vec3f(0.05 * (w.x + w.y + w.z)), w) * w;
  return w / (w.x + w.y + w.z);
}
// 回傳 vec2(亮度比值, 粗糙度比值)；g 累加高度梯度
fn figSurf(p: vec3f, w: vec3f, dpx: vec3f, dpy: vec3f, layer: i32, tile: f32, g: ptr<function, vec3f>) -> vec2f {
  let s = 1.0 / tile;
  var r = vec2f(0.0);
  *g = vec3f(0.0);
  if (w.x > 0.0) {
    let t = textureSampleGrad(uFigTex, uFigTex_sampler, p.zy * s, layer, dpx.zy * s, dpy.zy * s);
    let d = figSlope(t);
    r += w.x * t.xw; *g += w.x * vec3f(0.0, d.y, d.x);
  }
  if (w.y > 0.0) {
    let t = textureSampleGrad(uFigTex, uFigTex_sampler, p.xz * s, layer, dpx.xz * s, dpy.xz * s);
    let d = figSlope(t);
    r += w.y * t.xw; *g += w.y * vec3f(d.x, 0.0, d.y);
  }
  if (w.z > 0.0) {
    let t = textureSampleGrad(uFigTex, uFigTex_sampler, p.xy * s, layer, dpx.xy * s, dpy.xy * s);
    let d = figSlope(t);
    r += w.z * t.xw; *g += w.z * vec3f(d.x, d.y, 0.0);
  }
  return r * 2.0;
}
// 套用一種材質：albedo × 亮度比值（對比 kA）、粗糙度 × 比值（kR）；回傳高度梯度 × 法線強度 kN。
// 兩個尺度：實際尺寸（織紋、皮紋、毛孔）＋放大 FIG_MACRO 倍、錯開取樣位置的同一張（布的粗細不勻、皮面的皺褶與斑駁）。
// 實際尺寸的細節在 3 m 外已小於一個像素（被 mipmap 平均掉），城樓與陣中鏡頭看得到的是大尺度的那一層。
// 兩層獨立，乘積的平均仍約為 1。
// 依像素足跡 fw（物件空間）略過：一個像素涵蓋一張貼圖的 FIG_FADE 以上時（≥ 30 texel，取樣落在 1024² 的第 5 層 mip 以上，
// 只剩幾 % 的起伏）該尺度不取樣，在 FIG_FADE / 2 ~ FIG_FADE 間淡出（不跳變）。兩個尺度都略過時等於原色（比值 1），
// 與 mipmap 收斂到的值相同。遠處 10 px 高的士兵、騎兵因此不再每像素取 6 次樣（review r4 Finding 1）
const FIG_MACRO = 6.0; const FIG_FADE = 0.03;
fn figApply(p: vec3f, n: vec3f, dpx: vec3f, dpy: vec3f, layer: i32, tile: f32, kA: f32, kR: f32, kN: f32, alb: ptr<function, vec3f>, rough: ptr<function, f32>) -> vec3f {
  let fw = max(length(dpx), length(dpy));
  let fBig = 1.0 - smoothstep(0.5, 1.0, fw / (tile * FIG_MACRO * FIG_FADE));
  if (fBig <= 0.0) { return vec3f(0.0); }
  let fSmall = 1.0 - smoothstep(0.5, 1.0, fw / (tile * FIG_FADE));
  let w = figW(n); var g1 = vec3f(0.0); var g2: vec3f;
  var r = figSurf(p + tile * vec3f(2.37, 1.61, 3.13), w, dpx, dpy, layer, tile * FIG_MACRO, &g2);
  if (fSmall > 0.0) {
    let r1 = figSurf(p, w, dpx, dpy, layer, tile, &g1);
    r *= mix(vec2f(1.0), r1, fSmall);
  }
  r = mix(vec2f(1.0), r, fBig);
  *alb *= max(mix(1.0, r.x, kA), 0.0);
  *rough = clamp(*rough * mix(1.0, r.y, kR), 0.08, 1.0);
  return (g1 * fSmall + g2 * fBig) * kN;
}
// 以圖層的預設參數（FIG_P）套用
fn figMat(p: vec3f, n: vec3f, dpx: vec3f, dpy: vec3f, layer: i32, alb: ptr<function, vec3f>, rough: ptr<function, f32>) -> vec3f {
  let P = FIG_P[layer];
  return figApply(p, n, dpx, dpy, layer, P.x, P.y, P.z, P.w, alb, rough);
}
// 以螢幕空間的高度差擾動法線（Mikkelsen 的表面梯度；pos 為檢視空間位置，n 為檢視空間法線）
fn figBump(pos: vec3f, n: vec3f, dhx: f32, dhy: f32) -> vec3f {
  let dpx = dpdx(pos); let dpy = dpdy(pos);   // 一致控制流程內先求導，再依高度差略過
  if (abs(dhx) + abs(dhy) < 1e-7) { return n; }
  let r1 = cross(dpy, n); let r2 = cross(n, dpx);
  let det = dot(dpx, r1);
  let g = dhx * r1 + dhy * r2;
  return select(normalize(abs(det) * n - sign(det) * g), n, (abs(det) < 1e-12));
}
`;
// FIGTEX 與它的貼圖（同一張貼圖共用一份節點）
const figChunks = new Map();
export function figTexChunk(figTex) {
  if (!figChunks.has(figTex)) figChunks.set(figTex, chunk(FIGTEX, [namedTex('uFigTex', figTex)]));
  return figChunks.get(figTex);
}

// 城樓人物（platform.glb，tower.py 的頂點色材質）：材質名 → 圖層。建築材質（Earth、Brick…、Bronze）不在此表
export const PLATFORM_FIG = {
  Figures: 'LINEN',     // 布：袍、行縢、鞋（傳令兵與旗手整人也在這裡）
  FigSilk: 'SATIN',     // 秦始皇的玄衣纁裳
  FigLacquer: 'LACQUER',  // 漆甲、漆鞘；青銅甲釘另設為金屬（LACQUER_METAL）
  FigSkin: 'SKIN',      // 皮膚（頭髮、眼睛也在這個材質，顏色深、看不出差別）
  Banner: 'LINEN',      // 華蓋、旗
};
// FigLacquer 的金屬度（WGSL 運算式，g = 頂點色綠色通道）：只有青銅甲釘（tower.py 頂點色 (0.30, 0.22, 0.12)）為 0.9。
// 同材質的漆甲與戟桿、旗桿 g ≤ 0.11，文官的笏（象牙／竹，(0.78, 0.74, 0.60)）g = 0.74，皆為 0（review r4 Finding 2：
// 原本只有下限，笏被當成青銅）。test_hc_figures 第 6 節以 platform.glb 的頂點色逐色核對
export const LACQUER_METAL = '0.9 * smoothstep(0.12, 0.18, g) * (1.0 - smoothstep(0.32, 0.42, g))';
// 華蓋與旗的布色（hc-look-color，網頁端覆寫，不改 Blender）：頂點色 [原色, 新色]。橘紅布壓成深朱紅（不壓到發褐）、
// 純白旗壓成米白舊布（粗糙度 ≥ 0.85，翻動時不過曝）、金黃流蘇壓成暗金。以比值乘上，照片材質（麻布織紋）的明暗照舊。
// 只用在 CLOTH_MATS（Figures 裡是旗手的旗與傳令兵的紅布）；test_hc_figures 以 platform.glb 的頂點色核對原色存在
export const CLOTH_LOOK = [
  [[0.55, 0.06, 0.03], [0.27, 0.048, 0.03]],
  [[0.82, 0.80, 0.74], [0.75, 0.72, 0.65]],
  [[0.62, 0.42, 0.13], [0.46, 0.33, 0.13]],
];
const CLOTH_MATS = new Set(['Banner', 'Figures']);
const v3 = (c) => `vec3f(${c.map((x) => x.toFixed(3)).join(', ')})`;
// 布的透光（約當 subsurface 0.2）：背光面加上 0.2 × 反照率 × 太陽 × max(−n·L, 0)，逆光看華蓋、旗面時透出布色（HcMaterial.hcTrans）
const CLOTH = CLOTH_LOOK.map(([a, b], k) => `  if (distance(vc, ${v3(a)}) < 0.02) { alb *= ${v3(b)} / ${v3(a)}; pTrans = ${k < 2 ? '0.2' : '0.0'};${k === 1 ? ' pRough = max(pRough, 0.85);' : ''} }`).join('\n');
// 把照片材質掛到城樓人物的 HcMaterial（非人物材質回傳 false）。城樓不動：三平面投影用物件空間的位置（原點在城樓附近，
// 世界座標在 3.3 km 外，float 只剩 0.24 mm 解析度，比 7 cm 一張的皮膚貼圖的 texel 還粗）
export function figPlatform(material, figTex) {
  const layer = PLATFORM_FIG[material.name];
  if (!layer) return false;
  if (!material.vertexColors) throw new Error(`platform.glb 的人物材質 ${material.name} 應以頂點顏色上色`);
  const cloth = CLOTH_MATS.has(material.name);
  const nV = material.geometryNormal();
  const surf = entry(/* wgsl */ `fn figPlatform(c: vec3f, vc: vec3f, p: vec3f, n: vec3f, rough0: f32, metal0: f32, posV: vec3f, nV: vec3f) -> vec3f {
  var alb = c; var rough = rough0; pMetal = metal0;
  let dx = dpdx(p); let dy = dpdy(p);
  let g3 = figMat(p, normalize(n), dx, dy, FIG_${layer}, &alb, &rough);
  pRough = rough;
  ${layer === 'LACQUER' ? `let g = vc.y; pMetal = max(pMetal, ${LACQUER_METAL});   // 青銅甲釘` : ''}
${cloth ? CLOTH : ''}
  pNormal = figBump(posV, nV, dot(g3, dx), dot(g3, dy));
  return alb;
}`, [figTexChunk(figTex), chunk('var<private> pRough: f32; var<private> pMetal: f32; var<private> pTrans: f32 = 0.0; var<private> pNormal: vec3f;')])({
    c: diffuseColor.rgb, vc: vertexColor().rgb, p: varying(positionGeometry), n: varying(normalGeometry),
    rough0: materialRoughness, metal0: materialMetalness, posV: positionView, nV }).toVar();
  material.hcColor = surf;
  material.roughnessNode = priv(surf, 'pRough', 'float');
  material.metalnessNode = priv(surf, 'pMetal', 'float');
  material.normalNode = priv(surf, 'pNormal', 'vec3');
  if (cloth) material.hcTrans = priv(surf, 'pTrans', 'float');
  return true;
}
