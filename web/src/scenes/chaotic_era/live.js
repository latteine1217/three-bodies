// 地面即時天象：由推演的位置與速度，逐步算出地面畫面所需的 state（timeline.js 的 newState）。零 three.js 依賴，可在 node 測。
// 公式移植自 sim/sky.py（地平座標、視半徑、照度、熱慣性、時間重映射）與 blender/scenes/chaotic_era/build.py
// （night_amount、auto_exposure、build_suns 的光源淡出）。與影片的差異：
//   曝光 ev、暗夜程度 dark：影片是前後對稱的平均（31 幀、9 幀），用到未來資訊；這裡改成只看過去的一階低通，亮暗轉換晚幾幀
//   時間重映射的可見度：影片看太陽中心的仰角，這裡看圓盤上緣（視半徑 30° 的太陽中心在 -20° 時仍有一部分在天上）
// 座標：模擬座標 z 向上；地面為 three.js 的 東 = +X、天頂 = +Y、北 = -Z

const DEG = Math.PI / 180;
export const TAU = 0.3;            // 地表熱慣性時間常數（模擬單位，sky.py 的 --tau）
export const STEP_DEG = 2.6;       // 1× 速度下，天上最快的可見運動每 1/30 秒的角度（影片為 2.61°）
export const RATE = STEP_DEG * DEG * 30;   // 同上，每秒弧度
const FRAME = STEP_DEG * DEG;      // 天空轉過這麼多 = 影片的一幀；曝光適應以此計時，變速時與影片一樣跟著變快
const EV_TAU = 7, DARK_TAU = 3;    // 曝光與暗夜的適應時間（影片幀）；約為影片平均窗的標準差（8.9、2.6 幀）
const FLUX_CAP = 60;               // 光源強度的照度上限（build_suns）

