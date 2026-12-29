// 三千萬大軍的算圖（5400 × 5400 名士兵，6.48 km 見方）：
//   近景：鏡頭前方 WIN × WIN 格的士兵用 Blender 匯出的網格（一次 instanced draw，位置、姿勢全在 vertex shader 依格子算），
//         有陰影貼圖；
//   遠景：整個方陣是一個盒子，fragment shader 沿視線做格子 DDA，與每格的「代理士兵」（身體圓柱、頭部球體、兩面旗的矩形）
//         求交，並以像素足跡做軟邊（遠處次像素的旗子自然平均成灰階，不閃爍）。寫入 gl_FragDepth，與網格正確遮擋。
//         光照沿用 MeshStandardMaterial（把交點的顏色、法線、粗糙度餵給 three 的光照），陰影以朝太陽的第二道 DDA 解析計算。
// 兩者共用同一套 GLSL（ARMY）：哪些格子有人、每格的隨機抖動、每名士兵的外觀（cellLook：舉哪面旗、旗色、持旗或持竹簡），
// 近景與遠景的顏色因此一致（LOD 交界不跳色）。部件分區（components.js 的 MODULE_MAP）上傳成 18 × 18 的貼圖。
// 座標：格子 (i, j) 的 i 向東（three +X）、j 向北（three −Z）；士兵面向南（three +Z，觀陣台方向）。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hook } from '../../engine/shaderlib.js';
import { GRID, PERIOD, MODULE_MAP, BUS, COMPONENTS, N_SIDE, OCC_W } from './components.js';
import { FIGTEX } from './figtex.js';
import { DUST_GLSL, dustUniforms } from './sky_hc.js';

export const WIN = 48;      // 近景網格窗口邊長（格）：57.6 m；2304 名士兵 × 1,524 三角形
// 高細節窗口（近景窗口內、鏡頭周圍 WIN_HI × WIN_HI 格，12 m 見方）：寫實的頭臉、手與方口履（SoldierBody_H 等，
// 8,150 三角形）。只用在 2~9 m 會被看清楚的人，其餘仍用 LOD0。成本控制（實測 16 格、全程開啟、自己投影時每幀多
// 5~26 ms；12 格時眼高 1.7 m、旗子揮動中多 3.7 ms）：只在鏡頭低於 HI_Y[1] 時畫；不投影（陰影貼圖由 LOD0 畫
// 這些格子；LOD0 的腿與鞋整個落在 H 之內，見 build.py soldier_body）
export const WIN_HI = 10;
// H 與 LOD0 的交接（review r3 第 3 項：原本鏡頭一跨過 6 m、或窗口每平移一格，邊界上的人整批換模型）：每名士兵的
// H 權重 w = 高度權重（鏡頭 HI_Y[0] → HI_Y[1] 由 1 降到 0）× 距離權重（格心到「鏡頭前方 rh 處」的切比雪夫距離
// HI_FADE[0] → HI_FADE[1] 由 1 降到 0）。每人依自己的雜湊值 t 在 w ∈ [t·(1 − XFADE), t·(1 − XFADE) + XFADE] 之間
// 由 LOD0 漸變到 H（混合比 b）：漸變中的人兩種模型以 4 × 4 Bayer 網點互補地各畫一部分，b 隨鏡頭連續變化。
// 換模型的人分散在 1.8 m 的距離帶與 2 m 的高度帶裡、各自在約 0.4 m 的移動內漸變完成，不再整批也不再單幀跳換。
// HI_FADE[1] = 4 格：窗口以四捨五入對齊格子，格心離窗口中心 ≤ 4 格者一定在窗口內，窗口平移本身不會讓任何人換模型。
// 網點只出現在漸變中的少數人身上（沒有 TAA，全帶網點會一直看得見）；discard 只放在 H 與「漸變中的 LOD0」兩個
// 100 格的小 draw，近景 LOD0 主 draw 不含 discard（Apple GPU 的隱藏面消除才不會失效）。
// 代價：H 的全細節範圍由 ±6 m 縮到 ±3 m（前方 6.6 m），3~4.8 m 的一圈裡兩種模型混雜
const HI_Y = [4.0, 6.0];
const HI_FADE = [3.0, 4.8];
const XFADE = 0.3;
const TOP = 3.6;            // 遠景盒子高度：舉起的旗子頂端 3.35 m（顯示陣列的大旗 3.53 m）＋飄動
// 顯示陣列的大旗：寬 × 高的倍率（面積 2.6 倍）。寬 2 倍時與東鄰的大旗相接成一整面；高度受 TOP 限制
const BIG = [2.0, 1.3];

// 戰袍（線性 RGB，取代 meta.tunics 的紅綠紫藍）：暗紅、深褐、灰褐、藍黑，亮度相近，只有克制的個體差異
const TUNICS = [[0.135, 0.034, 0.026], [0.092, 0.060, 0.038], [0.088, 0.072, 0.055], [0.040, 0.046, 0.062]];
// 待命時各部件只靠戰袍顏色的輕微差異可辨（原著：待命時是「均勻的色彩」）：一半的人穿部件偏好的顏色（TUNICS 的索引），
// 其餘隨機；−1 = 不偏好
const TUNIC_BIAS = {
  alu: 0, control: 0, register: 0, status: 0, stack: 0, fpu: 0, cache: 3, display: 3, dispctl: 3,
  ram: 1, diskctl: 1, rom: 2, io: 2, plugin_diff: 2, plugin_fem: 2, plugin_spec: 2, spare: -1, disk: -1,
};
// 文士的交領（米白）：頸部（partAlbedo）與胸前（hcDetail）在不同著色器，共用這份宣告。接在 DETAIL 之前組裝，DETAIL 內不用 JS 插值
// （test_hc_interact 以 ?raw 取 DETAIL 與這份宣告的原始文字直接編譯）
const COLLAR_DEF = /* glsl */ `
#define SCRIBE_COLLAR vec3(0.34, 0.30, 0.24)
`;
const ZONE_GLSL = COMPONENTS.map((c, k) => (c ? `const int Z_${c.key.toUpperCase()} = ${k};` : '')).join('\n')
  + `\nuniform int uTunicBias[${COMPONENTS.length}];`   // uniform 陣列（動態索引常數陣列在部分 GPU 會放進區域記憶體）
  + `\nuniform vec3 uTunicMean[${COMPONENTS.length}];`;  // 各部件戰袍色的期望值（tunicIdx 的平均；遠景體積模式用），見 createArmy 的 tunicMean

// ---------------------------------------------------------------- 共用 GLSL
const ARMY_SRC = COLLAR_DEF + /* glsl */ `
uniform float uSp, uHalf, uTime, uStart, uStop;
uniform float uAlarm;         // 顯示陣列紅色警報的開始時間（1e9 = 關）
// 格網的整數常數（建構時代入 meta）：除以 uniform 的整數除法在 GPU 上是模擬的（每格好幾次），除以常數則編成乘法與位移
const int uN = __N_SIDE__, uPeriod = ${PERIOD}, uAisle = __AISLE__;
uniform sampler2D uZone;      // 電路區：r = 白旗舉起程度、g = 黑旗、b = 有人（1）或空地（0）
uniform ivec4 uZoneRect;      // i0, j0, 寬, 高
uniform ivec4 uWin;           // 近景窗口 i0, j0, 邊長, 啟用
uniform ivec4 uWinHi;         // 高細節窗口 i0, j0, 邊長, 啟用（在 uWin 之內）
uniform sampler2D uModMap;    // 18 × 18 R8：部件 id（components.js 的 MODULE_MAP，列 = 部件 my）
uniform highp usampler2D uOcc; // 佔位位元表（components.js 的 buildOccupancy）：texel (i >> 5, j) 的第 (i & 31) 位元
uniform ivec4 uTrunkA, uTrunkB;   // 總線主幹（i0, j0, 寬, 高）：輕騎兵的通道，沒有步兵
uniform vec3 uWhite, uBlack;  // 白旗、黑旗的顏色
uniform vec3 uTunics[4];
${ZONE_GLSL}
// 旗色（線性 RGB）。原著（第十八章）：主板士兵以白旗、黑旗表示 0、1（uWhite、uBlack）；內存的士兵拿「多種顏色的旗幟」；
// 顯示陣列有「由无数面绿色大旗构成的进度条」、鎖死時「闪动的红色」、運算時「各色标志此起彼伏地闪动」。
// 內存用以下彩色旗；顯示陣列依使用者要求不用綠旗（見 C_PAPER），只有警報是紅的；其餘部件與騎兵一律黑白（原著無據）。
// 電影感升級（hc-look-color）：彩旗改為染布的低飽和色（深朱、赭、靛、暗綠；sRGB 飽和度 ≤ ~0.7、紅不壓到發褐）：
// 舊色（如綠 0.04, 0.30, 0.06）在空拍時整塊成了高飽和純色
const vec3 C_RED = vec3(0.22, 0.062, 0.044), C_YELLOW = vec3(0.34, 0.28, 0.16), C_BLUE = vec3(0.07, 0.10, 0.26),
           C_GREEN = vec3(0.08, 0.20, 0.09),
// 顯示陣列（點陣螢幕，見 displayLook）：玄黑旗（uBlack）對米白、舊帛（同色相、較暗），警報另用暗朱。每名士兵是一個像素。
// 原著是綠色大旗；使用者要求移除高空的亮綠（hc-v8-assets），改為玄黑對米白的旗陣對比
           C_PAPER = vec3(0.60, 0.565, 0.48), C_LINEN = vec3(0.24, 0.215, 0.17), C_WARN = vec3(0.17, 0.038, 0.027),
// 以下為非旗物件的顏色
           C_SLIPS = vec3(0.24, 0.18, 0.095),    // 文士的竹簡
           C_CORD = vec3(0.10, 0.07, 0.05);     // 文士的腰帶

uvec2 pcg2d(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return v;
}
float hashc(ivec2 c, int k) {
  uvec2 h = pcg2d(uvec2(c) + uvec2(uint(k) * 2654435761u, uint(k) * 40503u));
  return float(h.x) * (1.0 / 4294967296.0);
}
bool inRect(ivec2 c, ivec4 r) { ivec2 d = c - r.xy; return d.x >= 0 && d.y >= 0 && d.x < r.z && d.y < r.w; }
ivec2 cellAt(vec3 w) { return ivec2(floor((w.x + uHalf) / uSp), floor((uHalf - w.z) / uSp)); }
// 格心（含 ±3 cm 抖動；遠景代理旗面的範圍依此留了餘裕，不會跨出格子）
// 每人的身高倍率 1 ± H_VAR（hc-v8-assets，打破複製感）：近景網格與遠景代理的身體、頭、旗共用，LOD 交界不跳。
// 取 cellCenter 第一次雜湊沒用到的另一個分量，遠景 DDA 每格不多算雜湊。顯示陣列的大旗頂端 3.53 m 已接近遠景盒子
// 上緣（TOP），舉大旗的人（kind 1）不縮放
const float H_VAR = 0.05;
float personScale(ivec2 c) {
  uvec2 h = pcg2d(uvec2(c) + uvec2(11u * 2654435761u, 11u * 40503u));   // = hashc(c, 11) 的雜湊
  return 1.0 + H_VAR * (float(h.y) * (2.0 / 4294967296.0) - 1.0);
}
// 每人的朝向（rad；x 身體、y 頭，都相對正南）：身體、頭各 ±8°。只用在近景網格（遠景代理是圓柱、球與朝 ±Z 的旗面，不轉）。
// 舉顯示陣列大旗的人（kind 1）身體只轉 ±4°：大旗寬 1.16 m、與東鄰的大旗相接成一整面，轉到 8° 時旗緣前後錯開 16 cm，
// 拼成的畫面會露縫
vec2 personYaw(ivec2 c, int kind) {
  return (vec2(hashc(c, 13), hashc(c, 14)) - 0.5) * vec2(kind == 1 ? 0.14 : 0.2792, 0.2792);
}
vec3 cellCenter(ivec2 c) {
  return vec3(-uHalf + (float(c.x) + 0.5) * uSp + (hashc(c, 11) - 0.5) * 0.06, 0.0,
              uHalf - (float(c.y) + 0.5) * uSp + (hashc(c, 12) - 0.5) * 0.06);
}
int zoneType(ivec2 c) { return int(texelFetch(uModMap, c / uPeriod, 0).r * 255.0 + 0.5); }
bool inTrunk(ivec2 c) { return inRect(c, uTrunkA) || inRect(c, uTrunkB); }
// 這一格有沒有人：與 gridHelpers().occupied（JS，碰撞與點選）讀同一份位元表（電路區、通道、主幹、部件內的版圖都已算在內）
bool occupied(ivec2 c) {
  if (c.x < 0 || c.y < 0 || c.x >= uN || c.y >= uN) return false;
  return ((texelFetch(uOcc, ivec2(c.x >> 5, c.y), 0).r >> uint(c.x & 31)) & 1u) != 0u;
}
// 戰袍（uTunics 的索引）：一半的人穿部件偏好的顏色
int tunicIdx(ivec2 c, int type) {
  int b = uTunicBias[type];
  float h = hashc(c, 21);   // 一個雜湊同時決定「是否偏好」與隨機色
  return (b >= 0 && h < 0.5) ? b : int(fract(h * 2.0) * 4.0);
}
// 文士的深衣（電視劇劇照 12）：深褐或深綠，明暗 ±40%（逐人不同，密集的隊伍裡輪廓才分得開）；交領白色、冠深紅褐。遠景體積模式用期望值 ROBE_MEAN
const vec3 ROBE_BROWN = vec3(0.170, 0.108, 0.066), ROBE_GREEN = vec3(0.098, 0.106, 0.066), ROBE_MEAN = 0.5 * (ROBE_BROWN + ROBE_GREEN),
           C_COLLAR = vec3(0.17, 0.026, 0.020),    // 士兵的領：暗紅
           C_COLLAR_W = SCRIBE_COLLAR,
           C_CROWN = vec3(0.034, 0.016, 0.013);    // 文士的冠
// 遠景代理沒有竹簡、手與交領：深色袍上這些淺色佔近景網格上身亮度的三成，折成平均色加在代理的上身（0.8~1.43 m）：
// 竹簡 12%、膚色 5.5%、白領 3%（以近景網格與全 DDA 的亮度差校準，見 test_hc_layout.mjs scribe）
const vec3 SCRIBE_EXTRA = 0.12 * C_SLIPS + 0.055 * vec3(0.46, 0.25, 0.14) + 0.03 * C_COLLAR_W;
vec3 robeColor(ivec2 c) {
  float h = hashc(c, 23);   // 同一個雜湊決定褐或綠與明暗
  return (h < 0.5 ? ROBE_BROWN : ROBE_GREEN) * (0.6 + 0.8 * fract(h * 2.0));
}

// 一名士兵此刻的外觀。fl：（左旗, 右旗）舉起程度 0..1；c0、c1：左、右旗的顏色（一般士兵固定左白右黑；內存多色；
// 顯示陣列的大旗米白、舊帛、玄黑或警報的暗朱）；
// kind：0 一般（左白右黑兩面旗）、1 顯示陣列（只有左手一面大旗）、2 硬碟文士（不持旗，持竹簡與筆）；
// type：部件 id；act：啟動波到達後的秒數（文士寫字用；未啟動或已停止為 −1）
struct Look { vec2 fl; vec3 c0; vec3 c1; int kind; int type; float act; };

// 以 key（一組人）為單位的隨機位元，dev 比例的人與組相反。遠看是一格格黑白馬賽克在閃動
// （每人獨立隨機的話，一個像素涵蓋多人時只會平均成一片灰）
float bitAt(ivec2 c, ivec2 key, int k, float dev) {
  float b = step(0.5, hashc(key, k));
  return hashc(c, k + 77) < dev ? 1.0 - b : b;
}
// 第 floor(s) 拍換成新的位元，換旗費時 sw 拍
float blockBit(ivec2 c, ivec2 key, float s, float sw, float dev) {
  float k = floor(s);
  return mix(bitAt(c, key, int(k) - 1, dev), bitAt(c, key, int(k), dev), smoothstep(0.0, sw, s - k));
}
vec2 bitFlags(float b, float up) { return up * vec2(1.0 - b, b); }   // 位元 0 舉白旗（左）、1 舉黑旗（右）

// 內存的多色旗（原著第十八章：人手不夠，內存的士兵拿「多種顏色的旗幟」，一人可完成最初二十人的操作；具體顏色原著未寫，
// 本專案取白、黑、紅、藍、黃、綠六色）：每個字一個 0..5 的符號，偶數舉左旗、奇數舉右旗；15% 的人另取
vec3 symColor(int s) {
  if (s == 0) return uWhite;
  if (s == 1) return uBlack;
  if (s == 2) return C_RED;
  if (s == 3) return C_BLUE;
  if (s == 4) return C_YELLOW;
  return C_GREEN;
}
int symAt(ivec2 c, ivec2 key, int k) { return int(hashc(hashc(c, k + 79) < 0.15 ? c : key, k + 500) * 6.0); }
void colorFlags(ivec2 c, ivec2 key, float s, float sw, float up, inout Look L) {
  float k = floor(s);
  int s0 = symAt(c, key, int(k) - 1), s1 = symAt(c, key, int(k));
  float a = smoothstep(0.0, sw, s - k);
  int arm0 = s0 % 2, arm1 = s1 % 2;
  if (arm0 == arm1) {   // 同一隻手換色：放下再舉起
    float r = s0 == s1 ? 1.0 : abs(1.0 - 2.0 * a);
    vec3 col = symColor(a < 0.5 ? s0 : s1);
    if (arm0 == 0) { L.fl = vec2(r, 0.0); L.c0 = col; } else { L.fl = vec2(0.0, r); L.c1 = col; }
  } else if (arm0 == 0) { L.fl = vec2(1.0 - a, a); L.c0 = symColor(s0); L.c1 = symColor(s1); }
  else { L.fl = vec2(a, 1.0 - a); L.c0 = symColor(s1); L.c1 = symColor(s0); }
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
int glyphBits(int g) {
  if (g == 0) return 31599;
  if (g == 1) return 11415;
  if (g == 2) return 29671;
  if (g == 3) return 29647;
  if (g == 4) return 23497;
  if (g == 5) return 31183;
  if (g == 6) return 31215;
  if (g == 7) return 29257;
  if (g == 8) return 31727;
  if (g == 9) return 31695;
  if (g == 10) return 21157;
  if (g == 11) return 31207;
  if (g == 12) return 27565;
  if (g == 13) return 18727;
  if (g == 14) return 11245;
  if (g == 15) return 27502;
  return 0;
}
// 字 g 在 q（相對字的左下角，格）處是否點亮；P = 字型一點的格數
float glyphAt(int g, vec2 q, float P) {
  ivec2 p = ivec2(floor(q / P));
  if (q.x < 0.0 || q.y < 0.0 || p.x > 2 || p.y > 4) return 0.0;
  return float((glyphBits(g) >> (p.y * 3 + 2 - p.x)) & 1);
}
// 字串的第 k 個字（字距 4 點）：回傳 k 與字內座標
int glyphSlot(vec2 q, float P, int n, out vec2 qk) {
  int k = int(floor(q.x / (4.0 * P)));
  qk = q - vec2(float(k) * 4.0 * P, 0.0);
  return (q.x < 0.0 || k >= n) ? -1 : k;
}
// 螢幕像素：0 旗放下、1 舊帛、2 玄黑、4 米白（警報的暗朱見 displayLook）。T = 全陣啟動後的秒數
int screenPix(vec2 s, float T) {
  bool upper = s.y >= 300.0;
  vec2 qk;
  if (T < 12.0)   // 開機：游標閃動
    return (T > 2.0 && fract(T * 1.25) < 0.55 && s.x > 930.0 && s.x < 1002.0 && s.y > 60.0 && s.y < 240.0) ? 1 : 0;
  if (T < 24.0) {
    // 自檢：上半屏米白外框（16 格）裡的進度條（原著：由大旗構成）：未完成的一段舉玄黑旗，由左向右翻成舊帛色；
    // 下半屏「LOAD」與百分比
    float f = clamp((T - 12.0) / 10.0, 0.0, 1.0);
    if (upper) {
      vec2 d2 = min(s - vec2(150.0, 370.0), vec2(5250.0, 530.0) - s);
      float d = min(d2.x, d2.y);
      if (d < 0.0) return 0;
      if (d < 16.0) return 4;
      return d > 30.0 ? (s.x < 180.0 + 5040.0 * f ? 1 : 2) : 0;
    }
    const float P = 36.0;
    int k = glyphSlot(s - vec2(930.0, 60.0), P, 4, qk);   // LOAD
    if (k >= 0) return glyphAt(k == 0 ? 13 : k == 1 ? 0 : k == 2 ? 14 : 15, qk, P) > 0.5 ? 1 : 0;
    k = glyphSlot(s - vec2(3912.0, 60.0), P, 4, qk);       // 百分比（前導零不顯示）
    if (k < 0) return 0;
    float pct = min(floor(100.0 * f), 100.0);
    if (k == 3) return glyphAt(10, qk, P) > 0.5 ? 4 : 0;
    if ((k == 0 && pct < 100.0) || (k == 1 && pct < 10.0)) return 0;
    return glyphAt(int(mod(floor(pct / pow(10.0, float(2 - k))), 10.0)), qk, P) > 0.5 ? 4 : 0;
  }
  if (upper && s.x < 2650.0) {
    // 三顆太陽的 8 字形軌道（X = sin u、Y = sin u cos u；三顆相差 2π/3，同一條軌道），中心 (1375, 455)
    const vec2 C = vec2(1375.0, 455.0), A = vec2(1150.0, 260.0);
    vec2 o = (s - C) / A;
    if (abs(o.x) > 1.05 || abs(o.y) > 0.6) return 0;
    float w = T * 0.55;
    for (int k = 0; k < 3; k++) {
      float u = w + 2.0943951 * float(k);
      if (length(s - C - A * vec2(sin(u), sin(u) * cos(u))) < 26.0) return 4;
    }
    float f = o.y * o.y - o.x * o.x * (1.0 - o.x * o.x);
    vec2 g = vec2((4.0 * o.x * o.x * o.x - 2.0 * o.x) / A.x, 2.0 * o.y / A.y);
    if (abs(f) > 7.0 * max(length(g), 1e-7)) return 0;   // 離軌道 > 7 格
    float xs = abs(o.x) < 1e-3 ? 1e-3 : o.x;
    float up = atan(o.x, o.y / xs);                     // 曲線上這一點的參數 u（sin u = X、cos u = Y / X）
    for (int k = 0; k < 3; k++) {
      float behind = mod(w + 2.0943951 * float(k) - up, 6.2831853);
      if (behind < 1.3) return 1;                       // 太陽後方的尾跡
    }
    return 2;
  }
  if (upper) {
    // 三列捲動的數字：字型一點 14 格，每 9 字空一格；中間那列米白
    int row = int(floor((s.y - 330.0) / 90.0));
    float ly = s.y - 330.0 - 90.0 * float(row);
    if (row < 0 || row > 2 || ly >= 70.0 || s.x < 2760.0 || s.x > 5300.0) return 0;
    const float P = 14.0;
    float xs = s.x - 2760.0 + (50.0 + 30.0 * float(row)) * T;
    float col = floor(xs / (4.0 * P));
    if (mod(col, 9.0) > 7.5) return 0;
    int dg = int(hashc(ivec2(int(col), row), 71) * 10.0);
    return glyphAt(dg, vec2(xs - col * 4.0 * P, ly), P) > 0.5 ? (row == 1 ? 4 : 1) : 0;
  }
  if (s.x < 2400.0) {
    // 示波器：虛線基準（玄黑）與兩個頻率疊加的波形（舊帛）
    if (s.x < 20.0 || s.x > 2390.0) return 0;
    float y = 155.0 + 95.0 * (0.6 * sin(s.x / 170.0 - 2.1 * T) + 0.4 * sin(s.x / 63.0 + 3.3 * T));
    if (abs(s.y - y) < 9.0) return 1;
    return (abs(s.y - 155.0) < 3.0 && mod(s.x, 60.0) < 30.0) ? 2 : 0;
  }
  // 右下：步數計數器（7 位、米白）與狀態燈（此起彼伏）
  const float P = 24.0;
  int k = glyphSlot(s - vec2(3300.0, 150.0), P, 7, qk);
  if (k >= 0) return glyphAt(int(mod(floor(floor(T * 37.0) / pow(10.0, float(6 - k))), 10.0)), qk, P) > 0.5 ? 4 : 0;
  int b = int(floor((s.x - 3060.0) / 230.0));
  if (b < 0 || b > 9 || s.x - 3060.0 - 230.0 * float(b) > 170.0 || s.y < 55.0 || s.y > 91.0) return 0;   // 高 36 格：橫條燈，不是實心方塊
  ivec2 key = ivec2(b, 7);
  float ph = fract(T / (1.3 + 1.7 * hashc(key, 72)) + hashc(key, 73));
  return ph < 0.5 ? (b % 3 == 0 ? 4 : 1) : 0;
}
void displayLook(ivec2 c, float t, float lag, float up, inout Look L) {
  vec2 s = vec2(c) + 0.5;
  if (uTime >= uAlarm) {
    float ph = fract((uTime - uAlarm - lag * 0.4) * 1.2);
    // ERROR：每 1100 格重複，上下半屏錯開半個週期；字型一點 44 格
    bool upper = s.y >= 300.0;
    vec2 qk;
    int k = glyphSlot(vec2(mod(s.x + (upper ? 0.0 : 550.0), 1100.0) - 120.0, s.y - (upper ? 340.0 : 40.0)), 44.0, 5, qk);
    float cut = k < 0 ? 0.0 : glyphAt(k == 0 ? 11 : k == 3 ? 0 : 12, qk, 44.0);
    // 紅只在字上，字外舉玄黑旗：整片舉紅旗在高空是大面積高飽和的平塗
    L.c0 = cut > 0.5 ? C_WARN : uBlack;
    L.fl = vec2(smoothstep(0.0, 0.12, ph) * (1.0 - smoothstep(0.5, 0.62, ph)), 0.0);
    return;
  }
  if (t <= 0.0) return;
  float T = uTime - uStart;
  int px = screenPix(s, T);
  L.c0 = px == 2 ? uBlack : px == 4 ? C_PAPER : C_LINEN;
  float fade = T < 24.0 ? 1.0 - smoothstep(22.6, 23.8, T) : smoothstep(24.0, 24.8, T);   // 自檢完收旗，再換運算畫面
  L.fl = vec2(px > 0 ? up * fade : 0.0, 0.0);
}

// 每名士兵的外觀 = cellBase（部件類型；電路區直接讀模擬結果）＋ cellPattern（其餘依部件類型的程序化運算圖樣）。
// 遠景 DDA 只在視線或陰影射線可能碰到旗面時才呼叫 cellPattern（它佔每格成本的大半），其餘一律用 cellLook，
// 故近景、遠景與 probe 的結果相同
Look cellBase(ivec2 c) {
  Look L = Look(vec2(0.0), uWhite, uBlack, 0, 0, -1.0);
  if (inRect(c, uZoneRect)) { L.fl = texelFetch(uZone, c - uZoneRect.xy, 0).rg; L.type = Z_IO; return L; }
  int type = zoneType(c);
  L.type = type;
  if (type == Z_DISK) L.kind = 2;
  else if (type == Z_DISPLAY) L.kind = 1;
  return L;
}
// 全陣啟動（uStart）時由中央以 400 m/s 向外擴散；啟動前所有旗子放下
void cellPatternBase(ivec2 c, inout Look L) {
  if (inRect(c, uZoneRect)) return;
  if (uTime <= uStart && uTime < uAlarm) return;   // 待命（城樓待命鏡頭的大部分格子）：旗子全部放下，省下以下的計算
  int type = L.type;
  float lag = hashc(c, 7) * 0.25;   // 每個人的反應時間不同
  vec2 fromCpu = (vec2(c) - float(uN) * 0.5) * uSp;
  float t = uTime - uStart - length(fromCpu) / 400.0 - lag;
  float up = smoothstep(0.0, 0.6, t) * (1.0 - smoothstep(0.0, 0.8, uTime - uStop - lag));
  if (type == Z_DISK) { if (t > 0.0 && uTime < uStop) L.act = t; return; }
  if (type == Z_DISPLAY) { displayLook(c, t, lag, up, L); return; }
  if (t <= 0.0 || type == Z_SPARE) return;   // 備用擴展槽：待命，旗放下
  ivec2 mi = c / uPeriod, lc = c - mi * uPeriod;
  int row = lc.y - uAisle;                      // 部件內第幾排（0..289，由南往北）
  if (type == Z_ALU) {
    // 運算器：2 × 2 人一組、每秒 4 拍，全陣最劇烈（原著：「像一片燃燒的火藥」）
    L.fl = bitFlags(blockBit(c, c / 2, t * 4.0, 0.25, 0.2), up);
  } else if (type == Z_RAM) {
    // 內存：8 人一個字、4 排一列，字逐列寫入（寫入點由南往北掃過）；多色旗（見 colorFlags）
    colorFlags(c, ivec2(c.x / 8, c.y / 4), t * 0.7 - float(row / 4) / 12.0, 0.25, up, L);
  } else if (type == Z_CACHE) {
    // 快取：同樣逐列寫入，字較小、寫得更快
    L.fl = bitFlags(blockBit(c, ivec2(c.x / 8, c.y / 2), t * 2.0 - float(row / 2) / 24.0, 0.5, 0.15), up);
  } else if (type == Z_CONTROL) {
    // 控制器：指令（每 10 排一行）每拍一行依序掃過，每 16 拍跳到別處（分支）；其餘各行放下
    float st = t * 3.0, k = floor(st);
    int ki = int(k), line = row / 10;
    int pc1 = (int(hashc(mi, ki / 16 + 900) * 29.0) + ki % 16) % 29;
    int pc0 = (int(hashc(mi, (ki - 1) / 16 + 900) * 29.0) + (ki + 15) % 16) % 29;
    float a = smoothstep(0.0, 0.3, st - k);
    ivec2 key = ivec2(c.x / 3, line);
    L.fl = up * ((line == pc1 ? a : 0.0) * bitFlags(bitAt(c, key, ki, 0.0), 1.0)
               + (line == pc0 && ki > 0 ? 1.0 - a : 0.0) * bitFlags(bitAt(c, key, ki - 1, 0.0), 1.0));
  } else if (type == Z_REGISTER) {
    // 寄存器組：8 位元一個字（每 9 人一組，第 9 人放下作為字間空隙），每個字在自己的時刻換值
    int col = lc.x - uAisle, w = col / 9;
    if (col - w * 9 == 8) return;
    float s = t * 0.8 + hashc(ivec2(mi.x * 40 + w, c.y), 31) * 7.0;
    L.fl = bitFlags(blockBit(c, c, s, 0.3, 0.0), up);
  } else if (type == Z_STATUS) {
    // 狀態寄存器：每 4 × 4 人一個旗標，各自 6~16 s 才翻一次
    ivec2 key = c / 4;
    L.fl = bitFlags(blockBit(c, key, t / (6.0 + 10.0 * hashc(key, 33)) + hashc(key, 34), 0.08, 0.0), up);
  } else if (type == Z_STACK) {
    // 堆棧：棧底在部件南緣，棧頂隨呼叫與返回起落（一次推入或彈出 10 排）；已用部分舉旗、其餘放下
    float h = 0.5 + 0.28 * sin(0.45 * t + hashc(mi, 35) * 6.28) + 0.17 * sin(1.3 * t + hashc(mi, 36) * 6.28);
    float top = floor(clamp(h, 0.04, 0.96) * 29.0) * 10.0;
    L.fl = bitFlags(bitAt(c, ivec2(c.x / 8, c.y / 2), 0, 0.12), up * step(float(row), top - 0.5));
  } else if (type == Z_ROM) {
    // 唯讀記憶體：引導程序，啟動後圖樣固定不變
    L.fl = bitFlags(bitAt(c, ivec2(c.x / 4, c.y / 2), 0, 0.1), up);
  } else if (type == Z_IO || type == Z_DISPCTL || type == Z_DISKCTL) {
    // 輸入輸出、顯示與硬碟控制器：掃描線由南往北走過部件，線後 40% 的排舉旗顯示這一輪的資料，其餘放下
    float P = type == Z_IO ? 3.0 : (type == Z_DISPCTL ? 2.0 : 5.0);
    float sc = t / P, k = floor(sc);
    float d = (sc - k) * 1.4 * 290.0 - float(row);
    float r = smoothstep(0.0, 2.0, d) * (1.0 - smoothstep(112.0, 116.0, d));
    L.fl = bitFlags(bitAt(c, ivec2(c.x / 6, c.y), int(k), 0.1), up * r);
  } else {
    // 插件與浮點協處理器：一般運算（12 × 2 人一組，東西向的時脈波；浮點協處理器較快）
    float rate = type == Z_FPU ? 2.0 : 1.3;
    L.fl = bitFlags(blockBit(c, ivec2(c.x / 12, c.y / 2), t * rate - float(lc.x / 12) / 10.0, 0.35, 0.12), up);
  }
}
// 軍陣微擾（hc-look-color）：35% 的人手臂舉不到頂（舉起程度 × 0.85；test_hc_interact 以 > 0.8 判定「舉旗」），打破複製感；其餘的微擾在別處：格心 ±3 cm、
// 朝向 ±8°（personYaw）、身高 ±5%（personScale）、揮旗相位（poseLocal 的 phase）、反應時間 0~0.25 s（cellPattern 的 lag）。
// 只縮小舉起程度、依格雜湊決定：旗面仍在自己的格子內、圖樣的位元不變（舉旗與否不變），錄影可重現。
// 電路區（模擬結果）與顯示陣列（點陣螢幕要齊）不變
void cellPattern(ivec2 c, inout Look L) {
  cellPatternBase(c, L);
  if (L.kind == 0 && !inRect(c, uZoneRect)) L.fl *= hashc(c, 61) < 0.35 ? 0.85 : 1.0;
}
Look cellLook(ivec2 c) { Look L = cellBase(c); cellPattern(c, L); return L; }
`;

