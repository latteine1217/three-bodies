// 三體遊戲・人列計算機：秦始皇的三千萬大軍以黑白旗組成計算機。
// 場景來源：blender/scenes/human_computer/build.py → export_web.py（public/scenes/human_computer/）
// 小說情節依記憶重建、未逐字查證（見 STATUS.md）：三人一組的邏輯門、白旗 0、黑旗 1、觀陣台上觀看全陣運算。
//
// 時間：電影鏡頭時，場景時鐘 = (frame − 1) / 30，加法器與全陣啟動依 SCRIPT 播放（可重現、可錄影）；
//       自由視角時，時鐘照實際時間走，加法器與全陣狀態由面板與點選士兵操作。
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { shared, tex, texturesLoaded, hook } from '../../engine/shaderlib.js';
import { makeComposer } from '../../engine/post.js';
import { Player } from '../../engine/player.js';
import { createArmy, gridHelpers, fixHaze, enableConservativeDepth, SHADOW_U } from './army.js';
import { buildLayout, Sim } from './circuit.js';
import { createCavalry, createClock } from './cavalry.js';
import { createLabels } from './labels.js';
import { createSky } from './sky_hc.js';
import { createHorizon } from './horizon.js';
import { createGroundDetail } from './ground_detail.js';

const DIR = 'scenes/human_computer/';
const FPS = 30;
const EXPOSURE = Math.pow(2, -0.2);   // 單一太陽、光源強度 4（實測 −0.6 時整體偏暗）
const TAU_SCRIPT = 0.1;                // 電影版的傳令反應時間：一次完整運算 238 τ ≈ 24 s
const SCRIPT = {
  orders: [{ t: 25.5, a: 181, b: 107, cin: 0 }],  // 181 + 107 = 288，最高位進位 C8 = 1；~24 s 後（t ≈ 49.5）算完
  start: 53,                                      // 全陣啟動：波以 400 m/s 從中央擴散，t ≈ 60 到達南端主幹的鏡頭
};
const FRAMES = 115 * FPS;

