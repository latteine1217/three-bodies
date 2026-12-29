// 電影版的分鏡與事件時序（?record 與電影鏡頭模式共用；場景時鐘 t = (frame − 1) / 30）。
// 分鏡概要見 STATUS.md（人列計算機・分鏡）；每個鏡頭的敘事用途寫在 SHOTS 各項上方。這裡放事件時間（SCRIPT）、鏡頭（SHOTS）與求值函式。
//
// 敘事（原著第十八章）：黎明，三千萬人的巨毯紋絲不動 → 城樓與秦始皇 → 加法器示範（三人一門擴成電路）→ 全陣啟動，
// 主板「液化」→ 綠旗進度條自檢 → 載入時鎖死：靜止擴散、顯示陣列閃紅 → 皇帝下令 → 熱啟動：騎兵奔流、CPU 如火藥燃燒 →
// 全陣運算，拉遠收尾。三日連珠不在本片（無對應場景內容）。
//
// 鏡頭：每個鏡頭以關鍵點（位置、注視點、垂直視角 fov）描述，位置與注視點走 Catmull-Rom 曲線，時間經緩動函式；
// 注視點比機位慢一拍（LOOK_LAG 的平滑跟隨，不跨剪輯點）；手持與貼近人物、戰場的鏡頭加旋轉呼吸雜訊（breath，單位 rad），
// 騎兵掠過時再加地面震動（quake）。全部只依 t，同一幀重算結果相同。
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
  heavy: (x) => x * x * x * (10 - 15 * x + 6 * x * x),   // 重型搖臂：起訖的速度與加速度都為 0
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

// 全片幅（片幅高 24 mm）的焦距 [mm] → 垂直視角 [度]
export const SENSOR_H = 24;
export const lensFov = (mm) => 2 * Math.atan(SENSOR_H / 2 / mm) * 180 / Math.PI;

// 平滑雜訊，值域 [−1, 1]、只依 t：每 scale 幀一個亂數格點，以均勻三次 B-spline 內插。用 B-spline 而不用 value／gradient noise：
// 後兩者在每個格點的速度或值固定為 0，慢速晃動會看出規律的停頓；B-spline 是格點值的凸組合，振幅不會超過 1
const lattice = (k, seed) => { const x = Math.sin(k * 127.1 + seed * 311.7) * 43758.5453; return 2 * (x - Math.floor(x)) - 1; };
export function noise(t, scale, seed) {
  const x = t * FPS / scale, k = Math.floor(x), f = x - k, g = 1 - f;
  return (g * g * g * lattice(k - 1, seed) + (3 * f * f * f - 6 * f * f + 4) * lattice(k, seed)
    + (3 * g * g * g - 6 * g * g + 4) * lattice(k + 1, seed) + f * f * f * lattice(k + 2, seed)) / 6;
}
// 相機的附加旋轉 [俯仰, 偏航, 滾轉]（rad）。呼吸：25~40 幀一格，三軸格距不同才不會同步；滾轉只有 0.4 倍（地平線歪斜最容易暈）。
// 地面震動：3 幀一格的快速抖動，只在 quake.at 各時刻（騎兵掠過，createShots 由騎兵配置與機位算出）前後 ~0.4 s 出現
const BREATH = [[31, 1, 1], [37, 2, 1], [40, 3, 0.4]];
export function sway(s, t) {
  const q = s.quake ? s.quake.amp * Math.max(...s.quake.at.map((h) => Math.exp(-(((t - h) / 0.22) ** 2)))) : 0;
  return BREATH.map(([scale, seed, w]) => w * ((s.breath ?? 0) * noise(t, scale, seed) + q * noise(t, 3, seed + 10)));
}
// 注視點的滯後：一階低通（時間常數 LOOK_LAG 秒），以指數分布的 LAG_N 個分位點取樣過去的注視點再平均
const LOOK_LAG = 0.3, LAG_N = 12;
const LAGS = Array.from({ length: LAG_N }, (_, k) => -LOOK_LAG * Math.log(1 - (k + 0.5) / LAG_N));

