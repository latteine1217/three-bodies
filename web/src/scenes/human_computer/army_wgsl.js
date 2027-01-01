// 人列計算機軍陣的 WGSL（army.js 組裝成材質）。各段之間以具名 uniform 溝通：純量與向量在 render 群組（render.uX），
// 陣列是 uX.value[i]（three 的 uniformArray 每個元素補成 vec4），貼圖直接以名稱引用；宣告由 materials_gpu.js 的 chunk() 掛上。
// select() 兩邊都會求值，只用在便宜的運算式，貴的分支寫成 if。
import { GRID, PERIOD, N_SIDE, COMPONENTS } from './components.js';

const AISLE = 10;   // 部件週期內的走道寬（格）；createArmy 會與 meta.aisle 核對
if (N_SIDE !== GRID * PERIOD) throw new Error('components.js 的部件週期不符');
export { AISLE };
// H 與 LOD0 的交接距離 [m]、漸變寬度，盒子高度、大旗倍率：說明見 army.js
export const HI_FADE = [3.0, 4.8];
export const XFADE = 0.3;
export const TOP = 3.6;            // 遠景盒子高度：舉起的旗子頂端 3.35 m（顯示陣列的大旗 3.53 m）＋飄動
// 顯示陣列的大旗：寬 × 高的倍率（面積 2.6 倍）。寬 2 倍時與東鄰的大旗相接成一整面；高度受 TOP 限制
export const BIG = [2.0, 1.3];

// 一名士兵的包圍球（soldierCulled）：格心上方的高度、半徑 [m]；格心抖動的全幅（±一半）。army.js 的 fillList 用同一組數字
export const CULL_Y = 1.8;
export const CULL_R = 2.6;
export const CELL_JITTER = 0.06;

// 文士的交領（米白）：頸部（partAlbedo）與胸前（hcDetail）在不同著色器，共用這份宣告
export const COLLAR_DEF = /* wgsl */ `
const SCRIBE_COLLAR = vec3f(0.34, 0.30, 0.24);
`;
const ZONES = COMPONENTS.map((c, k) => (c ? `const Z_${c.key.toUpperCase()} = ${k};` : '')).join('\n');

export const NOISE = /* wgsl */ `

fn hash13(p_in: vec3f) -> f32 { var p = p_in; p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
fn hash22(p: vec2f) -> vec2f { var a = fract(vec3f(p.xyx) * vec3f(0.1031, 0.1030, 0.0973)); a += dot(a, a.yzx + 33.33);
  return fract((a.xx + a.yz) * a.zy); }
fn vnoise(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3f(1, 0, 0)), u.x), mix(hash13(i + vec3f(0, 1, 0)), hash13(i + vec3f(1, 1, 0)), u.x), u.y),
             mix(mix(hash13(i + vec3f(0, 0, 1)), hash13(i + vec3f(1, 0, 1)), u.x), mix(hash13(i + vec3f(0, 1, 1)), hash13(i + vec3f(1, 1, 1)), u.x), u.y), u.z);
}
// Blender Noise Texture 的近似：fBm，輸出約落在 [0,1]、平均 0.5
fn fbm(p_in: vec3f, oct: i32) -> f32 { var p = p_in;
  var a = 0.5; var s = 0.0; var n = 0.0;
  for (var i = 0; i < 8; i++) { if (i >= oct) { break; } s += a * vnoise(p); n += a; p = p * 2.03 + 17.1; a *= 0.5; }
  return s / n;
}
fn mapr(v: f32, a: f32, b: f32) -> f32 { return clamp((v - a) / (b - a), 0.0, 1.0); }
fn rot2(a: f32) -> mat2x2f { let c = cos(a); let s = sin(a); return mat2x2f(c, s, -s, c); }
// Voronoi 到格邊的距離（Blender DISTANCE_TO_EDGE）：iq 的兩階段演算法
fn voronoiEdge(x: vec2f) -> f32 {
  let n = floor(x); let f = fract(x); var mg = vec2f(0); var mr = vec2f(0); var md = 8.0;
  for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
    let g = vec2f(f32(i), f32(j)); let r = g + hash22(n + g) - f; let d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = g; } } }
  md = 8.0;
  for (var j = -2; j <= 2; j++) { for (var i = -2; i <= 2; i++) {
    let g = mg + vec2f(f32(i), f32(j)); let r = g + hash22(n + g) - f;
    if (dot(mr - r, mr - r) > 1e-5) { md = min(md, dot(0.5 * (mr + r), normalize(r - mr))); } } }
  return md;
}
// 向下取整的 mod（結果與除數同號；WGSL 的 % 是截斷除法）
fn glMod(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }
`;

