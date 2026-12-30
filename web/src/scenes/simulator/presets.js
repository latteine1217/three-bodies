// 三體模擬器預設庫、行星觀測參數與組態序列化（零 three.js 依賴，可在 node 直接驗證）。
import { DEFAULTS, TEMPS, figure8, randomBound, parseInput } from '../chaotic_era/nbody.js';

// 沿用亂紀元影片（sim/sky.py + filmReference）的標準照度與自轉校準，讓模擬器不需先下載 orbits.bin / timeline.json 即可啟動
export const CANONICAL_REF = Object.freeze({
  observer: Object.freeze({
    axis: [0.06392317943051161, -0.006216271810362519, -0.9979354613882976],
    e1: [0, -0.9999805995212596, 0.006229011245943396],
    e2: [-0.9979548221896092, -0.0003981782035491144, -0.06392193929022805],
    omega: 11.781212754482652,
    lat: 0.4363323129985824,
  }),
  fluxUnit: 0.1801507250232896,
  groundRef: 0.279467954987612,
  lumRef: 0.56079423,
  sunGain: 4,
});

export const DEFAULT_OBSERVER = Object.freeze({ spinScale: 1, latDeg: 25 });
const DEG = Math.PI / 180;

export function makeObserver(obs = DEFAULT_OBSERVER) {
  const spinScale = obs?.spinScale ?? DEFAULT_OBSERVER.spinScale;
  const latDeg = obs?.latDeg ?? DEFAULT_OBSERVER.latDeg;
  return {
    ...CANONICAL_REF.observer,
    omega: CANONICAL_REF.observer.omega * spinScale,
    lat: latDeg * DEG,
  };
}

// 讓行星繞指定主星做近圓軌道（a：半徑，phi：相位角，inc：軌道傾角）
function planetAround(pos, vel, mass, host, a, phi, inc = 0) {
  const s = Math.sqrt(mass[host] / a);
  const c = Math.cos(phi), d = Math.sin(phi), ci = Math.cos(inc), si = Math.sin(inc);
  const [x, y, z] = pos[host], [u, v, w] = vel[host];
  return {
    p: [x + a * c, y + a * d * ci, z + a * d * si],
    v: [u - s * d, v + s * c * ci, w + s * c * si],
  };
}

// 週期解是純牛頓點質量的解，最近距離可小於太陽直徑（Butterfly I 為 0.011）：不判定碰撞，也不收束
const POINT_MASS = Object.freeze({ ...DEFAULTS, collide: false, contain: false });

// 1. 原著亂紀元（t = 9.0，對應 sim/simulate.py --seed 352 143）：由恆紀元切入大亂紀元、冰封與巨日逼近
function presetChaoticEra() {
  return {
    init: {
      mass: [1.000613, 1.002454, 1.001385],
      temp: [...TEMPS],
      pos: [
        [1.084422, -0.000856, 0.002208],
        [-0.588889, -0.344956, -0.000283],
        [-0.494069, 0.346179, -0.001924],
        [-0.675530, 0.754867, -0.005259],
      ],
      vel: [
        [-0.010908, 0.469374, -0.000676],
        [-1.078933, -0.126421, -0.002621],
        [1.090959, -0.342458, 0.003299],
        [2.139449, 0.220716, 0.122225],
      ],
    },
    params: { ...DEFAULTS },
    observer: { ...DEFAULT_OBSERVER },
  };
}

// 2. Chenciner & Montgomery (2000) 8 字形週期解
function presetFigure8() {
  return {
    init: figure8(),
    params: { ...POINT_MASS },
    observer: { ...DEFAULT_OBSERVER },
  };
}

// 3. Šuvakov & Dmitrašinović (2013) Moth I（I.B.1）
function presetMoth1() {
  const mass = [1, 1, 1];
  const vx = 0.464445, vy = 0.396060;
  const pos = [[-1, 0, 0], [1, 0, 0], [0, 0, 0]];
  const vel = [[vx, vy, 0], [vx, vy, 0], [-2 * vx, -2 * vy, 0]];
  const q = planetAround(pos, vel, mass, 0, 0.18, 0.6, 0.08);
  return {
    init: { mass, temp: [6200, 4200, 9200], pos: [...pos, q.p], vel: [...vel, q.v] },
    params: { ...POINT_MASS },
    observer: { ...DEFAULT_OBSERVER },
  };
}

