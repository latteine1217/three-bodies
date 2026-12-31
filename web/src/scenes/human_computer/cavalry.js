// 總線上的秦代輕騎兵與主幹交叉口的鼓樓（全陣時鐘）。
// 模型：blender/scenes/human_computer/extras.py → public/scenes/human_computer/cavalry.glb、clock.glb。
//
// 騎兵：原著「系統載入時，總線變成一條湍急的河流」。每條總線（主幹四臂 × 地址／數據／控制三線、快取外圍環線的四段 L 形）
//   是一個跑道形迴圈：沿線右側一列向外跑、左側一列跑回，在端點以半圓折返；迴圈互不交叉（環線在主幹邊緣折返，
//   主幹在交叉口空地前折返），同一迴圈內等速、間距 13~19 m，所以彼此不重疊、不跑出通道。
//   全陣啟動（army 的 uStart）前列隊靜止；啟動波（與 army 相同：自中央 400 m/s 外擴＋每人 0~0.25 s 反應）到達後
//   2.5 s 內加速到 10~14 m/s。位置與步態完全由場景時間決定（錄影可重現）；自由視角下停止再啟動時，從停下的地方繼續跑。
//   每幀在 JS 算出全部騎兵的位置，逐名做視錐剔除，近的進 LOD0（有陰影）、遠的進 LOD1；步態（四拍襲步）在 vertex shader。
// 鼓樓：鼓手以固定時脈（CLOCK_PERIOD）擊鼓，左右手輪流；clockPhase(t) 給其他元件（例如日後的鏡頭）對拍。
import * as THREE from 'three/webgpu';
import {
  attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, normalGeometry, positionGeometry, positionView, varying, vec4,
} from 'three/tsl';
import { BUS, CLOCK } from './components.js';
import { figTexChunk } from './figtex.js';
import { HcMaterial, toViewFaced } from './materials_gpu.js';
import { chunk, entry, named, namedArray, priv } from './wgsl_util.js';
import { DUST_WGSL } from './sky_hc.js';
import { weathering, setAnisotropy } from './weathering.js';

const COATS = [[0.28, 0.13, 0.06], [0.38, 0.17, 0.07], [0.10, 0.06, 0.035], [0.46, 0.42, 0.37]];   // 騮、栗、黑、青

const FILE = 3.0;          // 兩列與通道中線的距離 [m]（通道 12 m 寬；馬寬 ~0.6 m）＝折返半徑
const END_GAP = 2.5;       // 折返弧最外緣與通道端點的距離（半個馬身＋餘裕）
const GAP = 16;            // 標準間距 [m]，每名騎兵 ±1.6 m 抖動（相鄰兩騎 12.8~19.2 m）
const ACCEL = 2.5;         // 起步／停下的加減速時間 [s]
const STRIDE = 6.0;        // 襲步一步的距離 [m]（12 m/s 時每秒 2 步）
const WAVE = 400;          // 啟動波速 [m/s]，與 army.js 相同
const LOD_DIST = 110;      // 近於此距離用 LOD0（有陰影；陰影貼圖預設涵蓋鏡頭前方 −50~110 m，見 index.js 的 SHADOW_RX、fitShadow）
const MAX_NEAR = 512;
export const CLOCK_PERIOD = 1.0;   // 時脈週期 [s]：鼓聲每秒一響
export const clockPhase = (t) => ((t / CLOCK_PERIOD) % 1 + 1) % 1;

const hash = (k, s) => { const x = Math.sin(k * 127.1 + s * 311.7) * 43758.5453; return x - Math.floor(x); };

