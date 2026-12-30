// 天空：三顆太陽各自查 Blender 多重散射天空 LUT（blender/export_sky_lut.py）後疊加，
// 再加星空（只在鏡頭直視時）與夜間氣輝，並依溫度與仰角疊加四項寫實大氣光學：
//   1. 極寒冰晶（22° 暈、幻日、光柱）＋深度冰封大氣凝結塌縮（散射／氣輝／霧化衰退、星點轉銳利銀白）
//   2. 巨日地平線折射壓扁、跨氣柱色溫差、日冕流線，以及高溫炙烤後的高空水汽煙雲與焦土紅光底照
//   3. 多星色溫分層（藍星冷青暮光、橘星暖琥珀暮光）
//   4. 飛星高星等前向散射微暈（與背景恆星區隔）
import * as THREE from 'three';

const SKY_GLSL = /* glsl */ `
precision highp sampler3D;
uniform sampler3D uLut;
uniform vec3 uSunDir[3];
uniform vec3 uSunTint[3];
uniform vec3 uSunCol[3];     // 各太陽本色（雙色暮光、冰晶、飛星微暈用）
uniform float uSunGain[3];
uniform float uSunFly[3];    // 各太陽的飛星程度 0~1
uniform float uGlow;
uniform float uStars;
uniform mat3 uStarRot;       // 地平座標 → 慣性座標（星空固定在慣性座標，隨行星自轉轉動）
uniform float uCamView;      // 1 = 鏡頭直視（加星空、光學細節、氣輝 ×0.4）；0 = 照明用 cube map
uniform float uNElev, uEMin, uPow;
uniform float uAtmo;         // 大氣密度 0.18~1.0（極寒大氣凝結塌縮）
uniform float uFreeze;       // 深度冰封程度 0~1（星點銳利銀白）
uniform float uIce;          // 懸浮冰晶光學強度 0~1
uniform float uFlyHalo;      // 飛星前向散射微暈開關 0~1
uniform float uEmber;        // 炙烤高空煙雲強度 0~1
uniform float uNight;        // 夜間程度 0~1（煙雲由焦土自下而上照紅）
uniform float uTime;         // 時間 [s]（煙雲與日冕緩動）
uniform float uSunAtmo;      // 巨日日冕流線開關 0~1
uniform float uDual;         // 多星冷暖色溫對比開關 0~1
varying vec3 vDir;
const float PI = 3.14159265;

vec3 skyOne(vec3 d, vec3 s) {
  float es = max(asin(clamp(s.y, -1.0, 1.0)), uEMin);
  float ev = asin(clamp(d.y, -1.0, 1.0));
  vec2 dh = d.xz, sh = s.xz;
  float daz = (dot(dh, dh) < 1e-8 || dot(sh, sh) < 1e-8) ? 0.0 : acos(clamp(dot(normalize(dh), normalize(sh)), -1.0, 1.0));
  float kf = (uNElev - 1.0) * pow(clamp((es - uEMin) / (PI * 0.5 - uEMin), 0.0, 1.0), 1.0 / uPow);
  return texture(uLut, vec3(0.5 + daz / (2.0 * PI), ev / PI + 0.5, (kf + 0.5) / uNElev)).rgb;
}
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) { return vec3(hash13(p), hash13(p + 19.19), hash13(p + 47.7)); }
float hash12(vec2 p) { vec3 a = fract(vec3(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
float vn2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y); }
float fb2_2(vec2 p) { return 0.65 * vn2(p) + 0.35 * vn2(p * 2.13 + 7.3); }
float fb2_3(vec2 p) { return 0.55 * vn2(p) + 0.30 * vn2(p * 2.09 + 7.3) + 0.15 * vn2(p * 4.27 + 15.1); }
// 星星：把天球附近的 3D 格點投影到視線上，以「像素」為單位畫成固定大小的點（半徑 ~0.8 px，不隨解析度或鏡頭變成光斑，
// 也不會小於一個像素而閃爍）。深度冰封大氣變薄時核心更銳利、偏冷峻銀白
vec3 stars(vec3 d) {
  vec3 x = d * 140.0, n = floor(x), acc = vec3(0.0);
  float px = max(length(fwidth(d)) * 0.7, 1e-5);
  float sharp = 1.6 + 0.55 * uFreeze;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 g = n + vec3(i, j, k); float h = hash13(g + 101.0);
    if (h < 0.965) continue;
    vec3 q = g + hash33(g);
    if (abs(length(q) - 140.0) > 0.5) continue;
    float r = length(normalize(q) - d) / px;
    float F = min(pow((h - 0.965) / 0.035 + 1e-4, -0.667), 18.0), t = hash13(g + 7.0);
    vec3 sc = mix(vec3(1.0, 0.72, 0.5), vec3(0.65, 0.8, 1.0), t);
    sc = mix(sc, vec3(0.92, 0.96, 1.0), 0.35 * uFreeze);
    acc += F * exp(-r * r * sharp) * sc;
  }
  return acc * (1.0 + 0.32 * uFreeze);
}
float vn(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fb(vec3 p) { return 0.5 * vn(p) + 0.25 * vn(p * 2.1 + 5.0) + 0.125 * vn(p * 4.3 + 9.0) + 0.0625 * vn(p * 8.7 + 3.0); }
// 銀河：斜跨天空的亮帶，中央有塵埃暗帶
vec3 galaxy(vec3 d) {
  float s = dot(d, normalize(vec3(0.55, 0.45, -0.7))), n = fb(d * 5.0);
  float band = exp(-pow((s + (n - 0.47) * 0.16) / 0.17, 2.0));
  float lane = smoothstep(0.42, 0.62, fb(d * 9.0 + 20.0)) * exp(-pow(s / 0.07, 2.0));
  return mix(vec3(0.55, 0.65, 0.95), vec3(0.95, 0.88, 0.82), band * band) * band * (0.35 + 1.3 * n) * (1.0 - 0.45 * lane);
}
uniform vec4 uDust;        // 近地沙塵：x = 地面消光係數（1/m）、y = 標高（m）、z = 鏡頭高度、w = 染色比例
uniform vec3 uDustTint;
uniform float uKnee;       // 曝光後亮度 1 對應的場景亮度（1 / 曝光）
uniform float uHaze[3];    // 懸浮微粒主導天空的程度 0~1（見 setLook）
uniform float uSunAng[3];  // 視半徑（rad）
uniform vec3 uHazeCol[3];  // 微粒散射光的顏色（亮度 1）
// 太陽很近時的天空：LUT 是點狀太陽、乾淨大氣（Rayleigh 主導，偏藍）。揚塵的 Mie 散射幾乎與波長無關，天空改成陽光本身的
// 顏色（白～淡黃）且更亮；前向散射的日暈由圓盤邊緣算起，寬度隨視半徑變大。遠離太陽的一側微粒散射較弱，留一點藍
vec3 hazy(vec3 c, vec3 d, int i) {
  float th = acos(clamp(dot(d, uSunDir[i]), -1.0, 1.0)), a = uSunAng[i];
  // 貼近地平線時直射光穿過長氣柱被消光，日暈由圓盤露出開始、到仰角 20° 才全亮（自轉每幀 2~5°，太窄會在日出時跳亮）
  float up = smoothstep(-a, 0.35, asin(clamp(uSunDir[i].y, -1.0, 1.0)));
  float au = 10.0 * uSunGain[i] * up * exp(-max(th - a, 0.0) / (2.5 * a + 0.14))   // 10：LUT 在太陽旁的亮度量級（每單位 gain）
    * smoothstep(-0.08, 0.02, d.y);   // 地平線以下是地面反光，日暈不可漏進照明 cube map 的下半球
  float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return mix(c, uHazeCol[i] * (y * (1.0 + 0.4 * up) + au), uHaze[i] * (1.0 - 0.35 * smoothstep(0.9, 2.4, th)));
}
// 雙色曙光與冷暖交界：單色地球 LUT 在地平線固定偏暖，對藍白星（S3）與橘紅星（S2）同時在低空時，把靠近太陽低空的散射色溫
// 往各恆星本色推移，保留藍星的冷青暮光與橘星的琥珀暮光
vec3 starTint(vec3 d, int i) {
  vec3 base = uSunTint[i];
  if (uDual <= 0.001) return base;
  float low = smoothstep(0.45, -0.05, uSunDir[i].y);
  float nearSun = 0.35 + 0.65 * pow(max(dot(d, uSunDir[i]), 0.0), 2.0);
  vec3 pure = uSunCol[i] / max(dot(uSunCol[i], vec3(0.2126, 0.7152, 0.0722)), 0.25) * dot(base, vec3(0.2126, 0.7152, 0.0722));
  return mix(base, pure, uDual * (0.35 + 0.48 * low) * nearSun);
}
vec3 skyAll(vec3 d) {
  vec3 c = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    vec3 s = skyOne(d, uSunDir[i]) * starTint(d, i) * uSunGain[i] * uAtmo;
    c += uHaze[i] > 0.0 ? hazy(s, d, i) : s;
  }
  // 太陽周圍的散射光在曝光後遠超過白：對數壓縮（保色相），讓巨日的圓盤從光暈裡分得出來
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722)) / uKnee;
  if (l > 0.5) c *= (0.5 + 0.22 * log(1.0 + (l - 0.5) / 0.22)) / l;
  return c;
}
// 巨日外圍的微弱金色日冕流線（只在鏡頭直視、巨日露出地平線時）
vec3 corona(vec3 d) {
  if (uSunAtmo <= 0.001) return vec3(0.0);
  float hor = smoothstep(-0.01, 0.04, d.y);
  if (hor <= 0.0) return vec3(0.0);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float a = uSunAng[i], big = smoothstep(0.044, 0.095, a);
    if (big <= 0.001) continue;
    vec3 s = uSunDir[i];
    float up = smoothstep(-a, 0.12, s.y);
    if (up <= 0.001) continue;
    float th = acos(clamp(dot(d, s), -1.0, 1.0));
    if (th < a * 0.92 || th > a * 3.0) continue;
    vec3 t1 = normalize(cross(abs(s.y) < 0.98 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), s));
    vec3 t2 = cross(s, t1);
    float phi = atan(dot(d, t2), dot(d, t1));
    float ray = 0.48 + 0.26 * sin(phi * 5.0 + 0.8 + uTime * 0.07)
      + 0.16 * cos(phi * 9.0 - 1.4 - uTime * 0.05) + 0.10 * sin(phi * 15.0 + 2.3);
    ray = pow(clamp(ray, 0.0, 1.0), 1.8);
    float rad = exp(-max(th - a, 0.0) / (a * (0.34 + 0.58 * ray))) * smoothstep(a * 0.95, a * 1.04, th);
    acc += uHazeCol[i] * vec3(1.18, 0.88, 0.52) * (0.34 * uKnee * big * up * uSunAtmo * rad * (0.18 + 1.05 * ray));
  }
  return acc * hor;
}
// 冰晶光學（22° 暈、左右幻日、垂直光柱）＋飛星前向散射微暈（只在鏡頭直視、地平線以上）
vec3 iceAndFly(vec3 d) {
  float hor = smoothstep(-0.02, 0.05, d.y);
  if (hor <= 0.0) return vec3(0.0);
  vec3 acc = vec3(0.0);
  vec2 dh = normalize(d.xz + 1e-6);
  float veil = -1.0;   // 延遲計算：只有真正落在冰晶光學範圍內的像素才取樣雜訊
  for (int i = 0; i < 3; i++) {
    vec3 s = uSunDir[i];
    float el = s.y, up = smoothstep(-0.06, 0.12, el);
    if (up <= 0.001 || uSunGain[i] <= 1e-5) continue;
    float cTh = clamp(dot(d, s), -1.0, 1.0);
    vec3 sc = mix(vec3(1.0), uSunCol[i], 0.72);
    // 1. 飛星高星等前向散射微暈：cos(0.25) ≈ 0.9689，範圍外免算 acos／exp
    if (uFlyHalo > 0.001 && uSunFly[i] > 0.01 && cTh > 0.968) {
      float th = acos(cTh);
      float rel = clamp(uSunGain[i] / 0.0015, 0.25, 1.4);
      float au = (0.48 * exp(-th / 0.014) + 0.11 * exp(-th / 0.052)) * uSunFly[i] * up * uFlyHalo;
      acc += sc * (uKnee * (0.30 + 0.70 * uAtmo) * rel * au);
    }
    // 2. 降溫懸浮冰晶：先以點積快篩是否在 22° 暈、幻日或光柱範圍內，避免全畫面跑三角函數
    if (uIce > 0.001) {
      bool inRing = cTh > 0.80 && cTh < 0.945;
      float dEl = d.y - el;
      float lowSun = smoothstep(0.55, 0.06, el);
      float hCos = (lowSun > 0.001 && dot(s.xz, s.xz) > 1e-6) ? clamp(dot(dh, normalize(s.xz)), -1.0, 1.0) : -1.0;
      bool inDog = lowSun > 0.001 && abs(dEl) < 0.16 && hCos > 0.84 && hCos < 0.96;
      bool inPil = lowSun > 0.001 && dEl > -0.22 && dEl < 0.55 && hCos > 0.996;
      if (!inRing && !inDog && !inPil) continue;
      if (veil < 0.0) {
        vec2 iuv = d.xz / (d.y + 0.24) * 0.55;
        veil = 0.42 + 0.58 * smoothstep(0.28, 0.76, fb2_2(iuv + vec2(uTime * 0.004, -uTime * 0.002)));
      }
      float w = smoothstep(0.0, 0.0007, uSunGain[i]) * (0.32 + 0.68 * clamp(uSunGain[i] / 0.003, 0.0, 1.0)) * up * uIce * veil;
      if (inRing) {
        float th = acos(cTh);
        float innerCut = smoothstep(0.352, 0.379, th);
        vec3 disp = vec3(exp(-pow((th - 0.379) / 0.018, 2.0)),
                         exp(-pow((th - 0.384) / 0.021, 2.0)),
                         exp(-pow((th - 0.390) / 0.025, 2.0))) * innerCut;
        vec3 ring = mix(vec3(disp.g), disp, 0.32);
        float skirt = 0.32 * smoothstep(0.370, 0.392, th) * exp(-max(th - 0.392, 0.0) / 0.065);
        acc += (ring * 0.048 + vec3(skirt * 0.048)) * sc * (uKnee * w);
      }
      if (inDog || inPil) {
        float dAz = acos(hCos);
        vec3 extra = vec3(0.0);
        if (inDog) {
          float dogAz = 0.388 + 0.14 * el * el;
          vec3 dogRaw = vec3(exp(-pow((dAz - dogAz + 0.007) / 0.020, 2.0)),
                             exp(-pow((dAz - dogAz) / 0.026, 2.0)),
                             exp(-pow((dAz - dogAz - 0.012) / 0.036, 2.0))) * exp(-pow(dEl / 0.042, 2.0));
          extra += mix(vec3(dogRaw.g), dogRaw, 0.40) * 0.11;
        }
        if (inPil) {
          float pil = exp(-pow(dAz / 0.015, 2.0)) * exp(-abs(dEl) / (dEl > 0.0 ? 0.14 : 0.06))
            * smoothstep(0.010, 0.030, abs(dEl));
          extra += vec3(pil * 0.13);
        }
        acc += extra * sc * (uKnee * w * lowSun);
      }
    }
  }
  return acc * hor;
}
void main() {
  vec3 d = normalize(vDir);
  vec3 c = skyAll(d) + vec3(0.32, 0.42, 0.75) * uGlow * uAtmo * (1.0 - 0.6 * uCamView);
  // 高溫炙烤蒸發的高空煙雲（只在鏡頭直視、高溫時計算）：遮蔽部分星光，日落後被下方焦土餘燼由下而上照成暗紅
  float cld = 0.0;
  if (uCamView > 0.5 && uEmber > 0.001 && d.y > 0.0 && d.y < 0.95) {
    vec2 uv = d.xz / (d.y + 0.16) * 0.42;
    float n1 = fb2_3(uv + vec2(uTime * 0.012, uTime * 0.005));
    float n2 = vn2(uv * 2.5 - vec2(uTime * 0.018, -uTime * 0.008) + n1 * 0.65);
    cld = smoothstep(0.36, 0.78, n1 * 0.68 + n2 * 0.32) * smoothstep(0.0, 0.12, d.y) * smoothstep(0.95, 0.18, d.y) * uEmber;
  }
  if (uCamView > 0.5 && uStars > 0.0) {
    vec3 st = (stars(uStarRot * d) * 0.0018 + galaxy(uStarRot * d) * 0.0011 * smoothstep(0.04, 0.45, d.y)) * uStars;
    c += st * (1.0 - 0.85 * cld);
  }
  if (uCamView > 0.5) c += corona(d) + iceAndFly(d);
  if (cld > 0.001) {
    float nW = smoothstep(0.12, 0.72, uNight);
    float under = (1.0 - 0.62 * cld) * smoothstep(0.68, 0.04, d.y);
    vec3 nightCld = mix(vec3(0.05, 0.018, 0.012), vec3(1.15, 0.18, 0.03), under) * uKnee * (0.26 + 0.24 * uEmber);
    vec3 dayCld = c * vec3(0.90, 0.78, 0.68);
    c = mix(c, mix(dayCld, nightCld, nW), cld * (0.28 + 0.56 * nW));
  }
  // 沙塵層：往地平線光程變長，天空逐漸變成沙塵色；材質的空氣透視取 y = 0 的同一個顏色，地面與天空在地平線融合。
  // 照明用 cube map 的地平線以下維持 LUT 原值（地面反光，不改變照明）
  if (uCamView > 0.5 || d.y > -0.08) {
    float tau = uDust.x * uDust.y * exp(-uDust.z / uDust.y) / max(d.y, 1e-3) * exp(-8.0 * max(d.y, 0.0));   // 高仰角不混入地平線色（地平線亮很多，少量混入就成直條）
    vec3 h = skyAll(normalize(vec3(d.x, 0.04, d.z))) + vec3(0.32, 0.42, 0.75) * uGlow * uAtmo * 0.6;
    h = mix(h, dot(h, vec3(0.2126, 0.7152, 0.0722)) * uDustTint, uDust.w);
    c = mix(h, c, exp(-tau));
  }
  gl_FragColor = vec4(c, 1.0);
}`;