export const ARMY = /* wgsl */ `
${ZONES}

//   uniform float uSp, uHalf, uTime, uStart, uStop;
//   uniform float uAlarm;         // 顯示陣列紅色警報的開始時間（1e9 = 關）
// 格網的整數常數（建構時代入 meta）：除以 uniform 的整數除法在 GPU 上是模擬的（每格好幾次），除以常數則編成乘法與位移
const uN = ${N_SIDE}; const uPeriod = ${PERIOD}; const uAisle = ${AISLE};
//   uniform sampler2D uZone;      // 電路區：r = 白旗舉起程度、g = 黑旗、b = 有人（1）或空地（0）
//   uniform ivec4 uZoneRect;      // i0, j0, 寬, 高
//   uniform ivec4 uWin;           // 近景窗口 i0, j0, 邊長, 啟用
//   uniform ivec4 uWinHi;         // 高細節窗口 i0, j0, 邊長, 啟用（在 uWin 之內）
//   uniform sampler2D uModMap;    // 18 × 18 R8：部件 id（components.js 的 MODULE_MAP，列 = 部件 my）
//   uniform usampler2D uOcc; // 佔位位元表（components.js 的 buildOccupancy）：texel (i >> 5, j) 的第 (i & 31) 位元
//   uniform ivec4 uTrunkA, uTrunkB;   // 總線主幹（i0, j0, 寬, 高）：輕騎兵的通道，沒有步兵
//   uniform vec3 uWhite, uBlack;  // 白旗、黑旗的顏色
//   uniform vec3 uTunics;

// 旗色（線性 RGB）。原著（第十八章）：主板士兵以白旗、黑旗表示 0、1（uWhite、uBlack）；內存的士兵拿「多種顏色的旗幟」；
// 顯示陣列有「由无数面绿色大旗构成的进度条」、鎖死時「闪动的红色」、運算時「各色标志此起彼伏地闪动」。
// 內存用以下彩色旗；顯示陣列依使用者要求不用綠旗（見 C_PAPER），只有警報是紅的；其餘部件與騎兵一律黑白（原著無據）。
// 電影感升級（hc-look-color）：彩旗改為染布的低飽和色（深朱、赭、靛、暗綠；sRGB 飽和度 ≤ ~0.7、紅不壓到發褐）：
// 舊色（如綠 0.04, 0.30, 0.06）在空拍時整塊成了高飽和純色
const C_RED = vec3f(0.22, 0.062, 0.044); const C_YELLOW = vec3f(0.34, 0.28, 0.16); const C_BLUE = vec3f(0.07, 0.10, 0.26);
const C_GREEN = vec3f(0.08, 0.20, 0.09);
// 顯示陣列（點陣螢幕，見 displayLook）：玄黑旗（uBlack）對米白、舊帛（同色相、較暗），警報另用暗朱。每名士兵是一個像素。
// 原著是綠色大旗；使用者要求移除高空的亮綠（hc-v8-assets），改為玄黑對米白的旗陣對比
const C_PAPER = vec3f(0.60, 0.565, 0.48); const C_LINEN = vec3f(0.24, 0.215, 0.17); const C_WARN = vec3f(0.17, 0.038, 0.027);
// 以下為非旗物件的顏色
const C_SLIPS = vec3f(0.24, 0.18, 0.095);    // 文士的竹簡
const C_CORD = vec3f(0.10, 0.07, 0.05);     // 文士的腰帶

fn pcg2d(v_in: vec2u) -> vec2u { var v = v_in;
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> vec2u(16u);
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> vec2u(16u);
  return v;
}
fn hashc(c: vec2i, k: i32) -> f32 {
  let h = pcg2d(vec2u(c) + vec2u(u32(k) * 2654435761u, u32(k) * 40503u));
  return f32(h.x) * (1.0 / 4294967296.0);
}
fn inRect(c: vec2i, r: vec4i) -> bool { let d = c - r.xy; return d.x >= 0 && d.y >= 0 && d.x < r.z && d.y < r.w; }
fn cellAt(w: vec3f) -> vec2i { return vec2i(i32(floor((w.x + render.uHalf) / render.uSp)), i32(floor((render.uHalf - w.z) / render.uSp))); }
// 格心（含 ±3 cm 抖動；遠景代理旗面的範圍依此留了餘裕，不會跨出格子）
// 每人的身高倍率 1 ± H_VAR（hc-v8-assets，打破複製感）：近景網格與遠景代理的身體、頭、旗共用，LOD 交界不跳。
// 取 cellCenter 第一次雜湊沒用到的另一個分量，遠景 DDA 每格不多算雜湊。顯示陣列的大旗頂端 3.53 m 已接近遠景盒子
// 上緣（TOP），舉大旗的人（kind 1）不縮放
const H_VAR = 0.05;
fn personScale(c: vec2i) -> f32 {
  let h = pcg2d(vec2u(c) + vec2u(11u * 2654435761u, 11u * 40503u));   // = hashc(c, 11) 的雜湊
  return 1.0 + H_VAR * (f32(h.y) * (2.0 / 4294967296.0) - 1.0);
}
// 每人的朝向（rad；x 身體、y 頭，都相對正南）：身體、頭各 ±8°。只用在近景網格（遠景代理是圓柱、球與朝 ±Z 的旗面，不轉）。
// 舉顯示陣列大旗的人（kind 1）身體只轉 ±4°：大旗寬 1.16 m、與東鄰的大旗相接成一整面，轉到 8° 時旗緣前後錯開 16 cm，
// 拼成的畫面會露縫
fn personYaw(c: vec2i, kind: i32) -> vec2f {
  return (vec2f(hashc(c, 13), hashc(c, 14)) - 0.5) * vec2f(select(0.2792, 0.14, kind == 1), 0.2792);
}
fn cellCenter(c: vec2i) -> vec3f {
  return vec3f(-render.uHalf + (f32(c.x) + 0.5) * render.uSp + (hashc(c, 11) - 0.5) * ${CELL_JITTER}, 0.0,
              render.uHalf - (f32(c.y) + 0.5) * render.uSp + (hashc(c, 12) - 0.5) * ${CELL_JITTER});
}
fn zoneType(c: vec2i) -> i32 { return i32(textureLoad(uModMap, c / uPeriod, 0).x * 255.0 + 0.5); }
fn inTrunk(c: vec2i) -> bool { return inRect(c, render.uTrunkA) || inRect(c, render.uTrunkB); }
// 這一格有沒有人：與 gridHelpers().occupied（JS，碰撞與點選）讀同一份位元表（電路區、通道、主幹、部件內的版圖都已算在內）
fn occupied(c: vec2i) -> bool {
  if (c.x < 0 || c.y < 0 || c.x >= uN || c.y >= uN) { return false; }
  return ((textureLoad(uOcc, vec2i((c.x >> u32(5)), c.y), 0).x >> u32(c.x & 31)) & 1u) != 0u;
}
// 戰袍（uTunics 的索引）：一半的人穿部件偏好的顏色
fn tunicIdx(c: vec2i, typ: i32) -> i32 {
  let b = uTunicBias.value[typ].x;
  let h = hashc(c, 21);   // 一個雜湊同時決定「是否偏好」與隨機色
  return select(i32(fract(h * 2.0) * 4.0), b, (b >= 0 && h < 0.5));
}
// 文士的深衣（電視劇劇照 12）：深褐或深綠，明暗 ±40%（逐人不同，密集的隊伍裡輪廓才分得開）；交領白色、冠深紅褐。遠景體積模式用期望值 ROBE_MEAN
const ROBE_BROWN = vec3f(0.170, 0.108, 0.066); const ROBE_GREEN = vec3f(0.098, 0.106, 0.066); const ROBE_MEAN = 0.5 * (ROBE_BROWN + ROBE_GREEN);
const C_COLLAR = vec3f(0.17, 0.026, 0.020);    // 士兵的領：暗紅
const C_COLLAR_W = SCRIBE_COLLAR;
const C_CROWN = vec3f(0.034, 0.016, 0.013);    // 文士的冠
// 遠景代理沒有竹簡、手與交領：深色袍上這些淺色佔近景網格上身亮度的三成，折成平均色加在代理的上身（0.8~1.43 m）：
// 竹簡 12%、膚色 5.5%、白領 3%（以近景網格與全 DDA 的亮度差校準，見 test_hc_layout.mjs scribe）
const SCRIBE_EXTRA = 0.12 * C_SLIPS + 0.055 * vec3f(0.46, 0.25, 0.14) + 0.03 * C_COLLAR_W;
fn robeColor(c: vec2i) -> vec3f {
  let h = hashc(c, 23);   // 同一個雜湊決定褐或綠與明暗
  return (select(ROBE_GREEN, ROBE_BROWN, (h < 0.5))) * (0.6 + 0.8 * fract(h * 2.0));
}

// 一名士兵此刻的外觀。fl：（左旗, 右旗）舉起程度 0..1；c0、c1：左、右旗的顏色（一般士兵固定左白右黑；內存多色；
// 顯示陣列的大旗米白、舊帛、玄黑或警報的暗朱）；
// kind：0 一般（左白右黑兩面旗）、1 顯示陣列（只有左手一面大旗）、2 硬碟文士（不持旗，持竹簡與筆）；
// typ：部件 id；act：啟動波到達後的秒數（文士寫字用；未啟動或已停止為 −1）
struct Look { fl: vec2f, c0: vec3f, c1: vec3f, kind: i32, typ: i32, act: f32, };

// 以 key（一組人）為單位的隨機位元，dev 比例的人與組相反。遠看是一格格黑白馬賽克在閃動
// （每人獨立隨機的話，一個像素涵蓋多人時只會平均成一片灰）
fn bitAt(c: vec2i, key: vec2i, k: i32, dev: f32) -> f32 {
  let b = step(0.5, hashc(key, k));
  return select(b, 1.0 - b, (hashc(c, k + 77) < dev));
}
// 第 floor(s) 拍換成新的位元，換旗費時 sw 拍
fn blockBit(c: vec2i, key: vec2i, s: f32, sw: f32, dev: f32) -> f32 {
  let k = floor(s);
  return mix(bitAt(c, key, i32(k) - 1, dev), bitAt(c, key, i32(k), dev), smoothstep(0.0, sw, s - k));
}
fn bitFlags(b: f32, up: f32) -> vec2f { return up * vec2f(1.0 - b, b); }   // 位元 0 舉白旗（左）、1 舉黑旗（右）

// 內存的多色旗（原著第十八章：人手不夠，內存的士兵拿「多種顏色的旗幟」，一人可完成最初二十人的操作；具體顏色原著未寫，
// 本專案取白、黑、紅、藍、黃、綠六色）：每個字一個 0..5 的符號，偶數舉左旗、奇數舉右旗；15% 的人另取
fn symColor(s: i32) -> vec3f {
  if (s == 0) { return render.uWhite; }
  if (s == 1) { return render.uBlack; }
  if (s == 2) { return C_RED; }
  if (s == 3) { return C_BLUE; }
  if (s == 4) { return C_YELLOW; }
  return C_GREEN;
}
fn symAt(c: vec2i, key: vec2i, k: i32) -> i32 { return i32((hashc(select(key, c, (hashc(c, k + 79) < 0.15)), k + 500) * 6.0)); }
fn colorFlags(c: vec2i, key: vec2i, s: f32, sw: f32, up: f32, L: ptr<function, Look>) {
  let k = floor(s);
  let s0 = symAt(c, key, i32(k) - 1); let s1 = symAt(c, key, i32(k));
  let a = smoothstep(0.0, sw, s - k);
  let arm0 = s0 % 2; let arm1 = s1 % 2;
  if (arm0 == arm1) {   // 同一隻手換色：放下再舉起
    let r = select(abs(1.0 - 2.0 * a), 1.0, s0 == s1);
    let col = symColor(select(s1, s0, (a < 0.5)));
    if (arm0 == 0) { L.fl = vec2f(r, 0.0); L.c0 = col; } else { L.fl = vec2f(0.0, r); L.c1 = col; }
  } else if (arm0 == 0) { L.fl = vec2f(1.0 - a, a); L.c0 = symColor(s0); L.c1 = symColor(s1); }
  else { L.fl = vec2f(a, 1.0 - a); L.c0 = symColor(s1); L.c1 = symColor(s0); }
  L.fl *= up;
}

// 顯示陣列＝點陣螢幕（hc-look-color；使用者：彩色幾何圖形像操場彩繪、沒有電腦的感覺）。每名士兵一個像素：只有左手一面大旗
// （寬 2 倍，與東鄰的大旗相接），舉旗＝亮、放下＝暗。原著第十八章：自檢時「由无数面绿色大旗构成的进度条」、鎖死時「闪动的红色」、
// 正式運算時「各色标志此起彼伏地闪动」。畫面內容是本專案的詮釋：
//   螢幕座標 s = 格 (i, j)：x 0..5399 由西向東（從城樓看由左到右）、y 0..599 由南往北（由近到遠，字因此是正的）；
//   上半屏 y 310..590、下半屏 y 10..290（中間是部件通道）；下半屏 x 2400..2999 是輸入輸出部件（加法器），不屬於螢幕。
//   啟動後 2~12 s：左下角游標閃動（開機）；12~24 s：自檢，上半屏米白外框裡一條玄黑旗底、由左向右翻成舊帛色的進度條、下半屏「LOAD」與百分比，
//   22.6~23.8 s 收旗；24 s 起運算：左上是三顆太陽的 8 字形軌道（三體問題已知的週期解；玄黑軌跡、舊帛尾跡、米白太陽）、
//   右上三列捲動的數字、左下示波器波形、右下步數計數器與此起彼伏的狀態燈；
//   警報（uAlarm 起）：全屏玄黑旗與暗朱色的「ERROR」字樣一起閃動（紅只在字上，不是整片紅），優先於其他狀態。
// 色盤只有玄黑、舊帛、米白與警報的暗朱；畫面只依場景時間與格座標，錄影可重現。
// 字型 3 × 5 點陣：每字 15 位元，第 py 列（由下往上）第 px 行（由左往右）在位元 py·3 + (2 − px)。
// 字碼：0..9 數字、10 %、11 E、12 R、13 L、14 A、15 D（O 用 0）
fn glyphBits(g: i32) -> i32 {
  if (g == 0) { return 31599; }
  if (g == 1) { return 11415; }
  if (g == 2) { return 29671; }
  if (g == 3) { return 29647; }
  if (g == 4) { return 23497; }
  if (g == 5) { return 31183; }
  if (g == 6) { return 31215; }
  if (g == 7) { return 29257; }
  if (g == 8) { return 31727; }
  if (g == 9) { return 31695; }
  if (g == 10) { return 21157; }
  if (g == 11) { return 31207; }
  if (g == 12) { return 27565; }
  if (g == 13) { return 18727; }
  if (g == 14) { return 11245; }
  if (g == 15) { return 27502; }
  return 0;
}
// 字 g 在 q（相對字的左下角，格）處是否點亮；P = 字型一點的格數
fn glyphAt(g: i32, q: vec2f, P: f32) -> f32 {
  let p = vec2i(floor(q / P));
  if (q.x < 0.0 || q.y < 0.0 || p.x > 2 || p.y > 4) { return 0.0; }
  return f32(((glyphBits(g) >> u32((p.y * 3 + 2 - p.x))) & 1));
}
// 字串的第 k 個字（字距 4 點）：回傳 k 與字內座標
fn glyphSlot(q: vec2f, P: f32, n: i32, qk: ptr<function, vec2f>) -> i32 {
  let k = i32(floor(q.x / (4.0 * P)));
  *qk = q - vec2f(f32(k) * 4.0 * P, 0.0);
  return select(k, -1, (q.x < 0.0 || k >= n));
}
// 螢幕像素：0 旗放下、1 舊帛、2 玄黑、4 米白（警報的暗朱見 displayLook）。T = 全陣啟動後的秒數
fn screenPix(s: vec2f, T: f32) -> i32 {
  let upper = s.y >= 300.0;
  var qk: vec2f;
  if (T < 12.0) { // 開機：游標閃動
    return select(0, 1, (T > 2.0 && fract(T * 1.25) < 0.55 && s.x > 930.0 && s.x < 1002.0 && s.y > 60.0 && s.y < 240.0)); }
  if (T < 24.0) {
    // 自檢：上半屏米白外框（16 格）裡的進度條（原著：由大旗構成）：未完成的一段舉玄黑旗，由左向右翻成舊帛色；
    // 下半屏「LOAD」與百分比
    let f = clamp((T - 12.0) / 10.0, 0.0, 1.0);
    if (upper) {
      let d2 = min(s - vec2f(150.0, 370.0), vec2f(5250.0, 530.0) - s);
      let d = min(d2.x, d2.y);
      if (d < 0.0) { return 0; }
      if (d < 16.0) { return 4; }
      return select(0, (select(2, 1, (s.x < 180.0 + 5040.0 * f))), (d > 30.0));
    }
    const P = 36.0;
    var k = glyphSlot(s - vec2f(930.0, 60.0), P, 4, &qk);   // LOAD
    if (k >= 0) { return select(0, 1, (glyphAt(select(select(select(15, 14, k == 2), 0, k == 1), 13, k == 0), qk, P) > 0.5)); }
    k = glyphSlot(s - vec2f(3912.0, 60.0), P, 4, &qk);       // 百分比（前導零不顯示）
    if (k < 0) { return 0; }
    let pct = min(floor(100.0 * f), 100.0);
    if (k == 3) { return select(0, 4, (glyphAt(10, qk, P) > 0.5)); }
    if ((k == 0 && pct < 100.0) || (k == 1 && pct < 10.0)) { return 0; }
    return select(0, 4, (glyphAt(i32(glMod(floor(pct / pow(10.0, f32(2 - k))), 10.0)), qk, P) > 0.5));
  }
  if (upper && s.x < 2650.0) {
    // 三顆太陽的 8 字形軌道（X = sin u、Y = sin u cos u；三顆相差 2π/3，同一條軌道），中心 (1375, 455)
    const C = vec2f(1375.0, 455.0); const A = vec2f(1150.0, 260.0);
    let o = (s - C) / A;
    if (abs(o.x) > 1.05 || abs(o.y) > 0.6) { return 0; }
    let w = T * 0.55;
    for (var k = 0; k < 3; k++) {
      let u = w + 2.0943951 * f32(k);
      if (length(s - C - A * vec2f(sin(u), sin(u) * cos(u))) < 26.0) { return 4; }
    }
    let f = o.y * o.y - o.x * o.x * (1.0 - o.x * o.x);
    let g = vec2f((4.0 * o.x * o.x * o.x - 2.0 * o.x) / A.x, 2.0 * o.y / A.y);
    if (abs(f) > 7.0 * max(length(g), 1e-7)) { return 0; }   // 離軌道 > 7 格
    let xs = select(o.x, 1e-3, (abs(o.x) < 1e-3));
    let up = atan2(o.x, o.y / xs);                     // 曲線上這一點的參數 u（sin u = X、cos u = Y / X）
    for (var k = 0; k < 3; k++) {
      let behind = glMod(w + 2.0943951 * f32(k) - up, 6.2831853);
      if (behind < 1.3) { return 1; }                       // 太陽後方的尾跡
    }
    return 2;
  }
  if (upper) {
    // 三列捲動的數字：字型一點 14 格，每 9 字空一格；中間那列米白
    let row = i32(floor((s.y - 330.0) / 90.0));
    let ly = s.y - 330.0 - 90.0 * f32(row);
    if (row < 0 || row > 2 || ly >= 70.0 || s.x < 2760.0 || s.x > 5300.0) { return 0; }
    const P = 14.0;
    let xs = s.x - 2760.0 + (50.0 + 30.0 * f32(row)) * T;
    let col = floor(xs / (4.0 * P));
    if (glMod(col, 9.0) > 7.5) { return 0; }
    let dg = i32(hashc(vec2i(i32(col), row), 71) * 10.0);
    return select(0, (select(1, 4, row == 1)), (glyphAt(dg, vec2f(xs - col * 4.0 * P, ly), P) > 0.5));
  }
  if (s.x < 2400.0) {
    // 示波器：虛線基準（玄黑）與兩個頻率疊加的波形（舊帛）
    if (s.x < 20.0 || s.x > 2390.0) { return 0; }
    let y = 155.0 + 95.0 * (0.6 * sin(s.x / 170.0 - 2.1 * T) + 0.4 * sin(s.x / 63.0 + 3.3 * T));
    if (abs(s.y - y) < 9.0) { return 1; }
    return select(0, 2, (abs(s.y - 155.0) < 3.0 && glMod(s.x, 60.0) < 30.0));
  }
  // 右下：步數計數器（7 位、米白）與狀態燈（此起彼伏）
  const P = 24.0;
  var k = glyphSlot(s - vec2f(3300.0, 150.0), P, 7, &qk);
  if (k >= 0) { return select(0, 4, (glyphAt(i32(glMod(floor(floor(T * 37.0) / pow(10.0, f32(6 - k))), 10.0)), qk, P) > 0.5)); }
  let b = i32(floor((s.x - 3060.0) / 230.0));
  if (b < 0 || b > 9 || s.x - 3060.0 - 230.0 * f32(b) > 170.0 || s.y < 55.0 || s.y > 91.0) { return 0; }   // 高 36 格：橫條燈，不是實心方塊
  let key = vec2i(b, 7);
  let ph = fract(T / (1.3 + 1.7 * hashc(key, 72)) + hashc(key, 73));
  return select(0, (select(1, 4, b % 3 == 0)), (ph < 0.5));
}
fn displayLook(c: vec2i, t: f32, lag: f32, up: f32, L: ptr<function, Look>) {
  let s = vec2f(c) + 0.5;
  if (render.uTime >= render.uAlarm) {
    let ph = fract((render.uTime - render.uAlarm - lag * 0.4) * 1.2);
    // ERROR：每 1100 格重複，上下半屏錯開半個週期；字型一點 44 格
    let upper = s.y >= 300.0;
    var qk: vec2f;
    let k = glyphSlot(vec2f(glMod(s.x + (select(550.0, 0.0, upper)), 1100.0) - 120.0, s.y - (select(40.0, 340.0, upper))), 44.0, 5, &qk);
    var sel0: f32; if (k < 0) { sel0 = 0.0; } else { sel0 = glyphAt(select(select(12, 0, k == 3), 11, k == 0), qk, 44.0); }
    let cut = sel0;
    // 紅只在字上，字外舉玄黑旗：整片舉紅旗在高空是大面積高飽和的平塗
    L.c0 = select(render.uBlack, C_WARN, (cut > 0.5));
    L.fl = vec2f(smoothstep(0.0, 0.12, ph) * (1.0 - smoothstep(0.5, 0.62, ph)), 0.0);
    return;
  }
  if (t <= 0.0) { return; }
  let T = render.uTime - render.uStart;
  let px = screenPix(s, T);
  L.c0 = select(select(C_LINEN, C_PAPER, px == 4), render.uBlack, px == 2);
  let fade = select(smoothstep(24.0, 24.8, T), 1.0 - smoothstep(22.6, 23.8, T), (T < 24.0));   // 自檢完收旗，再換運算畫面
  L.fl = vec2f(select(0.0, up * fade, (px > 0)), 0.0);
}

// 每名士兵的外觀 = cellBase（部件類型；電路區直接讀模擬結果）＋ cellPattern（其餘依部件類型的程序化運算圖樣）。
// 遠景 DDA 只在視線或陰影射線可能碰到旗面時才呼叫 cellPattern（它佔每格成本的大半），其餘一律用 cellLook，
// 故近景、遠景與 probe 的結果相同
fn cellBase(c: vec2i) -> Look {
  var L = Look(vec2f(0.0), render.uWhite, render.uBlack, 0, 0, -1.0);
  if (inRect(c, render.uZoneRect)) { L.fl = textureLoad(uZone, c - render.uZoneRect.xy, 0).xy; L.typ = Z_IO; return L; }
  let typ = zoneType(c);
  L.typ = typ;
  if (typ == Z_DISK) { L.kind = 2; }
  else if (typ == Z_DISPLAY) { L.kind = 1; }
  return L;
}
// 全陣啟動（uStart）時由中央以 400 m/s 向外擴散；啟動前所有旗子放下
fn cellPatternBase(c: vec2i, L: ptr<function, Look>) {
  if (inRect(c, render.uZoneRect)) { return; }
  if (render.uTime <= render.uStart && render.uTime < render.uAlarm) { return; }   // 待命（城樓待命鏡頭的大部分格子）：旗子全部放下，省下以下的計算
  let typ = L.typ;
  let lag = hashc(c, 7) * 0.25;   // 每個人的反應時間不同
  let fromCpu = (vec2f(c) - f32(uN) * 0.5) * render.uSp;
  let t = render.uTime - render.uStart - length(fromCpu) / 400.0 - lag;
  let up = smoothstep(0.0, 0.6, t) * (1.0 - smoothstep(0.0, 0.8, render.uTime - render.uStop - lag));
  if (typ == Z_DISK) { if (t > 0.0 && render.uTime < render.uStop) { L.act = t; } return; }
  if (typ == Z_DISPLAY) { displayLook(c, t, lag, up, L); return; }
  if (t <= 0.0 || typ == Z_SPARE) { return; }   // 備用擴展槽：待命，旗放下
  let mi = c / uPeriod; let lc = c - mi * uPeriod;
  let row = lc.y - uAisle;                      // 部件內第幾排（0..289，由南往北）
  if (typ == Z_ALU) {
    // 運算器：2 × 2 人一組、每秒 4 拍，全陣最劇烈（原著：「像一片燃燒的火藥」）
    L.fl = bitFlags(blockBit(c, c / 2, t * 4.0, 0.25, 0.2), up);
  } else if (typ == Z_RAM) {
    // 內存：8 人一個字、4 排一列，字逐列寫入（寫入點由南往北掃過）；多色旗（見 colorFlags）
    colorFlags(c, vec2i(c.x / 8, c.y / 4), t * 0.7 - f32(row / 4) / 12.0, 0.25, up, L);
  } else if (typ == Z_CACHE) {
    // 快取：同樣逐列寫入，字較小、寫得更快
    L.fl = bitFlags(blockBit(c, vec2i(c.x / 8, c.y / 2), t * 2.0 - f32(row / 2) / 24.0, 0.5, 0.15), up);
  } else if (typ == Z_CONTROL) {
    // 控制器：指令（每 10 排一行）每拍一行依序掃過，每 16 拍跳到別處（分支）；其餘各行放下
    let st = t * 3.0; let k = floor(st);
    let ki = i32(k); let line = row / 10;
    let pc1 = (i32(hashc(mi, ki / 16 + 900) * 29.0) + ki % 16) % 29;
    let pc0 = (i32(hashc(mi, (ki - 1) / 16 + 900) * 29.0) + (ki + 15) % 16) % 29;
    let a = smoothstep(0.0, 0.3, st - k);
    let key = vec2i(c.x / 3, line);
    L.fl = up * ((select(0.0, a, line == pc1)) * bitFlags(bitAt(c, key, ki, 0.0), 1.0)
               + (select(0.0, 1.0 - a, (line == pc0 && ki > 0))) * bitFlags(bitAt(c, key, ki - 1, 0.0), 1.0));
  } else if (typ == Z_REGISTER) {
    // 寄存器組：8 位元一個字（每 9 人一組，第 9 人放下作為字間空隙），每個字在自己的時刻換值
    let col = lc.x - uAisle; let w = col / 9;
    if (col - w * 9 == 8) { return; }
    let s = t * 0.8 + hashc(vec2i(mi.x * 40 + w, c.y), 31) * 7.0;
    L.fl = bitFlags(blockBit(c, c, s, 0.3, 0.0), up);
  } else if (typ == Z_STATUS) {
    // 狀態寄存器：每 4 × 4 人一個旗標，各自 6~16 s 才翻一次
    let key = c / 4;
    L.fl = bitFlags(blockBit(c, key, t / (6.0 + 10.0 * hashc(key, 33)) + hashc(key, 34), 0.08, 0.0), up);
  } else if (typ == Z_STACK) {
    // 堆棧：棧底在部件南緣，棧頂隨呼叫與返回起落（一次推入或彈出 10 排）；已用部分舉旗、其餘放下
    let h = 0.5 + 0.28 * sin(0.45 * t + hashc(mi, 35) * 6.28) + 0.17 * sin(1.3 * t + hashc(mi, 36) * 6.28);
    let top = floor(clamp(h, 0.04, 0.96) * 29.0) * 10.0;
    L.fl = bitFlags(bitAt(c, vec2i(c.x / 8, c.y / 2), 0, 0.12), up * step(f32(row), top - 0.5));
  } else if (typ == Z_ROM) {
    // 唯讀記憶體：引導程序，啟動後圖樣固定不變
    L.fl = bitFlags(bitAt(c, vec2i(c.x / 4, c.y / 2), 0, 0.1), up);
  } else if (typ == Z_IO || typ == Z_DISPCTL || typ == Z_DISKCTL) {
    // 輸入輸出、顯示與硬碟控制器：掃描線由南往北走過部件，線後 40% 的排舉旗顯示這一輪的資料，其餘放下
    let P = select((select(5.0, 2.0, typ == Z_DISPCTL)), 3.0, typ == Z_IO);
    let sc = t / P; let k = floor(sc);
    let d = (sc - k) * 1.4 * 290.0 - f32(row);
    let r = smoothstep(0.0, 2.0, d) * (1.0 - smoothstep(112.0, 116.0, d));
    L.fl = bitFlags(bitAt(c, vec2i(c.x / 6, c.y), i32(k), 0.1), up * r);
  } else {
    // 插件與浮點協處理器：一般運算（12 × 2 人一組，東西向的時脈波；浮點協處理器較快）
    let rate = select(1.3, 2.0, typ == Z_FPU);
    L.fl = bitFlags(blockBit(c, vec2i(c.x / 12, c.y / 2), t * rate - f32(lc.x / 12) / 10.0, 0.35, 0.12), up);
  }
}
// 軍陣微擾（hc-look-color）：35% 的人手臂舉不到頂（舉起程度 × 0.85；test_hc_interact 以 > 0.8 判定「舉旗」），打破複製感；其餘的微擾在別處：格心 ±3 cm、
// 朝向 ±8°（personYaw）、身高 ±5%（personScale）、揮旗相位（poseLocal 的 phase）、反應時間 0~0.25 s（cellPattern 的 lag）。
// 只縮小舉起程度、依格雜湊決定：旗面仍在自己的格子內、圖樣的位元不變（舉旗與否不變），錄影可重現。
// 電路區（模擬結果）與顯示陣列（點陣螢幕要齊）不變
fn cellPattern(c: vec2i, L: ptr<function, Look>) {
  cellPatternBase(c, L);
  if (L.kind == 0 && !inRect(c, render.uZoneRect)) { L.fl *= select(1.0, 0.85, (hashc(c, 61) < 0.35)); }
}
fn cellLook(c: vec2i) -> Look { var L = cellBase(c); cellPattern(c, &L); return L; }
`;

