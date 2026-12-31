// 天空的純數學部分（CPU 端，不含材質）：太陽擺放距離、飛星縮小、遮擋順序、大氣密度與冰晶、煙雲、折射、星空自轉、巨日暈染。
// 兩個後端的天空（sky.js、sky_gpu.js）共用。
import * as THREE from 'three';

// 太陽本體的擺放距離：地形是半寬 6.7 km 的方形，自由視角站在一角看對角最遠 19.0 km，球面最近點須在此之外；
// 三顆依真實遠近分層。深度寫在最遠處，不受 camera.far 限制
export const SUN_DISTANCES = [24000, 36000, 48000];

// 飛星：太陽遠到看不見外層氣體時，只剩一個亮核（原著設定）。距離（模擬單位）由 FLY_NEAR 到 FLY_FAR 之間，畫出的視半徑
// 由真實值平滑縮到 CORE（1080p、14 mm 鏡頭下直徑約 3 px）；照度、溫度與天空仍用真實值。
// 即時推演的 state 帶有真實距離 dist（太陽半徑隨質量改變，不能由視半徑反推）；影片資料沒有這個欄位，三顆太陽半徑都是 R_SUN，由視半徑反推
const R_SUN = 0.02, FLY_NEAR = 1.0, FLY_FAR = 1.6;   // R_SUN 同 sim/sky.py；FLY_NEAR 同 simulate.py 的 R_FAR
const CORE = THREE.MathUtils.degToRad(0.09);
// 真實視半徑大於 GIANT 的太陽是巨日（同紀元判定），不縮小：質量約 6.3 以上時，起點由 FLY_NEAR 延到視半徑降為 GIANT 的距離，終點等比例延後
const GIANT = THREE.MathUtils.degToRad(5);
export const flying = (ang, dist = R_SUN / Math.sin(ang)) => {
  const from = Math.max(1, dist * Math.sin(ang) / Math.sin(GIANT) / FLY_NEAR);
  return THREE.MathUtils.smoothstep(dist, FLY_NEAR * from, FLY_FAR * from);
};
export function drawnRadius(ang, dist) {
  return ang * Math.pow(CORE / ang, flying(ang, dist));   // 對數內插：每段距離縮小的比例均勻
}
// 第 k 顆太陽是否比第 i 顆近（同距離時編號小的算近）。半徑都相同時視半徑大者就是近者
export const isNearer = ({ ang, dist }, k, i) => (dist ? dist[k] < dist[i] : ang[k] > ang[i]) || ((dist ?? ang)[k] === (dist ?? ang)[i] && k < i);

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
