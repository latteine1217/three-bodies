// 太空視角的常數與純計算（CPU 端，不含材質）：軌跡頂點、太陽顯示亮度。零 three.js 依賴，可在 node 測。
import { T_RANGE, blackbody } from './nbody.js';

const N_BODY = 4;
// 真實比例下太陽只有幾個像素，藝術化放大。行星最近掠過太陽 0.112，放大後（0.05 + 0.015）仍不相碰
export const SUN_SCALE = 2.5;
export const PLANET_COLOR = [0.45, 0.95, 0.8];
export const TRAIL = 1.6;           // 軌跡尾巴長度（模擬單位）

// 把軌跡取樣 { meta: { samples, t0, dt }, data } 寫進帶子的頂點
export function fillTrail(g, { meta: { samples: N, t0, dt }, data }, body) {
  const pos = g.attributes.position, tan = g.attributes.tangent3, info = g.attributes.info;
  const p = (i, k) => data[(Math.min(Math.max(i, 0), N - 1) * N_BODY + body) * 3 + k];
  for (let i = 0; i < N; i++) for (let s = 0; s < 2; s++) {
    for (let k = 0; k < 3; k++) { pos.array[i * 6 + s * 3 + k] = p(i, k); tan.array[i * 6 + s * 3 + k] = (p(i + 1, k) - p(i - 1, k)) / dt; }
    info.array[i * 4 + s * 2] = t0 + i * dt;
    info.array[i * 4 + s * 2 + 1] = s * 2 - 1;
  }
  pos.needsUpdate = tan.needsUpdate = info.needsUpdate = true;
}

// 太陽表面的顯示亮度：只由溫度決定，與行星位置無關；大小另由半徑表現。
// 表面亮度 ∝ T⁴，可輸入的 1000~40000 K 相差 256 萬倍，螢幕顯示不了，因此取冪次壓縮：T_RANGE 的兩端對應 SHOWN 的兩端，
// 中間在對數座標上是直線（顯示亮度 ∝ T^0.58 ∝ 表面亮度^0.145，溫度加倍時 1.50 倍），範圍內沒有截斷。
// SHOWN 是相對亮度（Rec.709），依實測的螢幕反應選定：再高會進入 tone mapping 的飽和區（日面 8 位元亮度 > 240），再低則常見的太陽偏暗。
// 增益要除以顏色本身的亮度：正規化後的黑體色，40000 K 的藍只有 7400 K 的約 6 成亮，不補償時較熱的太陽反而較暗。
const SHOWN = [0.2, 1.7], SHOWN_POW = Math.log(SHOWN[1] / SHOWN[0]) / Math.log(T_RANGE[1] / T_RANGE[0]);
export const surfaceGain = (T) => {
  const [r, g, b] = blackbody(T);
  return SHOWN[0] * Math.pow(T / T_RANGE[0], SHOWN_POW) / (0.2126 * r + 0.7152 * g + 0.0722 * b);
};