// 近景士兵的姿勢（vertex shader）。頂點屬性與相機矩陣由進入點寫入 vx*
export const poseSrc = (mode) => /* wgsl */ `
const SOLDIER_MODE = ${mode};
var<private> vxPos: vec3f; var<private> vxPart: f32; var<private> vxSeg: f32;
var<private> vxSide: f32;   // 0 身體、+1 左臂與白旗、−1 右臂與黑旗
var<private> vxInst: i32; var<private> vxProj: mat4x4f; var<private> vxView: mat4x4f;

const BIG = vec2f(${BIG[0].toFixed(2)}, ${BIG[1].toFixed(2)});
fn rotX(a: f32) -> mat3x3f { let c = cos(a); let s = sin(a); return mat3x3f(1, 0, 0, 0, c, s, 0, -s, c); }
// 硬碟文士：兩臂前伸（−55°），左手的旗面改成胸前的竹簡、右手的旗桿縮成一支直立的筆，左旗桿與右旗面隱藏；
// 啟動後右臂小幅起落（寫字）。回傳 false = 這個頂點隱藏
fn scribePose(p: ptr<function, vec3f>, n: ptr<function, vec3f>, L: Look, phase: f32, pivot: vec3f, hand: vec3f) -> bool {
  var ang = -0.95;
  if (vxSide < 0.0) {
    // 每人的起筆延遲（0~1.6 s）、運筆快慢（±15%）與停頓蘸墨（抬手 ~9°）的時刻各不相同
    let a = max(L.act - 0.25 * phase, 0.0); let on = smoothstep(0.0, 0.4, a); let q = 0.85 + 0.3 * fract(phase * 2.7);
    let wr = smoothstep(-0.75, -0.45, sin(a * 0.8 * q + 3.0 * phase));   // 1 = 在寫、0 = 停頓
    ang += on * (wr * (0.05 * sin(a * 9.0 * q + phase) + 0.03 * sin(a * 3.1 * q + 2.0 * phase)) - 0.16 * (1.0 - wr));
  }
  let Ra = rotX(ang);
  if (vxSeg < 0.5) { *p = pivot + Ra * (*p - pivot); *n = Ra * *n; return true; }
  if (vxSide > 0.0) {
    if (vxPart < 3.5) { return false; }
    let u = (p.x - hand.x - render.uFlagX0) / render.uFlagW; let v = (p.y - render.uFlagZ0) / (render.uFlagZ1 - render.uFlagZ0);
    *p = vec3f(-0.21 + 0.42 * u, 1.04 + 0.12 * v, 0.47 - 0.13 * v);   // 竹簡：下緣離身體較遠，朝上方的臉傾斜
    *n = (select(-1.0, 1.0, (n.z >= 0.0))) * vec3f(0.0, 0.735, 0.678);
    return true;
  }
  if (vxPart > 3.5) { return false; }
  *p = pivot + Ra * (hand - pivot) + (*p - hand) * vec3f(1.0, 0.08, 1.0);   // 筆：旗桿以手為中心縮成 17 cm
  return true;
}
// 與 blender/scenes/human_computer/build.py 的 pose() 相同：手臂繞肩轉 uRaise·r；旗桿隨手移動並前傾 uTilt·r；
// 旗面寬度 mix(uFurl, 1, r)，舉起時隨風飄動。顯示陣列只有左手一面大旗（旗面放大 BIG 倍、旗桿加長到旗面頂端）。
// 回傳 false = 這個頂點隱藏
fn poseLocal(p: ptr<function, vec3f>, n: ptr<function, vec3f>, L: Look, phase: f32) -> bool {
  if (abs(vxSide) < 0.5) { return true; }
  let pivot = vec3f(vxSide * render.uShoulder.x, render.uShoulder.y, 0.0);
  let hand = vec3f(vxSide * render.uHand.x, render.uHand.y, 0.0);
  if (L.kind == 2) { return scribePose(p, n, L, phase, pivot, hand); }
  if (L.kind == 1 && vxSide < 0.0 && vxSeg > 0.5) { return false; }
  let r = select(L.fl.y, L.fl.x, (vxSide > 0.0));
  let Ra = rotX(render.uRaise * r);
  if (vxSeg < 0.5) { *p = pivot + Ra * (*p - pivot); *n = Ra * *n; return true; }
  let x0 = hand.x + render.uFlagX0; var fw = render.uFlagW;
  if (L.kind == 1) {
    if (vxPart > 3.5) { p.x = x0 + (p.x - x0) * BIG.x; p.y = render.uFlagZ0 + (p.y - render.uFlagZ0) * BIG.y; fw *= BIG.x; }
    else if (p.y > hand.y) { p.y = hand.y + (p.y - hand.y) * render.uPoleBig; }
  }
  if (vxPart > 3.5) {
    let w = (p.x - x0) / fw;
    // 大旗放下時整面捲在旗桿上（寬度 0）：遠景代理不畫放下的旗，收起的大旗若留 12 cm 寬的色條，近景與遠景交界會跳色
    p.x = x0 + (p.x - x0) * mix(select(render.uFurl, 0.0, L.kind == 1), 1.0, r);
    p.z += r * 0.07 * w * sin(9.0 * w - render.uTime * 5.0 + phase);
  }
  let Rp = rotX(render.uTilt * r);
  *p = pivot + Ra * (hand - pivot) + Rp * (*p - hand);
  *n = Rp * *n;
  return true;
}
// 各部位的顏色：戰袍依部件偏好、旗面依 cellLook；文士換成布袍、腰帶、竹簡與筆
// y：靜止姿勢的高度。頸部（1.38~1.52 m；H 是領口的布、LOD0 是頸）是領
fn partAlbedo(part: i32, c: vec2i, L: Look, y: f32) -> vec3f {
  if (abs(vxSide) < 0.5 && (part == 1 || part == 0) && y > 1.38 && y < 1.505) { return select(C_COLLAR, C_COLLAR_W, L.kind == 2); }
  if (L.kind == 2 && part == 6 && y > 1.68) { return C_CROWN; }
  if (L.kind == 2) {
    if (part == 1) { return robeColor(c); }
    if (part == 2) { return robeColor(c) * 0.85; }
    if (part == 8) { return C_CORD; }
    if (part == 4) { return C_SLIPS; }
    if (part == 3) { return vec3f(0.03); }
  }
  if (part == 1) { return uTunics.value[tunicIdx(c, L.typ)].xyz; }
  if (part == 4) { return L.c0; }
  if (part == 5) { return L.c1; }
  return uPalette.value[part].xyz;
}
// 格子 c 的士兵由 LOD0 漸變到 H 的混合比 b（0 = 只畫 LOD0、1 = 只畫 H；窗口外為 0）。各 draw 用同一個 b：
// LOD0 主 draw 只畫 b = 0、H 畫 b > 0、漸變 draw 畫 0 < b < 1，網點互補，每個像素恰好由其中一個模型畫
var<private> gBlend: f32;
fn hiBlend(c: vec2i) -> f32 {
  if (render.uWinHi.w == 0 || !inRect(c, vec4i(render.uWinHi.xy, render.uWinHi.zz))) { return 0.0; }
  let q = vec2f(-render.uHalf + (f32(c.x) + 0.5) * render.uSp, render.uHalf - (f32(c.y) + 0.5) * render.uSp) - render.uHiFade.xy;
  let w = render.uHiFade.z * (1.0 - smoothstep(${HI_FADE[0].toFixed(2)}, ${HI_FADE[1].toFixed(2)}, max(abs(q.x), abs(q.y))));
  const XW = ${XFADE.toFixed(2)};
  return clamp((w - hashc(c, 47) * (1.0 - XW)) / XW, 0.0, 1.0);
}
// 以格心上方 1.8 m、半徑 2.6 m 的球包住一名士兵的所有姿勢（大旗外緣距球心 ≤ 2.4 m、腳 ≤ 1.9 m），判斷是否整個在
// 投影的左、右、上、下平面之外（平面法線長度由投影矩陣的列求得，透視與正交投影皆適用；前後不剔除，交給裁切）
// LOD0 的兩個 draw 只收到 army.js fillList 篩過的格子：那裡用同樣的平面、較寬的邊界，這裡改條件時要一起改
fn soldierCulled(C: vec3f) -> bool {
  const RS = ${CULL_R.toFixed(1)};
  let q = vxProj * (vxView * vec4f(C.x, ${CULL_Y.toFixed(1)}, C.z, 1.0));
  let P = vxProj;
  let r0 = vec3f(P[0][0], P[1][0], P[2][0]); let r1 = vec3f(P[0][1], P[1][1], P[2][1]); let r3 = vec3f(P[0][3], P[1][3], P[2][3]);
  let mx = RS * max(length(r0 - r3), length(r0 + r3)); let my = RS * max(length(r1 - r3), length(r1 + r3));
  return q.x - q.w > mx || -q.x - q.w > mx || q.y - q.w > my || -q.y - q.w > my;
}
// 窗口內編號 vxInst 的士兵（LOD0 的編號來自 army.js 的名單，H 與漸變是 instance_index）：窗口內的格子 → 世界座標與法線；
// 格子沒人時整個士兵縮到地底一點（退化三角形不會被畫出），不持有的旗桿、旗面同樣整塊縮到地底
// 高細節網格，實例對應 uWinHi 的格子，畫 b > 0 的人；漸變：LOD0 網格對應 uWinHi，畫漸變中（0 < b < 1）的人；
// 否則（LOD0 主 draw）對應 uWin，只畫 b = 0 的人。混合比存在 gBlend
fn soldierWorld(n: ptr<function, vec3f>, c: ptr<function, vec2i>, L: ptr<function, Look>) -> vec3f {
  // SOLDIER_MODE 是各 draw 自己的常數（見 poseSrc）：0 LOD0 主 draw、1 陰影貼圖（畫 H 的人也由 LOD0 投影）、2 高細節、3 漸變中的 LOD0
  var skip = false;
  if (SOLDIER_MODE >= 2) {
    *c = render.uWinHi.xy + vec2i(vxInst % render.uWinHi.z, vxInst / render.uWinHi.z);
    gBlend = hiBlend(*c);
    skip = gBlend <= 0.0 || (SOLDIER_MODE == 3 && gBlend >= 1.0);
  } else {
    *c = render.uWin.xy + vec2i(vxInst % render.uWin.z, vxInst / render.uWin.z);
    gBlend = 0.0;
    if (SOLDIER_MODE == 0) { gBlend = hiBlend(*c); skip = gBlend > 0.0; }
  }
  // 整名士兵（含舉起的大旗）都在視錐（陰影貼圖的 draw 則是陰影相機的視錐）左右上下四面之外：不算外觀與姿勢
  if (soldierCulled(cellCenter(*c))) { *L = Look(vec2f(0.0), render.uWhite, render.uBlack, 0, 0, -1.0); return vec3f(0.0, -1.0e4, 0.0); }
  *L = cellLook(*c);
  var p = vxPos;
  let vis = poseLocal(&p, n, *L, hashc(*c, 5) * 6.283);
  // 頭（身體網格 1.46 m 以上，頸部漸變）朝自己的方向，其餘隨身體轉；身高縮放以腳底為原點
  let yw = personYaw(*c, L.kind);
  let yaw = select(yw.x, mix(yw.x, yw.y, smoothstep(1.46, 1.53, vxPos.y)), (abs(vxSide) < 0.5));
  let Ry = mat3x3f(cos(yaw), 0, -sin(yaw), 0, 1, 0, sin(yaw), 0, cos(yaw));
  var sel0: f32; if (L.kind == 1) { sel0 = 1.0; } else { sel0 = personScale(*c); }
  p = Ry * p * (sel0) + cellCenter(*c);
  *n = Ry * *n;
  if (render.uWin.w == 0 || skip || !occupied(*c) || !vis) { p = vec3f(0.0, -1.0e4, 0.0); }
  return p;
}
`;

// 近景士兵的程序化細節（甲片、衣褶、行縢、髮絲），依靜止姿勢的局部座標 p
export const DETAIL = /* wgsl */ `

fn hcHash(q: vec2f) -> f32 { return fract(sin(dot(q, vec2f(127.1, 311.7))) * 43758.5453); }
fn hcNoise(q: vec2f) -> f32 {
  let i = floor(q); let f = fract(q); let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hcHash(i), hcHash(i + vec2f(1, 0)), u.x), mix(hcHash(i + vec2f(0, 1)), hcHash(i + vec2f(1, 1)), u.x), u.y);
}
var<private> gMetal: f32 = 0.0;   // 金屬度：甲釘、青銅帶鉤
fn hcFine(p: vec3f, info: vec4f, alb: ptr<function, vec3f>, rough: ptr<function, f32>, fw: f32) -> f32 {
  let fade = 1.0 - smoothstep(0.004, 0.012, fw);
  if (fade <= 0.0) { return 0.0; }
  let part = i32(info.x + 0.5);
  let body = abs(info.y) < 0.5; let scribe = info.z > 1.5;
  let ang = atan2(p.x, p.z);    // 繞身體中軸的方位角，0 = 正前
  let a0 = *alb;
  let r0 = *rough;
  var h = 0.0;
  if (part == 2 && body && !scribe) {
    // 一圈 COLS 片（半徑 0.24 m 處每片 5.03 cm）：整數片數，背後中線兩側的甲片才接得上
    const RH = 0.052; const COLS = 30.0; const CW = 6.2832 * 0.24 / COLS;
    let v = (p.y - 0.8) / RH; let row = floor(v); let fy = fract(v);
    let u = ang * (COLS / 6.2832) + 0.5 * glMod(row, 2.0); let col = glMod(floor(u), COLS); let fx = fract(u);
    let e = min(min(fx, 1.0 - fx) * CW, min(fy, 1.0 - fy) * RH);
    let plate = smoothstep(0.0006, 0.0018, e);
    let rq = vec2f(((fx - (select(0.75, 0.25, (fx < 0.5)))) * CW), (fy - 0.76) * RH);
    let rv = 1.0 - smoothstep(0.0024, 0.0034, length(rq));
    h = plate * (0.0008 + 0.0028 * (1.0 - fy)) + rv * 0.0018;
    *alb = mix(uPalette.value[8].xyz * 0.6, *alb * (0.84 + 0.32 * hcHash(vec2f(row, col) + info.w)), plate);
    *alb = mix(*alb, uPalette.value[12].xyz * 0.75, rv);
    *rough = mix(0.75, mix(*rough, 0.35, rv), plate);
    gMetal = rv * fade;   // 青銅甲釘是金屬：高光帶銅色、沒有漫射
  } else if (part == 1) {
    let n = hcNoise(p.xy * 60.0 + info.w * 17.0);
    if (body) { h = 0.004 * sin(ang * 13.0 + 3.0 * hcNoise(p.xz * 8.0 + p.y * 4.0 + info.w)) * (1.0 - smoothstep(0.5, 1.0, p.y)); }
    else { h = 0.002 * sin(p.y * 70.0 + 4.0 * hcNoise(p.yz * 25.0)); }
    *alb *= 0.9 + 0.2 * n;
  } else if (part == 7 && p.y > 0.05 && p.y < 0.5) {   // 行縢只纏在小腿（0.06 m 以上）：鞋高 ≤ 0.042 m
    let la = atan2(p.x - sign(p.x) * 0.1, p.z);
    let b = fract(p.y / 0.045 + sign(p.x) * la / 6.2832);
    h = 0.0015 * sin(6.2832 * b);
    *alb *= 0.82 + 0.3 * b;
  } else if (part == 6) {
    h = 0.0002 * sin(ang * 90.0 + p.y * 30.0);
    *alb *= 0.92 + 0.16 * hcNoise(p.xz * 360.0 + vec2f(p.y * 60.0, 0.0));
  } else if (part == 0) {
    *alb *= 0.94 + 0.12 * hcNoise(p.xy * 80.0);
  }
  *alb = mix(a0, *alb, fade);
  *rough = mix(r0, *rough, fade);
  return h * fade;
}
fn hcDetail(p: vec3f, info: vec4f, alb: ptr<function, vec3f>, rough: ptr<function, f32>, fw: f32) -> f32 {
  let h = hcFine(p, info, alb, rough, fw);
  if (i32(info.x + 0.5) == 2 && abs(info.y) < 0.5 && info.z < 1.5 && length(vec2f(p.x / 1.3, p.z / 0.95)) < 0.25) {
    // 綴繩（不隨距離淡出）：寬 1.2 cm，以像素足跡做盒狀濾波（遠處不閃爍）；位置與 build.py soldier_body 的 LOD0 綴繩相同
    let dy = min(min(abs(p.y - 1.112), abs(p.y - 1.216)), abs(p.y - 1.32));
    let cord = clamp((0.006 - dy) / max(fw, 1e-4) + 0.5, 0.0, 1.0);
    *alb = mix(*alb, uPalette.value[8].xyz, cord);
    *rough = mix(*rough, uRough.value[8].x, cord);
  }
  if (i32(info.x + 0.5) == 2 && abs(info.y) < 0.5 && info.z > 1.5 && p.z > 0.0 && p.y > 1.12) {
    // 文士的交領：胸前兩道 1.6 cm 寬的米白邊，由頸側斜向下在胸口相交（同樣以像素足跡做盒狀濾波、不隨距離淡出）
    let dx = abs(abs(p.x) - 0.32 * (p.y - 1.16));
    *alb = mix(*alb, SCRIBE_COLLAR, clamp((0.008 - dx) / max(fw, 1e-4) + 0.5, 0.0, 1.0) * step(1.16, p.y));
  }
  return h;
}
`;
export const SOLDIER_TEX = /* wgsl */ `

// 照片材質（figtex.js）依部位對應：麻布＝戰袍、袖、行縢、文士布袍；漆皮＝甲；皮革＝鞋、腰帶與綴繩；皮膚＝臉、手、唇。
// 旗面（part 4、5）不貼：放下時旗面寬度縮成 uFurl（約 1/10，見 poseLocal），不是剛體，靜止姿勢座標的高度梯度換到螢幕空間後
// 斜率被放大約 10 倍，5 m 外就成了電視雜訊般的密紋（test_hc_render 的 figflags 段）。
// 各材質的尺寸與強度見 figtex.js 的 FIG_LAYERS。回傳物件空間的高度梯度
fn soldierTex(p: vec3f, n: vec3f, info: vec4f, dpx: vec3f, dpy: vec3f, alb: ptr<function, vec3f>, rough: ptr<function, f32>) -> vec3f {
  let part = i32(info.x + 0.5);
  let scribe = info.z > 1.5;
  if (part == 12) { gMetal = 0.9; }
  if (part == 1 || (part == 2 && scribe) || (part == 7 && p.y > 0.05)) { return figMat(p, n, dpx, dpy, FIG_LINEN, alb, rough); }
  if (part == 2) { return figMat(p, n, dpx, dpy, FIG_LACQUER, alb, rough); }
  if (part == 7 || part == 8) { return figMat(p, n, dpx, dpy, FIG_LEATHER, alb, rough); }
  if (part == 0 || part == 10) { return figMat(p, n, dpx, dpy, FIG_SKIN, alb, rough); }
  return vec3f(0.0);
}
`;