// ---------------------------------------------------------------- 近景：網格士兵
const POSE = /* glsl */ `
uniform vec2 uShoulder, uHand;     // 肩、手（x 取絕對值，高度）
uniform float uRaise, uTilt, uFurl, uFlagX0, uFlagW, uFlagZ0, uFlagZ1, uPoleBig;
uniform vec4 uHiFade;              // 高細節權重的中心 x、z（鏡頭前方 rh，不對齊格子）、高度權重；見 army.js 的 HI_FADE
uniform vec3 uPalette[__NPAL__];
uniform float uRough[__NPAL__];
attribute float _part;
attribute float _seg;
attribute float aSide;             // 0 身體、+1 左臂與白旗、−1 右臂與黑旗
varying vec3 vAlbedo;
varying float vRough;
varying vec3 vRest;                // 靜止姿勢的局部座標（x 向左、y 向上、z 向前）：甲片、衣褶等細節依此畫，跟著手臂轉
varying vec3 vRestN;               // 靜止姿勢的法線：照片材質三平面投影的權重（figtex.js）
flat varying vec4 vInfo;           // 部位、aSide、外觀種類（Look.kind）、每人的雜湊（flat：部位不可在三角形內內插）
flat varying float vBlend;         // LOD0 → H 的混合比（見 hiBlend）
const vec2 BIG = vec2(${BIG[0].toFixed(2)}, ${BIG[1].toFixed(2)});
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1, 0, 0, 0, c, s, 0, -s, c); }
// 硬碟文士：兩臂前伸（−55°），左手的旗面改成胸前的竹簡、右手的旗桿縮成一支直立的筆，左旗桿與右旗面隱藏；
// 啟動後右臂小幅起落（寫字）。回傳 false = 這個頂點隱藏
bool scribePose(inout vec3 p, inout vec3 n, Look L, float phase, vec3 pivot, vec3 hand) {
  float ang = -0.95;
  if (aSide < 0.0) {
    // 每人的起筆延遲（0~1.6 s）、運筆快慢（±15%）與停頓蘸墨（抬手 ~9°）的時刻各不相同
    float a = max(L.act - 0.25 * phase, 0.0), on = smoothstep(0.0, 0.4, a), q = 0.85 + 0.3 * fract(phase * 2.7);
    float wr = smoothstep(-0.75, -0.45, sin(a * 0.8 * q + 3.0 * phase));   // 1 = 在寫、0 = 停頓
    ang += on * (wr * (0.05 * sin(a * 9.0 * q + phase) + 0.03 * sin(a * 3.1 * q + 2.0 * phase)) - 0.16 * (1.0 - wr));
  }
  mat3 Ra = rotX(ang);
  if (_seg < 0.5) { p = pivot + Ra * (p - pivot); n = Ra * n; return true; }
  if (aSide > 0.0) {
    if (_part < 3.5) return false;
    float u = (p.x - hand.x - uFlagX0) / uFlagW, v = (p.y - uFlagZ0) / (uFlagZ1 - uFlagZ0);
    p = vec3(-0.21 + 0.42 * u, 1.04 + 0.12 * v, 0.47 - 0.13 * v);   // 竹簡：下緣離身體較遠，朝上方的臉傾斜
    n = (n.z >= 0.0 ? 1.0 : -1.0) * vec3(0.0, 0.735, 0.678);
    return true;
  }
  if (_part > 3.5) return false;
  p = pivot + Ra * (hand - pivot) + (p - hand) * vec3(1.0, 0.08, 1.0);   // 筆：旗桿以手為中心縮成 17 cm
  return true;
}
// 與 blender/scenes/human_computer/build.py 的 pose() 相同：手臂繞肩轉 uRaise·r；旗桿隨手移動並前傾 uTilt·r；
// 旗面寬度 mix(uFurl, 1, r)，舉起時隨風飄動。顯示陣列只有左手一面大旗（旗面放大 BIG 倍、旗桿加長到旗面頂端）。
// 回傳 false = 這個頂點隱藏
bool poseLocal(inout vec3 p, inout vec3 n, Look L, float phase) {
  if (abs(aSide) < 0.5) return true;
  vec3 pivot = vec3(aSide * uShoulder.x, uShoulder.y, 0.0);
  vec3 hand = vec3(aSide * uHand.x, uHand.y, 0.0);
  if (L.kind == 2) return scribePose(p, n, L, phase, pivot, hand);
  if (L.kind == 1 && aSide < 0.0 && _seg > 0.5) return false;
  float r = aSide > 0.0 ? L.fl.x : L.fl.y;
  mat3 Ra = rotX(uRaise * r);
  if (_seg < 0.5) { p = pivot + Ra * (p - pivot); n = Ra * n; return true; }
  float x0 = hand.x + uFlagX0, fw = uFlagW;
  if (L.kind == 1) {
    if (_part > 3.5) { p.x = x0 + (p.x - x0) * BIG.x; p.y = uFlagZ0 + (p.y - uFlagZ0) * BIG.y; fw *= BIG.x; }
    else if (p.y > hand.y) p.y = hand.y + (p.y - hand.y) * uPoleBig;
  }
  if (_part > 3.5) {
    float w = (p.x - x0) / fw;
    // 大旗放下時整面捲在旗桿上（寬度 0）：遠景代理不畫放下的旗，收起的大旗若留 12 cm 寬的色條，近景與遠景交界會跳色
    p.x = x0 + (p.x - x0) * mix(L.kind == 1 ? 0.0 : uFurl, 1.0, r);
    p.z += r * 0.07 * w * sin(9.0 * w - uTime * 5.0 + phase);
  }
  mat3 Rp = rotX(uTilt * r);
  p = pivot + Ra * (hand - pivot) + Rp * (p - hand);
  n = Rp * n;
  return true;
}
// 各部位的顏色：戰袍依部件偏好、旗面依 cellLook；文士換成布袍、腰帶、竹簡與筆
// y：靜止姿勢的高度。頸部（1.38~1.52 m；H 是領口的布、LOD0 是頸）是領
vec3 partAlbedo(int part, ivec2 c, Look L, float y) {
  if (abs(aSide) < 0.5 && (part == 1 || part == 0) && y > 1.38 && y < 1.505) return L.kind == 2 ? C_COLLAR_W : C_COLLAR;
  if (L.kind == 2 && part == 6 && y > 1.68) return C_CROWN;
  if (L.kind == 2) {
    if (part == 1) return robeColor(c);
    if (part == 2) return robeColor(c) * 0.85;
    if (part == 8) return C_CORD;
    if (part == 4) return C_SLIPS;
    if (part == 3) return vec3(0.03);
  }
  if (part == 1) return uTunics[tunicIdx(c, L.type)];
  if (part == 4) return L.c0;
  if (part == 5) return L.c1;
  return uPalette[part];
}
// 格子 c 的士兵由 LOD0 漸變到 H 的混合比 b（0 = 只畫 LOD0、1 = 只畫 H；窗口外為 0）。各 draw 用同一個 b：
// LOD0 主 draw 只畫 b = 0、H 畫 b > 0、漸變 draw 畫 0 < b < 1，網點互補，每個像素恰好由其中一個模型畫
float gBlend;
float hiBlend(ivec2 c) {
  if (uWinHi.w == 0 || !inRect(c, ivec4(uWinHi.xy, uWinHi.zz))) return 0.0;
  vec2 q = vec2(-uHalf + (float(c.x) + 0.5) * uSp, uHalf - (float(c.y) + 0.5) * uSp) - uHiFade.xy;
  float w = uHiFade.z * (1.0 - smoothstep(${HI_FADE[0].toFixed(2)}, ${HI_FADE[1].toFixed(2)}, max(abs(q.x), abs(q.y))));
  const float XW = ${XFADE.toFixed(2)};
  return clamp((w - hashc(c, 47) * (1.0 - XW)) / XW, 0.0, 1.0);
}
// 以格心上方 1.8 m、半徑 2.6 m 的球包住一名士兵的所有姿勢（大旗外緣距球心 ≤ 2.4 m、腳 ≤ 1.9 m），判斷是否整個在
// 投影的左、右、上、下平面之外（平面法線長度由投影矩陣的列求得，透視與正交投影皆適用；前後不剔除，交給裁切）
bool soldierCulled(vec3 C) {
  const float RS = 2.6;
  vec4 q = projectionMatrix * (viewMatrix * vec4(C.x, 1.8, C.z, 1.0));
  mat4 P = projectionMatrix;
  vec3 r0 = vec3(P[0][0], P[1][0], P[2][0]), r1 = vec3(P[0][1], P[1][1], P[2][1]), r3 = vec3(P[0][3], P[1][3], P[2][3]);
  float mx = RS * max(length(r0 - r3), length(r0 + r3)), my = RS * max(length(r1 - r3), length(r1 + r3));
  return q.x - q.w > mx || -q.x - q.w > mx || q.y - q.w > my || -q.y - q.w > my;
}
// 第 gl_InstanceID 名士兵：窗口內的格子 → 世界座標與法線；格子沒人時整個士兵縮到地底一點（退化三角形不會被畫出），
// 不持有的旗桿、旗面同樣整塊縮到地底
// HI：高細節網格，實例對應 uWinHi 的格子，畫 b > 0 的人；XFADE：LOD0 網格對應 uWinHi，畫漸變中（0 < b < 1）的人；
// 否則（LOD0 主 draw）對應 uWin，只畫 b = 0 的人。混合比存在 gBlend
vec3 soldierWorld(inout vec3 n, out ivec2 c, out Look L) {
#if defined(HI) || defined(XFADE)
  c = uWinHi.xy + ivec2(gl_InstanceID % uWinHi.z, gl_InstanceID / uWinHi.z);
  gBlend = hiBlend(c);
#ifdef HI
  bool skip = gBlend <= 0.0;
#else
  bool skip = gBlend <= 0.0 || gBlend >= 1.0;
#endif
#else
  c = uWin.xy + ivec2(gl_InstanceID % uWin.z, gl_InstanceID / uWin.z);
#ifdef ALL_CELLS
  bool skip = false;   // LOD0 的陰影貼圖：畫 H 的人也由 LOD0 投影
  gBlend = 0.0;
#else
  gBlend = hiBlend(c);
  bool skip = gBlend > 0.0;
#endif
#endif
  // 整名士兵（含舉起的大旗）都在視錐（陰影貼圖的 draw 則是陰影相機的視錐）左右上下四面之外：不算外觀與姿勢
  if (soldierCulled(cellCenter(c))) { L = Look(vec2(0.0), uWhite, uBlack, 0, 0, -1.0); return vec3(0.0, -1.0e4, 0.0); }
  L = cellLook(c);
  vec3 p = position;
  bool vis = poseLocal(p, n, L, hashc(c, 5) * 6.283);
  // 頭（身體網格 1.46 m 以上，頸部漸變）朝自己的方向，其餘隨身體轉；身高縮放以腳底為原點
  vec2 yw = personYaw(c, L.kind);
  float yaw = abs(aSide) < 0.5 ? mix(yw.x, yw.y, smoothstep(1.46, 1.53, position.y)) : yw.x;
  mat3 Ry = mat3(cos(yaw), 0, -sin(yaw), 0, 1, 0, sin(yaw), 0, cos(yaw));
  p = Ry * p * (L.kind == 1 ? 1.0 : personScale(c)) + cellCenter(c);
  n = Ry * n;
  if (uWin.w == 0 || skip || !occupied(c) || !vis) p = vec3(0.0, -1.0e4, 0.0);
  return p;
}
`;

