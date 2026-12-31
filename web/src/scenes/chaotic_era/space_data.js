// 太空視角的資料與純計算（CPU 端，不含材質）：軌道取樣、紀元名稱、軌跡頂點、太陽顯示亮度與共用常數。
// 兩個後端的太空視角（space.js、space_gpu.js）與沙盒、模擬器共用。
import * as THREE from 'three';
import { loadBin } from './timeline.js';
import { T_RANGE, blackbody } from './nbody.js';

const N_BODY = 4;
// 真實比例下太陽只有幾個像素，藝術化放大。行星最近掠過太陽 0.112，放大後（0.05 + 0.015）仍不相碰
export const SUN_SCALE = 2.5;
export const PLANET_COLOR = [0.45, 0.95, 0.8];
export const TRAIL = 1.6;           // 軌跡尾巴長度（模擬單位）；orbits.bin 在片頭之前多留 2 單位

export class Orbits {
  static async load(dir) {
    const r = await fetch(dir + 'orbits.json');
    const meta = r.ok ? await r.json().catch(() => null) : null;   // vite 對不存在的檔案回傳 index.html
    if (!meta?.samples || !meta.observer) throw new Error(`載入失敗：${dir}orbits.json，請執行 uv run python sim/orbits.py`);
    const o = new Orbits();
    o.meta = meta;
    o.data = new Float32Array(await loadBin(dir + 'orbits.bin', meta.samples * N_BODY * 3 * 4));
    return o;
  }

  // 天體 body 在模擬時間 t 的位置（線性內插）
  at(t, body, out = new THREE.Vector3()) {
    const { t0, dt, samples } = this.meta;
    const x = THREE.MathUtils.clamp((t - t0) / dt, 0, samples - 1), i = Math.min(Math.floor(x), samples - 2), w = x - i;
    const a = (i * N_BODY + body) * 3, b = a + N_BODY * 3, d = this.data;
    return out.set(d[a] + (d[b] - d[a]) * w, d[a + 1] + (d[b + 1] - d[a + 1]) * w, d[a + 2] + (d[b + 2] - d[a + 2]) * w);
  }

  // 觀測者的天頂方向（與 sky.py 同一公式）
  zenith(t, out = new THREE.Vector3()) {
    const { axis, e1, e2, omega, lat } = this.meta.observer, c = Math.cos(omega * t) * Math.cos(lat), s = Math.sin(omega * t) * Math.cos(lat);
    return out.set(...[0, 1, 2].map((k) => c * e1[k] + s * e2[k] + Math.sin(lat) * axis[k]));
  }
}

// 太空中的紀元名稱：沒有地平線，巨日與飛星只看距離（地面視角的 era() 另外要求太陽在地平線上、天已變冷）
const BIG = THREE.MathUtils.degToRad(5);
export function eraSpace(s, stableEnd, rSun) {
  if (s.t < stableEnd) return '恆紀元';
  if (s.ang.some((a) => a > BIG)) return '亂紀元・巨日';
  if (s.ang.every((a) => a < Math.asin(rSun))) return '亂紀元・飛星';   // 三顆都在 1 單位之外
  return '亂紀元';
}

// 把軌跡取樣 { meta: { samples, t0, dt }, data } 寫進帶子的頂點；推演沙盒每次取樣後重寫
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

// 太陽表面的顯示亮度（模擬器）：只由溫度決定，與行星位置無關；大小另由半徑表現。
// 表面亮度 ∝ T⁴，可輸入的 1000~40000 K 相差 256 萬倍，螢幕顯示不了，因此取冪次壓縮：T_RANGE 的兩端對應 SHOWN 的兩端，
// 中間在對數座標上是直線（顯示亮度 ∝ T^0.58 ∝ 表面亮度^0.145，溫度加倍時 1.50 倍），範圍內沒有截斷。
// SHOWN 是相對亮度（Rec.709），依實測的螢幕反應選定：再高會進入 tone mapping 的飽和區（日面 8 位元亮度 > 240），再低則常見的太陽偏暗。
// 增益要除以顏色本身的亮度：正規化後的黑體色，40000 K 的藍只有 7400 K 的約 6 成亮，不補償時較熱的太陽反而較暗。
// 電影版與其沙盒沿用行星處照度的寫法（畫面已定案）
const SHOWN = [0.2, 1.7], SHOWN_POW = Math.log(SHOWN[1] / SHOWN[0]) / Math.log(T_RANGE[1] / T_RANGE[0]);
export const surfaceGain = (T) => {
  const [r, g, b] = blackbody(T);
  return SHOWN[0] * Math.pow(T / T_RANGE[0], SHOWN_POW) / (0.2126 * r + 0.7152 * g + 0.0722 * b);
};
