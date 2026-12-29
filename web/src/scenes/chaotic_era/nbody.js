// 推演沙盒的物理：3 顆太陽＋行星，PEFRL 四階辛積分＋Plummer 軟化＋邊界收束。零 three.js 依賴，可在 node 測。
// 移植自使用者的 three-bodies 專案（MIT）js/physics.js 與 js/blackbody.js，參數依本專案單位重新標定。
// 單位與座標同 sim/simulate.py：G = 1、太陽質量 ~1、初始間距 ~1；x、y 為軌道面，z 向上。行星是無質量的試驗粒子。

// PEFRL 係數（Omelyan, Mryglod & Folk 2002）
const XI = 0.1786178958448091, LAMBDA = -0.2123418310626054, CHI = -0.06626458266981849;
const DRIFT = [XI, CHI, 1 - 2 * (CHI + XI), CHI, XI];
const KICK = [(1 - 2 * LAMBDA) / 2, LAMBDA, LAMBDA, (1 - 2 * LAMBDA) / 2];

export const R_SUN = 0.02;       // 質量 1 的太陽半徑（sim/sky.py）
export const STEP = 1e-4;        // 基準步長。每次推演依質量再等分成 sub 份，推演期間固定（變步長會破壞辛性質）
// 步長上限：最重一對太陽在軟化長度的自由落體時間 √(ε³/(m₁+m₂)) 的這個比例。三顆質量 10 靜止墜落近掠的能量漂移：
// 比例 0.32 時 2e-2、0.16 時 1e-3、0.12 時 3e-4（原本固定 1e-4，等於 1.3，漂移 33 倍）
const STEP_RATIO = 0.12;
const BURN = 1.75;               // 行星距太陽小於 1.75 倍半徑視為墜毀（simulate.py：R_BURN 0.035 / R_SUN 0.02）
const R_LEAVE = 3;               // 離質心超過此距離（simulate.py 的 R_VIEW）且未受束縛、仍向外 → 被甩出

export const DEFAULTS = {
  soft: 0.005,        // Plummer 軟化長度：太陽半徑的 1/4，正常間距下對軌道的影響 ~1e-5
  contain: true,
  containR: 3,        // 收束半徑：與 simulate.py 的 R_VIEW 相同；原始資料的太陽整段都在圈內
  containK: 1,        // 彈簧強度 k：a = k·G·M_sys·(r − R)。M_sys = 3 時以速度 1.5 越界約再飛 0.9 單位才折返，看得出減速過程
  containDamp: 0.5,   // 向外徑向阻尼率；與彈簧頻率 √(k·M_sys) 的比例 ~0.3，每次越界損失部分動能
};

export class NBody {
  // init: { mass: [3], pos: [[x,y,z] × 4], vel: [[x,y,z] × 4] }，第 4 個是行星
  constructor(init, params = {}) {
    this.p = { ...DEFAULTS, ...params };
    this.m = Float64Array.from([...init.mass, 0]);
    this.M = this.m[0] + this.m[1] + this.m[2];
    const pair = this.M - Math.min(...init.mass);   // 最大的兩體質量和
    this.sub = Math.max(1, Math.ceil(STEP / (STEP_RATIO * Math.sqrt(this.p.soft ** 3 / pair))));
    this.dt = STEP / this.sub;
    this.x = Float64Array.from(init.pos.flat());
    this.v = Float64Array.from(init.vel.flat());
    this.a = new Float64Array(12);
    this.damp = new Float64Array(9);
    this.com = new Float64Array(3);
    this.steps = 0;
    this.dissipated = 0;    // 收束阻尼累計帶走的能量
    this.crashed = -1;      // 行星撞上的太陽編號
    this.E0 = this.energy();
    // 漂移的分母：動能＋|位能|。總能量是兩者相消，接近拋物線軌道時 E0 ≈ 0，不能當分母；兩者皆下溢為 0 時取 1
    const ke = this.kinetic();
    this.scale = ke + Math.abs(this.E0 - ke) || 1;
  }

  get t() { return this.steps * this.dt; }

