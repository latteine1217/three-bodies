// 原生 WebGPU 三體星地表場景：
// 天空與四大氣光學、4 層 CSM 陰影（CSMShadowNode）＋按需更新支援、地形與原著地標、
// 散落岩塊實例與落地接觸陰影烘焙、原著動態細節、4× MSAA 後製與第一人稱玩家。
import * as THREE from 'three/webgpu';
import {
  Fn, Loop, int, float, vec2, vec3, vec4, sqrt, cos, sin, min, uv, texture,
} from 'three/tsl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CSMShadowNode } from 'three/examples/jsm/csm/CSMShadowNode.js';
import { loadBin } from './timeline.js';
import { parseHeights, buildTerrain, unpackMaps } from './terrain_mesh.js';
import { SkyGPU } from '../../engine/sky_gpu.js';
import { createEnvPrefilterGPU } from '../../engine/env_prefilter_gpu.js';
import { sunHaze, atmoDensity } from '../../engine/sky_math.js';
import { NIGHT_EV } from './live.js';
import { texturesLoaded } from '../../engine/shaderlib.js';
import {
  sharedGPU, tempGPU, dustGPU, contactGPU, terrainMapsGPU, createGroundFogNode,
  groundTexturesGPU, groundMaterialGPU, stoneMaterialGPU, rockMaterialGPU, cableMaterialGPU, portalVoidMaterialGPU,
  bronzeMaterialGPU, lakeMaterialGPU, woodMaterialGPU, dryFiberMaterialGPU,
} from './materials_gpu.js';
import { createNovelFxGPU } from './novel_fx_gpu.js';
import { createRockShadowsGPU } from './rock_shadow_gpu.js';
import { makePostGPU } from '../../engine/post_gpu.js';
import { Player } from '../../engine/player.js';
import { chunkTerrain } from '../../engine/chunks.js';

// scene.glb 的物件（blender/scenes/chaotic_era/build.py 命名）：材質（mats 的鍵；null 是群組，沒有網格）、名稱規則、應有的數量。
// 每一種都核對數量，少任何一個就拒絕載入；數量變多可以。新增種類或減少數量時要改這張表
const PARTS = [
  ['portal', /^PyramidPortalVoid$/, 1], ['portal', /^DryhousePortal\d+$/, 5],
  ['pyramid', /^PyramidTier\d+$/, 14], ['pyramid', /^PyramidBrazier\d+$/, 2],
  ...['Stair', 'PortalL', 'PortalR', 'PortalLintel', 'ObsWallN', 'ObsWallE', 'ObsWallW', 'ObsWallSL', 'ObsWallSR', 'ObsPedestal', 'ObsScopeBase']
    .map((n) => ['pyramid', new RegExp(`^Pyramid${n}$`), 1]),
  ['dryhouse', /^DryhouseBase\d+$/, 5], ['dryhouse', /^DryhouseMid\d+$/, 5], ['dryhouse', /^DryhouseRoof\d+$/, 5],
  ['dryhouse', /^DryhouseBut\d+_-?\d+_-?\d+$/, 30],
  ['bronze', /^BronzeRing\d+$/, 2], ['bronze', /^BronzeScope$/, 1], ['bronze', /^BronzeSphere$/, 1],
  ['lake', /^Lake$/, 1],
  ['wood', /^DeadTree\d+_t$/, 4], ['wood', /^DeadTree\d+_t_\d+$/, 12], ['wood', /^DeadTree\d+_t_\d+_\d+$/, 24],
  ['fiber', /^Dehydrated\d+$/, 8],
  ['cable', /^Rope\d+_c$/, 3], ['cable', /^Rope\d+_\d+$/, 18], ['cable', /^RopePull\d+_-?\d+$/, 6],
  ['bob', /^Bob\d+$/, 3],
  ['tower', /^Tower\d+-?\d+$/, 6], ['tower', /^Plinth\d+-?\d+$/, 6], ['tower', /^Capital\d+-?\d+$/, 6],
  ['tower', /^Beam\d+$/, 3], ['tower', /^Bollard\d+_-?\d+$/, 6],
  [null, /^Pyramid$/, 1], [null, /^Dryhouses$/, 1], [null, /^Dryhouse\d+$/, 5], [null, /^Pendulums$/, 1], [null, /^Pivot\d+$/, 3],
  [null, /^Props$/, 1], [null, /^DeadTree\d+$/, 4],
];

