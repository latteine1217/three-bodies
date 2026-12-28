// 電影版的分鏡與事件時序（?record 與電影鏡頭模式共用；場景時鐘 t = (frame − 1) / 30）。
// 分鏡概要見 STATUS.md（人列計算機・分鏡）；每個鏡頭的敘事用途寫在 SHOTS 各項上方。這裡放事件時間（SCRIPT）、鏡頭（SHOTS）與求值函式。
//
// 敘事（原著第十八章）：黎明，三千萬人的巨毯紋絲不動 → 城樓與秦始皇 → 加法器示範（三人一門擴成電路）→ 全陣啟動，
// 主板「液化」→ 綠旗進度條自檢 → 載入時鎖死：靜止擴散、顯示陣列閃紅 → 皇帝下令 → 熱啟動：騎兵奔流、CPU 如火藥燃燒 →
// 全陣運算，拉遠收尾。三日連珠不在本片（無對應場景內容）。
//
// 鏡頭：每個鏡頭以關鍵點（位置、注視點、垂直視角 fov）描述，位置與注視點走 Catmull-Rom 曲線，時間經緩動函式；
// 可加以 t 為輸入的確定性手持晃動（shake，單位：注視點的公尺偏移）。全部只依 t，同一幀重算結果相同。
import * as THREE from 'three';

export const FPS = 30;
export const DURATION = 122;   // 片長 [s]

// 事件時間 [s]。全陣狀態的 uStart／uStop／uAlarm 依 arrayAt(t) 分段：首次啟動 → 鎖死（停止＋紅色警報）→ 熱啟動
export const SCRIPT = {
  tau: 0.1,                                        // 傳令反應時間：一次完整運算 238 τ ≈ 24 s
  orders: [{ t: 27.5, a: 181, b: 107, cin: 0 }],   // 181 + 107 = 288；t ≈ 51.5 算完
  start: 52,                                       // 首次啟動：波自中央 400 m/s 外擴，t ≈ 60 到達城樓前的顯示陣列
  lock: 77.5,                                      // 鎖死：start + 25.5（進度條 64~74、收旗 74.6~75.8、各色標誌 76 起淡入之後）
  restart: 88,                                     // 熱啟動：警報解除，第二道啟動波；各色標誌在 restart + 24 = 112 起
};

// 全陣在時間 t 的 { start, stop, alarm }（army 與騎兵、鼓樓的參數；1e9 = 不發生）
export function arrayAt(t) {
  if (t < SCRIPT.restart) return { start: SCRIPT.start, stop: SCRIPT.lock, alarm: SCRIPT.lock };
  return { start: SCRIPT.restart, stop: 1e9, alarm: 1e9 };
}

// 緩動（名稱即鏡頭的 ease；scripts/test_hc_shots.mjs 以獨立寫出的公式比對各鏡實際速度曲線）
const EASE = {
  linear: (x) => x,
  inout: (x) => x * x * (3 - 2 * x),
  out: (x) => 1 - (1 - x) * (1 - x),            // 減速停下
  in: (x) => x * x,                             // 由靜止加速
  soft: (x) => 0.5 * x + 0.5 * x * x * (3 - 2 * x),   // 起止不完全靜止（接剪輯時仍在動）
};