// 迴圈：沿中線 pts（世界 XZ）右側向前、在終點半圓折返、左側跑回、在起點半圓折返。回傳折線與累積長度
function loopPath(pts) {
  const dirs = pts.slice(1).map((p, k) => new THREE.Vector2().subVectors(p, pts[k]).normalize());
  const right = (d) => new THREE.Vector2(-d.y, d.x);   // XZ 平面俯視（Y 向上）時行進方向的右手邊
  const offset = (side) => pts.map((p, k) => {
    const a = dirs[Math.max(k - 1, 0)], b = dirs[Math.min(k, dirs.length - 1)];
    // 轉角以斜接（miter）偏移，兩段偏移線在轉角相交
    const m = right(a).add(right(b)).multiplyScalar(side * FILE / (1 + a.dot(b)));
    return p.clone().add(m);
  });
  const arc = (c, d) => {   // 以 c 為圓心、從右側繞過行進方向 d 到左側
    const r = right(d), out = [];
    for (let k = 1; k < 16; k++) {
      const a = (Math.PI * k) / 16;
      out.push(c.clone().addScaledVector(r, FILE * Math.cos(a)).addScaledVector(d, FILE * Math.sin(a)));
    }
    return out;
  };
  const back = dirs.map((d) => d.clone().negate()).reverse();
  const poly = [...offset(1), ...arc(pts.at(-1), dirs.at(-1)), ...offset(-1).reverse(), ...arc(pts[0], back.at(-1))];
  // 攤平成陣列（每幀對幾千名騎兵查表，不配置物件）：頂點、線段單位方向、頂點切線（前後線段方向的平均）、累積長度
  const n = poly.length;
  const L = { n, x: new Float64Array(n), z: new Float64Array(n), dx: new Float64Array(n), dz: new Float64Array(n),
    tx: new Float64Array(n), tz: new Float64Array(n), cum: new Float64Array(n + 1) };
  for (let k = 0; k < n; k++) {
    const a = poly[k], b = poly[(k + 1) % n], len = a.distanceTo(b);
    L.x[k] = a.x; L.z[k] = a.y;
    L.dx[k] = (b.x - a.x) / len; L.dz[k] = (b.y - a.y) / len;
    L.cum[k + 1] = L.cum[k] + len;
  }
  for (let k = 0; k < n; k++) {
    const j = (k + n - 1) % n, tx = L.dx[j] + L.dx[k], tz = L.dz[j] + L.dz[k], l = Math.hypot(tx, tz);
    L.tx[k] = tx / l; L.tz[k] = tz / l;
  }
  L.len = L.cum[n];
  return L;
}
// 迴圈上弧長 s 處的位置 (PX, PZ) 與朝向 (HX, HZ)。朝向取所在線段的方向，離頂點 TURN 公尺內漸變到頂點切線：
// 轉角（環線的直角、折返弧的折點）處平順轉向
const TURN = 1.2;
let PX = 0, PZ = 0, HX = 0, HZ = 0;
function sample(L, s) {
  s = ((s % L.len) + L.len) % L.len;
  let lo = 0, hi = L.n;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L.cum[m] <= s) lo = m; else hi = m; }
  const u = s - L.cum[lo], rest = L.cum[lo + 1] - s, nx = (lo + 1) % L.n;
  PX = L.x[lo] + L.dx[lo] * u; PZ = L.z[lo] + L.dz[lo] * u;
  const w0 = Math.max(0, 1 - u / TURN), w1 = Math.max(0, 1 - rest / TURN);
  const hx = L.dx[lo] + (L.tx[lo] - L.dx[lo]) * w0 + (L.tx[nx] - L.dx[lo]) * w1;
  const hz = L.dz[lo] + (L.tz[lo] - L.dz[lo]) * w0 + (L.tz[nx] - L.dz[lo]) * w1;
  const l = Math.sqrt(hx * hx + hz * hz);
  HX = hx / l; HZ = hz / l;
}

// 由 components.js 的 BUS 建出全部迴圈的中線（格座標為連續座標：X = −HALF + i·S、Z = HALF − j·S）
function busLoops(S, HALF) {
  const W = (i, j) => new THREE.Vector2(-HALF + i * S, HALF - j * S);
  const shrink = (a, b, m) => {   // 中線兩端各內縮 m 公尺
    const d = new THREE.Vector2().subVectors(b, a).normalize().multiplyScalar(m);
    return [a.clone().add(d), b.clone().sub(d)];
  };
  const m = FILE + END_GAP;
  const loops = [];
  const [ns, ew] = BUS.trunks;
  for (const t of BUS.trunks) {
    const other = t === ns ? ew : ns;
    const [i0, j0, i1, j1] = t.rect;
    const cut = t.axis === 'j' ? [other.rect[1], other.rect[3]] : [other.rect[0], other.rect[2]];   // 交叉口在本軸的範圍
    const [a0, a1] = t.axis === 'j' ? [j0, j1] : [i0, i1];
    for (const [s0, s1] of [[a0, cut[0]], [cut[1], a1]]) {
      for (const lane of BUS.lanes) {
        const c = (t.axis === 'j' ? i0 : j0) + (lane.cells[0] + lane.cells[1]) / 2;
        const ends = t.axis === 'j' ? [W(c, s0), W(c, s1)] : [W(s0, c), W(s1, c)];
        // 從交叉口向外跑：起點放在靠交叉口的一端
        const inner = s0 === cut[1] ? ends : [ends[1], ends[0]];
        loops.push({ pts: shrink(inner[0], inner[1], m), bus: lane.key, speed: 0 });
      }
    }
  }
  // 環線：四條通道圍成方形，被兩條主幹切成四段 L 形，各段在主幹邊緣折返
  const R = Object.fromEntries(BUS.ring.map((r) => [r.name, r.rect]));
  const xW = (R['ring-w'][0] + R['ring-w'][2]) / 2, xE = (R['ring-e'][0] + R['ring-e'][2]) / 2;
  const yS = (R['ring-s'][1] + R['ring-s'][3]) / 2, yN = (R['ring-n'][1] + R['ring-n'][3]) / 2;
  const [ni0, , ni1] = ns.rect, [, ej0, , ej1] = ew.rect;
  for (const [ix, x, jy, y] of [[ni0, xW, ej0, yS], [ni1, xE, ej0, yS], [ni1, xE, ej1, yN], [ni0, xW, ej1, yN]]) {
    const a = W(ix, y), c = W(x, y), b = W(x, jy);
    const [a2] = shrink(a, c, m), [b2] = shrink(b, c, m);
    loops.push({ pts: [a2, c, b2], bus: 'ring', speed: 0 });
  }
  loops.forEach((L, k) => { Object.assign(L, loopPath(L.pts)); L.speed = 11 + 2 * hash(k, 9); });   // 10~14 m/s 內
  return loops;
}

