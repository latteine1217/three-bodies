// 三體模擬器遙測與紀元統計（零 three.js 依賴，可在 node 測）：
// 追蹤恆／亂紀元分類與佔比、最長恆紀元紀錄、溫度／照度／距離／能量漂移歷史，以及關鍵天文事件日誌。
import { NAMES, R_SUN } from '../chaotic_era/nbody.js';
import { TAU, sunVisibility } from '../chaotic_era/live.js';

export const T_NORMAL = 288;          // 恆紀元基準地表溫度（K，約 15°C）
export const HABITABLE = [253, 333];  // 恆紀元宜居溫度區間（-20°C ~ 60°C）
export const HABITABLE_MARGIN = 5;     // 遲滯（K）：離開宜居區間後，要回到界內 5 K（-15 ~ 55°C）才再算宜居，避免在門檻上來回切換
export const HOLD = 1.0;              // 主星易手後需穩定這段模擬時間才計入恆紀元；環繞整個系統也要連續成立這麼久才採用
const HOT_C = 100;                    // 酷熱門檻（°C）
const COLD_C = -50;                   // 嚴寒門檻（°C）
const GIANT = 5 * Math.PI / 180;      // 巨日：視半徑超過 5°
const FLYING_DIST = 1.0;              // 三日皆在 1 單位外，且全球平均不高於 FLYING_C，視為飛星期
const FLYING_C = -20;                 // 光源夠熱時，遠處的太陽仍能維持宜居，那不是飛星（°C；約為宜居下限）
const TRIPLE_DIST = 1.15;             // 三日皆在此距離內且同側近聚視為三日凌空
const TRIPLE_DOT_MIN = 0.25;          // 任兩顆太陽相對行星方向夾角 < ~75°（同側匯聚）
const MAX_HISTORY = 480;
const MAX_EVENTS = 36;
const SAMPLE_DT = 0.025;              // 歷史圖表最小取樣間隔（模擬單位）

export const ERA_META = Object.freeze({
  stable:  { label: '恆紀元',       color: '#5ec9a7' },
  chaotic: { label: '亂紀元',       color: '#d9a45b' },
  hot:     { label: '亂紀元・酷熱', color: '#eb6c48' },
  giant:   { label: '亂紀元・巨日', color: '#ffd75e' },
  triple:  { label: '三日凌空',     color: '#ff4f38' },
  cold:    { label: '亂紀元・嚴寒', color: '#6ba8e5' },
  flying:  { label: '亂紀元・飛星', color: '#7b84c7' },
  crashed: { label: '行星墜毀',     color: '#ff3b30' },
  ejected: { label: '行星甩出',     color: '#8f98a8' },
  collision: { label: '太陽相撞',   color: '#ff5fa2' },
  imprecise: { label: '數值失效',   color: '#c9a0ff' },
});

// 行星處來自各太陽的照度（恆紀元總和 ≈ 1），已扣除日食被遮的部分
export function sunFlux(sim, stars) {
  const seen = sunVisibility(sim.x, stars.radius);
  return seen.map((v, i) => v * stars.gain[i] / sim.sunDistance(i) ** 2);
}

// 太陽相撞的說明（hit：NBody.collision）
export const collisionText = ({ i, j }) => `${NAMES[i]} 與${NAMES[j]} 相撞`;
export const collisionStatus = (hit) => `${collisionText(hit)}，推演停止`;
// 點質量模式數值失效的說明（NBody.imprecise()）
export const IMPRECISE_TEXT = '近距離交會超出數值精度';
export const IMPRECISE_STATUS = `${IMPRECISE_TEXT}，推演停止`;

