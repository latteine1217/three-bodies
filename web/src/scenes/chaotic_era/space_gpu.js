// 原生 WebGPU 太空視角模組（對應 scenes/chaotic_era/space.js）：
// 軌道資料、常數與 CPU 輔助函式在 space_data.js（兩個後端共用），
// 將背景星空、太陽本體與光暈、行星三日照明、軌道帶、文字標籤與後製全數改寫為 TSL／NodeMaterial。
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, attribute, varying, float, vec2, vec3, vec4, dot, cross, sin, max, pow, mix, abs,
  smoothstep, Discard, If, positionGeometry, normalGeometry, positionView, normalView,
  modelViewMatrix, cameraProjectionMatrix, viewportSize,
} from 'three/tsl';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { makePostGPU } from '../../engine/post_gpu.js';
import { newState } from './timeline.js';
import { SUN_SCALE, TRAIL, PLANET_COLOR, Orbits, eraSpace, fillTrail, surfaceGain } from './space_data.js';

export { SUN_SCALE, TRAIL, PLANET_COLOR, fillTrail, surfaceGain };

const PLANET = 3;
const R_PLANET = 0.015;
const TRAIL_PX = 2.4;
const HOME = new THREE.Vector3(0.55, 0.62, 1).normalize().multiplyScalar(5.6);
const FOLLOW_DIST = 0.9;
const EASE = 0.8;

const mulberry = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// WebGPU 硬體點圖元固定為 1 px，改用 InstancedBufferGeometry 螢幕對齊四邊形維持與 WebGL 一致的星點尺寸與柔邊
function makeStarsGPU(uPx) {
  const N = 7000;
  const rnd = mulberry(352143);
  const centers = new Float32Array(N * 3);
  const cols = new Float32Array(N * 3);
  const sizes = new Float32Array(N);
  const v = new THREE.Vector3();
  const tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(1.0, 0.3, 0.4));
  for (let i = 0; i < N; i++) {
    const a = rnd() * 2 * Math.PI;
    const band = i % 5 < 2;
    const y = band ? (rnd() + rnd() + rnd() - 1.5) * 0.22 : rnd() * 2 - 1;
    const q = Math.sqrt(1 - y * y);
    v.set(q * Math.cos(a), y, q * Math.sin(a)).applyQuaternion(tilt).multiplyScalar(100).toArray(centers, i * 3);
    const mag = Math.pow(rnd(), band ? 9 : 6);
    const warm = rnd();
    const b = 0.14 + 1.1 * mag;
    cols.set([b * (0.75 + 0.25 * warm), b * 0.85, b * (1 - 0.3 * warm)], i * 3);
    sizes[i] = 1.8 + 1.8 * mag;
  }

  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -0.5, -0.5, 0,
    0.5, -0.5, 0,
    0.5, 0.5, 0,
    -0.5, 0.5, 0,
  ]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('aCenter', new THREE.InstancedBufferAttribute(centers, 3));
  g.setAttribute('aColor', new THREE.InstancedBufferAttribute(cols, 3));
  g.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 1));
  g.instanceCount = N;

  const aCenter = attribute('aCenter', 'vec3');
  const aColor = attribute('aColor', 'vec3');
  const aSize = attribute('aSize', 'float');
  const vQuad = varying(positionGeometry.xy, 'vStarQuad');
  const vCol = varying(aColor, 'vStarCol');

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  mat.vertexNode = Fn(() => {
    const clip = cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(aCenter, 1.0))).toVar();
    const px = max(aSize.mul(uPx), float(1.0));
    const offsetNdc = positionGeometry.xy.mul(px).mul(2.0).div(viewportSize).mul(clip.w);
    clip.xy.addAssign(offsetNdc);
    return clip;
  })();
  mat.fragmentNode = Fn(() => {
    const d = vQuad.length();
    return vec4(vCol.mul(smoothstep(0.5, 0.1, d)), 1.0);
  })();

  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