// 騎兵的步態（three 座標：Y 向上、馬頭朝 −Z）。_rig：0 身體、1~4 上肢（左前、右前、左後、右後）、5~8 下肢、
// 9 頭頸、10 矛與小旗、11 尾。aGait = (步態相位［步］, 奔馳程度 0..1, 未用, 毛色亂數)
const POSE = /* wgsl */ `
var<private> cvRig: f32; var<private> cvPart: f32; var<private> cvGait: vec4f;
fn rotX(a: f32) -> mat3x3f { let c = cos(a); let s = sin(a); return mat3x3f(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
fn rotAbout(p: ptr<function, vec3f>, n: ptr<function, vec3f>, pivot: vec3f, a: f32) { let r = rotX(a); *p = pivot + r * (*p - pivot); *n = r * *n; }
fn cavPose(p: ptr<function, vec3f>, n: ptr<function, vec3f>) {
  let rig = i32(cvRig + 0.5);
  let g = cvGait.y; let ph = 6.2831853 * cvGait.x;
  if (rig >= 1 && rig <= 8) {
    let leg = select(rig - 5, rig - 1, (rig <= 4));
    // 四拍襲步：右後 → 左後 → 右前 → 左前依序著地（相位差 0.1 / 0.45 / 0.55）
    let off = select((select((select(0.0, 0.1, leg == 2)), 0.45, leg == 1)), 0.55, leg == 0);
    let a = ph - 6.2831853 * off;
    if (rig >= 5) {   // 下肢：腿向前擺（騰空）時屈曲，前腿腕關節向後折、後腿跗關節向前收
      let flex = g * 1.1 * max(0.0, sin(a + 1.3));
      rotAbout(p, n, uPiv.value[rig].xyz, select(0.7 * flex, -flex, (leg < 2)));
    }
    rotAbout(p, n, uPiv.value[leg + 1].xyz, (g * (select(0.5, 0.6, (leg < 2))) * sin(a)));
  } else if (rig == 9) {
    rotAbout(p, n, uPiv.value[9].xyz, g * 0.12 * sin(ph + 1.0) - g * 0.15);   // 頭頸隨步點頭、奔馳時前伸
  } else if (rig == 11) {
    rotAbout(p, n, uPiv.value[11].xyz, -g * (0.5 + 0.15 * sin(ph)));            // 尾巴揚起
  } else if (rig == 10) {
    rotAbout(p, n, uPiv.value[10].xyz, g * 0.05 * sin(ph + 0.5));
    if (i32(cvPart + 0.5) == 10) {   // 小旗：離矛桿越遠擺幅越大；相位 = 固定 7 rad/s ＋ 步態相位的 2 倍（隨里程單調前進，奔馳時更急）。
      // 不可寫成 t·(7 + 8g)：加減速時 t·dg/dt 項讓每幀相位跳過一整圈而頻閃
      let zPole = uPiv.value[10].xyz.z - (p.y - uPiv.value[10].xyz.y) * 0.351;
      let u = max(0.0, p.z - zPole);
      p.x += u * (0.15 + 0.15 * g) * sin(render.uCavTime * 7.0 + 2.0 * ph - u * 9.0 + cvGait.w * 30.0);
    }
  }
  // 整體：襲步每步一次起伏與前後俯仰
  rotAbout(p, n, uPiv.value[0].xyz, g * 0.04 * sin(ph + 0.8));
  p.y += g * 0.05 * sin(ph);
}
`;