// 依規則表核對 glb 的物件；不認得的與數量不足的一次全部列出。訊息中的 # 代表編號
function checkNames(root, url, parts) {
  const unknown = [], count = parts.map(() => 0);
  root.traverse((o) => {
    if (o === root) return;
    const k = parts.findIndex(([mat, re]) => !!mat === !!o.isMesh && re.test(o.name));
    if (k < 0) unknown.push(o.name || '（未命名）');
    else count[k]++;
  });
  const missing = parts.flatMap(([, re, need], k) => {
    if (count[k] >= need) return [];
    const kind = re.source.slice(1, -1).replace(/(-\?)?\\d\+/g, '#');
    return need === 1 ? [kind] : [`${kind}（應有 ${need} 個，只有 ${count[k]} 個）`];
  });
  if (!unknown.length && !missing.length) return;
  const why = [unknown.length && `不認得的物件 ${unknown.join('、')}`, missing.length && `缺少物件 ${missing.join('、')}`].filter(Boolean).join('；');
  const hint = unknown.some((n) => n.startsWith('Ground')) ? '這是仍含地形的舊版，請重新匯出或複製，並重新整理頁面' : '請重新匯出或複製；場景的物件有增減時要改 ground_gpu.js 的 PARTS';
  throw new Error(`${url} 的內容不符：${why}。${hint}`);
}

export const partMaterial = (name) => PARTS.find(([mat, re]) => mat && re.test(name))?.[0];
export const checkScene = (root, url = 'scene.glb') => checkNames(root, url, PARTS);
export const checkRocks = (root, count, url = 'rocks.glb') => checkNames(root, url, Array.from({ length: count }, (_, k) => ['rock', new RegExp(`^Rock${k}$`), 1]));

export const EXPOSURE_BIAS = -0.35;
const FSTOP = 0.6;
const ROCK_RANGE = 250;   // 離相機這麼近（公尺）的岩石分塊才投影

async function fetchBytes(url, onBytes) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`載入失敗（HTTP ${r.status}）：${url}`);
  const total = Number(r.headers.get('content-length')) || 0;
  let raw;
  if (!onBytes || !r.body) {
    raw = await r.arrayBuffer();
    if (onBytes) onBytes(raw.byteLength, total || raw.byteLength);
  } else {
    const reader = r.body.getReader();
    const chunks = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      onBytes(loaded, total || loaded);
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
    raw = merged.buffer;
  }
  const head = new Uint8Array(raw, 0, Math.min(2, raw.byteLength));
  if (head.length < 2 || head[0] !== 0x1f || head[1] !== 0x8b) return raw;
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([raw]).stream().pipeThrough(ds);
  return new Response(stream).arrayBuffer();
}

async function fetchBin(url, bytes, onBytes) {
  if (!onBytes && !url.endsWith('.gz')) return loadBin(url, bytes);
  const buf = await fetchBytes(url, onBytes);
  if (buf.byteLength !== bytes) throw new Error(`${url} 大小不符：${buf.byteLength} ≠ ${bytes} 位元組，請重新匯出或複製`);
  return buf;
}

// 地表參數（blender 的 export_web.py 匯出；部署版另有 assets：壓縮後的檔名）
export async function loadGroundMetaGPU(dir) {
  const url = `${dir}ground_meta.json`, r = await fetch(url);
  const meta = r.ok ? await r.json().catch(() => null) : null;   // vite 對不存在的檔案回傳 index.html
  if (!meta?.rock_counts || !meta.terrain_maps?.half) throw new Error(`載入失敗：${url} 缺檔或內容不完整`);
  return meta;
}

