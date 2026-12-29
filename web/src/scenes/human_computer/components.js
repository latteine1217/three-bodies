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

// ---------------------------------------------------------------- 主板版圖：部件內的佔位
// 電視劇主板俯視的層次（劇照 8、10、13）：大小不一的矩形塊、成束的平行走線、塊間的窄縫。原著沒有寫部件內部的隊形，
// 以下圖樣是依各部件的計算機功能設計的；分區（REGIONS）、總線、電路區（加法器）不變。
// 佔位只有一份：載入時算成 5400 × 5400 的位元表（buildOccupancy），army.js 上傳成貼圖給遠景 DDA、近景網格與陰影，
// gridHelpers（碰撞、點選）讀同一個陣列——各處不可能不一致。
// 圖樣依部件座標固定（種子 = 部件 id 與座標），每次載入相同。空縫合計佔全陣 ≤ 12%（test_hc_layout.mjs 檢查）。
export const N_SIDE = GRID * PERIOD;
const AISLE = 10, INNER = PERIOD - AISLE;   // 部件的西、南側通道；部件內 290 × 290 格

// 部件 (mx, my) 內部的佔位（INNER × INNER，1 = 有人）。座標 (x, y)：x 向東、y 向北，原點在部件西南角（通道之後）
export function moduleLayout(mx, my) {
  const key = COMPONENTS[MODULE_MAP[my * GRID + mx]].key, N = INNER;
  const m = new Uint8Array(N * N).fill(1);
  // 顯示陣列是點陣螢幕（一人一個像素），不可缺格
  if (key === 'display') return m;
  let seed = (ID[key] * 7919 + mx * 104729 + my * 1299709 + 17) >>> 0;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
  const cut = (x0, y0, x1, y1) => {   // 清出 [x0, x1) × [y0, y1)
    for (let y = Math.max(y0, 0); y < Math.min(y1, N); y++) m.fill(0, y * N + Math.max(x0, 0), y * N + Math.max(Math.min(x1, N), Math.max(x0, 0)));
  };
  // 遞迴二分成大小不一的矩形塊，塊間留 gap 格的縫；回傳各塊 [x0, y0, x1, y1)
  const split = (r, min, gap, out = []) => {
    const [x0, y0, x1, y1] = r, w = x1 - x0, h = y1 - y0;
    const alongX = w > h * 1.25 ? true : h > w * 1.25 ? false : rnd() < 0.5, L = alongX ? w : h;
    if (L < 2 * min + gap || (L < 3.2 * min && rnd() < 0.3)) { out.push(r); return out; }
    const c = int(min, L - min - gap);
    if (alongX) { cut(x0 + c, y0, x0 + c + gap, y1); split([x0, y0, x0 + c, y1], min, Math.max(gap - 1, 2), out); split([x0 + c + gap, y0, x1, y1], min, Math.max(gap - 1, 2), out); }
    else { cut(x0, y0 + c, x1, y0 + c + gap); split([x0, y0, x1, y0 + c], min, Math.max(gap - 1, 2), out); split([x0, y0 + c + gap, x1, y1], min, Math.max(gap - 1, 2), out); }
    return out;
  };
  // 成束的平行走線：沿塊的長邊，寬窄不一的人列（3~7 格）以 1~2 格的縫隔開
  const bundle = ([x0, y0, x1, y1], alongX = x1 - x0 > y1 - y0) => {
    for (let p = (alongX ? y0 : x0) + int(3, 6); p < (alongX ? y1 : x1) - 2;) {
      const g = int(1, 2);
      if (alongX) cut(x0, p, x1, p + g); else cut(p, y0, p + g, y1);
      p += g + int(3, 7);
    }
  };
  // 一排排小塊（插座、晶片腳）：橫排之間 1 格、每排再切成長短不一的段
  const dashes = ([x0, y0, x1, y1], row, seg) => {
    for (let y = y0; y < y1; y += row + 1) {
      cut(x0, y + row, x1, Math.min(y + row + 1, y1));
      for (let x = x0 + int(3, seg); x < x1 - 2; x += int(Math.ceil(seg * 0.6), Math.ceil(seg * 1.5))) cut(x, y, x + 1, Math.min(y + row, y1));
    }
  };
  // 轉 45° 的走線束（清出 n 道 w 格寬的縫，中心距 pitch）：自 (0, y0) 向東，到 xa 轉 45° 上升 rise 格，再向東到邊
  const route = (y0, xa, rise, n, w, pitch, flip) => {
    for (let k = 0; k < n; k++) for (let x = 0; x < N; x++) {
      const y = y0 + k * pitch + Math.sign(rise) * Math.min(Math.max(x - xa - k * Math.sign(rise) * Math.round(pitch * -0.414), 0), Math.abs(rise));
      if (flip) cut(y, x, y + w, x + 1); else cut(x, y, x + 1, y + w);
    }
  };
  // 電路板格局：風車式切分（四塊繞著中央一塊，沒有任何一條縫貫穿整個部件），各塊再遞迴切成大小不一的晶片。
  // 城樓與開場鏡頭從 30~70 m 高往北、往南斜看這裡：東西向的縫要 7 格以上才不會被前排的人遮住，南北向 4 格就看得見
  const chip = (x0, y0, x1, y1) => {
    const w = x1 - x0, h = y1 - y0, u = rnd();
    if (Math.min(w, h) < 26) return;
    if (u < 0.3) {            // 晶片外框：內縮 6 格一圈縫
      cut(x0 + 6, y0 + 6, x1 - 6, y0 + 9); cut(x0 + 6, y1 - 9, x1 - 6, y1 - 6); cut(x0 + 6, y0 + 6, x0 + 8, y1 - 6); cut(x1 - 8, y0 + 6, x1 - 6, y1 - 6);
    } else if (u < 0.55) {    // 接腳：由北緣伸入、長短不一
      for (let q = x0 + int(4, 8); q < x1 - 4; q += int(6, 11)) cut(q, y1 - int(7, 16), q + 2, y1);
    }
  };
  const dice = (x0, y0, x1, y1) => {
    const w = x1 - x0, h = y1 - y0, small = Math.max(w, h) < 78;
    if (small && (Math.max(w, h) < 46 || rnd() < 0.6)) return chip(x0, y0, x1, y1);
    const f = 0.32 + 0.36 * rnd();
    if (w >= h) { const c = x0 + Math.round(w * f); cut(c, y0, c + 4, y1); dice(x0, y0, c, y1); dice(c + 4, y0, x1, y1); }
    else { const c = y0 + Math.round(h * f); cut(x0, c, x1, c + 7); dice(x0, y0, x1, c); dice(x0, c + 7, x1, y1); }
  };
  const pcb = (y0, y1) => {
    const h = y1 - y0, xa = int(84, 112), xb = int(178, 206), ya = y0 + Math.round(h * (0.28 + 0.1 * rnd())), yb = y0 + Math.round(h * (0.62 + 0.1 * rnd()));
    cut(xa, y0, xa + 6, yb); cut(xa, yb, N, yb + 9); cut(xb, ya, xb + 6, yb); cut(0, ya, xa, ya + 9); cut(xa + 6, ya, xb + 6, ya + 9);
    dice(0, y0, xa, ya); dice(0, ya + 9, xa, y1); dice(xa + 6, y0, N, ya); dice(xa + 6, ya + 9, xb, yb); dice(xb + 6, ya, N, yb); dice(xa, yb + 9, N, y1);
  };
  // 匯流：n 條走線由南緣（up = 1）或北緣（−1）分散的位置出發，各自轉 45° 併成一束，沿東西向走一段，再轉 45° 分開、
  // 止於焊盤（6 × 6 格的空地）。x0：第一條的起點、yb：匯流段的位置、xe：匯流段的終點、sp：起點間距、south：起點以南多少排不切
  const confluence = (x0, yb, xe, n, sp, up, south = 0) => {
    const line = (x, y, dx, dy, len, w) => { for (let k = 0; k <= len; k++) cut(x + dx * k, y + dy * k, x + dx * k + w, y + dy * k + w); return [x + dx * Math.max(len, 0), y + dy * Math.max(len, 0)]; };
    const dir = xe + 60 > x0 ? 1 : -1;
    for (let k = 0; k < n; k++) {
      const y1 = yb + (dir * up > 0 ? n - 1 - k : k) * 5;       // 束內間距 5 格，依起點順序排，走線不交叉
      let x = x0 + k * sp, y = up > 0 ? south + int(4, 30) : N - int(6, 32);
      const bend = 22 + int(0, 6);
      [x, y] = line(x, y, 0, up, Math.abs(y1 - y) - bend, 2);
      [x, y] = line(x, y, dir, up, bend, 2);
      const run = Math.max(10, dir * (xe + 40 - x) + k * 7);
      [x, y] = line(x, y1, dir, 0, run, 2);
      const out = (k - (n - 1) / 2) * (dir * up > 0 ? -1 : 1);
      [x, y] = line(x, y, dir, Math.sign(out) || 1, Math.round(6 + Math.abs(out) * 9), 2);
      cut(x - 2, y - 2, x + 4, y + 4);
    }
  };
  const all = [0, 0, N, N];
  switch (key) {
    case 'alu':          // 運算器：最碎的不規則塊，一束走線斜穿
      for (const r of split(all, 26, 4)) if (rnd() < 0.3) bundle(r);
      route(int(60, 90), int(60, 110), int(60, 100), 3, 2, 7, false);
      break;
    case 'control':      // 控制器：指令行（厚薄不一），三大片各自分行、行尾長短不一
      cut(94, 0, 97, N); cut(196, 0, 199, N);
      for (const [a, b] of [[0, 94], [97, 196], [199, N]]) for (let y = int(7, 18); y < N; y += int(9, 24)) {
        const l = rnd() < 0.5 ? int(0, 45) : 0; cut(a + l, y, b - (l ? 0 : int(0, 45)), y + 1);
      }
      break;
    case 'register':     // 寄存器組：直立的字欄（9 人一字，每 4 字一縫），橫切成四段暫存器
      for (let x = 35; x < N; x += 36) cut(x, 0, x + 1, N);
      for (let y = 34; y < N; y += 36) cut(0, y, N, y + 2);
      cut(0, 142, N, 146);
      break;
    case 'status':       // 狀態寄存器：大小不一的旗標方塊
      for (let p = int(18, 36); p < N; p += int(20, 42)) cut(p, 0, p + 2, N);
      for (let p = int(18, 36); p < N; p += int(20, 42)) cut(0, p, N, p + 2);
      break;
    case 'stack':        // 堆棧：厚薄不一的橫條層層疊起，兩側階梯狀內縮
      for (let y = 0, k = 0; y < N; k++) { const h = int(13, 30), s = 4 + (k * 5) % 23; cut(0, y + h, N, y + h + 1); cut(0, y, s, y + h); cut(N - s, y, N, y + h); y += h + 1; }
      cut(143, 0, 147, N);
      break;
    case 'cache':        // 快取：四排細長的存儲條，條內切成小段
      for (let y = 0; y < N; y += 74) { cut(0, y + 70, N, y + 74); for (let x = int(14, 22); x < N; x += int(16, 26)) cut(x, y, x + 1, y + 70); }
      for (const y of [34, 108, 182, 256]) cut(0, y, N, y + 1);
      break;
    case 'ram':          // 內存：大小不一的存儲陣列（隨部件不同），約半數片內是成排的小塊，其餘是走線束或整塊
      for (const r of split(all, 62, 6)) { const u = rnd(); if (u < 0.5) dashes(r, [9, 13, 17][int(0, 2)], int(16, 34)); else if (u < 0.72) bundle(r); }
      break;
    case 'rom':          // 唯讀記憶體：均勻的方格，每格缺一角
      for (let p = 46; p < N; p += 49) { cut(p, 0, p + 3, N); cut(0, p, N, p + 3); }
      for (let y = 0; y < N; y += 49) for (let x = 0; x < N; x += 49) cut(x, y, x + 10, y + 10);
      break;
    case 'io':           // 輸入輸出：台前 50 排（教學區、加法器四周）維持滿員，以北是晶片與匯流到總線的走線
      pcb(50, N); cut(int(70, 130), 47, N, 50);
      confluence(int(24, 40), 205, 238, 5, 26, 1, 46); confluence(int(150, 170), 118, 92, 4, 21, -1);
      break;
    case 'dispctl':      // 顯示控制器：晶片，兩束走線各自匯流、轉折後再扇出
      pcb(0, N);
      confluence(int(16, 36), 40 + int(0, 30), 70 + int(0, 24), 5, 24, 1); confluence(int(140, 165), 250 - int(0, 24), 208 + int(0, 12), 5, 22, -1);
      break;
    case 'diskctl':      // 硬碟控制器：上下兩半，走線束在中段轉 45° 錯位
      route(20, 90, 40, 5, 2, 9, false); route(150, 150, -40, 5, 2, 9, false); route(225, 90, 30, 4, 2, 9, false);
      cut(0, 143, N, 146);
      break;
    case 'disk':         // 硬碟：文士的席列，每 22 排一條窄道，南北各兩條交錯的走道
      for (let y = 22, k = 0; y < N; y += 24, k++) cut(0, y, N, y + 2);
      for (let y = 0, k = 0; y < N; y += 24, k++) for (const x of [70 + (k % 3) * 9, 205 + (k % 4) * 7]) cut(x, y, x + 2, y + 22);
      break;
    case 'plugin_diff':  // 差分：等距網格，節點處開口較寬（差分格式的格點）
      for (let p = 38; p < N; p += 42) { cut(p, 0, p + 2, N); cut(0, p, N, p + 2); }
      for (let y = 38; y < N; y += 42) for (let x = 38; x < N; x += 42) cut(x - 4, y - 4, x + 6, y + 6);
      break;
    case 'plugin_fem':   // 有限元：方格加對角線的三角網格，格距由西往東加密
      for (let x = 72; x < N; x += x < 150 ? 72 : 48) cut(x, 0, x + 2, N);
      for (let y = 71; y < N; y += 72) cut(0, y, N, y + 2);
      for (let b = -4; b <= 4; b++) for (let x = 0; x < N; x++) cut(x, x + b * 72, x + 1, x + b * 72 + 2);
      break;
    case 'plugin_spec':  // 譜方法：直條由寬到窄（波數遞增），條高像一張頻譜
      for (let x = 0, w = 44; x < N; w = Math.max(6, Math.round(w * 0.84))) { cut(x + w, 0, x + w + 2, N); const h = Math.round(N * (0.55 + 0.4 * rnd())); cut(x, h, x + w, h + 4); x += w + 2; }
      break;
    case 'fpu':          // 浮點協處理器：中等的不規則塊，部分是走線束
      for (const r of split(all, 40, 4)) { const u = rnd(); if (u < 0.35) bundle(r); else if (u < 0.6) dashes(r, 15, 30); }
      break;
    case 'spare':        // 備用擴展槽：幾片整塊的大板，中間一道插槽
      split(all, 84, 5);
      cut(24, 140, N - 24, 144);
      break;
    default: throw new Error(`部件 ${key} 沒有版圖`);
  }
  return m;
}

