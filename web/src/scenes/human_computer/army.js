// 三千萬大軍的算圖（5400 × 5400 名士兵，6.48 km 見方）：
//   近景：鏡頭前方 WIN × WIN 格的士兵用 Blender 匯出的網格（一次 instanced draw，位置、姿勢全在 vertex shader 依格子算），
//         有陰影貼圖；
//   遠景：整個方陣是一個盒子，fragment shader 沿視線做格子 DDA，與每格的「代理士兵」（身體圓柱、頭部球體、兩面旗的矩形）
//         求交，並以像素足跡做軟邊（遠處次像素的旗子自然平均成灰階，不閃爍）。寫入 gl_FragDepth，與網格正確遮擋。
//         光照沿用 MeshStandardMaterial（把交點的顏色、法線、粗糙度餵給 three 的光照），陰影以朝太陽的第二道 DDA 解析計算。
// 兩者共用同一套 GLSL（ARMY）：哪些格子有人、每格的隨機抖動、每名士兵舉白旗或黑旗的程度。
// 座標：格子 (i, j) 的 i 向東（three +X）、j 向北（three −Z）；士兵面向南（three +Z，觀陣台方向）。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hook } from '../../engine/shaderlib.js';

export const WIN = 48;      // 近景網格窗口邊長（格）：57.6 m；2304 名士兵 × 1,492 三角形
const TOP = 3.6;            // 遠景盒子高度：舉起的旗子頂端 3.35 m＋飄動

// ---------------------------------------------------------------- 共用 GLSL
const ARMY = /* glsl */ `
uniform float uSp, uHalf, uTime, uStart, uStop;
uniform int uN, uPeriod, uAisle;
uniform sampler2D uZone;      // 電路區：r = 白旗舉起程度、g = 黑旗、b = 有人（1）或空地（0）
uniform ivec4 uZoneRect;      // i0, j0, 寬, 高
uniform ivec4 uWin;           // 近景窗口 i0, j0, 邊長, 啟用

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
vec3 cellCenter(ivec2 c) {
  return vec3(-uHalf + (float(c.x) + 0.5) * uSp + (hashc(c, 11) - 0.5) * 0.06, 0.0,
              uHalf - (float(c.y) + 0.5) * uSp + (hashc(c, 12) - 0.5) * 0.06);
}
bool occupied(ivec2 c) {
  if (c.x < 0 || c.y < 0 || c.x >= uN || c.y >= uN) return false;
  if (inRect(c, uZoneRect)) return texelFetch(uZone, c - uZoneRect.xy, 0).b > 0.5;
  ivec2 m = c - (c / uPeriod) * uPeriod;
  return m.x >= uAisle && m.y >= uAisle;   // 每個部件的西側與南側留通道
}
// 部件類型：中央 2×2 為 CPU（快速、隨機）；其餘依雜湊分成記憶體（逐列掃過）與一般運算（東西向時脈波）
int moduleType(ivec2 c) {
  ivec2 mi = c / uPeriod;
  if ((mi.x == 8 || mi.x == 9) && (mi.y == 8 || mi.y == 9)) return 1;
  return hashc(mi, 3) < 0.35 ? 2 : 0;
}
// 每名士兵的（白旗, 黑旗）舉起程度 0..1。電路區讀模擬結果；其餘為程序化的運算圖樣：
// 全陣啟動（uStart）時由中央 CPU 以 400 m/s 向外擴散，每個時脈每人換成新的隨機位元，換旗 0.35 s
vec2 cellFlags(ivec2 c) {
  if (inRect(c, uZoneRect)) return texelFetch(uZone, c - uZoneRect.xy, 0).rg;
  float lag = hashc(c, 7) * 0.25;   // 每個人的反應時間不同
  vec2 fromCpu = (vec2(c) - float(uN) * 0.5) * uSp;
  float t = uTime - uStart - length(fromCpu) / 400.0 - lag;
  if (t <= 0.0) return vec2(0.0);
  int type = moduleType(c);
  ivec2 lc = c - (c / uPeriod) * uPeriod;
  float rate = type == 1 ? 2.5 : (type == 2 ? 0.7 : 1.3);
  // 位元以區塊為單位一起換（CPU 3×3、記憶體 8×4 的「字」、一般運算 12×2），另有 12% 的人與區塊相反：
  // 遠看是一格格黑白馬賽克在閃動（每人獨立隨機的話，一個像素涵蓋多人時只會平均成一片灰）
  ivec2 key = type == 1 ? c / 3 : (type == 2 ? ivec2(c.x / 8, c.y / 4) : ivec2(c.x / 12, c.y / 2));
  float ph = type == 2 ? float(lc.y / 4) / 12.0 : (type == 0 ? float(lc.x / 12) / 10.0 : 0.0);
  float s = t * rate - ph;
  float k = floor(s);
  int ki = int(k);
  float cur = step(0.5, hashc(key, ki)), prev = step(0.5, hashc(key, ki - 1));
  if (hashc(c, ki + 77) < 0.12) cur = 1.0 - cur;
  if (hashc(c, ki + 76) < 0.12) prev = 1.0 - prev;
  float b = mix(prev, cur, smoothstep(0.0, min(0.35 * rate, 0.9), s - k));
  float up = smoothstep(0.0, 0.6, t) * (1.0 - smoothstep(0.0, 0.8, uTime - uStop - lag));
  return up * vec2(1.0 - b, b);
}
`;