// 騎兵的照片材質（figtex.js），依 _part（extras.py CAV_PALETTE）對應；p 為靜止姿勢的物件座標（腿、矛跟著動畫走）。
// 馬毛的絨面沿身體（z）拉長 2.5 倍，成為順毛的方向；鬃與尾用更細的同一張
const CAV_TEX = /* wgsl */ `
fn cavTex(p: vec3f, n: vec3f, part: i32, dpx: vec3f, dpy: vec3f, alb: ptr<function, vec3f>, rough: ptr<function, f32>, metal: ptr<function, f32>) -> vec3f {
  if (part == 0 || part == 1) {
    const K = vec3f(1.0, 1.0, 0.4);
    return K * figApply(p * K, normalize(n / K), dpx * K, dpy * K, FIG_COAT, FIG_P[FIG_COAT].x * (select(0.4, 1.0, part == 0)),
                         FIG_P[FIG_COAT].y, FIG_P[FIG_COAT].z, FIG_P[FIG_COAT].w, alb, rough);
  }
  if (part == 5 || part == 10 || part == 11) { return figMat(p, n, dpx, dpy, FIG_LINEN, alb, rough); }
  if (part == 6) { return figMat(p, n, dpx, dpy, FIG_LACQUER, alb, rough); }
  if (part == 4) { return figMat(p, n, dpx, dpy, FIG_SKIN, alb, rough); }
  if (part == 9) { *metal = 0.9; return vec3f(0.0); }
  if (part != 8) { return figMat(p, n, dpx, dpy, FIG_LEATHER, alb, rough); }   // 蹄與靴、鞍韉、弁、轡頭
  return vec3f(0.0);
}
`;

// 揚塵（hc-look-color）：奔馳中的近處騎兵（< DUST_DIST、奔馳程度 > 0.25）在馬後拖一串塵團，遠處省略。
// 塵團錨在地面：每 DUST_STEP 公尺路程放出一團（位置是騎兵經過該處時的路徑點，後退半個馬身、左右散開），
// 年齡 u = (里程 − 放出處) / (DUST_N · DUST_STEP)，越老越大、越高、越淡。全部由里程決定，錄影可重現。
// 面片朝向鏡頭，片段著色器以兩層雜訊打散輪廓。顏色與場景的沙塵霧相同（sky_hc.js dustScatter：同一個塵色、
// 天光與 HG 前向散射），只是局部較濃：塵團是霧裡濃一點的地方，不是另外打光的白色實體（舊版比霧亮 2~4 倍，
// 繞鼓樓鏡整片像棉花團）。鏡頭越高越淡：高處俯看時塵團疊在大片地面上，同樣的不透明度顯得過多
const DUST_DIST = 160, DUST_N = 5, DUST_STEP = 1.8, DUST_RIDERS = 256;   // 每騎 5 團（拖尾 ~9 m；舊版 8 團 ~14 m）
const PUFF = entry(/* wgsl */ `fn puffMain(vUv: vec2f, vDat: vec2f, vW: vec3f, cam: vec3f) -> vec4f {
  let r2 = dot(vUv, vUv);
  if (r2 > 1.0) { discard; }
  let q = vUv * 2.2 + vDat.y * 17.0;
  let n = 0.65 * puffNoise(q) + 0.35 * puffNoise(q * 2.3 + 3.1);
  var a = vDat.x * exp(-3.0 * r2) * smoothstep(0.25, 0.75, n + 0.25 * (1.0 - r2));
  a *= mix(1.0, 0.35, smoothstep(10.0, 60.0, cam.y));   // 鏡頭 10 m 以下全量，60 m 以上 35%
  // 與沙塵霧同色（下緣略暗：塵團底部背光）
  let col = dustScatter(normalize(vW - cam)) * (0.85 + 0.15 * vUv.y);
  return vec4f(col, a);
}`, [DUST_WGSL, chunk(/* wgsl */ `
fn puffHash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn puffNoise(p: vec2f) -> f32 { let i = floor(p); var f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(puffHash(i), puffHash(i + vec2f(1, 0)), f.x), mix(puffHash(i + vec2f(0, 1)), puffHash(i + vec2f(1, 1)), f.x), f.y); }
`)]);
function createDust() {
  const cap = DUST_RIDERS * DUST_N;
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const iPos = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);   // 中心 xyz、半徑
  const iDat = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2);   // 不透明度、亂數
  iPos.setUsage(THREE.DynamicDrawUsage); iDat.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('iPos', iPos); geo.setAttribute('iDat', iDat);
  geo.instanceCount = 0;
  const mat = new THREE.NodeMaterial();
  mat.transparent = true; mat.depthWrite = false; mat.fog = false;
  const c = attribute('iPos', 'vec4'), view = cameraViewMatrix.mul(vec4(c.xyz, 1));
  mat.vertexNode = cameraProjectionMatrix.mul(vec4(view.xy.add(positionGeometry.xy.mul(c.w)), view.zw));
  mat.fragmentNode = PUFF({ vUv: varying(positionGeometry.xy), vDat: varying(attribute('iDat', 'vec2')), vW: varying(c.xyz), cam: cameraPosition });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  return { mesh, iPos, iDat, cap };
}