// 由各項狀態決定紀元，儀表板、太空與地面共用。溫度達酷熱門檻一律歸為酷熱，與天上有沒有巨日無關
function classify({ collision, imprecise, crashedInto, ejected, triple, stable, circling, giant, flying, tempC }) {
  const era = (eraKind, eraLabel = ERA_META[eraKind].label) => ({ eraKind, eraLabel });
  if (collision) return era('collision', collisionStatus(collision));
  if (imprecise) return era('imprecise', IMPRECISE_STATUS);
  if (crashedInto >= 0) return era('crashed', `三體星墜入${NAMES[crashedInto]}`);
  if (ejected) return era('ejected', '三體星被甩出深空');
  if (triple) return era('triple');
  if (stable) return era('stable', circling ? '恆紀元・環繞三日' : undefined);
  if (tempC >= HOT_C) return era('hot', giant ? '亂紀元・巨日，酷熱' : undefined);
  if (giant) return era('giant');
  if (flying && tempC <= FLYING_C) return era('flying', tempC <= COLD_C ? '亂紀元・飛星，嚴寒' : undefined);
  return era(tempC <= COLD_C ? 'cold' : 'chaotic');
}

// 地面視角的紀元：與儀表板同一套分類，只差巨日要露出地平線才算（latest：Telemetry.latest，live：LiveSky）
export function groundEra(latest, live) {
  const up = latest.giants.some((g, i) => g && live.el[i] * Math.PI / 180 + live.ang[i] > 0);
  return classify({ ...latest, giant: up });
}

// 觀測者所在地的地表溫度（°C，含日夜與緯度）；儀表板的 tempC 是全球平均
export const groundTempC = (live) => T_NORMAL * 10 ** (live.temp / 4) - 273.15;

// 行星對第 i 顆太陽的兩體能量是否為負（受束縛）
function boundTo(sim, i) {
  const w = [0, 1, 2].map((k) => sim.v[9 + k] - sim.v[i * 3 + k]);
  return 0.5 * (w[0] ** 2 + w[1] ** 2 + w[2] ** 2) < sim.m[i] / sim.sunDistance(i);
}

// 行星是否在三顆太陽之外環繞整個系統：離質心比每顆太陽都遠、相對質心的能量為負，且不在主星的勢力範圍內
// （離它比它與最近鄰太陽間距的一半還近，同 NBody.ejected()；繞著最外側太陽的行星也會暫時離質心最遠）。
// 這時主星只是剛好較近的那顆，易手不影響軌道
function aroundSystem(sim, host) {
  const c = sim.centerOfMass(), { x, v, m, M } = sim;
  let r2 = 0, v2 = 0;
  for (let k = 0; k < 3; k++) {
    r2 += (x[9 + k] - c[k]) ** 2;
    v2 += (v[9 + k] - (m[0] * v[k] + m[1] * v[3 + k] + m[2] * v[6 + k]) / M) ** 2;
  }
  const near = Math.min(...[0, 1, 2].filter((i) => i !== host).map((i) => Math.hypot(...[0, 1, 2].map((k) => x[i * 3 + k] - x[host * 3 + k]))));
  return sim.sunDistance(host) > near / 2 && Math.sqrt(r2) > Math.max(...sim.radii()) && 0.5 * v2 < [0, 1, 2].reduce((s, i) => s + m[i] / sim.sunDistance(i), 0);
}

function isTripleConvergence(sim) {
  const { x } = sim;
  const px = x[9], py = x[10], pz = x[11];
  const dirs = [];
  for (let i = 0; i < 3; i++) {
    const dx = x[i * 3] - px, dy = x[i * 3 + 1] - py, dz = x[i * 3 + 2] - pz;
    const d = Math.hypot(dx, dy, dz);
    if (d > TRIPLE_DIST || d < 1e-6) return false;
    dirs.push([dx / d, dy / d, dz / d]);
  }
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      const dot = dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1] + dirs[i][2] * dirs[j][2];
      if (dot < TRIPLE_DOT_MIN) return false;
    }
  }
  return true;
}

export class Telemetry {
  constructor() {
    this.reset(1);
  }

