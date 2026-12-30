// 亂紀元／模擬器共用的三體星地表場景：天空、大氣光學、CSM 陰影、地形與原著地標、岩塊實例、原著動態細節、後製與第一人稱玩家。
// 電影版（chaotic_era/index.js）在啟動時直接載入；三體模擬器（simulator/index.js）在使用者切到地表視角時才按需載入並回報進度。
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { loadBin } from './timeline.js';
import { Sky, sunHaze, atmoDensity } from '../../engine/sky.js';
import { shared, texturesLoaded } from '../../engine/shaderlib.js';
import {
  temp, dust, contact, groundMaterial, terrainMaps, MAPS_BYTES, stoneMaterial, rockMaterial,
  cableMaterial, portalVoidMaterial, bronzeMaterial, lakeMaterial, woodMaterial, dryFiberMaterial,
} from './materials.js';
import { createNovelFx } from './novel_fx.js';
import { makeComposer } from '../../engine/post.js';
import { Player } from '../../engine/player.js';
import { chunkTerrain, chunkInstances } from '../../engine/chunks.js';

export const EXPOSURE_BIAS = -0.35;
const SHUTTER = 0.5;   // 快門 180°（幀）
const FSTOP = 0.6;     // 景深（錄影）：只柔化鏡頭前 3 m 內的地面

// 帶下載進度的原始 bytes 讀取；若為 .gz 檔則以瀏覽器原生 DecompressionStream 解壓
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
  // 某些靜態伺服器會對 .gz 自動加上 Content-Encoding: gzip（fetch 已先解壓）；
  // 改以實際前兩位元組的 gzip magic（0x1f 0x8b）決定是否需要 DecompressionStream，兩種主機皆可相容
  const head = new Uint8Array(raw, 0, Math.min(2, raw.byteLength));
  if (head.length < 2 || head[0] !== 0x1f || head[1] !== 0x8b) return raw;
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([raw]).stream().pipeThrough(ds);
  return new Response(stream).arrayBuffer();
}

// 帶下載進度的二進位讀取：長度不符時同樣擋下（沿用 loadBin 的錯誤語意）
async function fetchBin(url, bytes, onBytes) {
  if (!onBytes && !url.endsWith('.gz')) return loadBin(url, bytes);
  const buf = await fetchBytes(url, onBytes);
  if (buf.byteLength !== bytes) throw new Error(`${url} 大小不符：${buf.byteLength} ≠ ${bytes} 位元組，請重新匯出或複製`);
  return buf;
}

