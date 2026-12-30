// 三體模擬器遙測與紀元統計（零 three.js 依賴，可在 node 測）：
// 追蹤恆／亂紀元分類與佔比、最長恆紀元紀錄、溫度／照度／距離／能量漂移歷史，以及關鍵天文事件日誌。
import { NAMES, R_SUN } from '../chaotic_era/nbody.js';
import { TAU } from '../chaotic_era/live.js';

export const T_NORMAL = 288;          // 恆紀元基準地表溫度（K，約 15°C）
export const HABITABLE = [253, 333];  // 恆紀元宜居溫度區間（-20°C ~ 60°C）
export const HOLD = 1.0;              // 主星易手後需穩定這段模擬時間才計入恆紀元
const HOT_C = 100;                    // 酷熱門檻（°C）
const COLD_C = -50;                   // 嚴寒門檻（°C）
const FLYING_DIST = 1.0;              // 三日皆在 1 單位外視為飛星期
const TRIPLE_DIST = 1.15;             // 三日皆在此距離內且同側近聚視為三日凌空
const TRIPLE_DOT_MIN = 0.25;          // 任兩顆太陽相對行星方向夾角 < ~75°（同側匯聚）
const MAX_HISTORY = 480;
const MAX_EVENTS = 36;
const SAMPLE_DT = 0.025;              // 歷史圖表最小取樣間隔（模擬單位）

export const ERA_META = Object.freeze({
  stable:  { label: '恆紀元',       color: '#5ec9a7' },
  chaotic: { label: '亂紀元',       color: '#d9a45b' },
  hot:     { label: '亂紀元・酷熱', color: '#eb6c48' },
  triple:  { label: '三日凌空',     color: '#ff4f38' },
  cold:    { label: '亂紀元・嚴寒', color: '#6ba8e5' },
  flying:  { label: '亂紀元・飛星', color: '#7b84c7' },
  crashed: { label: '行星墜毀',     color: '#ff3b30' },
  ejected: { label: '行星甩出',     color: '#8f98a8' },
});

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
    this.host = -1;
    this.held = HOLD;
    this.totalT = 0;
    this.eraTime = { stable: 0, chaotic: 0, hot: 0, cold: 0, flying: 0, triple: 0 };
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
      stable: false,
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
    const ejected = !crashed && sim.ejected();
    const sunDists = [0, 1, 2].map((i) => sim.sunDistance(i));
    const radii = sim.radii();
    const drift = sim.drift();

    let totalFlux = 0;
    if (!crashed) {
      const pull = [0, 1, 2].map((i) => sim.m[i] / (sunDists[i] * sunDists[i]));
      const top = pull.indexOf(Math.max(...pull));
      for (let i = 0; i < 3; i++) totalFlux += stars.gain[i] / (sunDists[i] * sunDists[i]);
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
    const stable = !crashed && !ejected && this.held >= HOLD && tempK > HABITABLE[0] && tempK < HABITABLE[1];
    const triple = !crashed && !ejected && isTripleConvergence(sim);
    const giant = !crashed && sunDists.some((d, i) => Math.asin(Math.min(stars.radius[i] / Math.max(d, 1e-6), 1)) > 5 * Math.PI / 180);
    const allFlying = !crashed && sunDists.every((d) => d > FLYING_DIST);

    let eraKind = 'chaotic';
    let eraLabel = ERA_META.chaotic.label;
    if (crashed) {
      eraKind = 'crashed';
      eraLabel = `三體星墜入${NAMES[sim.crashed]}`;
    } else if (ejected) {
      eraKind = 'ejected';
      eraLabel = '三體星被甩出深空';
    } else if (triple) {
      eraKind = 'triple';
      eraLabel = ERA_META.triple.label;
    } else if (stable) {
      eraKind = 'stable';
      eraLabel = ERA_META.stable.label;
    } else if (giant || tempC >= HOT_C) {
      eraKind = 'hot';
      eraLabel = giant ? '亂紀元・巨日' : ERA_META.hot.label;
    } else if (allFlying) {
      eraKind = 'flying';
      eraLabel = tempC <= COLD_C ? '亂紀元・飛星，嚴寒' : ERA_META.flying.label;
    } else if (tempC <= COLD_C) {
      eraKind = 'cold';
      eraLabel = ERA_META.cold.label;
    }

    if (!crashed && !ejected) {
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
    if (crashed && !this.crashedLogged) {
      this.crashedLogged = true;
      this.pushEvent(t, 'crashed', `三體星墜入${NAMES[sim.crashed]}，文明毀滅`);
    } else if (ejected && !this.ejectedLogged) {
      this.ejectedLogged = true;
      this.pushEvent(t, 'ejected', '三體星脫離引力束縛，飛向深空');
    } else if (triple && !this.tripleLogged) {
      this.tripleLogged = true;
      this.pushEvent(t, 'triple', `三日凌空（地表約 ${Math.round(tempC)} °C）`);
    } else if (!triple) {
      this.tripleLogged = false;
    }

    if (this.lastEra !== eraKind && this.lastEra !== null && !crashed && !ejected) {
      if (eraKind === 'stable') this.pushEvent(t, 'stable', '進入恆紀元');
      else if (eraKind === 'hot' && this.lastEra !== 'triple') this.pushEvent(t, 'hot', `酷熱期（約 ${Math.round(tempC)} °C）`);
      else if (eraKind === 'cold' || eraKind === 'flying') this.pushEvent(t, eraKind, `${eraLabel}（約 ${Math.round(tempC)} °C）`);
    }
    this.lastEra = eraKind;

    this.latest = { t, tempK, tempC, flux: totalFlux, sunDists, radii, drift, eraKind, eraLabel, host: this.host, stable, rSun: R_SUN };

    if (t - this.lastSampleT >= SAMPLE_DT || this.history.length === 0) {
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
      hotPct: pct('hot') + pct('triple'),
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