  reset(initialHeat = 1) {
    this.heat = Math.max(initialHeat, 1e-4);
    const T0 = T_NORMAL * Math.pow(this.heat, 0.25);
    this.habitable = T0 > HABITABLE[0] && T0 < HABITABLE[1];
    this.host = -1;
    this.held = HOLD;
    this.around = 0;         // 環繞整個系統已連續成立的時間。與 held 不同，由 0 起算：開局的位置可能只是暫時離質心最遠
    this.hosted = false;     // 上一次取樣時是否穩定受主星束縛
    this.totalT = 0;
    this.eraTime = { stable: 0, chaotic: 0, hot: 0, giant: 0, cold: 0, flying: 0, triple: 0 };
    this.stableStreak = 0;
    this.longestStable = 0;
    this.hostChanges = 0;
    this.lastEra = null;
    this.lastSampleT = -Infinity;
    this.history = [];
    this.events = [];
    this.crashedLogged = false;
    this.ejectedLogged = false;
    this.tripleLogged = false;
    this.collisionLogged = false;
    this.impreciseLogged = false;
    this.latest = {
      t: 0,
      tempK: T_NORMAL * Math.pow(this.heat, 0.25),
      tempC: T_NORMAL * Math.pow(this.heat, 0.25) - 273.15,
      flux: 0,
      sunDists: [1, 1, 1],
      radii: [1, 1, 1],
      drift: 0,
      eraKind: 'chaotic',
      eraLabel: ERA_META.chaotic.label,
      host: -1,
      stable: false, circling: false,
      collision: null, imprecise: false, crashedInto: -1, crashed: false, ejected: false, triple: false, flying: false, giants: [false, false, false],
    };
  }

  pushEvent(t, kind, text) {
    this.events.unshift({ t, kind, text });
    if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS;
  }