// 4. Šuvakov & Dmitrašinović (2013) Butterfly I（I.A.1）
function presetButterfly1() {
  const mass = [1, 1, 1];
  const vx = 0.306893, vy = 0.125507;
  const pos = [[-1, 0, 0], [1, 0, 0], [0, 0, 0]];
  const vel = [[vx, vy, 0], [vx, vy, 0], [-2 * vx, -2 * vy, 0]];
  const q = planetAround(pos, vel, mass, 0, 0.28, 2.2, 0.05);
  return {
    init: { mass, temp: [5800, 3800, 8600], pos: [...pos, q.p], vel: [...vel, q.v] },
    params: { ...POINT_MASS },
    observer: { ...DEFAULT_OBSERVER },
  };
}

// 5. 階層雙星＋遠星（類似半人馬座 α）：長恆紀元夾帶週期性熱擾動
function presetBinaryDistant() {
  const mA = 1.0, mB = 0.85, mC = 0.45, M12 = mA + mB, Mtot = M12 + mC;
  const dIn = 1.15, dOut = 3.4;
  const vIn = Math.sqrt(M12 / dIn), vOut = Math.sqrt(Mtot / dOut);
  const com12X = -(mC / Mtot) * dOut, cX = (M12 / Mtot) * dOut;
  const tilt = 12 * DEG;
  // 遠星與雙星質心的速度沿同一傾斜方向反向分攤，總動量為 0
  const [com12V, cV] = [-(mC / Mtot) * vOut, (M12 / Mtot) * vOut].map((v) => [0, v * Math.cos(tilt), v * Math.sin(tilt)]);
  const pos = [
    [com12X - (mB / M12) * dIn, 0, 0],
    [com12X + (mA / M12) * dIn, 0, 0],
    [cX, 0, 0],
  ];
  const vel = [
    [0, com12V[1] - (mB / M12) * vIn, com12V[2]],
    [0, com12V[1] + (mA / M12) * vIn, com12V[2]],
    cV,
  ];
  const mass = [mA, mB, mC];
  const q = planetAround(pos, vel, mass, 0, 0.25, 1.1, 0.06);   // 此雙星的 S 型軌道穩定上限約 0.33（Holman & Wiegert 1999）
  return {
    init: { mass, temp: [6200, 4800, 3400], pos: [...pos, q.p], vel: [...vel, q.v] },
    params: { ...DEFAULTS, containR: 4.5 },
    observer: { ...DEFAULT_OBSERVER },
  };
}

// 6. 三日凌空：三顆太陽在行星同側近距離匯聚，地表同時見三輪烈日
function presetThreeSuns() {
  const mass = [1.0, 0.9, 1.1];
  const R = 0.48;
  const pos = [0, 1, 2].map((i) => {
    const a = i * 2 * Math.PI / 3 + 0.35;
    return [R * Math.cos(a), R * Math.sin(a), (i - 1) * 0.08];
  });
  const w = 1.05;
  const vel = pos.map(([x, y], i) => [-w * y, w * x, (i === 1 ? 0.12 : -0.06)]);
  // 扣除質心動量
  const M = mass[0] + mass[1] + mass[2];
  for (const q of [pos, vel]) {
    for (let k = 0; k < 3; k++) {
      const c = q.reduce((s, b, i) => s + mass[i] * b[k], 0) / M;
      q.forEach((b) => { b[k] -= c; });
    }
  }
  // 行星置於三日外側近距，以切向速度掠過，開局即見三日同掛高空
  const pPos = [0.92, -0.18, 0.05];
  const pVel = [0.35, 1.55, 0.08];
  return {
    init: { mass, temp: [5800, 3900, 9000], pos: [...pos, pPos], vel: [...vel, pVel] },
    params: { ...DEFAULTS },
    observer: { ...DEFAULT_OBSERVER },
  };
}

// 7. 隨機受束縛系統
function presetRandom(rnd = Math.random) {
  return {
    init: randomBound(rnd),
    params: { ...DEFAULTS },
    observer: { ...DEFAULT_OBSERVER },
  };
}

export const PRESETS = Object.freeze([
  { id: 'chaotic_era', name: '原著亂紀元', summary: '恆紀元轉入甩出、冰封與巨日', make: presetChaoticEra },
  { id: 'figure8', name: '8 字形解', summary: '三等質量經典週期軌道（點質量示範，忽略碰撞）', make: presetFigure8 },
  { id: 'moth1', name: '飛蛾解 Moth I', summary: '對稱週期解與緊密擾動（點質量示範，忽略碰撞）', make: presetMoth1 },
  { id: 'butterfly1', name: '蝴蝶解', summary: '高偏心率對稱交叉軌道（點質量示範，忽略碰撞）', make: presetButterfly1 },
  { id: 'binary_distant', name: '雙星＋遠星', summary: '長恆紀元與週期熱擾動', make: presetBinaryDistant },
  { id: 'three_suns', name: '三日凌空', summary: '三輪太陽近距同掛天際', make: presetThreeSuns },
  { id: 'random', name: '隨機束縛', summary: '每次生成新三體初值', make: presetRandom },
]);