export default async function setup({ record: RECORD, params, W, H, canvas, renderer, scene, camera, say }) {
  say('載入場景資料…');
  const meta = await fetch(DIR + 'meta.json').then((r) => r.json());
  const S = meta.spacing, HALF = meta.half;
  const sunDir = new THREE.Vector3(...meta.sun.dir).normalize();
  camera.near = 0.2;   // 引擎預設 0.1；遠景與地面相距只有幾公尺，深度精度要盡量留給遠處
  // 引擎預設 30 km。地面平面 60 km 見方，從一側邊緣看對角最遠 60·√2 ≈ 84.9 km，遠平面要涵蓋整片（60 km 時從邊緣
  // 遠望對角會切出一道 22/255 的邊）。深度精度由 near 主導，far 從 60 km 加到 90 km 幾乎不變
  camera.far = 90000;
  camera.updateProjectionMatrix();

  // ---------------------------------------------------------------- 天空與光
  // 照片天空（sky_hc.js）：空氣透視與環境光都由同一張照片產生，太陽不動，載入時算一次
  const sky = await createSky({ renderer, sunDir, sunColor: meta.sun.color });
  scene.add(...sky.objects);
  shared.skyCube.value = sky.hazeCube;
  scene.environment = sky.environment;
  shared.hazeLength.value = 10000;   // 晴朗的平原：亂紀元的 4 km 讓 6.5 km 見方的方陣從高空看整片發白
  // 遠景（horizon.js）：地面平面之外的丘陵、黃土塬與山脈，接到地平線
  scene.add(createHorizon({ sunDir, sunColor: meta.sun.color, sunLight: meta.sun.light, eSky: sky.eSky }));
  const sun = new THREE.DirectionalLight(new THREE.Color(...meta.sun.color), meta.sun.light);
  sun.castShadow = true;
  // 陰影貼圖以鏡頭前方 30 m 為中心，texel 1.95 cm（城樓近景的人物、欄杆要這個精度）。光空間 x 軸（水平、垂直於
  // 太陽方位）±80 m：鏡頭多半朝北看方陣，這一軸幾乎就是視線方向，±40 m 時長影在前方 ~70 m 處被貼圖邊界切斷
  // （review hc-r3-fix Finding 2）。y 軸（沿太陽方位往上斜）±40 m 投到地面已是 ±107 m，維持不變，貼圖因此是
  // 8192 × 4096（深度 + 顏色共 256 MiB，原 128 MiB；bench_hc 1080p 八個代表幀 −0.2~+0.8 ms）。方陣內的邊緣淡出見 army.js 的 SHADOW_EDGE
  const SHADOW_RX = 80, SHADOW_RY = 40;
  sun.shadow.mapSize.set(8192, 4096);
  Object.assign(sun.shadow.camera, { left: -SHADOW_RX, right: SHADOW_RX, top: SHADOW_RY, bottom: -SHADOW_RY, near: 1, far: 800 });
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 2;
  scene.add(sun, sun.target);

  // ---------------------------------------------------------------- 電路區
  const layout = buildLayout();
  const zw = layout.width + 4, zh = layout.height + 3;   // 東西各留 2 格、南 1 格、北 2 格空地
  const zi0 = Math.floor(meta.n_side / 2 - layout.width / 2) - 2, zj0 = meta.aisle;
  const cellIJ = (x, y) => [zi0 + 2 + x, zj0 + 1 + (layout.height - 1 - y)];
  const zoneData = new Uint8Array(zw * zh * 4);
  const zoneOcc = new Uint8Array(zw * zh);
  const zoneTex = new THREE.DataTexture(zoneData, zw, zh, THREE.RGBAFormat);
  zoneTex.magFilter = zoneTex.minFilter = THREE.NearestFilter;
  const texIdx = layout.cells.map((c) => {
    const [i, j] = cellIJ(c.x, c.y);
    const k = (j - zj0) * zw + (i - zi0);
    zoneData[k * 4 + 2] = 255;
    zoneOcc[k] = 1;
    return k;
  });
  zoneTex.needsUpdate = true;
  const zone = { tex: zoneTex, rect: [zi0, zj0, zw, zh], occ: zoneOcc };
  const grid = gridHelpers(meta, zone);

  // ---------------------------------------------------------------- 模型
  say('載入模型…');
  const aniso = renderer.capabilities.getMaxAnisotropy();
  // 地面貼圖只取顏色與法線（粗糙度由 groundSurf 依地面種類決定）
  const ph = (id) => ({ diff: tex(id, 'diff', aniso), nor: tex(id, 'nor_gl', aniso) });
  const [dirt, grass, mud, crack] = ['dirt', 'aerial_grass_rock', 'brown_mud_dry', 'dry_ground_01'].map(ph);
  const gltf = new GLTFLoader();
  const [soldierGlb, platformGlb, cavalryGlb, clockGlb] = await Promise.all(
    ['soldier', 'platform', 'cavalry', 'clock'].map((k) => gltf.loadAsync(DIR + k + '.glb')));
  const army = createArmy({ meta, soldierGlb, zone, dirt, grass, mud, crack, sunDir,
    conservativeDepth: enableConservativeDepth(renderer) });
  const groundDetail = createGroundDetail({ army });
  scene.add(army.ground, army.near, army.far, groundDetail.group);
  const platformMeshes = [];
  const hooked = new Set();
  platformGlb.scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    if (!hooked.has(o.material)) {   // 只加空氣透視
      hooked.add(o.material);
      hook(o.material, null, fixHaze, 'hc-platform-' + o.material.name);
    }
    o.geometry.computeBoundsTree();
    platformMeshes.push(o);
  });
  scene.add(platformGlb.scene);
  const cavalry = createCavalry({ meta, glb: cavalryGlb, sunDir });
  const clock = createClock({ meta, glb: clockGlb });
  scene.add(cavalry.group, clock.root);
  // 固定的繪製順序：GLTFLoader 等內嵌貼圖解碼完才建立材質，material.id（three 預設不透明排序的第一鍵）與網格 id
  // 的先後每次載入都可能不同；遠處 24 位元深度平手的像素（3.3 km 外鼓樓的屋頂與木作、188 m 外城樓的夯土與磚）
  // 誰後畫誰贏，錄影跨次載入就不一致（review Finding 1）。依（材質名, 網格名）排序給每個網格不同的 renderOrder，
  // 落在 (−1, 0)：遠景（−1）之後、其他物件（0）之前，與原本（材質較早建立）的相對順序相同；同材質的網格相鄰
  {
    const glbMeshes = [];
    for (const root of [platformGlb.scene, clock.root]) root.traverse((o) => { if (o.isMesh) glbMeshes.push(o); });
    const key = (o) => `${o.material.name}\u0000${o.name}`;
    glbMeshes.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    if (new Set(glbMeshes.map(key)).size !== glbMeshes.length) throw new Error('platform.glb／clock.glb 的網格名稱重複，無法定出固定的繪製順序');
    glbMeshes.forEach((o, k) => { o.renderOrder = -1 + (k + 1) / (glbMeshes.length + 1); });
  }
  // 部件標籤：自由視角以 L 或面板勾選切換；電影鏡頭預設關閉（網址加 &labels 時開啟，給錄影驗證）
  const labels = createLabels({ meta });
  let labelsOn = params.has('labels');

  // ---------------------------------------------------------------- 後製、環境光
  const pr = renderer.getPixelRatio();
  const { composer, lens, bloom } = makeComposer(renderer, scene, camera, W * pr, H * pr);
  lens.uniforms.uAspect.value = W / H;
  renderer.toneMappingExposure = EXPOSURE;
  bloom.threshold = 3.0 / EXPOSURE;

  // ---------------------------------------------------------------- 加法器模擬
  let sim = new Sim(layout, { tau: TAU_SCRIPT });
  const n = layout.cells.length;
  const shownT = new Float64Array(n).fill(-Infinity);   // 已反映到旗子的最後變化時間
  const prevV = new Int8Array(n).fill(-1), curV = new Int8Array(n).fill(-1);
  let scriptApplied = 0, scriptT = -Infinity;
  const live = { a: 181, b: 107, cin: 0, tau: 0.3, start: 1e9, stop: 1e9, t: 0 };   // 自由視角的狀態
  let lastOrder = null;   // { a, b, cin, t }：目前加法器輸入兵收到的命令（HUD 與面板顯示用）
  // 加法器的結果：加法器的事件全部處理完才算數（傳令途中輸出兵還是上一題的值或新舊混合）。
  // 示範門（輸入兵與輸出兵）與加法器沒有連線，它們的事件不影響
  const isDemo = new Uint8Array(layout.cells.length);
  for (const g of layout.demo) for (const id of [...g.in, g.out]) isDemo[id] = 1;
  const settledSum = () => (sim.hasPending((id) => !isDemo[id]) ? null : sim.readAdder());

  function resetSim(tau) {
    sim = new Sim(layout, { tau });
    shownT.fill(-Infinity); prevV.fill(-1); curV.fill(-1);
  }
  function runScript(t) {
    if (t < scriptT || sim.tau !== TAU_SCRIPT) { resetSim(TAU_SCRIPT); scriptApplied = 0; lastOrder = null; }
    while (scriptApplied < SCRIPT.orders.length && SCRIPT.orders[scriptApplied].t <= t) {
      const o = SCRIPT.orders[scriptApplied++];
      sim.setAdder(o.a, o.b, o.cin, o.t);
      lastOrder = o;
    }
    sim.advance(t);
    scriptT = t;
  }
  // 旗子：新值在 changedAt 之後 ANIM 秒內從舊旗換到新旗
  function updateZone(t) {
    const anim = Math.min(0.45, 0.8 * sim.tau);
    for (let id = 0; id < n; id++) {
      const tc = sim.changedAt(id);
      if (tc !== shownT[id]) { prevV[id] = curV[id]; curV[id] = sim.value(id); shownT[id] = tc; }
      const a = THREE.MathUtils.smoothstep(t - tc, 0, anim);
      const v0 = prevV[id], v1 = curV[id];
      const w = (v0 === 0 ? 1 - a : 0) + (v1 === 0 ? a : 0);
      const b = (v0 === 1 ? 1 - a : 0) + (v1 === 1 ? a : 0);
      const k = texIdx[id] * 4;
      zoneData[k] = Math.round(255 * w);
      zoneData[k + 1] = Math.round(255 * b);
    }
    zoneTex.needsUpdate = true;
  }

  // ---------------------------------------------------------------- 電影鏡頭
  const zoneX = (x) => (zi0 + 2 + x + 0.5) * S - HALF;   // 電路區 local x → three X
  const bitX = (k) => zoneX(16 + (7 - k) * 15 + 7);
  const zoneZ = HALF - (zj0 + 1 + 6) * S;                   // 電路區中線
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  // 城樓座標見 blender/scenes/human_computer/tower.py：台中心 Z ≈ HALF + 55、觀台面 28 m、秦始皇站在 (0, 28, HALF + 18.4)
  // 面向北方（−Z）。時鐘鼓樓在主幹交叉口 (6.6, 0, −6.6)。labels：該鏡頭顯示部件標籤
  const EMP = V(0, 29.4, HALF + 18.4), DRUM = V(6.6, 6, -6.6);
  const SHOTS = [
    // 城樓外觀：從西南（受光面）緩緩繞行，大軍在背後待命
    { t0: 0, t1: 7, fov: 40, from: [V(-150, 30, HALF + 180), V(0, 22, HALF + 50)], to: [V(-95, 44, HALF + 205), V(0, 24, HALF + 45)] },
    // 秦始皇近景：懸在觀台前方，面對皇帝與華蓋
    { t0: 7, t1: 15, fov: 32, from: [V(-5, 30.6, HALF + 10), EMP], to: [V(3, 30.2, HALF + 11.5), EMP] },
    // 觀台：站在秦始皇與隨從後方，越過他們望向待命的大軍，鏡頭緩緩右移
    { t0: 15, t1: 24, fov: 42, from: [V(-3.5, 29.7, HALF + 25.5), V(-24, 0, HALF - 260)], to: [V(3.5, 29.7, HALF + 25), V(16, 0, HALF - 260)] },
    // 加法器：下令後跟著進位鏈由東（bit 0）往西（bit 7）
    { t0: 24, t1: 52, fov: 50, from: [V(bitX(0) + 6, 24, zoneZ + 30), V(bitX(0), 0, zoneZ - 2)],
      to: [V(bitX(7) - 4, 26, zoneZ + 30), V(bitX(7) - 8, 0, zoneZ - 2)] },
    // 南北主幹：站在主幹西緣上方，看啟動波從中央傳來、輕騎兵開始奔馳
    { t0: 52, t1: 68, fov: 55, from: [V(-13, 7, HALF - 380), V(6, 1.5, HALF - 900)], to: [V(-13, 9, HALF - 440), V(6, 1.5, HALF - 1000)] },
    // 升空：從城樓上方升到 1400 m；顯示陣列的綠色進度條（啟動後 12~22 s）在下方延伸，之後開標籤
    { t0: 68, t1: 86, fov: 50, from: [V(0, 60, HALF + 110), V(0, 0, HALF - 300)], to: [V(0, 1400, HALF + 700), V(0, 0, HALF - 2400)],
      labels: 74 },
    // 部件巡覽：650 m 高由西南繞到東南（1300 m 時空氣透視讓部件幾乎分不出來），俯看中央 CPU 與外圍各部件
    { t0: 86, t1: 102, fov: 55, from: [V(-700, 650, 850), V(0, 0, -50)], to: [V(700, 600, 750), V(0, 0, -150)], labels: 86 },
    // 時鐘：降到主幹交叉口的鼓樓，四條主幹上的騎兵奔流
    { t0: 102, t1: 115, fov: 50, from: [V(90, 140, 160), DRUM], to: [V(34, 22, 48), V(6.6, 8, -6.6)] },
  ];
  const ease = (x) => x * x * (3 - 2 * x);
  const shotLabels = (t) => { const s = SHOTS.find((x) => t < x.t1); return s?.labels !== undefined && t >= s.labels; };
  const _p = new THREE.Vector3(), _l = new THREE.Vector3();
  function shotCamera(t) {
    const s = SHOTS.find((x) => t < x.t1) ?? SHOTS[SHOTS.length - 1];
    const u = ease(THREE.MathUtils.clamp((t - s.t0) / (s.t1 - s.t0), 0, 1));
    _p.lerpVectors(s.from[0], s.to[0], u);
    _l.lerpVectors(s.from[1], s.to[1], u);
    camera.position.copy(_p);
    camera.lookAt(_l);
    if (camera.fov !== s.fov) { camera.fov = s.fov; camera.updateProjectionMatrix(); }
  }

  // ---------------------------------------------------------------- 自由視角：碰撞與點選
  // 移動線段（含 0.25 m 前瞻）與前方士兵中心的最短距離 < 0.38 m 時擋下。只取終點會在奔跑（每幀 ~0.8 m）時穿過士兵；
  // 只看前方（along > 0）的士兵，已貼近時仍可後退或側移
  const blocked = (from, dir, dist) => {
    const len = dist + 0.25;
    const [ci, cj] = grid.cellOf(from.x + dir.x * len * 0.5, from.z + dir.z * len * 0.5);
    const r = Math.ceil(len / 2 / S) + 1;
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      if (!grid.occupied(ci + di, cj + dj)) continue;
      const c = grid.center(ci + di, cj + dj);
      const along = (c.x - from.x) * dir.x + (c.z - from.z) * dir.z;
      if (along <= 0) continue;
      const s = Math.min(along, len);
      if (Math.hypot(from.x + dir.x * s - c.x, from.z + dir.z * s - c.z) < 0.38) return true;
    }
    return false;
  };
  // 鼓樓與城樓一樣可站上、會擋路（台基階梯每階 0.24 m，走得上去）。鼓手手臂每幀擺動，不參與碰撞：
  // 擊鼓時手臂落到台面上方 1.2 m 內，地面射線會打到它而把玩家抬到手臂上
  const clockSolid = clock.meshes.filter((o) => !/^ClockArm/.test(o.name));
  for (const o of clockSolid) o.geometry.computeBoundsTree();
  const solid = [...platformMeshes, ...clockSolid];
  const player = new Player(camera, canvas, [army.ground, ...solid], solid, blocked);
  const idOfCell = new Map(layout.cells.map((c, id) => [cellIJ(c.x, c.y).join(','), id]));
  // 準星（畫面中央）的視線沿途每 5 cm 取樣，找第一個被身體圓柱（半徑 0.3、高 1.8 m）擋住的電路區士兵
  function pickSoldier() {
    const o = camera.position, d = new THREE.Vector3();
    camera.getWorldDirection(d);
    for (let s = 0.3; s < 80; s += 0.05) {
      const x = o.x + d.x * s, y = o.y + d.y * s, z = o.z + d.z * s;
      if (y < 0) break;
      if (y > 1.8) continue;
      const [i, j] = grid.cellOf(x, z);
      if (!grid.occupied(i, j)) continue;
      const c = grid.center(i, j);
      if (Math.hypot(c.x - x, c.z - z) > 0.3) continue;
      return idOfCell.get(`${i},${j}`) ?? -1;   // 擋住視線的是一般士兵時回傳 −1
    }
    return -1;
  }

  // ---------------------------------------------------------------- 面板（自由視角時可操作）
  let shell = null;
  const panel = RECORD ? null : createPanel();
  // 對加法器下達 live 的 A、B、Cin。一律整組下令：只改單一位元時，其他尚未下過令的輸入兵（值 −1）會讓電路永遠不收斂
  function issue() {
    const t = Math.max(live.t, sim.now);
    sim.setAdder(live.a, live.b, live.cin, t);
    lastOrder = { a: live.a, b: live.b, cin: live.cin, t };
    if (panel) { panel.a.value = live.a; panel.b.value = live.b; }
  }
  if (panel) {
    panel.order.onclick = () => {
      live.a = THREE.MathUtils.clamp(Math.round(+panel.a.value) || 0, 0, 255);
      live.b = THREE.MathUtils.clamp(Math.round(+panel.b.value) || 0, 0, 255);
      issue();
    };
    panel.reset.onclick = () => { resetSim(live.tau); lastOrder = null; };
    panel.tau.onchange = () => { live.tau = +panel.tau.value; resetSim(live.tau); lastOrder = null; };
    panel.array.onclick = () => {
      const on = live.start < live.t && live.stop > live.t;
      if (on) live.stop = live.t; else { live.start = live.t; live.stop = 1e9; }
    };
    const places = {
      platform: [V(2.5, 29.7, HALF + 25.4), V(-10, 0, HALF - 400)],   // 觀台上、皇帝與隨從後方
      front: [V(zoneX(70), 1.7, HALF - 2), V(zoneX(70), 1.2, zoneZ)],
      ranks: [V(-HALF + 2792 * S, 1.7, HALF - 25 * S), V(90, 1.5, HALF - 80)],   // 四名士兵之間的格線交點
    };
    for (const [k, [p, l]] of Object.entries(places)) {
      panel.place[k].onclick = () => {
        camera.position.copy(p);
        camera.lookAt(l);
        player.enable(camera);
      };
    }
    const setLabels = (on) => { labelsOn = on; panel.labels.checked = on; };
    panel.labels.checked = labelsOn;
    // 勾選後交出焦點：焦點留在 input 上時，shell 的 C、P、[、] 快捷鍵會被略過
    panel.labels.onchange = () => { setLabels(panel.labels.checked); panel.labels.blur(); };
    addEventListener('keydown', (e) => {
      if (e.code === 'KeyL' && !(e.target instanceof HTMLInputElement && e.target.type !== 'checkbox')
        && shell && !shell.isCinematic()) setLabels(!labelsOn);
    });
    canvas.addEventListener('mousedown', () => {
      if (shell && !shell.isCinematic() && player.controls.isLocked) clickSoldier();
    });
  }
  // 點選準星下的輸入兵：加法器的 a、b 切換該位元、cin 切換進位（整組重新下令），示範門切換該輸入。回傳被點的 cell id
  function clickSoldier() {
    const id = pickSoldier();
    const inp = id >= 0 ? layout.inputOf(id) : null;
    if (!inp) return -1;
    if (inp.name === 'demo') sim.setInput(id, sim.value(id) === 1 ? 0 : 1, Math.max(live.t, sim.now));
    else {
      if (inp.name === 'cin') live.cin ^= 1;
      else live[inp.name] ^= 1 << inp.bit;
      issue();
    }
    return id;
  }

  // ---------------------------------------------------------------- 每幀
  const fwd = new THREE.Vector3(), center = new THREE.Vector3();
  const lz = sunDir.clone().negate(), lx = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), lz).normalize();
  const ly = new THREE.Vector3().crossVectors(lz, lx);
  const texel = (2 * SHADOW_RX) / sun.shadow.mapSize.x;   // 兩軸相同
  if (Math.abs(texel - (2 * SHADOW_RY) / sun.shadow.mapSize.y) > 1e-9) throw new Error('陰影貼圖兩軸的 texel 尺寸不同');
  const snap = (v, axis) => Math.round(v.dot(axis) / texel) * texel;
  const dbs = new THREE.Vector2();
  let wasCinematic = true;
  let tNow = 0;

  function update(frame, cinematic, dt) {
    if (cinematic) {
      if (!wasCinematic) scriptT = Infinity;   // 自由視角改過同一個 sim（下令、點兵、放旗）：回到電影鏡頭一律從頭重播
      tNow = (frame - 1) / FPS;
      runScript(tNow);
      shotCamera(tNow);
      army.U.uStart.value = SCRIPT.start;
      army.U.uStop.value = 1e9;
    } else {
      if (wasCinematic) {   // 從電影鏡頭接手：沿用當下的加法器（含輸入）與全陣狀態
        live.t = tNow; live.start = army.U.uStart.value; live.stop = 1e9; live.tau = sim.tau;
        if (lastOrder) Object.assign(live, { a: lastOrder.a, b: lastOrder.b, cin: lastOrder.cin });
        if (panel) { panel.tau.value = String(sim.tau); panel.a.value = live.a; panel.b.value = live.b; }
        if (camera.fov !== 70) { camera.fov = 70; camera.updateProjectionMatrix(); }
      }
      live.t += dt;
      tNow = live.t;
      sim.advance(tNow);
      army.U.uStart.value = live.start;
      army.U.uStop.value = live.stop;
    }
    wasCinematic = cinematic;
    camera.updateMatrixWorld();
    updateZone(tNow);
    renderer.getDrawingBufferSize(dbs);
    army.update(camera, tNow, 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / dbs.y);
    groundDetail.update(camera);
    // 陰影貼圖跟著鏡頭前方 30 m，中心對齊 texel 格線（移動時陰影邊緣不閃）
    camera.getWorldDirection(fwd);
    fwd.y = 0;
    fwd.normalize();
    center.copy(camera.position).addScaledVector(fwd, 30).setY(0);
    // 三個分量要在覆寫 center 之前全部讀出：先 copy(lx) 再讀 snap(center, ly) 會得到 0，陰影相機被丟到 ~2.8 km 外
    const sx = snap(center, lx), sy = snap(center, ly), c = center.dot(lz);
    center.copy(lx).multiplyScalar(sx).addScaledVector(ly, sy).addScaledVector(lz, c);
    sun.target.position.copy(center);
    sun.position.copy(center).addScaledVector(sunDir, 400);
    cavalry.update(camera, tNow, army.U.uStart.value, army.U.uStop.value, cinematic, army.U.uPixAng.value);
    clock.update(tNow, army.U.uStart.value, army.U.uStop.value);
    sky.update(camera);
    if (panel) panel.refresh(cinematic, settledSum(), live, lastOrder);
    composer.render();
    labels.setVisible(cinematic ? params.has('labels') || shotLabels(tNow) : labelsOn);
    labels.render(renderer, camera);
  }

  say('編譯著色器…');
  await texturesLoaded();

  return {
    title: '三體遊戲・人列計算機', frames: FRAMES, fps: FPS, update, player, composer,
    onShell: (api) => { shell = api; },
    hud() {
      const sum = settledSum();
      const o = lastOrder;
      const calc = o ? `${o.a} + ${o.b}${o.cin ? ' + 1' : ''} = ${sum ?? '…'}` : '尚未下令';
      const arrayOn = army.U.uStart.value < tNow && army.U.uStop.value > tNow;
      const era = arrayOn ? '全陣運算中' : o && sum === null ? '加法器運算中' : o ? '加法器運算完成' : '大軍待命';
      return { era, clock: `t = ${tNow.toFixed(1)} s ・ 傳令反應 τ = ${sim.tau} s ・ ${calc}` };
    },
    // 給 scripts/bench_hc.mjs 與 scripts/test_hc_interact.mjs
    debug: { scene, renderer, camera, THREE, composer, army, groundDetail, layout, grid, player, pickSoldier, clickSoldier, cavalry, clock, labels, SHADOW_U,
      sim: () => sim, live, cellWorld: (id) => grid.center(...cellIJ(layout.cells[id].x, layout.cells[id].y)) },
  };
}