// 鏡頭表。g：場景幾何（index.js 提供）{ HALF, bitX, zoneZ, DRUM, riders }；riders 是 cavalry.js 的 createRiders（或 createCavalry）。城樓、人物座標見 index.js 的說明
export function createShots(g) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const { HALF, bitX, zoneZ, DRUM, riders } = g;
  // 高台三鏡共用：85 mm、錄影景深對焦秦始皇（focus）。rim：暖色側逆光；fill：臉部的暖色弱補光（燈在 index.js）
  const F85 = lensFov(85), F24 = lensFov(24);
  const SHOTS = [
    // ---- 一、黎明・待命
    // 巨毯：由方陣北方緩緩推向城樓，城樓逆光成黑色剪影；先給規模，再給權力的所在
    { name: 'carpet', t0: 0, t1: 8, fov: 30, ease: 'inout', breath: 0.002, rim: true,
      pos: [V(-130, 74, HALF - 620), V(-100, 54, HALF - 440)], look: [V(0, 12, HALF + 45), V(0, 18, HALF + 45)] },
    // 仰拍城樓：從台前通道由北面牆腳搖上觀台，把視線交給秦始皇
    { name: 'tower', t0: 8, t1: 15, fov: 46, ease: 'inout', breath: 0.003, rim: true,
      pos: [V(-32, 1.8, HALF - 10), V(-24, 3.5, HALF - 8)], look: [V(-6, 4, HALF + 21), V(0, 29.5, HALF + 18.4)] },
    // 秦始皇近景：觀台外、略高於眼平的 3/4 側面，85 mm 極慢推近
    { name: 'emperor', t0: 15, t1: 21, fov: F85, ease: 'inout', breath: 0.002, rim: true, focus: true,
      pos: [V(-3.3, 31.0, HALF + 12.6), V(-2.95, 30.85, HALF + 13.1)], look: [V(0, 29.5, HALF + 18.4), V(0, 29.55, HALF + 18.4)] },
    // 他看見的：自皇帝身後越肩，85 mm 對焦在他的背影，待命的全陣退成散景
    { name: 'his-view', t0: 21, t1: 27, fov: F85, ease: 'inout', breath: 0.002, focus: true,
      pos: [V(1.9, 30.2, HALF + 25.4), V(1.75, 30.17, HALF + 24.8)], look: [V(0.55, 29.8, HALF + 18.4), V(0.5, 29.8, HALF + 18.4)] },
    // ---- 二、示範：三人一門，擴成加法器
    // 一門：下令瞬間，輸入兵換旗（最小的計算單位）
    { name: 'gate', t0: 27, t1: 34, fov: 38, ease: 'soft', breath: 0.003,
      pos: [V(bitX(0) + 10, 9, HALF + 3), V(bitX(1) + 2, 8, HALF + 3)], look: [V(bitX(0) - 3, 0.5, zoneZ + 1), V(bitX(1) - 8, 0.5, zoneZ + 1)] },
    // 擴成電路：升高並跟著進位鏈由東往西，揭示整個加法器
    { name: 'ripple', t0: 34, t1: 44, fov: [40, 48], ease: 'inout', breath: 0.002,
      pos: [V(bitX(2) + 4, 6, zoneZ + 18), V(bitX(5), 16, zoneZ + 32), V(bitX(7) - 10, 34, zoneZ + 50)],
      look: [V(bitX(3), 0, zoneZ - 2), V(bitX(5) - 6, 0, zoneZ - 4), V(bitX(7) - 12, 0, zoneZ - 6)] },
    // 設計者：牛頓與馮·諾伊曼在渾儀旁，背後是方陣（下一步要擴到三千萬人）
    { name: 'scholars', t0: 44, t1: 48, fov: 30, ease: 'soft', breath: 0.0025,
      pos: [V(-3.2, 30.0, HALF + 27.4), V(-3.5, 30.0, HALF + 27.0)], look: [V(-5.6, 29.4, HALF + 23.9), V(-5.6, 29.4, HALF + 23.8)] },
    // ---- 三、啟動：主板液化，進度條
    // 心臟：主幹交叉口的鼓樓，t = 52 鼓聲起、啟動波自此外擴
    { name: 'heart', t0: 48, t1: 56, fov: 46, ease: 'inout', breath: 0.003,
      pos: [V(60, 26, 70), V(44, 34, 58)], look: [DRUM, V(6.6, 2, -20)] },
    // 液化：從觀台上方看波自地平線湧向城樓（t ≈ 60 到達）
    { name: 'wave', t0: 56, t1: 62, fov: 44, ease: 'out', breath: 0.003,
      pos: [V(0, 38, HALF + 24), V(0, 37, HALF + 21)], look: [V(-10, 0, HALF - 700), V(-4, 0, HALF - 500)] },
    // 自檢：東端長焦沿顯示陣列望向西，綠旗進度條湧到鏡前時完成；重型搖臂垂直拉升並後退
    { name: 'progress', t0: 62, t1: 74.5, fov: 28, ease: 'heavy', labels: [64, 73.5],
      pos: [V(HALF + 40, 85, HALF - 290), V(HALF + 90, 150, HALF - 290)], look: [V(800, 0, HALF - 420), V(800, 0, HALF - 420)] },
    // ---- 四、鎖死
    // 載入→鎖死：顯示陣列由綠旗、各色標誌轉為閃動的紅
    { name: 'alarm', t0: 74.5, t1: 80, fov: 42, ease: 'heavy',
      pos: [V(-500, 48, HALF + 25), V(-500, 74, HALF + 60)], look: [V(-500, 0, HALF - 270), V(-500, 0, HALF - 270)] },
    // 封凍：寬景，全陣靜止、只剩紅旗閃動；鏡頭只有極緩的拉升
    { name: 'frozen', t0: 80, t1: 84, fov: 50, ease: 'heavy',
      pos: [V(-1100, 34, HALF + 40), V(-1100, 46, HALF + 54)], look: [V(-1180, 0, HALF - 1100), V(-1180, 0, HALF - 1100)] },
    // 裁決：秦始皇 85 mm 特寫（「斩」），比開場近景更近、更低
    { name: 'verdict', t0: 84, t1: 88, fov: F85, ease: 'inout', breath: 0.002, rim: true, fill: true, focus: true,
      pos: [V(2.1, 30.25, HALF + 13.3), V(1.9, 30.2, HALF + 13.75)], look: [V(0, 29.6, HALF + 18.4), V(0, 29.62, HALF + 18.4)] },
    // ---- 五、熱啟動與運算
    // 熱啟動：24 mm 貼地（0.9 m）架在數據總線的車道中線：迎面與順向兩列騎兵各自從 3 m 外掠過，地面震動。
    // 機位幾乎不動（8 s 只進 4 m）且離兩列等遠：再靠近或再快，錄影 16 個子幀就分得出重影（test_hc_shots 檢查步距）
    { name: 'cavalry', t0: 88, t1: 96, fov: F24, ease: 'in', breath: 0.005, quake: { amp: 0.006 },
      pos: [V(6, 0.9, 300), V(6, 1.0, 304)], look: [V(6, 2.2, 330), V(6, 2.2, 334)] },
    // CPU 燃燒：繞鼓樓，運算器與各部件全速運轉
    { name: 'fire', t0: 96, t1: 104, fov: 48, ease: 'soft', breath: 0.002, orbit: { c: V(6.6, 0, -6.6), r: 75, h: [31, 27], a: [308, 332] } },
    // 硬碟：最北邊的三百萬文士埋首記錄。40° 俯拍：看隊列、簡牘與頭頂，不平視低模的臉
    { name: 'scribes', t0: 104, t1: 111, fov: 40, ease: 'inout', breath: 0.003,
      pos: [V(300, 13, -2518), V(294, 11, -2520)], look: [V(299, 1, -2532.3), V(293, 1, -2531.9)] },
    // 收尾：自觀台前拉升到 650 m，全陣運算、顯示陣列各色標誌，標籤標出各部件，淡出
    { name: 'finale', t0: 111, t1: DURATION, fov: [44, 52], ease: 'heavy', labels: [114.5, 119.5],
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
  const _p = new THREE.Vector3(), _l = new THREE.Vector3(), _q = new THREE.Vector3();
  const uAt = (s, t) => EASE[s.ease ?? 'inout'](THREE.MathUtils.clamp((t - s.t0) / (s.t1 - s.t0), 0, 1));
  // 時間 t 的注視點：過去 LAGS 秒前各注視點的平均；早於本鏡開頭的取開頭的注視點（uAt 夾在 0），不會讀到上一鏡
  function lookAt(s, t, out) {
    out.set(0, 0, 0);
    for (const lag of LAGS) out.add(spline(s.look, uAt(s, t - lag), _q));
    return out.multiplyScalar(1 / LAG_N);
  }
  // 奔馳中的騎兵離鏡頭最近（≤ PASS_R 公尺）的時刻，由早到晚。只看鏡頭開始時在 PASS_REACH 公尺內的騎兵（一鏡 8 s 最多跑 ~100 m）
  const PASS_R = 4, PASS_REACH = 130;
  function passes(s) {
    const { start, stop } = arrayAt(s.t0), h = 1 / 120, n = Math.round((s.t1 - s.t0) / h), out = [];
    const cams = Array.from({ length: n + 1 }, (_, i) => spline(s.pos, uAt(s, s.t0 + i * h), new THREE.Vector3()));
    for (let k = 0; k < riders.count; k++) {
      const a = riders.riderAt(k, s.t0, start, stop);
      if (Math.hypot(a.x - cams[0].x, a.z - cams[0].z) > PASS_REACH) continue;
      let d0 = Infinity, d1 = Infinity;
      for (let i = 0; i <= n; i++) {
        const r = riders.riderAt(k, s.t0 + i * h, start, stop), d = Math.hypot(r.x - cams[i].x, r.z - cams[i].z);
        if (d1 < d0 && d1 <= d && d1 <= PASS_R && r.gait > 0.2) out.push(s.t0 + (i - 1) * h);
        d0 = d1; d1 = d;
      }
    }
    return out.sort((x, y) => x - y);
  }
  for (const s of SHOTS) if (s.quake) {
    s.quake.at = passes(s);
    if (!s.quake.at.length) throw new Error(`鏡頭 ${s.name} 有地面震動，但沒有騎兵從 ${PASS_R} m 內掠過`);
  }
  // 把鏡頭擺到時間 t 的位置；回傳該鏡頭
  function place(camera, t) {
    const s = shotAt(t);
    const u = uAt(s, t);
    if (s.orbit) {
      const o = s.orbit, a = THREE.MathUtils.degToRad(lerpKeys(o.a, u)), h = lerpKeys(o.h, u);
      _p.set(o.c.x + o.r * Math.cos(a), h, o.c.z + o.r * Math.sin(a));
      _l.copy(o.c);
    } else {
      spline(s.pos, u, _p);
      lookAt(s, t, _l);
    }
    camera.position.copy(_p);
    camera.lookAt(_l);
    if (s.breath || s.quake) {
      const [rx, ry, rz] = sway(s, t);
      camera.rotateY(ry); camera.rotateX(rx); camera.rotateZ(rz);
    }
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
  return { SHOTS, shotAt, place, lookAt, labelsAt, fadeAt, frames };
}
