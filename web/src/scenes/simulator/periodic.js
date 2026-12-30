// 三體週期解資料庫（零依賴，可在 node 直接驗證）。單位 G = 1；位置與速度是軌道面上的 [x, y]。
// 初始條件照抄來源、不修改；獨立驗證：uv run --with scipy python scripts/verify_periodic.py
//
// 數值來源有兩個，授權見同資料夾的 periodic.LICENSE.txt：
// 標示 data: 'TBO' 的 5 組取自 Three Body Orbits 重新收斂過的初始條件（CC BY 4.0），at 是該站的代號與 key；
// 其餘取自 Ricky Reusser 整理的資料集（MIT），arXiv 論文的數值與表格位置已逐一對照；
// Broucke 1975 未取得原文，at 是資料集的條目名稱。
// Li & Liao 對同一條軌道的數值有 10 位小數，優先於 Šuvakov 圖庫的 6 位小數。

export const SOURCES = Object.freeze({
  LL17: { cite: 'Li & Liao 2017', url: 'https://arxiv.org/abs/1705.00527' },
  LJL18: { cite: 'Li, Jing & Liao 2018', url: 'https://arxiv.org/abs/1709.04775' },
  LL19: { cite: 'Li & Liao 2019', url: 'https://arxiv.org/abs/1805.07980' },
  SD13: { cite: 'Šuvakov & Dmitrašinović 2013', url: 'https://arxiv.org/abs/1303.0181' },
  B75: { cite: 'Broucke & Boggs 1975', url: 'https://doi.org/10.1007/BF01595390' },
  DHSS18: { cite: 'Dmitrašinović et al. 2018', url: 'https://arxiv.org/abs/1705.03728' },
  HHT26: { cite: 'Hristov, Hristova & Tanikawa 2026', url: 'https://arxiv.org/abs/2510.22802' },
  TBO26: { cite: 'Three Body Orbits 2026 研究筆記（未經正式論文發表）', url: 'https://www.threebodyorbits.com/papers/new-unequal-mass-families-2026.html' },
});