export const GROUND = /* wgsl */ `

//   uniform sampler2D uDirtD, uDirtN;     // 細砂土：dirt（2 m、6.2 m 兩種尺度）
//   uniform sampler2D uMudD, uMudN;       // 鬆土與碎石：brown_mud_dry（主幹 1.3 m、平原 1.7 m 一張）
//   uniform sampler2D uCrackD;            // 窪地的乾裂泥：dry_ground_01（3 m 一張，只取明暗）
//   uniform sampler2D uGrassD, uGrassN;   // 平原的枯草：aerial_grass_rock（23 m、61 m 兩種尺度）
//   uniform sampler2D uNoise;             // 四個通道各一張可無縫重複的 fBm（見 noiseTexture）
//   uniform sampler2D uRelief;            // 起伏的高度場（見 reliefTexture）：rg = 梯度 / uReliefG、b = 高度
//   uniform float uReliefG;

// 地面用色（線性 RGB）。黃土高原秋冬的平原：乾黃土、一般褐黃土、較濕的暗褐土、灰白的乾泥（鹽鹼）
// 飽和度壓低（黃土實景照片的飽和度約 0.25~0.35；色票直接用貼圖平均色時整片偏淡黃、像沙地）
const C_LOESS = vec3f(0.26, 0.215, 0.165); const C_TAN = vec3f(0.165, 0.132, 0.098); const C_DARK = vec3f(0.085, 0.068, 0.052);
const C_ASH = vec3f(0.25, 0.235, 0.21); const C_ROAD = vec3f(0.42, 0.38, 0.32);   // 道路沿用淺色：原著「幾十條白線」
const C_STRAW = vec3f(0.19, 0.16, 0.10); const C_OLIVE = vec3f(0.085, 0.085, 0.05);   // 枯草、仍帶綠的草（草叢自身的陰影，比裸土暗）

// 大尺度雜訊：以貼圖取代逐像素的 fbm()。uv 1 = 基本八度的 8 個晶格，故 N(xz · f / 8) 的晶格間距 = 1/f 公尺。
// N 固定取 mip 0（分支內、沒有像素足跡時用）；Nf 依像素足跡取 mip（高空看時 fBm 最細的八度小於一個像素，取 mip 0
// 會閃成雜點），並可旋轉、平移取樣，打散 256 texel 一張的重複
fn N(uv: vec2f) -> vec4f { return textureSampleLevel(uNoise, uNoise_sampler, uv, 0.0); }
fn Nf(p: vec2f, dx: vec2f, dy: vec2f, f: f32, R: mat2x2f, o: f32) -> vec4f {
  let s = f / 8.0;
  return textureSampleGrad(uNoise, uNoise_sampler, R * p * s + o, R * dx * s, R * dy * s);
}
// 照片貼圖的細節比值（平均 ≈ 1）：貼圖 ÷ 它 1/16 張的模糊版本（mip 7）。貼圖本身的大塊明暗每張重複一次，遠看成格紋，
// 故只留 1/16 張以下的細節；像素足跡大於 1/16 張時比值趨近 1（不閃爍）
fn detailR(t: texture_2d<f32>, t_sampler: sampler, uv: vec2f, gx: vec2f, gy: vec2f) -> vec3f {
  let l = max(7.0, log2(max(length(gx), length(gy)) * 2048.0));
  return textureSampleGrad(t, t_sampler, uv, gx, gy).xyz / max(textureSampleLevel(t, t_sampler, uv, l).xyz, vec3f(0.005));
}
// 法線貼圖 → 世界坡度 (dh/dx, dh/dz)。b = (x, −z) 經 R 旋轉後取樣（R = 單位矩陣時切線 x = 世界 x、y = 世界 −z），
// 坡度旋轉回世界方向，低角度太陽下旋轉取樣的兩層受光才一致
fn nSlope(t: texture_2d<f32>, t_sampler: sampler, uv: vec2f, gx: vec2f, gy: vec2f, R: mat2x2f) -> vec2f {
  let n = textureSampleGrad(t, t_sampler, uv, gx, gy).xyz * 2.0 - 1.0;
  let s = (-n.xy / max(n.z, 0.3)) * R;
  return vec2f(s.x, -s.y);
}

// 地表起伏：三個尺度（150 m、27 m、5.3 m 一張）的高度場，各自旋轉、平移取樣。回傳 (dh/dx, dh/dz, h)：坡度給法線，
// h（約 −0.4..0.4，以大尺度為主）給顏色。依像素足跡取 mip：比像素小的起伏梯度平均後趨近 0，遠處法線不閃爍
fn relief(p: vec2f, dx: vec2f, dy: vec2f) -> vec3f {
  const T = vec3f(150.0, 27.0, 5.3);   // 一張的邊長（m）
  const A = vec3f(2.5, 0.8, 0.08);     // 高度振幅（m）：坡度 ∝ A / T
  const H = vec3f(0.6, 0.3, 0.1);      // 顏色用的權重
  var r = vec3f(0.0);
  for (var k = 0; k < 3; k++) {
    let R = rot2(1.9 * f32(k) + 0.4);
    let t = textureSampleGrad(uRelief, uRelief_sampler, R * p / T[k] + 0.29 * f32(k), R * dx / T[k], R * dy / T[k]);
    r = vec3f(r.xy + (((t.xy * 2.0 - 1.0) * (render.uReliefG * A[k] / T[k])) * R), r.z);   // uv 的梯度轉回世界方向（Rᵀ g）
    r.z += (t.z * 2.0 - 1.0) * H[k];
  }
  return r;
}

// 補給道路（原著：「從主板各個邊緣，有幾十條白線在大地上輻射向各個方向，消失在遙遠的天邊」）：從方陣中心出發的
// 射線（方位角均分 44 份、各自偏移），出了方陣後沿途緩慢蜿蜒，半寬 3~5 m；城樓所在的正南方 ±11° 不設路。
// 回傳路面覆蓋率（以像素足跡 fw 做盒狀濾波，遠處細路自然變淡）；rut = 車轍（輪距 1.4 m）、rutS = 車轍凹槽的坡度
fn roadMask(xz: vec2f, fw: f32, rut: ptr<function, f32>, rutS: ptr<function, vec2f>) -> f32 {
  *rut = 0.0; *rutS = vec2f(0.0);
  let d = max(abs(xz.x), abs(xz.y)) - render.uHalf;
  if (d < -2.0) { return 0.0; }
  const K = 44.0; const TAU = 6.2831853;
  let r = length(xz); let th = atan2(xz.x, xz.y);   // th = 0：正南（+Z，城樓方向）
  let u = th / TAU * K; var m = 0.0;
  let sFade = 1.0 - smoothstep(0.04, 0.2, fw);   // 凹槽比像素窄時看不出受光
  for (var dk = -1; dk <= 1; dk++) {
    let k = floor(u) + f32(dk); let kk = glMod(k, K);
    let h1 = hash13(vec3f(kk, 3.7, 1.3)); let h2 = hash13(vec3f(kk, 8.1, 2.9));
    let thk = (k + 0.5 + (h1 - 0.5) * 0.7) * TAU / K;
    if (abs(glMod(thk + 3.14159265, TAU) - 3.14159265) < 0.19) { continue; }
    let off = r * sin(th - thk) + 40.0 * (N(vec2f(r * 0.0015 / 8.0, kk * 0.173)).y - 0.5) * smoothstep(0.0, 400.0, d);
    let hw = 3.0 + 2.0 * h2;
    m = max(m, clamp((hw + 0.5 * fw - abs(off)) / fw, 0.0, 1.0) * min(1.0, 2.0 * hw / fw));
    let ro = abs(off) - 0.7;   // 到車轍中線的距離（外側為正）
    let rc = clamp((0.15 + 0.5 * fw - abs(ro)) / fw, 0.0, 1.0) * min(1.0, 0.3 / fw);
    if (rc > *rut) {
      *rut = rc;
      // 橫斷面：深 5 cm、寬 ~0.25 m 的高斯凹槽；off 的梯度 ≈ 道路的橫向 (cos θk, −sin θk)
      *rutS = (0.1 * ro / 0.0144 * exp(-ro * ro / 0.0144)) * sign(off) * vec2f(cos(thk), -sin(thk)) * sFade;
    }
  }
  return m * smoothstep(-2.0, 2.0, d);
}

// 蹄印：每 cell 公尺一格、density 比例的格子有一個馬蹄形（橢圓去掉後緣）的凹痕，方向隨機。回傳凹陷程度 0..1；
// slope = 坑壁的坡度（朝坑外升高）。像素足跡大於 ~10 cm 時淡出（平均成整體較暗，由呼叫端的顏色處理）
fn hoofPrints(xz: vec2f, cell: f32, density: f32, fw: f32, slope: ptr<function, vec2f>) -> f32 {
  *slope = vec2f(0.0);
  let fade = 1.0 - smoothstep(0.05, 0.15, fw);
  if (fade <= 0.0) { return 0.0; }
  let hp = xz / cell; let hc = floor(hp);
  let hr = hash22(hc + 31.0);
  let dw = (hp - hc - (hash22(hc) * 0.6 + 0.2)) * cell; let dv = rot2(hr.x * 6.2832) * dw;
  let e0 = length(dv / vec2f(0.06, 0.07)); let e1 = length((dv - vec2f(0.0, 0.035)) / vec2f(0.035, 0.05));
  let dent = (1.0 - smoothstep(0.8, 1.0, e0)) * smoothstep(0.8, 1.0, e1) * step(hr.y, density) * fade;
  *slope = dent * 0.8 * dw / max(length(dw), 1e-3);
  return dent;
}

// ~110 m 的明暗：兩個不同尺度與方向的取樣平均（避免單一取樣 890 m 的重複週期），再拉回對比
fn groundMid(xz: vec2f, dx: vec2f, dy: vec2f) -> f32 {
  let m = 0.5 * (Nf(xz, dx, dy, 0.009, rot2(0.7), 0.0).y + Nf(xz, dx, dy, 0.0063, rot2(2.3), 0.31).z);
  return clamp(0.5 + (m - 0.5) * 1.6, 0.0, 1.0);
}
// 方陣邊緣 30~90 m 內被踩實（d = 到方陣邊緣的距離，外側為正）：較暗、較平滑、沒有草
fn edgeBand(d: f32, mid: f32) -> f32 { return 1.0 - smoothstep(30.0, 90.0, d + 40.0 * (mid - 0.5)); }
// 方陣外的草（0..1）：數百公尺的草地分布＋處處稀疏的草，再以 ~3 m 的叢聚打散（草一叢一叢、中間露土）；
// e = 邊緣踩實帶、road = 道路。近處的草叢模型（ground_detail.js）依同一函式分布
fn plainGrass(xz: vec2f, dx: vec2f, dy: vec2f, fine: f32, e: f32, road: f32) -> f32 {
  var g = smoothstep(0.42, 0.66, Nf(xz, dx, dy, 0.0035, rot2(1.3), 0.57).x + 0.3 * (fine - 0.5));
  let clump = Nf(xz, dx, dy, 0.33, rot2(0.9), 0.4).y;
  g = max(0.75 * g, 0.14) * smoothstep(0.4, 0.62, clump + 0.3 * g);
  return g * (1.0 - e) * (1.0 - road);
}
// 空格四周的遮蔽（環境光）：有人的格子 0.55；空格看東西南北 2 格外有幾邊站著人，窄縫（走線、塊間的縫）兩側是人牆，
// 降到 0.72；12 m 寬的通道中央仍是 1。近景地面與遠景 DDA 共用
fn groundOpen(c: vec2i) -> f32 {
  if (occupied(c)) { return 0.55; }
  let n = f32(occupied(c + vec2i(2, 0))) + f32(occupied(c - vec2i(2, 0)));
  let m = f32(occupied(c + vec2i(0, 2))) + f32(occupied(c - vec2i(0, 2)));
  return 1.0 - 0.14 * max(n, m);
}
// 近處草叢碎石的分布用：x = 草的覆蓋率、y = 道路、z = 地面種類（0 方陣外、1 有人的格子、2 通道、3 總線主幹）
fn groundZone(xz: vec2f) -> vec3f {
  let d = max(abs(xz.x), abs(xz.y)) - render.uHalf;
  if (d <= 0.0) {
    let c = cellAt(vec3f(xz.x, 0.0, xz.y));
    return vec3f(0.0, 0.0, select(select(2.0, 1.0, occupied(c)), 3.0, inTrunk(c)));
  }
  let g0 = vec2f(0.05, 0.0); let g1 = vec2f(0.0, 0.05);
  let mid = groundMid(xz, g0, g1); let fine = Nf(xz, g0, g1, 0.04, mat2x2f(1.0, 0.0, 0.0, 1.0), 0.0).w;
  var rut: f32; var rutS: vec2f;
  let road = roadMask(xz, 0.05, &rut, &rutS);
  return vec3f(plainGrass(xz, g0, g1, fine, edgeBand(d, mid), road), road, 0.0);
}

// 地面的反照率、世界法線與粗糙度。dx、dy = 像素在地面上的足跡（m；地面網格用 dFdx，DDA 用解析值）
fn groundSurf(xz: vec2f, dx: vec2f, dy: vec2f, alb: ptr<function, vec3f>, nW: ptr<function, vec3f>, rough: ptr<function, f32>) {
  let fw = max(max(length(dx), length(dy)), 1e-3);   // 長軸（低角度時沿視線拉長），細路與車轍橫過畫面時才不會斷成虛線
  let near = min(length(dx), length(dy)) < 0.6;       // 貼圖細節還看得出來；之外 detailR 趨近 1，省下取樣
  let I = mat2x2f(1.0, 0.0, 0.0, 1.0);
  let b = vec2f(xz.x, -xz.y); let bx = vec2f(dx.x, -dx.y); let by = vec2f(dy.x, -dy.y);   // 貼圖座標（切線 y = 世界 −z）
  // ---- 大尺度的土色：空拍看到的斑塊（~220 m，扭曲成不規則形）、偏灰的區域（~900 m）、窪地較濕較暗、細部明暗
  let big = Nf(xz, dx, dy, 0.0011, I, 0.0).x;
  let wq = Nf(xz, dx, dy, 0.003, I, 0.61).yz - 0.5;
  let field = Nf(xz + wq * 300.0, dx, dy, 0.0045, rot2(0.5), 0.13).w;
  let mid = groundMid(xz, dx, dy);
  let fine = Nf(xz, dx, dy, 0.04, I, 0.0).w;    // ~25 m
  let rel = relief(xz, dx, dy);
  var S = rel.xy;                                // 坡度 (dh/dx, dh/dz)，最後轉成法線
  let wet = clamp(0.45 - 1.2 * rel.z + 0.6 * (mid - 0.5) + 0.3 * (big - 0.5), 0.0, 1.0);
  var c = mix(C_TAN, C_LOESS, smoothstep(0.36, 0.64, field));
  c = mix(c, C_ASH, 0.55 * smoothstep(0.52, 0.72, big + 0.3 * (field - 0.5)));
  c = mix(c, C_DARK, 0.75 * smoothstep(0.5, 0.85, wet));
  // 明暗起伏拉大（空拍照片裡的平原斑駁）：25 m、110 m，加上 ~8 m 的斑點（城樓上看幾百公尺外仍有紋理）
  let mott = Nf(xz, dx, dy, 0.12, rot2(2.6), 0.77).x;
  c *= mix(0.78, 1.15, fine) * mix(0.82, 1.12, mid) * mix(0.8, 1.15, mott);
  *rough = 0.93;
  // ---- 細節：細砂土為底，鬆土碎石一片一片（~8 m）、窪地是乾裂的泥
  var det = vec3f(1.0);
  let crack = smoothstep(0.62, 0.82, wet);
  if (near) {
    let R = rot2(1.1);
    let u2 = R * b / 6.2 + 0.43; let h2x = R * bx / 6.2; let h2y = R * by / 6.2;
    let w2 = smoothstep(0.35, 0.65, Nf(xz, dx, dy, 0.06, I, 0.21).x);
    det = mix(detailR(uDirtD, uDirtD_sampler, b * 0.5, bx * 0.5, by * 0.5), detailR(uDirtD, uDirtD_sampler, u2, h2x, h2y), w2);
    S += 0.8 * mix(nSlope(uDirtN, uDirtN_sampler, b * 0.5, bx * 0.5, by * 0.5, I), nSlope(uDirtN, uDirtN_sampler, u2, h2x, h2y, R), w2);
    let loose = smoothstep(0.56, 0.7, Nf(xz, dx, dy, 0.12, rot2(2.6), 0.77).z + 0.25 * (fine - 0.5));
    if (loose > 0.01) {
      let Rm = rot2(0.35);
      let um = Rm * b / 1.7 + 0.19; let hmx = Rm * bx / 1.7; let hmy = Rm * by / 1.7;
      det = mix(det, detailR(uMudD, uMudD_sampler, um, hmx, hmy), loose);
      S = mix(S, rel.xy + nSlope(uMudN, uMudN_sampler, um, hmx, hmy, Rm), loose);
    }
    if (crack > 0.01) {
      let Rc = rot2(2.2);
      let cr = dot(detailR(uCrackD, uCrackD_sampler, Rc * b / 3.0 + 0.7, Rc * bx / 3.0, Rc * by / 3.0), vec3f(0.3, 0.5, 0.2));
      det *= mix(1.0, cr, crack);
    }
  }
  c = mix(c, C_ASH * 1.05, 0.45 * crack);   // 乾掉的積水：灰白
  *alb = c * det;
  let d = max(abs(xz.x), abs(xz.y)) - render.uHalf;   // 到方陣邊緣的距離（外側為正）
  if (d > 0.0) {
    let e = edgeBand(d, mid);
    var rut: f32; var rutS: vec2f;
    let road = roadMask(xz, fw, &rut, &rutS);
    let g = plainGrass(xz, dx, dy, fine, e, road);
    if (g > 0.01) {
      // 草色：枯黃為主、窪地與部分草地仍帶綠，降低飽和度（秋冬的關中平原）
      var gc = mix(C_STRAW, C_OLIVE, clamp(0.3 * wet + 0.5 * smoothstep(0.5, 0.75, Nf(xz, dx, dy, 0.02, rot2(1.7), 0.5).y), 0.0, 1.0));
      gc *= mix(0.85, 1.1, mid);
      var gS = rel.xy;
      if (near) {
        // aerial_grass_rock：23 m、61 m 兩種尺度與方向各取一次、依雜訊混合（消除 15 m 一張的重複），只取細節
        let wm = smoothstep(0.3, 0.7, Nf(xz, dx, dy, 0.012, I, 0.77).z);
        let R1 = rot2(0.6); let R2 = rot2(2.1);
        let u1 = R1 * b / 23.0; let u2 = R2 * b / 61.0 + 0.37;
        let g1x = R1 * bx / 23.0; let g1y = R1 * by / 23.0; let g2x = R2 * bx / 61.0; let g2y = R2 * by / 61.0;
        var gd = mix(detailR(uGrassD, uGrassD_sampler, u1, g1x, g1y), detailR(uGrassD, uGrassD_sampler, u2, g2x, g2y), wm);
        gd = min(gd, vec3f(1.25));   // 空拍貼圖裡的白色石塊近看是一團團亮斑，壓下來
        // 空拍貼圖 1 cm 一個 texel，腳邊看會糊：疊上細砂土的細節（det，2 m 一張）
        gc *= mix(vec3f(dot(gd, vec3f(0.3, 0.55, 0.15))), gd, 0.5) * mix(vec3f(1.0), det, 0.6);
        gS = mix(S, rel.xy, 0.5) + mix(nSlope(uGrassN, uGrassN_sampler, u1, g1x, g1y, R1), nSlope(uGrassN, uGrassN_sampler, u2, g2x, g2y, R2), wm);
      }
      *alb = mix(*alb, gc, g); S = mix(S, gS, g); *rough = mix(*rough, 0.96, g);
    }
    *alb *= mix(1.0, 0.8, e);   // 邊緣踩實帶：較暗、較平滑
    S = mix(S, rel.xy + (S - rel.xy) * 0.6, e);
    *rough = mix(*rough, 0.85, e);
    // 道路：淺色壓實土，較平滑；兩道較暗的車轍（凹槽）、中間牲口踩出的蹄印
    var hS: vec2f;
    let hoof = hoofPrints(xz, 0.6, 0.35, fw, &hS) * (1.0 - smoothstep(0.3, 0.6, abs(rut)));
    let rc = C_ROAD * mix(0.9, 1.08, fine) * mix(vec3f(1.0), det, 0.6) * (1.0 - 0.3 * rut) * (1.0 - 0.3 * hoof);
    *alb = mix(*alb, rc, road);
    S = mix(S, rel.xy * 0.7 + (S - rel.xy) * 0.3 + rutS + hS, road);
    *rough = mix(*rough, 0.82, road);
  } else {
    let cc = cellAt(vec3f(xz.x, 0.0, xz.y));
    if (inTrunk(cc)) {
      // 總線主幹（每線 12 m）：騎兵沿每線中線兩側 3 m 各跑一列，翻起兩道暗色的鬆土（蹄道），蹄道之間是踩實的淺色土
      let ns = inRect(cc, render.uTrunkA);
      let tr = select(render.uTrunkB, render.uTrunkA, ns);
      let across = select((render.uHalf - f32(tr.y) * render.uSp) - xz.y, xz.x - (-render.uHalf + f32(tr.x) * render.uSp), ns);
      let along = select(xz.x, xz.y, ns);
      let lu = glMod(across, 10.0 * render.uSp) - 5.0 * render.uSp;                       // 到該線中線的橫向距離（m）
      // 蹄道的位置隨騎兵的抖動左右擺動、深淺沿途斷續（~40 m），邊緣柔和：空拍看是幾道不規則的暗帶，不是畫上去的線
      let nt = N(vec2f(along * 0.025, across * 0.04) / 8.0 + 0.3);
      var tk = 1.0 - smoothstep(0.3, 2.2, abs(abs(lu) - 3.0 + 1.6 * (nt.x - 0.5)));
      tk *= mix(0.45, 1.0, smoothstep(0.3, 0.7, nt.z));
      tk = mix(tk, 0.3, smoothstep(1.5, 6.0, fw));                          // 蹄道比像素窄時取平均
      let streak = N((select(xz.yx, xz, ns)) * vec2f(2.5, 0.12) / 8.0).y;        // 沿主幹方向翻起的土痕
      let packed = mix(C_TAN, C_LOESS, 0.55) * mix(0.95, 1.05, streak); let churn = C_TAN * 0.8 * mix(0.85, 1.1, streak);
      var md = vec3f(1.0);
      var mS = rel.xy;
      if (near) {
        let um = b / 1.3; let gmx = bx / 1.3; let gmy = by / 1.3;
        md = detailR(uMudD, uMudD_sampler, um, gmx, gmy);
        mS += 1.4 * nSlope(uMudN, uMudN_sampler, um, gmx, gmy, I);
      }
      var hS: vec2f;
      let dent = hoofPrints(xz, 0.45, 0.6, fw, &hS) * tk;
      *alb = mix(packed * mix(vec3f(1.0), det, 0.7), churn * md, tk) * mix(0.9, 1.06, mid) * (1.0 - 0.4 * dent);
      S = mix(rel.xy + (S - rel.xy) * 0.5, mS, tk) + hS * tk;
      *rough = mix(0.86, 0.97, tk);
    } else if (occupied(cc)) {
      // 士兵站的格子：被踩實的土，揚起的浮土較淺、表面較平
      *alb *= 1.04;
      S = rel.xy + (S - rel.xy) * 0.5;
      *rough = 0.88;
    } else {
      // 通道：人走出來的路，較淺、較平滑
      *alb *= 1.08;
      S = rel.xy + (S - rel.xy) * 0.45;
      *rough = 0.85;
    }
  }
  *nW = normalize(vec3f(-S.x, 1.0, -S.y));
}
`;