// ---------------------------------------------------------------- 近景：網格士兵
const POSE = /* glsl */ `
uniform vec2 uShoulder, uHand;     // 肩、手（x 取絕對值，高度）
uniform float uRaise, uTilt, uFurl, uFlagX0, uFlagW;
uniform vec3 uPalette[9];
uniform float uRough[9];
uniform vec3 uTunics[4];
attribute float _part;
attribute float _seg;
attribute float aSide;             // 0 身體、+1 左臂與白旗、−1 右臂與黑旗
varying vec3 vAlbedo;
varying float vRough;
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1, 0, 0, 0, c, s, 0, -s, c); }
// 與 blender/scenes/human_computer/build.py 的 pose() 相同：手臂繞肩轉 uRaise·r；旗桿隨手移動並前傾 uTilt·r；
// 旗面寬度 mix(uFurl, 1, r)，舉起時隨風飄動
void poseLocal(inout vec3 p, inout vec3 n, vec2 fl, float phase) {
  if (abs(aSide) < 0.5) return;
  float r = aSide > 0.0 ? fl.x : fl.y;
  vec3 pivot = vec3(aSide * uShoulder.x, uShoulder.y, 0.0);
  vec3 hand = vec3(aSide * uHand.x, uHand.y, 0.0);
  mat3 Ra = rotX(uRaise * r);
  if (_seg < 0.5) { p = pivot + Ra * (p - pivot); n = Ra * n; return; }
  if (_part > 3.5) {
    float x0 = hand.x + uFlagX0;
    float w = (p.x - x0) / uFlagW;
    p.x = x0 + (p.x - x0) * mix(uFurl, 1.0, r);
    p.z += r * 0.07 * w * sin(9.0 * w - uTime * 5.0 + phase);
  }
  mat3 Rp = rotX(uTilt * r);
  p = pivot + Ra * (hand - pivot) + Rp * (p - hand);
  n = Rp * n;
}
// 第 gl_InstanceID 名士兵：窗口內的格子 → 世界座標與法線；格子沒人時整個士兵縮到地底一點（退化三角形不會被畫出）
vec3 soldierWorld(inout vec3 n, out ivec2 c) {
  c = uWin.xy + ivec2(gl_InstanceID % uWin.z, gl_InstanceID / uWin.z);
  vec3 p = position;
  poseLocal(p, n, cellFlags(c), hashc(c, 5) * 6.283);
  float yaw = (hashc(c, 13) - 0.5) * 0.14;
  mat3 Ry = mat3(cos(yaw), 0, -sin(yaw), 0, 1, 0, sin(yaw), 0, cos(yaw));
  p = Ry * p + cellCenter(c);
  n = Ry * n;
  if (uWin.w == 0 || !occupied(c)) p = vec3(0.0, -1.0e4, 0.0);
  return p;
}
`;