export function makeTrailGPU(track, body, color, shared) {
  const N = track.meta.samples;
  const idx = new Uint32Array((N - 1) * 6);
  for (let i = 0; i < N - 1; i++) idx.set([2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2], i * 6);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 6), 3));
  g.setAttribute('tangent3', new THREE.BufferAttribute(new Float32Array(N * 6), 3));
  g.setAttribute('info', new THREE.BufferAttribute(new Float32Array(N * 4), 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  fillTrail(g, track, body);

  const uColor = uniform(new THREE.Color(...color));
  const { uT, uFull, uStart, uPixel } = shared;
  const aTan = attribute('tangent3', 'vec3');
  const aInfo = attribute('info', 'vec2');
  const vT = varying(aInfo.x, 'vTrailT');
  const vS = varying(aInfo.y, 'vTrailS');

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  mat.vertexNode = Fn(() => {
    const v = modelViewMatrix.mul(vec4(positionGeometry, 1.0)).toVar();
    const tanV = modelViewMatrix.mul(vec4(aTan, 0.0)).xyz.normalize();
    const side = cross(tanV, v.xyz.normalize());
    v.xyz.addAssign(side.div(max(side.length(), 0.15)).mul(aInfo.y).mul(uPixel).mul(max(v.z.negate(), 0.0)));
    return cameraProjectionMatrix.mul(v);
  })();
  mat.fragmentNode = Fn(() => {
    const age = uT.sub(vT);
    const tail = age.lessThan(0.0).select(
      float(0.0),
      pow(max(float(1.0).sub(age.div(TRAIL)), 0.0), 1.6),
    );
    const fullTerm = vT.greaterThanEqual(uStart).select(uFull.mul(0.13), float(0.0));
    const a = max(tail.mul(0.8), fullTerm);
    If(a.lessThan(0.002), () => { Discard(); });
    return vec4(uColor.mul(a).mul(smoothstep(1.0, 0.4, abs(vS))), 1.0);
  })();
  mat.uniforms = { uColor, uFull };

  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  return mesh;
}

export function makeSunGPU(color, radius) {
  const uColor = uniform(new THREE.Color(...color));
  const uGain = uniform(1.0);
  const uTime = uniform(0.0);
  const uR = uniform(radius * 7);
  const g = new THREE.Group();

  const vP = varying(positionGeometry.normalize(), 'vSunP');
  const vN = varying(normalView, 'vSunN');
  const vV = varying(positionView.negate(), 'vSunV');

  const coreMat = new THREE.MeshBasicNodeMaterial({ fog: false });
  coreMat.fragmentNode = Fn(() => {
    const mu = max(dot(vN.normalize(), vV.normalize()), 0.0);
    const q = vP.mul(9.0).toVar();
    const n = float(0.0).toVar();
    const a = float(0.5).toVar();
    for (let i = 0; i < 4; i++) {
      q.addAssign(sin(vec3(q.y, q.z, q.x).mul(1.3).add(uTime.mul(0.25))));
      n.addAssign(a.mul(sin(q.x)).mul(sin(q.y)).mul(sin(q.z)));
      q.mulAssign(1.9);
      a.mulAssign(0.6);
    }
    const baseCol = mix(uColor.mul(uColor), uColor, mu);
    const shade = float(0.45).add(mu.mul(0.55)).mul(float(1.0).add(n.mul(0.45))).mul(uGain).mul(2.2);
    return vec4(baseCol.mul(shade), 1.0);
  })();
  const core = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 32), coreMat);
  g.add(core);

  const vHaloP = varying(positionGeometry.xy, 'vHaloP');
  const haloMat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  haloMat.vertexNode = Fn(() => {
    const centerView = modelViewMatrix.mul(vec4(0.0, 0.0, 0.0, 1.0));
    return cameraProjectionMatrix.mul(centerView.add(vec4(positionGeometry.xy.mul(uR), 0.0, 0.0)));
  })();
  haloMat.fragmentNode = Fn(() => {
    const r = vHaloP.length();
    const e = max(float(1.0).sub(r), 0.0);
    const glow = e.mul(e).mul(0.05).div(r.mul(r).add(0.03));
    return vec4(uColor.mul(uGain).mul(glow), 1.0);
  })();
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), haloMat);
  halo.frustumCulled = false;
  g.add(halo);

  g.userData.gain = uGain;
  g.userData.time = uTime;
  g.userData.color = uColor;
  g.userData.setScale = (k) => { core.scale.setScalar(k); uR.value = radius * 7 * k; };
  return g;
}

