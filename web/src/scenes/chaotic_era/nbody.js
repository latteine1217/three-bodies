// 推演沙盒的物理：3 顆太陽＋行星，PEFRL 四階辛積分＋太陽接觸判定＋邊界收束。零 three.js 依賴，可在 node 測。
// 移植自使用者的 three-bodies 專案（MIT）js/physics.js 與 js/blackbody.js，參數依本專案單位重新標定。
// 單位與座標同 sim/simulate.py：G = 1、太陽質量 ~1、初始間距 ~1；x、y 為軌道面，z 向上。行星是無質量的試驗粒子。

// PEFRL 係數（Omelyan, Mryglod & Folk 2002）
const XI = 0.1786178958448091, LAMBDA = -0.2123418310626054, CHI = -0.06626458266981849;
const DRIFT = [XI, CHI, 1 - 2 * (CHI + XI), CHI, XI];
const KICK = [(1 - 2 * LAMBDA) / 2, LAMBDA, LAMBDA, (1 - 2 * LAMBDA) / 2];

export const R_SUN = 0.02;       // 質量 1 的太陽半徑（sim/sky.py）
export const STEP = 1e-4;        // 基準步長：step() 每次前進 STEP / sub，推演期間固定
// 步長對當下時間尺度的比例。固定步長時的尺度是最近允許距離 d 的自由落體時間 √(d³/(m₁+m₂))；
// 質量 1 的太陽接觸距離 0.04，尺度 5.7e-3，因此 sub = 1
const STEP_RATIO = 0.02;
const MAX_SUB = 16;              // 極小質量的太陽半徑極小，等分超過此數時改用自適應步長，不讓整段推演都付最密步長的代價
// 自適應時每個基準步長最多的內部步數。1×、60 fps 每幀 20 個基準步長，因此內部步數不超過 5000
const MAX_INNER = 250;
// 點質量模式的能量漂移上限，超過即數值失效。量測（19 組週期解各 40 週期）：維持週期軌道時 ≤ 2e-7，偏離後未失效的最大 1.4e-5；
// 交會近到步長下限解析不了時，一步就跳到 7e-4 以上，之後的軌道沒有意義
export const DRIFT_LIMIT = 1e-4;
const PAIRS = [[0, 1], [0, 2], [1, 2]];
const BURN = 1.75;               // 行星距太陽小於 1.75 倍半徑視為墜毀（simulate.py：R_BURN 0.035 / R_SUN 0.02）
const R_LEAVE = 3;               // 離質心超過此距離（simulate.py 的 R_VIEW）且未受束縛、仍向外 → 被甩出