// 近景士兵的表面細節（片段著色器）：依靜止姿勢的局部座標 p 程序化畫出秦俑服制的材質，回傳高度（公尺，做凹凸）。
//   漆甲（部位 2）：上排壓下排的長方甲片（每片 5 × 5.2 cm、隔排錯開半片），片縫露出朱色綴繩，上緣兩枚青銅甲釘；
//   布（1）：縱向衣褶（下擺較深）與織物的斑駁，袖子是橫向的皺；行縢（7）：斜纏的布帶；頭髮（6）：梳紋；皮膚：輕微斑駁。
// 只在像素足跡 < 1.2 cm（約 10 m 內）出現、4 mm 以下全開：近景與遠景的交界（≥ 25 m）沒有細節，顏色與改動前的 LOD0 相同。
// 例外是胸甲的三條朱紅綴繩（第 6、8、10 排的排縫）：不隨距離淡出，與 LOD0 的綴繩幾何同高同色，H 與 LOD0 交接時
// 不會整排冒出或消失紅線（review r3 第 3 項）。
// 方位角 ang 在背後中線由 +π 跳到 −π：週期性的圖樣都取整數週期（甲片 30 欄、欄號取模），其餘雜訊改用位置取樣（第 8 項）
const DETAIL = /* glsl */ `
float hcHash(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
float hcNoise(vec2 q) {
  vec2 i = floor(q), f = fract(q), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hcHash(i), hcHash(i + vec2(1, 0)), u.x), mix(hcHash(i + vec2(0, 1)), hcHash(i + vec2(1, 1)), u.x), u.y);
}
float gMetal = 0.0;   // 金屬度：甲釘、青銅帶鉤
float hcFine(vec3 p, vec4 info, inout vec3 alb, inout float rough, float fw) {
  float fade = 1.0 - smoothstep(0.004, 0.012, fw);
  if (fade <= 0.0) return 0.0;
  int part = int(info.x + 0.5);
  bool body = abs(info.y) < 0.5, scribe = info.z > 1.5;
  float ang = atan(p.x, p.z);    // 繞身體中軸的方位角，0 = 正前
  vec3 a0 = alb;
  float r0 = rough;
  float h = 0.0;
  if (part == 2 && body && !scribe) {
    // 一圈 COLS 片（半徑 0.24 m 處每片 5.03 cm）：整數片數，背後中線兩側的甲片才接得上
    const float RH = 0.052, COLS = 30.0, CW = 6.2832 * 0.24 / COLS;
    float v = (p.y - 0.8) / RH, row = floor(v), fy = fract(v);
    float u = ang * (COLS / 6.2832) + 0.5 * mod(row, 2.0), col = mod(floor(u), COLS), fx = fract(u);
    float e = min(min(fx, 1.0 - fx) * CW, min(fy, 1.0 - fy) * RH);
    float plate = smoothstep(0.0006, 0.0018, e);
    vec2 rq = vec2((fx - (fx < 0.5 ? 0.25 : 0.75)) * CW, (fy - 0.76) * RH);
    float rv = 1.0 - smoothstep(0.0024, 0.0034, length(rq));
    h = plate * (0.0008 + 0.0028 * (1.0 - fy)) + rv * 0.0018;
    alb = mix(uPalette[8] * 0.6, alb * (0.84 + 0.32 * hcHash(vec2(row, col) + info.w)), plate);
    alb = mix(alb, uPalette[12] * 0.75, rv);
    rough = mix(0.75, mix(rough, 0.35, rv), plate);
    gMetal = rv * fade;   // 青銅甲釘是金屬：高光帶銅色、沒有漫射
  } else if (part == 1) {
    float n = hcNoise(p.xy * 60.0 + info.w * 17.0);
    if (body) h = 0.004 * sin(ang * 13.0 + 3.0 * hcNoise(p.xz * 8.0 + p.y * 4.0 + info.w)) * smoothstep(1.0, 0.5, p.y);
    else h = 0.002 * sin(p.y * 70.0 + 4.0 * hcNoise(p.yz * 25.0));
    alb *= 0.9 + 0.2 * n;
  } else if (part == 7 && p.y > 0.05 && p.y < 0.5) {   // 行縢只纏在小腿（0.06 m 以上）：鞋高 ≤ 0.042 m
    float la = atan(p.x - sign(p.x) * 0.1, p.z);
    float b = fract(p.y / 0.045 + sign(p.x) * la / 6.2832);
    h = 0.0015 * sin(6.2832 * b);
    alb *= 0.82 + 0.3 * b;
  } else if (part == 6) {
    h = 0.0002 * sin(ang * 90.0 + p.y * 30.0);
    alb *= 0.92 + 0.16 * hcNoise(p.xz * 360.0 + vec2(p.y * 60.0, 0.0));
  } else if (part == 0) {
    alb *= 0.94 + 0.12 * hcNoise(p.xy * 80.0);
  }
  alb = mix(a0, alb, fade);
  rough = mix(r0, rough, fade);
  return h * fade;
}
float hcDetail(vec3 p, vec4 info, inout vec3 alb, inout float rough, float fw) {
  float h = hcFine(p, info, alb, rough, fw);
  if (int(info.x + 0.5) == 2 && abs(info.y) < 0.5 && info.z < 1.5 && length(vec2(p.x / 1.3, p.z / 0.95)) < 0.25) {
    // 綴繩（不隨距離淡出）：寬 1.2 cm，以像素足跡做盒狀濾波（遠處不閃爍）；位置與 build.py soldier_body 的 LOD0 綴繩相同
    float dy = min(min(abs(p.y - 1.112), abs(p.y - 1.216)), abs(p.y - 1.32));
    float cord = clamp((0.006 - dy) / max(fw, 1e-4) + 0.5, 0.0, 1.0);
    alb = mix(alb, uPalette[8], cord);
    rough = mix(rough, uRough[8], cord);
  }
  if (int(info.x + 0.5) == 2 && abs(info.y) < 0.5 && info.z > 1.5 && p.z > 0.0 && p.y > 1.12) {
    // 文士的交領：胸前兩道 1.6 cm 寬的米白邊，由頸側斜向下在胸口相交（同樣以像素足跡做盒狀濾波、不隨距離淡出）
    float dx = abs(abs(p.x) - 0.32 * (p.y - 1.16));
    alb = mix(alb, SCRIBE_COLLAR, clamp((0.008 - dx) / max(fw, 1e-4) + 0.5, 0.0, 1.0) * step(1.16, p.y));
  }
  return h;
}
`;

const SOLDIER_TEX = /* glsl */ `
// 照片材質（figtex.js）依部位對應：麻布＝戰袍、袖、行縢、文士布袍；漆皮＝甲；皮革＝鞋、腰帶與綴繩；皮膚＝臉、手、唇。
// 旗面（part 4、5）不貼：放下時旗面寬度縮成 uFurl（約 1/10，見 poseLocal），不是剛體，靜止姿勢座標的高度梯度換到螢幕空間後
// 斜率被放大約 10 倍，5 m 外就成了電視雜訊般的密紋（test_hc_render 的 figflags 段）。
// 各材質的尺寸與強度見 figtex.js 的 FIG_LAYERS。回傳物件空間的高度梯度
vec3 soldierTex(vec3 p, vec3 n, vec4 info, vec3 dpx, vec3 dpy, inout vec3 alb, inout float rough) {
  int part = int(info.x + 0.5);
  bool scribe = info.z > 1.5;
  if (part == 12) gMetal = 0.9;
  if (part == 1 || (part == 2 && scribe) || (part == 7 && p.y > 0.05)) return figMat(p, n, dpx, dpy, FIG_LINEN, alb, rough);
  if (part == 2) return figMat(p, n, dpx, dpy, FIG_LACQUER, alb, rough);
  if (part == 7 || part == 8) return figMat(p, n, dpx, dpy, FIG_LEATHER, alb, rough);
  if (part == 0 || part == 10) return figMat(p, n, dpx, dpy, FIG_SKIN, alb, rough);
  return vec3(0.0);
}
`;