const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
const smoothstep = (x, a, b) => { if (x <= a) return 0; if (x >= b) return 1; x = (x - a) / (b - a); return x * x * (3 - 2 * x); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// 暗夜程度（額外曝光、補光、降飽和）：night 乘上「剩餘太陽照度」的權重。只看 night 會把太陽還在地平線的黃昏（f1426：
// 照度 0.22）也拉亮；改看自動曝光是否到上限則會在日落後曝光爬升的 ~20 幀內近乎全黑。
// 太陽都已沒入地平線時 night 可能還不到 1（暮光），短夜（f165~170）會整段全黑：仰角 0°~-3° 之間補上
const DARK_LIT = 0.075;   // 恆紀元照度 = 1
export function darkness(sun, energy, night, sunGain) {
  const top = Math.asin(Math.max(...sun.map((d) => d[1]))) * (180 / Math.PI);
  const lit = (energy[0] + energy[1] + energy[2]) / sunGain;
  return Math.max(night, 1 - smoothstep(top, -3, 0)) * clamp(1 - lit / DARK_LIT, 0, 1);
}

// 曝光用的場景亮度（auto_exposure 的 lum）；el：各太陽仰角（度）
function sceneLum(flux, el) {
  let y = 1e-3;
  for (let i = 0; i < 3; i++) y += flux[i] * Math.max(Math.sin(el[i] * DEG), 0) + 0.25 * Math.min(flux[i], 20) * smoothstep(el[i], -10, 3);
  return y;
}

// 視半徑 R 的近圓盤蓋住視半徑 r 的遠圓盤的面積比例；d 為圓心角距。以平面圓計算（被遮的遠方太陽視半徑小，曲率可忽略）
export function discOverlap(r, R, d) {
  if (d >= r + R) return 0;
  if (d <= Math.abs(R - r)) return R >= r ? 1 : (R / r) ** 2;
  const a = r * r * Math.acos(clamp((d * d + r * r - R * R) / (2 * d * r), -1, 1)), b = R * R * Math.acos(clamp((d * d + R * R - r * r) / (2 * d * R), -1, 1));
  const kite = 0.5 * Math.sqrt(Math.max((r + R - d) * (d + r - R) * (d - r + R) * (d + r + R), 0));
  return clamp((a + b - kite) / (Math.PI * r * r), 0, 1);
}

// 日食：由行星看出去，各太陽圓盤未被較近太陽遮住的比例。x：位置（同 NBody.x），radius：太陽半徑。
// 行星遠小於太陽，全球用同一個比例。兩顆太陽同時遮同一顆時以相乘近似（介於完全重疊與完全不重疊之間）
export function sunVisibility(x, radius) {
  const rel = [0, 1, 2].map((i) => [0, 1, 2].map((k) => x[i * 3 + k] - x[9 + k])), d = rel.map((r) => Math.sqrt(dot(r, r)));
  const ang = d.map((v, i) => Math.asin(Math.min(radius[i] / v, 1)));
  return [0, 1, 2].map((i) => {
    let seen = 1;
    for (let j = 0; j < 3; j++) if (d[j] < d[i]) seen *= 1 - discOverlap(ang[i], ang[j], Math.acos(clamp(dot(rel[i], rel[j]) / (d[i] * d[j]), -1, 1)));
    return seen;
  });
}

// 觀測者在模擬時間 t 的地平座標軸（模擬座標）
export function horizon({ axis, e1, e2, omega, lat }, t) {
  const c = Math.cos(omega * t), s = Math.sin(omega * t), cl = Math.cos(lat), sl = Math.sin(lat);
  const eq = [0, 1, 2].map((k) => c * e1[k] + s * e2[k]), up = eq.map((v, k) => cl * v + sl * axis[k]), east = cross(axis, eq);
  return { east, up, north: cross(up, east) };
}

export class LiveSky {
  // ref：正規化基準與觀測者（presets.js 的 CANONICAL_REF）
  constructor(ref) {
    this.ref = ref;
    this.sun = [[0, 1, 0], [0, 1, 0], [0, 1, 0]];
    for (const k of ['el', 'ang', 'dist', 'flux', 'full', 'energy']) this[k] = [0, 0, 0];
  }

  // stars：{ gain: [3]（距離 1 處的照度，恆紀元 = 1）, radius: [3] }；t：絕對模擬時間（決定自轉相位）
  // 溫度取目前位置的全日平均（不計日食：食的時間遠短於一天），曝光取當下值
  reset(stars, x, v, t) {
    this.stars = stars;
    this.evaluate(x, v, t);
    this.heat = 0;
    for (let k = 0, n = 48; k < n; k++) { const { up } = horizon(this.ref.observer, t + k / n * 2 * Math.PI / this.ref.observer.omega);
      for (let i = 0; i < 3; i++) this.heat += this.full[i] * Math.max(dot(this.dir[i], up), 0) / n; }
    this.stepDensity = this.density;
    this.ev = this.rawEv;
    this.dark = this.rawDark;
  }

  // 由位置 x、速度 v（各 12 個數：三顆太陽＋行星）算瞬時量。density：天上最快的可見運動（弧度／模擬單位），不低於星空的 Ω
  evaluate(x, v, t) {
    const { observer: o, lumRef, sunGain } = this.ref, { gain, radius } = this.stars, { east, up, north } = horizon(o, t);
    this.t = t;
    this.dir = [];
    this.ground = 0;
    this.density = o.omega;
    let day = 0;
    const seen = sunVisibility(x, radius);   // 日食依未遮圓盤比例減少照度、直射光與加熱
    for (let i = 0; i < 3; i++) {
      const r = [0, 1, 2].map((k) => x[i * 3 + k] - x[9 + k]), w = [0, 1, 2].map((k) => v[i * 3 + k] - v[9 + k]);
      const d = Math.sqrt(dot(r, r)), u = this.dir[i] = r.map((c) => c / d), vr = dot(w, u), y = clamp(dot(u, up), -1, 1);
      this.sun[i][0] = dot(u, east); this.sun[i][1] = y; this.sun[i][2] = -dot(u, north);
      const el = this.el[i] = Math.asin(y) / DEG, sin = Math.min(radius[i] / d, 1), a = this.ang[i] = Math.asin(sin);
      this.dist[i] = d;
      this.full[i] = gain[i] / (d * d);
      const f = this.flux[i] = this.full[i] * seen[i];
      this.energy[i] = sunGain * Math.min(f, FLUX_CAP) * smoothstep(el, -1.5, 2);
      this.ground += f * Math.max(y, 0);
      day += Math.min(f / 0.3, 1) * smoothstep(el, -18, 3);
      // 地平座標中的角速度 = 慣性座標的角速度減去自轉；視半徑變化率 = tan(a)·|vr|/d
      const spin = cross(o.axis, u), move = Math.hypot(...[0, 1, 2].map((k) => (w[k] - vr * u[k]) / d - o.omega * spin[k]));
      const swell = 4 * sin / Math.sqrt(Math.max(1 - sin * sin, 1e-6)) * Math.abs(vr) / d;
      this.density = Math.max(this.density, smoothstep(el + a / DEG, -8, 2) * Math.max(move, swell));
    }
    this.night = clamp(1 - day, 0, 1);
    this.rawEv = clamp(-0.5 * Math.log2(sceneLum(this.flux, this.el) / lumRef), -2.5, 3);
    this.rawDark = darkness(this.sun, this.energy, this.night, sunGain);
  }

  get temp() { return Math.log10(Math.max(this.heat, 1e-4) / this.ref.groundRef); }

  // 推進 h 模擬單位（位置已由 NBody 更新）；回傳天空這段時間轉過的弧度
  step(x, v, t, h) {
    this.evaluate(x, v, t);
    this.stepDensity = this.density;
    const turn = this.density * h, n = turn / FRAME;
    this.heat += (this.ground - this.heat) * h / TAU;
    this.ev += (this.rawEv - this.ev) * (1 - Math.exp(-n / EV_TAU));
    this.dark += (this.rawDark - this.dark) * (1 - Math.exp(-n / DARK_TAU));
    return turn;
  }

  // 畫面要顯示的時刻：推演以整步前進，超過目標時間最多一步（天空 0.07° 以上，慢速時看得出一頓一頓），線性退回目標時間再算。
  // excess ≤ 0：超出的弧度，以最近一步的 stepDensity 計。evaluate 會改寫 density，若用它換算，暫停時每幀都會再往回退
  settle(x, v, t, excess) {
    const over = excess / this.stepDensity;
    this.evaluate(x.map((c, k) => c + v[k] * over), v, t + over);
  }

  // 寫進 newState() 的 state
  fill(out) {
    for (let i = 0; i < 3; i++) { out.sunDir[i].set(...this.sun[i]); out.ang[i] = this.ang[i]; out.dist[i] = this.dist[i]; out.flux[i] = this.flux[i]; out.energy[i] = this.energy[i]; }
    for (const k of ['t', 'temp', 'ev', 'night', 'dark']) out[k] = this[k];
    return out;
  }
}

// 第一次進地表的取景：朝向當下最亮的太陽，沒有太陽時朝東等日出（三顆都由東方升起）；俯仰固定。
// yaw = 方位角（0 = 北、90° = 東），弧度
const PITCH = 18 * DEG;   // 垂直視角 72° 時看得到仰角 -18°~54°
export function aimSun(sky) {
  const score = (i) => Math.min(sky.flux[i], FLUX_CAP) * smoothstep(sky.el[i] + sky.ang[i] / DEG, -6, 0);
  let top = 0;
  for (let i = 1; i < 3; i++) if (score(i) > score(top)) top = i;
  const s = sky.sun[top];
  return { yaw: score(top) > 0 ? Math.atan2(s[0], -s[2]) : Math.PI / 2, pitch: PITCH };
}