  // 每一個取樣步（h = SAMPLE * STEP）呼叫一次，累積紀元與圖表資料
  step({ sim, stars, h }) {
    const t = sim.t;
    const crashed = sim.crashed >= 0;
    const collision = sim.collision ?? null;   // { i, j, t }：兩顆太陽相撞，推演停止
    const imprecise = !collision && sim.imprecise();   // 點質量模式數值失效，推演停止
    const ejected = !crashed && (imprecise ? this.latest.ejected : sim.ejected());   // 失效瞬間的速度不可信，沿用上一次的判定
    // 墜毀後行星已不存在：距離、照度與溫度保留墜毀前最後一次取樣的值
    const sunDists = crashed ? this.latest.sunDists : [0, 1, 2].map((i) => sim.sunDistance(i));
    const radii = sim.radii();
    const drift = sim.drift();

    let totalFlux = crashed ? this.latest.flux : 0;
    if (!crashed) {
      const pull = [0, 1, 2].map((i) => sim.m[i] / (sunDists[i] * sunDists[i]));
      const top = pull.indexOf(Math.max(...pull));
      totalFlux = sunFlux(sim, stars).reduce((a, b) => a + b);
      this.heat += (totalFlux - this.heat) * h / TAU;
      if (this.host >= 0 && top !== this.host) {
        this.hostChanges++;
        this.pushEvent(t, 'chaotic', `主星易手：${NAMES[this.host]} → ${NAMES[top]}`);
      }
      this.held = this.host < 0 || top === this.host ? this.held + h : 0;
      this.host = top;
    }

    const tempK = T_NORMAL * Math.pow(Math.max(this.heat, 1e-6), 0.25);
    const tempC = tempK - 273.15;
    const margin = this.habitable ? 0 : HABITABLE_MARGIN;
    this.habitable = tempK > HABITABLE[0] + margin && tempK < HABITABLE[1] - margin;
    const alive = !crashed && !ejected && !collision && !imprecise;
    // 先看環繞：靠近某顆太陽時會短暫受它束縛，標籤不跟著跳。瞬間條件在非階層系統中會短暫成立，連續滿 HOLD 才算
    const outside = alive && aroundSystem(sim, this.host);
    this.around = outside ? this.around + h : 0;
    const circling = this.around >= HOLD;
    // 未滿 HOLD 時，原本就受主星束縛的行星沿用該狀態；開局就在外圍的還不能確定，不先標成繞單一主星的恆紀元
    const hosted = this.held >= HOLD && boundTo(sim, this.host) && (!outside || this.hosted);
    this.hosted = hosted;
    const stable = alive && this.habitable && (hosted || circling);
    const triple = alive && isTripleConvergence(sim);
    const giants = sunDists.map((d, i) => !crashed && Math.asin(Math.min(stars.radius[i] / Math.max(d, 1e-6), 1)) > GIANT);
    const state = { collision, imprecise, crashedInto: sim.crashed, crashed, ejected, triple, stable, circling, giants, flying: !crashed && !giants.some(Boolean) && sunDists.every((d) => d > FLYING_DIST), tempC };
    const { eraKind, eraLabel } = classify({ ...state, giant: giants.some(Boolean) });

    if (alive) {
      this.totalT += h;
      this.eraTime[eraKind] = (this.eraTime[eraKind] ?? 0) + h;
      if (eraKind === 'stable') {
        this.stableStreak += h;
        if (this.stableStreak > this.longestStable) this.longestStable = this.stableStreak;
      } else {
        if (this.lastEra === 'stable' && this.stableStreak >= 0.25) {
          this.pushEvent(t, 'chaotic', `恆紀元結束（持續 Δt = ${this.stableStreak.toFixed(2)}）`);
        }
        this.stableStreak = 0;
      }
    }

    // 重要狀態轉換事件
    if (collision && !this.collisionLogged) {
      this.collisionLogged = true;
      this.pushEvent(t, 'collision', collisionText(collision));
    }
    if (imprecise && !this.impreciseLogged) {
      this.impreciseLogged = true;
      this.pushEvent(t, 'imprecise', IMPRECISE_TEXT);
    }
    if (crashed && !this.crashedLogged) {
      this.crashedLogged = true;
      this.pushEvent(t, 'crashed', `三體星墜入${NAMES[sim.crashed]}，文明毀滅`);
    } else if (ejected && !this.ejectedLogged) {
      this.ejectedLogged = true;
      this.pushEvent(t, 'ejected', '三體星脫離引力束縛，飛向深空');
    } else if (triple && !this.tripleLogged) {
      this.tripleLogged = true;
      this.pushEvent(t, 'triple', `三日凌空（全球平均約 ${Math.round(tempC)} °C）`);
    } else if (!triple) {
      this.tripleLogged = false;
    }

    if (this.lastEra !== eraKind && this.lastEra !== null && alive) {
      if (eraKind === 'stable') this.pushEvent(t, 'stable', '進入恆紀元');
      else if (eraKind === 'hot' && this.lastEra !== 'triple') this.pushEvent(t, 'hot', `酷熱期（約 ${Math.round(tempC)} °C）`);
      else if (eraKind === 'giant' && this.lastEra !== 'triple') this.pushEvent(t, 'giant', `巨日（約 ${Math.round(tempC)} °C）`);
      else if (eraKind === 'cold' || eraKind === 'flying') this.pushEvent(t, eraKind, `${eraLabel}（約 ${Math.round(tempC)} °C）`);
    }
    this.lastEra = eraKind;

    const ended = this.latest.crashed || this.latest.collision || this.latest.imprecise;   // 上一次取樣時已結束：歷史只留到結束的那一刻
    this.latest = { ...state, t, tempK, flux: totalFlux, sunDists, radii, drift, eraKind, eraLabel, host: this.host, rSun: R_SUN };

    if (!ended && (t - this.lastSampleT >= SAMPLE_DT || this.history.length === 0 || crashed || collision || imprecise)) {
      this.lastSampleT = t;
      this.history.push({ t, tempC, flux: totalFlux, sunDists: [...sunDists], drift: Math.abs(drift), eraKind });
      if (this.history.length > MAX_HISTORY) this.history.shift();
    }
  }

  summary() {
    const tot = this.totalT || 1;
    const pct = (k) => (this.totalT > 0 ? (this.eraTime[k] ?? 0) / tot * 100 : 0);
    return {
      ...this.latest,
      totalT: this.totalT,
      stablePct: pct('stable'),
      hotPct: pct('hot'),
      giantPct: pct('giant'),
      triplePct: pct('triple'),
      coldPct: pct('cold') + pct('flying'),
      chaoticPct: pct('chaotic'),
      stableStreak: this.stableStreak,
      longestStable: this.longestStable,
      hostChanges: this.hostChanges,
      history: this.history,
      events: this.events,
    };
  }
}