// 太陽本體：周邊減光（邊緣較暗、較紅）、米粒組織與黑子；畫在最遠處，被地形遮擋。亮度以曝光後的白為單位（uLevel），
// 小太陽維持刺眼的亮點，巨日壓低到看得見表面。低仰角有真實大氣折射壓扁、跨氣柱色溫差與下緣熱浪擾動
const SUN_VERT = `
uniform vec3 uSunCenter; uniform float uBig, uSunAtmo, uAtmo;
varying vec3 vN; varying vec3 vP; varying vec3 vW;
float refractR(float e) { return 0.0045 / (max(e, -0.02) + 0.095) * smoothstep(0.30, 0.04, e); }
void main() {
  vP = position; vN = normalize(mat3(modelMatrix) * position);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vec3 rel = w.xyz - cameraPosition;
  float k = uBig * uSunAtmo * uAtmo;
  if (k > 0.001) {
    float D = length(rel);
    vec3 dir = rel / D;
    float e = asin(clamp(dir.y, -1.0, 1.0));
    float e0 = asin(clamp(uSunCenter.y, -1.0, 1.0));
    // 低仰角大氣折射把下緣抬升得比上緣多，太陽相對中心垂直壓扁（仰角 > 17° 時精確為 0）
    float de = (refractR(e) - refractR(e0)) * k;
    float en = clamp(e + de, -1.55, 1.55);
    float ch = length(dir.xz);
    vec2 h = ch > 1e-6 ? dir.xz / ch : vec2(1.0, 0.0);
    rel = vec3(h.x * cos(en), sin(en), h.y * cos(en)) * D;
    w.xyz = cameraPosition + rel;
  }
  vW = rel;
  vec4 p = projectionMatrix * viewMatrix * w;
  gl_Position = p.xyww;
}`;
const SUN_FRAG = `
uniform vec3 uCol; uniform float uLevel, uBig, uT, uDustTau, uSunAtmo, uAtmo, uHot;
uniform vec4 uOcc[2];   // 較近的太陽：xyz = 方向、w = cos(視半徑)，沒有時 w = 2
varying vec3 vN; varying vec3 vP; varying vec3 vW;
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vn(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z); }
void main() {
  vec3 v = normalize(vW);
  // 日食：小太陽是加色混合，蓋不住後面的太陽，故由被遮的一方自己挖掉
  if (dot(v, uOcc[0].xyz) > uOcc[0].w || dot(v, uOcc[1].xyz) > uOcc[1].w) discard;
  float mu = clamp(-dot(normalize(vN), v), 0.0, 1.0);
  // 低仰角熱浪分層折射擾動（巨日貼近地平線時邊緣輕微水平波動）
  float lowBand = smoothstep(0.18, 0.01, v.y) * uBig * uSunAtmo * uAtmo;
  float mirage = lowBand * (0.045 + 0.045 * uHot) * (sin(v.y * 195.0 + uT * 2.4) * 0.65 + sin(v.y * 340.0 - uT * 3.7) * 0.35);
  float muEff = clamp(mu + mirage, 0.0, 1.0);
  vec3 limb = mix(vec3(1.0), pow(vec3(max(muEff, 0.02)), vec3(0.25, 0.45, 0.75)), uBig);
  float gran = vn(vP * 26.0 + uT * 0.4) * 0.6 + vn(vP * 60.0 - uT * 0.6) * 0.4, cell = vn(vP * 7.0 + 3.0) * 0.6 + vn(vP * 15.0) * 0.4;
  float surf = mix(1.0, (0.72 + 0.56 * gran) * mix(1.0, 0.45, smoothstep(0.72, 0.86, cell)) * (0.85 + 0.3 * cell), uBig);
  // 跨氣柱消光：低仰角下緣穿過厚重塵埃與氣層往熾紅推移（保住紅通道亮度、不暗過背後塵霧），上緣伸出濃塵呈金白
  float airLow = 1.0 / max(v.y + 0.055, 0.028);
  vec3 ext = exp(-vec3(0.35, 0.8, 1.7) * uDustTau / max(v.y + 0.06, 0.03));
  vec3 extCross = exp(-vec3(0.005, 0.075, 0.24) * airLow * smoothstep(0.24, 0.0, v.y) * uBig * uSunAtmo * uAtmo);
  // 巨日蓋掉背後的天空（alpha = uBig，預乘），小太陽維持加色
  gl_FragColor = vec4(mix(uCol, pow(uCol, vec3(1.5)), uBig) * uLevel * limb * surf * ext * extCross, uBig);
}`;

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;   // 永遠在最遠處
}`;

async function loadLut() {
  const [meta, buf] = await Promise.all([
    fetch('common/sky_lut.json').then((r) => r.json()),
    fetch('common/sky_lut.bin').then((r) => r.arrayBuffer()),
  ]);
  const { n_elev: N, width: W, height: H } = meta;
  const rgb = new Uint16Array(buf);
  const rgba = new Uint16Array(N * W * H * 4);
  const one = THREE.DataUtils.toHalfFloat(1);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    rgba[j] = rgb[i]; rgba[j + 1] = rgb[i + 1]; rgba[j + 2] = rgb[i + 2]; rgba[j + 3] = one;
  }
  const t = new THREE.Data3DTexture(rgba, W, H, N);
  t.type = THREE.HalfFloatType;
  t.format = THREE.RGBAFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return { tex: t, meta };
}

// 太陽本體的擺放距離：地形是半寬 6.7 km 的方形，自由視角站在一角看對角最遠 19.0 km，球面最近點須在此之外；
// 三顆依真實遠近分層。深度寫在最遠處，不受 camera.far 限制
const SUN_DISTANCES = [24000, 36000, 48000];

// 飛星：太陽遠到看不見外層氣體時，只剩一個亮核（原著設定）。距離（模擬單位）由 FLY_NEAR 到 FLY_FAR 之間，畫出的視半徑
// 由真實值平滑縮到 CORE（1080p、14 mm 鏡頭下直徑約 3 px）；照度、溫度與天空仍用真實值。
// 即時推演的 state 帶有真實距離 dist（太陽半徑隨質量改變，不能由視半徑反推）；影片資料沒有這個欄位，三顆太陽半徑都是 R_SUN，由視半徑反推
const R_SUN = 0.02, FLY_NEAR = 1.0, FLY_FAR = 1.6;   // R_SUN 同 sim/sky.py；FLY_NEAR 同 simulate.py 的 R_FAR
const CORE = THREE.MathUtils.degToRad(0.09);
// 真實視半徑大於 GIANT 的太陽是巨日（同紀元判定），不縮小：質量約 6.3 以上時，起點由 FLY_NEAR 延到視半徑降為 GIANT 的距離，終點等比例延後
const GIANT = THREE.MathUtils.degToRad(5);
const flying = (ang, dist = R_SUN / Math.sin(ang)) => {
  const from = Math.max(1, dist * Math.sin(ang) / Math.sin(GIANT) / FLY_NEAR);
  return THREE.MathUtils.smoothstep(dist, FLY_NEAR * from, FLY_FAR * from);
};
export function drawnRadius(ang, dist) {
  return ang * Math.pow(CORE / ang, flying(ang, dist));   // 對數內插：每段距離縮小的比例均勻
}
// 第 k 顆太陽是否比第 i 顆近（同距離時編號小的算近）。半徑都相同時視半徑大者就是近者
const isNearer = ({ ang, dist }, k, i) => (dist ? dist[k] < dist[i] : ang[k] > ang[i]) || ((dist ?? ang)[k] === (dist ?? ang)[i] && k < i);

// 極寒大氣凝結塌縮（相對密度 0.24~1.0）：深度冰封（temp < -0.82）時大氣漸趨稀薄，散射、氣輝與空氣透視同步衰減
export function atmoDensity(temp) {
  return 1 - 0.76 * THREE.MathUtils.smoothstep(-temp, 0.82, 1.22);
}
// 懸浮冰晶強度（0~1）：降溫結霜期（-0.30..-0.62）漸升，深度凝結時（-0.96..-1.24）隨大氣變薄而部分沉降
export function iceAmount(temp) {
  return THREE.MathUtils.smoothstep(-temp, 0.30, 0.62) * (1 - 0.72 * THREE.MathUtils.smoothstep(-temp, 0.96, 1.24));
}
// 炙烤高空煙雲強度（0~1）：地表進入酷熱熔岩區（temp 0.25..0.68）時水汽與煙塵升空
export function emberAmount(temp) {
  return THREE.MathUtils.smoothstep(temp, 0.25, 0.68);
}
// 地平線大氣折射抬升角（rad，仰角 > 17° 時為 0；同 SUN_VERT 的 refractR）
export function refractLift(elevRad) {
  return 0.0045 / (Math.max(elevRad, -0.02) + 0.095) * THREE.MathUtils.smoothstep(0.30 - elevRad, 0, 0.26);
}

// 地平座標（three.js：東 = +X、天頂 = +Y、北 = -Z）→ 慣性座標，與 sim/sky.py 的觀測者座標系相同
export function starMatrix({ omega, lat }, t, out) {
  const c = Math.cos(omega * t), s = Math.sin(omega * t), cl = Math.cos(lat), sl = Math.sin(lat);
  return out.set(-s, c * cl, c * sl, c, s * cl, s * sl, 0, sl, -cl);
}

// 懸浮微粒主導天空的程度（0 = 現在的藍天、1 = 白濛）。照度（恆紀元 ≈ 1，∝ 視半徑²）1.3 倍開始、5 倍（視直徑 ~12°）飽和；
// 地表酷熱（與沙塵的 hot 同區間附近）時熱對流揚塵，最多 0.6。兩者都是逐幀連續的模擬量，不看鏡頭或紀元名稱
function hazeAmount(flux, temp) {
  const big = THREE.MathUtils.smoothstep(flux, 1.3, 5), hot = 0.6 * THREE.MathUtils.smoothstep(temp, 0.25, 0.65);
  return 1 - (1 - big) * (1 - hot);
}
// 第 i 顆太陽實際照亮揚塵的程度：太陽露出地平線才照得到（仰角 -視半徑 → 6° 漸增），夜裡為 0。
// 不用 timeline 的 energy：它在 -1.5°~2° 之間由 0 到滿，太陽每幀升 2~5° 時會單幀跳變
export function sunHaze(state, i, temp) {
  const lit = THREE.MathUtils.smoothstep(Math.asin(THREE.MathUtils.clamp(state.sunDir[i].y, -1, 1)), -state.ang[i], 0.1);
  return hazeAmount(state.flux[i], temp) * lit * (1 - state.night);
}

export class Sky {
  static async create(meta) {
    const s = new Sky();
    await s.init(meta);
    return s;
  }

  async init(meta) {
    this.meta = meta;
    this.spin = meta.spin;
    const lut = await loadLut();
    const mk = (camView) => new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: SKY_GLSL, side: THREE.BackSide, depthWrite: false,
      uniforms: {
        uLut: { value: lut.tex }, uSunDir: { value: [0, 1, 2].map(() => new THREE.Vector3(0, 1, 0)) },
        uSunTint: { value: meta.sun_colors.map((c) => new THREE.Vector3(...c.map((x) => 0.4 + 0.6 * x))) },
        uSunCol: { value: meta.sun_colors.map((c) => new THREE.Vector3(...c)) },
        uSunGain: { value: [0, 0, 0] }, uSunFly: { value: [0, 0, 0] },
        uGlow: { value: 0 }, uStars: { value: 0 }, uStarRot: { value: new THREE.Matrix3() }, uCamView: { value: camView },
        uNElev: { value: lut.meta.n_elev }, uEMin: { value: lut.meta.e_min }, uPow: { value: lut.meta.power },
        uDust: { value: new THREE.Vector4(0, 80, 0, 0) }, uDustTint: { value: new THREE.Vector3(1, 1, 1) }, uKnee: { value: 1 },
        uHaze: { value: [0, 0, 0] }, uSunAng: { value: [0, 0, 0] }, uHazeCol: { value: [0, 1, 2].map(() => new THREE.Vector3(1, 1, 1)) },
        uAtmo: { value: 1 }, uFreeze: { value: 0 }, uIce: { value: 0 }, uFlyHalo: { value: 1 },
        uEmber: { value: 0 }, uNight: { value: 0 }, uTime: { value: 0 }, uSunAtmo: { value: 1 }, uDual: { value: 1 },
      },
    });
    this.domeMat = mk(1);
    this.cubeMat = mk(0);
    this.cubeMat.uniforms = { ...this.domeMat.uniforms, uCamView: { value: 0 } };  // 共用太陽狀態
    const geo = new THREE.SphereGeometry(1, 48, 24);
    this.dome = new THREE.Mesh(geo, this.domeMat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -1;
    // 照明／空氣透視用的低解析度 cube map（天空平滑、不含星點）
    this.cubeScene = new THREE.Scene();
    this.cubeScene.add(new THREE.Mesh(geo, this.cubeMat));
    this.cubeRT = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cubeCam = new THREE.CubeCamera(0.1, 10, this.cubeRT);
    // 太陽本體：深度寫在最遠處（SUN_VERT），被地形遮擋；亮度見 setLook
    this.suns = meta.sun_colors.map((c) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32),
        new THREE.ShaderMaterial({ vertexShader: SUN_VERT, fragmentShader: SUN_FRAG, transparent: true, blending: THREE.CustomBlending,
          blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
          depthWrite: false, uniforms: { uCol: { value: new THREE.Vector3(...c) }, uLevel: { value: 40 }, uBig: { value: 0 }, uT: { value: 0 },
            uDustTau: { value: 0 }, uSunCenter: { value: new THREE.Vector3(0, 1, 0) }, uSunAtmo: { value: 1 }, uAtmo: { value: 1 }, uHot: { value: 0 },
            uOcc: { value: [new THREE.Vector4(0, 0, 0, 2), new THREE.Vector4(0, 0, 0, 2)] } } }));
      m.frustumCulled = false;
      return m;
    });
  }

  addTo(scene) {
    scene.add(this.dome, ...this.suns);
  }

  // 換掉三顆太陽的顏色（線性 RGB）；null = 場景資料的顏色。照明 cube 的材質與天空共用同一組 uniform，會一起更新
  setSunColors(colors) {
    (colors ?? this.meta.sun_colors).forEach((c, i) => {
      this.domeMat.uniforms.uSunTint.value[i].set(...c.map((x) => 0.4 + 0.6 * x));
      this.domeMat.uniforms.uSunCol.value[i].set(...c);
      this.suns[i].material.uniforms.uCol.value.set(...c);
    });
  }

  // 觀測者的自轉角速度與緯度 { omega, lat }，須與計算太陽方位的 horizon() 相同，星空才會固定在慣性座標；null = 場景資料的觀測者
  setSpin(spin) { this.spin = spin ?? this.meta.spin; }

  update(state, camera) {
    const u = this.domeMat.uniforms, drawn = [0, 1, 2].map((i) => drawnRadius(state.ang[i], state.dist?.[i]));
    starMatrix(this.spin, state.t, u.uStarRot.value);
    for (let i = 0; i < 3; i++) {
      u.uSunDir.value[i].copy(state.sunDir[i]);
      u.uSunGain.value[i] = this.meta.sky_gain * Math.min(state.flux[i], 60);
      u.uSunFly.value[i] = flying(state.ang[i], state.dist?.[i]);
      const nearer = [0, 1, 2].filter((k) => k !== i && isNearer(state, k, i));
      const D = SUN_DISTANCES[nearer.length], r = D * Math.sin(drawn[i]);   // 球的視半徑 = asin(r / D)
      this.suns[i].material.uniforms.uOcc.value.forEach((v, j) => {
        const k = nearer[j];
        if (k === undefined) v.set(0, 0, 0, 2); else v.set(...state.sunDir[k], Math.cos(drawn[k]));
      });
      this.suns[i].material.uniforms.uSunCenter.value.copy(state.sunDir[i]);
      this.suns[i].position.copy(state.sunDir[i]).multiplyScalar(D).add(camera.position);
      this.suns[i].scale.setScalar(r);
    }
    u.uGlow.value = this.meta.night_glow * state.night;
    // 平方：晨昏時天空還亮，星星與銀河不該明顯。再依地平線上太陽的總照度（恆紀元 = 1）淡出：
    // 飛星期照度 0.03 以下幾乎全亮，0.12 以上看不見
    const lit = (state.energy[0] + state.energy[1] + state.energy[2]) / this.meta.sun_light_gain;
    u.uStars.value = 8 * state.night * state.night * (1 - THREE.MathUtils.smoothstep(lit, 0.02, 0.12));
    this.dome.position.copy(camera.position);
    this.dome.scale.setScalar(camera.far * 0.9);
  }

  // 外觀（曝光決定後、renderCube 之前呼叫）：exposure = 色調映射的曝光、time = 秒、
  // dust = { sigma, height, mix, tint, haze, thin, ice, flyHalo, ember, sunAtmo, dual }
  setLook(state, camera, exposure, time, dust) {
    const u = this.domeMat.uniforms;
    const thin = dust.thin ?? 1;
    const rho = 1 - thin * (1 - atmoDensity(state.temp));
    const freeze = thin * THREE.MathUtils.smoothstep(-state.temp, 0.82, 1.22);
    const hot = THREE.MathUtils.smoothstep(state.temp, 0.25, 0.65);
    u.uKnee.value = 1 / exposure;
    u.uDust.value.set(dust.sigma, dust.height, Math.max(camera.position.y, 0), dust.mix);
    u.uDustTint.value.copy(dust.tint);
    u.uAtmo.value = rho;
    u.uFreeze.value = freeze;
    u.uIce.value = (dust.ice ?? 1) * iceAmount(state.temp);
    u.uFlyHalo.value = dust.flyHalo ?? 1;
    u.uEmber.value = (dust.ember ?? 1) * emberAmount(state.temp);
    u.uNight.value = state.night;
    u.uTime.value = time;
    u.uSunAtmo.value = dust.sunAtmo ?? 1;
    u.uDual.value = dust.dual ?? 1;
    for (let i = 0; i < 3; i++) {
      u.uHaze.value[i] = dust.haze * sunHaze(state, i, state.temp);
      u.uSunAng.value[i] = state.ang[i];
      // 陽光色 × 沙塵的淡黃反照率 × 低仰角長氣柱的消光（氣柱長度為天頂的倍數，Kasten-Young 在地平線約 38，圓盤與多重散射使有效值小得多，取上限 10）
      const el = Math.max(state.sunDir[i].y, 0), air = Math.min(1 / (el + 0.06), 10) - 1, t = u.uSunTint.value[i], h = u.uHazeCol.value[i];
      h.set(t.x * 1.1, t.y * Math.exp(-0.05 * air), t.z * 0.92 * Math.exp(-0.14 * air));
      h.divideScalar(0.2126 * h.x + 0.7152 * h.y + 0.0722 * h.z);
      const m = this.suns[i].material.uniforms;
      // 視半徑 1.5°~4.5° 之間由亮點過渡到看得見表面的巨日
      const big = THREE.MathUtils.smoothstep(THREE.MathUtils.radToDeg(state.ang[i]), 1.5, 4.5);
      m.uBig.value = big;
      // 飛星縮成幾個像素，亮度提高才不會被暗角與消光壓成普通星點
      m.uLevel.value = THREE.MathUtils.lerp(THREE.MathUtils.lerp(30, 120, flying(state.ang[i], state.dist?.[i])), 6, big) / exposure;
      m.uT.value = time;
      m.uDustTau.value = dust.sigma * dust.height * 1.5;
      m.uSunAtmo.value = dust.sunAtmo ?? 1;
      m.uAtmo.value = rho;
      m.uHot.value = hot;
    }
  }

  renderCube(renderer) {
    this.cubeCam.update(renderer, this.cubeScene);
    return this.cubeRT.texture;
  }
}