  centerOfMass() {
    const { m, x, com } = this;
    for (let k = 0; k < 3; k++) com[k] = (m[0] * x[k] + m[1] * x[3 + k] + m[2] * x[6 + k]) / this.M;
    return com;
  }

  accelerations() {
    const { x, v, a, m, M, p, damp } = this, e2 = p.soft * p.soft;
    a.fill(0);
    damp.fill(0);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 4; j++) {
      const I = i * 3, J = j * 3, dx = x[J] - x[I], dy = x[J + 1] - x[I + 1], dz = x[J + 2] - x[I + 2];
      const d2 = dx * dx + dy * dy + dz * dz + e2, q = 1 / (d2 * Math.sqrt(d2)), gi = m[j] * q, gj = m[i] * q;
      a[I] += gi * dx; a[I + 1] += gi * dy; a[I + 2] += gi * dz;
      a[J] -= gj * dx; a[J + 1] -= gj * dy; a[J + 2] -= gj * dz;
    }
    if (!p.contain) return;
    // 邊界收束：太陽離質心超過 R 時，彈簧把它拉回質心，另加只在向外運動時的徑向阻尼，所以會減速折返。行星不受此力。
    // 與原專案不同：力的反作用依質量分攤給三顆太陽（−F/M）。這正是彈簧位能 Σ½mk'(r−R)² 對座標的完整梯度
    // （r 量自質心，而質心隨太陽移動），少了它總動量與能量都不守恆，收束幾次後整個系統會漂走
    const c = this.centerOfMass(), K = p.containK * M;
    for (let i = 0; i < 3; i++) {
      const I = i * 3, rx = x[I] - c[0], ry = x[I + 1] - c[1], rz = x[I + 2] - c[2], r = Math.sqrt(rx * rx + ry * ry + rz * rz);
      if (r <= p.containR) continue;
      const u = [rx / r, ry / r, rz / r];
      let vr = 0;
      for (let k = 0; k < 3; k++) vr += (v[I + k] - (m[0] * v[k] + m[1] * v[3 + k] + m[2] * v[6 + k]) / M) * u[k];
      const spring = K * (r - p.containR), drag = vr > 0 ? p.containDamp * vr : 0;
      for (let k = 0; k < 3; k++) {
        for (let j = 0; j < 3; j++) {
          const share = (j === i ? 1 : 0) - m[i] / M;
          a[j * 3 + k] -= share * (spring + drag) * u[k];
          damp[j * 3 + k] -= share * drag * u[k];
        }
      }
    }
  }

  step() {
    const { x, v, a, m, damp, dt } = this, n = this.crashed < 0 ? 12 : 9;   // 墜毀後行星停在原處
    for (let s = 0; s < 5; s++) {
      const c = DRIFT[s] * dt;
      for (let k = 0; k < n; k++) x[k] += c * v[k];
      if (s === 4) break;
      this.accelerations();
      const d = KICK[s] * dt;
      for (let k = 0; k < 9; k++) this.dissipated -= m[(k / 3) | 0] * damp[k] * d * (v[k] + 0.5 * d * a[k]);
      for (let k = 0; k < n; k++) v[k] += d * a[k];
    }
    this.steps++;
    if (this.crashed < 0) for (let i = 0; i < 3; i++) if (this.sunDistance(i) < BURN * sunRadius(m[i])) this.crashed = i;
  }

  sunDistance(i) {
    const { x } = this, I = i * 3;
    return Math.hypot(x[I] - x[9], x[I + 1] - x[10], x[I + 2] - x[11]);
  }

  kinetic() {
    const { v, m } = this;
    return [0, 1, 2].reduce((e, i) => e + 0.5 * m[i] * (v[i * 3] ** 2 + v[i * 3 + 1] ** 2 + v[i * 3 + 2] ** 2), 0);
  }

  // 太陽系統的總能量（含收束彈簧位能）；行星無質量，不計
  energy() {
    const { x, m, M, p } = this;
    let e = this.kinetic();
    for (let i = 0; i < 3; i++) {
      const I = i * 3;
      for (let j = i + 1; j < 3; j++) { const J = j * 3; e -= m[i] * m[j] / Math.hypot(x[J] - x[I], x[J + 1] - x[I + 1], x[J + 2] - x[I + 2], p.soft); }
    }
    if (p.contain) for (const [i, r] of this.radii().entries()) if (r > p.containR) e += 0.5 * m[i] * p.containK * M * (r - p.containR) ** 2;
    return e;
  }

  // 相對能量漂移：扣掉阻尼帶走的部分，剩下的是積分誤差
  drift() { return (this.energy() + this.dissipated - this.E0) / this.scale; }

  // 三顆太陽到質心的距離
  radii() {
    const c = this.centerOfMass(), { x } = this;
    return [0, 3, 6].map((I) => Math.hypot(x[I] - c[0], x[I + 1] - c[1], x[I + 2] - c[2]));
  }

  // 行星被甩出：在 R_LEAVE 之外、相對質心的能量為正（未受束縛）、仍在遠離
  ejected() {
    if (this.crashed >= 0) return false;
    const { x, v, m, M } = this, c = this.centerOfMass();
    let r2 = 0, v2 = 0, out = 0, pot = 0;
    for (let k = 0; k < 3; k++) {
      const r = x[9 + k] - c[k], w = v[9 + k] - (m[0] * v[k] + m[1] * v[3 + k] + m[2] * v[6 + k]) / M;
      r2 += r * r; v2 += w * w; out += r * w;
    }
    for (let i = 0; i < 3; i++) pot -= m[i] / this.sunDistance(i);
    return r2 > R_LEAVE * R_LEAVE && out > 0 && 0.5 * v2 + pot > 0;
  }
}