// 均勻 Catmull-Rom：u ∈ [0, 1] 走過全部關鍵點。兩端以線性外插補虛擬點（p₋₁ = 2p₀ − p₁、pₙ₊₁ = 2pₙ − pₙ₋₁）：
// 兩個關鍵點時精確退化為線性插值，鏡頭速度只由 ease 決定；夾持重複端點會再疊一層 0.5s + 1.5s² − s³ 的緩動
// （review hc-cinematic Finding 1），多點時端點切線也會被壓半
export function spline(pts, u, out) {
  if (pts.length === 1) return out.copy(pts[0]);
  const n = pts.length - 1, x = Math.min(Math.max(u, 0), 1) * n, k = Math.min(Math.floor(x), n - 1), s = x - k;
  const p1 = pts[k], p2 = pts[k + 1];
  const p0 = k > 0 ? pts[k - 1] : null, p3 = k + 2 <= n ? pts[k + 2] : null;
  const s2 = s * s, s3 = s2 * s;
  const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * s + (2 * a - 5 * b + 4 * c - d) * s2 + (-a + 3 * b - 3 * c + d) * s3);
  const c = (axis) => {
    const b = p1[axis], cc = p2[axis];
    return f(p0 ? p0[axis] : 2 * b - cc, b, cc, p3 ? p3[axis] : 2 * cc - b);
  };
  return out.set(c('x'), c('y'), c('z'));
}
const lerpKeys = (v, u) => {
  if (!Array.isArray(v)) return v;
  const n = v.length - 1, x = Math.min(Math.max(u, 0), 1) * n, k = Math.min(Math.floor(x), n - 1);
  return v[k] + (v[k + 1] - v[k]) * (x - k);
};

// 手持晃動：三個不可公約頻率的正弦和，振幅 1（每軸相位不同）
const wob = (t, ph) => 0.6 * Math.sin(1.13 * t + ph) + 0.3 * Math.sin(2.71 * t + 2.1 * ph) + 0.1 * Math.sin(5.3 * t + 0.7 * ph);