// 初始條件的數值來源（條目的 data 欄位）；CC BY 4.0 要求標示名稱並附連結。沒有 data 欄位的條目取自 Reusser 的資料集
export const DATA_SOURCES = Object.freeze({
  TBO: { cite: 'Three Body Orbits', url: 'https://www.threebodyorbits.com', license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' },
});

// 線性穩定性的預設出處；出自其他論文的條目以 stableSrc 指定 SOURCES 的 key。只標來源明確列為穩定的解；沒有 stable 欄位表示未標示，不等於不穩定
export const STABILITY_SOURCE = Object.freeze({ cite: 'Dmitrašinović et al. 2018, Table II', url: 'https://arxiv.org/abs/1705.03728' });

// 共線等腰構型：太陽 A、B 在 (∓1, 0)、速度同為 (vx, vy)，太陽 C 在原點，總動量為 0
const collinear = (vx, vy, m3 = 1) => ({
  m: [1, 1, m3],
  x: [[-1, 0], [1, 0], [0, 0]],
  v: [[vx, vy], [vx, vy], [-2 * vx / m3, -2 * vy / m3]],
});
// Broucke：三顆太陽都在 x 軸上，速度都沿 y
const aligned = (x, v) => ({ m: [1, 1, 1], x: x.map((a) => [a, 0]), v: v.map((a) => [0, a]) });

// T：週期。Broucke 的初始條件準到 1e-7，但資料集的週期只準到約 1e-4，T 改用使回歸誤差最小的值，原值留在 T0
// tol：來源位數不足（速度只有 5～6 位有效數字）時放寬的回歸誤差上限；未填為 1e-6
// holds：不穩定解在 NBody 中能維持的週期數，即每過一個週期太陽位置誤差仍 ≤ 0.1 的最後一個；之後離開週期軌道是物理上的不穩定，
//   不是程式錯誤。未填表示推演 40 個週期仍 ≤ 0.1。改積分器或行星後要重量（test_simulator.mjs 會檢查）
// planet：試驗行星的圓軌道 { host: 繞哪顆太陽（null 為繞整個系統的質心）, a: 半徑, phi: 相位, retro: 逆行 }
export const PERIODIC = Object.freeze([
  { id: 'figure8', name: '8 字形', en: 'Figure-8', family: '8 字形與蝴蝶', T: 6.3259139829, ...collinear(0.3471168881, 0.5327249454),
    src: 'LL17', at: 'Table S. XVII, I.A.1', stable: true, planet: { host: 0, a: 0.16, phi: 0.3 } },
  { id: 'butterfly1', name: '蝴蝶 I', en: 'Butterfly I', family: '8 字形與蝴蝶', T: 6.2346748391, holds: 37, ...collinear(0.3068934205, 0.1255065670),
    src: 'LL17', at: 'Table S. XVII, I.A.2', planet: { host: null, a: 3, phi: 0.3 } },
  { id: 'butterfly2', name: '蝴蝶 II', en: 'Butterfly II', family: '8 字形與蝴蝶', T: 7.003707, ...collinear(0.392955, 0.097579), tol: 1e-3,
    src: 'SD13', at: 'Table I, I.A.2（6 位數值取自作者圖庫）', planet: { host: null, a: 3, phi: 0.3 } },
  { id: 'butterfly3', name: '蝴蝶 III', en: 'Butterfly III', family: '8 字形與蝴蝶', T: 13.8671234361, ...collinear(0.4059155671, 0.2301631260),
    src: 'LL17', at: 'Table S. XXI, I.B.2', stable: true, planet: { host: null, a: 3.5, phi: 0.3 } },

  { id: 'moth1', name: '飛蛾 I', en: 'Moth I', family: '飛蛾', T: 14.8943051743, ...collinear(0.4644451728, 0.3960600146),
    src: 'LL17', at: 'Table S. XXI, I.B.1', stable: true, planet: { host: null, a: 5, phi: 0.3 } },
  { id: 'moth2', name: '飛蛾 II', en: 'Moth II', family: '飛蛾', T: 28.6692709402, ...collinear(0.4391659182, 0.4529676431),
    src: 'LL17', at: 'Table S. XXI, I.B.5', stable: true, planet: { host: null, a: 5, phi: 0.3 } },
  { id: 'moth3', name: '飛蛾 III', en: 'Moth III', family: '飛蛾', T: 25.8392363356, holds: 31, ...collinear(0.3834435199, 0.3773636946),
    src: 'LL17', at: 'Table S. XXI, I.B.6', planet: { host: null, a: 3.5, phi: 0.3 } },

  { id: 'goggles', name: '護目鏡', en: 'Goggles', family: '其他零角動量解', T: 10.4648495256, holds: 6, ...collinear(0.0833000718, 0.1278892555),
    src: 'LL17', at: 'Table S. XXI, I.B.3', planet: { host: null, a: 3.5, phi: 0.3 } },
  { id: 'dragonfly', name: '蜻蜓', en: 'Dragonfly', family: '其他零角動量解', T: 21.2723373956, ...collinear(0.0805842255, 0.5888360898),
    src: 'LL17', at: 'Table S. XXI, I.B.4', planet: { host: 2, a: 0.16, phi: 0.3 } },
  { id: 'bumblebee', name: '熊蜂', en: 'Bumblebee', family: '其他零角動量解', T: 63.5343529785, ...collinear(0.1842784887, 0.5871881740),
    src: 'LL17', at: 'Table S. XVII, I.A.17', stable: true, planet: { host: 2, a: 0.16, phi: 0.3 } },
  { id: 'yarn', name: '毛線團', en: 'Yarn', family: '其他零角動量解', T: 55.502421, holds: 6, ...collinear(0.559064, 0.349192), tol: 1e-3,
    src: 'SD13', at: 'Table I, II.B.1（6 位數值取自作者圖庫）', planet: { host: null, a: 7, phi: 0.3, retro: true } },
  { id: 'yinyang1', name: '陰陽', en: 'Yin-Yang I', family: '其他零角動量解', T: 10.9633031497, holds: 24, ...collinear(0.2827020949, 0.3272089716),
    src: 'LL17', at: 'Table S. XXV, II.C.1', planet: { host: null, a: 3.5, phi: 0.3 } },
  { id: 'viii_8a', name: '第八序列', en: 'VIII.8.A', family: '其他零角動量解', T: 39.61175464603163, holds: 3, m: [1, 1, 1],
    x: [[-0.9998849169924447, 0.00018546412542788687], [1.0001472741316384, 0.00019829386581027815], [-0.00026235713919365347, -0.00038375799123816504]],
    v: [[0.30203841489878275, 0.44100527983816873], [0.3009507139065479, 0.4410052730579357], [-0.6029891288053306, -0.8820105528961044]],
    src: 'DHSS18', data: 'TBO', at: 'VIII.8.A（viii_sequence_viii_8_a）', planet: { host: null, a: 5, phi: 0.3 } },
  { id: 'iia_4', name: '第二類 A4', en: 'II.A.4', family: '其他零角動量解', T: 46.576712078730054, holds: 2, m: [1, 1, 1],
    x: [[-0.9999999890846828, -0.000004607214051430071], [1.0000001600486204, 0.00000911482631563344], [-1.709639375068831e-7, -0.00000450761226420337]],
    v: [[0.026202622680286582, 0.6907473031150307], [0.02619446555181982, 0.6907473030590645], [-0.052397088232106405, -1.3814946061740951]],
    src: 'LL17', data: 'TBO', at: 'II.A.4（iia_ic_equalmass_ii_a_4_i_c_）', planet: { host: null, a: 7, phi: 0.3 } },
  { id: 'hs_60', name: 'Hristov 60', en: 'HS.60', family: '其他零角動量解', T: 128.9311229018752, m: [1, 1, 1],
    x: [[-1, 0], [1, 0], [0, 0]],
    v: [[0.1807391308016615, 0.5804273074963086], [0.1807391308016615, 0.5804273074963086], [-0.361478261603323, -1.160854614992617]],
    src: 'HHT26', data: 'TBO', at: 'HS.60（hristov2026_hs60_1_1_1）', stable: true, stableSrc: 'HHT26', planet: { host: null, a: 5, phi: 0.3 } },

  { id: 'broucke_a1', name: 'Broucke A1', en: 'Broucke A 1', family: 'Broucke（有角動量）', T: 6.28318528, T0: 6.283213,
    ...aligned([-0.9892620043, 2.2096177241, -1.2203557197], [1.9169244185, 0.1910268738, -2.1079512924]),
    src: 'B75', at: 'A 1', planet: { host: null, a: 6, phi: 0.3 } },
  { id: 'broucke_a7', name: 'Broucke A7', en: 'Broucke A 7', family: 'Broucke（有角動量）', T: 12.05626808, T0: 12.055859,
    ...aligned([-0.1095519101, 1.6613533905, -1.5518014804], [0.9913358338, -0.1569959746, -0.8343398592]),
    src: 'B75', at: 'A 7', planet: { host: 0, a: 0.3, phi: 0.3, retro: true } },
  { id: 'broucke_a11', name: 'Broucke A11', en: 'Broucke A 11', family: 'Broucke（有角動量）', T: 32.58515408, T0: 32.584945,
    ...aligned([0.0132604844, 1.4157286016, -1.4289890859], [1.0541519210, -0.2101466639, -0.8440052572]),
    src: 'B75', at: 'A 11', planet: { host: 0, a: 0.3, phi: 0.3, retro: true } },
  { id: 'broucke_r7', name: 'Broucke R7', en: 'Broucke R 7', family: 'Broucke（有角動量）', T: 5.08873799, T0: 5.088604,
    ...aligned([0.8378824453, -0.5545585011, -0.2833239442], [1.0329242005, -1.8840083393, 0.8510841387]),
    src: 'B75', at: 'R 7', planet: { host: 0, a: 0.3, phi: 0.3, retro: true } },

  { id: 'unequal_a2', name: '不等質量 A2', en: 'I.A.2 (0.5)', family: '不等質量與自由落體', T: 13.9153339459, holds: 9, ...collinear(0.3420307307, 0.1809369236, 0.5),
    src: 'LJL18', at: 'Table S. I, I.A.2 (0.5)', planet: { host: null, a: 5, phi: 0.3 } },
  { id: 'unequal_b1', name: '不等質量 B1', en: 'I.B.1 (0.5)', family: '不等質量與自由落體', T: 8.5581422789, holds: 18, ...collinear(0.2374365149, 0.2536896353, 0.5),
    src: 'LJL18', at: 'Table S. IV, I.B.1 (0.5)', planet: { host: 0, a: 0.1, phi: 0.3, retro: true } },
  { id: 'unequal_r4', name: '不等質量 R4', en: 'AAABabABaBAbABaBAbaB', family: '不等質量與自由落體', T: 14.310348237077223, holds: 4, m: [1.12, 0.92255038794769, 0.88],
    x: [[-0.8644265335294065, -5.072084425642595e-14], [-0.03376176884004888, 3.360638254447723e-14], [1.1355734664705939, 2.932245944689901e-14]],
    v: [[9.596504578430651e-14, -0.31296387549216464], [-7.813862006964385e-14, 0.6498499610378883], [-4.022049661304116e-14, -0.28295431035462576]],
    src: 'TBO26', data: 'TBO', at: 'AAABabABaBAbABaBAbaB（r4new2026_mirror_mass_32_000459）', planet: { host: null, a: 4, phi: 0.3 } },
  // 該論文 234 組解中，以 NBody 推演維持最久的兩組之一，最近距離（4e-3）較大、離數值極限較遠；多數解 2～3 個週期就偏離
  { id: 'freefall44', name: '自由落體 F44', en: 'F44 (1, 0.8, 0.4)', family: '不等質量與自由落體', T: 7.0200258193, holds: 4,
    m: [1, 0.8, 0.4], x: [[-0.5, 0], [0.5, 0], [0.1071012257, 0.1862114119]], v: [[0, 0], [0, 0], [0, 0]],
    src: 'LL19', at: 'Table A3, F44 (1, 0.8, 0.4)', planet: { host: null, a: 2.5, phi: 0.3 } },
  { id: 'freefall55', name: '自由落體 F55', en: 'F55 (1, 0.8, 0.6)', family: '不等質量與自由落體', T: 7.834678762740478, holds: 2, m: [1, 0.8, 0.6],
    x: [[-0.5152916039904328, -0.13536573637226065], [0.4847085770617214, -0.13536910533646682], [0.21254123723509294, 0.40610170106905685]],
    v: [[-0.000002048550605182774, -6.436977214507654e-7], [0.0000025643460253493335, -0.0000021590379990814938], [-4.8770251611547954e-9, 0.000003951546867859934]],
    src: 'LL19', data: 'TBO', at: 'F55 (1, 0.8, 0.6)（freefall_part1_f5510_80_6）', planet: { host: null, a: 4, phi: 0.3 } },
]);

// 移到質心座標（自由落體的來源座標質心不在原點），補上 z = 0
export function periodicSuns({ m, x, v }) {
  const M = m[0] + m[1] + m[2];
  const centered = (q) => {
    const c = [0, 1].map((k) => (m[0] * q[0][k] + m[1] * q[1][k] + m[2] * q[2][k]) / M);
    return q.map((r) => [r[0] - c[0], r[1] - c[1], 0]);
  };
  return { mass: [...m], pos: centered(x), vel: centered(v) };
}