// === 恆星性質（假設）===
// 半徑 R ∝ M^0.8（主序星近似）；光度 L ∝ R²T⁴，以質量 1、T_REF 的太陽為 1
// T_REF 略低於恆紀元主星（太陽 C，8000 K），補上原資料中 A、B 較亮的份額：「目前時刻」在恆紀元推演時照度接近 1
export const T_REF = 7400;
export const T_RANGE = [1000, 40000];   // 黑體色近似的有效範圍（K）
export const sunRadius = (mass) => R_SUN * Math.pow(mass, 0.8);
export const luminosity = (mass, T) => Math.pow(mass, 1.6) * Math.pow(T / T_REF, 4);

// 黑體色（Tanner Helland 近似），回傳線性 RGB
export function blackbody(T) {
  const t = Math.min(Math.max(T, T_RANGE[0]), T_RANGE[1]) / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  return [r, g, b].map((c) => { const s = Math.min(Math.max(c / 255, 0), 1); return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
}

// === 預設初始條件 ===
export const TEMPS = [5400, 3900, 8000];   // 接近原資料三顆太陽的顏色（黃、紅、藍白）

// 行星繞 host 的圓軌道（a：半徑，phi：相位）
function planetAround(pos, vel, mass, host, a, phi) {
  const s = Math.sqrt(mass[host] / a), c = Math.cos(phi), d = Math.sin(phi), [x, y, z] = pos[host], [u, v, w] = vel[host];
  return { p: [x + a * c, y + a * d, z], v: [u - s * d, v + s * c, w] };
}

export function figure8() {   // Chenciner & Montgomery 的 8 字形解，等質量，週期 FIG8_PERIOD
  const X = [-0.97000436, 0.24308753, 0], V = [-0.93240737, -0.86473146, 0], h = V.map((c) => -c / 2);
  const mass = [1, 1, 1], pos = [X, X.map((c) => -c), [0, 0, 0]], vel = [h, [...h], V], q = planetAround(pos, vel, mass, 0, 0.2, Math.PI);
  return { mass, temp: [...TEMPS], pos: [...pos, q.p], vel: [...vel, q.v] };
}
export const FIG8_PERIOD = 6.32591398;

// 隨機但受束縛：三顆太陽繞質心的近圓運動加擾動（做法同原專案 reset()），總能量須為負且彼此不太近
export function randomBound(rnd = Math.random) {
  const u = (a, b) => a + (b - a) * rnd();
  for (;;) {
    const mass = [0, 1, 2].map(() => u(0.7, 1.4)), M = mass[0] + mass[1] + mass[2], a0 = u(0, 2 * Math.PI);
    const pos = [0, 1, 2].map((i) => { const r = u(0.7, 1.1), a = a0 + i * 2 * Math.PI / 3 + u(-0.4, 0.4); return [r * Math.cos(a), r * Math.sin(a), u(-0.25, 0.25)]; });
    const w = u(0.5, 0.9), vel = pos.map(([x, y]) => [-w * y + u(-0.25, 0.25), w * x + u(-0.25, 0.25), u(-0.1, 0.1)]);
    for (const q of [pos, vel]) for (let k = 0; k < 3; k++) { const c = q.reduce((s, b, i) => s + mass[i] * b[k], 0) / M; q.forEach((b) => { b[k] -= c; }); }
    const sep = [[0, 1], [1, 2], [0, 2]].map(([i, j]) => Math.hypot(...pos[i].map((c, k) => c - pos[j][k])));
    const host = Math.floor(rnd() * 3), q = planetAround(pos, vel, mass, host, 0.2 * Math.min(...sep), u(0, 2 * Math.PI));
    const init = { mass, temp: mass.map(() => Math.round(u(35, 100)) * 100), pos: [...pos, q.p], vel: [...vel, q.v] };
    if (Math.min(...sep) > 0.6 && new NBody(init).E0 < -0.5) return init;
  }
}

// === 輸入檢查 ===
export const NAMES = ['太陽 A', '太陽 B', '太陽 C', '三體星'];
// 位置、速度與質量的上限是為了讓積分準確且每幀算得完（步長隨質量縮短），不是物理限制
const LIMIT = { pos: 10, vel: 30, mass: 10 }, LABEL = { pos: '位置', vel: '速度' };
const PARAMS = { containR: ['收束半徑', 0.5, 20], containK: ['收束強度', 0, 10], containDamp: ['收束阻尼', 0, 5] };
const number = (s) => (String(s).trim() === '' ? NaN : Number(s));

// raw 的形狀同初始條件，但值為輸入框的文字；回傳 { init, params, errors: [{ key, msg }] }，key 對應輸入框的 data-key
export function parseInput(raw) {
  const errors = [], bad = (key, msg) => { errors.push({ key, msg }); return NaN; };
  const read = (key, text, name, ok, hint) => { const x = number(text); return !Number.isFinite(x) ? bad(key, `${name}不是數字`) : ok(x) ? x : bad(key, `${name}${hint}`); };
  const mass = raw.mass.map((s, i) => read(`mass.${i}`, s, `${NAMES[i]}的質量`, (x) => x > 0 && x <= LIMIT.mass, `要大於 0 且不超過 ${LIMIT.mass}`));
  const temp = raw.temp.map((s, i) => read(`temp.${i}`, s, `${NAMES[i]}的溫度`, (x) => x >= T_RANGE[0] && x <= T_RANGE[1], `要在 ${T_RANGE[0]} 到 ${T_RANGE[1]} K 之間`));
  const [pos, vel] = ['pos', 'vel'].map((f) => raw[f].map((row, i) => row.map((s, k) =>
    read(`${f}.${i}.${k}`, s, `${NAMES[i]}的${LABEL[f]} ${'xyz'[k]} `, (x) => Math.abs(x) <= LIMIT[f], `要在 ±${LIMIT[f]} 之間`))));
  const params = { contain: raw.contain };
  for (const [k, [name, lo, hi]] of Object.entries(PARAMS)) params[k] = raw.contain ? read(k, raw[k], name, (x) => x >= lo && x <= hi, `要在 ${lo} 到 ${hi} 之間`) : DEFAULTS[k];
  if (!errors.length) for (let i = 0; i < 3; i++) for (let j = i + 1; j < 4; j++) {
    const d = Math.hypot(...pos[i].map((c, k) => c - pos[j][k])), min = j < 3 ? sunRadius(mass[i]) + sunRadius(mass[j]) : BURN * sunRadius(mass[i]);
    if (d <= min) bad(`pos.${j}.0`, `${NAMES[i]}與${NAMES[j]}重疊，距離要大於 ${min.toFixed(3)}`);
  }
  return { init: { mass, temp, pos, vel }, params, errors };
}