// 為每個岩塊 chunk 補上 per-instance 的 instanceMatrix 四個欄向量（交錯在同一個緩衝）：落地點 aRock（亂數與落地高度由它算出）
// 與三個軸 aRockX／Y／Z（世界法線用，見 materials_gpu.js 的 axisNormal）。
// 頂點、索引與 BVH 由同款岩石的所有 chunk 共用，只有這些是各自的
function attachRockInstanceData(im, matrices, indices) {
  const src = im.geometry, g = new THREE.BufferGeometry();
  g.setIndex(src.index);
  for (const [name, attr] of Object.entries(src.attributes)) g.setAttribute(name, attr);
  g.boundsTree = src.boundsTree;
  const data = new Float32Array(indices.length * 16);
  indices.forEach((o, i) => data.set(matrices.subarray(o, o + 16), i * 16));
  const buf = new THREE.InstancedInterleavedBuffer(data, 16);
  ['aRockX', 'aRockY', 'aRockZ', 'aRock'].forEach((name, k) => g.setAttribute(name, new THREE.InterleavedBufferAttribute(buf, 3, k * 4)));
  im.geometry = g;
}

function chunkRockInstancesGPU(geo, material, matrices, offset, count, cell = 150) {
  const groups = new Map();
  const m = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const o = offset + 16 * i;
    const key = `${Math.floor(matrices[o + 12] / cell)},${Math.floor(matrices[o + 14] / cell)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  const meshes = [];
  for (const list of groups.values()) {
    const im = new THREE.InstancedMesh(geo, material, list.length);
    list.forEach((o, i) => im.setMatrixAt(i, m.fromArray(matrices, o)));
    attachRockInstanceData(im, matrices, list);
    im.computeBoundingSphere();
    im.userData.rocks = list.map((o) => o / 16);   // 這個分塊的岩石在 rocks.bin 中的編號
    meshes.push(im);
  }
  return meshes;
}

// 岩塊落地接觸陰影烘焙（WebGPU RenderTarget + QuadMesh 64 點黃金角模糊）
function bakeContactGPU(renderer, rockMeshes) {
  const N = 1024;
  const R = contactGPU.half.value;
  const cam = new THREE.OrthographicCamera(-R, R, R, -R, 0, 400);
  cam.position.set(0, 200, 0);
  cam.up.set(0, 0, -1);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();

  const a = new THREE.RenderTarget(N, N, { type: THREE.HalfFloatType });
  const b = new THREE.RenderTarget(N, N, { type: THREE.HalfFloatType });
  b.texture.generateMipmaps = false;

  // 在獨立暫時場景繪製岩塊白遮罩，避免改動主場景可見狀態或霧效
  const bakeScene = new THREE.Scene();
  const whiteMat = new THREE.MeshBasicNodeMaterial({ color: 0xffffff, fog: false });
  const proxies = [];
  for (const im of rockMeshes) {
    // 只畫與烘焙框相交的岩塊 chunk
    if (Math.abs(im.boundingSphere.center.x) - im.boundingSphere.radius > R
      || Math.abs(im.boundingSphere.center.z) - im.boundingSphere.radius > R) continue;
    const p = new THREE.InstancedMesh(im.geometry, whiteMat, im.count);
    p.instanceMatrix = im.instanceMatrix;
    p.frustumCulled = false;
    bakeScene.add(p);
    proxies.push(p);
  }

  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevClearCol = new THREE.Color();
  renderer.getClearColor(prevClearCol);
  const prevClearAlpha = renderer.getClearAlpha();
  const prevShadow = renderer.shadowMap.enabled;

  renderer.shadowMap.enabled = false;
  renderer.autoClear = true;
  renderer.setClearColor(0x000000, 1);
  renderer.setRenderTarget(a);
  renderer.render(bakeScene, cam);

  const blurMat = new THREE.NodeMaterial();
  blurMat.fragmentNode = Fn(() => {
    const baseUv = uv();
    const n = float(0.0).toVar();
    Loop({ start: int(0), end: int(64), type: 'int', condition: '<' }, ({ i }) => {
      const fi = float(i);
      const r = sqrt(fi.add(0.5).div(64.0));
      const an = fi.mul(2.39996);
      const d = vec2(cos(an), sin(an)).mul(r);
      n.addAssign(texture(a.texture, baseUv.add(d.mul(3.0 / N))).r.mul(0.6)
        .add(texture(a.texture, baseUv.add(d.mul(9.0 / N))).r.mul(0.4)));
    });
    return vec4(vec3(min(n.div(64.0).mul(1.3), 1.0)), 1.0);
  })();
  const quad = new THREE.QuadMesh(blurMat);
  renderer.setRenderTarget(b);
  quad.render(renderer);

  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClearCol, prevClearAlpha);
  renderer.autoClear = prevAutoClear;
  renderer.shadowMap.enabled = prevShadow;

  blurMat.dispose();
  quad.geometry.dispose();
  whiteMat.dispose();
  a.dispose();
  contactGPU.map.value = b.texture;
  return b;
}

export async function createGroundWorldGPU({
  dir, meta, record = false, params = new URLSearchParams(), W, H, canvas, renderer, scene, camera,
  onProgress = null,
}) {
  const report = (ratio, label) => onProgress?.(ratio, label);
  report(0.05, '載入天空查表…');
  const sky = await SkyGPU.create(meta);
  sky.addTo(scene);
  sharedGPU.hazeLength.value = meta.haze_length;
  sharedGPU.skyCube.value = sky.cubeRT.texture;
  scene.fogNode = createGroundFogNode(sky.cubeRT.texture);

  // 4 層 CSM 陰影（CSMShadowNode）：單一主平行光承載 4 層級聯陰影，其餘兩顆太陽用不投影平行光
  const shadowLight = new THREE.DirectionalLight(0xffffff, 0);
  shadowLight.castShadow = true;
  shadowLight.shadow.mapSize.set(2048, 2048);
  shadowLight.shadow.camera.near = 0.5;
  shadowLight.shadow.camera.far = 4000;
  shadowLight.shadow.bias = -0.0002;
  shadowLight.shadow.normalBias = 0.3;
  scene.add(shadowLight, shadowLight.target);

  const csmNode = new CSMShadowNode(shadowLight, {
    cascades: 4,
    maxFar: 2500,
    mode: 'practical',
    lightMargin: 400,
  });
  csmNode.fade = true;
  shadowLight.shadow.shadowNode = csmNode;
  // 立即初始化 4 層級聯燈光陣列，使外部與按需陰影更新邏輯在首幀前即可存取 csm.lights
  csmNode._init({ camera, renderer });
  // CSMShadowNode 會把 bias 乘上層數，這裡抵銷，四層才相同
  for (const l of csmNode.lights) {
    l.shadow.bias = shadowLight.shadow.bias;
    l.shadow.normalBias = 0.3;
  }

  const csm = {
    node: csmNode,
    light: shadowLight,
    lightDirection: new THREE.Vector3(0, -1, 0),
    get lights() { return csmNode.lights; },
    get fade() { return csmNode.fade; },
    set fade(v) { csmNode.fade = v; },
    updateFrustums() { csmNode.updateFrustums(); },
    update() {
      shadowLight.position.copy(camera.position).addScaledVector(this.lightDirection, -1000);
      shadowLight.target.position.copy(camera.position);
      shadowLight.updateMatrixWorld();
      shadowLight.target.updateMatrixWorld();
    },
  };

  const sunLights = meta.sun_colors.map((c) => {
    const l = new THREE.DirectionalLight(new THREE.Color(...c), 0);
    scene.add(l, l.target);
    return l;
  });
  const nightLight = new THREE.DirectionalLight(new THREE.Color(0.62, 0.72, 1.0), 0);
  nightLight.position.set(Math.cos(0.6), Math.tan(0.6), Math.sin(0.6));
  scene.add(nightLight, nightLight.target);
  const aniso = renderer.getMaxAnisotropy();
  // 不依賴地形資料的材質先建立，貼圖與地形同時下載
  groundTexturesGPU(aniso);
  const mats = {
    pyramid: stoneMaterialGPU(aniso, 'sandstone_blocks_05', 3.0, [1.0, 0.85, 0.7]),
    dryhouse: stoneMaterialGPU(aniso, 'sandstone_blocks_05', 2.5, [0.88, 0.78, 0.66]),
    tower: stoneMaterialGPU(aniso, 'sandstone_blocks_05', 2.0, [0.72, 0.7, 0.72]),
    bob: stoneMaterialGPU(aniso, 'rock_face', 2.38, [0.7, 0.66, 0.66], 1.5, false),
    cable: cableMaterialGPU(),
    portal: portalVoidMaterialGPU(),
    bronze: bronzeMaterialGPU(),
    lake: lakeMaterialGPU(sky.cubeRT.texture),
    wood: woodMaterialGPU(),
    fiber: dryFiberMaterialGPU(),
    rock: rockMaterialGPU(aniso),
  };

  report(0.12, '下載地形與建築…');
  const gltf = new GLTFLoader();
  const assets = meta.assets ?? {};
  const sceneUrl = dir + (assets.scene ?? 'scene.glb');
  const heightUrl = dir + (assets.ground_height ?? 'ground_height.bin');
  const rocksGlbUrl = dir + (assets.rocks_glb ?? 'rocks.glb');
  const rocksBinUrl = dir + (assets.rocks_bin ?? 'rocks.bin');
  const mapsUrl = dir + (assets.terrain_maps ?? 'terrain_maps.bin');
  const rockBytes = 64 * meta.rock_counts.reduce((a, b) => a + b, 0);

  const parts = { height: 0, scene: 0, maps: 0, rocks: 0 };
  const bump = () => {
    const pct = 0.12 + 0.70 * (parts.height * 0.25 + parts.scene * 0.02 + parts.maps * 0.68 + parts.rocks * 0.05);
    report(Math.min(pct, 0.84), `下載地形與建築… ${Math.round(pct * 100)}%`);
  };
  const loadGlb = async (url, key) => {
    if (url.endsWith('.gz')) {
      const buf = await fetchBytes(url, onProgress ? (l, t) => { parts[key] = Math.min(l / Math.max(t, 1), 1); bump(); } : null);
      return gltf.parseAsync(buf, dir);
    }
    return new Promise((resolve, reject) => {
      gltf.load(url, resolve, (ev) => {
        if (onProgress && ev.lengthComputable && ev.total > 0) {
          parts[key] = Math.min(ev.loaded / ev.total, 1);
          bump();
        }
      }, reject);
    });
  };

  const [heightBuf, sceneGlb, rockGlb, rockBuf, mapBuf] = await Promise.all([
    fetchBytes(heightUrl, onProgress ? (l, t) => { parts.height = Math.min(l / Math.max(t, 1), 1); bump(); } : null),
    loadGlb(sceneUrl, 'scene'),
    loadGlb(rocksGlbUrl, 'rocks'),
    fetchBin(rocksBinUrl, rockBytes, onProgress ? (l, t) => { parts.rocks = Math.min(l / Math.max(t, 1), 1); bump(); } : null),
    fetchBytes(mapsUrl, onProgress ? (l, t) => { parts.maps = Math.min(l / Math.max(t, 1), 1); bump(); } : null),
  ]);

  // 所有貼圖都已在上面建立材質時開始下載。要在建立 Player 之前等完：Player 一建立就註冊輸入監聽，之後才失敗的話，重試後會有兩份
  report(0.85, '載入貼圖…');
  await texturesLoaded();

  const heights = parseHeights(heightBuf, heightUrl), maps = unpackMaps(mapBuf, mapsUrl);
  checkScene(sceneGlb.scene, sceneUrl);
  checkRocks(rockGlb.scene, meta.rock_counts.length, rocksGlbUrl);

  report(0.86, '建立地表材質與實例…');
  const rockMats = new Float32Array(rockBuf);
  const rockMeshes = [];
  const groundMeshes = [], obstacleMeshes = [], pivots = [], casters = [];

  // 岩石的影子由 GPU 剔除並以 indirect draw 繪製；裝置缺少所需功能時，改由各分塊自己投影
  const gpuShadows = renderer.hasFeature('indirect-first-instance');
  let off = 0;
  meta.rock_counts.forEach((count, k) => {
    const src = rockGlb.scene.getObjectByName(`Rock${k}`);
    const geo = src.geometry;
    geo.computeBoundsTree();
    for (const im of chunkRockInstancesGPU(geo, mats.rock, rockMats, off, count)) {
      im.receiveShadow = true;
      if (!gpuShadows) casters.push({ obj: im, center: im.boundingSphere.center, radius: im.boundingSphere.radius, range: ROCK_RANGE });
      scene.add(im);
      groundMeshes.push(im);
      obstacleMeshes.push(im);
      rockMeshes.push(im);
    }
    off += 16 * count;
  });
  const chunkOf = new Uint32Array(off / 16);
  rockMeshes.forEach((im, c) => { for (const i of im.userData.rocks) chunkOf[i] = c; });
  const rockShadows = gpuShadows ? createRockShadowsGPU({
    scene, csm: csmNode, matrices: rockMats, chunkOf,
    kinds: meta.rock_counts.map((count, k) => ({ count, geometry: rockGlb.scene.getObjectByName(`Rock${k}`).geometry })),
    chunks: rockMeshes.map((im) => im.boundingSphere), range: ROCK_RANGE, side: mats.rock.side, receivers: groundMeshes,
  }) : null;

  // 先烘焙岩塊落地接觸陰影，再建地面材質使其直接綁定結果貼圖
  const contactRT = bakeContactGPU(renderer, rockMeshes);

  mats.ground = groundMaterialGPU(aniso, terrainMapsGPU(maps, Math.min(8, aniso)), meta.terrain_maps, contactRT.texture);

  const { position, normal, index } = buildTerrain(heights);
  const terrain = new THREE.BufferGeometry();
  terrain.setAttribute('position', new THREE.BufferAttribute(position, 3));
  terrain.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  terrain.setIndex(new THREE.BufferAttribute(index, 1));
  for (const g of chunkTerrain(terrain)) {
    const c = new THREE.Mesh(g, mats.ground);
    c.name = 'GroundChunk';
    c.renderOrder = -1 + Math.min(g.boundingSphere.center.length() / 2e4, 0.99);
    sceneGlb.scene.add(c);
    casters.push({ obj: c, center: g.boundingSphere.center, radius: g.boundingSphere.radius, range: 500 });
  }
  sceneGlb.scene.traverse((o) => {
    if (o.name.startsWith('Pivot')) pivots.push(o);
    if (!o.isMesh) return;
    const n = o.name;
    if (n !== 'GroundChunk') o.material = mats[partMaterial(n)];
    o.castShadow = n !== 'Lake';
    o.receiveShadow = true;
    o.geometry.computeBoundsTree({ maxDepth: 64 });
    groundMeshes.push(o);
    if (n !== 'GroundChunk' && n !== 'Lake' && !n.startsWith('Dehydrated')) obstacleMeshes.push(o);
  });
  pivots.sort((a, b) => a.name.localeCompare(b.name));
  scene.add(sceneGlb.scene);
  const novelFx = createNovelFxGPU(meta, scene);

  const pr = renderer.getPixelRatio();
  let curH = H;
  const { composer, lens, bloom, dof } = makePostGPU(renderer, scene, camera, W * pr, H * pr, { dof: record });
  lens.uniforms.uContrast.value = 1.14;
  lens.uniforms.uDispersion.value = 0.003;
  lens.uniforms.uVignette.value = 0.38;
  lens.uniforms.uGrain.value = 0.05;
  bloom.strength = 0.22;
  bloom.radius = 0.8;
  lens.uniforms.uAspect.value = W / H;
  const envLight = createEnvPrefilterGPU(renderer);
  const player = new Player(camera, canvas, groundMeshes, obstacleMeshes);

  const opts = {
    envEvery: 3, nightEV: NIGHT_EV, nightFill: 0.06, dust: 1, haze: 1, heat: 1, dof: true,
    ice: 1, thin: 1, ember: 1, sunAtmo: 1, dual: 1, flyHalo: 1, snow: 1, fires: 1, steam: 1,
  };
  let shadowSun = 0, lensReady = false, envCounter = 0;
  const fwd = new THREE.Vector3();
  const freeFov = () => Math.max(70, 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(25)) / camera.aspect)));
  function setFreeLens() {
    if (lensReady) return;
    camera.fov = freeFov();
    camera.updateProjectionMatrix();
    csm.updateFrustums();
    lensReady = true;
  }
  function updateCasters() {
    for (const c of casters) c.obj.castShadow = c.center.distanceTo(camera.position) - c.radius < c.range;
    rockShadows?.update(camera.position);
  }

  const dustLook = {
    sigma: 0, height: 80, mix: 0, tint: new THREE.Vector3(), haze: 1,
    thin: 1, ice: 1, flyHalo: 1, ember: 1, sunAtmo: 1, dual: 1,
  };
  const WARM = new THREE.Vector3(1.22, 0.97, 0.72);
  const HOT = new THREE.Vector3(1.45, 0.9, 0.55);
  const ICE = new THREE.Vector3(0.9, 1.0, 1.15);
  const sunCols = sky.domeMat.uniforms.uSunCol.value;
  const netCol = new THREE.Vector3();
  function updateDust(state, frame) {
    const cold = THREE.MathUtils.clamp((-0.3 - state.temp) / 0.9, 0, 1);
    const hot = THREE.MathUtils.clamp((state.temp - 0.1) / 0.5, 0, 1);
    const rho = 1 - opts.thin * (1 - atmoDensity(state.temp));
    const lift = opts.haze * Math.max(...[0, 1, 2].map((i) => sunHaze(state, i, -1)));
    dustLook.haze = opts.haze;
    dustLook.thin = opts.thin;
    dustLook.ice = opts.ice;
    dustLook.flyHalo = opts.flyHalo;
    dustLook.ember = opts.ember;
    dustLook.sunAtmo = opts.sunAtmo;
    dustLook.dual = opts.dual;
    sharedGPU.hazeLength.value = meta.haze_length / rho;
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
    dustGPU.value.set(dustLook.sigma, dustLook.height, frame / meta.fps * 0.15, 0);
    return hot;
  }

  function updateDof() {
    if (!dof) return;
    dof.enabled = opts.dof;
    const curPr = renderer.getPixelRatio();
    const film = meta.sensor_width_mm / 1000 / camera.aspect;
    const f = film / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const u = dof.uniforms;
    u.uFocus.value = 3;
    u.uNearOnly.value = 1;
    u.uK.value = (f / FSTOP) * f / 2 / film * curH * curPr;
    u.uMaxR.value = 6 * curH * curPr / 1080;
    u.uMinC.value = 0.6;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
  }

  function applyState(state, frame, envNow) {
    camera.updateMatrixWorld();
    updateCasters();
    tempGPU.value = state.temp;
    sky.update(state, camera);
    const dark = state.dark;
    sky.domeMat.uniforms.uStars.value *= Math.pow(2, -opts.nightEV * dark);
    nightLight.intensity = opts.nightFill * dark;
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
    const softness = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(state.ang[shadowSun]) * 0.3, 1, 3);
    shadowLight.color.copy(sunLights[shadowSun].color);
    shadowLight.intensity = state.energy[shadowSun];
    shadowLight.shadow.radius = softness;
    for (const l of csm.lights) {
      l.shadow.radius = softness;
    }
    csm.update();
    renderer.toneMappingExposure = Math.pow(2, state.ev + EXPOSURE_BIAS + opts.nightEV * dark);
    bloom.threshold = 2.2 / renderer.toneMappingExposure;
    const hot = updateDust(state, frame);
    const time = frame / meta.fps;
    sky.setLook(state, camera, renderer.toneMappingExposure, time, dustLook);
    const L = lens.uniforms;
    camera.getWorldDirection(fwd).setY(0).normalize();
    L.uHorizon.value = fwd.multiplyScalar(1000).add(camera.position).project(camera).y * 0.5 + 0.5;
    L.uHeat.value = opts.heat * 0.0011 * hot;
    L.uTime.value = time;
    L.uSaturation.value = 1.15 - 0.25 * dark;
    updateDof();
    if (envNow) {
      sharedGPU.skyCube.value = sky.renderCube(renderer);
      envLight.update(sharedGPU.skyCube.value);
      scene.environment = envLight.texture;
    }
    const pd = meta.pendulum;
    pivots.forEach((p, i) => {
      p.rotation.x = THREE.MathUtils.degToRad(pd.amp_deg)
        * Math.sin(2 * Math.PI * frame / (pd.period_s * meta.fps) + i * pd.phase_step);
    });
    const curPr = renderer.getPixelRatio();
    novelFx.update(state, camera, time, renderer.toneMappingExposure, sharedGPU.hazeLength.value, curH * curPr, opts);
  }

  function setSunColors(colors) {
    sky.setSunColors(colors);
    sunLights.forEach((l, i) => l.color.set(...(colors ?? meta.sun_colors)[i]));
  }

  const setSpin = (spin) => sky.setSpin(spin);

  function shouldEnv(force = false) {
    return envCounter++ % (record ? 1 : opts.envEvery) === 0 || !scene.environment || force;
  }

  function onResize(nw = innerWidth, nh = innerHeight) {
    curH = nh;
    lens.uniforms.uAspect.value = nw / nh;
    if (lensReady) {
      camera.fov = freeFov();
      camera.updateProjectionMatrix();
    }
    csm.updateFrustums();
  }

  // 進地表前先建好 pipeline 並上傳貼圖與幾何，換場時才不會停頓。state 為進場當下的天空狀態。
  // 暫時顯示所有物件並關閉視錐剔除：雪、火、蒸氣與身後的地形平常不在第一幀裡，之後才編譯會在遊玩中卡頓。
  const drawables = () => {
    const list = [];
    scene.traverse((o) => { if (!o.isLight) list.push([o, o.visible, o.frustumCulled]); });
    for (const [o] of list) { o.visible = true; o.frustumCulled = false; }
    return () => { for (const [o, visible, culled] of list) { o.visible = visible; o.frustumCulled = culled; } };
  };
  async function warmup(state, frame) {
    setFreeLens();
    applyState(state, frame, true);
    let restore = drawables();
    // 並行編譯主場景的 pipeline，期間逐段讓出主執行緒；物件清單在呼叫當下就已收集好，可立即還原
    const compiling = composer.scenePass.compileAsync(renderer);
    restore();
    await compiling;
    // compileAsync 不含陰影與後製：實際畫一幀補齊，並等 GPU 做完。畫布內容隨即被下一幀太空畫面蓋掉
    restore = drawables();
    composer.render();
    restore();
    await renderer.backend.device.queue.onSubmittedWorkDone();
  }

  return {
    meta, sky, csm, sunLights, nightLight, composer, lens, bloom, dof, player, opts, novelFx, rockShadows, envLight,
    setFreeLens, applyState, setSunColors, setSpin, shouldEnv, onResize, warmup,
    getShadowSun: () => shadowSun,
  };
}
