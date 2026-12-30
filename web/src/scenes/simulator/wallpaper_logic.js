// 動態桌布的邏輯：幀率節流、換組時機、鏡頭環繞。零 three.js 與 DOM 依賴，可在 node 直接驗證。
import { NBody } from '../chaotic_era/nbody.js';
import { PRESETS, buildPreset } from './presets.js';

export const FPS = 30;
export const MAX_DT = 0.1;          // 單幀最多推進的秒數：休眠、暫停或卡頓之後直接從當下繼續，不補算
export const DEFAULT_SPEED = 0.5;   // 相對模擬器的 1×；8 字形解約 110 秒走完一圈
const SPEED_RANGE = [0.05, 4];      // 上限同模擬器的倍速選單

export function parseSpeed(raw) {
  const x = raw === null || String(raw).trim() === '' ? NaN : Number(raw);
  return Number.isFinite(x) ? Math.min(Math.max(x, SPEED_RANGE[0]), SPEED_RANGE[1]) : DEFAULT_SPEED;
}

// 把 rAF 節流到 fps：依固定節拍排下一幀，螢幕更新率不是 fps 的整數倍時平均仍不超過上限
export class FrameClock {
  constructor(fps = FPS) { this.period = 1000 / fps; this.reset(); }

  reset() { this.last = null; this.due = 0; }

  // now：毫秒。回傳這一幀要推進的秒數；null 表示還沒到時間，不必畫
  tick(now) {
    if (this.last === null) { this.last = now; this.due = now + this.period; return null; }
    if (now < this.due - 2) return null;   // 2 ms：容許 vsync 時間戳的抖動，否則 60 Hz 會偶爾多跳一幀
    const dt = Math.min((now - this.last) / 1000, MAX_DT);
    this.last = now;
    this.due = Math.max(this.due + this.period, now + this.period / 2);   // 落後太多時從現在重新起算，不連續補幀
    return dt;
  }
}

export const PLAY_LIMIT = 600;   // 同一組最長播放秒數
export const FADE = 2;           // 淡出、淡入各幾秒
const LINGER = { crashed: 4, ejected: 6, broken: 0, timeout: 0 };   // 事件發生後多看幾秒再淡出；發散時畫面已停住，立即淡出
const SUN_LOST = 8;              // 太陽離質心超過此距離視為甩出（預設的收束半徑 3~4.5，正常越界不到 1）

export function endReason(sim, broken, elapsed) {
  if (broken) return 'broken';
  if (sim.crashed >= 0) return 'crashed';
  if (sim.ejected() || Math.max(...sim.radii()) > SUN_LOST) return 'ejected';
  return elapsed >= PLAY_LIMIT ? 'timeout' : null;
}

// 播放順序與淡入淡出。load(id)：載入下一組，只在畫面全黑時呼叫
export class Director {
  constructor({ preset = null, load, rnd = Math.random }) {
    this.fixed = PRESETS.some((p) => p.id === preset) ? preset : null;   // 不認得的 id 視為自動輪播
    this.load = load;
    this.named = PRESETS.map((p) => p.id).filter((id) => id !== 'random');
    this.turn = 2 * Math.floor(rnd() * this.named.length);   // 起點隨機：多個螢幕不會同時播同一組
    this.phase = 'play';
    this.opacity = 1;
    this.#next();
  }

  // 自動輪播：預設與隨機束縛解交替
  #next() {
    const k = this.turn++;
    this.id = this.fixed ?? (k % 2 ? 'random' : this.named[(k / 2) % this.named.length]);
    this.elapsed = 0;
    this.reason = null;
    this.linger = 0;
    this.load(this.id);
  }

  update(dt, sim, broken) {
    if (this.phase === 'out') {
      this.opacity = Math.max(this.opacity - dt / FADE, 0);
      if (this.opacity === 0) { this.#next(); this.phase = 'in'; }
      return;
    }
    if (this.phase === 'in') {
      this.opacity = Math.min(this.opacity + dt / FADE, 1);
      if (this.opacity === 1) this.phase = 'play';
    }
    this.elapsed += dt;
    const now = endReason(sim, broken, this.elapsed);
    if (now && (!this.reason || now === 'broken')) { this.reason = now; this.linger = LINGER[now]; }
    if (!this.reason) return;
    this.linger -= dt;
    if (this.linger <= 0) this.phase = 'out';
  }

  // 立即開始淡出，全黑時換下一組（固定某組時重播同一組）
  next() { this.phase = 'out'; }

  // 固定播放某一組；null 為自動輪播。已是該設定，或正在播放指定的那一組時不打斷
  setPreset(id) {
    if (id !== null && !PRESETS.some((p) => p.id === id)) throw new RangeError(`沒有這組起始條件：${id}`);
    if (id === this.fixed) return;
    this.fixed = id;
    if (id !== this.id) this.next();
  }

  // 停止繪製前，或停止期間換組時呼叫：不讓畫面停在淡出一半或全黑
  settle() {
    if (this.phase === 'out') this.#next();
    this.phase = 'play';
    this.opacity = 1;
  }
}