// ---------------------------------------------------------------- 地面
// 地面網格（近景窗口與方陣外）、遠景 DDA 的射線打到地面處（方陣內其餘部分）與近處的草叢碎石（ground_detail.js）共用
// 這一份 GLSL（接在 ARMY 之後）：近景窗口邊緣才不會有接縫，草叢也只長在地面畫成枯草的地方。
// 顏色由程序化的多尺度色彩決定（空拍看到的土色斑塊、窪地較濕較暗），照片貼圖只提供細節的比值，故看不出貼圖重複；
// 法線 = 三個尺度的起伏（低角度的太陽照出地形）＋貼圖細節＋車轍、蹄印。
export const GROUND = /* glsl */ `
uniform sampler2D uDirtD, uDirtN;     // 細砂土：dirt（2 m、6.2 m 兩種尺度）
uniform sampler2D uMudD, uMudN;       // 鬆土與碎石：brown_mud_dry（主幹 1.3 m、平原 1.7 m 一張）
uniform sampler2D uCrackD;            // 窪地的乾裂泥：dry_ground_01（3 m 一張，只取明暗）
uniform sampler2D uGrassD, uGrassN;   // 平原的枯草：aerial_grass_rock（23 m、61 m 兩種尺度）
uniform sampler2D uNoise;             // 四個通道各一張可無縫重複的 fBm（見 noiseTexture）
uniform sampler2D uRelief;            // 起伏的高度場（見 reliefTexture）：rg = 梯度 / uReliefG、b = 高度
uniform float uReliefG;

// 地面用色（線性 RGB）。黃土高原秋冬的平原：乾黃土、一般褐黃土、較濕的暗褐土、灰白的乾泥（鹽鹼）
// 飽和度壓低（黃土實景照片的飽和度約 0.25~0.35；色票直接用貼圖平均色時整片偏淡黃、像沙地）
const vec3 C_LOESS = vec3(0.26, 0.215, 0.165), C_TAN = vec3(0.165, 0.132, 0.098), C_DARK = vec3(0.085, 0.068, 0.052),
           C_ASH = vec3(0.25, 0.235, 0.21), C_ROAD = vec3(0.42, 0.38, 0.32),   // 道路沿用淺色：原著「幾十條白線」
           C_STRAW = vec3(0.19, 0.16, 0.10), C_OLIVE = vec3(0.085, 0.085, 0.05);   // 枯草、仍帶綠的草（草叢自身的陰影，比裸土暗）

// 大尺度雜訊：以貼圖取代逐像素的 fbm()。uv 1 = 基本八度的 8 個晶格，故 N(xz · f / 8) 的晶格間距 = 1/f 公尺。
// N 固定取 mip 0（分支內、沒有像素足跡時用）；Nf 依像素足跡取 mip（高空看時 fBm 最細的八度小於一個像素，取 mip 0
// 會閃成雜點），並可旋轉、平移取樣，打散 256 texel 一張的重複
vec4 N(vec2 uv) { return textureLod(uNoise, uv, 0.0); }
vec4 Nf(vec2 p, vec2 dx, vec2 dy, float f, mat2 R, float o) {
  float s = f / 8.0;
  return textureGrad(uNoise, R * p * s + o, R * dx * s, R * dy * s);
}
// 照片貼圖的細節比值（平均 ≈ 1）：貼圖 ÷ 它 1/16 張的模糊版本（mip 7）。貼圖本身的大塊明暗每張重複一次，遠看成格紋，
// 故只留 1/16 張以下的細節；像素足跡大於 1/16 張時比值趨近 1（不閃爍）
vec3 detailR(sampler2D t, vec2 uv, vec2 gx, vec2 gy) {
  float l = max(7.0, log2(max(length(gx), length(gy)) * 2048.0));
  return textureGrad(t, uv, gx, gy).rgb / max(textureLod(t, uv, l).rgb, 0.005);
}
// 法線貼圖 → 世界坡度 (dh/dx, dh/dz)。b = (x, −z) 經 R 旋轉後取樣（R = 單位矩陣時切線 x = 世界 x、y = 世界 −z），
// 坡度旋轉回世界方向，低角度太陽下旋轉取樣的兩層受光才一致
vec2 nSlope(sampler2D t, vec2 uv, vec2 gx, vec2 gy, mat2 R) {
  vec3 n = textureGrad(t, uv, gx, gy).xyz * 2.0 - 1.0;
  vec2 s = (-n.xy / max(n.z, 0.3)) * R;
  return vec2(s.x, -s.y);
}

// 地表起伏：三個尺度（150 m、27 m、5.3 m 一張）的高度場，各自旋轉、平移取樣。回傳 (dh/dx, dh/dz, h)：坡度給法線，
// h（約 −0.4..0.4，以大尺度為主）給顏色。依像素足跡取 mip：比像素小的起伏梯度平均後趨近 0，遠處法線不閃爍
vec3 relief(vec2 p, vec2 dx, vec2 dy) {
  const vec3 T = vec3(150.0, 27.0, 5.3);   // 一張的邊長（m）
  const vec3 A = vec3(2.5, 0.8, 0.08);     // 高度振幅（m）：坡度 ∝ A / T
  const vec3 H = vec3(0.6, 0.3, 0.1);      // 顏色用的權重
  vec3 r = vec3(0.0);
  for (int k = 0; k < 3; k++) {
    mat2 R = rot2(1.9 * float(k) + 0.4);
    vec4 t = textureGrad(uRelief, R * p / T[k] + 0.29 * float(k), R * dx / T[k], R * dy / T[k]);
    r.xy += ((t.rg * 2.0 - 1.0) * (uReliefG * A[k] / T[k])) * R;   // uv 的梯度轉回世界方向（Rᵀ g）
    r.z += (t.b * 2.0 - 1.0) * H[k];
  }
  return r;
}

// 補給道路（原著：「從主板各個邊緣，有幾十條白線在大地上輻射向各個方向，消失在遙遠的天邊」）：從方陣中心出發的
// 射線（方位角均分 44 份、各自偏移），出了方陣後沿途緩慢蜿蜒，半寬 3~5 m；城樓所在的正南方 ±11° 不設路。
// 回傳路面覆蓋率（以像素足跡 fw 做盒狀濾波，遠處細路自然變淡）；rut = 車轍（輪距 1.4 m）、rutS = 車轍凹槽的坡度
float roadMask(vec2 xz, float fw, out float rut, out vec2 rutS) {
  rut = 0.0; rutS = vec2(0.0);
  float d = max(abs(xz.x), abs(xz.y)) - uHalf;
  if (d < -2.0) return 0.0;
  const float K = 44.0, TAU = 6.2831853;
  float r = length(xz), th = atan(xz.x, xz.y);   // th = 0：正南（+Z，城樓方向）
  float u = th / TAU * K, m = 0.0;
  float sFade = 1.0 - smoothstep(0.04, 0.2, fw);   // 凹槽比像素窄時看不出受光
  for (int dk = -1; dk <= 1; dk++) {
    float k = floor(u) + float(dk), kk = mod(k, K);
    float h1 = hash13(vec3(kk, 3.7, 1.3)), h2 = hash13(vec3(kk, 8.1, 2.9));
    float thk = (k + 0.5 + (h1 - 0.5) * 0.7) * TAU / K;
    if (abs(mod(thk + 3.14159265, TAU) - 3.14159265) < 0.19) continue;
    float off = r * sin(th - thk) + 40.0 * (N(vec2(r * 0.0015 / 8.0, kk * 0.173)).g - 0.5) * smoothstep(0.0, 400.0, d);
    float hw = 3.0 + 2.0 * h2;
    m = max(m, clamp((hw + 0.5 * fw - abs(off)) / fw, 0.0, 1.0) * min(1.0, 2.0 * hw / fw));
    float ro = abs(off) - 0.7;   // 到車轍中線的距離（外側為正）
    float rc = clamp((0.15 + 0.5 * fw - abs(ro)) / fw, 0.0, 1.0) * min(1.0, 0.3 / fw);
    if (rc > rut) {
      rut = rc;
      // 橫斷面：深 5 cm、寬 ~0.25 m 的高斯凹槽；off 的梯度 ≈ 道路的橫向 (cos θk, −sin θk)
      rutS = (0.1 * ro / 0.0144 * exp(-ro * ro / 0.0144)) * sign(off) * vec2(cos(thk), -sin(thk)) * sFade;
    }
  }
  return m * smoothstep(-2.0, 2.0, d);
}

// 蹄印：每 cell 公尺一格、density 比例的格子有一個馬蹄形（橢圓去掉後緣）的凹痕，方向隨機。回傳凹陷程度 0..1；
// slope = 坑壁的坡度（朝坑外升高）。像素足跡大於 ~10 cm 時淡出（平均成整體較暗，由呼叫端的顏色處理）
float hoofPrints(vec2 xz, float cell, float density, float fw, out vec2 slope) {
  slope = vec2(0.0);
  float fade = 1.0 - smoothstep(0.05, 0.15, fw);
  if (fade <= 0.0) return 0.0;
  vec2 hp = xz / cell, hc = floor(hp);
  vec2 hr = hash22(hc + 31.0);
  vec2 dw = (hp - hc - (hash22(hc) * 0.6 + 0.2)) * cell, dv = rot2(hr.x * 6.2832) * dw;
  float e0 = length(dv / vec2(0.06, 0.07)), e1 = length((dv - vec2(0.0, 0.035)) / vec2(0.035, 0.05));
  float dent = (1.0 - smoothstep(0.8, 1.0, e0)) * smoothstep(0.8, 1.0, e1) * step(hr.y, density) * fade;
  slope = dent * 0.8 * dw / max(length(dw), 1e-3);
  return dent;
}

// ~110 m 的明暗：兩個不同尺度與方向的取樣平均（避免單一取樣 890 m 的重複週期），再拉回對比
float groundMid(vec2 xz, vec2 dx, vec2 dy) {
  float m = 0.5 * (Nf(xz, dx, dy, 0.009, rot2(0.7), 0.0).g + Nf(xz, dx, dy, 0.0063, rot2(2.3), 0.31).b);
  return clamp(0.5 + (m - 0.5) * 1.6, 0.0, 1.0);
}
// 方陣邊緣 30~90 m 內被踩實（d = 到方陣邊緣的距離，外側為正）：較暗、較平滑、沒有草
float edgeBand(float d, float mid) { return 1.0 - smoothstep(30.0, 90.0, d + 40.0 * (mid - 0.5)); }
// 方陣外的草（0..1）：數百公尺的草地分布＋處處稀疏的草，再以 ~3 m 的叢聚打散（草一叢一叢、中間露土）；
// e = 邊緣踩實帶、road = 道路。近處的草叢模型（ground_detail.js）依同一函式分布
float plainGrass(vec2 xz, vec2 dx, vec2 dy, float fine, float e, float road) {
  float g = smoothstep(0.42, 0.66, Nf(xz, dx, dy, 0.0035, rot2(1.3), 0.57).r + 0.3 * (fine - 0.5));
  float clump = Nf(xz, dx, dy, 0.33, rot2(0.9), 0.4).g;
  g = max(0.75 * g, 0.14) * smoothstep(0.4, 0.62, clump + 0.3 * g);
  return g * (1.0 - e) * (1.0 - road);
}
// 空格四周的遮蔽（環境光）：有人的格子 0.55；空格看東西南北 2 格外有幾邊站著人，窄縫（走線、塊間的縫）兩側是人牆，
// 降到 0.72；12 m 寬的通道中央仍是 1。近景地面與遠景 DDA 共用
float groundOpen(ivec2 c) {
  if (occupied(c)) return 0.55;
  float n = float(occupied(c + ivec2(2, 0))) + float(occupied(c - ivec2(2, 0)));
  float m = float(occupied(c + ivec2(0, 2))) + float(occupied(c - ivec2(0, 2)));
  return 1.0 - 0.14 * max(n, m);
}
// 近處草叢碎石的分布用：x = 草的覆蓋率、y = 道路、z = 地面種類（0 方陣外、1 有人的格子、2 通道、3 總線主幹）
vec3 groundZone(vec2 xz) {
  float d = max(abs(xz.x), abs(xz.y)) - uHalf;
  if (d <= 0.0) {
    ivec2 c = cellAt(vec3(xz.x, 0.0, xz.y));
    return vec3(0.0, 0.0, inTrunk(c) ? 3.0 : occupied(c) ? 1.0 : 2.0);
  }
  vec2 g0 = vec2(0.05, 0.0), g1 = vec2(0.0, 0.05);
  float mid = groundMid(xz, g0, g1), fine = Nf(xz, g0, g1, 0.04, mat2(1.0), 0.0).a;
  float rut; vec2 rutS;
  float road = roadMask(xz, 0.05, rut, rutS);
  return vec3(plainGrass(xz, g0, g1, fine, edgeBand(d, mid), road), road, 0.0);
}

// 地面的反照率、世界法線與粗糙度。dx、dy = 像素在地面上的足跡（m；地面網格用 dFdx，DDA 用解析值）
void groundSurf(vec2 xz, vec2 dx, vec2 dy, out vec3 alb, out vec3 nW, out float rough) {
  float fw = max(max(length(dx), length(dy)), 1e-3);   // 長軸（低角度時沿視線拉長），細路與車轍橫過畫面時才不會斷成虛線
  bool near = min(length(dx), length(dy)) < 0.6;       // 貼圖細節還看得出來；之外 detailR 趨近 1，省下取樣
  mat2 I = mat2(1.0);
  vec2 b = vec2(xz.x, -xz.y), bx = vec2(dx.x, -dx.y), by = vec2(dy.x, -dy.y);   // 貼圖座標（切線 y = 世界 −z）
  // ---- 大尺度的土色：空拍看到的斑塊（~220 m，扭曲成不規則形）、偏灰的區域（~900 m）、窪地較濕較暗、細部明暗
  float big = Nf(xz, dx, dy, 0.0011, I, 0.0).r;
  vec2 wq = Nf(xz, dx, dy, 0.003, I, 0.61).gb - 0.5;
  float field = Nf(xz + wq * 300.0, dx, dy, 0.0045, rot2(0.5), 0.13).a;
  float mid = groundMid(xz, dx, dy);
  float fine = Nf(xz, dx, dy, 0.04, I, 0.0).a;    // ~25 m
  vec3 rel = relief(xz, dx, dy);
  vec2 S = rel.xy;                                // 坡度 (dh/dx, dh/dz)，最後轉成法線
  float wet = clamp(0.45 - 1.2 * rel.z + 0.6 * (mid - 0.5) + 0.3 * (big - 0.5), 0.0, 1.0);
  vec3 c = mix(C_TAN, C_LOESS, smoothstep(0.36, 0.64, field));
  c = mix(c, C_ASH, 0.55 * smoothstep(0.52, 0.72, big + 0.3 * (field - 0.5)));
  c = mix(c, C_DARK, 0.75 * smoothstep(0.5, 0.85, wet));
  // 明暗起伏拉大（空拍照片裡的平原斑駁）：25 m、110 m，加上 ~8 m 的斑點（城樓上看幾百公尺外仍有紋理）
  float mott = Nf(xz, dx, dy, 0.12, rot2(2.6), 0.77).r;
  c *= mix(0.78, 1.15, fine) * mix(0.82, 1.12, mid) * mix(0.8, 1.15, mott);
  rough = 0.93;
  // ---- 細節：細砂土為底，鬆土碎石一片一片（~8 m）、窪地是乾裂的泥
  vec3 det = vec3(1.0);
  float crack = smoothstep(0.62, 0.82, wet);
  if (near) {
    mat2 R = rot2(1.1);
    vec2 u2 = R * b / 6.2 + 0.43, h2x = R * bx / 6.2, h2y = R * by / 6.2;
    float w2 = smoothstep(0.35, 0.65, Nf(xz, dx, dy, 0.06, I, 0.21).r);
    det = mix(detailR(uDirtD, b * 0.5, bx * 0.5, by * 0.5), detailR(uDirtD, u2, h2x, h2y), w2);
    S += 0.8 * mix(nSlope(uDirtN, b * 0.5, bx * 0.5, by * 0.5, I), nSlope(uDirtN, u2, h2x, h2y, R), w2);
    float loose = smoothstep(0.56, 0.7, Nf(xz, dx, dy, 0.12, rot2(2.6), 0.77).b + 0.25 * (fine - 0.5));
    if (loose > 0.01) {
      mat2 Rm = rot2(0.35);
      vec2 um = Rm * b / 1.7 + 0.19, hmx = Rm * bx / 1.7, hmy = Rm * by / 1.7;
      det = mix(det, detailR(uMudD, um, hmx, hmy), loose);
      S = mix(S, rel.xy + nSlope(uMudN, um, hmx, hmy, Rm), loose);
    }
    if (crack > 0.01) {
      mat2 Rc = rot2(2.2);
      float cr = dot(detailR(uCrackD, Rc * b / 3.0 + 0.7, Rc * bx / 3.0, Rc * by / 3.0), vec3(0.3, 0.5, 0.2));
      det *= mix(1.0, cr, crack);
    }
  }
  c = mix(c, C_ASH * 1.05, 0.45 * crack);   // 乾掉的積水：灰白
  alb = c * det;
  float d = max(abs(xz.x), abs(xz.y)) - uHalf;   // 到方陣邊緣的距離（外側為正）
  if (d > 0.0) {
    float e = edgeBand(d, mid);
    float rut; vec2 rutS;
    float road = roadMask(xz, fw, rut, rutS);
    float g = plainGrass(xz, dx, dy, fine, e, road);
    if (g > 0.01) {
      // 草色：枯黃為主、窪地與部分草地仍帶綠，降低飽和度（秋冬的關中平原）
      vec3 gc = mix(C_STRAW, C_OLIVE, clamp(0.3 * wet + 0.5 * smoothstep(0.5, 0.75, Nf(xz, dx, dy, 0.02, rot2(1.7), 0.5).g), 0.0, 1.0));
      gc *= mix(0.85, 1.1, mid);
      vec2 gS = rel.xy;
      if (near) {
        // aerial_grass_rock：23 m、61 m 兩種尺度與方向各取一次、依雜訊混合（消除 15 m 一張的重複），只取細節
        float wm = smoothstep(0.3, 0.7, Nf(xz, dx, dy, 0.012, I, 0.77).b);
        mat2 R1 = rot2(0.6), R2 = rot2(2.1);
        vec2 u1 = R1 * b / 23.0, u2 = R2 * b / 61.0 + 0.37;
        vec2 g1x = R1 * bx / 23.0, g1y = R1 * by / 23.0, g2x = R2 * bx / 61.0, g2y = R2 * by / 61.0;
        vec3 gd = mix(detailR(uGrassD, u1, g1x, g1y), detailR(uGrassD, u2, g2x, g2y), wm);
        gd = min(gd, vec3(1.25));   // 空拍貼圖裡的白色石塊近看是一團團亮斑，壓下來
        // 空拍貼圖 1 cm 一個 texel，腳邊看會糊：疊上細砂土的細節（det，2 m 一張）
        gc *= mix(vec3(dot(gd, vec3(0.3, 0.55, 0.15))), gd, 0.5) * mix(vec3(1.0), det, 0.6);
        gS = mix(S, rel.xy, 0.5) + mix(nSlope(uGrassN, u1, g1x, g1y, R1), nSlope(uGrassN, u2, g2x, g2y, R2), wm);
      }
      alb = mix(alb, gc, g); S = mix(S, gS, g); rough = mix(rough, 0.96, g);
    }
    alb *= mix(1.0, 0.8, e);   // 邊緣踩實帶：較暗、較平滑
    S = mix(S, rel.xy + (S - rel.xy) * 0.6, e);
    rough = mix(rough, 0.85, e);
    // 道路：淺色壓實土，較平滑；兩道較暗的車轍（凹槽）、中間牲口踩出的蹄印
    vec2 hS;
    float hoof = hoofPrints(xz, 0.6, 0.35, fw, hS) * (1.0 - smoothstep(0.3, 0.6, abs(rut)));
    vec3 rc = C_ROAD * mix(0.9, 1.08, fine) * mix(vec3(1.0), det, 0.6) * (1.0 - 0.3 * rut) * (1.0 - 0.3 * hoof);
    alb = mix(alb, rc, road);
    S = mix(S, rel.xy * 0.7 + (S - rel.xy) * 0.3 + rutS + hS, road);
    rough = mix(rough, 0.82, road);
  } else {
    ivec2 cc = cellAt(vec3(xz.x, 0.0, xz.y));
    if (inTrunk(cc)) {
      // 總線主幹（每線 12 m）：騎兵沿每線中線兩側 3 m 各跑一列，翻起兩道暗色的鬆土（蹄道），蹄道之間是踩實的淺色土
      bool ns = inRect(cc, uTrunkA);
      ivec4 tr = ns ? uTrunkA : uTrunkB;
      float across = ns ? xz.x - (-uHalf + float(tr.x) * uSp) : (uHalf - float(tr.y) * uSp) - xz.y;
      float along = ns ? xz.y : xz.x;
      float lu = mod(across, 10.0 * uSp) - 5.0 * uSp;                       // 到該線中線的橫向距離（m）
      // 蹄道的位置隨騎兵的抖動左右擺動、深淺沿途斷續（~40 m），邊緣柔和：空拍看是幾道不規則的暗帶，不是畫上去的線
      vec4 nt = N(vec2(along * 0.025, across * 0.04) / 8.0 + 0.3);
      float tk = 1.0 - smoothstep(0.3, 2.2, abs(abs(lu) - 3.0 + 1.6 * (nt.r - 0.5)));
      tk *= mix(0.45, 1.0, smoothstep(0.3, 0.7, nt.b));
      tk = mix(tk, 0.3, smoothstep(1.5, 6.0, fw));                          // 蹄道比像素窄時取平均
      float streak = N((ns ? xz : xz.yx) * vec2(2.5, 0.12) / 8.0).g;        // 沿主幹方向翻起的土痕
      vec3 packed = mix(C_TAN, C_LOESS, 0.55) * mix(0.95, 1.05, streak), churn = C_TAN * 0.8 * mix(0.85, 1.1, streak);
      vec3 md = vec3(1.0);
      vec2 mS = rel.xy;
      if (near) {
        vec2 um = b / 1.3, gmx = bx / 1.3, gmy = by / 1.3;
        md = detailR(uMudD, um, gmx, gmy);
        mS += 1.4 * nSlope(uMudN, um, gmx, gmy, I);
      }
      vec2 hS;
      float dent = hoofPrints(xz, 0.45, 0.6, fw, hS) * tk;
      alb = mix(packed * mix(vec3(1.0), det, 0.7), churn * md, tk) * mix(0.9, 1.06, mid) * (1.0 - 0.4 * dent);
      S = mix(rel.xy + (S - rel.xy) * 0.5, mS, tk) + hS * tk;
      rough = mix(0.86, 0.97, tk);
    } else if (occupied(cc)) {
      // 士兵站的格子：被踩實的土，揚起的浮土較淺、表面較平
      alb *= 1.04;
      S = rel.xy + (S - rel.xy) * 0.5;
      rough = 0.88;
    } else {
      // 通道：人走出來的路，較淺、較平滑
      alb *= 1.08;
      S = rel.xy + (S - rel.xy) * 0.45;
      rough = 0.85;
    }
  }
  nW = normalize(vec3(-S.x, 1.0, -S.y));
}
`;