// ---------------------------------------------------------------- 遠景：格子 DDA
const TRACE = /* glsl */ `
uniform vec3 uSunW;                // 指向太陽
uniform float uPixAng;             // 每像素張角（rad）：距離 t 處的像素足跡 = t·uPixAng
uniform float uLod;                // 剖析用：< 0 依距離自動；0..1 強制幾何／體積的比例
uniform vec3 uPal[8];              // 遠景代理用色（戰袍另見 uTunicsF）：腿、漆甲、腰帶、頸、臉、頭髮、白旗、黑旗
uniform vec3 uTunicsF[4];
uniform vec4 uFlagLo, uFlagHi;     // 旗面（前移 z, 下緣 y, 上緣 y, 寬）放下／舉起
uniform sampler2D uDirtD, uDirtN, uDirtR;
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

// 身體依高度分段上色（與網格的部位對應）：腿、戰袍、甲裙、腰帶、胸甲、頸
vec3 torsoAlbedo(ivec2 c, float y) {
  if (y < 0.5) return uPal[0];
  if (y < 0.8) return uTunicsF[int(hashc(c, 21) * 4.0)];
  if (y < 0.99 || (y > 1.04 && y < 1.43)) return uPal[1];
  if (y <= 1.04) return uPal[2];
  return uPal[3];
}

struct Prim { float t; float a; vec3 c; vec3 n; float r; };
const Prim NONE = Prim(0.0, 0.0, vec3(0.0), vec3(0.0, 1.0, 0.0), 1.0);

// 射線段 [tLo, tHi] 落在高度帶 [y0, y1] 內的長度與中點（t 單位）
vec2 bandSpan(vec3 ro, vec3 rd, float tLo, float tHi, float y0, float y1) {
  float a = tLo, b = tHi;
  if (abs(rd.y) < 1e-6) { if (ro.y < y0 || ro.y > y1) return vec2(0.0, tLo); }
  else { float ta = (y0 - ro.y) / rd.y, tb = (y1 - ro.y) / rd.y; a = max(min(ta, tb), tLo); b = min(max(ta, tb), tHi); }
  return b > a ? vec2(b - a, 0.5 * (a + b)) : vec2(0.0, tLo);
}
// 體積模式（遠處，一個像素涵蓋好幾名士兵）：把人群當成均勻介質，覆蓋率 = 1 − exp(−密度 × 路徑)。
// 垂直圓柱（半徑 R）在間距 S 的格陣中，每公尺水平路徑的期望命中數 = 2R / S²；向下穿過頂面時再加面積比 πR² / S²
Prim volCyl(vec3 ro, vec3 rd, float tLo, float tHi, float y0, float y1, float R) {
  vec2 sp = bandSpan(ro, rd, tLo, tHi, y0, y1);
  float lxz = length(rd.xz);
  float aS = 1.0 - exp(-sp.x * lxz * 2.0 * R / (uSp * uSp));
  float tTop = rd.y < 0.0 ? (y1 - ro.y) / rd.y : -1.0;
  float aT = (tTop >= tLo && tTop < tHi) ? 3.14159 * R * R / (uSp * uSp) : 0.0;
  float a = 1.0 - (1.0 - aS) * (1.0 - aT);
  if (a < 0.003) return NONE;
  float fT = aT / max(aS + aT, 1e-6);
  // 等效法線：一群圓柱被看到的那半側，平均受光比例約為 ((π − α)cos α + sin α) / π（α：視線反方向與太陽的水平夾角），
  // 用「2 × 視線反方向 + 太陽方向」近似（α = 90° 時 0.45 vs 0.32、180° 時 0）；只用視線反方向的話側光時整片全黑
  vec3 side = normalize(-2.0 * vec3(rd.x, 0.0, rd.z) / max(lxz, 1e-6) + normalize(vec3(uSunW.x, 0.0, uSunW.z)));
  return Prim(mix(sp.y, tTop, fT), a, vec3(0.0), normalize(mix(side, vec3(0, 1, 0), fT)), 0.0);
}
Prim mixPrim(Prim g, Prim v, float m) {
  float wg = g.a * (1.0 - m), wv = v.a * m, w = wg + wv;
  if (w < 0.003) return NONE;
  return Prim((wg * g.t + wv * v.t) / w, w, (wg * g.c + wv * v.c) / w, normalize(wg * g.n + wv * v.n), (wg * g.r + wv * v.r) / w);
}

// 一格內的代理士兵（身體、頭、兩面旗）：近處以幾何求交（軟邊），遠處依 lodMix 漸變成體積模式，
// 避免格陣在畫面上產生摩爾紋。依 t 排序後前到後合成
float sunShadowVol(float y0, float flags);
// SH：以各表面自己的高度累積體積陰影（遠處一個像素混了旗子與身體，共用深度點的陰影會讓 3 m 高的旗子也被壓暗）
void shadeCell(ivec2 c, vec3 ro, vec3 rd, float tLo, float tHi, inout float T, inout vec3 A, inout vec3 N,
               inout float R, inout float AO, inout float SH, inout float tDepth) {
  vec3 C = cellCenter(c);
  vec2 fl = cellFlags(c);
  float m = lodMix(tLo, rd.y);
  Prim ps[4];
  int n = 0;
  // 身體：垂直圓柱 r 0.25、y 0.05..1.45（側面＋頂面）
  {
    Prim g = NONE;
    if (m < 0.999) {
      vec2 o2 = ro.xz - C.xz, d2 = rd.xz;
      float dd = max(dot(d2, d2), 1e-10);
      float tca = -dot(o2, d2) / dd;
      float dmin = length(o2 + d2 * tca);
      const float Rb = 0.25;
      float tt = dmin < Rb ? tca - sqrt(Rb * Rb - dmin * dmin) / sqrt(dd) : tca;
      float y = ro.y + rd.y * tt;
      float fw = uPixAng * max(tt, 0.05);
      float a = smoothstep(Rb + fw, Rb - fw, dmin) * smoothstep(-fw, fw, y - 0.05) * smoothstep(-fw, fw, 1.45 - y);
      vec2 q = o2 + d2 * tt;
      vec3 nn = vec3(q.x, 0.0, q.y) / max(length(q), 1e-4);
      if (rd.y < 0.0) {
        float tc = (1.45 - ro.y) / rd.y;
        float fwc = uPixAng * max(tc, 0.05);
        float ac = smoothstep(Rb + fwc, Rb - fwc, length(o2 + d2 * tc));
        if (ac > a) { a = ac; tt = tc; nn = vec3(0, 1, 0); }
      }
      if (a > 0.003 && tt > tLo - 0.3 && tt < tHi + 0.3) g = Prim(tt, a, vec3(0.0), nn, 0.0);
    }
    Prim v = NONE;
    if (m > 0.001) v = volCyl(ro, rd, tLo, tHi, 0.05, 1.45, 0.25);
    Prim p = mixPrim(g, v, m);
    if (p.a > 0.003) {
      float y = clamp(ro.y + rd.y * p.t, 0.0, 1.44);
      p.c = torsoAlbedo(c, y); p.r = y > 0.8 ? 0.4 : 0.85;
      ps[n++] = p;
    }
  }
  // 頭：球 r 0.115、中心 1.62 m；朝北（背面）與頂部是頭髮
  {
    Prim g = NONE;
    if (m < 0.999) {
      vec3 oc = ro - C - vec3(0.0, 1.62, 0.0);
      float tca = -dot(oc, rd);
      float d = length(oc + rd * tca);
      const float Rh = 0.115;
      float fw = uPixAng * max(tca, 0.05);
      float a = smoothstep(Rh + fw, Rh - fw, d);
      if (a > 0.003) {
        float tt = d < Rh ? tca - sqrt(Rh * Rh - d * d) : tca;
        vec3 nn = normalize(oc + rd * tt);
        g = Prim(tt, a, (nn.y > 0.35 || nn.z < -0.1) ? uPal[5] : uPal[4], nn, 0.55);
      }
    }
    Prim v = NONE;
    if (m > 0.001) {
      v = volCyl(ro, rd, tLo, tHi, 1.505, 1.735, 0.115);
      // 從南邊看到臉、從北邊看到後腦；頂面是頭髮
      float hair = mix(rd.z > 0.0 ? 0.8 : 0.3, 1.0, v.n.y);
      v.c = mix(uPal[4], uPal[5], hair); v.r = 0.55;
    }
    Prim p = mixPrim(g, v, m);
    if (p.a > 0.003) ps[n++] = p;
  }
  // 兩面旗：垂直矩形（法線 ±Z），白旗在 x 0..w、黑旗在 x −0.55..−0.55+w；寬度與高度依舉起程度內插
  for (int s = 0; s < 2; s++) {
    float r = s == 0 ? fl.x : fl.y;
    if (r < 0.02 || abs(rd.z) < 1e-5) continue;
    vec4 F = mix(uFlagLo, uFlagHi, r);
    vec3 nn = vec3(0.0, 0.0, rd.z > 0.0 ? -1.0 : 1.0);
    Prim g = NONE;
    if (m < 0.999) {
      float tf = (C.z + F.x - ro.z) / rd.z;
      vec3 P = ro + rd * tf;
      float x0 = C.x + (s == 0 ? 0.0 : -0.55);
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
    if (p.a > 0.003) { p.c = uPal[6 + s]; ps[n++] = p; }
  }
  for (int i = 1; i < 4; i++) {
    if (i >= n) break;
    for (int j = i; j > 0; j--) {
      if (ps[j - 1].t <= ps[j].t) break;
      Prim tmp = ps[j]; ps[j] = ps[j - 1]; ps[j - 1] = tmp;
    }
  }
  for (int i = 0; i < 4; i++) {
    if (i >= n) break;
    float w = T * ps[i].a;
    float y = ro.y + rd.y * ps[i].t;
    A += w * ps[i].c; N += w * ps[i].n; R += w * ps[i].r;
    AO += w * mix(0.45, 1.0, smoothstep(0.0, 2.2, y));   // 人群裡越低越暗（與網格士兵相同）
    SH += w * sunShadowVol(y, 1.0);
    T *= 1.0 - ps[i].a;
    if (tDepth < 0.0 && T < 0.5) tDepth = ps[i].t;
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

// 朝太陽的陰影：沿格子走最多 9 格（3.6 m 高的旗子在 22° 太陽下影長 ~9 m），遇到身體、頭或舉起的旗子即在陰影中
float sunShadow(vec3 p) {
  vec3 rd = uSunW;
  ivec2 c = cellAt(p);
  vec2 dg = vec2(rd.x, -rd.z);
  ivec2 stp = ivec2(dg.x >= 0.0 ? 1 : -1, dg.y >= 0.0 ? 1 : -1);
  vec2 tDelta = uSp / max(abs(dg), vec2(1e-6));
  float bx = -uHalf + float(c.x + (stp.x > 0 ? 1 : 0)) * uSp;
  float bz = uHalf - float(c.y + (stp.y > 0 ? 1 : 0)) * uSp;
  vec2 tMax = vec2(abs(rd.x) > 1e-6 ? (bx - p.x) / rd.x : 1e30, abs(rd.z) > 1e-6 ? (bz - p.z) / rd.z : 1e30);
  for (int it = 0; it < 9; it++) {
    if (occupied(c)) {
      vec3 C = cellCenter(c);
      vec2 o2 = p.xz - C.xz, d2 = rd.xz;
      float dd = max(dot(d2, d2), 1e-10);
      float tca = max(-dot(o2, d2) / dd, 0.0);
      if (length(o2 + d2 * tca) < 0.25 && p.y + rd.y * tca < 1.45) return 0.0;
      vec3 oc = p - C - vec3(0.0, 1.62, 0.0);
      float th = max(-dot(oc, rd), 0.0);
      if (length(oc + rd * th) < 0.115) return 0.0;
      vec2 fl = cellFlags(c);
      for (int s = 0; s < 2; s++) {
        float r = s == 0 ? fl.x : fl.y;
        if (r < 0.3 || abs(rd.z) < 1e-5) continue;
        vec4 F = mix(uFlagLo, uFlagHi, r);
        float tf = (C.z + F.x - p.z) / rd.z;
        if (tf <= 0.0) continue;
        vec3 P = p + rd * tf;
        float x0 = C.x + (s == 0 ? 0.0 : -0.55);
        if (P.x > x0 && P.x < x0 + F.w && P.y > F.y && P.y < F.z) return 0.0;
      }
    }
    if (p.y + rd.y * min(tMax.x, tMax.y) > TOP) break;
    if (tMax.x < tMax.y) { tMax.x += tDelta.x; c.x += stp.x; } else { tMax.y += tDelta.y; c.y += stp.y; }
  }
  return 1.0;
}

// 地面（與地面網格共用）：Poly Haven dirt，UV = Blender 世界 XY / 2 m，加大尺度明暗變化打散重複
void groundSurf(vec2 xz, vec2 dx, vec2 dy, out vec3 alb, out vec3 nW, out float rough) {
  vec2 uv = vec2(xz.x, -xz.y) * 0.5;
  vec2 gx = vec2(dx.x, -dx.y) * 0.5, gy = vec2(dy.x, -dy.y) * 0.5;
  alb = textureGrad(uDirtD, uv, gx, gy).rgb * mix(0.78, 1.12, fbm(vec3(xz * 0.025, 0.0), 3));
  vec3 tn = textureGrad(uDirtN, uv, gx, gy).xyz * 2.0 - 1.0;
  nW = normalize(vec3(tn.x, tn.z, -tn.y));
  rough = textureGrad(uDirtR, uv, gx, gy).g;
}

// 沿視線追蹤整個方陣；回傳 false 代表這個像素交給其他物件（地面網格、天空）
bool armyTrace(vec3 ro, vec3 rd, out vec3 alb, out vec3 nW, out float rough, out float shadow, out float ao,
               out vec3 hitW) {
  vec3 sd = vec3(abs(rd.x) < 1e-7 ? 1e-7 : rd.x, abs(rd.y) < 1e-7 ? 1e-7 : rd.y, abs(rd.z) < 1e-7 ? 1e-7 : rd.z);
  vec3 t0 = (vec3(-uHalf, 0.0, -uHalf) - ro) / sd, t1 = (vec3(uHalf, TOP, uHalf) - ro) / sd;
  vec3 tmn = min(t0, t1), tmx = max(t0, t1);
  float tN = max(max(tmn.x, tmn.y), max(tmn.z, 0.0)), tF = min(min(tmx.x, tmx.y), tmx.z);
  if (tN >= tF) return false;
  vec3 p = ro + rd * (tN + 1e-3);
  ivec2 c = clamp(cellAt(p), ivec2(0), ivec2(uN - 1));
  vec2 dg = vec2(rd.x, -rd.z);
  ivec2 stp = ivec2(dg.x >= 0.0 ? 1 : -1, dg.y >= 0.0 ? 1 : -1);
  vec2 tDelta = uSp / max(abs(dg), vec2(1e-7));
  float bx = -uHalf + float(c.x + (stp.x > 0 ? 1 : 0)) * uSp;
  float bz = uHalf - float(c.y + (stp.y > 0 ? 1 : 0)) * uSp;
  vec2 tMax = vec2((bx - ro.x) / sd.x, (bz - ro.z) / sd.z);
  float tGround = rd.y < 0.0 ? -ro.y / rd.y : 1e30;
  float T = 1.0, tPrev = tN, tDepth = -1.0, R = 0.0, AO = 0.0, SH = 0.0;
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
  vec3 gP = ro + rd * tGround;
  float sG = 1.0;
  if (ground && !groundInWin && T > 0.02) {
    vec3 ga, gn; float gr;
    // 貼圖梯度用解析的像素足跡（此處在分支內，dFdx 未定義）：沿視線方向拉長 1/|rd.y|
    vec2 hd = normalize(rd.xz + vec2(1e-6, 0.0));
    float fp = uPixAng * tGround;
    groundSurf(gP.xz, hd * fp / max(-rd.y, 0.02), vec2(-hd.y, hd.x) * fp, ga, gn, gr);
    wG = T;
    A += wG * ga; N += wG * gn; R += wG * gr;
    bool gOcc = occupied(cellAt(gP));
    AO += wG * (gOcc ? 0.55 : 1.0);
    float mG = lodMix(tGround, rd.y);
    // 體積陰影假設地面在人群之中；走道（寬 12 m，影長 ~6 m）大部分受光，取 1
    sG = mix(mG < 0.999 ? sunShadow(gP + vec3(0.0, 0.02, 0.0)) : 0.0, gOcc ? sunShadowVol(0.0, 1.0) : 1.0, mG);
  }
  // 走到次數上限仍未擋住（遠處、穿過頭頂與旗子之間的空隙）：剩下的視為漆甲色的人群
  if (capped && T > 0.02) {
    A += T * uPal[1]; N += T * vec3(0.0, 0.6, 0.0) - T * 0.8 * vec3(rd.x, 0.0, rd.z); R += T * 0.5; AO += T * 0.6;
    SH += T * 0.5;
    if (tDepth < 0.0) tDepth = tPrev;
    T = 0.0;
  }
  float wB = 1.0 - T;   // 士兵（代理）佔的權重
  float wsum = wB + wG;
  if (wsum < 0.5) return false;
  alb = A / wsum; rough = R / wsum; ao = AO / wsum;
  nW = normalize(N + vec3(0.0, 1e-4, 0.0));
  // 地面交點往鏡頭拉近（距離的 0.2%）：24 位元深度在 1 km 外的解析度約 0.6 m，否則會與同位置的地面網格 z-fighting
  hitW = tDepth >= 0.0 ? ro + rd * tDepth : gP - rd * (0.002 * tGround + 0.02);
  float sB = 1.0;
  if (wB > 0.02) {
    float th = tDepth >= 0.0 ? tDepth : tPrev;
    vec3 hp = ro + rd * th;
    float mB = lodMix(th, rd.y);
    sB = mix(mB < 0.999 ? sunShadow(hp + nW * 0.03) : 0.0, SH / wB, mB);
  }
  shadow = (wB * sB + wG * sG) / wsum;
  return true;
}
`;

