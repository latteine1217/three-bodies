// 秦一號的部件配置：方陣 18 × 18 個部件（每個 300 × 300 格，含西、南側 10 格通道）各屬於哪個計算機部件，
// 以及總線（騎兵通道）的位置。army.js（旗語、服色、佔位）、騎兵、標籤都讀這一份，不可各自另寫。
//
// 原著（第十八章，研究員整理，見 STATUS.md）：CPU 在中心（五個精銳軍團，含加法器、寄存器與狀態寄存器、堆棧存貯器）；
// 內存在 CPU 外圍（多種顏色的旗幟）；總線是貫穿陣列的通道（輕騎兵）；硬碟是最遠一邊的三百萬文士（記錄本與筆）；
// 顯示陣列在最靠近觀看處（綠色大旗進度條、閃動的紅色、各色標誌）；插件可掛接到總線。
// 旗色依原著：主板士兵舉白旗、黑旗（0、1），內存有彩色旗；顯示陣列例外：原著是綠色大旗與各色標誌，依使用者要求（v8，
// 高空的亮綠破壞史詩色調）改為玄黑對米白的旗陣，只有鎖死警報的字樣是暗朱色；原著沒寫顏色的部件與騎兵一律黑白，以運算圖樣區分。
// 原著沒寫、依一般計算機結構補上的：控制器、快取、時鐘、唯讀記憶體（引導程序）、輸入輸出、顯示與硬碟控制器、協處理器。
//
// 座標：部件 (mx, my)，mx 向東 0..17、my 向北 0..17（my = 0 最靠近城樓）。格子 (i, j) 屬於部件 (⌊i/300⌋, ⌊j/300⌋)。
// 世界座標：X = −HALF + (i + 0.5)·S，Z = HALF − (j + 0.5)·S。

export const GRID = 18;       // 每邊部件數
export const PERIOD = 300;    // 部件週期（格）

// 部件類型。id 即 army.js 讀取的模組貼圖數值（0 保留給「無」）；
// novel = 原著有寫（true）或依計算機結構補上（false）
export const COMPONENTS = [
  null,
  { key: 'alu', zh: '運算器', en: 'ALU', novel: true, note: '加法器，CPU 中運算最激烈的軍團' },
  { key: 'control', zh: '控制器', en: 'Control unit', novel: false, note: '指令譯碼與程序計數器' },
  { key: 'register', zh: '寄存器組', en: 'Registers', novel: true, note: '通用寄存器' },
  { key: 'status', zh: '狀態寄存器', en: 'Status register', novel: true, note: '首次載入時出錯鎖死的部件' },
  { key: 'stack', zh: '堆棧存貯器', en: 'Stack', novel: true, note: '後進先出，棧頂隨呼叫起落' },
  { key: 'cache', zh: '快取', en: 'Cache', novel: false, note: '環繞 CPU，比內存快' },
  { key: 'ram', zh: '內存', en: 'Memory', novel: true, note: '多色旗，一人抵二十人' },
  { key: 'rom', zh: '唯讀記憶體', en: 'ROM', novel: false, note: '引導程序，旗語固定不變' },
  { key: 'io', zh: '輸入輸出', en: 'I/O', novel: false, note: '接收城樓的命令（台前的 8 位元加法器在此）' },
  { key: 'display', zh: '顯示陣列', en: 'Display array', novel: true, note: '玄黑與米白大旗構成的進度條與標誌、暗朱色警報（原著為綠色大旗）' },
  { key: 'dispctl', zh: '顯示控制器', en: 'Display controller', novel: false, note: '把狀態送往顯示陣列' },
  { key: 'diskctl', zh: '硬碟控制器', en: 'Disk controller', novel: false, note: '在內存與硬碟之間搬運資料' },
  { key: 'disk', zh: '硬碟', en: 'Hard disk', novel: true, note: '三百萬文士，持記錄本與筆，系統的瓶頸' },
  { key: 'plugin_diff', zh: '差分插件', en: 'Plug-in: finite difference', novel: true, note: '掛接在總線上的插件' },
  { key: 'plugin_fem', zh: '有限元插件', en: 'Plug-in: finite element', novel: true, note: '掛接在總線上的插件' },
  { key: 'plugin_spec', zh: '譜方法插件', en: 'Plug-in: spectral', novel: true, note: '掛接在總線上的插件' },
  { key: 'fpu', zh: '浮點協處理器', en: 'FPU', novel: false, note: '協助運算器處理浮點數' },
  { key: 'spare', zh: '備用擴展槽', en: 'Spare slot', novel: true, note: '待命軍團，旗子放下' },
];
export const ID = Object.fromEntries(COMPONENTS.map((c, k) => [c?.key, k]).filter(([k]) => k));