// ---------------------------------------------------------------- 遠景：格子 DDA
const TRACE = /* glsl */ `
uniform vec3 uSunW;                // 指向太陽
uniform float uPixAng;             // 每像素張角（rad）：距離 t 處的像素足跡 = t·uPixAng
uniform float uLod;                // 剖析用：< 0 依距離自動；0..1 強制幾何／體積的比例
uniform vec3 uArmour;              // 漆甲帶（0.8~1.43 m）側面的平均色，不含戰袍的部分（見 createArmy 的 uArmour）
const float ARMOUR_TUNIC = 0.258;  // 漆甲帶側面看得到戰袍（甲片間、袖子）的比例
uniform vec3 uPal[8];              // 遠景代理用色（戰袍見 uTunics、旗色見 cellLook）：腿、漆甲、腰帶、頸（代理不用）、臉、頭髮、白旗、黑旗
uniform vec4 uFlagLo, uFlagHi;     // 旗面（前移 z, 下緣 y, 上緣 y, 寬）放下／舉起
uniform vec4 uFlagLoB, uFlagHiB;   // 顯示陣列的大旗
uniform vec4 uFlagBand;            // 所有旗面代理（任何舉起程度）的範圍：下緣 y 最小值、上緣 y 最大值、前移 z 的最小、最大值
const float TOP = ${TOP.toFixed(2)};
// 幾何 → 體積模式的比例（0 = 逐人求交、1 = 均勻介質）。兩個條件取大者：
//   士兵在畫面上不到 ~3 px 寬（q = 像素足跡 / 格距 > 0.1~0.3）；
//   或前後兩排在畫面上相距不到 ~1.5 px（俯角小時行列擠在一起，觀陣台視角 100~400 m 的摩爾紋即此），且不是近處
// 只看 q 的話，門檻低到能消除摩爾紋時（0.05），低解析度下 30 m 處的士兵就已經糊掉（實測）
float lodMix(float t, float rdy) {
  if (uLod >= 0.0) return uLod;
  float fp = uPixAng * max(t, 0.05), q = fp / uSp;
  return max(smoothstep(0.1, 0.3, q), smoothstep(2.0, 0.8, uSp * abs(rdy) / fp) * smoothstep(0.02, 0.05, q));
}

// 身體依高度分段上色（與網格的部位對應）：腿、戰袍、甲裙、腰帶、胸甲；文士是布袍與腰帶。
// 圓柱頂（y 1.43~1.45 與頂面）是肩膀：士兵是漆甲、文士是布袍。頸（半徑 ~6 cm）不在代理圓柱內，不用膚色：
// 舊版頂面用頸的膚色（反照率 0.5），掠射角看遠方時被照亮的頂面佔畫面大半，整片方陣變成粉白
vec3 torsoAlbedo(ivec2 c, float y, Look L) {
  if (y < 0.5) return uPal[0];
  bool belt = y > 0.99 && y <= 1.04;
  if (L.kind == 2) return belt ? C_CORD : (y < 0.8 ? robeColor(c) : robeColor(c) * 0.85 + SCRIBE_EXTRA);
  if (y < 0.8) return uTunics[tunicIdx(c, L.type)];
  if (belt) return uPal[2];
  return y > 1.43 ? uPal[1] : uArmour + ARMOUR_TUNIC * uTunics[tunicIdx(c, L.type)];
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
vec3 torsoVolColor(vec3 ro, vec3 rd, float rho, float fT, Look L) {   // rho：volPrep 的 gRhoB
  // 色帶邊界 0.8、0.5 m 與出口的 E；腰帶（0.99~1.04 m，權重約 3%）併入漆甲，省兩次 exp（每個命中格都要算）
  bool dn = rd.y < 0.0;
  float ye = dn ? min(ro.y, 1.45) : max(ro.y, 0.05), sg = dn ? 1.0 : -1.0;
  vec3 E = exp(-rho * length(rd.xz) / max(abs(rd.y), 1e-4) * max(sg * (ye - vec3(0.8, 0.5, dn ? 0.05 : 1.45)), 0.0));
  float w = (1.0 - fT) / max(1.0 - E.z, 1e-6);
  float legs = (dn ? E.y - E.z : 1.0 - E.y) * w, tun = abs(E.x - E.y) * w, lac = 1.0 - legs - tun;   // 漆甲含頂面與腰帶
  if (L.kind == 2) return legs * uPal[0] + (tun + 0.85 * lac) * ROBE_MEAN + lac * SCRIBE_EXTRA;
  vec3 tm = uTunicMean[L.type];
  return legs * uPal[0] + tun * tm + fT * uPal[1] + (lac - fT) * (uArmour + ARMOUR_TUNIC * tm);
}
// 第 s 面旗（0 左、1 右）的代理矩形：F =（前移 z, 下緣 y, 上緣 y, 寬），x0 = 左緣的世界 x；沒有這面旗時回傳 false。
// 大旗的代理置中在格內（網格的大旗跨到東鄰格、與東鄰的大旗相接成一整面；代理不可跨格，DDA 一次只看一格）
bool flagProxy(Look L, int s, vec3 C, float sc, out vec4 F, out float x0) {   // sc：personScale（大旗不縮放）
  F = vec4(0.0); x0 = 0.0;
  if (L.kind == 2 || (L.kind == 1 && s == 1)) return false;
  float r = s == 0 ? L.fl.x : L.fl.y;
  if (L.kind == 1) { F = mix(uFlagLoB, uFlagHiB, r); x0 = C.x - 0.5 * F.w; }
  else { F = mix(uFlagLo, uFlagHi, r); F.xyz *= sc; x0 = C.x + (s == 0 ? 0.0 : -0.55); }
  return true;
}

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
struct Prim { float t; float a; vec3 c; vec3 n; float r; };
const Prim NONE = Prim(0.0, 0.0, vec3(0.0), vec3(0.0, 1.0, 0.0), 1.0);

// 射線段 [tLo, tHi] 落在高度帶 [y0, y1] 內的長度與中點（t 單位）
vec2 bandSpan(vec3 ro, vec3 rd, float tLo, float tHi, float y0, float y1) {
  float a = tLo, b = tHi;
  if (abs(rd.y) < 1e-6) { if (ro.y < y0 || ro.y > y1) return vec2(0.0, tLo); }
  else { float ta = (y0 - ro.y) / rd.y, tb = (y1 - ro.y) / rd.y; a = max(min(ta, tb), tLo); b = min(max(ta, tb), tHi); }
  return b > a ? vec2(b - a, 0.5 * (a + b)) : vec2(0.0, tLo);
}
// 體積模式的等效法線：一個像素裡是許多朝向各異的表面，只能用一條法線打光。直接平均法線再算 max(n·L, 0) 會錯：
// 逆光時側面法線背向太陽，與頂面（受光）平均後連頂面的日照也一起歸零（舊版側逆光比幾何模式暗 50~60%）。
// 改為指定目標：n·L = lam（這群表面依投影面積加權的平均 Lambert 項，解析求得），方向則盡量靠近這群表面的平均朝向 b
// （環境光與鏡面反射用）：n 取在 L 與 b 所張的平面上、與 L 夾角 acos(lam)
vec3 lambertNormal(vec3 b, float lam) {
  vec3 L = uSunW;
  vec3 p = b - dot(b, L) * L;
  float lp = length(p);
  p = lp > 1e-4 ? p / lp : normalize(cross(L, vec3(0.0, 1.0, 0.0)));
  lam = clamp(lam, 0.0, 1.0);
  return L * lam + p * sqrt(1.0 - lam * lam);
}
// 格陣對齊：視線幾乎順著行、列或對角線時，落在兩條格線之間空隙的視線一路碰不到人（幾何模式在 0°、45°、90° 從空隙間
// 看得到地面），隨機介質高估覆蓋率（舊版在這些方位比幾何模式暗 20~30%）。視線穿過高度帶 [y0, y1] 的水平路徑 lh 內橫移
// lh·|sin δ|（δ：與格線的夾角），穿透率 ≈ 1 − (2R + lh·|sin δ|) / D（D：格線間距，行列 S、對角 S/√2）。
// 回傳四組格線（沿 x 的行、沿 z 的列、兩條對角線）中最大的穿透率，k 為是哪一組
const vec4 LAT_D = vec4(1.0, 1.0, 0.70710678, 0.70710678);   // 格線間距 / S
vec4 latticeSin(vec2 h) { return vec4(abs(h.y), abs(h.x), abs(h.x - h.y) * 0.70710678, abs(h.x + h.y) * 0.70710678); }
float latticeGap(vec3 rd, float y0, float y1, float R, out float lh, out int k) {
  float lxz = length(rd.xz);
  lh = min((y1 - y0) * lxz / max(abs(rd.y), 1e-4), 1e4);
  vec4 g = 1.0 - (2.0 * R + lh * latticeSin(rd.xz / max(lxz, 1e-6))) / (uSp * LAT_D);
  k = 0;
  float best = g.x;
  if (g.y > best) { best = g.y; k = 1; }
  if (g.z > best) { best = g.z; k = 2; }
  if (g.w > best) { best = g.w; k = 3; }
  return max(best, 0.0);
}
// 從格線空隙中高度 y0 的點（地面 y0 = 0）朝太陽的穿透率（第 k 組格線）：太陽射線在升到身體頂端（1.45 m）前橫移 P = ls·|sin δs|；
// 起點均勻分布在空隙內（寬 D − 2R），橫移不到下一條格線的比例 q0 完全受光，其餘每穿過一條格線被擋的機率
// p =（2R + 2R / tan δs）/ 格線上的士兵間距。逆光時太陽與視線同在空隙方向附近，影子正好躺在空隙裡（幾何模式幾乎全暗）
float gapShadow(int k, float y0) {
  vec3 L = uSunW;
  float lxz = length(L.xz);
  if (lxz < 1e-4) return 1.0;
  float sd = latticeSin(L.xz / lxz)[k], D = uSp * LAT_D[k], along = uSp / LAT_D[k];
  float P = max(1.45 - y0, 0.0) * lxz / max(L.y, 0.05) * sd, gap = D - 0.5;
  float q0 = clamp(1.0 - P / gap, 0.0, 1.0);
  float p = min(1.0, (0.5 + 0.5 * sqrt(1.0 - sd * sd) / max(sd, 1e-3)) / along);
  return q0 + (1.0 - q0) * pow(1.0 - p, max(1.0, P / D));
}
// 每條視線只算一次（armyTrace 開頭呼叫 volPrep）：體積模式中只與視線方向有關、與格子無關的量。
// 身體的等效密度 gRhoB（格陣對齊時取對齊穿透率與隨機介質 exp(−ρ·lh) 的較大者換算，各格覆蓋率相乘後整段即為此值；
// 頭的高度帶只有 0.23 m，對齊時空隙也只多 ~10% 穿透，維持隨機介質）、身體高度帶的可見度有多少來自格線空隙
// gGapShare、身體側面與頭的等效法線（見 volCyl）。
// 這些變數在 DDA 迴圈中一直佔著暫存器，只放迴圈內每格都要用的；其餘（格線組別、側面的平均受光）用到時再算
float gRhoB = 0.0, gGapShare = 0.0;
int gGapK = 0;   // 視線最對齊的格線組（latticeGap 的 k）：從空隙看進去的身體用它算朝太陽的陰影
vec3 gNSide = vec3(0.0, 1.0, 0.0), gNHead = vec3(0.0, 1.0, 0.0);
// 垂直圓柱被看到的半側（依投影面積加權）的平均 max(n·L, 0) = |L_xz| · (sin α + (π − α) cos α) / 4，
// α：視線反方向與太陽的水平夾角（順光 α = 0 時 π/4·|L_xz|、側光 90° 時 1/4、逆光 180° 時 0）。PI：three.js 已定義
float sideLambert(vec3 v) {
  float ls = length(uSunW.xz);
  float ca = ls > 1e-4 ? clamp(dot(v.xz, uSunW.xz / ls), -1.0, 1.0) : 0.0;
  return ls * (sqrt(1.0 - ca * ca) + (PI - acos(ca)) * ca) / 4.0;
}
void volPrep(vec3 rd) {
  float lh, g, rnd;
  int k;
  gRhoB = 0.5 / (uSp * uSp);                      // 2R / S²，R = 0.25
  g = latticeGap(rd, 0.05, 1.45, 0.25, lh, k);
  rnd = exp(-gRhoB * lh);
  gGapShare = g > rnd ? 1.0 - rnd / g : 0.0;
  if (g > rnd) gRhoB = -log(g) / lh;
  gGapK = k;
  vec3 v = -vec3(rd.x, 0.0, rd.z) / max(length(rd.xz), 1e-6);
  // 從格線空隙看進去的部分（gGapShare）：視線在空隙中緩慢橫移，掠射打到格線上士兵朝空隙的側面，法線垂直於格線、
  // 左右各半（一側朝太陽、一側背光），平均 Lambert = |L_xz|·|sin δs| / 2（δs：太陽與格線的水平夾角）。
  // 只用朝鏡頭的半圓柱（sideLambert）時，黃昏 10° 順著行列看（phi 0°）體積模式的日照多 57%（test_hc_render lod）
  float ls = length(uSunW.xz);
  float lamGap = ls > 1e-4 ? 0.5 * ls * latticeSin(uSunW.xz / ls)[k] : 0.0;
  gNSide = lambertNormal(v, mix(sideLambert(v), lamGap, gGapShare));
  // 球（頭；看到的半球依投影面積加權）的平均 max(n·L, 0) = 2 / (3π) · (sin ψ + (π − ψ) cos ψ)，ψ：視線反方向與太陽的夾角
  float cp = clamp(dot(-rd, uSunW), -1.0, 1.0);
  gNHead = lambertNormal(-rd, 2.0 / (3.0 * PI) * (sqrt(1.0 - cp * cp) + (PI - acos(cp)) * cp));
}
// 體積模式（遠處，一個像素涵蓋好幾名士兵）：把人群當成均勻介質，覆蓋率 = 1 − exp(−密度 × 路徑)。
// 垂直圓柱（半徑 R）在間距 S 的格陣中，每公尺水平路徑的期望命中數 = 2R / S²（rho：volPrep 的等效密度）；
// 向下穿過頂面時再加面積比 πR² / S²。sphere：這一段在幾何模式是球（頭），打光依球的平均受光；否則是圓柱側面＋頂面
// （頂面 n·L = L.y，與側面依投影面積比 fT 混合）。回傳的 r 暫存 fT（呼叫端隨後以自己的粗糙度覆寫）
Prim volCyl(vec3 ro, vec3 rd, float tLo, float tHi, float y0, float y1, float R, float rho, bool sphere) {
  vec2 sp = bandSpan(ro, rd, tLo, tHi, y0, y1);
  float aS = 1.0 - exp(-sp.x * length(rd.xz) * rho);
  float tTop = rd.y < 0.0 ? (y1 - ro.y) / rd.y : -1.0;
  float aT = (tTop >= tLo && tTop < tHi) ? 3.14159 * R * R / (uSp * uSp) : 0.0;
  float a = 1.0 - (1.0 - aS) * (1.0 - aT);
  if (a < 0.003) return NONE;
  float fT = aT / max(aS + aT, 1e-6);
  vec3 n = gNSide;
  if (sphere) n = gNHead;
  else if (fT > 0.0) {   // 每條視線只有穿過頂面高度的那一格
    vec3 v = -vec3(rd.x, 0.0, rd.z) / max(length(rd.xz), 1e-6);
    n = lambertNormal(normalize(mix(v, vec3(0.0, 1.0, 0.0), fT)), mix(dot(gNSide, uSunW), max(uSunW.y, 0.0), fT));
  }
  return Prim(mix(sp.y, tTop, fT), a, vec3(0.0), n, fT);
}
Prim mixPrim(Prim g, Prim v, float m) {
  float wg = g.a * (1.0 - m), wv = v.a * m, w = wg + wv;
  if (w < 0.003) return NONE;
  return Prim((wg * g.t + wv * v.t) / w, w, (wg * g.c + wv * v.c) / w, normalize(wg * g.n + wv * v.n), (wg * g.r + wv * v.r) / w);
}

float sunShadowVol(float y0, float flags);
// 體積模式第 c 格的舉旗程度（旗帶陰影的權重），與 cellPattern 同一套時間：啟動波由中央以 400 m/s 擴散、
// 舉旗 0.6 s、停止後 0.8 s 放下（反應時間取平均 0.125 s）；警報只作用於顯示陣列（閃動約半數時間舉起）；
// 磁碟、備用擴展槽不舉旗；電路區（uZoneRect）的旗子隨時可能舉起，取 1。
// 原本一律當作舉起：黃昏 10° 時旗帶的影子 τ ≈ 1.8，待命的遠景比逐人幾何暗 16~25%（test_hc_render lod）
float volFlagsCell(ivec2 c, int type) {
  if (inRect(c, uZoneRect)) return 1.0;
  if (type == Z_DISPLAY && uTime >= uAlarm) return 0.5;
  if (uTime <= uStart || type == Z_DISK || type == Z_SPARE) return 0.0;
  float t = uTime - uStart - length((vec2(c) - float(uN) * 0.5) * uSp) / 400.0 - 0.125;
  float up = smoothstep(0.0, 0.6, t) * (1.0 - smoothstep(0.0, 0.8, uTime - uStop - 0.125));
  return type == Z_DISPLAY ? 0.5 * up : up;
}
float volFlagsAt(vec3 p) { ivec2 c = cellAt(p); return inRect(c, uZoneRect) ? 1.0 : volFlagsCell(c, zoneType(c)); }
// shadeCell 每格算一次（cellBase 已有部件類型），compPrim 直接讀：每個表面各查一次分區貼圖時遠景 DDA 多 ~1 ms
float gCellFlags = 0.0;
// 前到後合成一個表面；p.a ≤ 0.003 視為沒有
// SH：以各表面自己的高度累積體積陰影（遠處一個像素混了旗子與身體，共用深度點的陰影會讓 3 m 高的旗子也被壓暗）。
// x = Σ w·Lambert·陰影、y = Σ w·Lambert（Lambert = max(n·L, 0)，見 armyTrace 結尾）
void compPrim(Prim p, vec3 ro, vec3 rd, inout float T, inout vec3 A, inout vec3 N, inout float R, inout float AO,
              inout vec2 SH, inout float tDepth) {
  if (p.a <= 0.003) return;
  float w = T * p.a;
  float y = ro.y + rd.y * p.t;
  A += w * p.c; N += w * p.n; R += w * p.r;
  AO += w * mix(0.45, 1.0, smoothstep(0.0, 2.2, y));   // 人群裡越低越暗（與網格士兵相同）
  float lam = max(dot(p.n, uSunW), 0.0);
  // 從格線空隙看進去的部分（gGapShare）是空隙兩側的身體，朝太陽的路徑橫越整排士兵（gapShadow），不是隨機介質
  float sv = sunShadowVol(y, gCellFlags);
  if (gGapShare > 0.0) sv = mix(sv, min(sv, gapShadow(gGapK, y)), gGapShare);
  SH += w * lam * vec2(sv, 1.0);
  T *= 1.0 - p.a;
  if (tDepth < 0.0 && T < 0.5) tDepth = p.t;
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
const float MOSAIC = 4.0;   // 圖樣塊的邊長（格）：位元旗以 2×2~12×2 人一組（見 cellPattern），取約略的中間值
float flagMeanK(float tLo, vec3 rd) {   // 呼叫端已確認 L.kind == 0
  // 像素足跡（圖樣塊數）：橫向 fp、沿視線的深度方向 fp / |rd.y|；N = max(fp, 1)·max(fp / |rd.y|, 1)，|rd.y| ≤ 1 所以
  // fp ≤ |rd.y| 時 N = 1。每格都要算（DDA 的成本約與每格運算數成正比），寫成迴圈不變量外提後只剩一次 inversesqrt
  float fp = tLo * (uPixAng / (uSp * MOSAIC)), ay = abs(rd.y);
  if (fp <= ay) return 0.0;
  return 1.0 - sqrt(ay) * inversesqrt(max(fp, 1.0) * fp);
}
// 第 s 面旗（0 左、1 右）：垂直矩形（法線 ±Z），左旗在 x 0..w、右旗在 x −0.55..−0.55+w（大旗見 flagProxy）；
// 寬度與高度依舉起程度內插
Prim flagPrim(Look L, int s, vec3 C, float sc, vec3 ro, vec3 rd, float tLo, float tHi, float m) {
  float r = s == 0 ? L.fl.x : L.fl.y;
  vec4 F; float x0;
  if (!flagProxy(L, s, C, sc, F, x0) || r < 0.02 || abs(rd.z) < 1e-5) return NONE;
  vec3 nn = vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0);
  Prim g = NONE;
  if (m < 0.999) {
    float tf = (C.z + F.x - ro.z) / rd.z;
    vec3 P = ro + rd * tf;
    float fw = uPixAng * max(tf, 0.05);
    float a = smoothstep(-fw, fw, P.x - x0) * smoothstep(-fw, fw, x0 + F.w - P.x)
            * smoothstep(-fw, fw, P.y - F.y) * smoothstep(-fw, fw, F.z - P.y);
    if (a > 0.003 && tf > 0.0) g = Prim(tf, a, vec3(0.0), nn, 0.9);
  }
  Prim v = NONE;
  if (m > 0.001) {
    // 旗面朝 ±Z：每公尺水平路徑穿過 |dz| / (S·|dxz|) 個旗面，每次命中機率 w / S
    vec2 sp = bandSpan(ro, rd, tLo, tHi, F.y, F.z);
    float a = 1.0 - exp(-sp.x * abs(rd.z) * F.w / (uSp * uSp));
    if (a > 0.003) v = Prim(sp.y, a, vec3(0.0), nn, 0.9);
  }
  Prim p = mixPrim(g, v, m);
  p.c = s == 0 ? L.c0 : L.c1;
  return p;
}
// 純體積模式（m ≥ 0.999）的旗面：兩面旗在體積模式沒有 x 的差別（只看高度帶），合成一個表面（密度相加）與分開前後合成的
// 覆蓋率相同，只算一次 bandSpan。旗面高度帶取舉得較高的一面 rm（只舉一面時與 flagPrim 相同；兩面都舉而高度不同時是近似：
// 純體積模式一人不到 ~3 px，兩面的高度差看不出來）。密度 = 兩面旗依各自舉起程度的寬度 W 相加（同 flagPrim 的總寬，換旗時
// 連續變化）；舉起程度 0.02 以下（flagPrim 視為放下）的寬度線性降到 0，不在 0.02 處跳變（曾以 step(0.02, 舉起程度) 計
// 兩面的權重：另一面旗一離開 0.02 密度就翻倍、顏色跳成兩色平均，運作中的部件在 m = 0.999 交界亮 1~3%）。
// 顏色依 W 加權，再依預過濾比例 k（flagMeanK）混向期望值（左右各半、內存取六色平均）；密度是逐格的值，不隨 k 改變
Prim flagPairVol(Look L, ivec2 c, vec3 ro, vec3 rd, float tLo, float tHi) {
  if (L.kind == 2) return NONE;   // 文士不持旗（同 flagProxy）
  bool big = L.kind == 1;          // 顯示陣列只有左手的大旗
  float rm = big ? L.fl.x : max(L.fl.x, L.fl.y);
  if (rm <= 0.0 || abs(rd.z) < 1e-5) return NONE;
  float k = big ? 0.0 : flagMeanK(tLo, rd);   // 只在有舉旗的格子算（待命時多數格的旗是放下的）
  vec4 F = big ? mix(uFlagLoB, uFlagHiB, L.fl.x) : mix(uFlagLo, uFlagHi, rm);
  vec2 sp = bandSpan(ro, rd, tLo, tHi, F.y, F.z);
  vec2 W = (big ? vec2(F.w, 0.0) : mix(vec2(uFlagLo.w), vec2(uFlagHi.w), L.fl)) * min(L.fl * 50.0, 1.0);
  float d = W.x + W.y;
  float a = 1.0 - exp(-sp.x * abs(rd.z) * d / (uSp * uSp));
  if (a <= 0.003) return NONE;
  vec3 m0 = L.c0, m1 = L.c1;
  if (L.type == Z_RAM) { m0 = (uWhite + C_RED + C_YELLOW) / 3.0; m1 = (uBlack + C_BLUE + C_GREEN) / 3.0; }
  return Prim(sp.y, a, mix((W.x * L.c0 + W.y * L.c1) / d, 0.5 * (m0 + m1), k), vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0), 0.9);
}
// 旗面碰得到嗎（還不知道舉起程度 r）？碰不到的話旗子不影響結果，不必算 cellPattern（它佔每格成本的大半）。
// 體積模式：視線在本格 [tLo, tHi] 的高度範圍與所有旗面代理的高度帶重疊（bandSpan 才會 > 0）
bool flagsVol(vec3 ro, vec3 rd, float tLo, float tHi) {
  float ya = ro.y + rd.y * tLo, yb = ro.y + rd.y * tHi;
  return max(ya, yb) > uFlagBand.x && min(ya, yb) < uFlagBand.y;
}
// 幾何模式的粗篩（不需格心的抖動與種類）：視線與旗面平面（前移 z 的範圍，放寬 ±3 cm 抖動）交點的高度與高度帶重疊
bool flagsGeoCoarse(ivec2 c, vec3 ro, vec3 rd) {
  float cz = uHalf - (float(c.y) + 0.5) * uSp;
  float ta = (cz + uFlagBand.z - 0.03 - ro.z) / rd.z, tb = (cz + uFlagBand.w + 0.03 - ro.z) / rd.z;
  float fw = uPixAng * max(max(ta, tb), 0.05);
  float ya = ro.y + rd.y * ta, yb = ro.y + rd.y * tb;
  return max(ta, tb) > 0.0 && max(ya, yb) > uFlagBand.x - fw && min(ya, yb) < uFlagBand.y + fw;
}
// 線性函數 d(r)（d(0) = d0、d(1) = d1）> 0 的 r 區間 ∩ [0, 1]；空集合時 x > y
vec2 posRange(float d0, float d1) {
  if (d0 > 0.0 && d1 > 0.0) return vec2(0.0, 1.0);
  if (d0 <= 0.0 && d1 <= 0.0) return vec2(1.0, 0.0);
  float rz = d0 / (d0 - d1);
  return d0 > 0.0 ? vec2(0.0, rz) : vec2(rz, 1.0);
}
// 精篩：代理的前移 z、下緣、上緣都隨 r 由 lo 線性變到 hi（旗面在 z–y 平面上掃過一個平行四邊形，比整條高度帶窄得多），
// 故射線與旗面平面交點的高度減去下緣、上緣減去交點高度都是 r 的線性函數：有某個 r 讓兩者都大於 −e 才碰得到。
// 另外交點要在格心 ±0.55 m（左右旗、大旗的 x 範圍）內。e：軟邊（soft 時取像素足跡）加 1 cm 的浮點餘裕。需 |rd.z| ≥ 1e-5
bool flagsGeo(vec4 lo, vec4 hi, vec3 C, vec3 ro, vec3 rd, bool soft) {
  float t0 = (C.z + lo.x - ro.z) / rd.z, t1 = (C.z + hi.x - ro.z) / rd.z;
  if (max(t0, t1) <= 0.0) return false;
  float e = (soft ? uPixAng * max(max(t0, t1), 0.05) : 0.0) + 0.01;
  vec3 P0 = ro + rd * t0, P1 = ro + rd * t1;
  if (max(P0.x, P1.x) < C.x - 0.56 - e || min(P0.x, P1.x) > C.x + 0.56 + e) return false;
  vec2 a = posRange(P0.y - lo.y + e, P1.y - hi.y + e), b = posRange(lo.z - P0.y + e, hi.z - P1.y + e);
  return max(a.x, b.x) <= min(a.y, b.y) + 1e-3;
}

// 一格內的代理士兵（身體、頭、兩面旗）：近處以幾何求交（軟邊），遠處依 lodMix 漸變成體積模式，
// 避免格陣在畫面上產生摩爾紋。四個表面放在具名變數（動態索引的區域陣列會被放進區域記憶體），依 t 排序後前到後合成
void shadeCell(ivec2 c, vec3 ro, vec3 rd, float tLo, float tHi, inout float T, inout vec3 A, inout vec3 N,
               inout float R, inout float AO, inout vec2 SH, inout float tDepth) {
  // 先判斷各表面碰不碰得到，都碰不到就整格跳過（掠射角時視線在頭頂以上要走好幾十格）：
  // 視線在本格（前後各放寬 0.3 m，與身體交點的 t 範圍檢查相同）的最低高度，高於身體、頭頂加上軟邊 fw 就碰不到。
  // 軟邊大到交點可能落在格外時（只在以 uLod 強制幾何模式時）不剔除
  float yLo = min(ro.y + rd.y * (tLo - 0.3), ro.y + rd.y * (tHi + 0.3));
  float fwHi = uPixAng * max(tHi + 0.3, 0.05) + 0.01;
  bool wide = fwHi > 0.4;
  float m = lodMix(tLo, rd.y);
  bool body = wide || yLo < 1.45 * (1.0 + H_VAR) + fwHi, head = wide || yLo < 1.735 * (1.0 + H_VAR) + fwHi;
  // 待命時旗子全部放下（電路區除外，見 cellPattern）
  bool flagsOn = (uTime > uStart || uTime >= uAlarm || inRect(c, uZoneRect)) && abs(rd.z) >= 1e-5;
  bool fv = flagsOn && m > 0.001 && flagsVol(ro, rd, tLo, tHi);
  bool fg = flagsOn && m < 0.999 && flagsGeoCoarse(c, ro, rd);
  if (!body && !head && !fv && !fg) return;
  // 格心（含抖動的兩次雜湊）只有幾何模式用得到（體積模式的身體、頭、旗面只看高度帶）；純體積模式不算，抵銷
  // 體積模式取色（torsoVolColor）與旗面預過濾（flagMeanK）每格多出的運算
  vec3 C = m < 0.999 ? cellCenter(c) : vec3(0.0);
  Look L = cellBase(c);
  float sc = m < 0.999 && L.kind != 1 ? personScale(c) : 1.0;   // 身高（同近景網格）；體積模式取平均 1
  gCellFlags = m > 0.001 ? volFlagsCell(c, L.type) : 0.0;
  // 硬碟文士沒有旗子；顯示陣列只有一面大旗
  fg = fg && (L.kind == 1 ? flagsGeo(uFlagLoB, uFlagHiB, C, ro, rd, true) : flagsGeo(uFlagLo * vec4(vec3(sc), 1.0), uFlagHi * vec4(vec3(sc), 1.0), C, ro, rd, true));
  if ((fv || fg) && L.kind != 2) cellPattern(c, L);
  // 身體：垂直圓柱 r 0.25、y 0.05..1.45（側面＋頂面）
  Prim pb = NONE;
  if (body) {
    Prim g = NONE;
    if (m < 0.999) {
      vec2 o2 = ro.xz - C.xz, d2 = rd.xz;
      float dd = max(dot(d2, d2), 1e-10);
      float tca = -dot(o2, d2) / dd;
      float dmin = length(o2 + d2 * tca);
      float Rb = 0.25 * sc, yT = 1.45 * sc;
      float tt = dmin < Rb ? tca - sqrt(Rb * Rb - dmin * dmin) / sqrt(dd) : tca;
      float y = ro.y + rd.y * tt;
      float fw = uPixAng * max(tt, 0.05);
      float a = smoothstep(Rb + fw, Rb - fw, dmin) * smoothstep(-fw, fw, y - 0.05) * smoothstep(-fw, fw, yT - y);
      vec2 q = o2 + d2 * tt;
      vec3 nn = vec3(q.x, 0.0, q.y) / max(length(q), 1e-4);
      if (rd.y < 0.0) {
        float tc = (yT - ro.y) / rd.y;
        float fwc = uPixAng * max(tc, 0.05);
        float ac = smoothstep(Rb + fwc, Rb - fwc, length(o2 + d2 * tc));
        if (ac > a) { a = ac; tt = tc; nn = vec3(0, 1, 0); }
      }
      if (a > 0.003 && tt > tLo - 0.3 && tt < tHi + 0.3) g = Prim(tt, a, vec3(0.0), nn, 0.0);
    }
    Prim v = NONE;
    float fT = -1.0;   // 體積模式的頂面比例（volCyl 暫存在 r）；−1 = 沒有體積模式的表面
    if (m > 0.001) {
      v = volCyl(ro, rd, tLo, tHi, 0.05, 1.45, 0.25, gRhoB, false);
      if (v.a > 0.003) fT = v.r;
    }
    pb = mixPrim(g, v, m);
    if (pb.a > 0.003) {
      float y = clamp((ro.y + rd.y * pb.t) / sc, 0.0, 1.44);
      // 幾何模式取交點的顏色，體積模式見 torsoVolColor，過渡區依 m 混合
      if (m >= 0.999 && fT >= 0.0) pb.c = torsoVolColor(ro, rd, gRhoB, fT, L);   // 純體積模式不算逐人的雜湊（tunicIdx）
      else {
        pb.c = torsoAlbedo(c, y, L);
        if (fT >= 0.0) pb.c = mix(pb.c, torsoVolColor(ro, rd, gRhoB, fT, L), m);
      }
      // 體積模式的粗糙度趨近 1：一個像素裡是許多朝向各異的圓柱，只用一條等效法線算鏡面反射的話，漆甲（0.4）的高光會
      // 攤成整片（實測遠方方陣因此亮了近一倍、偏粉白）；法線分散等效於更粗糙的表面（Toksvig）
      pb.r = mix((y > 0.8 && L.kind != 2) ? 0.4 : 0.85, 1.0, m);
    }
  }
  // 頭：球 r 0.115、中心 1.62 m；朝北（背面）與頂部是頭髮
  Prim ph = NONE;
  if (head) {
    Prim g = NONE;
    if (m < 0.999) {
      vec3 oc = ro - C - vec3(0.0, 1.62 * sc, 0.0);
      float tca = -dot(oc, rd);
      float d = length(oc + rd * tca);
      float Rh = 0.115 * sc;
      float fw = uPixAng * max(tca, 0.05);
      float a = smoothstep(Rh + fw, Rh - fw, d);
      if (a > 0.003) {
        float tt = d < Rh ? tca - sqrt(Rh * Rh - d * d) : tca;
        // 軟邊外環（d ≥ Rh）的交點在輪廓上，oc + rd·tt 與視線垂直：從背後看時 n.z ≈ 0，整圈會被判成臉而在後腦外圍
        // 畫出一圈膚色。改取輪廓內側、朝鏡頭傾斜 ~17° 的法線（與相鄰的可見球面同側），顏色與受光都與內側連續
        vec3 nn = d < Rh ? normalize(oc + rd * tt) : normalize(normalize(oc + rd * tt) * 0.954 - rd * 0.3);
        g = Prim(tt, a, (nn.y > 0.35 || nn.z < -0.1) ? uPal[5] : uPal[4], nn, 0.55);
      }
    }
    Prim v = NONE;
    if (m > 0.001) {
      v = volCyl(ro, rd, tLo, tHi, 1.505, 1.735, 0.115, 0.23 / (uSp * uSp), true);
      // 與幾何模式相同的規則：球面法線 n.y > 0.35（y > 1.66 m）是頭髮，以下面向視線的一側是臉（從南邊看是臉、從北邊看
      // 是後腦，側看各半）。視線在本格穿過頭部高度帶的那一段有多少在 1.66 m 以上，就有多少比例打到頭頂的頭髮：
      // 掠射角時視線先擦過前排的頭頂，看到的多是頭髮。舊版固定 30% 頭髮，遠方方陣的臉多了 2.5 倍（實測），整片偏粉白
      vec2 hs = bandSpan(ro, rd, tLo, tHi, 1.505, 1.735);
      float hy0 = ro.y + rd.y * (hs.y - 0.5 * hs.x), hy1 = ro.y + rd.y * (hs.y + 0.5 * hs.x);
      float top = clamp((max(hy0, hy1) - 1.66) / max(abs(hy1 - hy0), 1e-4), 0.0, 1.0);
      float back = clamp(0.5 + 0.45 * rd.z / max(length(rd.xz), 1e-6), 0.0, 1.0);   // 側面看到後腦的比例
      // 露出的臉比體積模型假設的隨機分布少：順著行、列或對角線看時後排的臉被正前方的頭擋住（係數 0.53），斜看時
      // 後排錯開、露出較多（0.62）。以 latticeGap 超出隨機介質的比例判斷對齊程度；兩個係數以 scripts/test_hc_render.mjs
      // lod 的臉部訊號校準（舊版固定 0.45：對齊時 vol / geo 0.8~0.9、15° 時 0.72）
      float faceK = mix(0.62, 0.53, gGapShare);
      float topN = v.r / length(vec2(1.0 - v.r, v.r));   // 頂面比例 fT（volCyl 暫存在 r）換成舊版混合法線的 n.y
      float hair = 1.0 - faceK * (1.0 - mix(mix(back, 1.0, top), 1.0, topN));
      v.c = mix(uPal[4], uPal[5], hair); v.r = 1.0;   // 同身體：體積模式的等效粗糙度
    }
    ph = mixPrim(g, v, m);
  }
  Prim p0 = NONE, p1 = NONE;
  // 純體積模式：兩面合成一個表面（flagPairVol）。只在兩面都舉時才分開算的話，同一個 warp 裡兩種路徑串行，實測多 ~1 ms
  if (m >= 0.999) { if (fv) p0 = flagPairVol(L, c, ro, rd, tLo, tHi); }
  else { p0 = flagPrim(L, 0, C, sc, ro, rd, tLo, tHi, m); p1 = flagPrim(L, 1, C, sc, ro, rd, tLo, tHi, m); }
  // 依 t 由近到遠合成：只排存在的表面（多數格子只有 1~2 個），各自的名次以純量比較求得（同 t 時維持身體、頭、
  // 左旗、右旗的順序，與穩定排序相同），再依名次逐一取出。以整個結構互換來排序（插入排序或排序網路）實測慢 3~4 ms
  bool eb = pb.a > 0.003, eh = ph.a > 0.003, e0 = p0.a > 0.003, e1 = p1.a > 0.003;
  float tb = eb ? pb.t : 1e30, th = eh ? ph.t : 1e30, t0 = e0 ? p0.t : 1e30, t1 = e1 ? p1.t : 1e30;
  int rb = int(th < tb) + int(t0 < tb) + int(t1 < tb);
  int rh = int(tb <= th) + int(t0 < th) + int(t1 < th);
  int r0 = int(tb <= t0) + int(th <= t0) + int(t1 < t0);
  int n = int(eb) + int(eh) + int(e0) + int(e1);
  for (int k = 0; k < n; k++) {
    Prim p = p1;   // GLSL 的結構不可用三元運算子
    if (rb == k) p = pb; else if (rh == k) p = ph; else if (r0 == k) p = p0;
    compPrim(p, ro, rd, T, A, N, R, AO, SH, tDepth);
  }
}

// 體積模式的陰影：從高度 y0 朝太陽穿過各高度帶的水平路徑 × 密度（旗子以該格舉旗程度估計）
float sunShadowVol(float y0, float flags) {
  vec3 L = uSunW;
  float lxz = length(L.xz), k = lxz / max(L.y, 0.05) / (uSp * uSp);
  float tau = max(1.45 - max(0.05, y0), 0.0) * k * 0.5
            + max(1.735 - max(1.505, y0), 0.0) * k * 0.23
            + flags * max(uFlagHi.z - max(uFlagHi.y, y0), 0.0) * k * (abs(L.z) / max(lxz, 1e-4)) * 0.55;
  return exp(-tau);
}

// 朝太陽的陰影：沿格子走最多 12 格，遇到身體、頭或舉起的旗子即在陰影中；射線高過最高的遮擋物即提早結束。
// 12 格涵蓋身體與頭（1.735 m 的頭在 10° 黃昏太陽下影長 ~10 m、斜向 ~12 格）；3.6 m 高的旗子影長 ~20 m（~24 格），
// 走滿 12 格仍在旗帶以下時，剩下的路段改用體積模式的旗帶穿透率（sunShadowVol，依該處的舉旗程度）：
// 旗影的近段清楚、遠段是平均的半影。逐格走滿 24 格時遠景 DDA 在 1080p 多 1.5~3 ms（result.md 效能一節）
float sunShadow(vec3 p) {
  vec3 rd = uSunW;
  ivec2 c = cellAt(p);
  vec2 dg = vec2(rd.x, -rd.z);
  ivec2 stp = ivec2(dg.x >= 0.0 ? 1 : -1, dg.y >= 0.0 ? 1 : -1);
  vec2 tDelta = uSp / max(abs(dg), vec2(1e-6));
  float bx = -uHalf + float(c.x + (stp.x > 0 ? 1 : 0)) * uSp;
  float bz = uHalf - float(c.y + (stp.y > 0 ? 1 : 0)) * uSp;
  vec2 tMax = vec2(abs(rd.x) > 1e-6 ? (bx - p.x) / rd.x : 1e30, abs(rd.z) > 1e-6 ? (bz - p.z) / rd.z : 1e30);
  // 待命時旗子全部放下（電路區除外，射線最多走 12 格）：射線高過頭頂後就碰不到任何東西
  bool flagsUp = uTime > uStart || uTime >= uAlarm || inRect(c, ivec4(uZoneRect.xy - 12, uZoneRect.zw + 24));
  float yCap = flagsUp ? uFlagBand.y : 1.735 * (1.0 + H_VAR);
  float tIn = 0.0;   // 射線進入目前這一格的 t
  for (int it = 0; it < 12; it++) {
    float tOut = min(tMax.x, tMax.y);
    // 身體、頭、旗面代理都在自己的格子內，擋到的話交點在 [tIn, tOut]：依射線在這一格的高度決定要檢查哪些
    // （cellPattern 佔每格成本的大半）
    float yIn = p.y + rd.y * tIn, yOut = p.y + rd.y * tOut;
    bool bodyHead = min(yIn, yOut) < 1.735 * (1.0 + H_VAR);
    bool flags = flagsUp && abs(rd.z) >= 1e-5 && max(yIn, yOut) > uFlagBand.x && min(yIn, yOut) < uFlagBand.y;
    if ((bodyHead || flags) && occupied(c)) {
      vec3 C = cellCenter(c);
      // 必須與 shadeCell 的身高相同：陰影代理比畫出來的人高時，頭頂與肩會落在自己的影子裡。顯示陣列（不縮放）只在
      // 最南兩列部件，其餘格子不必查分區貼圖
      float sc = (c.y < 2 * uPeriod && zoneType(c) == Z_DISPLAY) ? 1.0 : personScale(c);
      if (bodyHead) {
        vec2 o2 = p.xz - C.xz, d2 = rd.xz;
        float dd = max(dot(d2, d2), 1e-10);
        float tca = max(-dot(o2, d2) / dd, 0.0);
        if (length(o2 + d2 * tca) < 0.25 * sc && p.y + rd.y * tca < 1.45 * sc) return 0.0;
        vec3 oc = p - C - vec3(0.0, 1.62 * sc, 0.0);
        float th = max(-dot(oc, rd), 0.0);
        if (length(oc + rd * th) < 0.115 * sc) return 0.0;
      }
      if (flags) {
        Look L = cellBase(c);
        // 只有舉起 ≥ 0.3 的旗面擋光：其範圍是 r ∈ [0.3, 1] 的那一段（見 flagsGeo）。硬碟文士沒有旗子
        bool big = L.kind == 1;
        vec4 lo = big ? mix(uFlagLoB, uFlagHiB, 0.3) : mix(uFlagLo, uFlagHi, 0.3), hi = big ? uFlagHiB : uFlagHi;
        if (!big) { lo.xyz *= sc; hi.xyz *= sc; }
        if (L.kind != 2 && flagsGeo(lo, hi, C, p, rd, false)) {
          cellPattern(c, L);
          for (int s = 0; s < 2; s++) {
            float r = s == 0 ? L.fl.x : L.fl.y;
            vec4 F; float x0;
            if (!flagProxy(L, s, C, sc, F, x0) || r < 0.3) continue;
            float tf = (C.z + F.x - p.z) / rd.z;
            if (tf <= 0.0) continue;
            vec3 P = p + rd * tf;
            if (P.x > x0 && P.x < x0 + F.w && P.y > F.y && P.y < F.z) return 0.0;
          }
        }
      }
    }
    if (yOut > yCap) return 1.0;   // 之後的格子更高（太陽在地平線以上）
    tIn = tOut;
    if (tMax.x < tMax.y) { tMax.x += tDelta.x; c.x += stp.x; } else { tMax.y += tDelta.y; c.y += stp.y; }
  }
  vec3 q = p + rd * tIn;
  return sunShadowVol(q.y, flagsUp ? volFlagsAt(q) : 0.0);
}

// 視線方向對螢幕 x、y 的導數（farMat 在呼叫 armyTrace 前、分支外以 dFdx 求得），給地面的像素足跡
vec3 gRdDx = vec3(0.0), gRdDy = vec3(0.0);
// 體積模式的環境光鏡面反射倍率（armyTrace 寫入，farMat 乘到 indirectSpecular）：一群圓柱的可見面有很多接近輪廓、
// 掠射角大的部分，Fresnel 反射天空遠多於一條等效法線（粗糙度 1）所得。2.75 以 scripts/test_hc_render.mjs lod 的
// 六個方位校準（1.0 時 45°、180° 比幾何模式暗 20%；2.5~3 時六個方位皆在 ±12% 內）
const float ENV_SPEC_VOL = 2.75;
float gEnvSpec = 1.0;
// 沿視線追蹤整個方陣；回傳 false 代表這個像素交給其他物件（地面網格、天空）
bool armyTrace(vec3 ro, vec3 rd, out vec3 alb, out vec3 nW, out float rough, out float shadow, out float ao,
               out vec3 hitW) {
  vec3 sd = vec3(abs(rd.x) < 1e-7 ? 1e-7 : rd.x, abs(rd.y) < 1e-7 ? 1e-7 : rd.y, abs(rd.z) < 1e-7 ? 1e-7 : rd.z);
  vec3 t0 = (vec3(-uHalf, 0.0, -uHalf) - ro) / sd, t1 = (vec3(uHalf, TOP, uHalf) - ro) / sd;
  vec3 tmn = min(t0, t1), tmx = max(t0, t1);
  float tN = max(max(tmn.x, tmn.y), max(tmn.z, 0.0)), tF = min(min(tmx.x, tmx.y), tmx.z);
  if (tN >= tF) return false;
  volPrep(rd);
  vec3 p = ro + rd * (tN + 1e-3);
  ivec2 c = clamp(cellAt(p), ivec2(0), ivec2(uN - 1));
  vec2 dg = vec2(rd.x, -rd.z);
  ivec2 stp = ivec2(dg.x >= 0.0 ? 1 : -1, dg.y >= 0.0 ? 1 : -1);
  vec2 tDelta = uSp / max(abs(dg), vec2(1e-7));
  float bx = -uHalf + float(c.x + (stp.x > 0 ? 1 : 0)) * uSp;
  float bz = uHalf - float(c.y + (stp.y > 0 ? 1 : 0)) * uSp;
  vec2 tMax = vec2((bx - ro.x) / sd.x, (bz - ro.z) / sd.z);
  float tGround = rd.y < 0.0 ? -ro.y / rd.y : 1e30;
  float T = 1.0, tPrev = tN, tDepth = -1.0, R = 0.0, AO = 0.0;
  vec2 SH = vec2(0.0);
  vec3 A = vec3(0.0), N = vec3(0.0);
  bool ground = false, groundInWin = false;
  ivec4 win = ivec4(uWin.xy, uWin.zz);
  bool capped = true;
  // 上限只算有人的格子（160 格）：空格只做一次佔用判斷，沿著走道的視線可以一路走到方陣邊緣（走道最長 5400 格）
  int nOcc = 0;
  for (int it = 0; it < 6000; it++) {
    float tExit = min(min(tMax.x, tMax.y), tF);
    bool inWin = uWin.w > 0 && inRect(c, win);
    if (!inWin && occupied(c)) { shadeCell(c, ro, rd, tPrev, min(tExit, tGround), T, A, N, R, AO, SH, tDepth); nOcc++; }
    if (tGround <= tExit) { ground = true; groundInWin = inWin; capped = false; break; }
    if (T < 0.02 || tExit >= tF) { capped = false; break; }
    if (nOcc >= 160) break;
    tPrev = tExit;
    if (tMax.x < tMax.y) { tMax.x += tDelta.x; c.x += stp.x; } else { tMax.y += tDelta.y; c.y += stp.y; }
  }
  // 地面：近景窗口內交給地面網格（它有網格士兵投下的陰影貼圖）
  float wG = 0.0;
  vec3 gAlb = vec3(0.0);   // 地面反照率（陰影的反照率加權用）
  vec3 gP = ro + rd * tGround;
  float sG = 1.0;
  vec3 gn = vec3(0.0, 1.0, 0.0);
  if (ground && !groundInWin && T > 0.02) {
    vec3 ga; float gr;
    // 像素在地面上的足跡（此處在分支內，dFdx 未定義）：地面點 P = ro − ro.y · rd / rd.y 對螢幕的導數，由視線方向的
    // 導數 gRdDx、gRdDy（main 在分支外求得）算出，與地面網格的 dFdx(vWPos) 相同，近景窗口內外的貼圖 mip 才一致
    vec2 gdx = (-ro.y * (gRdDx * rd.y - rd * gRdDx.y) / (rd.y * rd.y)).xz;
    vec2 gdy = (-ro.y * (gRdDy * rd.y - rd * gRdDy.y) / (rd.y * rd.y)).xz;
    groundSurf(gP.xz, gdx, gdy, ga, gn, gr);
    wG = T; gAlb = ga;
    A += wG * ga; N += wG * gn; R += wG * gr;
    bool gOcc = occupied(cellAt(gP));
    AO += wG * groundOpen(cellAt(gP));
    float mG = lodMix(tGround, rd.y);
    // 體積陰影假設地面在人群之中；空格則看朝太陽的方向站著誰：10° 的太陽下身體（1.45 m）的影長約 8 m，在 1.5、4、6.5 m
    // 處各取一格，有人就算穿過 2.5 m 的人群。窄縫因此大半在影子裡、寬通道只有靠邊的一條暗。
    // 看得到的地面有一部分是從格線空隙看進去的（latticeGap 超出隨機介質的部分），那部分改用空隙內的陰影 gapShadow
    float sV = 1.0;
    if (gOcc) {
      float lh; int k;
      latticeGap(rd, 0.05, 1.45, 0.25, lh, k);
      sV = mix(sunShadowVol(0.0, volFlagsAt(gP)), gapShadow(k, 0.0), gGapShare);
    } else if (mG > 0.0) {
      vec3 Ls = uSunW / max(length(uSunW.xz), 1e-4);
      float n = float(occupied(cellAt(gP + 1.5 * Ls))) + float(occupied(cellAt(gP + 4.0 * Ls))) + float(occupied(cellAt(gP + 6.5 * Ls)));
      sV = exp(-n * 2.5 * 0.5 / (uSp * uSp));
    }
    sG = mix(mG < 0.999 ? sunShadow(gP + vec3(0.0, 0.02, 0.0)) : 0.0, sV, mG);
  }
  // 走到次數上限仍未擋住（遠處、穿過頭頂與旗子之間的空隙）：剩下的視為漆甲色的人群
  if (capped && T > 0.02) {
    vec3 nc = vec3(0.0, 0.6, 0.0) - 0.8 * vec3(rd.x, 0.0, rd.z);
    A += T * uPal[1]; N += T * nc; R += T * 0.5; AO += T * 0.6;
    SH += T * max(dot(normalize(nc), uSunW), 0.0) * vec2(0.5, 1.0);
    if (tDepth < 0.0) tDepth = tPrev;
    T = 0.0;
  }
  float wB = 1.0 - T;   // 士兵（代理）佔的權重
  float wsum = wB + wG;
  if (wsum < 0.5) return false;
  alb = A / wsum; rough = R / wsum; ao = AO / wsum;
  vec3 nN = normalize(N + vec3(0.0, 1e-4, 0.0));
  // 地面交點往鏡頭拉近（距離的 0.2%）：24 位元深度在 1 km 外的解析度約 0.6 m，否則會與同位置的地面網格 z-fighting
  hitW = tDepth >= 0.0 ? ro + rd * tDepth : gP - rd * (0.002 * tGround + 0.02);
  float sB = 1.0, lamB = 0.0;
  if (wB > 0.02) {
    float th = tDepth >= 0.0 ? tDepth : tPrev;
    vec3 hp = ro + rd * th;
    float mB = lodMix(th, rd.y);
    lamB = SH.y / wB;
    // 體積陰影以 Lambert 加權（只有受光面的陰影影響亮度；整片背光時直射光為 0，陰影值不影響結果）
    sB = mix(mB < 0.999 ? sunShadow(hp + nN * 0.03) : 0.0, SH.y > 1e-5 ? SH.x / SH.y : 1.0, mB);
    gEnvSpec = 1.0 + (ENV_SPEC_VOL - 1.0) * mB * wB / wsum;
  }
  // 一個像素混了身體、頭、旗子與地面，管線只能以一個反照率、一條法線、一個陰影值打光，直射光 = 平均反照率 × n·L × 陰影。
  // 平均法線再取 max(n·L, 0) 會錯（逆光時背光的身體與受光的地面平均成「半受光」，整片比幾何模式亮 25%）：n·L 取各表面
  // Lambert 的加權平均 lam。陰影也不能只取 Lambert 加權的平均：地面與人群的反照率不同又各有各的陰影時（黃昏順著行列看：
  // 較亮的地面在影子裡、較暗的人群受光），三個平均相乘偏亮（test_hc_render lod phi 0° 由 19.4% 降到 18.3%）。陰影改以「反照率亮度 ×
  // Lambert」在地面與人群兩組間加權，直射光的亮度即為 Σ 組 w·反照率·Lambert·陰影（受光的一組比平均亮時可略大於 1）。
  // 人群內部（旗、甲、戰袍）仍用組內平均反照率：逐面加權在體積模式的旗面預過濾（flagMeanK）前後不連續（moire 的 uLod 接縫）。
  // 只有一組時與舊式相同
  float lamG = max(dot(gn, uSunW), 0.0);
  float lam = (wB * lamB + wG * lamG) / wsum;
  nW = abs(lam - max(dot(nN, uSunW), 0.0)) > 1e-3 ? lambertNormal(nN, lam) : nN;
  float aB = wB > 1e-4 ? dot(A - wG * gAlb, LUMA) / wB : 0.0, aG = dot(gAlb, LUMA);
  float den = (wB * aB + wG * aG) * lam;
  shadow = den > 1e-6 ? min((wB * aB * lamB * sB + wG * aG * lamG * sG) / den, 4.0)
         : lam > 1e-5 ? (wB * lamB * sB + wG * lamG * sG) / (wsum * lam) : (wB * sB + wG * sG) / wsum;
  return true;
}
`;

