// 原著動態細節的強度曲線（CPU 端，不含材質）：降雪三階段、篝火、火炬、湖面蒸氣。兩個後端共用（novel_fx.js、novel_fx_gpu.js）。

export const clamp01 = (x) => Math.max(0, Math.min(1, x));
export const smoothstep = (x, a, b) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// C2：三階段極寒降雪權重 { water, dryIce, mica, total }（對應第 4 章 L493-L497）
//   水雪：temp -0.32..-0.78；二氧化碳乾冰雪：-0.72..-1.04；固態氧氮雲母雪：-0.96..-1.14，極低溫大氣凝結後轉稀
export function snowWeights(temp) {
  const c = -temp;
  const water = smoothstep(c, 0.32, 0.52) * (1 - smoothstep(c, 0.72, 0.88));
  const dryIce = smoothstep(c, 0.70, 0.84) * (1 - smoothstep(c, 0.98, 1.10));
  const mica = smoothstep(c, 0.94, 1.04) * (1 - 0.82 * smoothstep(c, 1.12, 1.24));
  return { water, dryIce, mica, total: clamp01(water + dryIce + mica) };
}

// C4：恆紀元夜晚遠方篝火強度（只於 t < stableEnd 的夜晚點亮，進亂紀元即熄滅）
export function campfireStrength(t, stableEnd, night) {
  const era = 1 - smoothstep(t, stableEnd - 0.15, stableEnd + 0.08);
  return era * smoothstep(night, 0.18, 0.65);
}

// C8：金字塔洞門火炬強度（常溫至輕寒夜裡亮著，極寒真空或酷熱烈焰時熄滅）
export function torchStrength(night, temp) {
  return smoothstep(night, 0.12, 0.55) * (1 - smoothstep(-temp, 0.90, 1.12)) * (1 - smoothstep(temp, 0.55, 0.78));
}

// C7：湖泊蒸發水蒸氣雲強度（巨日酷熱 temp > 0.25 升起）
export function steamStrength(temp) {
  return smoothstep(temp, 0.24, 0.62);
}