// 部件分區：[key, mx0, my0, mx1, my1]（含端點）。後面的覆蓋前面的
export const REGIONS = [
  ['display', 0, 0, 17, 1],
  ['io', 8, 0, 9, 0],
  ['dispctl', 3, 2, 14, 2],
  ['rom', 8, 2, 9, 2],
  ['ram', 3, 3, 14, 14],
  ['cache', 6, 6, 11, 11],
  ['alu', 7, 7, 8, 8],
  ['control', 9, 7, 10, 8],
  ['register', 7, 9, 8, 10],
  ['status', 8, 10, 8, 10],
  ['stack', 9, 9, 10, 10],
  ['diskctl', 3, 15, 14, 15],
  ['disk', 0, 16, 17, 17],
  ['plugin_diff', 0, 2, 2, 5],
  ['plugin_fem', 0, 6, 2, 10],
  ['plugin_spec', 0, 11, 2, 15],
  ['fpu', 15, 2, 17, 8],
  ['spare', 15, 9, 17, 15],
];

// MODULE_MAP[my * GRID + mx] = 部件 id（army.js 上傳成 18 × 18 的 R8 貼圖）
export const MODULE_MAP = (() => {
  const m = new Uint8Array(GRID * GRID);
  for (const [key, x0, y0, x1, y1] of REGIONS)
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) m[y * GRID + x] = ID[key];
  return m;
})();
export const componentAt = (i, j) => MODULE_MAP[Math.floor(j / PERIOD) * GRID + Math.floor(i / PERIOD)];

// 總線（輕騎兵的通道，沒有步兵）：[i0, j0, i1, j1)（格，半開區間）。
//   主幹：方陣中線南北向、東西向各一條 30 格（36 m）寬，各分三線（地址、數據、控制總線）。
//     南北主幹從 j = 300 起（j < 300 是顯示陣列與台前的加法器），直通北邊的硬碟。
//   環線：快取外圍的四條通道（沿用 10 格通道，單線）。
// 電路區（加法器）在 army.js 的 occupied() 中優先判斷，不受總線影響。
export const BUS = {
  trunks: [
    { name: 'ns', rect: [2690, 300, 2720, 5400], axis: 'j' },
    { name: 'ew', rect: [0, 2690, 5400, 2720], axis: 'i' },
  ],
  lanes: [   // 主幹內的三線：相對主幹起點的格偏移 [起, 迄)
    { key: 'address', zh: '地址總線', cells: [0, 10] },
    { key: 'data', zh: '數據總線', cells: [10, 20] },
    { key: 'control', zh: '控制總線', cells: [20, 30] },
  ],
  ring: [   // 快取（部件 6..11）外圍：西、東、南、北通道
    { name: 'ring-w', rect: [1800, 1800, 1810, 3610], axis: 'j' },
    { name: 'ring-e', rect: [3600, 1800, 3610, 3610], axis: 'j' },
    { name: 'ring-s', rect: [1800, 1800, 3610, 1810], axis: 'i' },
    { name: 'ring-n', rect: [1800, 3600, 3610, 3610], axis: 'i' },
  ],
};
// 是否為總線主幹的格子（主幹內沒有步兵；環線本來就是通道）
export const isTrunk = (i, j) => BUS.trunks.some(({ rect: [i0, j0, i1, j1] }) => i >= i0 && i < i1 && j >= j0 && j < j1);

// 時鐘：主幹交叉口（36 × 36 m）中央的鼓樓，鼓聲為全陣的時脈
export const CLOCK = { i: 2705, j: 2705, zh: '時鐘（鼓樓）', en: 'Clock' };

// 標籤錨點：每個部件取離「所有所屬部件中心的平均」最近、且屬於該部件的部件中心（格座標，浮點）。
// 不能取分區矩形的中心：內存、快取是環狀分區，矩形中心落在 CPU 上。
// 跨越中線的大分區（內存、快取、顯示、控制器類、硬碟）另指定偏離中線的部件（LABEL_AT，部件座標），
// 否則它們的標籤都排在中線上，從城樓或高空看會疊成一欄
const LABEL_AT = { ram: [4, 12], cache: [11, 11], display: [3, 0], dispctl: [5, 2], diskctl: [12, 15], disk: [5, 16] };
export function labelAnchors() {
  const cells = new Map();
  for (let my = 0; my < GRID; my++) for (let mx = 0; mx < GRID; mx++) {
    const id = MODULE_MAP[my * GRID + mx];
    if (!cells.has(id)) cells.set(id, []);
    cells.get(id).push([mx + 0.5, my + 0.5]);
  }
  return [...cells].map(([id, list]) => {
    const cx = list.reduce((a, c) => a + c[0], 0) / list.length, cy = list.reduce((a, c) => a + c[1], 0) / list.length;
    const at = LABEL_AT[COMPONENTS[id].key];
    const [x, y] = at ? [at[0] + 0.5, at[1] + 0.5]
      : list.reduce((b, c) => (Math.hypot(c[0] - cx, c[1] - cy) < Math.hypot(b[0] - cx, b[1] - cy) ? c : b));
    return { ...COMPONENTS[id], i: x * PERIOD, j: y * PERIOD };
  });
}