// 騎兵的配置與運動學：只依 meta.spacing、meta.half 與時間，不需模型。createCavalry 與分鏡（shots.js 的地面震動、
// scripts/test_hc_shots.mjs 的子幀步距）共用同一份
export function createRiders({ spacing: S, half: HALF }) {
  const loops = busLoops(S, HALF);
  // 騎兵：每個迴圈依長度平均分配，起點 s0 加 ±10% 抖動
  const riders = [];
  loops.forEach((L, li) => {
    const n = Math.round(L.len / GAP);
    for (let k = 0; k < n; k++) {
      const id = riders.length;
      riders.push({ loop: li, s0: (k + (hash(id, 1) - 0.5) * 0.2) * (L.len / n), lag: hash(id, 2) * 0.25,
        coat: hash(id, 3) });
    }
  });
  const N = riders.length;
  const wave = new Float32Array(N);   // 啟動波到達的延遲 [s]
  riders.forEach((r, k) => {
    sample(loops[r.loop], r.s0);
    wave[k] = Math.hypot(PX - 0.6, PZ + 0.6) / WAVE + r.lag;   // army.js：波心在格子 (2700, 2700) 的中心
  });

  // 起步後 τ 秒走過的距離與速度比例（ACCEL 秒內等加速到全速）
  const run = (tau) => (tau <= 0 ? 0 : tau < ACCEL ? tau * tau / (2 * ACCEL) : tau - ACCEL / 2);
  const gaitOf = (tau) => THREE.MathUtils.clamp(tau / ACCEL, 0, 1);
  const base = new Float64Array(N);   // 自由視角下停止再啟動：先前跑過的距離（電影鏡頭恆為 0）
  // 第 k 名騎兵在時間 t 的里程 TD [m] 與奔馳程度 TG（全陣在 start 啟動、stop 停止；stop 後減速停下）
  let TD = 0, TG = 0;
  function travel(k, t, start, stop) {
    const v = loops[riders[k].loop].speed;
    const go = start + wave[k], halt = Math.max(stop + riders[k].lag, go);
    if (t <= halt) { TD = base[k] + v * run(t - go); TG = gaitOf(t - go); return; }
    const u0 = gaitOf(halt - go);                    // 開始減速時的速度比例，以 ACCEL·u0 秒等減速到停
    const td = ACCEL * u0, x = Math.min(t - halt, td);
    TD = base[k] + v * (run(halt - go) + u0 * x - (td > 0 ? (u0 * x * x) / (2 * td) : 0));
    TG = td > 0 ? u0 * (1 - x / td) : 0;
  }
  // 全部騎兵在時間 t 的 [x, z, 朝向 x, 朝向 z, 步態相位（取小數，Float32 才保得住精度）, 奔馳程度]（state 為最近一次 update 的結果，測試讀取）
  const state = new Float32Array(N * 6);
  const odo = new Float64Array(N);   // 里程 [m]（揚塵用）
  function compute(t, start, stop) {
    for (let k = 0, o = 0; k < N; k++, o += 6) {
      const r = riders[k];
      travel(k, t, start, stop);
      odo[k] = TD;
      sample(loops[r.loop], r.s0 + TD);
      state[o] = PX; state[o + 1] = PZ; state[o + 2] = HX; state[o + 3] = HZ; state[o + 4] = (TD / STRIDE) % 1; state[o + 5] = TG;
    }
    return state;
  }
  const rebase = (t, start, stop) => { for (let k = 0; k < N; k++) { travel(k, t, start, stop); base[k] = TD; } };
  // 單一騎兵在時間 t 的 { x, z, hx, hz, gait }（電影模式：base 為 0）
  function riderAt(k, t, start, stop) {
    travel(k, t, start, stop);
    sample(loops[riders[k].loop], riders[k].s0 + TD);
    return { x: PX, z: PZ, hx: HX, hz: HZ, gait: TG };
  }
  return { loops, riders, count: N, base, odo, state, compute, rebase, riderAt };
}