// 隨機束縛解過半數在 t < 4（預設速度約 1 分鐘）內墜毀或甩出。先試算，取第一個撐過 LASTING 的；都不行就用撐最久的
const LASTING = 8, TRIES = 8;
export function buildWallpaperPreset(id, rnd = Math.random) {
  if (id !== 'random') return buildPreset(id, rnd);
  let best = null, bestT = -1;
  for (let n = 0; n < TRIES && bestT < LASTING; n++) {
    const cfg = buildPreset(id, rnd), sim = new NBody(cfg.init, cfg.params);
    while (sim.t < LASTING) {
      for (let k = 0; k < 200; k++) sim.step();
      if (endReason(sim, !sim.x.every(Number.isFinite), 0)) break;
    }
    if (sim.t > bestT) { best = cfg; bestT = sim.t; }
  }
  return best;
}

const TURN = 300, NOD = 170;                       // 環繞一圈、俯仰一個來回的秒數
const ELEVATION = 0.5, ELEVATION_SWING = 0.17;     // 俯角（弧度）
const FILL = 0.8;                                  // 太陽最遠到畫面半寬、半高的這個比例
const DIST = [3.2, 24];                            // 上限須小於 OrbitControls 的 maxDistance 25
const RELAX = 25, STIFF = 0.8;                     // 拉近的時間常數（秒）；距離彈簧的角頻率（臨界阻尼）

// 緩慢環繞質心；距離依三顆太陽目前的範圍調整：拉遠較快、拉近很慢，不隨每次交會前後擺動
export class OrbitRig {
  constructor(fovDeg) { this.tan = Math.tan(fovDeg * Math.PI / 360); this.t = 0; this.jump = true; }

  axes() {
    const az = 0.5 + this.t * 2 * Math.PI / TURN, el = ELEVATION + ELEVATION_SWING * Math.sin(this.t * 2 * Math.PI / NOD);
    const s = Math.sin(az), c = Math.cos(az), se = Math.sin(el), ce = Math.cos(el);
    return { back: [ce * s, se, ce * c], right: [c, 0, -s], up: [-se * s, ce, -se * c] };
  }

  // 讓各點（相對質心）都落在畫面 FILL 範圍內所需的距離
  need(points, aspect) {
    const { back, right, up } = this.axes(), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], k = FILL * this.tan;
    return Math.min(Math.max(DIST[0], ...points.map((p) => dot(p, back) + Math.max(Math.abs(dot(p, right)) / (k * aspect), Math.abs(dot(p, up)) / k))), DIST[1]);
  }

  // 換組後呼叫：下一次 update 直接就定位（此時畫面全黑）
  cut() { this.jump = true; }

  // 回傳鏡頭相對質心的位移。視窗還沒有尺寸時（aspect 是 NaN、0 或 Infinity）回傳 null 且不更新狀態，有尺寸後直接就定位
  update(dt, points, aspect) {
    if (!(aspect > 0 && Number.isFinite(aspect))) { this.cut(); return null; }
    this.t += dt;
    const need = this.need(points, aspect);
    if (this.jump) { this.goal = this.dist = need; this.vel = 0; this.jump = false; }
    this.goal = Math.max(need, this.goal + (need - this.goal) * (1 - Math.exp(-dt / RELAX)));
    // 臨界阻尼彈簧的解析解：任何 dt 都穩定，結果與幀率無關
    const x = this.dist - this.goal, b = this.vel + STIFF * x, e = Math.exp(-STIFF * dt);
    this.dist = this.goal + (x + b * dt) * e;
    this.vel = (this.vel - STIFF * b * dt) * e;
    return this.axes().back.map((c) => c * this.dist);
  }
}