export function buildPreset(id, rnd = Math.random) {
  const entry = PRESETS.find((p) => p.id === id) ?? PRESETS[0];
  return { id: entry.id, ...entry.make(rnd) };
}

// 擴充 parseInput：加入行星自轉倍率與觀測緯度檢查
export function parseSimInput(raw) {
  const base = parseInput(raw);
  const errors = [...base.errors];
  const spinRaw = raw.spinScale ?? DEFAULT_OBSERVER.spinScale;
  const latRaw = raw.latDeg ?? DEFAULT_OBSERVER.latDeg;
  const spinScale = String(spinRaw).trim() === '' ? NaN : Number(spinRaw);
  const latDeg = String(latRaw).trim() === '' ? NaN : Number(latRaw);
  if (!Number.isFinite(spinScale) || spinScale < 0.1 || spinScale > 4) {
    errors.push({ key: 'spinScale', msg: '自轉倍率要在 0.1 到 4 之間' });
  }
  if (!Number.isFinite(latDeg) || latDeg < -85 || latDeg > 85) {
    errors.push({ key: 'latDeg', msg: '觀測緯度要在 -85° 到 85° 之間' });
  }
  return {
    ...base,
    params: { ...base.params, collide: raw.collide ?? DEFAULTS.collide },
    observer: { spinScale, latDeg },
    errors,
  };
}

// 預設組態的 collide；不認得的名稱（含自訂初值的 null）為預設值
const presetCollide = (id) => PRESETS.find((p) => p.id === id)?.make().params.collide ?? DEFAULTS.collide;

// 精簡 JSON／URL hash 序列化。軌道是混沌的，影響軌道的數值一律輸出完整 double（JS 數字轉字串可無損往返）
// collide 為 true 時省略；只有預設名稱會讓解碼端還原成 false 時才必須寫出
export function serializeConfig({ init, params, observer = DEFAULT_OBSERVER, preset = null }) {
  const collide = params.collide ?? DEFAULTS.collide;
  return {
    v: 1,
    ...(preset ? { preset } : {}),
    m: [...init.mass],
    T: init.temp.map((x) => Math.round(x)),
    p: init.pos.map((r) => [...r]),
    u: init.vel.map((r) => [...r]),
    c: params.contain ? [params.containR, params.containK, params.containDamp] : 0,
    o: [observer.spinScale ?? 1, observer.latDeg ?? 25],
    ...(collide && presetCollide(preset) ? {} : { collide }),
  };
}

export function deserializeConfig(obj) {
  if (!obj || typeof obj !== 'object') return { errors: [{ key: 'json', msg: '組態格式錯誤' }] };
  const c = obj.c;
  const contain = c !== 0 && c !== false;
  const [containR, containK, containDamp] = Array.isArray(c) ? c : [DEFAULTS.containR, DEFAULTS.containK, DEFAULTS.containDamp];
  const [spinScale, latDeg] = Array.isArray(obj.o) ? obj.o : [DEFAULT_OBSERVER.spinScale, DEFAULT_OBSERVER.latDeg];
  if (!Array.isArray(obj.m) || obj.m.length !== 3 || !Array.isArray(obj.T) || obj.T.length !== 3
      || !Array.isArray(obj.p) || obj.p.length !== 4 || !Array.isArray(obj.u) || obj.u.length !== 4) {
    return { errors: [{ key: 'json', msg: '缺少必要天體欄位（m / T / p / u）' }] };
  }
  const parsed = parseSimInput({
    mass: obj.m,
    temp: obj.T,
    pos: obj.p,
    vel: obj.u,
    contain,
    containR,
    containK,
    containDamp,
    spinScale,
    latDeg,
    // 沒有 collide 欄位的連結（舊版或判定碰撞）：由預設名稱還原
    collide: typeof obj.collide === 'boolean' ? obj.collide : presetCollide(obj.preset),
  });
  return { ...parsed, preset: typeof obj.preset === 'string' ? obj.preset : null };
}

export function encodeConfigHash(cfg) {
  const json = JSON.stringify(serializeConfig(cfg));
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeConfigHash(token) {
  try {
    const b64 = token.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - b64.length % 4) % 4);
    const bin = atob(pad);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const obj = JSON.parse(new TextDecoder().decode(bytes));
    return deserializeConfig(obj);
  } catch {
    return { errors: [{ key: 'hash', msg: '分享連結已損毀或格式不符' }] };
  }
}