export function createCavalry({ meta, glb, figTex }) {
  const S = meta.spacing, HALF = meta.half;
  const { loops, riders, count: N, base, odo, state, compute, rebase, riderAt } = createRiders(meta);

  // 材質
  const src = (name) => {
    const o = glb.scene.getObjectByName(name);
    if (!o) throw new Error(`cavalry.glb 缺少 ${name}`);
    for (const a of ['_part', '_rig']) if (!o.geometry.attributes[a]) throw new Error(`${name} 缺少屬性 ${a}`);
    return o;
  };
  const l0 = src('CavalryL0'), l1 = src('CavalryL1');
  const pal = JSON.parse(l0.userData.palette), piv = JSON.parse(l0.userData.pivots);
  const uCavTime = named('uCavTime', 0);
  const poseLib = chunk(POSE, [namedArray('uPiv', Array.from({ length: 12 }, (_, k) => new THREE.Vector3(...piv[k])), 'vec3'), uCavTime]);
  const lookU = [
    namedArray('uCavPal', Array.from({ length: 13 }, (_, k) => new THREE.Color(...pal[k].slice(0, 3))), 'color'),
    namedArray('uCavRough', Array.from({ length: 13 }, (_, k) => pal[k][3]), 'float'),
    namedArray('uCoats', COATS.map((c) => new THREE.Color(...c)), 'color'),
    named('uFlagBlack', new THREE.Color(...meta.palette[5].color), 'color'),   // 矛上小旗一律黑旗（秦尚黑），與步兵的黑旗同色
  ];
  // 頂點：靜止姿勢 → 步態 → 放到世界（aPose = x, z, cos θ, sin θ：繞 Y 轉 θ 再平移）
  const VS = entry(/* wgsl */ `fn cavalryVertex(pos: vec3f, nrm: vec3f, part: f32, rig: f32, gait: vec4f, pose: vec4f) -> vec3f {
  cvPart = part; cvRig = rig; cvGait = gait;
  var p = pos; var n = nrm;
  cavPose(&p, &n);
  let k = i32(part + 0.5);
  if (k == 0) { cAlb = uCoats.value[i32(gait.w * 4.0)].xyz; } else if (k == 10) { cAlb = render.uFlagBlack; } else { cAlb = uCavPal.value[k].xyz; }
  cRgh = uCavRough.value[k].x;
  let R = mat3x3f(pose.z, 0.0, -pose.w, 0.0, 1.0, 0.0, pose.w, 0.0, pose.z);
  cNrm = R * n;
  return R * p + vec3f(pose.x, 0.0, pose.y);
}`, [poseLib, ...lookU, chunk('var<private> cAlb: vec3f; var<private> cRgh: f32; var<private> cNrm: vec3f;')]);
  const SURF = entry(/* wgsl */ `fn cavalrySurface(rest: vec3f, restN: vec3f, part: f32, alb0: vec3f, rough0: f32, posV: vec3f, nV: vec3f) -> vec3f {
  var alb = alb0; var rough = rough0; var metal = 0.0;
  let dx = dpdx(rest); let dy = dpdy(rest);
  let g = cavTex(rest, normalize(restN), i32(part + 0.5), dx, dy, &alb, &rough, &metal);
  cRough = rough; cMetal = metal;
  cNormal = figBump(posV, nV, dot(g, dx), dot(g, dy));
  return alb;
}`, [chunk(CAV_TEX + 'var<private> cRough: f32; var<private> cMetal: f32; var<private> cNormal: vec3f;', [figTexChunk(figTex)])]);
  // tex：近景（CavalryL0）貼照片材質；遠景（CavalryL1，> 110 m，畫面上 1~15 px）只用色帶，不載入 FIGTEX：
  // 照片細節在那裡已被 mipmap 平均成比值 1，卻仍要付三平面取樣與凹凸的成本（review r4 Finding 1）
  const makeMat = (tex) => {
    const m = new HcMaterial({ side: THREE.DoubleSide });
    const part = attribute('_part', 'float');
    const vs = VS({ pos: positionGeometry, nrm: normalGeometry, part, rig: attribute('_rig', 'float'),
      gait: attribute('aGait', 'vec4'), pose: attribute('aPose', 'vec4') }).toVar();
    m.positionNode = vs;
    m.hcVertexN = priv(vs, 'cNrm', 'vec3');
    const nV = toViewFaced(varying(m.hcVertexN)), alb0 = varying(priv(vs, 'cAlb', 'vec3')), rough0 = varying(priv(vs, 'cRgh', 'float'));
    const vPart = varying(part).setInterpolation('flat');
    m.normalNode = m.hcGeoN = nV;
    if (tex) {
      const surf = SURF({ rest: varying(positionGeometry), restN: varying(normalGeometry), part: vPart, alb0, rough0, posV: positionView, nV }).toVar();
      m.colorNode = vec4(surf, 1);
      m.roughnessNode = priv(surf, 'cRough', 'float');
      m.metalnessNode = priv(surf, 'cMetal', 'float');
      m.normalNode = priv(surf, 'cNormal', 'vec3');
    } else {
      m.colorNode = vec4(alb0, 1);
      m.roughnessNode = rough0;
      m.metalnessNode = vPart.equal(9).select(0.9, 0);   // 矛頭（同 cavTex）
    }
    return m;
  };
  const mat = makeMat(true), farMat = makeMat(false);

  const makeMesh = (src, cap, shadow, mat) => {
    const g = new THREE.InstancedBufferGeometry();
    g.index = src.index;
    for (const a of ['position', 'normal', '_part', '_rig']) g.setAttribute(a, src.attributes[a]);
    for (const a of ['aGait', 'aPose']) g.setAttribute(a, new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage));
    g.instanceCount = 0;
    const m = new THREE.Mesh(g, mat);
    m.frustumCulled = false;   // 每名騎兵在 update 中各自剔除
    m.count = 0;               // 本幀畫出的騎兵數（測試讀取）
    m.castShadow = m.receiveShadow = shadow;
    return m;
  };
  const near = makeMesh(l0.geometry, MAX_NEAR, true, mat);
  const far = makeMesh(l1.geometry, N, false, farMat);
  const dust = createDust();
  const group = new THREE.Group();
  group.add(near, far, dust.mesh);

  let lastStart = 1e9, lastStop = 1e9;
  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4(), sphere = new THREE.Sphere();
  function update(camera, t, start, stop, cinematic, pixAng) {
    if (cinematic) { base.fill(0); lastStart = start; lastStop = stop; }
    else if (start !== lastStart) {
      // 重新下令啟動（或改回待命）：以舊的 start、stop 算出「此刻」的里程，記為新一段的起點，位置因此連續。
      // 不可取 travel(k, Infinity, …)：減速途中重啟會跳到停下後的位置（最多 ~13 m）；start 改回 1e9 時更會累加 1e9 秒的里程
      rebase(t, lastStart, lastStop);
      lastStart = start; lastStop = stop;
    } else lastStop = stop;
    uCavTime.value = t;
    compute(t, start, stop);
    pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pv);
    const cx = camera.position.x, cy = camera.position.y, cz = camera.position.z;
    let nn = 0, nf = 0, nd = 0, ndr = 0;
    const DP = dust.iPos.array, DD = dust.iDat.array;
    for (let k = 0; k < N; k++) {
      const o = k * 6, x = state[o], z = state[o + 1];
      // 揚塵：塵團拖在馬後最多 DUST_N·DUST_STEP ≈ 14 m，包圍球放大到 10 m。距離用 3D（高空鏡頭不畫下方的塵）；
      // 奔馳程度 0.25~0.45 漸入漸出（加速、減速時不單幀突現突滅）
      const g = state[o + 5], fadeG = THREE.MathUtils.smoothstep(g, 0.25, 0.45);
      if (fadeG > 0 && ndr < DUST_RIDERS && (x - cx) ** 2 + (1.5 - cy) ** 2 + (z - cz) ** 2 < DUST_DIST ** 2) {
        sphere.center.set(x, 1.5, z); sphere.radius = 10;
        if (frustum.intersectsSphere(sphere)) {
          ndr++;
          const r = riders[k], L = loops[r.loop], top = Math.floor(odo[k] / DUST_STEP);
          for (let m = 0; m < DUST_N; m++) {
            const e = (top - m) * DUST_STEP, u = (odo[k] - e) / (DUST_N * DUST_STEP);
            // 塵團錨在馬後 1.1 m（e − 1.1）：還沒跑過的路段（起跑點或停駐點 base[k] 之後方）不放
            if (e - 1.1 < base[k]) break;
            sample(L, r.s0 + e - 1.1);
            const h = hash(k * 31 + top - m, 5), side = (h - 0.5) * 1.4 * (0.4 + u);
            DP.set([PX - HZ * side, 0.35 + 0.9 * u, PZ + HX * side, 0.6 + 1.8 * u], nd * 4);
            DD[nd * 2] = 0.3 * g * fadeG * THREE.MathUtils.smoothstep(u, 0, 0.1) * (1 - u) ** 1.5;
            DD[nd * 2 + 1] = h;
            nd++;
          }
        }
      }
      sphere.center.set(x, 1.4, z);
      sphere.radius = 2.2;
      if (!frustum.intersectsSphere(sphere)) continue;
      const d = Math.sqrt((x - cx) ** 2 + (1.4 - cy) ** 2 + (z - cz) ** 2);
      if (2.5 / (d * pixAng) < 0.3) continue;   // 小於 0.3 像素：畫了只會閃爍
      const isNear = d < LOD_DIST && nn < MAX_NEAR, m = isNear ? near : far;
      const i = isNear ? nn++ : nf++;
      // 繞 Y 轉 θ = atan2(−hx, −hz)，使模型的 −Z（馬頭）對準行進方向：cos θ = −hz、sin θ = −hx
      const P = m.geometry.attributes.aPose.array, q = i * 4;
      P[q] = x; P[q + 1] = z; P[q + 2] = -state[o + 3]; P[q + 3] = -state[o + 2];
      const G = m.geometry.attributes.aGait.array, r = i * 4;
      G[r] = state[o + 4]; G[r + 1] = state[o + 5]; G[r + 2] = 0; G[r + 3] = riders[k].coat;
    }
    dust.mesh.geometry.instanceCount = nd;
    for (const a of [dust.iPos, dust.iDat]) { a.clearUpdateRanges(); a.addUpdateRange(0, nd * a.itemSize); a.needsUpdate = true; }
    for (const [m, n] of [[near, nn], [far, nf]]) {
      m.count = m.geometry.instanceCount = n;
      for (const k of ['aPose', 'aGait']) {
        const g = m.geometry.attributes[k];
        g.clearUpdateRanges();
        g.addUpdateRange(0, n * 4);
        g.needsUpdate = true;
      }
    }
  }

  // U：毛色與各部位色帶（scripts/test_hc_render.mjs 改成灰色以單獨量旗色）
  return { group, near, far, dust: dust.mesh, U: { uCavPal: { value: lookU[0].array }, uCoats: { value: lookU[2].array } }, update, compute, state, count: N, loops, riders, riderAt };
}