// 遠景盒子的正面模式（鏡頭在盒外）：DDA 的交點一定在盒子正面之後，寫入的深度 ≥ 光柵化的深度（depth_greater），
// GPU 仍可在執行著色器前以光柵化的深度做深度測試，被城樓、近景士兵等擋住的像素不必走 DDA。
// 寫 gl_FragDepth 而不宣告的話一律延後到著色器之後測試（每個被擋住的像素也付全額）
const CD_EXT = '#extension GL_EXT_conservative_depth : require\n';
const FRONT_DEPTH = CD_EXT + 'layout (depth_greater) out highp float gl_FragDepth;\n';
// 啟用 EXT_conservative_depth；回傳是否可用。three 把材質的 GLSL 接在自己的前言（precision 等）之後，而 ESSL 3 的
// #extension 必須在第一個非前處理器符號之前：送進 WebGL 前把它移到 #version 之後（只動含這一行的著色器）
export function enableConservativeDepth(renderer) {
  if (!renderer.extensions.has('EXT_conservative_depth')) return false;
  const gl = renderer.getContext(), shaderSource = gl.shaderSource.bind(gl), V = '#version 300 es\n';
  gl.shaderSource = (sh, code) => shaderSource(sh, code.includes(CD_EXT) && code.startsWith(V)
    ? V + CD_EXT + code.slice(V.length).replace(CD_EXT, '') : code);
  return true;
}