export function makePlanetGPU(colors) {
  const g = new THREE.Group();
  const dirVecs = [0, 1, 2].map(() => new THREE.Vector3());
  const litVecs = colors.map(() => new THREE.Vector3());
  const uDirs = dirVecs.map((v) => uniform(v));
  const uLits = litVecs.map((v) => uniform(v));

  const vN = varying(normalGeometry, 'vPlanetN');
  const planetMat = new THREE.MeshBasicNodeMaterial({ fog: false });
  planetMat.fragmentNode = Fn(() => {
    const n = vN.normalize();
    const c = vec3(0.05, 0.08, 0.09).toVar();
    for (let i = 0; i < 3; i++) {
      c.addAssign(uLits[i].mul(max(dot(n, uDirs[i]), 0.0)));
    }
    return vec4(c.mul(vec3(0.75, 0.6, 0.45)), 1.0);
  })();
  g.add(new THREE.Mesh(new THREE.SphereGeometry(R_PLANET, 40, 24), planetMat));

  const obs = new THREE.Group();
  const mat = (color, opacity) => new THREE.MeshBasicNodeMaterial({
    color, opacity, transparent: true, side: THREE.DoubleSide, depthWrite: false, fog: false,
  });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.045, 48), mat(0x3fbf9f, 0.12));
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.0435, 0.045, 64), mat(0x6fffd8, 0.9));
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.0009, 0.0009, 0.05, 8), mat(0x9fffe6, 1));
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.0035, 0.01, 12), mat(0x9fffe6, 1));
  for (const o of [disc, ring]) { o.rotation.x = -Math.PI / 2; o.position.y = R_PLANET; }
  stem.position.y = R_PLANET + 0.025;
  tip.position.y = R_PLANET + 0.055;
  obs.add(disc, ring, stem, tip);
  g.add(obs);
  g.userData = { u: { uDir: { value: dirVecs }, uLit: { value: litVecs } }, obs };
  return g;
}

export function makeLabelGPU(text, color, px, anchor) {
  const K = 2;
  const c = document.createElement('canvas');
  const x = c.getContext('2d');
  const font = `500 ${px * K}px "PingFang TC", "Noto Sans TC", system-ui, sans-serif`;
  x.font = font;
  c.width = Math.ceil(x.measureText(text).width) + 8 * K;
  c.height = Math.ceil(px * 1.5 * K);
  x.font = font;
  x.textBaseline = 'middle';
  x.shadowColor = '#000';
  x.shadowBlur = 3 * K;
  x.fillStyle = color;
  x.fillText(text, 4 * K, c.height / 2);
  const map = new THREE.CanvasTexture(c);
  // 標籤直接繪製到已經過後製色空間轉換的畫布（不觸發 WebGPU 內部 frameBufferTarget），保留原始 sRGB 位元組
  map.colorSpace = THREE.NoColorSpace;
  map.minFilter = THREE.LinearFilter;   // 2:1 縮小剛好取平均
  map.generateMipmaps = false;          // WebGPU 的 sampler 只要有 mip 就會選用，LinearFilter 擋不住，小字會發糊
  const s = new THREE.Sprite(new THREE.SpriteNodeMaterial({
    map, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
  }));
  s.center.set(...anchor);
  s.userData.size = [c.width / K, c.height / K];
  return s;
}