// 鏡頭表。g：場景幾何（index.js 提供）{ HALF, bitX, zoneZ, DRUM }。城樓、人物座標見 index.js 的說明
export function createShots(g) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const { HALF, bitX, zoneZ, DRUM } = g;
  const SHOTS = [
    // ---- 一、黎明・待命
    // 巨毯：由方陣北方低空滑向城樓，城樓逆光成黑色剪影；先給規模，再給權力的所在
    { name: 'carpet', t0: 0, t1: 8, fov: 30, ease: 'soft',
      pos: [V(-160, 95, HALF - 950), V(-90, 50, HALF - 380)], look: [V(0, 12, HALF + 45), V(0, 18, HALF + 45)] },
    // 仰拍城樓：從台前通道由北面牆腳搖上觀台，把視線交給秦始皇
    { name: 'tower', t0: 8, t1: 15, fov: 46, ease: 'inout',
      pos: [V(-32, 1.8, HALF - 10), V(-24, 3.5, HALF - 8)], look: [V(-6, 4, HALF + 21), V(0, 29.5, HALF + 18.4)] },
    // 秦始皇近景：觀台外、略高於眼平的 3/4 側面，長焦慢推
    { name: 'emperor', t0: 15, t1: 21, fov: [20, 16], ease: 'inout', shake: 0.03,
      pos: [V(-3.6, 31.2, HALF + 12.2), V(-2.6, 30.9, HALF + 13.2)], look: [V(0, 29.6, HALF + 18.4), V(0, 29.7, HALF + 18.4)] },
    // 他看見的：越過皇帝右肩看待命的全陣（華蓋框住上緣）
    { name: 'his-view', t0: 21, t1: 27, fov: 38, ease: 'inout', shake: 0.05,
      pos: [V(1.7, 30.2, HALF + 21.4), V(1.4, 30.1, HALF + 20.6)], look: [V(-60, 4, HALF - 300), V(-50, 4, HALF - 300)] },
    // ---- 二、示範：三人一門，擴成加法器
    // 一門：下令瞬間，輸入兵換旗（最小的計算單位）
    { name: 'gate', t0: 27, t1: 34, fov: 38, ease: 'linear', shake: 0.04,
      pos: [V(bitX(0) + 10, 9, HALF + 3), V(bitX(1) + 2, 8, HALF + 3)], look: [V(bitX(0) - 3, 0.5, zoneZ + 1), V(bitX(1) - 8, 0.5, zoneZ + 1)] },
    // 擴成電路：升高並跟著進位鏈由東往西，揭示整個加法器
    { name: 'ripple', t0: 34, t1: 44, fov: [40, 48], ease: 'inout',
      pos: [V(bitX(2) + 4, 6, zoneZ + 18), V(bitX(5), 16, zoneZ + 32), V(bitX(7) - 10, 34, zoneZ + 50)],
      look: [V(bitX(3), 0, zoneZ - 2), V(bitX(5) - 6, 0, zoneZ - 4), V(bitX(7) - 12, 0, zoneZ - 6)] },
    // 設計者：牛頓與馮·諾伊曼在渾儀旁，背後是方陣（下一步要擴到三千萬人）
    { name: 'scholars', t0: 44, t1: 48, fov: 30, ease: 'linear', shake: 0.03,
      pos: [V(-3.2, 30.0, HALF + 27.4), V(-3.5, 30.0, HALF + 27.0)], look: [V(-5.6, 29.4, HALF + 23.9), V(-5.6, 29.4, HALF + 23.8)] },
    // ---- 三、啟動：主板液化，進度條
    // 心臟：主幹交叉口的鼓樓，t = 52 鼓聲起、啟動波自此外擴
    { name: 'heart', t0: 48, t1: 56, fov: 46, ease: 'inout',
      pos: [V(60, 26, 70), V(44, 34, 58)], look: [DRUM, V(6.6, 2, -20)] },
    // 液化：從觀台上方看波自地平線湧向城樓（t ≈ 60 到達）
    { name: 'wave', t0: 56, t1: 62, fov: 44, ease: 'out', shake: 0.06,
      pos: [V(0, 38, HALF + 24), V(0, 37, HALF + 21)], look: [V(-10, 0, HALF - 700), V(-4, 0, HALF - 500)] },
    // 自檢：東端長焦沿顯示陣列望向西，綠旗進度條湧到鏡前時完成，同時拉廣角
    { name: 'progress', t0: 62, t1: 74.5, fov: [20, 34], ease: 'inout', labels: [64, 73.5],
      pos: [V(HALF + 80, 130, HALF - 120), V(HALF + 40, 95, HALF - 180)], look: [V(800, 0, HALF - 360), V(600, 0, HALF - 380)] },
    // ---- 四、鎖死
    // 載入→鎖死：顯示陣列由綠旗、各色標誌轉為閃動的紅
    { name: 'alarm', t0: 74.5, t1: 80, fov: 42, ease: 'linear',
      pos: [V(-500, 60, HALF + 60), V(-500, 52, HALF + 20)], look: [V(-500, 0, HALF - 260), V(-500, 0, HALF - 280)] },
    // 封凍：固定機位的寬景，全陣靜止、只剩紅旗閃動（鏡頭也不動）
    { name: 'frozen', t0: 80, t1: 84, fov: 50,
      pos: [V(-1100, 34, HALF + 40)], look: [V(-1180, 0, HALF - 1100)] },
    // 裁決：秦始皇長焦特寫（「斩」）
    { name: 'verdict', t0: 84, t1: 88, fov: [16, 12], ease: 'inout', shake: 0.02,
      pos: [V(3.4, 30.9, HALF + 10.4), V(2.7, 30.8, HALF + 11.2)], look: [V(0, 29.75, HALF + 18.4), V(0, 29.75, HALF + 18.4)] },
    // ---- 五、熱啟動與運算
    // 熱啟動：鏡頭在南北主幹內，騎兵起跑、鏡頭隨之加速
    { name: 'cavalry', t0: 88, t1: 96, fov: 50, ease: 'in', shake: 0.06,
      pos: [V(0, 4.5, 300), V(0, 4.8, 360)], look: [V(0, 2.0, 380), V(0, 2.0, 440)] },
    // CPU 燃燒：繞鼓樓，運算器與各部件全速運轉
    { name: 'fire', t0: 96, t1: 104, fov: 48, ease: 'linear', orbit: { c: V(6.6, 0, -6.6), r: 75, h: [32, 26], a: [300, 340] } },
    // 硬碟：最北邊的三百萬文士埋首記錄
    { name: 'scribes', t0: 104, t1: 111, fov: 40, ease: 'inout', shake: 0.04,
      pos: [V(300, 2.6, -2524), V(290, 3.2, -2524)], look: [V(330, 1.0, -2560), V(300, 1.0, -2565)] },
    // 收尾：自觀台前拉升到 650 m，全陣運算、顯示陣列各色標誌，標籤標出各部件，淡出
    { name: 'finale', t0: 111, t1: DURATION, fov: [44, 52], ease: 'inout', labels: [114.5, 119.5],
      pos: [V(0, 40, HALF + 8), V(0, 160, HALF + 60), V(0, 650, HALF + 700)],
      look: [V(0, 0, HALF - 600), V(0, 0, HALF - 1200), V(0, 0, HALF - 2600)] },
  ];
  for (const s of SHOTS) {
    if (s.t1 <= s.t0) throw new Error(`鏡頭 ${s.name} 的時間範圍 ${s.t0}~${s.t1} 無效`);
    if (s.orbit && (s.pos || s.look)) throw new Error(`鏡頭 ${s.name} 同時有 orbit 與 pos/look`);
  }
  SHOTS.forEach((s, k) => {
    if (k > 0 && Math.abs(s.t0 - SHOTS[k - 1].t1) > 1e-9) throw new Error(`鏡頭 ${SHOTS[k - 1].name} 與 ${s.name} 之間有空隙或重疊`);
  });
  if (SHOTS[0].t0 !== 0 || SHOTS[SHOTS.length - 1].t1 !== DURATION) throw new Error('鏡頭表須從 0 排到 DURATION');

  const shotAt = (t) => SHOTS.find((s) => t < s.t1) ?? SHOTS[SHOTS.length - 1];
  const _p = new THREE.Vector3(), _l = new THREE.Vector3();
  // 把鏡頭擺到時間 t 的位置；回傳該鏡頭
  function place(camera, t) {
    const s = shotAt(t);
    const u = EASE[s.ease ?? 'inout'](THREE.MathUtils.clamp((t - s.t0) / (s.t1 - s.t0), 0, 1));
    if (s.orbit) {
      const o = s.orbit, a = THREE.MathUtils.degToRad(lerpKeys(o.a, u)), h = lerpKeys(o.h, u);
      _p.set(o.c.x + o.r * Math.cos(a), h, o.c.z + o.r * Math.sin(a));
      _l.copy(o.c);
    } else {
      spline(s.pos, u, _p);
      spline(s.look, u, _l);
    }
    if (s.shake) {
      const d = _p.distanceTo(_l) / 20;   // 振幅以 20 m 外的注視點為準，換成角度後與距離無關
      _l.x += s.shake * d * wob(t, 0.3);
      _l.y += s.shake * d * wob(t, 1.7);
      _l.z += s.shake * d * wob(t, 2.9);
    }
    camera.position.copy(_p);
    camera.lookAt(_l);
    const fov = lerpKeys(s.fov, u);
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
    return s;
  }
  // labels：[開, 關] 的場景時間；回傳標籤的不透明度 0..1（前後各 LABEL_FADE 秒淡入淡出，只依 t，錄影可重現）
  const LABEL_FADE = 0.8;
  const labelsAt = (t) => {
    const L = shotAt(t).labels;
    if (!L || t < L[0] || t >= L[1]) return 0;
    return THREE.MathUtils.smoothstep(t, L[0], L[0] + LABEL_FADE) * (1 - THREE.MathUtils.smoothstep(t, L[1] - LABEL_FADE, L[1]));
  };
  // 開頭 2 s 由黑淡入、結尾 2 s 淡出到黑（乘在曝光上）
  const fadeAt = (t) => THREE.MathUtils.smoothstep(t, 0, 2) * (1 - THREE.MathUtils.smoothstep(t, DURATION - 2, DURATION));
  // 每個鏡頭的起、中、末幀（截圖總表與測試用）
  const frames = (s) => [s.t0, (s.t0 + s.t1) / 2, s.t1 - 1 / FPS].map((t) => Math.round(t * FPS) + 1);
  return { SHOTS, shotAt, place, labelsAt, fadeAt, frames };
}