// 空氣透視取天空色的方向：壓到地平線以上（引擎的 FOG 直接取視線方向，鏡頭在高空時遠方地面會融入地平線以下的暗藍）
const HAZE = /* glsl */ `
vec3 hazeDir(vec3 v) { v = normalize(v); v.y = max(v.y, 0.03); return normalize(v); }
`;
// 沙塵（sky_hc.js DUST）接在空氣透視之後：所有人列計算機材質都經過這裡（遠景 DDA 的 vWPos 是 #define 的命中點）
const HAZE_MIX = 'gl_FragColor.rgb = mix(gl_FragColor.rgb, textureLod(uSkyCube, hazeDir(toFrag), 0.0).rgb, fogF);';
export function fixHaze(shader) {
  shader.fragmentShader = shader.fragmentShader
    .replace('void main() {', HAZE + DUST_GLSL + SHADOW_EDGE + 'uniform vec4 uHcLocal[2];\nvoid main() {')
    .replace('textureLod(uSkyCube, normalize(toFrag), 0.0)', 'textureLod(uSkyCube, hazeDir(toFrag), 0.0)')
    .replace('#include <lights_fragment_begin>', LIGHTS_SHADOW_EDGE);
  if (!shader.fragmentShader.includes(HAZE_MIX)) throw new Error('shaderlib.js 的 FOG 改了：沙塵接不上');
  shader.fragmentShader = shader.fragmentShader.replace(HAZE_MIX, HAZE_MIX + '\n  gl_FragColor.rgb = dustApply(gl_FragColor.rgb, cameraPosition, vWPos);');
  Object.assign(shader.uniforms, SHADOW_U, dustUniforms, LOCAL_LIGHTS_U);
}

// 陰影貼圖邊緣淡出（每個人列計算機材質都經過 fixHaze，所以掛在這裡）。陰影貼圖只涵蓋鏡頭前方 160 m × 80 m（光空間，
// 見 index.js 的 SHADOW_RX、SHADOW_RY），範圍外 three 一律當作照亮，方陣裡地面與士兵的長影在貼圖邊界會一刀切斷、
// 隨鏡頭滑動（review hc-r3-fix Finding 2）。方陣範圍內（|x|, |z| < uHcArmyHalf：地面、士兵、騎兵、鼓樓）改為在貼圖
// 邊緣 SHADOW_FADE（貼圖寬、高的比例：x 軸 10 m、y 軸 5 m，投到地面 13 m）內，由貼圖的陰影漸變到退路：
// 近景窗口的地面（定義 HC_SHADOW_DDA）退到與遠景地面相同的解析陰影 sunShadow，長影在貼圖內外、窗口內外都接得上；
// 其他物件退到照亮。城樓在方陣外、不淡出：貼圖中心放在鏡頭前方 30 m 就是為了涵蓋城樓近景，淡出會讓靠近貼圖邊緣的
// 陰影變淡（實測幀 300 後牆的屋簷影）
const SHADOW_FADE = 0.0625;
// createArmy 設為 meta.half；scripts/test_hc_render.mjs 設為 0 以關閉淡出、單獨檢查陰影貼圖的涵蓋範圍
export const SHADOW_U = { uHcArmyHalf: { value: 0 } };
const SHADOW_EDGE = /* glsl */ `
uniform float uHcArmyHalf;
float hcShadowEdge(float s, vec4 sc) {
  if (max(abs(vWPos.x), abs(vWPos.z)) >= uHcArmyHalf) return s;
  vec2 uv = sc.xy / sc.w, e = min(uv, 1.0 - uv);
  float w = smoothstep(0.0, ${SHADOW_FADE}, min(e.x, e.y));
  if (w >= 1.0) return s;
  float f = 1.0;
#ifdef HC_SHADOW_DDA
  f = sunShadow(vWPos + vec3(0.0, 0.02, 0.0));
#endif
  return mix(f, s, w);
}
`;
const DIR_SHADOW = 'getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, '
  + 'directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] )';
if (!THREE.ShaderChunk.lights_fragment_begin.includes(DIR_SHADOW)) throw new Error('three 的 lights_fragment_begin 改了：陰影邊緣淡出需要更新');
// 局部光源（鼓樓燈火的點光、開場側逆光的聚光）的迴圈只在影響範圍內執行：範圍外三者的距離衰減本來就是 0
// （cutoff 距離外為 0），略過不改變結果。每個片段都跑 5 盞燈的迴圈時，1080p 多 1.5~4 ms（主要在遠景 DDA）。
// 範圍內每盞燈也只在衰減不為 0（directLight.visible）時算 BRDF。
// uHcLocal[0]：點光（xyz 中心、w 半徑），[1]：聚光；w < 0 表示不限（index.js 設定）
export const LOCAL_LIGHTS_U = { uHcLocal: { value: [new THREE.Vector4(0, 0, 0, -1), new THREE.Vector4(0, 0, 0, -1)] } };
function guardLoop(src, n) {
  const start = `\t#pragma unroll_loop_start\n\tfor ( int i = 0; i < ${n}; i ++ ) {`;
  const i = src.indexOf(start);
  if (i < 0) throw new Error(`three 的 lights_fragment_begin 改了：找不到 ${n} 的迴圈`);
  const j = src.indexOf('#pragma unroll_loop_end', i) + '#pragma unroll_loop_end'.length;
  const k = n === 'NUM_POINT_LIGHTS' ? 0 : 1;
  return src.slice(0, i) + `\tif (uHcLocal[${k}].w < 0.0 || distance(vWPos, uHcLocal[${k}].xyz) < uHcLocal[${k}].w) {\n`
    + src.slice(i, j).replace('RE_Direct( directLight', 'if ( directLight.visible ) RE_Direct( directLight') + '\n\t}' + src.slice(j);
}
const LIGHTS_SHADOW_EDGE = guardLoop(guardLoop(
  THREE.ShaderChunk.lights_fragment_begin.replace(DIR_SHADOW, `hcShadowEdge(${DIR_SHADOW}, vDirectionalShadowCoord[ i ])`),
  'NUM_POINT_LIGHTS'), 'NUM_SPOT_LIGHTS');

// ---------------------------------------------------------------- 建構
// 可無縫重複的 value-noise fBm：S × S，晶格週期 periods（權重逐個減半），回傳正規化到 ~[0, 1] 的高度（平均 ~0.5）
function valueFbm(S, periods, rnd) {
  const sm = (t) => t * t * (3 - 2 * t);
  const acc = new Float32Array(S * S);
  let amp = 1, tot = 0;
  for (const P of periods) {
    const lat = Float32Array.from({ length: P * P }, rnd), cell = S / P;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const fx = x / cell, fy = y / cell, x0 = Math.floor(fx), y0 = Math.floor(fy);
      const u = sm(fx - x0), v = sm(fy - y0), x1 = (x0 + 1) % P, y1 = (y0 + 1) % P;
      const a = lat[y0 * P + x0] + (lat[y0 * P + x1] - lat[y0 * P + x0]) * u;
      const b = lat[y1 * P + x0] + (lat[y1 * P + x1] - lat[y1 * P + x0]) * u;
      acc[y * S + x] += amp * (a + (b - a) * v);
    }
    tot += amp; amp *= 0.5;
  }
  for (let k = 0; k < S * S; k++) acc[k] /= tot;
  return acc;
}
const lcg = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
// 重複取樣的地面貼圖：有 mipmap 與各向異性過濾（GLSL 依像素足跡以 textureGrad 取樣，高空看時才不閃爍）
function repeatTexture(data, S) {
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;   // 低角度看地面時足跡沿視線拉長：等向過濾會把雜訊沿畫面水平方向抹糊
  t.needsUpdate = true;
  return t;
}
// 地面用的大尺度雜訊：256 × 256 RGBA，每個通道一張 fBm（晶格週期 8、16、32、64）。確定性（固定種子），每次載入相同
function noiseTexture() {
  const S = 256, data = new Uint8Array(S * S * 4), rnd = lcg(352143);
  for (let ch = 0; ch < 4; ch++) {
    const h = valueFbm(S, [8, 16, 32, 64], rnd);
    for (let k = 0; k < S * S; k++) data[k * 4 + ch] = Math.round(255 * h[k]);
  }
  return repeatTexture(data, S);
}
// 地表起伏的高度場：256 × 256 fBm（晶格週期 4、8、16、32：一張有四個大起伏）。rg = 梯度 (dH/du, dH/dv)（每單位 uv，
// 除以最大值 G 後編碼到 0..1；GLSL 乘回 uReliefG），b = 高度 H。梯度預先算好，每個尺度一次取樣即得法線
function reliefTexture() {
  const S = 256, data = new Uint8Array(S * S * 4);
  const h = valueFbm(S, [4, 8, 16, 32], lcg(90127));
  const g = new Float32Array(S * S * 2);
  let G = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const k = y * S + x;
    g[2 * k] = (h[y * S + (x + 1) % S] - h[y * S + (x + S - 1) % S]) * S / 2;
    g[2 * k + 1] = (h[((y + 1) % S) * S + x] - h[((y + S - 1) % S) * S + x]) * S / 2;
    G = Math.max(G, Math.abs(g[2 * k]), Math.abs(g[2 * k + 1]));
  }
  for (let k = 0; k < S * S; k++) {
    data[k * 4] = Math.round(255 * (0.5 + 0.5 * g[2 * k] / G));
    data[k * 4 + 1] = Math.round(255 * (0.5 + 0.5 * g[2 * k + 1] / G));
    data[k * 4 + 2] = Math.round(255 * h[k]);
    data[k * 4 + 3] = 255;
  }
  return { tex: repeatTexture(data, S), G };
}