// 面板：A、B 輸入與下令、傳令反應時間、全陣啟動、位置預設。電影鏡頭時停用（切到自由視角才能操作）
function createPanel() {
  const el = document.createElement('div');
  el.id = 'hc-panel';
  el.innerHTML = `
    <style>
      #hc-panel { position: fixed; top: 12px; right: 12px; width: 250px; padding: 10px 12px; font: 13px/1.6 system-ui, sans-serif;
        color: #eee; background: rgba(10, 10, 12, 0.62); border-radius: 8px; z-index: 5; }
      #hc-panel h3 { margin: 0 0 4px; font-size: 14px; }
      #hc-panel input[type=number] { width: 52px; } #hc-panel button { margin: 2px 2px 2px 0; }
      #hc-panel .out { font-family: ui-monospace, monospace; }
      #hc-panel.off .ctl { opacity: 0.4; pointer-events: none; }
      #hc-panel .note { color: #aaa; font-size: 12px; }
      body:not(.ready) #hc-panel { display: none; }
      #hc-cross { position: fixed; left: 50%; top: 50%; width: 6px; height: 6px; margin: -3px; border-radius: 50%;
        background: rgba(255,255,255,0.8); display: none; z-index: 5; pointer-events: none; }
      body.free #hc-cross { display: block; }
    </style>
    <h3>人列計算機・8 位元加法器</h3>
    <div class="ctl">
      A <input id="hc-a" type="number" min="0" max="255" value="181" /> ＋ B <input id="hc-b" type="number" min="0" max="255" value="107" />
      <div><button id="hc-order">下令運算</button><button id="hc-reset">全體放旗</button></div>
      <div>傳令反應 <select id="hc-tau"><option>0.1</option><option>0.2</option><option selected>0.3</option></select> 秒</div>
      <div><button id="hc-array">全陣啟動</button></div>
      <div><label><input id="hc-labels" type="checkbox" /> 部件標籤 (L)</label></div>
      <div>位置 <button data-p="platform">城樓</button><button data-p="front">加法器前</button><button data-p="ranks">陣中</button></div>
    </div>
    <div class="out" id="hc-out"></div>
    <div class="note" id="hc-note"></div>`;
  document.body.append(el);
  const cross = document.createElement('div');
  cross.id = 'hc-cross';
  document.body.append(cross);
  const $ = (s) => el.querySelector(s);
  const out = $('#hc-out'), note = $('#hc-note'), arrayBtn = $('#hc-array');
  const bin = (v, w) => (v === null ? '?'.repeat(w) : v.toString(2).padStart(w, '0'));
  return {
    a: $('#hc-a'), b: $('#hc-b'), labels: $('#hc-labels'), order: $('#hc-order'), reset: $('#hc-reset'), tau: $('#hc-tau'), array: arrayBtn,
    place: { platform: $('[data-p=platform]'), front: $('[data-p=front]'), ranks: $('[data-p=ranks]') },
    refresh(cinematic, sum, live, o) {
      el.classList.toggle('off', cinematic);
      out.textContent = o ? `${bin(o.a, 8)} + ${bin(o.b, 8)}${o.cin ? ' + 1' : ''} = ${bin(sum, 9)}` : '';
      note.textContent = cinematic ? '電影鏡頭播放中；按 C 切到自由視角後可操作。'
        : '準星對準加法器第三排的輸入兵點擊，可切換該位元（白 0、黑 1）。';
      arrayBtn.textContent = live.start < live.t && live.stop > live.t ? '全陣待命' : '全陣啟動';
    },
  };
}
