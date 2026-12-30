// 三體遊戲・亂紀元：站在三體星地表看三顆太陽（電影鏡頭依 Blender 匯出的分鏡播放，可切自由視角）。
// 場景與材質來源：blender/scenes/chaotic_era/build.py → export_web.py（public/scenes/chaotic_era/）
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { Timeline, loadBin, newState, hudText } from './timeline.js';
import { Sky, sunHaze, atmoDensity } from '../../engine/sky.js';
import { shared, texturesLoaded } from '../../engine/shaderlib.js';
import { temp, dust, contact, groundMaterial, terrainMaps, MAPS_BYTES, stoneMaterial, rockMaterial,
  cableMaterial, portalVoidMaterial, bronzeMaterial, lakeMaterial, woodMaterial, dryFiberMaterial } from './materials.js';
import { createNovelFx } from './novel_fx.js';
import { createSpace } from './space.js';
import { AutoAim } from './live.js';
import { createSandbox } from './sandbox.js';
import { makeComposer } from '../../engine/post.js';
import { Player } from '../../engine/player.js';
import { chunkTerrain, chunkInstances } from '../../engine/chunks.js';

const DIR = 'scenes/chaotic_era/';
const EXPOSURE_BIAS = -0.35;

// 岩塊落地陰影：從正上方把原點附近的岩塊畫成遮罩、模糊兩個尺度，地面材質據此壓暗岩塊邊緣（啟動時烘一次）。
// 鏡頭都在原點 ~6 m 內，涵蓋 ±64 m（12.5 cm / texel）即可；自由視角走出範圍時沒有這層陰影
function bakeContact(renderer, scene) {
  const N = 1024, R = contact.half.value;
  const cam = new THREE.OrthographicCamera(-R, R, R, -R, 0, 400);
  cam.position.set(0, 200, 0);
  cam.up.set(0, 0, -1);
  cam.lookAt(0, 0, 0);
  const mk = () => new THREE.WebGLRenderTarget(N, N, { type: THREE.HalfFloatType });
  const a = mk(), b = mk(), hidden = [];
  scene.traverse((o) => { if ((o.isMesh || o.isLight) && !o.isInstancedMesh && o.visible) { o.visible = false; hidden.push(o); } });
  const env = scene.environment;
  scene.overrideMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
  scene.environment = null;
  renderer.setRenderTarget(a);
  renderer.clear();
  renderer.render(scene, cam);
  scene.overrideMaterial.dispose();
  scene.overrideMaterial = null;
  scene.environment = env;
  for (const o of hidden) o.visible = true;
  // 上方相機的 up = −Z：貼圖 v 對應 −z，取樣時翻回來，讓 (u, v) = (x, z)
  const q = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { t: { value: a.texture } }, vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D t; varying vec2 vUv; void main() { vec2 uv = vec2(vUv.x, 1.0 - vUv.y); float n = 0.0, w = 0.0;
      for (int i = 0; i < 64; i++) { float r = sqrt((float(i) + 0.5) / 64.0), an = float(i) * 2.39996; vec2 d = vec2(cos(an), sin(an)) * r;
        n += texture2D(t, uv + d * 3.0 / ${N}.0).r * 0.6 + texture2D(t, uv + d * 9.0 / ${N}.0).r * 0.4; w += 1.0; }
      gl_FragColor = vec4(vec3(min(n / w * 1.3, 1.0)), 1.0); }`, toneMapped: false,
  }));
  renderer.setRenderTarget(b);
  q.render(renderer);
  renderer.setRenderTarget(null);
  q.material.dispose();
  q.dispose();
  a.dispose();
  contact.map.value = b.texture;
}

export default async function setup({ record: RECORD, params, W, H, canvas, renderer, scene, camera, say }) {
  say('載入時間軸與天空…');
  const tl = await Timeline.load(DIR + 'timeline.json');
  const sky = await Sky.create(tl.meta);
  sky.addTo(scene);
  shared.hazeLength.value = tl.meta.haze_length;

  // 陰影：只讓當下最亮的太陽投影（CSM 4 層，涵蓋 2.5 km 內）。
  // 依 EEVEE 版剖析：另兩顆照度常只有主星的 1%，三顆都投影與只投影最亮者的 PSNR 差 0.1 dB
  const csm = new CSM({ maxFar: 2500, cascades: 4, mode: 'practical', parent: scene, shadowMapSize: 2048,
    lightDirection: new THREE.Vector3(0, -1, 0), camera, lightFar: 4000, lightMargin: 400, lightIntensity: 0,
    shadowBias: -0.0002 });
  csm.fade = true;   // 層與層之間漸變（已排除：陰影消失與 fade 無關）
  for (const l of csm.lights) l.shadow.normalBias = 0.3;
  const sunLights = tl.meta.sun_colors.map((c) => {
    const l = new THREE.DirectionalLight(new THREE.Color(...c), 0);
    scene.add(l, l.target);
    return l;
  });
  // 夜間補光（類似月光的藝術化處理）：夜裡只有均勻的氣輝環境光，物體會變成扁平剪影；給一道冷色、無陰影的斜向光做出明暗面
  const nightLight = new THREE.DirectionalLight(new THREE.Color(0.62, 0.72, 1.0), 0);
  nightLight.position.set(Math.cos(0.6), Math.tan(0.6), Math.sin(0.6));   // 仰角 ~31°，固定方位
  scene.add(nightLight, nightLight.target);
  const aniso = renderer.capabilities.getMaxAnisotropy();

  say('載入場景…');
  const gltf = new GLTFLoader();
  const [sceneGlb, rockGlb, rockBuf, mapBuf, space] = await Promise.all([
    gltf.loadAsync(DIR + 'scene.glb'), gltf.loadAsync(DIR + 'rocks.glb'), 
    loadBin(DIR + 'rocks.bin', 64 * tl.meta.rock_counts.reduce((a, b) => a + b, 0)),   // 每顆一個 4×4 float32
    loadBin(DIR + 'terrain_maps.bin', MAPS_BYTES),
    createSpace({ dir: DIR, tl, renderer, canvas, W, H }).catch((e) => { say(e.message); throw e; }),
  ]);
  const mats = {
    ground: groundMaterial(csm, aniso, terrainMaps(mapBuf, Math.min(8, aniso)), tl.meta.terrain_maps),
    pyramid: stoneMaterial(csm, aniso, 'sandstone_blocks_05', 3.0, [1.0, 0.85, 0.7]),
    dryhouse: stoneMaterial(csm, aniso, 'sandstone_blocks_05', 2.5, [0.88, 0.78, 0.66]),
    tower: stoneMaterial(csm, aniso, 'sandstone_blocks_05', 2.0, [0.72, 0.7, 0.72]),
    bob: stoneMaterial(csm, aniso, 'rock_face', 2.38, [0.7, 0.66, 0.66], 1.5, false),
    cable: cableMaterial(csm),
    portal: portalVoidMaterial(csm),
    bronze: bronzeMaterial(csm),
    lake: lakeMaterial(csm),
    wood: woodMaterial(csm),
    fiber: dryFiberMaterial(csm),
    rock: rockMaterial(csm, aniso),
  };
  const groundMeshes = [], obstacleMeshes = [], pivots = [];
  let terrain = null;
  const casters = [];   // 依與相機距離決定是否投影（見 updateCasters）
  sceneGlb.scene.traverse((o) => { if (o.isMesh && o.name.startsWith('Ground')) terrain = o; });
  // 地形切成 24 方位 × 6 環的區塊（見 chunks.js）；分塊在世界座標，地形物件本身無變換
  for (const g of chunkTerrain(terrain.geometry)) {
    const c = new THREE.Mesh(g, mats.ground);
    c.name = 'GroundChunk';
    // 由近到遠畫：區塊的物件位置都是原點，three.js 無從依距離排序；丘陵後面的像素才能在著色前被剔除。鏡頭都在原點附近
    c.renderOrder = -1 + Math.min(g.boundingSphere.center.length() / 2e4, 0.99);
    terrain.parent.add(c);
    casters.push({ obj: c, center: g.boundingSphere.center, radius: g.boundingSphere.radius, range: 500 });
  }
  terrain.removeFromParent();
  terrain.geometry.dispose();
  sceneGlb.scene.traverse((o) => {
    if (o.name.startsWith('Pivot')) pivots.push(o);
    if (!o.isMesh) return;
    const n = o.name;
    o.material = n.startsWith('Ground') ? mats.ground
      : n === 'PyramidPortalVoid' || n.startsWith('DryhousePortal') ? mats.portal
      : n.startsWith('Pyramid') ? mats.pyramid
      : n.startsWith('Dryhouse') ? mats.dryhouse
      : n.startsWith('Bronze') ? mats.bronze
      : n === 'Lake' ? mats.lake
      : n.startsWith('DeadTree') ? mats.wood
      : n.startsWith('Dehydrated') ? mats.fiber
      : n.startsWith('Rope') ? mats.cable
      : n.startsWith('Bob') ? mats.bob : mats.tower;
    o.castShadow = n !== 'Lake';
    o.receiveShadow = true;
    o.geometry.computeBoundsTree({ maxDepth: 64 });
    groundMeshes.push(o);
    if (!n.startsWith('Ground') && n !== 'Lake' && !n.startsWith('Dehydrated')) obstacleMeshes.push(o);
  });
  pivots.sort((a, b) => a.name.localeCompare(b.name));
  scene.add(sceneGlb.scene);
  const novelFx = createNovelFx(tl.meta, scene);

  const rockMats = new Float32Array(rockBuf);
  let off = 0;
  tl.meta.rock_counts.forEach((count, k) => {
    const src = rockGlb.scene.getObjectByName(`Rock${k}`);
    const geo = src.geometry;
    geo.computeBoundsTree();
    for (const im of chunkInstances(geo, mats.rock, rockMats, off, count)) {
      im.castShadow = im.receiveShadow = true;
      casters.push({ obj: im, center: im.boundingSphere.center, radius: im.boundingSphere.radius, range: 250 });
      scene.add(im);
      groundMeshes.push(im);
      obstacleMeshes.push(im);
    }
    off += 16 * count;
  });

  bakeContact(renderer, scene);
  const pr = renderer.getPixelRatio();
  const { composer, lens, bloom, dof, renderAccum } = makeComposer(renderer, scene, camera, W * pr, H * pr, { dof: RECORD });
  // 色調：對比近似 AgX Medium High Contrast（與人列計算機相同的做法）；色散減半；bloom 加寬成柔和的光暈
  lens.uniforms.uContrast.value = 1.14;
  lens.uniforms.uDispersion.value = 0.003;
  lens.uniforms.uVignette.value = 0.38;
  lens.uniforms.uGrain.value = 0.05;
  bloom.strength = 0.22;
  bloom.radius = 0.8;
  const MB = RECORD ? Math.max(1, Math.round(+(params.get('mb') || 1))) : 1;   // 運動模糊子幀數（錄影，shoot.mjs --mb）
  const SHUTTER = 0.5;   // 快門 180°（幀）
  lens.uniforms.uAspect.value = W / H;
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = null;
  const player = new Player(camera, canvas, groundMeshes, obstacleMeshes);

  // ---------------------------------------------------------------- 每幀更新
  const state = newState();
  let shadowSun = 0;
  let lastLens = -1;
  let envCounter = 0;
  // 互動模式每 3 幀更新一次環境光（剖析：每幀 PMREM 在 1080p 約 11 ms；天空在 3 幀內變化很小）
  // nightEV / nightFill：真正暗夜時的額外曝光與補光（使用者：夜晚太黑。v4 的自動曝光在暗夜被 +3 EV 上限卡住）
  const opts = { envEvery: 3, nightEV: 1.9, nightFill: 0.06, dust: 1, haze: 1, heat: 1, dof: true,
    ice: 1, thin: 1, ember: 1, sunAtmo: 1, dual: 1, flyHalo: 1, snow: 1, fires: 1, steam: 1 };
  const fwd = new THREE.Vector3();
  const hfovToV = (lens) => {
    const h = 2 * Math.atan(tl.meta.sensor_width_mm / 2 / lens);   // Blender sensor fit AUTO：橫向
    return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(h / 2) / camera.aspect));
  };

  // 陰影投射者依距離篩選：剖析時陰影貼圖每幀畫 1,730 萬三角形（主畫面只有 240 萬），因為低角度太陽的
  // 陰影相機沿光線方向延伸數公里，幾乎涵蓋全部地形與岩塊。遠處岩塊在畫面上只有幾個像素、陰影小於一個 texel。
  function updateCasters() {
    for (const c of casters) c.obj.castShadow = c.center.distanceTo(camera.position) - c.radius < c.range;
  }

  // 近地沙塵與大氣密度：恆紀元是薄塵；酷熱時熱風揚沙變濃、偏橘；深度冰封時大氣凝結塌縮，沙塵與空氣透視同步衰減；
  // 雙色暮光開啟時，地平線沙塵色溫會隨照亮低空的恆星本色微微冷暖偏移（例如藍星升落時偏冷青）
  const dustLook = { sigma: 0, height: 80, mix: 0, tint: new THREE.Vector3(), haze: 1,
    thin: 1, ice: 1, flyHalo: 1, ember: 1, sunAtmo: 1, dual: 1 };
  const WARM = new THREE.Vector3(1.22, 0.97, 0.72), HOT = new THREE.Vector3(1.45, 0.9, 0.55), ICE = new THREE.Vector3(0.9, 1.0, 1.15);
  const sunCols = sky.domeMat.uniforms.uSunCol.value;   // 與天空共用：推演沙盒換色（setSunColors）時一起變
  const netCol = new THREE.Vector3();
  function updateDust(frame) {
    const cold = THREE.MathUtils.clamp((-0.3 - state.temp) / 0.9, 0, 1), hot = THREE.MathUtils.clamp((state.temp - 0.1) / 0.5, 0, 1);
    const rho = 1 - opts.thin * (1 - atmoDensity(state.temp));
    // 巨日直射時熱對流更強，能見度再降低；與天空用同一個仰角過渡。溫度取 -1：酷熱揚塵已由 hot 計入
    const lift = opts.haze * Math.max(...[0, 1, 2].map((i) => sunHaze(state, i, -1)));
    dustLook.haze = opts.haze;
    dustLook.thin = opts.thin;
    dustLook.ice = opts.ice;
    dustLook.flyHalo = opts.flyHalo;
    dustLook.ember = opts.ember;
    dustLook.sunAtmo = opts.sunAtmo;
    dustLook.dual = opts.dual;
    // 大氣凝結變薄時，遠景空氣透視距離拉長、近地沙塵同步稀薄（遠山與金字塔輪廓更銳利）
    shared.hazeLength.value = tl.meta.haze_length / rho;
    dustLook.sigma = opts.dust * (1 + 0.6 * hot + 0.6 * lift - 0.45 * cold) * rho / 2200;
    dustLook.mix = 0.6 * (1 - 0.5 * state.night);
    dustLook.tint.copy(WARM).lerp(HOT, hot).lerp(ICE, cold);
    if (opts.dual > 0.001) {
      netCol.set(0, 0, 0);
      let wSum = 0;
      for (let i = 0; i < 3; i++) {
        const w = Math.min(state.flux[i], 4) * THREE.MathUtils.smoothstep(state.sunDir[i].y, -0.15, 0.35);
        netCol.addScaledVector(sunCols[i], w);
        wSum += w;
      }
      if (wSum > 0.02) {
        netCol.multiplyScalar(1 / wSum);
        const y = 0.2126 * netCol.x + 0.7152 * netCol.y + 0.0722 * netCol.z;
        if (y > 0.05) {
          netCol.multiplyScalar(1 / y);
          dustLook.tint.lerp(netCol, 0.42 * opts.dual * (1 - hot * 0.7));
        }
      }
    }
    dust.value.set(dustLook.sigma, dustLook.height, frame / tl.meta.fps * 0.15, 0);   // z：塵霧濃淡隨時間緩慢流動
    return hot;
  }
  // 景深（錄影）：只柔化鏡頭前 3 m 內的地面，3 m 外（岩塊、巨擺、金字塔）保持清楚；模糊範圍再大就像微縮模型。
  // 14 mm 廣角在 f/1.4 下模糊圈不到 1 px（實測看不見），藝術化取 FSTOP = 0.6，1080p 在 1.5 m 處約 3 px
  const FSTOP = 0.6;
  function updateDof() {
    if (!dof) return;
    dof.enabled = opts.dof;
    const film = tl.meta.sensor_width_mm / 1000 / camera.aspect, f = film / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const u = dof.uniforms;
    u.uFocus.value = 3;
    u.uNearOnly.value = 1;
    u.uK.value = (f / FSTOP) * f / 2 / film * H * pr;
    u.uMaxR.value = 6 * H * pr / 1080;   // 取樣半徑貼近實際模糊圈：預設 16 px 時最內圈樣本在 2 px 外，小模糊圈完全取不到
    u.uMinC.value = 0.6;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
  }

  // 太空視角（space.js）與地面視角共用 frame；?view=space 為起始視角（錄影也適用），預設地面
  const sandbox = RECORD ? null : createSandbox({ space, tl });
  let view = 'ground', stale = false;
  const setView = (v) => {
    view = v;
    space.setActive(v === 'space');
    stale = v === 'ground';   // 太空視角期間時間可能已改變：回地面的第一幀就重算環境光
  };
  setView(params.get('view') === 'space' ? 'space' : 'ground');

  // 地面改由推演沙盒供應天象；離開時顏色、陰影太陽、環境光都回到進入前，資料播放的畫面不受影響
  const aim = new AutoAim();
  let live = false, liveStars = null, savedShadow = 0;
  function syncLive() {
    const on = !!sandbox?.active;
    if (on && !live) savedShadow = shadowSun;
    if (!on && live) shadowSun = savedShadow;
    const stars = on ? sandbox.stars : null;
    if (stars !== liveStars) {   // 每次套用輸入都是新的一組
      sky.setSunColors(stars?.color);
      sunLights.forEach((l, i) => l.color.set(...(stars?.color ?? tl.meta.sun_colors)[i]));
      if (on) aim.yaw = null;   // 重新對準，不從舊方向轉過去
    }
    if (stars !== liveStars || on !== live) stale = true;
    live = on; liveStars = stars;
  }

  function update(frame, cinematic, dt = 0) {
    if (view === 'space') { space.update(frame, dt); return; }
    syncLive();
    if (live) {
      sandbox.update(dt);
      sandbox.ground(state);
      aim.update(sandbox.live, sandbox.mode === 'run' ? dt : 0, stale);
      frame += sandbox.clock * tl.meta.fps;   // 時間軸凍結；巨擺、塵霧、熱浪跟著推演的時鐘動
    }
    if (cinematic && MB > 1) {
      // 快門窗整個留在所屬鏡頭內，切鏡不混入上一鏡；環境光每幀只算一次（子幀間天空變化極小）
      const [s0, s1] = tl.shotAt(frame), h = SHUTTER / 2;
      const c = Math.min(Math.max(frame, s0 + h), s1 - h);
      prepare(c, true, true);
      renderAccum(MB, (k) => prepare(c + ((k + 0.5) / MB - 0.5) * SHUTTER, true, false, frame), () => prepare(frame, true, false));
    } else {
      prepare(frame, cinematic, envCounter++ % (RECORD ? 1 : opts.envEvery) === 0 || !envRT || stale);
      stale = false;
      composer.render();
    }
  }

  // camFrame：鏡頭取自哪一幀。運動模糊的子幀都用同一個鏡頭，只有太陽、星空、巨擺等真正在動的東西會糊；
  // 鏡頭跟拍巨日時俯仰每幀超過 1°，連鏡頭一起糊會讓整片岩塊與地面失焦（f914）
  const camState = newState(), aimEuler = new THREE.Euler(), LIVE_LENS = 14;   // 與全片相同的焦距 [mm]
  function setLens(mm) {
    if (mm === lastLens) return;
    camera.fov = hfovToV(mm);
    camera.updateProjectionMatrix();
    csm.updateFrustums();
    lastLens = mm;
  }
  function prepare(frame, cinematic, envNow, camFrame = frame) {
    if (!live) tl.state(frame, state);   // 推演時 state 已由 update 填好
    if (cinematic && live) {
      camera.position.set(0, 1.6, 0);   // 影片的機位都在原點 4 m 內，近景淨空
      camera.quaternion.setFromEuler(aimEuler.set(aim.pitch, -aim.yaw, 0, 'YXZ'));
      setLens(LIVE_LENS);
    } else if (cinematic) {
      tl.state(camFrame, camState);
      camera.position.copy(camState.camPos);
      camera.quaternion.copy(camState.camQuat);
      setLens(state.lens);
    } else if (lastLens !== 0) {
      camera.fov = 70;
      camera.updateProjectionMatrix();
      csm.updateFrustums();
      lastLens = 0;
    }
    camera.updateMatrixWorld();
    updateCasters();
    temp.value = state.temp;
    sky.update(state, camera);
    const dark = state.dark;   // 暗夜程度，見 timeline.js 的 darkness
    // 曝光提高時星星亮度等比例壓回，維持點狀（否則 bloom 會把星星暈成大光斑）
    sky.domeMat.uniforms.uStars.value *= Math.pow(2, -opts.nightEV * dark);
    nightLight.intensity = opts.nightFill * dark;
    // 陰影太陽：照度最大者；切換需超過 20% 才換，避免兩顆相近時閃爍
    let best = 0;
    for (let i = 1; i < 3; i++) if (state.energy[i] > state.energy[best]) best = i;
    if (state.energy[best] > 1.2 * state.energy[shadowSun]) shadowSun = best;
    for (let i = 0; i < 3; i++) {
      const l = sunLights[i];
      l.intensity = i === shadowSun ? 0 : state.energy[i];
      l.position.copy(camera.position).addScaledVector(state.sunDir[i], 1000);
      l.target.position.copy(camera.position);
    }
    csm.lightDirection.copy(state.sunDir[shadowSun]).negate();
    // 巨日視直徑大 → 半影寬。r188 的 PCF（Vogel disk 5 點）半徑過大時陰影整個消失（實測 radius 原值無陰影、
    // radius 1 正常），故上限 3 texel
    const softness = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(state.ang[shadowSun]) * 0.3, 1, 3);
    for (const l of csm.lights) {
      l.color.copy(sunLights[shadowSun].color);
      l.intensity = state.energy[shadowSun];
      l.shadow.radius = softness;
    }
    csm.update();
    // EXPOSURE_BIAS：與 v4 同幀比對，網頁版平均亮度高 10~25%（three.js AgX 與 Blender 的差異）
    renderer.toneMappingExposure = Math.pow(2, state.ev + EXPOSURE_BIAS + opts.nightEV * dark);
    bloom.threshold = 2.2 / renderer.toneMappingExposure;
    const hot = updateDust(frame), time = frame / tl.meta.fps;
    sky.setLook(state, camera, renderer.toneMappingExposure, time, dustLook);
    // 熱浪：地平線的螢幕高度（鏡頭前方水平方向的投影）；帶狀，仰角大時移出畫面
    const L = lens.uniforms;
    camera.getWorldDirection(fwd).setY(0).normalize();
    L.uHorizon.value = fwd.multiplyScalar(1000).add(camera.position).project(camera).y * 0.5 + 0.5;
    L.uHeat.value = opts.heat * 0.0011 * hot;
    L.uTime.value = time;
    // 暗處人眼辨色變弱：夜晚降飽和度
    L.uSaturation.value = 1.15 - 0.25 * dark;
    updateDof();
    // 環境光與空氣透視：天空 cube map → PMREM（opts.envEvery 幀更新一次；錄影固定每幀）
    if (envNow) {
      shared.skyCube.value = sky.renderCube(renderer);
      envRT = pmrem.fromCubemap(shared.skyCube.value, envRT);   // 重用同一個 render target，不每幀配置
      scene.environment = envRT.texture;
    }
    // 巨擺：與 build_pendulums 相同公式（frame 為 Blender 幀號）；原著所有巨擺同步擺動（phase_step = 0）
    const pd = tl.meta.pendulum;
    pivots.forEach((p, i) => {
      p.rotation.x = THREE.MathUtils.degToRad(pd.amp_deg)
        * Math.sin(2 * Math.PI * frame / (pd.period_s * tl.meta.fps) + i * pd.phase_step);
    });
    // 原著動態細節：三階段極寒降雪、恆紀元篝火與洞門火炬、湖泊蒸發水蒸氣雲
    novelFx.update(state, camera, time, renderer.toneMappingExposure, shared.hazeLength.value, H * pr, opts);
  }

  say('編譯著色器…');
  await texturesLoaded();

  const hudState = newState();
  return {
    title: '三體遊戲・亂紀元', frames: tl.F, fps: tl.meta.fps, update, player, composer,
    onResize: () => { csm.updateFrustums(); space.resize(innerWidth, innerHeight); },
    hud: (frame) => { if (sandbox?.active) return sandbox.hud(view === 'ground'); const h = hudText(tl, frame, hudState); return view === 'space' ? space.hud(frame, h) : h; },
    view: { get: () => view, set: setView },
    hold: () => !!sandbox?.active,
    autoCamera: () => (sandbox?.active ? '對準太陽 (C)' : '電影鏡頭 (C)'),
    onShell: () => { space.bindUI(); sandbox.bindUI(); },
    // 給 scripts/bench.mjs 做 A/B 剖析用
    debug: { scene, csm, sunLights, renderer, camera, THREE, opts, composer, sky, lens, bloom, dof, dust, contact, temp, MB, SHUTTER, space, sandbox, setView, state, novelFx },
  };
}