// meta：public/scenes/human_computer/meta.json；zone：{ tex, rect: [i0, j0, w, h] }
// dirt、grass、mud、crack：地面貼圖 { diff, nor }
// conservativeDepth：可用 EXT_conservative_depth（見 FRONT_DEPTH）
export function createArmy({ meta, soldierGlb, zone, dirt, grass, mud, crack, figTex, sunDir, conservativeDepth = false }) {
  SHADOW_U.uHcArmyHalf.value = meta.half;
  if (meta.module + meta.aisle !== PERIOD || meta.n_side !== GRID * PERIOD) throw new Error('meta.json 與 components.js 的部件週期不符');
  // 白旗壓到米白舊布（hc-look-color：高空翻旗時 0.82 的白旗被照到過曝閃爍）；粗糙度 meta 已是 0.9。黑旗、戰袍等維持 meta
  // 軍陣配色（hc-tv-board，電視劇劇照 3、7）：漆甲偏藍的近黑色、綴繩與領暗紅（原本朱紅的繫帶在遠處把整片方陣染成橘紅）
  const PAL_LOOK = { 2: [0.030, 0.031, 0.036], 4: [0.75, 0.72, 0.65], 8: [0.20, 0.036, 0.027] };
  const pal = (k) => new THREE.Color(...(PAL_LOOK[k] ?? meta.palette[k].color));
  const ARMY = ARMY_SRC.replace('__N_SIDE__', String(meta.n_side)).replace('__AISLE__', String(meta.aisle));
  const nPal = Object.keys(meta.palette).length;
  if (nPal < 13) throw new Error(`meta.json 的 palette 只有 ${nPal} 色（需要 13：眼、唇、青銅帶鉤，見 build.py PALETTE）`);
  const POSE_SRC = POSE.replaceAll('__NPAL__', String(nPal));
  const arm = meta.arm;
  // 部件分區：每列 18 bytes，不是 4 的倍數，上傳時需 unpackAlignment = 1
  const modTex = new THREE.DataTexture(MODULE_MAP, GRID, GRID, THREE.RedFormat, THREE.UnsignedByteType);
  modTex.unpackAlignment = 1;
  modTex.magFilter = modTex.minFilter = THREE.NearestFilter;
  modTex.needsUpdate = true;
  const occTex = new THREE.DataTexture(zone.bits, OCC_W, N_SIDE, THREE.RedIntegerFormat, THREE.UnsignedIntType);
  occTex.internalFormat = 'R32UI';
  occTex.needsUpdate = true;
  const rect = ([i0, j0, i1, j1]) => new THREE.Vector4(i0, j0, i1 - i0, j1 - j0);
  if (BUS.trunks.length !== 2) throw new Error('army.js 只接受兩條總線主幹（uTrunkA、uTrunkB）');
  const relief = reliefTexture();
  const U = {
    uSp: { value: meta.spacing }, uHalf: { value: meta.half },
    uTime: { value: 0 }, uStart: { value: 1e9 }, uStop: { value: 1e9 },
    uZone: { value: zone.tex }, uZoneRect: { value: new THREE.Vector4(...zone.rect) },
    uWin: { value: new THREE.Vector4(0, 0, WIN, 1) },
    uWinHi: { value: new THREE.Vector4(0, 0, WIN_HI, 1) },
    uHiFade: { value: new THREE.Vector4(0, 0, 1, 0) },
    uShoulder: { value: new THREE.Vector2(arm.shoulder[0], arm.shoulder[1]) },
    uHand: { value: new THREE.Vector2(arm.hand[0], arm.hand[2]) },
    uRaise: { value: arm.raise }, uTilt: { value: arm.pole_tilt }, uFurl: { value: arm.furl },
    uFlagX0: { value: arm.flag.x0 }, uFlagW: { value: arm.flag.x1 - arm.flag.x0 },
    uPalette: { value: Object.keys(meta.palette).map(pal) },
    uRough: { value: Object.values(meta.palette).map((p) => p.rough) },
    uTunics: { value: TUNICS.map((c) => new THREE.Color(...c)) },
    uTunicBias: { value: COMPONENTS.map((c) => (c ? TUNIC_BIAS[c.key] : -1)) },
    uTunicMean: { value: COMPONENTS.map(() => new THREE.Color()) },
    uPal: { value: [7, 2, 8, 0, 0, 6, 4, 5].map(pal) },
    // 漆甲帶側面的平均色：網格士兵在 0.8~1.45 m 的各部位投影面積比例（soldier.glb，俯角 12°、方位平均；身體 80%、
    // 舉旗的兩臂 20%）：身體是漆甲 57%、甲片繫帶 26%、甲片間的戰袍 17%，手臂是袖子（戰袍）61%、旗桿 37%。
    // 合計漆甲 0.456、繫帶 0.208、旗桿木 0.074，戰袍 0.258（ARMOUR_TUNIC，逐人顏色）。
    // 另加手的膚色 3%：甲與繫帶改暗後（PAL_LOOK），手的亮度不再可以忽略。
    // 舊版整段塗漆甲色（亮度 0.031，網格是 0.085~0.107）：全陣啟動時遠景 DDA 比近景網格暗 6~9%（test_hc_render nearfar），
    // 均勻環境光下暗 9.4%
    uArmour: { value: pal(2).multiplyScalar(0.456).add(pal(8).multiplyScalar(0.208)).add(pal(3).multiplyScalar(0.074)).add(pal(0).multiplyScalar(0.03)) },
    uWhite: { value: pal(4) }, uBlack: { value: pal(5) },
    uFlagZ0: { value: arm.flag.z0 }, uFlagZ1: { value: arm.flag.z1 },
    // 大旗的旗桿：手以上的部分加長到旗面頂端（旗桿頂端比旗面高 4 cm，與 build.py 相同）
    uPoleBig: { value: (arm.flag.z0 + (arm.flag.z1 - arm.flag.z0) * BIG[1] + 0.04 - arm.hand[2]) / (arm.flag.z1 + 0.04 - arm.hand[2]) },
    uModMap: { value: modTex }, uOcc: { value: occTex }, uTrunkA: { value: rect(BUS.trunks[0].rect) }, uTrunkB: { value: rect(BUS.trunks[1].rect) },
    uAlarm: { value: 1e9 },
    uSunW: { value: sunDir.clone() }, uPixAng: { value: 0.001 }, uLod: { value: -1 },
    uDirtD: { value: dirt.diff }, uDirtN: { value: dirt.nor },
    uGrassD: { value: grass.diff }, uGrassN: { value: grass.nor },
    uMudD: { value: mud.diff }, uMudN: { value: mud.nor }, uCrackD: { value: crack.diff },
    uNoise: { value: noiseTexture() },
    uRelief: { value: relief.tex }, uReliefG: { value: relief.G },
    uFigTex: { value: figTex },
  };
  // 各部件戰袍色的期望值（GLSL tunicIdx：一半穿偏好色、其餘四色均勻；沒有偏好時四色均勻）。每幀由 uTunics 重算
  // （測試會就地改 uTunics 的顏色），遠景體積模式用它代替逐人的雜湊（torsoVolColor）
  const tunicMean = () => {
    const T = U.uTunics.value, avg = new THREE.Color(0, 0, 0);   // THREE.Color() 預設是白色
    for (const c of T) avg.r += c.r / T.length, avg.g += c.g / T.length, avg.b += c.b / T.length;
    U.uTunicBias.value.forEach((b, k) => { const m = U.uTunicMean.value[k].copy(avg); if (b >= 0) m.lerp(T[b], 0.5); });
  };
  tunicMean();
  // 旗面代理：由與 vertex shader 相同的舉旗變換算出（放下：貼著身體；舉起：手前上方）。
  // 前移量上限 0.5 m、寬 0.55 m（大旗 1.1 m、置中），讓代理旗留在自己的格子內（DDA 一次只看一格）
  const flagAt = (r, [bw, bh] = [1, 1], furl = arm.furl) => {
    const ra = arm.raise * r, rp = arm.pole_tilt * r;
    const sy = arm.shoulder[1], hy = arm.hand[2];
    const hdy = hy - sy;
    const handY = sy + hdy * Math.cos(ra), handZ = hdy * Math.sin(ra);
    const lo = arm.flag.z0 - hy, hi = arm.flag.z0 + (arm.flag.z1 - arm.flag.z0) * bh - hy;
    return new THREE.Vector4(Math.min(handZ + Math.sin(rp) * (lo + hi) / 2, 0.5),
      handY + Math.cos(rp) * lo, handY + Math.cos(rp) * hi, 0.55 * bw * (furl + (1 - furl) * r));
  };
  U.uFlagLo = { value: flagAt(0) };
  U.uFlagHi = { value: flagAt(1) };
  U.uFlagLoB = { value: flagAt(0, BIG, 0) };   // 大旗放下時整面捲起（見 poseLocal）
  U.uFlagHiB = { value: flagAt(1, BIG, 0) };
  {
    // 一般旗另取身高倍率 1 ± 0.05（GLSL personScale）的兩端
    const F = [U.uFlagLoB.value, U.uFlagHiB.value, ...[0.95, 1.05].flatMap((k) => [U.uFlagLo, U.uFlagHi].map((u) => {
      const f = u.value.clone().multiplyScalar(k); f.w = u.value.w; return f; }))];
    const lo = (k) => Math.min(...F.map((f) => f[k])), hi = (k) => Math.max(...F.map((f) => f[k]));
    // 外擴 1 cm：GLSL 以內插求旗面範圍，邊界上的浮點誤差不可讓「碰得到」被判成「碰不到」
    U.uFlagBand = { value: new THREE.Vector4(lo('y') - 0.01, hi('z') + 0.01, lo('x') - 0.01, hi('x') + 0.01) };
  }
  if (U.uFlagBand.value.y > TOP - 0.04) throw new Error(`旗面頂端 ${U.uFlagBand.value.y.toFixed(2)} m 超出遠景盒子 ${TOP} m`);

  // 近景網格：身體＋兩臂合併，aSide 標示部位。LOD0 畫整個近景窗口（略過高細節窗口），H 只畫高細節窗口
  const soldierGeo = (lod, count) => {
    const parts = [[`SoldierBody_${lod}`, 0], [`SoldierArmW_${lod}`, 1], [`SoldierArmB_${lod}`, -1]].map(([name, side]) => {
      const src = soldierGlb.scene.getObjectByName(name);
      if (!src) throw new Error(`soldier.glb 缺少 ${name}`);
      const g = src.geometry.clone();
      for (const a of ['_part', '_seg']) if (!g.attributes[a]) throw new Error(`${name} 缺少屬性 ${a}（有：${Object.keys(g.attributes)}）`);
      g.setAttribute('aSide', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(side), 1));
      return g;
    });
    const merged = mergeGeometries(parts);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = merged.index;
    for (const [k, v] of Object.entries(merged.attributes)) geo.setAttribute(k, v);
    geo.instanceCount = count;
    return geo;
  };

  const vertPatch = (shader, withNormal) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + ARMY + POSE_SRC)
      .replace('#include <begin_vertex>', withNormal ? 'vec3 transformed = gSp;'
        : 'vec3 gN = vec3(0.0, 1.0, 0.0); ivec2 gC; Look gL; vec3 transformed = soldierWorld(gN, gC, gL);');
    if (withNormal) {
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        ivec2 gC;
        Look gL;
        vec3 gSp = soldierWorld(objectNormal, gC, gL);
        int gPart = int(_part + 0.5);
        vAlbedo = partAlbedo(gPart, gC, gL, position.y);
        vRough = uRough[gPart];
        vRest = position;
        vRestN = normal;
        vInfo = vec4(_part, aSide, float(gL.kind), hashc(gC, 31) * 50.0);
        vBlend = gBlend;`);
    }
  };
  // mode：'L0' 近景主 draw、'H' 高細節（#define HI）、'XF' 漸變中的 LOD0（#define XFADE）；三者共用同一套 GLSL，
  // 程式快取鍵分開。H 與 XF 依混合比以 Bayer 網點互補地 discard（見 hiBlend）
  const makeNear = (lod, count, mode) => {
    const key = { L0: 'hc-soldier', H: 'hc-soldier-hi', XF: 'hc-soldier-xf' }[mode];
    const mat = hook(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), null, (shader) => {
      vertPatch(shader, true);
      shader.fragmentShader = shader.fragmentShader
        .replace('//__MAT_DECL__', `varying vec3 vAlbedo;\nvarying float vRough;\nvarying vec3 vRest;\nvarying vec3 vRestN;\nflat varying vec4 vInfo;
          flat varying float vBlend;
          uniform vec3 uPalette[${nPal}];\nuniform float uRough[${nPal}];\n` + FIGTEX + COLLAR_DEF + DETAIL + SOLDIER_TEX)
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          #if defined(HI) || defined(XFADE)
          {
            ivec2 bq = ivec2(gl_FragCoord.xy) & 3;   // 4 × 4 Bayer 門檻 (k + 0.5) / 16
            int bk = ((bq.x ^ bq.y) & 1) * 8 + (bq.y & 1) * 4 + (((bq.x ^ bq.y) >> 1) & 1) * 2 + ((bq.y >> 1) & 1);
            float bt = (float(bk) + 0.5) / 16.0;
          #ifdef HI
            if (vBlend < 1.0 && bt >= vBlend) discard;
          #else
            if (bt < vBlend) discard;
          #endif
          }
          #endif`)
        .replace('#include <color_fragment>', `float gRough = vRough;
          diffuseColor.rgb = vAlbedo;
          vec3 gDpx = dFdx(vRest), gDpy = dFdy(vRest);
          float gH = hcDetail(vRest, vInfo, diffuseColor.rgb, gRough, length(fwidth(vRest)));
          vec3 gG = soldierTex(vRest, normalize(vRestN), vInfo, gDpx, gDpy, diffuseColor.rgb, gRough);`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = gMetal;')
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = figBump(-vViewPosition, normal, dFdx(gH) + dot(gG, gDpx), dFdy(gH) + dot(gG, gDpy));`)
        .replace('#include <aomap_fragment>', `#include <aomap_fragment>
          { float hao = mix(0.45, 1.0, smoothstep(0.0, 2.2, vWPos.y));
            reflectedLight.indirectDiffuse *= hao; reflectedLight.indirectSpecular *= hao; }`);
      fixHaze(shader);
    }, key);
    const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    depthMat.onBeforeCompile = (shader) => vertPatch(shader, false);
    depthMat.customProgramCacheKey = () => key + '-depth';
    if (mode === 'H') mat.defines = { HI: '' };
    else if (mode === 'XF') mat.defines = { XFADE: '' };
    else depthMat.defines = { ALL_CELLS: '' };
    const m = new THREE.Mesh(soldierGeo(lod, count), mat);
    m.customDepthMaterial = depthMat;
    m.frustumCulled = false;
    m.castShadow = mode === 'L0';   // 陰影一律由 LOD0 主 draw（ALL_CELLS）投影
    m.receiveShadow = true;
    return m;
  };
  const nearHi = makeNear('H', WIN_HI * WIN_HI, 'H');
  const nearXf = makeNear('L0', WIN_HI * WIN_HI, 'XF');
  const near = new THREE.Group();   // 近景各層：bench_hc 以 near.visible 一次切換
  near.add(makeNear('L0', WIN * WIN, 'L0'), nearHi, nearXf);

  // 遠景盒子：鏡頭在盒內時畫背面（才有片段），盒外時畫正面（見 FRONT_DEPTH）；實際表面由 armyTrace 決定
  const box = new THREE.BoxGeometry(2 * meta.half, TOP, 2 * meta.half);
  box.translate(0, TOP / 2, 0);
  const makeFar = (front) => hook(new THREE.MeshStandardMaterial({ side: front ? THREE.FrontSide : THREE.BackSide }), null, (shader) => {
    Object.assign(shader.uniforms, U);
    shader.fragmentShader = (front ? FRONT_DEPTH : '') + shader.fragmentShader
      .replace('//__MAT_DECL__', 'uniform mat4 projectionMatrix;\n' + ARMY + GROUND + TRACE)   // three 只在 vertex shader 預先宣告
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        vec3 ddaAlb, ddaNW, ddaWPos; float ddaRough, ddaShadow, ddaAO;
        vec3 ddaRd = normalize(vWPos - cameraPosition);
        gRdDx = dFdx(ddaRd); gRdDy = dFdy(ddaRd);   // 同一條視線上任一點的方向都相同，跨過盒子的面也連續
        if (!armyTrace(cameraPosition, ddaRd, ddaAlb, ddaNW, ddaRough, ddaShadow, ddaAO, ddaWPos))
          discard;
        vec3 ddaView = -(viewMatrix * vec4(ddaWPos, 1.0)).xyz;
        { vec4 clip = projectionMatrix * viewMatrix * vec4(ddaWPos, 1.0); gl_FragDepth = clip.z / clip.w * 0.5 + 0.5;
          #ifdef FAR_FRONT
          gl_FragDepth = max(gl_FragDepth, gl_FragCoord.z);
          #endif
        }
        #define vViewPosition ddaView
        #define vWPos ddaWPos`)
      .replace('#include <color_fragment>', 'diffuseColor.rgb = ddaAlb;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = ddaRough;')
      .replace('#include <normal_fragment_begin>', `float faceDirection = 1.0;
        vec3 normal = normalize((viewMatrix * vec4(ddaNW, 0.0)).xyz);
        vec3 nonPerturbedNormal = normal;`)
      .replace('#include <lights_fragment_begin>', `#include <lights_fragment_begin>
        reflectedLight.directDiffuse *= ddaShadow; reflectedLight.directSpecular *= ddaShadow;`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        reflectedLight.indirectDiffuse *= ddaAO; reflectedLight.indirectSpecular *= ddaAO * gEnvSpec;`);
    fixHaze(shader);
  }, front ? 'hc-far-front' : 'hc-far');
  const farBack = makeFar(false), farFront = conservativeDepth ? makeFar(true) : null;
  if (farFront) farFront.defines = { FAR_FRONT: '' };
  const far = new THREE.Mesh(box, farBack);
  far.frustumCulled = false;
  far.renderOrder = 0.5;   // 其他不透明物件之後：正面模式靠它們已寫入的深度提早剔除

  // 地面：與遠景共用 groundSurf；方陣內（有士兵的格子）環境光遮蔽 0.55，與遠景一致
  // 方陣範圍內（近景窗口除外）不畫：那裡的地面由遠景的 DDA 畫（含解析陰影）。兩者同時畫的話，3 km 外 24 位元深度
  // 只剩 5~20 m 的解析度，地面網格會蓋過 DDA 的士兵（實測高空鏡頭出現整塊整塊沒有士兵的區域）
  const groundMat = hook(new THREE.MeshStandardMaterial(), null, (shader) => {
    Object.assign(shader.uniforms, U);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', ARMY + GROUND + TRACE)   // TRACE：陰影貼圖邊緣的解析陰影 sunShadow
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (abs(vWPos.x) < uHalf && abs(vWPos.z) < uHalf && !(uWin.w > 0 && inRect(cellAt(vWPos), ivec4(uWin.xy, uWin.zz))))
          discard;`)
      .replace('#include <color_fragment>', `vec3 gAlb, gNW; float gRough;
        groundSurf(vWPos.xz, dFdx(vWPos.xz), dFdy(vWPos.xz), gAlb, gNW, gRough);
        diffuseColor.rgb = gAlb;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gNW, 0.0)).xyz);')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        if (max(abs(vWPos.x), abs(vWPos.z)) < uHalf) { float gao = groundOpen(cellAt(vWPos)); reflectedLight.indirectDiffuse *= gao; reflectedLight.indirectSpecular *= gao; }`);
    fixHaze(shader);
  }, 'hc-ground');
  groundMat.defines = { HC_SHADOW_DDA: '' };   // 陰影貼圖邊緣退到解析陰影（見 SHADOW_EDGE）
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2), groundMat);
  ground.receiveShadow = true;
  ground.name = 'Ground';

  // 近景窗口：鏡頭前方（窗口中心在鏡頭前 WIN/2 − 8 格），並夾在方陣內，從觀陣台看出去時涵蓋最前面幾十排
  const fwd = new THREE.Vector3();
  function update(camera, time, pixAng) {
    U.uTime.value = time;
    U.uPixAng.value = pixAng;
    tunicMean();
    camera.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    const reach = (WIN / 2 - 8) * meta.spacing;
    const cx = camera.position.x + fwd.x * reach, cz = camera.position.z + fwd.z * reach;
    const N = meta.n_side;
    const ci = THREE.MathUtils.clamp(Math.floor((cx + meta.half) / meta.spacing), WIN / 2, N - WIN / 2);
    const cj = THREE.MathUtils.clamp(Math.floor((meta.half - cz) / meta.spacing), WIN / 2, N - WIN / 2);
    U.uWin.value.set(ci - WIN / 2, cj - WIN / 2, WIN, 1);
    // 高細節窗口：中心在鏡頭前方 rh（3 格），四捨五入對齊格子（格心離 (hx, hz) ≤ 4 格者一定在窗口內，見 HI_FADE），
    // 夾在近景窗口內
    const rh = (WIN_HI / 2 - 2) * meta.spacing;
    const hx = camera.position.x + fwd.x * rh, hz = camera.position.z + fwd.z * rh;
    const hi = THREE.MathUtils.clamp(Math.round((hx + meta.half) / meta.spacing), ci - WIN / 2 + WIN_HI / 2, ci + WIN / 2 - WIN_HI / 2);
    const hj = THREE.MathUtils.clamp(Math.round((meta.half - hz) / meta.spacing), cj - WIN / 2 + WIN_HI / 2, cj + WIN / 2 - WIN_HI / 2);
    // 鏡頭升高時 H 權重由 1 漸降到 0；到 HI_Y[1] 以上（城樓、空拍）高細節窗口整個不畫：近處的人已小到看不出五官，
    // 頂點成本卻不變
    const wy = 1 - THREE.MathUtils.smoothstep(camera.position.y, HI_Y[0], HI_Y[1]);
    const hiOn = wy > 0;
    nearHi.visible = nearXf.visible = hiOn;
    U.uWinHi.value.set(hi - WIN_HI / 2, hj - WIN_HI / 2, WIN_HI, hiOn ? 1 : 0);
    U.uHiFade.value.set(hx, hz, wy, 0);
    // 遠景盒子：鏡頭在盒外（留 1 m，近裁切面不會切到正面）時畫正面，否則畫背面
    const P = camera.position, out = Math.max(Math.abs(P.x), Math.abs(P.z)) > meta.half + 1 || P.y > TOP + 1 || P.y < -1;
    far.material = out && farFront ? farFront : farBack;
  }

  // 顯示陣列的紅色警報：從場景時間 t 起閃動；null = 關（鏡頭腳本與測試用）
  const alarm = (t) => { U.uAlarm.value = t ?? 1e9; };

  // 測試用：在 GPU 上以與算圖相同的 GLSL 計算指定格子的 cellLook 與 occupied，回傳 [{ fl, c0, c1, kind, type, act, occ,
  // scale, yaw, headYaw, rawScale }]（身高倍率、身體與頭的朝向 rad、顯示陣列歸 1 之前的倍率）。
  // at：暫時覆寫 { time, start, stop, alarm }（場景時間，秒）
  const PROBE_MAX = 256;
  const probeMat = new THREE.ShaderMaterial({
    uniforms: { ...U, uCells: { value: new Int32Array(PROBE_MAX * 2) } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: ARMY + `
      uniform ivec2 uCells[${PROBE_MAX}];
      void main() {
        ivec2 c = uCells[int(gl_FragCoord.x)];
        Look L = cellLook(c);
        int row = int(gl_FragCoord.y);
        gl_FragColor = row == 0 ? vec4(L.fl, float(L.kind), occupied(c) ? 1.0 : 0.0)
                     : row == 1 ? vec4(L.c0, float(L.type)) : row == 2 ? vec4(L.c1, L.act)
                     : vec4(L.kind == 1 ? 1.0 : personScale(c), personYaw(c, L.kind), personScale(c));
      }`,
  });
  const probeMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), probeMat);
  probeMesh.frustumCulled = false;
  const probeCam = new THREE.OrthographicCamera();
  function probe(renderer, cells, at = {}) {
    if (cells.length > PROBE_MAX) throw new Error(`probe 一次最多 ${PROBE_MAX} 格`);
    const keys = { time: 'uTime', start: 'uStart', stop: 'uStop', alarm: 'uAlarm' };
    const saved = Object.fromEntries(Object.values(keys).map((k) => [k, U[k].value]));
    for (const [k, u] of Object.entries(keys)) if (at[k] !== undefined) U[u].value = at[k];
    probeMat.uniforms.uCells.value.set(cells.flat());
    const rt = new THREE.WebGLRenderTarget(cells.length, 4, { type: THREE.FloatType });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    renderer.render(probeMesh, probeCam);
    const px = new Float32Array(cells.length * 4 * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, cells.length, 4, px);
    renderer.setRenderTarget(prev);
    rt.dispose();
    for (const [k, v] of Object.entries(saved)) U[k].value = v;
    const at4 = (row, k) => [...px.slice((row * cells.length + k) * 4, (row * cells.length + k) * 4 + 4)];
    return cells.map((_, k) => {
      const [f0, f1, kind, occ] = at4(0, k), [r0, g0, b0, type] = at4(1, k), [r1, g1, b1, act] = at4(2, k), [scale, yaw, headYaw, rawScale] = at4(3, k);
      return { fl: [f0, f1], c0: [r0, g0, b0], c1: [r1, g1, b1], kind, type, act, occ: occ > 0.5, scale, yaw, headYaw, rawScale };
    });
  }

  // groundGlsl：近處草叢碎石（ground_detail.js）的 vertex shader 用
  return { near, far, ground, U, update, alarm, probe, groundGlsl: ARMY + GROUND };
}

// ---------------------------------------------------------------- JS 端的格子查詢（碰撞、點選士兵）
// zone.bits：components.js 的 buildOccupancy，與 GLSL 的 occupied() 是同一份資料（test_hc_layout.mjs 另以 GPU 讀回比對）
export function gridHelpers(meta, zone) {
  const { spacing: S, half: H, n_side: N } = meta;
  const occupied = (i, j) => i >= 0 && j >= 0 && i < N && j < N && ((zone.bits[j * OCC_W + (i >> 5)] >>> (i & 31)) & 1) === 1;
  const center = (i, j) => new THREE.Vector3(-H + (i + 0.5) * S, 0, H - (j + 0.5) * S);
  const cellOf = (x, z) => [Math.floor((x + H) / S), Math.floor((H - z) / S)];
  return { occupied, center, cellOf };
}