export function createSpaceStageGPU({ renderer, canvas, W, H, rSun = 0.02, fps = 30, centerVec = [0, 0, 0] }) {
  const scene = new THREE.Scene();
  const overlay = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const camera = new THREE.PerspectiveCamera(40, W / H, 0.005, 300);
  const flat = new THREE.OrthographicCamera(0, W, H, 0, -1, 1);

  const uPx = uniform(1.0);
  const trail = {
    uT: uniform(0.0),
    uFull: uniform(0.0),
    uStart: uniform(0.0),
    uPixel: uniform(0.0),
  };
  const stars = makeStarsGPU(uPx);
  scene.add(stars);
  let source = null;

  const { composer, lens, bloom } = makePostGPU(
    renderer, scene, camera, W * renderer.getPixelRatio(), H * renderer.getPixelRatio(),
  );
  lens.uniforms.uDispersion.value = 0;
  lens.uniforms.uVignette.value = 0.2;
  bloom.strength = 0.35;
  bloom.radius = 0.6;
  bloom.threshold = 0.9;

  const controls = new OrbitControls(camera, canvas);
  controls.enabled = false;
  controls.enablePan = false;
  controls.enableDamping = true;
  controls.minDistance = 0.12;
  controls.maxDistance = 25;
  const center = new THREE.Vector3(...centerVec);
  const focus = new THREE.Vector3();
  const p = new THREE.Vector3();
  controls.target.copy(center);
  camera.position.copy(center).add(HOME);

  let follow = false, k = 0, zoom = null, w = W, h = H;
  const extraOverlays = [];
  function layout() {
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    Object.assign(flat, { right: w, top: h });
    flat.updateProjectionMatrix();
    uPx.value = h / 1080 * renderer.getPixelRatio();
    trail.uPixel.value = TRAIL_PX * Math.max(h, 720) / 1080 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / h;
    const s = Math.max(h / 1080, 0.85);
    for (const l of [...extraOverlays, ...(source?.labels ?? [])]) {
      l.scale.set(l.userData.size[0] * s, l.userData.size[1] * s, 1);
    }
  }
  layout();

  const stopInertia = () => {
    const at = camera.position.clone();
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = true;
    camera.position.copy(at);
  };
  const setFollow = (on) => {
    follow = on;
    zoom = { s: 0, from: camera.position.distanceTo(controls.target), to: on ? FOLLOW_DIST : HOME.length() };
  };
  const syncFollow = () => {
    const b = document.querySelector('#follow');
    if (b) b.textContent = follow ? '對準質心 (F)' : '跟隨行星 (F)';
  };
  const resetView = () => {
    stopInertia();
    follow = false; k = 0; zoom = null;
    const c = source?.center ?? center;
    controls.target.copy(c);
    camera.position.copy(c).add(HOME);
    controls.update();
    syncFollow();
  };

  function renderWith(frame, dt, shown, tags) {
    k = THREE.MathUtils.clamp(k + (follow ? dt : -dt) / EASE, 0, 1);
    focus.copy(source?.center ?? center).lerp(shown[PLANET].position, k * k * (3 - 2 * k));
    camera.position.add(p.copy(focus).sub(controls.target));
    controls.target.copy(focus);
    if (zoom) {
      zoom.s = Math.min(zoom.s + dt / EASE, 1);
      p.copy(camera.position).sub(focus).setLength(
        zoom.from * Math.pow(zoom.to / zoom.from, zoom.s * zoom.s * (3 - 2 * zoom.s)),
      );
      camera.position.copy(focus).add(p);
      if (zoom.s === 1) zoom = null;
    }
    controls.update(dt);
    camera.updateMatrixWorld();
    stars.position.copy(camera.position);

    renderer.toneMappingExposure = 1;
    lens.uniforms.uTime.value = frame / fps;
    composer.render();

    shown.forEach((b, i) => {
      p.copy(b.position).project(camera);
      tags[i].visible = b.visible && p.z < 1 && Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1;
      tags[i].position.set(Math.round((p.x * 0.5 + 0.5) * w), Math.round((p.y * 0.5 + 0.5) * h), 0);
    });
    const { autoClear, toneMapping, outputColorSpace, dithering } = renderer;
    // 暫時關閉 toneMapping／outputColorSpace 轉換，使 WebGPURenderer 直接在現有 swapchain 上疊畫標籤而不覆蓋主場景
    renderer.autoClear = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.ColorManagement.workingColorSpace;
    renderer.dithering = false;
    renderer.setRenderTarget(null);
    renderer.render(overlay, flat);
    renderer.toneMapping = toneMapping;
    renderer.outputColorSpace = outputColorSpace;
    renderer.dithering = dithering;
    renderer.autoClear = autoClear;
  }

  function setSource(src) {
    stopInertia();
    if (source) { scene.remove(source.group); overlay.remove(...source.labels); }
    source = src;
    if (src) { scene.add(src.group); overlay.add(...src.labels); }
    layout();
  }

  return {
    scene, overlay, camera, controls, composer, bloom, lens, trail, center, rSun, extraOverlays,
    get follow() { return follow; },
    get source() { return source; },
    get stateCam() { return { follow, k, zoom, offset: camera.position.clone().sub(controls.target) }; },
    restoreCam(s) { ({ follow, k, zoom } = s); camera.position.copy(controls.target).add(s.offset); syncFollow(); },
    layout, stopInertia, setFollow, syncFollow, resetView, renderWith, setSource,
    update(frame, dt) {
      if (!source) return;
      source.update(dt);
      renderWith(frame, dt, source.bodies, source.labels);
    },
    setActive(on) {
      controls.enabled = on;
      if (!on) stopInertia();
    },
    resize(nw, nh) { w = nw; h = nh; composer.setSize(w, h); layout(); },
    bindUI() {
      const fb = document.querySelector('#follow');
      const toggleF = () => { setFollow(!follow); syncFollow(); };
      if (fb) fb.onclick = toggleF;
      addEventListener('keydown', (e) => {
        if (!controls.enabled || e.repeat || e.target.matches?.('input:not([type=range]), textarea, select')) return;
        if (e.code === 'KeyF') toggleF();
      });
    },
  };
}