// 全陣佔位的位元表：第 j 列第 i 格 = bits[j * OCC_W + (i >> 5)] 的第 (i & 31) 位元。
// zone：電路區 { rect: [i0, j0, 寬, 高], occ }，優先於其他規則
export const OCC_W = Math.ceil(N_SIDE / 32);
export function buildOccupancy(zone) {
  const bits = new Uint32Array(OCC_W * N_SIDE);
  const put = (i, j, v) => { const k = j * OCC_W + (i >> 5), b = 1 << (i & 31); if (v) bits[k] |= b; else bits[k] &= ~b; };
  for (let my = 0; my < GRID; my++) for (let mx = 0; mx < GRID; mx++) {
    const m = moduleLayout(mx, my), i0 = mx * PERIOD + AISLE, j0 = my * PERIOD + AISLE;
    for (let y = 0; y < INNER; y++) for (let x = 0; x < INNER; x++) if (m[y * INNER + x]) put(i0 + x, j0 + y, 1);
  }
  // 總線主幹：清空；兩側各 2 格是夾道的整列（通道之內的除外），騎兵的車道因此有完整的邊
  for (const { rect: [i0, j0, i1, j1], axis } of BUS.trunks) {
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) put(i, j, 0);
    const [a0, a1, b0, b1] = axis === 'j' ? [i0, i1, j0, j1] : [j0, j1, i0, i1];
    for (const a of [a0 - 2, a0 - 1, a1, a1 + 1]) for (let b = b0; b < b1; b++) {
      const [i, j] = axis === 'j' ? [a, b] : [b, a];
      if (i % PERIOD >= AISLE && j % PERIOD >= AISLE && !isTrunk(i, j)) put(i, j, 1);
    }
  }
  const [zi, zj, zw, zh] = zone.rect;
  for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) put(zi + x, zj + y, zone.occ[y * zw + x] > 0);
  return bits;
}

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
