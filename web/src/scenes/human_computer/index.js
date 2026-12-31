// 三體遊戲・人列計算機：秦始皇的三千萬大軍以黑白旗組成計算機。
// 場景來源：blender/scenes/human_computer/build.py → export_web.py（public/scenes/human_computer/）
// 小說情節依記憶重建、未逐字查證（見 STATUS.md）：三人一組的邏輯門、白旗 0、黑旗 1、觀陣台上觀看全陣運算。
//
// 時間：電影鏡頭時，場景時鐘 = (frame − 1) / 30，加法器、全陣啟動／鎖死／熱啟動與鏡頭依 shots.js 播放（可重現、可錄影）；
//       自由視角時，時鐘照實際時間走，加法器與全陣狀態由面板與點選士兵操作。
import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { tex, texturesLoaded } from '../../engine/shaderlib.js';
import { makePostGPU } from '../../engine/post_gpu.js';
import { Player } from '../../engine/player.js';
import { createArmy, gridHelpers } from './army.js';
import { HC_LIGHTS, HcMaterial, LOCAL_LIGHTS_U, SHADOW_U, setSun } from './materials_gpu.js';
import { makeRenderAccum } from './accum_gpu.js';
import { buildLayout, Sim } from './circuit.js';
import { createCavalry, createClock } from './cavalry.js';
import { createLabels } from './labels.js';
import { buildOccupancy } from './components.js';
import { createSky, SUN, sunDirection, setDustTime, dustT, dustUniforms } from './sky_hc.js';
import { createSmoke } from './smoke_hc.js';
import { createHorizon } from './horizon.js';
import { createGroundDetail } from './ground_detail.js';
import { loadFigTex, figPlatform } from './figtex.js';
import { weathering, setAnisotropy } from './weathering.js';
import { FPS, DURATION, SCRIPT, SENSOR_H, arrayAt, createShots } from './shots.js';

const DIR = 'scenes/human_computer/';
// 黃昏斜光（SUN：仰角 10°）下水平面的直射照度只剩午後的一半：曝光由 −0.2 EV 提到 +0.4 EV（人物臉與軍陣不可太暗）
const EXPOSURE = Math.pow(2, 0.4);
// 錄影的運動模糊：網址 &mb=子幀數（scripts/shoot.mjs 錄人列計算機時預設 8）；快門 180°（半幀），子幀對稱分布在幀時間兩側
const SHUTTER = 0.5;
const TAU_SCRIPT = SCRIPT.tau;
const FRAMES = DURATION * FPS;