// 岩塊落地陰影：從正上方把原點附近的岩塊畫成遮罩、模糊兩個尺度，地面材質據此壓暗岩塊邊緣（啟動時烘一次）。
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
  const q = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { t: { value: a.texture } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D t; varying vec2 vUv; void main() { vec2 uv = vec2(vUv.x, 1.0 - vUv.y); float n = 0.0, w = 0.0;
      for (int i = 0; i < 64; i++) { float r = sqrt((float(i) + 0.5) / 64.0), an = float(i) * 2.39996; vec2 d = vec2(cos(an), sin(an)) * r;
        n += texture2D(t, uv + d * 3.0 / ${N}.0).r * 0.6 + texture2D(t, uv + d * 9.0 / ${N}.0).r * 0.4; w += 1.0; }
      gl_FragColor = vec4(vec3(min(n / w * 1.3, 1.0)), 1.0); }`,
    toneMapped: false,
  }));
  renderer.setRenderTarget(b);
  q.render(renderer);
  renderer.setRenderTarget(null);
  q.material.dispose();
  q.dispose();
  a.dispose();
  contact.map.value = b.texture;
}

// 取得地表場景所需的 meta（優先讀精簡版 ground_meta.json，缺檔時退回 timeline.json）
export async function loadGroundMeta(dir) {
  for (const file of ['ground_meta.json', 'timeline.json']) {
    const r = await fetch(dir + file);
    if (!r.ok) continue;
    const json = await r.json().catch(() => null);
    const meta = json?.meta ?? json;
    if (meta?.rock_counts && meta?.terrain_maps?.half) return meta;
  }
  throw new Error(`載入失敗：找不到 ${dir}ground_meta.json 或 timeline.json`);
}

export async function createGroundWorld({
  dir, meta, record = false, params = new URLSearchParams(), W, H, canvas, renderer, scene, camera,
  say = () => {}, onProgress = null,
}) {
  const report = (ratio, label) => { say(label); onProgress?.(ratio, label); };
  report(0.05, '載入天空查表…');
  const sky = await Sky.create(meta);
  sky.addTo(scene);
  shared.hazeLength.value = meta.haze_length;

  // 陰影：只讓當下最亮的太陽投影（CSM 4 層，涵蓋 2.5 km 內）
  const csm = new CSM({
    maxFar: 2500, cascades: 4, mode: 'practical', parent: scene, shadowMapSize: 2048,
    lightDirection: new THREE.Vector3(0, -1, 0), camera, lightFar: 4000, lightMargin: 400, lightIntensity: 0,
    shadowBias: -0.0002,
  });
  csm.fade = true;
  for (const l of csm.lights) l.shadow.normalBias = 0.3;
  const sunLights = meta.sun_colors.map((c) => {
    const l = new THREE.DirectionalLight(new THREE.Color(...c), 0);
    scene.add(l, l.target);
    return l;
  });
  const nightLight = new THREE.DirectionalLight(new THREE.Color(0.62, 0.72, 1.0), 0);
  nightLight.position.set(Math.cos(0.6), Math.tan(0.6), Math.sin(0.6));
  scene.add(nightLight, nightLight.target);
  const aniso = renderer.capabilities.getMaxAnisotropy();

  report(0.12, '下載地形與建築…');
  const gltf = new GLTFLoader();
  const assets = meta.assets ?? {};
  const sceneUrl = dir + (assets.scene ?? 'scene.glb');
  const rocksGlbUrl = dir + (assets.rocks_glb ?? 'rocks.glb');
  const rocksBinUrl = dir + (assets.rocks_bin ?? 'rocks.bin');
  const mapsUrl = dir + (assets.terrain_maps ?? 'terrain_maps.bin');
  const mapsDim = assets.terrain_maps_dim ?? 2048;
  const mapsBytes = mapsDim === 2048 ? MAPS_BYTES : mapsDim * mapsDim * 12;
  const rockBytes = 64 * meta.rock_counts.reduce((a, b) => a + b, 0);
  // 預估權重供進度條平滑顯示
  const parts = { scene: 0, maps: 0, rocks: 0 };
  const bump = () => {
    const pct = 0.12 + 0.70 * (parts.scene * 0.52 + parts.maps * 0.45 + parts.rocks * 0.03);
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

  const [sceneGlb, rockGlb, rockBuf, mapBuf] = await Promise.all([
    loadGlb(sceneUrl, 'scene'),
    loadGlb(rocksGlbUrl, 'rocks'),
    fetchBin(rocksBinUrl, rockBytes, onProgress ? (l, t) => { parts.rocks = Math.min(l / Math.max(t, 1), 1); bump(); } : null),
    fetchBin(mapsUrl, mapsBytes, onProgress ? (l, t) => { parts.maps = Math.min(l / Math.max(t, 1), 1); bump(); } : null),
  ]);

  report(0.86, '建立地表材質與實例…');
  const mats = {
    ground: groundMaterial(csm, aniso, terrainMaps(mapBuf, Math.min(8, aniso)), meta.terrain_maps),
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
  const groundMeshes = [], obstacleMeshes = [], pivots = [], casters = [];
  let terrain = null;
  sceneGlb.scene.traverse((o) => { if (o.isMesh && o.name.startsWith('Ground')) terrain = o; });
  for (const g of chunkTerrain(terrain.geometry)) {
    const c = new THREE.Mesh(g, mats.ground);
    c.name = 'GroundChunk';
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
  const novelFx = createNovelFx(meta, scene);

  const rockMats = new Float32Array(rockBuf);
  let off = 0;
  meta.rock_counts.forEach((count, k) => {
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
  let curH = H;
  const { composer, lens, bloom, dof, renderAccum } = makeComposer(renderer, scene, camera, W * pr, H * pr, { dof: record });
  lens.uniforms.uContrast.value = 1.14;
  lens.uniforms.uDispersion.value = 0.003;
  lens.uniforms.uVignette.value = 0.38;
  lens.uniforms.uGrain.value = 0.05;
  bloom.strength = 0.22;
  bloom.radius = 0.8;
  const MB = record ? Math.max(1, Math.round(+(params.get('mb') || 1))) : 1;
  lens.uniforms.uAspect.value = W / H;
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = null;
  const player = new Player(camera, canvas, groundMeshes, obstacleMeshes);

  const opts = {
    envEvery: 3, nightEV: 1.9, nightFill: 0.06, dust: 1, haze: 1, heat: 1, dof: true,
    ice: 1, thin: 1, ember: 1, sunAtmo: 1, dual: 1, flyHalo: 1, snow: 1, fires: 1, steam: 1,
  };
  let shadowSun = 0, lastLens = -1, envCounter = 0;
  const fwd = new THREE.Vector3();
  const hfovToV = (mm) => {
    const h = 2 * Math.atan(meta.sensor_width_mm / 2 / mm);
    return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(h / 2) / camera.aspect));
  };
  function setLens(mm) {
    if (mm === lastLens) return;
    camera.fov = hfovToV(mm);
    camera.updateProjectionMatrix();
    csm.updateFrustums();
    lastLens = mm;
  }
  // 自由視角：垂直 70°；直式手機的水平視角會只剩 36°（像望遠鏡，轉頭容易暈），加寬到水平 50°
  const freeFov = () => Math.max(70, 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(25)) / camera.aspect)));
  function setFreeLens() {
    if (lastLens === 0) return;
    camera.fov = freeFov();
    camera.updateProjectionMatrix();
    csm.updateFrustums();
    lastLens = 0;
  }
  function updateCasters() {
    for (const c of casters) c.obj.castShadow = c.center.distanceTo(camera.position) - c.radius < c.range;
  }

  const dustLook = {
    sigma: 0, height: 80, mix: 0, tint: new THREE.Vector3(), haze: 1,
    thin: 1, ice: 1, flyHalo: 1, ember: 1, sunAtmo: 1, dual: 1,
  };
  const WARM = new THREE.Vector3(1.22, 0.97, 0.72), HOT = new THREE.Vector3(1.45, 0.9, 0.55), ICE = new THREE.Vector3(0.9, 1.0, 1.15);
  const sunCols = sky.domeMat.uniforms.uSunCol.value;
  const netCol = new THREE.Vector3();
  function updateDust(state, frame) {
    const cold = THREE.MathUtils.clamp((-0.3 - state.temp) / 0.9, 0, 1), hot = THREE.MathUtils.clamp((state.temp - 0.1) / 0.5, 0, 1);
    const rho = 1 - opts.thin * (1 - atmoDensity(state.temp));
    const lift = opts.haze * Math.max(...[0, 1, 2].map((i) => sunHaze(state, i, -1)));
    dustLook.haze = opts.haze;
    dustLook.thin = opts.thin;
    dustLook.ice = opts.ice;
    dustLook.flyHalo = opts.flyHalo;
    dustLook.ember = opts.ember;
    dustLook.sunAtmo = opts.sunAtmo;
    dustLook.dual = opts.dual;
    shared.hazeLength.value = meta.haze_length / rho;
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
    dust.value.set(dustLook.sigma, dustLook.height, frame / meta.fps * 0.15, 0);
    return hot;
  }

  function updateDof() {
    if (!dof) return;
    dof.enabled = opts.dof;
    const curPr = renderer.getPixelRatio();
    const film = meta.sensor_width_mm / 1000 / camera.aspect, f = film / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const u = dof.uniforms;
    u.uFocus.value = 3;
    u.uNearOnly.value = 1;
    u.uK.value = (f / FSTOP) * f / 2 / film * curH * curPr;
    u.uMaxR.value = 6 * curH * curPr / 1080;
    u.uMinC.value = 0.6;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
  }

  // 把 state 套用到天空、陰影、後製、巨擺與原著動態細節（相機姿勢由呼叫端先設好）
  function applyState(state, frame, envNow) {
    camera.updateMatrixWorld();
    updateCasters();
    temp.value = state.temp;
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
    for (const l of csm.lights) {
      l.color.copy(sunLights[shadowSun].color);
      l.intensity = state.energy[shadowSun];
      l.shadow.radius = softness;
    }
    csm.update();
    renderer.toneMappingExposure = Math.pow(2, state.ev + EXPOSURE_BIAS + opts.nightEV * dark);
    bloom.threshold = 2.2 / renderer.toneMappingExposure;
    const hot = updateDust(state, frame), time = frame / meta.fps;
    sky.setLook(state, camera, renderer.toneMappingExposure, time, dustLook);
    const L = lens.uniforms;
    camera.getWorldDirection(fwd).setY(0).normalize();
    L.uHorizon.value = fwd.multiplyScalar(1000).add(camera.position).project(camera).y * 0.5 + 0.5;
    L.uHeat.value = opts.heat * 0.0011 * hot;
    L.uTime.value = time;
    L.uSaturation.value = 1.15 - 0.25 * dark;
    updateDof();
    if (envNow) {
      shared.skyCube.value = sky.renderCube(renderer);
      envRT = pmrem.fromCubemap(shared.skyCube.value, envRT);
      scene.environment = envRT.texture;
    }
    const pd = meta.pendulum;
    pivots.forEach((p, i) => {
      p.rotation.x = THREE.MathUtils.degToRad(pd.amp_deg)
        * Math.sin(2 * Math.PI * frame / (pd.period_s * meta.fps) + i * pd.phase_step);
    });
    const curPr = renderer.getPixelRatio();
    novelFx.update(state, camera, time, renderer.toneMappingExposure, shared.hazeLength.value, curH * curPr, opts);
  }

  function setSunColors(colors) {
    sky.setSunColors(colors);
    sunLights.forEach((l, i) => l.color.set(...(colors ?? meta.sun_colors)[i]));
  }

  // 星空的觀測者 { omega, lat }；null = 場景資料的觀測者
  const setSpin = (spin) => sky.setSpin(spin);

  function shouldEnv(force = false) {
    return envCounter++ % (record ? 1 : opts.envEvery) === 0 || !envRT || force;
  }

  function onResize(nw = innerWidth, nh = innerHeight) {
    curH = nh;
    lens.uniforms.uAspect.value = nw / nh;
    if (lastLens >= 0) {
      camera.fov = lastLens > 0 ? hfovToV(lastLens) : freeFov();
      camera.updateProjectionMatrix();
    }
    csm.updateFrustums();
  }

  report(0.94, '編譯著色器…');
  await texturesLoaded();
  report(1, '就緒');

  return {
    meta, sky, csm, sunLights, nightLight, composer, lens, bloom, dof, renderAccum, player, opts, novelFx,
    MB, SHUTTER, setLens, setFreeLens, applyState, setSunColors, setSpin, shouldEnv, onResize,
    getShadowSun: () => shadowSun,
    setShadowSun: (i) => { shadowSun = i; },
  };
}