// 空氣透視取天空色的方向：壓到地平線以上（引擎的 FOG 直接取視線方向，鏡頭在高空時遠方地面會融入地平線以下的暗藍）
const HAZE = /* glsl */ `
vec3 hazeDir(vec3 v) { v = normalize(v); v.y = max(v.y, 0.03); return normalize(v); }
`;
export function fixHaze(shader) {
  shader.fragmentShader = shader.fragmentShader
    .replace('void main() {', HAZE + 'void main() {')
    .replace('textureLod(uSkyCube, normalize(toFrag), 0.0)', 'textureLod(uSkyCube, hazeDir(toFrag), 0.0)');
}

// ---------------------------------------------------------------- 建構
// meta：public/scenes/human_computer/meta.json；zone：{ tex, rect: [i0, j0, w, h] }
export function createArmy({ meta, soldierGlb, zone, dirt, sunDir }) {
  const pal = (k) => new THREE.Color(...meta.palette[k].color);
  const arm = meta.arm;
  const U = {
    uSp: { value: meta.spacing }, uHalf: { value: meta.half }, uN: { value: meta.n_side },
    uPeriod: { value: meta.module + meta.aisle }, uAisle: { value: meta.aisle },
    uTime: { value: 0 }, uStart: { value: 1e9 }, uStop: { value: 1e9 },
    uZone: { value: zone.tex }, uZoneRect: { value: new THREE.Vector4(...zone.rect) },
    uWin: { value: new THREE.Vector4(0, 0, WIN, 1) },
    uShoulder: { value: new THREE.Vector2(arm.shoulder[0], arm.shoulder[1]) },
    uHand: { value: new THREE.Vector2(arm.hand[0], arm.hand[2]) },
    uRaise: { value: arm.raise }, uTilt: { value: arm.pole_tilt }, uFurl: { value: arm.furl },
    uFlagX0: { value: arm.flag.x0 }, uFlagW: { value: arm.flag.x1 - arm.flag.x0 },
    uPalette: { value: Object.keys(meta.palette).map(pal) },
    uRough: { value: Object.values(meta.palette).map((p) => p.rough) },
    uTunics: { value: meta.tunics.map((c) => new THREE.Color(...c)) },
    uTunicsF: { value: meta.tunics.map((c) => new THREE.Color(...c)) },
    uPal: { value: [7, 2, 8, 0, 0, 6, 4, 5].map(pal) },
    uSunW: { value: sunDir.clone() }, uPixAng: { value: 0.001 }, uLod: { value: -1 },
    uDirtD: { value: dirt.diff }, uDirtN: { value: dirt.nor }, uDirtR: { value: dirt.rough },
  };
  // 旗面代理：由與 vertex shader 相同的舉旗變換算出（放下：貼著身體；舉起：手前上方）。
  // 前移量上限 0.5 m、寬 0.55 m，讓代理旗留在自己的格子內（DDA 一次只看一格）
  const flagAt = (r) => {
    const ra = arm.raise * r, rp = arm.pole_tilt * r;
    const sy = arm.shoulder[1], hy = arm.hand[2];
    const hdy = hy - sy;
    const handY = sy + hdy * Math.cos(ra), handZ = hdy * Math.sin(ra);
    const lo = arm.flag.z0 - hy, hi = arm.flag.z1 - hy;
    return new THREE.Vector4(Math.min(handZ + Math.sin(rp) * (lo + hi) / 2, 0.5),
      handY + Math.cos(rp) * lo, handY + Math.cos(rp) * hi, 0.55 * (arm.furl + (1 - arm.furl) * r));
  };
  U.uFlagLo = { value: flagAt(0) };
  U.uFlagHi = { value: flagAt(1) };

  // 近景網格：身體＋兩臂合併，aSide 標示部位
  const parts = [['SoldierBody_L0', 0], ['SoldierArmW_L0', 1], ['SoldierArmB_L0', -1]].map(([name, side]) => {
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
  geo.instanceCount = WIN * WIN;

  const vertPatch = (shader, withNormal) => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + ARMY + POSE)
      .replace('#include <begin_vertex>', withNormal ? 'vec3 transformed = gSp;'
        : 'vec3 gN = vec3(0.0, 1.0, 0.0); ivec2 gC; vec3 transformed = soldierWorld(gN, gC);');
    if (withNormal) {
      shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        ivec2 gC;
        vec3 gSp = soldierWorld(objectNormal, gC);
        int gPart = int(_part + 0.5);
        vAlbedo = gPart == 1 ? uTunics[int(hashc(gC, 21) * 4.0)] : uPalette[gPart];
        vRough = uRough[gPart];`);
    }
  };
  const soldierMat = hook(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), null, (shader) => {
    vertPatch(shader, true);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', 'varying vec3 vAlbedo;\nvarying float vRough;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vAlbedo;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vRough;')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        { float hao = mix(0.45, 1.0, smoothstep(0.0, 2.2, vWPos.y));
          reflectedLight.indirectDiffuse *= hao; reflectedLight.indirectSpecular *= hao; }`);
    fixHaze(shader);
  }, 'hc-soldier');
  const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
  depthMat.onBeforeCompile = (shader) => vertPatch(shader, false);
  depthMat.customProgramCacheKey = () => 'hc-soldier-depth';
  const near = new THREE.Mesh(geo, soldierMat);
  near.customDepthMaterial = depthMat;
  near.frustumCulled = false;
  near.castShadow = near.receiveShadow = true;

  // 遠景盒子：只畫背面（鏡頭在盒內也有片段），實際表面由 armyTrace 決定
  const box = new THREE.BoxGeometry(2 * meta.half, TOP, 2 * meta.half);
  box.translate(0, TOP / 2, 0);
  const farMat = hook(new THREE.MeshStandardMaterial({ side: THREE.BackSide }), null, (shader) => {
    Object.assign(shader.uniforms, U);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', 'uniform mat4 projectionMatrix;\n' + ARMY + TRACE)   // three 只在 vertex shader 預先宣告
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        vec3 ddaAlb, ddaNW, ddaWPos; float ddaRough, ddaShadow, ddaAO;
        if (!armyTrace(cameraPosition, normalize(vWPos - cameraPosition), ddaAlb, ddaNW, ddaRough, ddaShadow, ddaAO, ddaWPos))
          discard;
        vec3 ddaView = -(viewMatrix * vec4(ddaWPos, 1.0)).xyz;
        { vec4 clip = projectionMatrix * viewMatrix * vec4(ddaWPos, 1.0); gl_FragDepth = clip.z / clip.w * 0.5 + 0.5; }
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
        reflectedLight.indirectDiffuse *= ddaAO; reflectedLight.indirectSpecular *= ddaAO;`);
    fixHaze(shader);
  }, 'hc-far');
  const far = new THREE.Mesh(box, farMat);
  far.frustumCulled = false;

  // 地面：與遠景共用 groundSurf；方陣內（有士兵的格子）環境光遮蔽 0.55，與遠景一致
  // 方陣範圍內（近景窗口除外）不畫：那裡的地面由遠景的 DDA 畫（含解析陰影）。兩者同時畫的話，3 km 外 24 位元深度
  // 只剩 5~20 m 的解析度，地面網格會蓋過 DDA 的士兵（實測高空鏡頭出現整塊整塊沒有士兵的區域）
  const groundMat = hook(new THREE.MeshStandardMaterial(), null, (shader) => {
    Object.assign(shader.uniforms, U);
    shader.fragmentShader = shader.fragmentShader
      .replace('//__MAT_DECL__', ARMY + TRACE)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (abs(vWPos.x) < uHalf && abs(vWPos.z) < uHalf && !(uWin.w > 0 && inRect(cellAt(vWPos), ivec4(uWin.xy, uWin.zz))))
          discard;`)
      .replace('#include <color_fragment>', `vec3 gAlb, gNW; float gRough;
        groundSurf(vWPos.xz, dFdx(vWPos.xz), dFdy(vWPos.xz), gAlb, gNW, gRough);
        diffuseColor.rgb = gAlb;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gNW, 0.0)).xyz);')
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        if (occupied(cellAt(vWPos))) { reflectedLight.indirectDiffuse *= 0.55; reflectedLight.indirectSpecular *= 0.55; }`);
    fixHaze(shader);
  }, 'hc-ground');
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2), groundMat);
  ground.receiveShadow = true;
  ground.name = 'Ground';

  // 近景窗口：鏡頭前方（窗口中心在鏡頭前 WIN/2 − 8 格），並夾在方陣內，從觀陣台看出去時涵蓋最前面幾十排
  const fwd = new THREE.Vector3();
  function update(camera, time, pixAng) {
    U.uTime.value = time;
    U.uPixAng.value = pixAng;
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
  }

  return { near, far, ground, U, update };
}

// ---------------------------------------------------------------- JS 端的格子查詢（碰撞、點選士兵）
export function gridHelpers(meta, zone) {
  const { spacing: S, half: H, n_side: N, aisle } = meta;
  const period = meta.module + meta.aisle;
  const [zi0, zj0, zw, zh] = zone.rect;
  const occupied = (i, j) => {
    if (i < 0 || j < 0 || i >= N || j >= N) return false;
    if (i >= zi0 && j >= zj0 && i < zi0 + zw && j < zj0 + zh) return zone.occ[(j - zj0) * zw + (i - zi0)] > 0;
    return i % period >= aisle && j % period >= aisle;
  };
  const center = (i, j) => new THREE.Vector3(-H + (i + 0.5) * S, 0, H - (j + 0.5) * S);
  const cellOf = (x, z) => [Math.floor((x + H) / S), Math.floor((H - z) / S)];
  return { occupied, center, cellOf };
}