export default async function setup({ record: RECORD, params, W, H, canvas, renderer, scene, camera, say }) {
  say('載入場景資料…');
  const meta = await fetch(DIR + 'meta.json').then((r) => r.json());
  const S = meta.spacing, HALF = meta.half;
  // 太陽：黃昏的低角度斜光（sky_hc.js SUN；meta.json 的午後太陽不用）
  const sunDir = sunDirection();
  const sunColor = SUN.color, sunLight = SUN.light;
  camera.near = 0.2;   // 引擎預設 0.1；遠景與地面相距只有幾公尺，深度精度要盡量留給遠處
  // 引擎預設 30 km。地面平面 60 km 見方，從一側邊緣看對角最遠 60·√2 ≈ 84.9 km，遠平面要涵蓋整片（60 km 時從邊緣
  // 遠望對角會切出一道 22/255 的邊）。深度精度由 near 主導，far 從 60 km 加到 90 km 幾乎不變
  camera.far = 90000;
  camera.updateProjectionMatrix();

  // ---------------------------------------------------------------- 天空與光
  // 照片天空（sky_hc.js）：空氣透視與環境光都由同一張照片產生，太陽不動，載入時算一次
  const sky = await createSky({ renderer, sunDir, sunColor });
  scene.add(...sky.objects);
  scene.environment = sky.environment;
  // 遠景（horizon.js）：地面平面之外的丘陵、黃土塬與山脈，接到地平線
  scene.add(createHorizon({ sunDir, sunColor, sunLight, eSky: sky.eSky }));
  const sun = new THREE.DirectionalLight(new THREE.Color(...sunColor), sunLight);
  sun.castShadow = true;
  // 陰影貼圖預設以鏡頭前方 30 m 為中心（fitShadow 再移到蓋住可見的城樓、鼓樓），texel 1.95 cm（城樓近景的人物、
  // 欄杆要這個精度）。光空間 x 軸（水平、垂直於太陽方位）±80 m：鏡頭多半朝北看方陣，這一軸幾乎就是視線方向，
  // ±40 m 時長影在前方 ~70 m 處被貼圖邊界切斷（review hc-r3-fix Finding 2）。y 軸（沿太陽方位往上斜）±40 m 投到地面
  // 已是 ±107 m，維持不變，貼圖因此是 8192 × 4096（深度 + 顏色共 256 MiB，原 128 MiB；bench_hc 1080p 八個代表幀
  // −0.2~+0.8 ms）。方陣內的邊緣淡出見 materials_gpu.js 的 SHADOW_FADE
  const SHADOW_RX = 80, SHADOW_RY = 40;
  sun.shadow.mapSize.set(8192, 4096);
  Object.assign(sun.shadow.camera, { left: -SHADOW_RX, right: SHADOW_RX, top: SHADOW_RY, bottom: -SHADOW_RY, near: 1, far: 800 });
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0;   // 沿頂點法線外推 2 cm 由 HcMaterial 做（three 的 WebGPU 版會用含細節擾動的法線）
  sun.shadow.radius = 2;
  setSun(sun);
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
  zone.bits = buildOccupancy(zone);   // 全陣哪些格子有人（算圖、碰撞、點選共用）
  const grid = gridHelpers(meta, zone);

  // ---------------------------------------------------------------- 模型
  say('載入模型…');
  const aniso = renderer.getMaxAnisotropy();
  // 地面貼圖只取顏色與法線（粗糙度由 groundSurf 依地面種類決定）
  const ph = (id) => ({ diff: tex(id, 'diff', aniso), nor: tex(id, 'nor_gl', aniso) });
  const [dirt, grass, mud, crack] = ['dirt', 'aerial_grass_rock', 'brown_mud_dry', 'dry_ground_01'].map(ph);
  const gltf = new GLTFLoader();
  const [soldierGlb, platformGlb, cavalryGlb, clockGlb, figTex] = await Promise.all(
    [...['soldier', 'platform', 'cavalry', 'clock'].map((k) => gltf.loadAsync(DIR + k + '.glb')), loadFigTex(aniso)]);
  const army = createArmy({ meta, soldierGlb, zone, dirt, grass, mud, crack, figTex, sunDir });
  const groundDetail = createGroundDetail({ army });
  scene.add(army.ground, army.near, army.far, groundDetail.group);
  const platformMeshes = [];
  const mats = new Map();
  platformGlb.scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    if (!mats.has(o.material)) {   // 空氣透視；人物材質另加照片材質（figtex.js），建築材質另加風化與各向異性濾波
      const m = HcMaterial.from(o.material);
      const fig = figPlatform(m, figTex), wx = weathering(m, meta.levels.platform);
      // 兩者都改反照率與粗糙度：人物與建築材質名不可重疊（figtex.js PLATFORM_FIG、weathering.js WEATHER）
      if (fig && wx) throw new Error(`platform.glb 的材質 ${m.name} 同時是人物與建築材質`);
      if (wx) setAnisotropy(m, aniso);
      mats.set(o.material, m);
    }
    o.material = mats.get(o.material);
    o.geometry.computeBoundsTree();
    platformMeshes.push(o);
  });
  scene.add(platformGlb.scene);
  const cavalry = createCavalry({ meta, glb: cavalryGlb, figTex });
  const clock = createClock({ meta, glb: clockGlb, aniso });
  const smoke = createSmoke();
  scene.add(cavalry.group, clock.root, smoke.mesh);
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
  const post = makePostGPU(renderer, scene, camera, W * pr, H * pr, { dof: RECORD });
  const { composer, lens, bloom, dof } = post;
  lens.uniforms.uAspect.value = W / H;
  renderer.toneMappingExposure = EXPOSURE;
  // bloom 只讓高光泛光：曝光後 ≥ 1.5（Blender Glare Fog Glow threshold 1.5）——太陽、逆光的沙塵、鼓樓燈火
  bloom.threshold = 1.5 / EXPOSURE;
  bloom.strength = 0.35;
  // 色散：Blender Lens Distortion dispersion 0.004（LensShader 的 0.006 對應 Blender 0.012）
  lens.uniforms.uDispersion.value = 0.002;
  // 對比：近似 AgX Medium High Contrast（見 post_gpu.js）
  lens.uniforms.uContrast.value = 1.26;
  const MB = RECORD ? Math.max(1, Math.round(+(params.get('mb') || 1))) : 1;
  const renderAccum = post.renderAccum ?? makeRenderAccum(renderer, composer);

  // ---------------------------------------------------------------- 開場的暖色側逆光、鼓樓燈火
  // 秦始皇後方（南偏東；Blender 預覽 emperor_rim 的方位）的聚光燈，約 4000 K：勾出冕旒、華蓋流蘇、衛士長戈的
  // 輪廓。只在分鏡標記 rim 的鏡頭（開場三鏡與 verdict）點亮；其他時候強度 0（不移除：光源數改變會重新編譯所有材質）
  const EMPEROR_HEAD = new THREE.Vector3(0, 29.7, HALF + 18.4);
  const RIM_I = 70;   // 燭光：到頭部 ~6.7 m，照度 ~1.6（迎光的冕板、衣袖在 110 時過曝）
  const rim = new THREE.SpotLight(new THREE.Color(1.0, 0.64, 0.37), 0, 30, THREE.MathUtils.degToRad(55), 0.7, 2);
  // 高度只比頭高 0.6 m：Blender 的 +2.5 m 在網頁的聚光燈（無面光源的柔化）下把冕板頂面打到全白
  rim.position.set(EMPEROR_HEAD.x + 1.5, EMPEROR_HEAD.y + 0.6, EMPEROR_HEAD.z + 6.5);
  rim.target.position.copy(EMPEROR_HEAD).add(new THREE.Vector3(0, -0.6, 0));
  scene.add(rim, rim.target);
  // verdict 鏡（分鏡標記 fill）的臉部補光：鏡頭側、略低於眼平的極弱暖光，只照秦始皇（窄錐角、9 m 外為 0）。
  // 影響範圍整個落在 rim 的範圍球內（uHcLocal[1]），著色器不必另外判斷
  const FILL_I = 5;   // 燭光：到臉部 ~3.4 m，照度 ~0.4，約為側逆光的 1/4
  const fill = new THREE.SpotLight(new THREE.Color(1.0, 0.72, 0.48), 0, 9, THREE.MathUtils.degToRad(14), 0.8, 2);
  fill.position.copy(EMPEROR_HEAD).add(new THREE.Vector3(1.6, -0.1, -3.0));
  fill.target.position.copy(EMPEROR_HEAD).add(new THREE.Vector3(0, -0.15, 0));
  scene.add(fill, fill.target);
  if (fill.position.distanceTo(rim.position) + fill.distance > rim.distance) throw new Error('補光超出 uHcLocal[1] 的範圍球');
  // 燈在沙塵裡的光暈（Blender 體積霧裡面光看得到的那團暖光）：燈後方一片加色的柔光精靈，被前方的人物擋住
  const rimHaze = new THREE.Sprite(new THREE.SpriteMaterial({ map: null, color: new THREE.Color(1.0, 0.62, 0.34).multiplyScalar(0.0),
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  rimHaze.position.copy(rim.position).add(new THREE.Vector3(1.0, 0.8, 2.0));
  rimHaze.scale.setScalar(9);
  rimHaze.renderOrder = 2;
  scene.add(rimHaze);
  // 鼓樓（主幹交叉口 (6.6, −6.6)）：腰簷四角燈籠、台基四周 12 支火把（2500 K、1900 K；位置同 Blender 預覽 clock_tower）。
  // 真光源只有四盞（每個角落一盞，照亮台基、簷下與附近地面）；燈與火焰本身是發光的光暈精靈（加色、HDR，經 bloom 泛光），
  // 精靈的大小隨距離放大到至少 ~4 像素，從 650 m 高空、3 km 外的收尾鏡頭仍看得到鼓樓是全陣中心的光點
  const DRUM = new THREE.Vector3(6.6, 0, -6.6);
  const LANTERN = new THREE.Color(1.0, 0.36, 0.07), TORCH = new THREE.Color(1.0, 0.26, 0.03);
  const drumLights = [];
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const l = new THREE.PointLight(LANTERN, 0, 26, 2);
    l.position.set(DRUM.x + sx * 8.2, 3.6, DRUM.z + sz * 8.2);
    scene.add(l);
    drumLights.push(l);
  }
  HC_LIGHTS.setLights([sun, rim, fill, ...drumLights]);
  // 局部光源的影響範圍（materials_gpu.js LOCAL_LIGHTS_U）：範圍外的片段略過點光、聚光的迴圈。點光：以四盞的中心為球心，
  // 半徑 = 中心到燈的距離 + cutoff 距離；聚光：燈的位置、cutoff 距離
  {
    const c = drumLights.reduce((a, l) => a.add(l.position), new THREE.Vector3()).multiplyScalar(1 / drumLights.length);
    const r = Math.max(...drumLights.map((l) => l.position.distanceTo(c) + l.distance));
    LOCAL_LIGHTS_U.uHcLocal.value[0].set(c.x, c.y, c.z, r);
    LOCAL_LIGHTS_U.uHcLocal.value[1].set(rim.position.x, rim.position.y, rim.position.z, rim.distance);
  }
  const glowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d'), grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.25, 'rgba(255,255,255,0.6)');
    grd.addColorStop(0.6, 'rgba(255,255,255,0.12)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  rimHaze.material.map = glowTex;
  rimHaze.material.color.set(1.0, 0.62, 0.34).multiplyScalar(0.55);
  const glows = [];
  const addGlow = (x, y, z, col, size, gain) => {
    const m = new THREE.SpriteMaterial({ map: glowTex, color: col.clone(), blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    const sp = new THREE.Sprite(m);
    sp.position.set(x, y, z);
    sp.renderOrder = 2;
    scene.add(sp);
    glows.push({ sp, col, size, gain, ph: glows.length * 1.7 });
  };
  {
    const h = 1.5 * 3.6 + 2.3 - 0.4, yEave = 2.52 + 4.4 + 0.56 - 0.5;   // extras.py：SPAN 3.6、FLOOR 2.52、COL_H 4.4
    for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) addGlow(DRUM.x + sx * h, yEave - 0.6, DRUM.z + sz * h, LANTERN, 0.9, 12);
    const r = 16 / 2 + 3;   // extras.BASE 16 m
    for (let side = 0; side < 4; side++) for (const u of [-0.6, 0, 0.6]) {
      const a = side * Math.PI / 2, x = r * Math.cos(a) - u * r * Math.sin(a), y = r * Math.sin(a) + u * r * Math.cos(a);
      addGlow(DRUM.x + x, 2.35, DRUM.z - y, TORCH, 0.7, 16);   // Blender (x, y) → three (x, −z)
    }
  }
  // 各效果的開關（scripts/test_hc_render.mjs look 以開／關比較畫面）
  const look = { rim: true, fill: true, drum: true, dof: true };
  // 火光的閃爍：只依 t（確定性）
  const flick = (t, ph) => 1 + 0.07 * Math.sin(7.3 * t + ph) + 0.05 * Math.sin(13.1 * t + 2.3 * ph);
  // 側逆光與補光只屬於分鏡標記的鏡頭：自由視角的時鐘不是電影時間，一律關閉（否則走到 21 s 會突然熄滅）
  function updateLights(t, cinematic) {
    const s = cinematic ? shots.shotAt(t) : {}, rimOn = !!(look.rim && s.rim);
    rim.intensity = rimOn ? RIM_I : 0;
    rimHaze.visible = rimOn;
    fill.intensity = look.fill && s.fill ? FILL_I : 0;
    drumLights.forEach((l, k) => { l.intensity = look.drum ? 60 * flick(t, k * 2.1) : 0; });
    const pixAng = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / H;
    for (const g of glows) {
      g.sp.visible = look.drum;
      const d = g.sp.position.distanceTo(camera.position);
      g.sp.scale.setScalar(Math.max(g.size, d * pixAng * 5));
      // 沙塵的衰減（與 DUST 同一個積分，不含雜訊）：遠處的光點穿過塵霾變暗
      g.sp.material.color.copy(g.col).multiplyScalar(g.gain * flick(t, g.ph) * dustT(camera.position, g.sp.position));
    }
    setDustTime(t);
  }
  // 景深（只在錄影、分鏡標記 focus 的高台三鏡：emperor、his-view、verdict）：光圈 f/2.8、對焦於秦始皇頭部、全片幅（片幅高 24 mm）由 fov 換算焦距
  const FSTOP = 2.8, FILM = SENSOR_H / 1000, axis = new THREE.Vector3();
  function updateDof(t) {
    if (!dof) return;
    dof.enabled = look.dof && !!shots.shotAt(t).focus;
    if (!dof.enabled) return;
    const f = FILM / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    // 對焦面是垂直於光軸的平面，深度緩衝也是沿光軸的深度：取光軸上的距離（主體不在畫面中央時兩者不同）
    const zf = axis.copy(EMPEROR_HEAD).sub(camera.position).dot(camera.getWorldDirection(new THREE.Vector3()));
    // 模糊圈直徑（片幅上）= (f / N) · f · z_f / (z_f − f) · |1/z_f − 1/z|；換成半徑、像素
    const u = dof.uniforms;
    u.uK.value = (f / FSTOP) * f * zf / (zf - f) / 2 / FILM * H * pr;
    u.uFocus.value = zf;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
  }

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

  // ---------------------------------------------------------------- 電影鏡頭（分鏡在 shots.js）
  const zoneX = (x) => (zi0 + 2 + x + 0.5) * S - HALF;   // 電路區 local x → three X
  const bitX = (k) => zoneX(16 + (7 - k) * 15 + 7);
  const zoneZ = HALF - (zj0 + 1 + 6) * S;                   // 電路區中線
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  // 城樓座標見 blender/scenes/human_computer/tower.py：台中心 Z ≈ HALF + 55、觀台面 28 m、秦始皇站在 (0, 28, HALF + 18.4)
  // 面向北方（−Z）。時鐘鼓樓在主幹交叉口 (6.6, 0, −6.6)
  const shots = createShots({ HALF, bitX, zoneZ, DRUM: V(6.6, 6, -6.6), riders: cavalry });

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
  const snapT = (v) => Math.round(v / texel) * texel;
  // 陰影貼圖要涵蓋的大物件：城樓、鼓樓與近景窗口（地面 + 士兵，0~4 m 高）。預設中心（鏡頭前方 30 m 的地面）只照顧
  // 鏡頭附近；城樓在數百公尺外（開場空拍）、鏡頭在城樓上方高處（收尾拉升）、鼓樓在 100~200 m 外（繞鼓樓）時它們落在
  // 貼圖外，沒有陰影（review hc-r3-fix Finding 2 的後續）。
  // 每幀取它們在視錐內的取樣點，由近到遠併入，直到併不進貼圖為止，再把中心移到「剛好全部蓋住」的最近處：預設中心
  // 已蓋住時不動，城樓上的近景（秦始皇、越肩）因此不變。取樣點：城樓、鼓樓用網格頂點（見 meshPoints；包圍盒太保守，
  // 金字塔形城樓的盒角是空的，近景會誤以為沒蓋住），近景窗口是實心的一層，用包圍盒的格點。
  // 方陣內的物件（鼓樓、近景窗口）四周多留淡出的寬度（materials_gpu.js 的 SHADOW_FADE：x 10 m、y 5 m），城樓在方陣外、不淡出
  const FADE_M = { x: 10, y: 5 };
  // 最近點比這更遠的物件不算：500 m 外的鼓樓（22 m 寬）在 1080p、50° 視角下只剩 ~40 px，陰影看不出來；
  // 不設上限時 3 km 外仍在視錐內的鼓樓會把觀台、主幹鏡頭的貼圖拉走
  const FIT_MAX = 500;
  // 物件的取樣點：每個 2 m 體素裡光空間 x、y 最大與最小的頂點（城樓 39 萬個頂點 → 5924 點，鼓樓 → 726 點，
  // 載入多 ~40 ms）。範圍由極值決定，等距抽頂點會漏掉極值（實測抽 8000 點仍差 1.8 m）；這樣視錐內部的極值是精確的，
  // 只有被視錐切過的體素差在 2 m 內
  const meshPoints = (root) => {
    root.updateMatrixWorld(true);
    const best = new Map(), v = new THREE.Vector3();
    root.traverse((o) => {
      if (!o.isMesh) return;
      const pos = o.geometry.attributes.position;
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld);
        const key = `${Math.floor(v.x / 2)},${Math.floor(v.y / 2)},${Math.floor(v.z / 2)}`, x = v.dot(lx), y = v.dot(ly);
        let b = best.get(key);
        if (!b) best.set(key, (b = [[-Infinity], [Infinity], [-Infinity], [Infinity]]));
        if (x > b[0][0]) b[0] = [x, ...v.toArray()];
        if (x < b[1][0]) b[1] = [x, ...v.toArray()];
        if (y > b[2][0]) b[2] = [y, ...v.toArray()];
        if (y < b[3][0]) b[3] = [y, ...v.toArray()];
      }
    });
    const out = [];
    for (const b of best.values()) for (const e of new Set(b.map((a) => a.slice(1).join()))) out.push(...e.split(',').map(Number));
    return new Float32Array(out);
  };
  const WIN_LAT = [9, 2, 9];
  const win = { pts: new Float32Array(WIN_LAT[0] * WIN_LAT[1] * WIN_LAT[2] * 3), fade: true };
  const fitTargets = [{ pts: meshPoints(platformGlb.scene), fade: false }, { pts: meshPoints(clock.root), fade: true }, win];
  const frustum = new THREE.Frustum(), pv = new THREE.Matrix4(), q = new THREE.Vector3();
  // 物件在視錐內的取樣點的光空間範圍 { x0, x1, y0, y1 }（fade：四周加淡出寬度）與離鏡頭最近的距離；看不到時回傳 null
  function visibleExtent({ pts, fade }) {
    let r = null;
    for (let k = 0; k < pts.length; k += 3) {
      q.fromArray(pts, k);
      if (!frustum.containsPoint(q)) continue;
      const x = q.dot(lx), y = q.dot(ly), dist = q.distanceTo(camera.position);
      if (!r) r = { x0: x, x1: x, y0: y, y1: y, dist };
      else Object.assign(r, { x0: Math.min(r.x0, x), x1: Math.max(r.x1, x), y0: Math.min(r.y0, y), y1: Math.max(r.y1, y),
        dist: Math.min(r.dist, dist) });
    }
    if (r && fade) Object.assign(r, { x0: r.x0 - FADE_M.x, x1: r.x1 + FADE_M.x, y0: r.y0 - FADE_M.y, y1: r.y1 + FADE_M.y });
    return r;
  }
  // 光空間的貼圖中心 (sx, sy)：從預設值移到剛好蓋住可見的大物件
  function fitShadow(sx, sy) {
    pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pv);
    const w = army.U.uWin.value, x0 = -HALF + w.x * S, z1 = HALF - w.y * S;
    let n = 0;
    for (let i = 0; i < WIN_LAT[0]; i++) for (let j = 0; j < WIN_LAT[1]; j++) for (let k = 0; k < WIN_LAT[2]; k++, n += 3)
      q.set(x0 + w.z * S * i / (WIN_LAT[0] - 1), 4 * j, z1 - w.z * S * k / (WIN_LAT[2] - 1)).toArray(win.pts, n);
    const sets = fitTargets.map(visibleExtent).filter((e) => e && e.dist < FIT_MAX).sort((a, b) => a.dist - b.dist);
    const join = (a, e) => (a ? { x0: Math.min(a.x0, e.x0), x1: Math.max(a.x1, e.x1), y0: Math.min(a.y0, e.y0), y1: Math.max(a.y1, e.y1) } : e);
    let u = null, all = null, skipped = false;
    for (const e of sets) {
      const m = join(u, e);
      all = join(all, e);
      if (m.x1 - m.x0 <= 2 * SHADOW_RX && m.y1 - m.y0 <= 2 * SHADOW_RY) u = m;
      else if (!u) u = m;   // 最近的物件本身就比貼圖大：仍以它為準（下面取它的中點）
      else skipped = true;
    }
    if (!u) return [sx, sy];
    // 在「u 全部蓋住」的範圍內取最接近目標的中心。目標：全部併入時是預設中心（不必要就不動）；有物件併不進時是
    // 全部物件的中點，盡量也蓋到它們（城樓外觀：城樓之外，~200 m 外夾在方陣邊緣的近景窗口）
    const tx = skipped ? (all.x0 + all.x1) / 2 : sx, ty = skipped ? (all.y0 + all.y1) / 2 : sy;
    const fit = (v, a0, a1, R) => (a1 - a0 > 2 * R ? (a0 + a1) / 2 : THREE.MathUtils.clamp(v, a1 - R, a0 + R));
    return [fit(tx, u.x0, u.x1, SHADOW_RX), fit(ty, u.y0, u.y1, SHADOW_RY)];
  }
  const dbs = new THREE.Vector2();
  let wasCinematic = true;
  let tNow = 0;

  // 一個（子）幀的場景狀態：時間、加法器、鏡頭、全陣、陰影、光源。frame 可為小數（運動模糊的子幀）
  function prepare(frame, cinematic, dt) {
    if (cinematic) {
      if (!wasCinematic) scriptT = Infinity;   // 自由視角改過同一個 sim（下令、點兵、放旗）：回到電影鏡頭一律從頭重播
      tNow = (frame - 1) / FPS;
      runScript(tNow);
      shots.place(camera, tNow);
      const st = arrayAt(tNow);
      army.U.uStart.value = st.start;
      army.U.uStop.value = st.stop;
      army.alarm(st.alarm);
      renderer.toneMappingExposure = EXPOSURE * shots.fadeAt(tNow);
    } else {
      if (wasCinematic) {   // 從電影鏡頭接手：沿用當下的加法器（含輸入）與全陣狀態（鎖死中接手時解除警報，全陣待命）
        // 尚未發生的啟動與鎖死不帶進自由視角（review hc-cinematic Finding 2：t < 52 接手時全陣會在 52 s 自行啟動）
        live.t = tNow; live.tau = sim.tau;
        live.start = army.U.uStart.value <= tNow ? army.U.uStart.value : 1e9;
        live.stop = live.start <= tNow && army.U.uStop.value <= tNow ? army.U.uStop.value : 1e9;
        army.alarm(null);
        renderer.toneMappingExposure = EXPOSURE;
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
    // 陰影貼圖預設以鏡頭前方 30 m 的地面為中心，再移到蓋住可見的大物件（fitShadow）；中心對齊 texel 格線
    // （格線固定在世界座標，中心怎麼移，同一物件的陰影取樣都不變，移動時陰影邊緣不閃）
    camera.getWorldDirection(fwd);
    fwd.y = 0;
    fwd.normalize();
    center.copy(camera.position).addScaledVector(fwd, 30).setY(0);
    // 三個分量要在覆寫 center 之前全部讀出：先 copy(lx) 再讀 center.dot(ly) 會得到 0，陰影相機被丟到 ~2.8 km 外
    const [fx, fy] = fitShadow(center.dot(lx), center.dot(ly)), c = center.dot(lz);
    center.copy(lx).multiplyScalar(snapT(fx)).addScaledVector(ly, snapT(fy)).addScaledVector(lz, c);
    sun.target.position.copy(center);
    sun.position.copy(center).addScaledVector(sunDir, 400);
    cavalry.update(camera, tNow, army.U.uStart.value, army.U.uStop.value, cinematic, army.U.uPixAng.value);
    clock.update(tNow, army.U.uStart.value, army.U.uStop.value);
    sky.update(camera);
    smoke.update();
    updateLights(tNow, cinematic);
    if (cinematic) updateDof(tNow); else if (dof) dof.enabled = false;
  }
  function update(frame, cinematic, dt) {
    if (cinematic && MB > 1) {
      // 運動模糊：MB 個子幀，在快門窗（長 SHUTTER 幀）內等距（子幀 k 在窗的 (k + 0.5) / MB 處）。快門窗整個留在
      // 這一幀所屬的鏡頭內：窗心是幀時間，但不早於鏡頭開始後半個快門、不晚於鏡頭結束前半個快門（剪輯點首幀的窗往後移，
      // 不會混進上一個鏡頭；第 1 幀不會有負的時間）。子幀畫完後由 setPost 把狀態設回幀時間本身（曝光、鏡頭、景深對焦、
      // 標籤與 HUD 都用它）；景深的深度取最後一個子幀
      const t = (frame - 1) / FPS, s = shots.shotAt(t), half = SHUTTER / 2 / FPS;
      const tm = Math.min(Math.max(t, s.t0 + half), s.t1 - half - 1e-6);
      renderAccum(MB, (k) => prepare(1 + (tm + ((k + 0.5) / MB - 0.5) * 2 * half) * FPS, true, dt), () => prepare(frame, true, dt));
    } else {
      prepare(frame, cinematic, dt);
      composer.render();
    }
    if (panel) panel.refresh(cinematic, settledSum(), live, lastOrder);
    // tNow 是幀時間本身（運動模糊時 setPost 已還原）：標籤的淡入淡出與後製、鏡頭同一時刻
    const labelFade = cinematic ? (params.has('labels') ? 1 : shots.labelsAt(tNow)) : (labelsOn ? 1 : 0);   // 淡入淡出（shots.js）
    labels.setVisible(labelFade > 0, labelFade);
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
      // 啟動當幀（uTime = uStart）已算運算中；鎖死（顯示陣列閃紅）期間優先顯示（review hc-cinematic Finding 5）
      const alarmOn = army.U.uAlarm.value <= tNow;
      const arrayOn = army.U.uStart.value <= tNow && army.U.uStop.value > tNow;
      const era = alarmOn ? '系統鎖死' : arrayOn ? '全陣運算中' : o && sum === null ? '加法器運算中' : o ? '加法器運算完成' : '大軍待命';
      return { era, clock: `t = ${tNow.toFixed(1)} s ・ 傳令反應 τ = ${sim.tau} s ・ ${calc}` };
    },
    // 給 scripts/bench_hc.mjs 與 scripts/test_hc_interact.mjs
    debug: { scene, renderer, camera, THREE, composer, army, EXPOSURE, sun, rim, fill, rimHaze, drumLights, glows, dof, bloom, lens, MB, sunDir, look, dust: dustUniforms, shots, figTex, groundDetail, layout, grid, player, pickSoldier, clickSoldier, cavalry, clock, labels, SHADOW_U,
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