export const TRACE = /* wgsl */ `

//   uniform vec3 uSunW;                // 指向太陽
//   uniform float uPixAng;             // 每像素張角（rad）：距離 t 處的像素足跡 = t·uPixAng
//   uniform float uLod;                // 剖析用：< 0 依距離自動；0..1 強制幾何／體積的比例
//   uniform vec3 uArmour;              // 漆甲帶（0.8~1.43 m）側面的平均色，不含戰袍的部分（見 createArmy 的 uArmour）
const ARMOUR_TUNIC = 0.258;  // 漆甲帶側面看得到戰袍（甲片間、袖子）的比例
//   uniform vec3 uPal;              // 遠景代理用色（戰袍見 uTunics、旗色見 cellLook）：腿、漆甲、腰帶、頸（代理不用）、臉、頭髮、白旗、黑旗
//   uniform vec4 uFlagLo, uFlagHi;     // 旗面（前移 z, 下緣 y, 上緣 y, 寬）放下／舉起
//   uniform vec4 uFlagLoB, uFlagHiB;   // 顯示陣列的大旗
//   uniform vec4 uFlagBand;            // 所有旗面代理（任何舉起程度）的範圍：下緣 y 最小值、上緣 y 最大值、前移 z 的最小、最大值
const TOP = ${TOP.toFixed(2)};
// 幾何 → 體積模式的比例（0 = 逐人求交、1 = 均勻介質）。兩個條件取大者：
//   士兵在畫面上不到 ~3 px 寬（q = 像素足跡 / 格距 > 0.1~0.3）；
//   或前後兩排在畫面上相距不到 ~1.5 px（俯角小時行列擠在一起，觀陣台視角 100~400 m 的摩爾紋即此），且不是近處
// 只看 q 的話，門檻低到能消除摩爾紋時（0.05），低解析度下 30 m 處的士兵就已經糊掉（實測）
fn lodMix(t: f32, rdy: f32) -> f32 {
  if (render.uLod >= 0.0) { return render.uLod; }
  let fp = render.uPixAng * max(t, 0.05); let q = fp / render.uSp;
  return max(smoothstep(0.1, 0.3, q), (1.0 - smoothstep(0.8, 2.0, render.uSp * abs(rdy) / fp)) * smoothstep(0.02, 0.05, q));
}

// 身體依高度分段上色（與網格的部位對應）：腿、戰袍、甲裙、腰帶、胸甲；文士是布袍與腰帶。
// 圓柱頂（y 1.43~1.45 與頂面）是肩膀：士兵是漆甲、文士是布袍。頸（半徑 ~6 cm）不在代理圓柱內，不用膚色：
// 舊版頂面用頸的膚色（反照率 0.5），掠射角看遠方時被照亮的頂面佔畫面大半，整片方陣變成粉白
fn torsoAlbedo(c: vec2i, y: f32, L: Look) -> vec3f {
  if (y < 0.5) { return uPal.value[0].xyz; }
  let belt = y > 0.99 && y <= 1.04;
  if (L.kind == 2) { var sel1: vec3f; if (belt) { sel1 = C_CORD; } else { var sel0: vec3f; if (y < 0.8) { sel0 = robeColor(c); } else { sel0 = robeColor(c) * 0.85 + SCRIBE_EXTRA; } sel1 = (sel0); } return sel1; }
  if (y < 0.8) { return uTunics.value[tunicIdx(c, L.typ)].xyz; }
  if (belt) { return uPal.value[2].xyz; }
  if (y > 1.43) { return uPal.value[1].xyz; }
  return render.uArmour + ARMOUR_TUNIC * uTunics.value[tunicIdx(c, L.typ)].xyz;
}
// 體積模式的身體顏色。舊版以「這一格內射線段的中點高度」取色：斜看時射線一兩格就穿過整個身體高度帶，中點落在戰袍
// （0.5~0.8 m）還是漆甲由格線切在射線的哪裡決定，是格陣相位的週期函數，650 m 空拍在待命（旗放下）的方陣上拍出同心圓
// 摩爾紋（scripts/test_hc_render.mjs moire）。均勻介質裡看到的顏色 = 各高度的顏色依「到達該高度前的穿透率」加權，
// 權重只與視線有關、與格線位置無關：視線從高度 ye 進入身體高度帶，到達高度 y 時的穿透率
// E(y) = exp(−mu·max(±(ye − y), 0) / |rd.y|)（mu = rho·|rd.xz|，每單位 t 的密度），色帶 [a, b] 的權重 |E(a) − E(b)|。
// 向下的視線由上緣進入、到 0.05 m 為止（漆甲、戰袍、腿）；向上與水平的視線（鏡頭低於身體上緣）由 ye 進入、從上緣
// 1.45 m 離開（腿、戰袍、漆甲）。正規化的分母是整個身體帶的吸收 1 − E(出口)，兩種方向的 E 都隨路徑單調遞減，各色帶的
// 權重非負、總和 1 − fT（曾把出口固定在 0.05 m：向上的視線 E(0.05) = 1，分母落到下限，鏡頭低於 0.8 m 時整幅過曝）。
// 只在命中身體的格子就地算（存成跨 DDA 迴圈的全域值實測多 ~1 ms：暫存器壓力）。頂面（比例 fT）是肩膀，與漆甲同色。
// 戰袍、文士布袍是逐人隨機的顏色，體積模式取其期望值（uTunicMean、robeColor 的平均）
fn torsoVolColor(ro: vec3f, rd: vec3f, rho: f32, fT: f32, L: Look) -> vec3f {   // rho：volPrep 的 gRhoB
  // 色帶邊界 0.8、0.5 m 與出口的 E；腰帶（0.99~1.04 m，權重約 3%）併入漆甲，省兩次 exp（每個命中格都要算）
  let dn = rd.y < 0.0;
  let ye = select(max(ro.y, 0.05), min(ro.y, 1.45), dn); let sg = select(-1.0, 1.0, dn);
  let E = exp(-rho * length(rd.xz) / max(abs(rd.y), 1e-4) * max(sg * (ye - vec3f(0.8, 0.5, select(1.45, 0.05, dn))), vec3f(0.0)));
  let w = (1.0 - fT) / max(1.0 - E.z, 1e-6);
  let legs = (select(1.0 - E.y, E.y - E.z, dn)) * w; let tun = abs(E.x - E.y) * w; let lac = 1.0 - legs - tun;   // 漆甲含頂面與腰帶
  if (L.kind == 2) { return legs * uPal.value[0].xyz + (tun + 0.85 * lac) * ROBE_MEAN + lac * SCRIBE_EXTRA; }
  let tm = uTunicMean.value[L.typ].xyz;
  return legs * uPal.value[0].xyz + tun * tm + fT * uPal.value[1].xyz + (lac - fT) * (render.uArmour + ARMOUR_TUNIC * tm);
}
// 第 s 面旗（0 左、1 右）的代理矩形：F =（前移 z, 下緣 y, 上緣 y, 寬），x0 = 左緣的世界 x；沒有這面旗時回傳 false。
// 大旗的代理置中在格內（網格的大旗跨到東鄰格、與東鄰的大旗相接成一整面；代理不可跨格，DDA 一次只看一格）
fn flagProxy(L: Look, s: i32, C: vec3f, sc: f32, F: ptr<function, vec4f>, x0: ptr<function, f32>) -> bool {   // sc：personScale（大旗不縮放）
  *F = vec4f(0.0); *x0 = 0.0;
  if (L.kind == 2 || (L.kind == 1 && s == 1)) { return false; }
  let r = select(L.fl.y, L.fl.x, s == 0);
  if (L.kind == 1) { *F = mix(render.uFlagLoB, render.uFlagHiB, r); *x0 = C.x - 0.5 * F.w; }
  else { *F = mix(render.uFlagLo, render.uFlagHi, r); *F = vec4f(F.xyz * sc, F.w); *x0 = C.x + (select(-0.55, 0.0, s == 0)); }
  return true;
}

const LUMA = vec3f(0.2126, 0.7152, 0.0722);
struct Prim { t: f32, a: f32, c: vec3f, n: vec3f, r: f32, };
const NONE = Prim(0.0, 0.0, vec3f(0.0), vec3f(0.0, 1.0, 0.0), 1.0);

// 射線段 [tLo, tHi] 落在高度帶 [y0, y1] 內的長度與中點（t 單位）
fn bandSpan(ro: vec3f, rd: vec3f, tLo: f32, tHi: f32, y0: f32, y1: f32) -> vec2f {
  var a = tLo; var b = tHi;
  if (abs(rd.y) < 1e-6) { if (ro.y < y0 || ro.y > y1) { return vec2f(0.0, tLo); } }
  else { let ta = (y0 - ro.y) / rd.y; let tb = (y1 - ro.y) / rd.y; a = max(min(ta, tb), tLo); b = min(max(ta, tb), tHi); }
  return select(vec2f(0.0, tLo), vec2f(b - a, 0.5 * (a + b)), (b > a));
}
// 體積模式的等效法線：一個像素裡是許多朝向各異的表面，只能用一條法線打光。直接平均法線再算 max(n·L, 0) 會錯：
// 逆光時側面法線背向太陽，與頂面（受光）平均後連頂面的日照也一起歸零（舊版側逆光比幾何模式暗 50~60%）。
// 改為指定目標：n·L = lam（這群表面依投影面積加權的平均 Lambert 項，解析求得），方向則盡量靠近這群表面的平均朝向 b
// （環境光與鏡面反射用）：n 取在 L 與 b 所張的平面上、與 L 夾角 acos(lam)
fn lambertNormal(b: vec3f, lam_in: f32) -> vec3f { var lam = lam_in;
  let L = render.uSunW;
  var p = b - dot(b, L) * L;
  let lp = length(p);
  p = select(normalize(cross(L, vec3f(0.0, 1.0, 0.0))), p / lp, (lp > 1e-4));
  lam = clamp(lam, 0.0, 1.0);
  return L * lam + p * sqrt(1.0 - lam * lam);
}
// 格陣對齊：視線幾乎順著行、列或對角線時，落在兩條格線之間空隙的視線一路碰不到人（幾何模式在 0°、45°、90° 從空隙間
// 看得到地面），隨機介質高估覆蓋率（舊版在這些方位比幾何模式暗 20~30%）。視線穿過高度帶 [y0, y1] 的水平路徑 lh 內橫移
// lh·|sin δ|（δ：與格線的夾角），穿透率 ≈ 1 − (2R + lh·|sin δ|) / D（D：格線間距，行列 S、對角 S/√2）。
// 回傳四組格線（沿 x 的行、沿 z 的列、兩條對角線）中最大的穿透率，k 為是哪一組
const LAT_D = vec4f(1.0, 1.0, 0.70710678, 0.70710678);   // 格線間距 / S
fn latticeSin(h: vec2f) -> vec4f { return vec4f(abs(h.y), abs(h.x), abs(h.x - h.y) * 0.70710678, abs(h.x + h.y) * 0.70710678); }
fn latticeGap(rd: vec3f, y0: f32, y1: f32, R: f32, lh: ptr<function, f32>, k: ptr<function, i32>) -> f32 {
  let lxz = length(rd.xz);
  *lh = min((y1 - y0) * lxz / max(abs(rd.y), 1e-4), 1e4);
  let g = 1.0 - (2.0 * R + *lh * latticeSin(rd.xz / max(lxz, 1e-6))) / (render.uSp * LAT_D);
  *k = 0;
  var best = g.x;
  if (g.y > best) { best = g.y; *k = 1; }
  if (g.z > best) { best = g.z; *k = 2; }
  if (g.w > best) { best = g.w; *k = 3; }
  return max(best, 0.0);
}
// 從格線空隙中高度 y0 的點（地面 y0 = 0）朝太陽的穿透率（第 k 組格線）：太陽射線在升到身體頂端（1.45 m）前橫移 P = ls·|sin δs|；
// 起點均勻分布在空隙內（寬 D − 2R），橫移不到下一條格線的比例 q0 完全受光，其餘每穿過一條格線被擋的機率
// p =（2R + 2R / tan δs）/ 格線上的士兵間距。逆光時太陽與視線同在空隙方向附近，影子正好躺在空隙裡（幾何模式幾乎全暗）
fn gapShadow(k: i32, y0: f32) -> f32 {
  let L = render.uSunW;
  let lxz = length(L.xz);
  if (lxz < 1e-4) { return 1.0; }
  let sd = latticeSin(L.xz / lxz)[k]; let D = render.uSp * LAT_D[k]; let along = render.uSp / LAT_D[k];
  let P = max(1.45 - y0, 0.0) * lxz / max(L.y, 0.05) * sd; let gap = D - 0.5;
  let q0 = clamp(1.0 - P / gap, 0.0, 1.0);
  let p = min(1.0, (0.5 + 0.5 * sqrt(1.0 - sd * sd) / max(sd, 1e-3)) / along);
  return q0 + (1.0 - q0) * pow(1.0 - p, max(1.0, P / D));
}
// 每條視線只算一次（armyTrace 開頭呼叫 volPrep）：體積模式中只與視線方向有關、與格子無關的量。
// 身體的等效密度 gRhoB（格陣對齊時取對齊穿透率與隨機介質 exp(−ρ·lh) 的較大者換算，各格覆蓋率相乘後整段即為此值；
// 頭的高度帶只有 0.23 m，對齊時空隙也只多 ~10% 穿透，維持隨機介質）、身體高度帶的可見度有多少來自格線空隙
// gGapShare、身體側面與頭的等效法線（見 volCyl）。
// 這些變數在 DDA 迴圈中一直佔著暫存器，只放迴圈內每格都要用的；其餘（格線組別、側面的平均受光）用到時再算
var<private> gRhoB: f32 = 0.0; var<private> gGapShare: f32 = 0.0;
var<private> gGapK: i32 = 0;   // 視線最對齊的格線組（latticeGap 的 k）：從空隙看進去的身體用它算朝太陽的陰影
var<private> gNSide: vec3f = vec3f(0.0, 1.0, 0.0); var<private> gNHead: vec3f = vec3f(0.0, 1.0, 0.0);
const HC_PI = 3.141592653589793;
// 垂直圓柱被看到的半側（依投影面積加權）的平均 max(n·L, 0) = |L_xz| · (sin α + (π − α) cos α) / 4，
// α：視線反方向與太陽的水平夾角（順光 α = 0 時 π/4·|L_xz|、側光 90° 時 1/4、逆光 180° 時 0）。
fn sideLambert(v: vec3f) -> f32 {
  let ls = length(render.uSunW.xz);
  let ca = select(0.0, clamp(dot(v.xz, render.uSunW.xz / ls), -1.0, 1.0), (ls > 1e-4));
  return ls * (sqrt(1.0 - ca * ca) + (HC_PI - acos(ca)) * ca) / 4.0;
}
fn volPrep(rd: vec3f) {
  var lh: f32; var g: f32; var rnd: f32;
  var k: i32;
  gRhoB = 0.5 / (render.uSp * render.uSp);                      // 2R / S²，R = 0.25
  g = latticeGap(rd, 0.05, 1.45, 0.25, &lh, &k);
  rnd = exp(-gRhoB * lh);
  gGapShare = select(0.0, 1.0 - rnd / g, (g > rnd));
  if (g > rnd) { gRhoB = -log(g) / lh; }
  gGapK = k;
  let v = -vec3f(rd.x, 0.0, rd.z) / max(length(rd.xz), 1e-6);
  // 從格線空隙看進去的部分（gGapShare）：視線在空隙中緩慢橫移，掠射打到格線上士兵朝空隙的側面，法線垂直於格線、
  // 左右各半（一側朝太陽、一側背光），平均 Lambert = |L_xz|·|sin δs| / 2（δs：太陽與格線的水平夾角）。
  // 只用朝鏡頭的半圓柱（sideLambert）時，黃昏 10° 順著行列看（phi 0°）體積模式的日照多 57%（test_hc_render lod）
  let ls = length(render.uSunW.xz);
  let lamGap = select(0.0, 0.5 * ls * latticeSin(render.uSunW.xz / ls)[k], (ls > 1e-4));
  gNSide = lambertNormal(v, mix(sideLambert(v), lamGap, gGapShare));
  // 球（頭；看到的半球依投影面積加權）的平均 max(n·L, 0) = 2 / (3π) · (sin ψ + (π − ψ) cos ψ)，ψ：視線反方向與太陽的夾角
  let cp = clamp(dot(-rd, render.uSunW), -1.0, 1.0);
  gNHead = lambertNormal(-rd, 2.0 / (3.0 * HC_PI) * (sqrt(1.0 - cp * cp) + (HC_PI - acos(cp)) * cp));
}
// 體積模式（遠處，一個像素涵蓋好幾名士兵）：把人群當成均勻介質，覆蓋率 = 1 − exp(−密度 × 路徑)。
// 垂直圓柱（半徑 R）在間距 S 的格陣中，每公尺水平路徑的期望命中數 = 2R / S²（rho：volPrep 的等效密度）；
// 向下穿過頂面時再加面積比 πR² / S²。sphere：這一段在幾何模式是球（頭），打光依球的平均受光；否則是圓柱側面＋頂面
// （頂面 n·L = L.y，與側面依投影面積比 fT 混合）。回傳的 r 暫存 fT（呼叫端隨後以自己的粗糙度覆寫）
fn volCyl(ro: vec3f, rd: vec3f, tLo: f32, tHi: f32, y0: f32, y1: f32, R: f32, rho: f32, sphere: bool) -> Prim {
  let sp = bandSpan(ro, rd, tLo, tHi, y0, y1);
  let aS = 1.0 - exp(-sp.x * length(rd.xz) * rho);
  let tTop = select(-1.0, (y1 - ro.y) / rd.y, (rd.y < 0.0));
  let aT = select(0.0, 3.14159 * R * R / (render.uSp * render.uSp), (tTop >= tLo && tTop < tHi));
  let a = 1.0 - (1.0 - aS) * (1.0 - aT);
  if (a < 0.003) { return NONE; }
  let fT = aT / max(aS + aT, 1e-6);
  var n = gNSide;
  if (sphere) { n = gNHead; }
  else if (fT > 0.0) {   // 每條視線只有穿過頂面高度的那一格
    let v = -vec3f(rd.x, 0.0, rd.z) / max(length(rd.xz), 1e-6);
    n = lambertNormal(normalize(mix(v, vec3f(0.0, 1.0, 0.0), fT)), mix(dot(gNSide, render.uSunW), max(render.uSunW.y, 0.0), fT));
  }
  return Prim(mix(sp.y, tTop, fT), a, vec3f(0.0), n, fT);
}
fn mixPrim(g: Prim, v: Prim, m: f32) -> Prim {
  let wg = g.a * (1.0 - m); let wv = v.a * m; let w = wg + wv;
  if (w < 0.003) { return NONE; }
  return Prim((wg * g.t + wv * v.t) / w, w, (wg * g.c + wv * v.c) / w, normalize(wg * g.n + wv * v.n), (wg * g.r + wv * v.r) / w);
}
// 體積模式第 c 格的舉旗程度（旗帶陰影的權重），與 cellPattern 同一套時間：啟動波由中央以 400 m/s 擴散、
// 舉旗 0.6 s、停止後 0.8 s 放下（反應時間取平均 0.125 s）；警報只作用於顯示陣列（閃動約半數時間舉起）；
// 磁碟、備用擴展槽不舉旗；電路區（uZoneRect）的旗子隨時可能舉起，取 1。
// 原本一律當作舉起：黃昏 10° 時旗帶的影子 τ ≈ 1.8，待命的遠景比逐人幾何暗 16~25%（test_hc_render lod）
fn volFlagsCell(c: vec2i, typ: i32) -> f32 {
  if (inRect(c, render.uZoneRect)) { return 1.0; }
  if (typ == Z_DISPLAY && render.uTime >= render.uAlarm) { return 0.5; }
  if (render.uTime <= render.uStart || typ == Z_DISK || typ == Z_SPARE) { return 0.0; }
  let t = render.uTime - render.uStart - length((vec2f(c) - f32(uN) * 0.5) * render.uSp) / 400.0 - 0.125;
  let up = smoothstep(0.0, 0.6, t) * (1.0 - smoothstep(0.0, 0.8, render.uTime - render.uStop - 0.125));
  return select(up, 0.5 * up, typ == Z_DISPLAY);
}
fn volFlagsAt(p: vec3f) -> f32 { let c = cellAt(p); var sel2: f32; if (inRect(c, render.uZoneRect)) { sel2 = 1.0; } else { sel2 = volFlagsCell(c, zoneType(c)); } return sel2; }
// shadeCell 每格算一次（cellBase 已有部件類型），compPrim 直接讀：每個表面各查一次分區貼圖時遠景 DDA 多 ~1 ms
var<private> gCellFlags: f32 = 0.0;
// 前到後合成一個表面；p.a ≤ 0.003 視為沒有
// SH：以各表面自己的高度累積體積陰影（遠處一個像素混了旗子與身體，共用深度點的陰影會讓 3 m 高的旗子也被壓暗）。
// x = Σ w·Lambert·陰影、y = Σ w·Lambert（Lambert = max(n·L, 0)，見 armyTrace 結尾）
fn compPrim(p: Prim, ro: vec3f, rd: vec3f, T: ptr<function, f32>, A: ptr<function, vec3f>, N: ptr<function, vec3f>, R: ptr<function, f32>, AO: ptr<function, f32>, SH: ptr<function, vec2f>, tDepth: ptr<function, f32>) {
  if (p.a <= 0.003) { return; }
  let w = *T * p.a;
  let y = ro.y + rd.y * p.t;
  *A += w * p.c; *N += w * p.n; *R += w * p.r;
  *AO += w * mix(0.45, 1.0, smoothstep(0.0, 2.2, y));   // 人群裡越低越暗（與網格士兵相同）
  let lam = max(dot(p.n, render.uSunW), 0.0);
  // 從格線空隙看進去的部分（gGapShare）是空隙兩側的身體，朝太陽的路徑橫越整排士兵（gapShadow），不是隨機介質
  var sv = sunShadowVol(y, gCellFlags);
  if (gGapShare > 0.0) { sv = mix(sv, min(sv, gapShadow(gGapK, y)), gGapShare); }
  *SH += w * lam * vec2f(sv, 1.0);
  *T *= 1.0 - p.a;
  if (*tDepth < 0.0 && *T < 0.5) { *tDepth = p.t; }
}
// 旗面的預過濾：遠處一個像素涵蓋許多格，畫面該是這些旗的平均，但每條視線只逐格取樣前面幾面旗（體積模式每格覆蓋
// ~0.4，三五格就不透明），結果是每個像素隨機取到一兩面旗的顏色：低空望向地平線時，遠方方陣成了一條彩色雜訊帶
// （scripts/test_hc_render.mjs moire）。改為把逐格取樣與期望值依像素涵蓋的獨立圖樣塊數 N 混合，比例 k = 1 − 1/√N
// （N 個獨立樣本平均後標準差剩 1/√N，取樣的雜訊幅度與真正的像素平均相當）。
// 期望值：一般部件的位元旗左白右黑各半；內存的多色旗左手白紅黃、右手黑藍綠各半（colorFlags 的六個符號均勻）；
// 這一格有沒有舉旗、舉多高（啟動波、掃描線、堆棧高度等大尺度結構）保留逐格的值，只把左右手與顏色換成期望值。
// 顯示陣列的標誌是百人見方的大圖形，不做預過濾（k = 0）。電路區（模擬結果）不另外排除：k > 0 時一個像素涵蓋好幾個
// 圖樣塊，區內的個別旗面本來就分辨不出來；每格多做一次 inRect 實測多 ~0.8 ms。只用在純體積模式（flagPairVol）：
// k > 0 需要像素涵蓋多排，此時 lodMix 第二個條件已是 1
const MOSAIC = 4.0;   // 圖樣塊的邊長（格）：位元旗以 2×2~12×2 人一組（見 cellPattern），取約略的中間值
fn flagMeanK(tLo: f32, rd: vec3f) -> f32 {   // 呼叫端已確認 L.kind == 0
  // 像素足跡（圖樣塊數）：橫向 fp、沿視線的深度方向 fp / |rd.y|；N = max(fp, 1)·max(fp / |rd.y|, 1)，|rd.y| ≤ 1 所以
  // fp ≤ |rd.y| 時 N = 1。每格都要算（DDA 的成本約與每格運算數成正比），寫成迴圈不變量外提後只剩一次 inversesqrt
  let fp = tLo * (render.uPixAng / (render.uSp * MOSAIC)); let ay = abs(rd.y);
  if (fp <= ay) { return 0.0; }
  return 1.0 - sqrt(ay) * inverseSqrt(max(fp, 1.0) * fp);
}
// 第 s 面旗（0 左、1 右）：垂直矩形（法線 ±Z），左旗在 x 0..w、右旗在 x −0.55..−0.55+w（大旗見 flagProxy）；
// 寬度與高度依舉起程度內插
fn flagPrim(L: Look, s: i32, C: vec3f, sc: f32, ro: vec3f, rd: vec3f, tLo: f32, tHi: f32, m: f32) -> Prim {
  let r = select(L.fl.y, L.fl.x, s == 0);
  var F: vec4f; var x0: f32;
  if (!flagProxy(L, s, C, sc, &F, &x0) || r < 0.02 || abs(rd.z) < 1e-5) { return NONE; }
  let nn = vec3f(0.0, 0.0, select(1.0, -1.0, (rd.z > 0.0)));
  var g = NONE;
  if (m < 0.999) {
    let tf = (C.z + F.x - ro.z) / rd.z;
    let P = ro + rd * tf;
    let fw = render.uPixAng * max(tf, 0.05);
    let a = smoothstep(-fw, fw, P.x - x0) * smoothstep(-fw, fw, x0 + F.w - P.x)
            * smoothstep(-fw, fw, P.y - F.y) * smoothstep(-fw, fw, F.z - P.y);
    if (a > 0.003 && tf > 0.0) { g = Prim(tf, a, vec3f(0.0), nn, 0.9); }
  }
  var v = NONE;
  if (m > 0.001) {
    // 旗面朝 ±Z：每公尺水平路徑穿過 |dz| / (S·|dxz|) 個旗面，每次命中機率 w / S
    let sp = bandSpan(ro, rd, tLo, tHi, F.y, F.z);
    let a = 1.0 - exp(-sp.x * abs(rd.z) * F.w / (render.uSp * render.uSp));
    if (a > 0.003) { v = Prim(sp.y, a, vec3f(0.0), nn, 0.9); }
  }
  var p = mixPrim(g, v, m);
  p.c = select(L.c1, L.c0, s == 0);
  return p;
}
// 純體積模式（m ≥ 0.999）的旗面：兩面旗在體積模式沒有 x 的差別（只看高度帶），合成一個表面（密度相加）與分開前後合成的
// 覆蓋率相同，只算一次 bandSpan。旗面高度帶取舉得較高的一面 rm（只舉一面時與 flagPrim 相同；兩面都舉而高度不同時是近似：
// 純體積模式一人不到 ~3 px，兩面的高度差看不出來）。密度 = 兩面旗依各自舉起程度的寬度 W 相加（同 flagPrim 的總寬，換旗時
// 連續變化）；舉起程度 0.02 以下（flagPrim 視為放下）的寬度線性降到 0，不在 0.02 處跳變（曾以 step(0.02, 舉起程度) 計
// 兩面的權重：另一面旗一離開 0.02 密度就翻倍、顏色跳成兩色平均，運作中的部件在 m = 0.999 交界亮 1~3%）。
// 顏色依 W 加權，再依預過濾比例 k（flagMeanK）混向期望值（左右各半、內存取六色平均）；密度是逐格的值，不隨 k 改變
fn flagPairVol(L: Look, c: vec2i, ro: vec3f, rd: vec3f, tLo: f32, tHi: f32) -> Prim {
  if (L.kind == 2) { return NONE; }   // 文士不持旗（同 flagProxy）
  let big = L.kind == 1;          // 顯示陣列只有左手的大旗
  let rm = select(max(L.fl.x, L.fl.y), L.fl.x, big);
  if (rm <= 0.0 || abs(rd.z) < 1e-5) { return NONE; }
  var sel3: f32; if (big) { sel3 = 0.0; } else { sel3 = flagMeanK(tLo, rd); }
  let k = sel3;   // 只在有舉旗的格子算（待命時多數格的旗是放下的）
  let F = select(mix(render.uFlagLo, render.uFlagHi, rm), mix(render.uFlagLoB, render.uFlagHiB, L.fl.x), big);
  let sp = bandSpan(ro, rd, tLo, tHi, F.y, F.z);
  let W = (select(mix(vec2f(render.uFlagLo.w), vec2f(render.uFlagHi.w), L.fl), vec2f(F.w, 0.0), big)) * min(L.fl * 50.0, vec2f(1.0));
  let d = W.x + W.y;
  let a = 1.0 - exp(-sp.x * abs(rd.z) * d / (render.uSp * render.uSp));
  if (a <= 0.003) { return NONE; }
  var m0 = L.c0; var m1 = L.c1;
  if (L.typ == Z_RAM) { m0 = (render.uWhite + C_RED + C_YELLOW) / 3.0; m1 = (render.uBlack + C_BLUE + C_GREEN) / 3.0; }
  return Prim(sp.y, a, mix((W.x * L.c0 + W.y * L.c1) / d, 0.5 * (m0 + m1), k), vec3f(0.0, 0.0, select(1.0, -1.0, (rd.z > 0.0))), 0.9);
}
// 旗面碰得到嗎（還不知道舉起程度 r）？碰不到的話旗子不影響結果，不必算 cellPattern（它佔每格成本的大半）。
// 體積模式：視線在本格 [tLo, tHi] 的高度範圍與所有旗面代理的高度帶重疊（bandSpan 才會 > 0）
fn flagsVol(ro: vec3f, rd: vec3f, tLo: f32, tHi: f32) -> bool {
  let ya = ro.y + rd.y * tLo; let yb = ro.y + rd.y * tHi;
  return max(ya, yb) > render.uFlagBand.x && min(ya, yb) < render.uFlagBand.y;
}
// 幾何模式的粗篩（不需格心的抖動與種類）：視線與旗面平面（前移 z 的範圍，放寬 ±3 cm 抖動）交點的高度與高度帶重疊
fn flagsGeoCoarse(c: vec2i, ro: vec3f, rd: vec3f) -> bool {
  let cz = render.uHalf - (f32(c.y) + 0.5) * render.uSp;
  let ta = (cz + render.uFlagBand.z - 0.03 - ro.z) / rd.z; let tb = (cz + render.uFlagBand.w + 0.03 - ro.z) / rd.z;
  let fw = render.uPixAng * max(max(ta, tb), 0.05);
  let ya = ro.y + rd.y * ta; let yb = ro.y + rd.y * tb;
  return max(ta, tb) > 0.0 && max(ya, yb) > render.uFlagBand.x - fw && min(ya, yb) < render.uFlagBand.y + fw;
}
// 線性函數 d(r)（d(0) = d0、d(1) = d1）> 0 的 r 區間 ∩ [0, 1]；空集合時 x > y
fn posRange(d0: f32, d1: f32) -> vec2f {
  if (d0 > 0.0 && d1 > 0.0) { return vec2f(0.0, 1.0); }
  if (d0 <= 0.0 && d1 <= 0.0) { return vec2f(1.0, 0.0); }
  let rz = d0 / (d0 - d1);
  return select(vec2f(rz, 1.0), vec2f(0.0, rz), (d0 > 0.0));
}
// 精篩：代理的前移 z、下緣、上緣都隨 r 由 lo 線性變到 hi（旗面在 z–y 平面上掃過一個平行四邊形，比整條高度帶窄得多），
// 故射線與旗面平面交點的高度減去下緣、上緣減去交點高度都是 r 的線性函數：有某個 r 讓兩者都大於 −e 才碰得到。
// 另外交點要在格心 ±0.55 m（左右旗、大旗的 x 範圍）內。e：軟邊（soft 時取像素足跡）加 1 cm 的浮點餘裕。需 |rd.z| ≥ 1e-5
fn flagsGeo(lo: vec4f, hi: vec4f, C: vec3f, ro: vec3f, rd: vec3f, soft: bool) -> bool {
  let t0 = (C.z + lo.x - ro.z) / rd.z; let t1 = (C.z + hi.x - ro.z) / rd.z;
  if (max(t0, t1) <= 0.0) { return false; }
  let e = (select(0.0, render.uPixAng * max(max(t0, t1), 0.05), soft)) + 0.01;
  let P0 = ro + rd * t0; let P1 = ro + rd * t1;
  if (max(P0.x, P1.x) < C.x - 0.56 - e || min(P0.x, P1.x) > C.x + 0.56 + e) { return false; }
  let a = posRange(P0.y - lo.y + e, P1.y - hi.y + e); let b = posRange(lo.z - P0.y + e, hi.z - P1.y + e);
  return max(a.x, b.x) <= min(a.y, b.y) + 1e-3;
}

// 一格內的代理士兵（身體、頭、兩面旗）：近處以幾何求交（軟邊），遠處依 lodMix 漸變成體積模式，
// 避免格陣在畫面上產生摩爾紋。四個表面放在具名變數（動態索引的區域陣列會被放進區域記憶體），依 t 排序後前到後合成
fn shadeCell(c: vec2i, ro: vec3f, rd: vec3f, tLo: f32, tHi: f32, T: ptr<function, f32>, A: ptr<function, vec3f>, N: ptr<function, vec3f>, R: ptr<function, f32>, AO: ptr<function, f32>, SH: ptr<function, vec2f>, tDepth: ptr<function, f32>) {
  // 先判斷各表面碰不碰得到，都碰不到就整格跳過（掠射角時視線在頭頂以上要走好幾十格）：
  // 視線在本格（前後各放寬 0.3 m，與身體交點的 t 範圍檢查相同）的最低高度，高於身體、頭頂加上軟邊 fw 就碰不到。
  // 軟邊大到交點可能落在格外時（只在以 uLod 強制幾何模式時）不剔除
  let yLo = min(ro.y + rd.y * (tLo - 0.3), ro.y + rd.y * (tHi + 0.3));
  let fwHi = render.uPixAng * max(tHi + 0.3, 0.05) + 0.01;
  let wide = fwHi > 0.4;
  let m = lodMix(tLo, rd.y);
  var body = wide || yLo < 1.45 * (1.0 + H_VAR) + fwHi; var head = wide || yLo < 1.735 * (1.0 + H_VAR) + fwHi;
  // 純體積模式的身體、頭只看高度帶（volCyl 的 y1 = 1.45、1.735，身高取平均 1），沒有軟邊：視線在本格的最低點高於帶頂就
  // 沒有貢獻。上面的 fwHi 在 1 km 外約 1 m，會讓頭頂以上的格子算完整個 shadeCell 才得到零（全陣鏡頭多 ~8 ms）。
  // 門檻是帶頂加 1 cm：y 與 bandSpan 的 t 各自捨入，差距遠小於此，剔除因此不改變結果
  if (m >= 0.999) { let yv = min(ro.y + rd.y * tLo, ro.y + rd.y * tHi); body = yv < 1.46; head = yv < 1.745; }
  // 待命時旗子全部放下（電路區除外，見 cellPattern）
  let flagsOn = (render.uTime > render.uStart || render.uTime >= render.uAlarm || inRect(c, render.uZoneRect)) && abs(rd.z) >= 1e-5;
  let fv = flagsOn && m > 0.001 && flagsVol(ro, rd, tLo, tHi);
  var fg = flagsOn && m < 0.999 && flagsGeoCoarse(c, ro, rd);
  if (!body && !head && !fv && !fg) { return; }
  // 格心（含抖動的兩次雜湊）只有幾何模式用得到（體積模式的身體、頭、旗面只看高度帶）；純體積模式不算，抵銷
  // 體積模式取色（torsoVolColor）與旗面預過濾（flagMeanK）每格多出的運算
  var sel4: vec3f; if (m < 0.999) { sel4 = cellCenter(c); } else { sel4 = vec3f(0.0); }
  let C = sel4;
  var L = cellBase(c);
  var sel5: f32; if (m < 0.999 && L.kind != 1) { sel5 = personScale(c); } else { sel5 = 1.0; }
  let sc = sel5;   // 身高（同近景網格）；體積模式取平均 1
  var sel6: f32; if (m > 0.001) { sel6 = volFlagsCell(c, L.typ); } else { sel6 = 0.0; }
  gCellFlags = sel6;
  // 硬碟文士沒有旗子；顯示陣列只有一面大旗
  if (fg) {   // 粗篩沒過的格子不做精篩
    if (L.kind == 1) { fg = flagsGeo(render.uFlagLoB, render.uFlagHiB, C, ro, rd, true); }
    else { fg = flagsGeo(render.uFlagLo * vec4f(vec3f(sc), 1.0), render.uFlagHi * vec4f(vec3f(sc), 1.0), C, ro, rd, true); }
  }
  if ((fv || fg) && L.kind != 2) { cellPattern(c, &L); }
  // 身體：垂直圓柱 r 0.25、y 0.05..1.45（側面＋頂面）
  var pb = NONE;
  if (body) {
    var g = NONE;
    if (m < 0.999) {
      let o2 = ro.xz - C.xz; let d2 = rd.xz;
      let dd = max(dot(d2, d2), 1e-10);
      let tca = -dot(o2, d2) / dd;
      let dmin = length(o2 + d2 * tca);
      let Rb = 0.25 * sc; let yT = 1.45 * sc;
      var tt = select(tca, tca - sqrt(Rb * Rb - dmin * dmin) / sqrt(dd), (dmin < Rb));
      let y = ro.y + rd.y * tt;
      let fw = render.uPixAng * max(tt, 0.05);
      var a = (1.0 - smoothstep(Rb - fw, Rb + fw, dmin)) * smoothstep(-fw, fw, y - 0.05) * smoothstep(-fw, fw, yT - y);
      let q = o2 + d2 * tt;
      var nn = vec3f(q.x, 0.0, q.y) / max(length(q), 1e-4);
      if (rd.y < 0.0) {
        let tc = (yT - ro.y) / rd.y;
        let fwc = render.uPixAng * max(tc, 0.05);
        let ac = (1.0 - smoothstep(Rb - fwc, Rb + fwc, length(o2 + d2 * tc)));
        if (ac > a) { a = ac; tt = tc; nn = vec3f(0, 1, 0); }
      }
      if (a > 0.003 && tt > tLo - 0.3 && tt < tHi + 0.3) { g = Prim(tt, a, vec3f(0.0), nn, 0.0); }
    }
    var v = NONE;
    var fT = -1.0;   // 體積模式的頂面比例（volCyl 暫存在 r）；−1 = 沒有體積模式的表面
    if (m > 0.001) {
      v = volCyl(ro, rd, tLo, tHi, 0.05, 1.45, 0.25, gRhoB, false);
      if (v.a > 0.003) { fT = v.r; }
    }
    pb = mixPrim(g, v, m);
    if (pb.a > 0.003) {
      let y = clamp((ro.y + rd.y * pb.t) / sc, 0.0, 1.44);
      // 幾何模式取交點的顏色，體積模式見 torsoVolColor，過渡區依 m 混合
      if (m >= 0.999 && fT >= 0.0) { pb.c = torsoVolColor(ro, rd, gRhoB, fT, L); }   // 純體積模式不算逐人的雜湊（tunicIdx）
      else {
        pb.c = torsoAlbedo(c, y, L);
        if (fT >= 0.0) { pb.c = mix(pb.c, torsoVolColor(ro, rd, gRhoB, fT, L), m); }
      }
      // 體積模式的粗糙度趨近 1：一個像素裡是許多朝向各異的圓柱，只用一條等效法線算鏡面反射的話，漆甲（0.4）的高光會
      // 攤成整片（實測遠方方陣因此亮了近一倍、偏粉白）；法線分散等效於更粗糙的表面（Toksvig）
      pb.r = mix(select(0.85, 0.4, (y > 0.8 && L.kind != 2)), 1.0, m);
    }
  }
  // 頭：球 r 0.115、中心 1.62 m；朝北（背面）與頂部是頭髮
  var ph = NONE;
  if (head) {
    var g = NONE;
    if (m < 0.999) {
      let oc = ro - C - vec3f(0.0, 1.62 * sc, 0.0);
      let tca = -dot(oc, rd);
      let d = length(oc + rd * tca);
      let Rh = 0.115 * sc;
      let fw = render.uPixAng * max(tca, 0.05);
      var a = (1.0 - smoothstep(Rh - fw, Rh + fw, d));
      if (a > 0.003) {
        var tt = select(tca, tca - sqrt(Rh * Rh - d * d), (d < Rh));
        // 軟邊外環（d ≥ Rh）的交點在輪廓上，oc + rd·tt 與視線垂直：從背後看時 n.z ≈ 0，整圈會被判成臉而在後腦外圍
        // 畫出一圈膚色。改取輪廓內側、朝鏡頭傾斜 ~17° 的法線（與相鄰的可見球面同側），顏色與受光都與內側連續
        var nn = select(normalize(normalize(oc + rd * tt) * 0.954 - rd * 0.3), normalize(oc + rd * tt), (d < Rh));
        g = Prim(tt, a, select(uPal.value[4].xyz, uPal.value[5].xyz, (nn.y > 0.35 || nn.z < -0.1)), nn, 0.55);
      }
    }
    var v = NONE;
    if (m > 0.001) {
      v = volCyl(ro, rd, tLo, tHi, 1.505, 1.735, 0.115, 0.23 / (render.uSp * render.uSp), true);
      // 與幾何模式相同的規則：球面法線 n.y > 0.35（y > 1.66 m）是頭髮，以下面向視線的一側是臉（從南邊看是臉、從北邊看
      // 是後腦，側看各半）。視線在本格穿過頭部高度帶的那一段有多少在 1.66 m 以上，就有多少比例打到頭頂的頭髮：
      // 掠射角時視線先擦過前排的頭頂，看到的多是頭髮。舊版固定 30% 頭髮，遠方方陣的臉多了 2.5 倍（實測），整片偏粉白
      let hs = bandSpan(ro, rd, tLo, tHi, 1.505, 1.735);
      let hy0 = ro.y + rd.y * (hs.y - 0.5 * hs.x); let hy1 = ro.y + rd.y * (hs.y + 0.5 * hs.x);
      let top = clamp((max(hy0, hy1) - 1.66) / max(abs(hy1 - hy0), 1e-4), 0.0, 1.0);
      let back = clamp(0.5 + 0.45 * rd.z / max(length(rd.xz), 1e-6), 0.0, 1.0);   // 側面看到後腦的比例
      // 露出的臉比體積模型假設的隨機分布少：順著行、列或對角線看時後排的臉被正前方的頭擋住（係數 0.53），斜看時
      // 後排錯開、露出較多（0.62）。以 latticeGap 超出隨機介質的比例判斷對齊程度；兩個係數以 scripts/test_hc_render.mjs
      // lod 的臉部訊號校準（舊版固定 0.45：對齊時 vol / geo 0.8~0.9、15° 時 0.72）
      let faceK = mix(0.62, 0.53, gGapShare);
      let topN = v.r / length(vec2f(1.0 - v.r, v.r));   // 頂面比例 fT（volCyl 暫存在 r）換成舊版混合法線的 n.y
      let hair = 1.0 - faceK * (1.0 - mix(mix(back, 1.0, top), 1.0, topN));
      v.c = mix(uPal.value[4].xyz, uPal.value[5].xyz, hair); v.r = 1.0;   // 同身體：體積模式的等效粗糙度
    }
    ph = mixPrim(g, v, m);
  }
  var p0 = NONE; var p1 = NONE;
  // 純體積模式：兩面合成一個表面（flagPairVol）。只在兩面都舉時才分開算的話，同一個 warp 裡兩種路徑串行，實測多 ~1 ms
  if (m >= 0.999) { if (fv) { p0 = flagPairVol(L, c, ro, rd, tLo, tHi); } }
  else { p0 = flagPrim(L, 0, C, sc, ro, rd, tLo, tHi, m); p1 = flagPrim(L, 1, C, sc, ro, rd, tLo, tHi, m); }
  // 依 t 由近到遠合成：只排存在的表面（多數格子只有 1~2 個），各自的名次以純量比較求得（同 t 時維持身體、頭、
  // 左旗、右旗的順序，與穩定排序相同），再依名次逐一取出。以整個結構互換來排序（插入排序或排序網路）實測慢 3~4 ms
  let eb = pb.a > 0.003; let eh = ph.a > 0.003; let e0 = p0.a > 0.003; let e1 = p1.a > 0.003;
  let tb = select(1e30, pb.t, eb); let th = select(1e30, ph.t, eh); let t0 = select(1e30, p0.t, e0); let t1 = select(1e30, p1.t, e1);
  let rb = i32((th < tb)) + i32((t0 < tb)) + i32((t1 < tb));
  let rh = i32((tb <= th)) + i32((t0 < th)) + i32((t1 < th));
  let r0 = i32((tb <= t0)) + i32((th <= t0)) + i32((t1 < t0));
  let n = i32(eb) + i32(eh) + i32(e0) + i32(e1);
  for (var k = 0; k < n; k++) {
    var p = p1;   
    if (rb == k) { p = pb; } else if (rh == k) { p = ph; } else if (r0 == k) { p = p0; }
    compPrim(p, ro, rd, T, A, N, R, AO, SH, tDepth);
  }
}

// 體積模式的陰影：從高度 y0 朝太陽穿過各高度帶的水平路徑 × 密度（旗子以該格舉旗程度估計）
fn sunShadowVol(y0: f32, flags: f32) -> f32 {
  let L = render.uSunW;
  let lxz = length(L.xz); let k = lxz / max(L.y, 0.05) / (render.uSp * render.uSp);
  let tau = max(1.45 - max(0.05, y0), 0.0) * k * 0.5
            + max(1.735 - max(1.505, y0), 0.0) * k * 0.23
            + flags * max(render.uFlagHi.z - max(render.uFlagHi.y, y0), 0.0) * k * (abs(L.z) / max(lxz, 1e-4)) * 0.55;
  return exp(-tau);
}

// 朝太陽的陰影：沿格子走最多 12 格，遇到身體、頭或舉起的旗子即在陰影中；射線高過最高的遮擋物即提早結束。
// 12 格涵蓋身體與頭（1.735 m 的頭在 10° 黃昏太陽下影長 ~10 m、斜向 ~12 格）；3.6 m 高的旗子影長 ~20 m（~24 格），
// 走滿 12 格仍在旗帶以下時，剩下的路段改用體積模式的旗帶穿透率（sunShadowVol，依該處的舉旗程度）：
// 旗影的近段清楚、遠段是平均的半影。逐格走滿 24 格時遠景 DDA 在 1080p 多 1.5~3 ms（result.md 效能一節）
fn sunShadow(p: vec3f) -> f32 {
  let rd = render.uSunW;
  var c = cellAt(p);
  let dg = vec2f(rd.x, -rd.z);
  let stp = vec2i(select(-1, 1, (dg.x >= 0.0)), select(-1, 1, (dg.y >= 0.0)));
  let tDelta = render.uSp / max(abs(dg), vec2f(1e-6));
  let bx = -render.uHalf + f32((c.x + (select(0, 1, (stp.x > 0))))) * render.uSp;
  let bz = render.uHalf - f32((c.y + (select(0, 1, (stp.y > 0))))) * render.uSp;
  var tMax = vec2f(select(1e30, (bx - p.x) / rd.x, (abs(rd.x) > 1e-6)), select(1e30, (bz - p.z) / rd.z, (abs(rd.z) > 1e-6)));
  // 待命時旗子全部放下（電路區除外，射線最多走 12 格）：射線高過頭頂後就碰不到任何東西
  let flagsUp = render.uTime > render.uStart || render.uTime >= render.uAlarm || inRect(c, vec4i(render.uZoneRect.xy - 12, render.uZoneRect.zw + 24));
  let yCap = select(1.735 * (1.0 + H_VAR), render.uFlagBand.y, flagsUp);
  var tIn = 0.0;   // 射線進入目前這一格的 t
  for (var it = 0; it < 12; it++) {
    let tOut = min(tMax.x, tMax.y);
    // 身體、頭、旗面代理都在自己的格子內，擋到的話交點在 [tIn, tOut]：依射線在這一格的高度決定要檢查哪些
    // （cellPattern 佔每格成本的大半）
    let yIn = p.y + rd.y * tIn; let yOut = p.y + rd.y * tOut;
    let bodyHead = min(yIn, yOut) < 1.735 * (1.0 + H_VAR);
    let flags = flagsUp && abs(rd.z) >= 1e-5 && max(yIn, yOut) > render.uFlagBand.x && min(yIn, yOut) < render.uFlagBand.y;
    if ((bodyHead || flags) && occupied(c)) {
      let C = cellCenter(c);
      // 必須與 shadeCell 的身高相同：陰影代理比畫出來的人高時，頭頂與肩會落在自己的影子裡。顯示陣列（不縮放）只在
      // 最南兩列部件，其餘格子不必查分區貼圖
      var sel8: f32; if ((c.y < 2 * uPeriod && zoneType(c) == Z_DISPLAY)) { sel8 = 1.0; } else { sel8 = personScale(c); }
      let sc = sel8;
      if (bodyHead) {
        let o2 = p.xz - C.xz; let d2 = rd.xz;
        let dd = max(dot(d2, d2), 1e-10);
        let tca = max(-dot(o2, d2) / dd, 0.0);
        if (length(o2 + d2 * tca) < 0.25 * sc && p.y + rd.y * tca < 1.45 * sc) { return 0.0; }
        let oc = p - C - vec3f(0.0, 1.62 * sc, 0.0);
        let th = max(-dot(oc, rd), 0.0);
        if (length(oc + rd * th) < 0.115 * sc) { return 0.0; }
      }
      if (flags) {
        var L = cellBase(c);
        // 只有舉起 ≥ 0.3 的旗面擋光：其範圍是 r ∈ [0.3, 1] 的那一段（見 flagsGeo）。硬碟文士沒有旗子
        let big = L.kind == 1;
        var lo = select(mix(render.uFlagLo, render.uFlagHi, 0.3), mix(render.uFlagLoB, render.uFlagHiB, 0.3), big); var hi = select(render.uFlagHi, render.uFlagHiB, big);
        if (!big) { lo = vec4f(lo.xyz * sc, lo.w); hi = vec4f(hi.xyz * sc, hi.w); }
        if (L.kind != 2 && flagsGeo(lo, hi, C, p, rd, false)) {
          cellPattern(c, &L);
          for (var s = 0; s < 2; s++) {
            let r = select(L.fl.y, L.fl.x, s == 0);
            var F: vec4f; var x0: f32;
            if (!flagProxy(L, s, C, sc, &F, &x0) || r < 0.3) { continue; }
            let tf = (C.z + F.x - p.z) / rd.z;
            if (tf <= 0.0) { continue; }
            let P = p + rd * tf;
            if (P.x > x0 && P.x < x0 + F.w && P.y > F.y && P.y < F.z) { return 0.0; }
          }
        }
      }
    }
    if (yOut > yCap) { return 1.0; }   // 之後的格子更高（太陽在地平線以上）
    tIn = tOut;
    if (tMax.x < tMax.y) { tMax.x += tDelta.x; c.x += stp.x; } else { tMax.y += tDelta.y; c.y += stp.y; }
  }
  let q = p + rd * tIn;
  var sel9: f32; if (flagsUp) { sel9 = volFlagsAt(q); } else { sel9 = 0.0; }
  return sunShadowVol(q.y, sel9);
}

// 視線方向對螢幕 x、y 的導數（farMat 在呼叫 armyTrace 前、分支外以 dFdx 求得），給地面的像素足跡
var<private> gRdDx: vec3f = vec3f(0.0); var<private> gRdDy: vec3f = vec3f(0.0);
// 體積模式的環境光鏡面反射倍率（armyTrace 寫入，farMat 乘到 indirectSpecular）：一群圓柱的可見面有很多接近輪廓、
// 掠射角大的部分，Fresnel 反射天空遠多於一條等效法線（粗糙度 1）所得。2.75 以 scripts/test_hc_render.mjs lod 的
// 六個方位校準（1.0 時 45°、180° 比幾何模式暗 20%；2.5~3 時六個方位皆在 ±12% 內）
const ENV_SPEC_VOL = 2.75;
var<private> gEnvSpec: f32 = 1.0;
// 沿視線追蹤整個方陣；回傳 false 代表這個像素交給其他物件（地面網格、天空）
fn armyTrace(ro: vec3f, rd: vec3f, alb: ptr<function, vec3f>, nW: ptr<function, vec3f>, rough: ptr<function, f32>, shadow: ptr<function, f32>, ao: ptr<function, f32>, hitW: ptr<function, vec3f>) -> bool {
  let sd = vec3f(select(rd.x, 1e-7, (abs(rd.x) < 1e-7)), select(rd.y, 1e-7, (abs(rd.y) < 1e-7)), select(rd.z, 1e-7, (abs(rd.z) < 1e-7)));
  let t0 = (vec3f(-render.uHalf, 0.0, -render.uHalf) - ro) / sd; let t1 = (vec3f(render.uHalf, TOP, render.uHalf) - ro) / sd;
  let tmn = min(t0, t1); let tmx = max(t0, t1);
  let tN = max(max(tmn.x, tmn.y), max(tmn.z, 0.0)); let tF = min(min(tmx.x, tmx.y), tmx.z);
  if (tN >= tF) { return false; }
  let p = ro + rd * (tN + 1e-3);
  var c = clamp(cellAt(p), vec2i(0), vec2i(uN - 1));
  let dg = vec2f(rd.x, -rd.z);
  let stp = vec2i(select(-1, 1, (dg.x >= 0.0)), select(-1, 1, (dg.y >= 0.0)));
  let tDelta = render.uSp / max(abs(dg), vec2f(1e-7));
  let bx = -render.uHalf + f32((c.x + (select(0, 1, (stp.x > 0))))) * render.uSp;
  let bz = render.uHalf - f32((c.y + (select(0, 1, (stp.y > 0))))) * render.uSp;
  var tMax = vec2f((bx - ro.x) / sd.x, (bz - ro.z) / sd.z);
  let tGround = select(1e30, -ro.y / rd.y, (rd.y < 0.0));
  let win = vec4i(render.uWin.xy, render.uWin.zz);
  var tPrev = tN;
  // 起點在近景窗口內（窗口裡的人與地面由網格畫）：直接跳到視線離開窗口的那一格，不逐格走過（窗口邊長 48 格，每條視線省下
  // 最多 40 多步）。離開前就落地或離開方陣的視線整條交給網格
  if (render.uWin.w > 0 && inRect(c, win)) {
    let n = vec2i(select(c.x - win.x + 1, win.x + win.z - c.x, stp.x > 0), select(c.y - win.y + 1, win.y + win.w - c.y, stp.y > 0));   // 各軸走幾步離開
    let ex = tMax + vec2f(n - 1) * tDelta; let tw = min(ex.x, ex.y);
    if (min(tGround, tF) <= tw) { return false; }
    // 另一軸在 tw 之前跨過幾條格線；同時跨過時先走 y（與下面迴圈的順序相同）
    let k = vec2i(max(vec2f(0.0), vec2f(ceil((tw - tMax.x) / tDelta.x), floor((tw - tMax.y) / tDelta.y) + 1.0)));
    var m = vec2i(k.x, n.y);
    if (ex.x < ex.y) { m = vec2i(n.x, k.y); }
    c += stp * m; tMax += vec2f(m) * tDelta; tPrev = tw;
  }
  volPrep(rd);
  var T = 1.0; var tDepth = -1.0; var R = 0.0; var AO = 0.0;
  var SH = vec2f(0.0);
  var A = vec3f(0.0); var N = vec3f(0.0);
  var ground = false; var groundInWin = false;
  var capped = true;
  // 上限只算有人的格子（160 格）：空格只做一次佔用判斷，沿著走道的視線可以一路走到方陣邊緣（走道最長 5400 格）
  var nOcc = 0;
  for (var it = 0; it < 6000; it++) {
    let tExit = min(min(tMax.x, tMax.y), tF);
    let inWin = render.uWin.w > 0 && inRect(c, win);
    if (!inWin && occupied(c)) { shadeCell(c, ro, rd, tPrev, min(tExit, tGround), &T, &A, &N, &R, &AO, &SH, &tDepth); nOcc++; }
    if (tGround <= tExit) { ground = true; groundInWin = inWin; capped = false; break; }
    if (T < 0.02 || tExit >= tF) { capped = false; break; }
    if (nOcc >= 160) { break; }
    tPrev = tExit;
    if (tMax.x < tMax.y) { tMax.x += tDelta.x; c.x += stp.x; } else { tMax.y += tDelta.y; c.y += stp.y; }
  }
  // 地面：近景窗口內交給地面網格（它有網格士兵投下的陰影貼圖）
  var wG = 0.0;
  var gAlb = vec3f(0.0);   // 地面反照率（陰影的反照率加權用）
  let gP = ro + rd * tGround;
  var sG = 1.0;
  var gn = vec3f(0.0, 1.0, 0.0);
  if (ground && !groundInWin && T > 0.02) {
    var ga: vec3f; var gr: f32;
    // 像素在地面上的足跡（此處在分支內，dFdx 未定義）：地面點 P = ro − ro.y · rd / rd.y 對螢幕的導數，由視線方向的
    // 導數 gRdDx、gRdDy（main 在分支外求得）算出，與地面網格的 dFdx(vWPos) 相同，近景窗口內外的貼圖 mip 才一致
    let gdx = (-ro.y * (gRdDx * rd.y - rd * gRdDx.y) / (rd.y * rd.y)).xz;
    let gdy = (-ro.y * (gRdDy * rd.y - rd * gRdDy.y) / (rd.y * rd.y)).xz;
    groundSurf(gP.xz, gdx, gdy, &ga, &gn, &gr);
    wG = T; gAlb = ga;
    A += wG * ga; N += wG * gn; R += wG * gr;
    let gOcc = occupied(cellAt(gP));
    AO += wG * groundOpen(cellAt(gP));
    let mG = lodMix(tGround, rd.y);
    // 體積陰影假設地面在人群之中；空格則看朝太陽的方向站著誰：10° 的太陽下身體（1.45 m）的影長約 8 m，在 1.5、4、6.5 m
    // 處各取一格，有人就算穿過 2.5 m 的人群。窄縫因此大半在影子裡、寬通道只有靠邊的一條暗。
    // 看得到的地面有一部分是從格線空隙看進去的（latticeGap 超出隨機介質的部分），那部分改用空隙內的陰影 gapShadow
    var sV = 1.0;
    if (gOcc) {
      var lh: f32; var k: i32;
      latticeGap(rd, 0.05, 1.45, 0.25, &lh, &k);
      sV = mix(sunShadowVol(0.0, volFlagsAt(gP)), gapShadow(k, 0.0), gGapShare);
    } else if (mG > 0.0) {
      let Ls = render.uSunW / max(length(render.uSunW.xz), 1e-4);
      let n = f32(occupied(cellAt(gP + 1.5 * Ls))) + f32(occupied(cellAt(gP + 4.0 * Ls))) + f32(occupied(cellAt(gP + 6.5 * Ls)));
      sV = exp(-n * 2.5 * 0.5 / (render.uSp * render.uSp));
    }
    var sel10: f32; if (mG < 0.999) { sel10 = sunShadow(gP + vec3f(0.0, 0.02, 0.0)); } else { sel10 = 0.0; }
    sG = mix(sel10, sV, mG);
  }
  // 走到次數上限仍未擋住（遠處、穿過頭頂與旗子之間的空隙）：剩下的視為漆甲色的人群
  if (capped && T > 0.02) {
    let nc = vec3f(0.0, 0.6, 0.0) - 0.8 * vec3f(rd.x, 0.0, rd.z);
    A += T * uPal.value[1].xyz; N += T * nc; R += T * 0.5; AO += T * 0.6;
    SH += T * max(dot(normalize(nc), render.uSunW), 0.0) * vec2f(0.5, 1.0);
    if (tDepth < 0.0) { tDepth = tPrev; }
    T = 0.0;
  }
  let wB = 1.0 - T;   // 士兵（代理）佔的權重
  let wsum = wB + wG;
  if (wsum < 0.5) { return false; }
  *alb = A / wsum; *rough = R / wsum; *ao = AO / wsum;
  let nN = normalize(N + vec3f(0.0, 1e-4, 0.0));
  // 地面交點往鏡頭拉近（距離的 0.2%）：24 位元深度在 1 km 外的解析度約 0.6 m，否則會與同位置的地面網格 z-fighting
  *hitW = select(gP - rd * (0.002 * tGround + 0.02), ro + rd * tDepth, (tDepth >= 0.0));
  var sB = 1.0; var lamB = 0.0;
  if (wB > 0.02) {
    let th = select(tPrev, tDepth, (tDepth >= 0.0));
    let hp = ro + rd * th;
    let mB = lodMix(th, rd.y);
    lamB = SH.y / wB;
    // 體積陰影以 Lambert 加權（只有受光面的陰影影響亮度；整片背光時直射光為 0，陰影值不影響結果）
    var sel11: f32; if (mB < 0.999) { sel11 = sunShadow(hp + nN * 0.03); } else { sel11 = 0.0; }
    sB = mix(sel11, select(1.0, SH.x / SH.y, (SH.y > 1e-5)), mB);
    gEnvSpec = 1.0 + (ENV_SPEC_VOL - 1.0) * mB * wB / wsum;
  }
  // 一個像素混了身體、頭、旗子與地面，管線只能以一個反照率、一條法線、一個陰影值打光，直射光 = 平均反照率 × n·L × 陰影。
  // 平均法線再取 max(n·L, 0) 會錯（逆光時背光的身體與受光的地面平均成「半受光」，整片比幾何模式亮 25%）：n·L 取各表面
  // Lambert 的加權平均 lam。陰影也不能只取 Lambert 加權的平均：地面與人群的反照率不同又各有各的陰影時（黃昏順著行列看：
  // 較亮的地面在影子裡、較暗的人群受光），三個平均相乘偏亮（test_hc_render lod phi 0° 由 19.4% 降到 18.3%）。陰影改以「反照率亮度 ×
  // Lambert」在地面與人群兩組間加權，直射光的亮度即為 Σ 組 w·反照率·Lambert·陰影（受光的一組比平均亮時可略大於 1）。
  // 人群內部（旗、甲、戰袍）仍用組內平均反照率：逐面加權在體積模式的旗面預過濾（flagMeanK）前後不連續（moire 的 uLod 接縫）。
  // 只有一組時與舊式相同
  let lamG = max(dot(gn, render.uSunW), 0.0);
  let lam = (wB * lamB + wG * lamG) / wsum;
  var sel12: vec3f; if (abs(lam - max(dot(nN, render.uSunW), 0.0)) > 1e-3) { sel12 = lambertNormal(nN, lam); } else { sel12 = nN; }
  *nW = sel12;
  let aB = select(0.0, dot(A - wG * gAlb, LUMA) / wB, (wB > 1e-4)); let aG = dot(gAlb, LUMA);
  let den = (wB * aB + wG * aG) * lam;
  *shadow = select(select((wB * sB + wG * sG) / wsum, (wB * lamB * sB + wG * lamG * sG) / (wsum * lam), (lam > 1e-5)), min((wB * aB * lamB * sB + wG * aG * lamG * sG) / den, 4.0), (den > 1e-6));
  return true;
}
`;
