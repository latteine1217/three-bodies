// 太空視角的常數與純計算（CPU 端，不含材質）：軌跡取樣環、太陽顯示亮度。零 three.js 依賴，可在 node 測。
import { T_RANGE, blackbody } from './nbody.js';

const N_BODY = 4;
// 真實比例下太陽只有幾個像素，藝術化放大。行星最近掠過太陽 0.112，放大後（0.05 + 0.015）仍不相碰
export const SUN_SCALE = 2.5;
export const PLANET_COLOR = [0.45, 0.95, 0.8];
export const TRAIL = 1.6;           // 軌跡尾巴長度（模擬單位）

// 軌跡的取樣環：每個取樣一格，每格 N_BODY 個 vec4（xyz 為顯示座標，w 保留）。data 直接是 GPU storage buffer 的內容，
// 四條軌跡共讀，頂點由 space_gpu.js 的 makeTrailSourceGPU 展開。attr 為 StorageBufferAttribute（測試可用同介面的替身）。
// 只把還沒上傳的格子標進 updateRanges。軌跡沒在畫的時候（地表視角、分頁在背景）three 不會上傳，取樣仍繼續，
// 所以 pending 要累積到上傳為止。three 上傳後會清空 updateRanges，以此判斷；整圈重傳也標成一段明確的範圍，空的才一定代表已上傳。
export const TRAIL_STRIDE = N_BODY * 4;
export class TrailRing {
  constructor(attr) {
    this.attr = attr;
    this.data = attr.array;
    this.samples = attr.array.length / TRAIL_STRIDE;
    this.oldest = 0;    // 最舊的取樣在第幾格，也是下一個取樣要覆寫的格子
    this.pending = 0;   // 最新的幾格還沒上傳
  }

  // 第 i 個取樣（0 最舊、samples − 1 最新）在 data 的起點
  offset(i) { return (this.oldest + i) % this.samples * TRAIL_STRIDE; }

  // x：模擬座標 [x, y, z] × N_BODY，z 向上；顯示座標 y 向上
  write(slot, x) {
    for (let b = 0; b < N_BODY; b++) {
      const o = slot * TRAIL_STRIDE + b * 4;
      this.data[o] = x[b * 3]; this.data[o + 1] = x[b * 3 + 2]; this.data[o + 2] = -x[b * 3 + 1];
    }
  }

  // 整圈填同一個位置（重設）
  reset(x) {
    for (let k = 0; k < this.samples; k++) this.write(k, x);
    this.oldest = 0;
    this.mark(this.samples);
  }

  push(x) {
    this.write(this.oldest, x);
    this.oldest = (this.oldest + 1) % this.samples;
    this.mark(1);
  }

  mark(added) {
    const { attr, samples: N } = this;
    this.pending = Math.min((attr.updateRanges.length ? this.pending : 0) + added, N);
    const first = (this.oldest - this.pending + N) % N, tail = Math.min(this.pending, N - first);
    attr.clearUpdateRanges();
    attr.addUpdateRange(first * TRAIL_STRIDE, tail * TRAIL_STRIDE);
    if (tail < this.pending) attr.addUpdateRange(0, (this.pending - tail) * TRAIL_STRIDE);
    attr.needsUpdate = true;
  }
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