// 資料播放的太空視角：天體位置取自 orbits.bin，與地面視角共用同一條時間軸；推演沙盒透過 setSource 換掉畫面來源
export async function createSpaceGPU({ dir, tl, renderer, canvas, W, H }) {
  const orbits = await Orbits.load(dir), { meta } = orbits, range = tl.meta.t_sim;
  if (meta.t_sim.some((t, i) => Math.abs(t - range[i]) > 1e-6))
    throw new Error(`orbits.json 的時間窗 ${meta.t_sim} 與 timeline.json 的 ${range} 不同：請重跑 sim/orbits.py`);

  const stage = createSpaceStageGPU({ renderer, canvas, W, H, rSun: meta.r_sun, fps: tl.meta.fps, centerVec: meta.center });
  const { scene, overlay, camera, controls, composer, trail } = stage;
  trail.uStart.value = range[0];
  const colors = tl.meta.sun_colors;
  const suns = colors.map((c) => makeSunGPU(c, meta.r_sun * SUN_SCALE)), planet = makePlanetGPU(colors), bodies = [...suns, planet];
  const data = new THREE.Group();   // 資料播放的物件；推演沙盒期間整組隱藏
  data.add(...bodies, ...bodies.map((_, i) => makeTrailGPU(orbits, i, colors[i] ?? PLANET_COLOR, trail)));
  scene.add(data);
  const css = (c) => `#${new THREE.Color(...c).lerp(new THREE.Color(1, 1, 1), 0.35).getHexString()}`;
  const labels = [...colors.map((c, i) => makeLabelGPU(`太陽 ${'ABC'[i]}`, css(c), 14, [-0.25, -0.35])), makeLabelGPU('三體星', css(PLANET_COLOR), 14, [1.35, 1.1])];
  const note = makeLabelGPU(`太陽大小放大 ${SUN_SCALE} 倍，三體星為示意大小；綠色圓盤＝觀測者的地平面，箭頭＝天頂`, '#a9a49c', 12, [0, 0]);
  overlay.add(...labels, note);
  stage.extraOverlays.push(...labels, note);
  const origLayout = stage.layout;
  const layout = () => { origLayout(); note.position.set(20, 62, 0); };
  layout();

  const state = newState(), hudState = newState(), up = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
  function updateData(frame) {
    tl.state(frame, state);
    const t = state.t;
    trail.uT.value = t;
    bodies.forEach((b, i) => orbits.at(t, i, b.position));
    suns.forEach((s, i) => {
      s.userData.gain.value = THREE.MathUtils.clamp(1.25 * Math.pow(state.flux[i], 0.2), 0.7, 2.2);
      s.userData.time.value = t * 6;
      planet.userData.u.uDir.value[i].copy(s.position).sub(planet.position).normalize();
      planet.userData.u.uLit.value[i].set(...colors[i]).multiplyScalar(1.6 * Math.pow(state.flux[i], 0.6));
    });
    planet.userData.obs.quaternion.setFromUnitVectors(Y, orbits.zenith(t, up));
  }
  function update(frame, dt) {
    const src = stage.source;
    if (src) src.update(dt); else updateData(frame);
    stage.renderWith(frame, dt, src?.bodies ?? bodies, src?.labels ?? labels);
  }

  let saved = null;
  function setSource(src) {
    if (src && !stage.source) saved = stage.stateCam;
    stage.setSource(src);
    data.visible = note.visible = !src;
    for (const l of labels) l.visible = false;
    if (!src && saved) { stage.restoreCam(saved); saved = null; }
    layout();
  }
  const setFull = (on) => { trail.uFull.value = on ? 1 : 0; };
  return {
    update, setFollow: stage.setFollow, setFull, setSource, trail, scene, meta, orbits, bodies, camera, controls, composer, state,
    setActive: stage.setActive,
    resize(nw, nh) { stage.resize(nw, nh); note.position.set(20, 62, 0); },
    hud: (frame, base) => { tl.state(frame, hudState); return { ...base, era: eraSpace(hudState, tl.meta.stable_end, meta.r_sun) }; },
    bindUI() {
      const fb = document.querySelector('#follow'), tb = document.querySelector('#trails');
      const toggleF = () => { stage.setFollow(!stage.follow); stage.syncFollow(); };
      const toggleT = () => { setFull(!trail.uFull.value); tb.textContent = trail.uFull.value ? '近期軌跡 (T)' : '整段軌跡 (T)'; };
      fb.onclick = toggleF;
      tb.onclick = toggleT;
      addEventListener('keydown', (e) => {
        if (!controls.enabled || e.repeat || e.target.matches?.('input:not([type=range])')) return;
        if (e.code === 'KeyF') toggleF(); else if (e.code === 'KeyT' && !stage.source) toggleT();
      });
    },
  };
}