export const DEFAULTS = {
  soft: 0,            // Plummer 軟化長度。0 是純牛頓引力；不為 0 時週期解不再閉合（0.005 時 Butterfly I 一週期差 0.37）
  collide: true,      // 兩顆太陽距離小於半徑和即停止推演；false 為點質量，可任意接近，改用自適應步長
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
    const R = init.mass.map(sunRadius);
    this.touch = PAIRS.map(([i, j]) => R[i] + R[j]);
    const fall = Math.min(...PAIRS.map(([i, j], k) => Math.sqrt(this.touch[k] ** 3 / (this.m[i] + this.m[j]))), ...R.map((r, i) => Math.sqrt((BURN * r) ** 3 / this.m[i])));
    const sub = Math.ceil(STEP / (STEP_RATIO * fall));
    this.adaptive = !this.p.collide || !(sub <= MAX_SUB);   // 質量小到 fall 下溢為 0 或 NaN 時也走自適應
    this.sub = this.adaptive ? 1 : sub;
    this.dt = STEP / this.sub;
    this.x = Float64Array.from(init.pos.flat());
    this.v = Float64Array.from(init.vel.flat());
    this.a = new Float64Array(12);
    this.damp = new Float64Array(9);
    this.com = new Float64Array(3);
    this.steps = 0;
    this.dissipated = 0;    // 收束阻尼累計帶走的能量
    this.crashed = -1;      // 行星撞上的太陽編號
    this.collision = null;  // 相撞的兩顆太陽 { i, j, t }；之後 step() 不再前進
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

  // 前進一個 dt；相撞後不再前進
  step() {
    if (this.collision) return;
    this.steps++;
    if (!this.adaptive) { this.advance(this.dt); return; }
    // 每一步依當下狀態重選步長，並等分剩餘時間，恰好落在 dt 的整數倍
    for (let left = this.dt, n = 2; n > 1 && !this.collision; left -= left / n) {
      n = Math.max(1, Math.ceil(left / Math.max(this.stepSize(), this.dt / MAX_INNER) - 1e-9));
      this.advance(left / n);
    }
  }

  // 自適應步長：各對天體的 1/τ² = M/r³ + v²/r²（自由落體與掠過時間）取最短的 τ。
  // 只看步首的 τ 時，接近與遠離的步長不對稱，能量誤差累積較快；除以 1 − h'/2 換成步中點的 τ，近似時間可逆
  // （比例 0.04 時，掠過 1e-3 之後的能量誤差由 2.7e-7 降到 3.7e-8）。比例 0.02 時掠過途中最大 2.8e-7
  stepSize() {
    const { x, v, m, p } = this, e2 = p.soft * p.soft;
    let q = 0, dq = 0;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < (this.crashed < 0 ? 4 : 3); j++) {
      const I = i * 3, J = j * 3, dx = x[J] - x[I], dy = x[J + 1] - x[I + 1], dz = x[J + 2] - x[I + 2];
      const u = v[J] - v[I], w = v[J + 1] - v[I + 1], s = v[J + 2] - v[I + 2];
      const r2 = dx * dx + dy * dy + dz * dz + e2, f = (m[i] + m[j]) / (r2 * Math.sqrt(r2)), c = (u * u + w * w + s * s) / r2;
      if (f + c > q) { q = f + c; dq = -(dx * u + dy * w + dz * s) / r2 * (5 * f + 2 * c); }
    }
    const h = STEP_RATIO / Math.sqrt(q), dh = -0.5 * h * dq / q;
    return h / (1 - 0.5 * dh);
  }

  // PEFRL 一步，步長 dt
  advance(dt) {
    const { x, v, a, m, damp } = this, n = this.crashed < 0 ? 12 : 9;   // 墜毀後行星停在原處
    for (let s = 0; s < 5; s++) {
      const c = DRIFT[s] * dt;
      for (let k = 0; k < n; k++) x[k] += c * v[k];
      if (s === 4) break;
      this.accelerations();
      const d = KICK[s] * dt;
      for (let k = 0; k < 9; k++) this.dissipated -= m[(k / 3) | 0] * damp[k] * d * (v[k] + 0.5 * d * a[k]);
      for (let k = 0; k < n; k++) v[k] += d * a[k];
    }
    if (this.p.collide) for (let k = 0; k < 3; k++) {
      const [i, j] = PAIRS[k], I = i * 3, J = j * 3;
      if (Math.hypot(x[I] - x[J], x[I + 1] - x[J + 1], x[I + 2] - x[J + 2]) < this.touch[k]) { this.collision = { i, j, t: this.t }; break; }
    }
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

  // 點質量模式是否已數值失效。由呼叫端檢查並停止推演（step() 仍會前進）；判定碰撞時太陽在接觸前就停住，不會發生
  imprecise() { return !this.p.collide && Math.abs(this.drift()) > DRIFT_LIMIT; }

  // 三顆太陽到質心的距離
  radii() {
    const c = this.centerOfMass(), { x } = this;
    return [0, 3, 6].map((I) => Math.hypot(x[I] - c[0], x[I + 1] - c[1], x[I + 2] - c[2]));
  }

  // 行星被甩出：在 R_LEAVE 之外、相對質心的能量為正、仍在遠離，且不受任何一顆太陽束縛
  // （太陽自己飛出圈外時，繞著它的行星相對質心的能量也會為正）。
  // 兩體能量 ≤ 0 只在該太陽的勢力範圍內（離它比它與最近鄰太陽間距的一半還近）才算束縛：飛遠的行星與某顆太陽的速度
  // 碰巧接近時，兩體能量也會短暫為負。係數取 1/3 到 1 的結果相同（200 組隨機、30 單位）
  ejected() {
    if (this.crashed >= 0) return false;
    const { x, v, m, M } = this, c = this.centerOfMass();
    let r2 = 0, v2 = 0, out = 0, pot = 0;
    for (let k = 0; k < 3; k++) {
      const r = x[9 + k] - c[k], w = v[9 + k] - (m[0] * v[k] + m[1] * v[3 + k] + m[2] * v[6 + k]) / M;
      r2 += r * r; v2 += w * w; out += r * w;
    }
    for (let i = 0; i < 3; i++) {
      const I = i * 3, phi = m[i] / this.sunDistance(i);
      const bound = 0.5 * ((v[9] - v[I]) ** 2 + (v[10] - v[I + 1]) ** 2 + (v[11] - v[I + 2]) ** 2) <= phi;
      const near = Math.min(...[0, 3, 6].filter((J) => J !== I).map((J) => Math.hypot(x[I] - x[J], x[I + 1] - x[J + 1], x[I + 2] - x[J + 2])));
      if (bound && this.sunDistance(i) < near / 2) return false;
      pot -= phi;
    }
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
// 位置、速度與質量的上限是為了讓積分準確且每幀算得完（步長隨質量縮短），不是物理限制。
// 質量下限：接觸距離隨 m^0.8 縮小，但自適應步長有下限 STEP / MAX_INNER = 4e-7。兩顆太陽以速度上限對撞（相對速度 60）時每步走 2.4e-5，
// 質量 0.001 的接觸距離 1.6e-4 是它的 6 倍以上；1e-4 只有 2.5e-5，會互相穿過而判定不到相撞
const LIMIT = { pos: 10, vel: 30, mass: 10, minMass: 0.001 }, LABEL = { pos: '位置', vel: '速度' };
const PARAMS = { containR: ['收束半徑', 0.5, 20], containK: ['收束強度', 0, 10], containDamp: ['收束阻尼', 0, 5] };
const number = (s) => (String(s).trim() === '' ? NaN : Number(s));

// raw 的形狀同初始條件，但值為輸入框的文字；回傳 { init, params, errors: [{ key, msg }] }，key 對應輸入框的 data-key
export function parseInput(raw) {
  const errors = [], bad = (key, msg) => { errors.push({ key, msg }); return NaN; };
  const read = (key, text, name, ok, hint) => { const x = number(text); return !Number.isFinite(x) ? bad(key, `${name}不是數字`) : ok(x) ? x : bad(key, `${name}${hint}`); };
  const mass = raw.mass.map((s, i) => read(`mass.${i}`, s, `${NAMES[i]}的質量`, (x) => x >= LIMIT.minMass && x <= LIMIT.mass, `要在 ${LIMIT.minMass} 到 ${LIMIT.mass} 之間`));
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