// ---------------------------------------------------------------- 鼓樓
// 鼓手的手臂繞肩（物件原點）的 X 軸舉起；靜止姿勢＝鼓棒打在鼓面上。左手在偶數拍、右手在奇數拍落下
export function createClock({ meta, glb, aniso }) {
  const S = meta.spacing, HALF = meta.half;
  const root = glb.scene;
  root.position.set(-HALF + CLOCK.i * S, 0, HALF - CLOCK.j * S);   // CLOCK 為連續格座標：交叉口 [2690, 2720) 的中心
  const meshes = [];
  const mats = new Map();
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    if (!mats.has(o.material)) {   // 空氣透視、建築風化（與觀陣台相同）
      const m = HcMaterial.from(o.material);
      if (weathering(m, meta.levels.clock)) setAnisotropy(m, aniso);
      mats.set(o.material, m);
    }
    o.material = mats.get(o.material);
    meshes.push(o);
  });
  const arms = [];
  root.traverse((o) => {
    const m = /^ClockArm(\d)([LR])$/.exec(o.name);
    if (m) arms.push({ o, right: m[2] === 'R', rest: o.quaternion.clone() });
  });
  if (arms.length !== 8) throw new Error(`clock.glb 應有 8 隻鼓手手臂，找到 ${arms.length}`);
  const RAISE = 1.3, READY = 0.5;   // 舉起的最大角度、待命姿勢 [rad]
  const q = new THREE.Quaternion(), X = new THREE.Vector3(1, 0, 0);
  // 一隻手的兩拍週期：u = 0 擊鼓，反彈到 0.35 時舉到最高，之後加速落下，u = 1 再擊鼓
  const lift = (u) => (u < 0.35 ? THREE.MathUtils.smoothstep(u, 0, 0.35) : 1 - Math.pow((u - 0.35) / 0.65, 3));
  function update(t, start, stop) {
    const running = t >= start && t < stop;
    const beat = t / CLOCK_PERIOD;
    for (const a of arms) {
      const u = (((beat - (a.right ? 1 : 0)) / 2) % 1 + 1) % 1;
      const ang = running ? RAISE * lift(u) : READY;
      a.o.quaternion.copy(a.rest).multiply(q.setFromAxisAngle(X, -ang));
    }
  }
  return { root, meshes, update, arms };
}
