// 三體・亂紀元：地面視角互動版。
// 場景與材質來源：blender/build_pov.py → export_web.py / export_sky_lut.py（web/public/）。
// 網址參數：?record（錄影模式：不跑動畫迴圈，由 window.trisolaris.renderFrame 逐幀驅動）
//          &w=1920&h=1080（錄影解析度）  ?frame=915（起始幀）
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { Timeline, newState } from './timeline.js';
import { Sky } from './sky.js';
import { shared, groundMaterial, stoneMaterial, rockMaterial, cableMaterial, texturesLoaded } from './materials.js';
import { makeComposer } from './post.js';
import { Player } from './player.js';
import { chunkTerrain, chunkInstances } from './chunks.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const params = new URLSearchParams(location.search);
const RECORD = params.has('record');
const EXPOSURE_BIAS = -0.35;
const W = RECORD ? +(params.get('w') || 1920) : innerWidth;
const H = RECORD ? +(params.get('h') || 1080) : innerHeight;

const canvas = document.querySelector('#view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: RECORD,
  powerPreference: 'high-performance' });
renderer.setPixelRatio(RECORD ? 1 : Math.min(devicePixelRatio, 1.5));
renderer.setSize(W, H, !RECORD);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 30000);
const status = document.querySelector('#loading');
const say = (s) => { if (status) status.textContent = s; };

say('載入時間軸與天空…');
const tl = await Timeline.load();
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
const [sceneGlb, rockGlb, rockBuf] = await Promise.all([
  gltf.loadAsync('scene.glb'), gltf.loadAsync('rocks.glb'), fetch('rocks.bin').then((r) => r.arrayBuffer()),
]);
const mats = {
  ground: groundMaterial(csm, aniso),
  pyramid: stoneMaterial(csm, aniso, 'sandstone_blocks_05', 3.0, [1.0, 0.85, 0.7]),
  tower: stoneMaterial(csm, aniso, 'sandstone_blocks_05', 2.0, [0.72, 0.7, 0.72]),
  bob: stoneMaterial(csm, aniso, 'rock_face', 2.38, [0.7, 0.66, 0.66], 1.5, false),
  cable: cableMaterial(csm),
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
  terrain.parent.add(c);
  casters.push({ obj: c, center: g.boundingSphere.center, radius: g.boundingSphere.radius, range: 500 });
}
terrain.removeFromParent();
terrain.geometry.dispose();
sceneGlb.scene.traverse((o) => {
  if (o.name.startsWith('Pivot')) pivots.push(o);
  if (!o.isMesh) return;
  const n = o.name;
  o.material = n.startsWith('Ground') ? mats.ground : n.startsWith('Pyramid') ? mats.pyramid
    : n.startsWith('Rope') ? mats.cable : n.startsWith('Bob') ? mats.bob : mats.tower;
  o.castShadow = o.receiveShadow = true;
  o.geometry.computeBoundsTree({ maxDepth: 64 });
  groundMeshes.push(o);
  if (!n.startsWith('Ground')) obstacleMeshes.push(o);
});
pivots.sort((a, b) => a.name.localeCompare(b.name));
scene.add(sceneGlb.scene);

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

const { composer, lens, bloom } = makeComposer(renderer, scene, camera, W * renderer.getPixelRatio(), H * renderer.getPixelRatio());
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
const opts = { envEvery: 3, nightEV: 1.5, nightFill: 0.02 };
const hfovToV = (lens) => {
  const h = 2 * Math.atan(tl.meta.sensor_width_mm / 2 / lens);   // Blender sensor fit AUTO：橫向
  return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(h / 2) / camera.aspect));
};

// 陰影投射者依距離篩選：剖析時陰影貼圖每幀畫 1,730 萬三角形（主畫面只有 240 萬），因為低角度太陽的
// 陰影相機沿光線方向延伸數公里，幾乎涵蓋全部地形與岩塊。遠處岩塊在畫面上只有幾個像素、陰影小於一個 texel。
function updateCasters() {
  for (const c of casters) c.obj.castShadow = c.center.distanceTo(camera.position) - c.radius < c.range;
}

function update(frame, cinematic) {
  tl.state(frame, state);
  if (cinematic) {
    camera.position.copy(state.camPos);
    camera.quaternion.copy(state.camQuat);
    if (state.lens !== lastLens) {
      camera.fov = hfovToV(state.lens);
      camera.updateProjectionMatrix();
      csm.updateFrustums();
      lastLens = state.lens;
    }
  } else if (lastLens !== 0) {
    camera.fov = 70;
    camera.updateProjectionMatrix();
    csm.updateFrustums();
    lastLens = 0;
  }
  camera.updateMatrixWorld();
  updateCasters();
  shared.temp.value = state.temp;
  sky.update(state, camera);
  // 暗夜程度：night 再乘上「剩餘太陽照度」的權重。只看 night 會把太陽還在地平線的黃昏（f1426：night 0.82、
  // 照度 0.22）也拉亮；改看自動曝光是否到上限則會在日落後曝光爬升的 ~20 幀內近乎全黑
  const sunSum = state.energy[0] + state.energy[1] + state.energy[2];
  const dark = state.night * THREE.MathUtils.clamp(1 - sunSum / 0.3, 0, 1);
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
  // 環境光與空氣透視：天空 cube map → PMREM（opts.envEvery 幀更新一次；錄影固定每幀）
  if (envCounter++ % (RECORD ? 1 : opts.envEvery) === 0 || !envRT) {
    shared.skyCube.value = sky.renderCube(renderer);
    envRT = pmrem.fromCubemap(shared.skyCube.value, envRT);   // 重用同一個 render target，不每幀配置
    scene.environment = envRT.texture;
  }
  // EXPOSURE_BIAS：與 v4 同幀比對，網頁版平均亮度高 10~25%（three.js AgX 與 Blender 的差異）
  renderer.toneMappingExposure = Math.pow(2, state.ev + EXPOSURE_BIAS + opts.nightEV * dark);
  bloom.threshold = 3.0 / renderer.toneMappingExposure;
  // 巨擺：與 build_pendulums 相同公式（frame 為 Blender 幀號）
  const pd = tl.meta.pendulum;
  pivots.forEach((p, i) => {
    p.rotation.x = THREE.MathUtils.degToRad(pd.amp_deg)
      * Math.sin(2 * Math.PI * frame / (pd.period_s * tl.meta.fps) + i * pd.phase_step);
  });
  composer.render();
}

say('編譯著色器…');
await texturesLoaded();
update(+(params.get('frame') || 1), true);
document.body.classList.add('ready');

// ---------------------------------------------------------------- 錄影 API
window.trisolaris = {
  frames: tl.F,
  // 給 scripts/bench.mjs 做 A/B 剖析用
  debug: { scene, csm, renderer, camera, THREE, opts, composer },
  renderFrame(f) {
    update(f, true);   // 錄影端的 toDataURL 會等 GPU 完成，這裡不必同步
    return true;
  },
};

if (!RECORD) {
  const ui = await import('./ui.js');
  ui.start({ tl, update, player, camera, renderer, composer, csm, initialFrame: +(params.get('frame') || 1) });
}
