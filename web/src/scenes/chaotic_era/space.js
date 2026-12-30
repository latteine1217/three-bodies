// 太空視角：從外面看三顆太陽與三體星，與地面視角共用同一條時間軸（timeline 每幀的 t）。
// 位置取自 orbits.bin（sim/orbits.py 由同一份積分結果匯出），所以同一幀在兩個視角是同一時刻。
// 有自己的場景、相機與後製，不碰地面場景的物件；切換時只換畫哪一個。座標 = 模擬單位，Y 向上、原點為質心。
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadBin, newState } from './timeline.js';
import { makeComposer } from '../../engine/post.js';
import { T_RANGE, blackbody } from './nbody.js';

const N_BODY = 4, PLANET = 3;
// 真實比例下太陽只有幾個像素，藝術化放大。行星最近掠過太陽 0.112，放大後（0.05 + 0.015）仍不相碰
export const SUN_SCALE = 2.5;
const R_PLANET = 0.015;
export const PLANET_COLOR = [0.45, 0.95, 0.8];
export const TRAIL = 1.6;           // 軌跡尾巴長度（模擬單位）；orbits.bin 在片頭之前多留 2 單位
const TRAIL_PX = 2.4;        // 軌跡線寬（1080p 像素）
const HOME = new THREE.Vector3(0.55, 0.62, 1).normalize().multiplyScalar(5.6);   // 預設視角：斜俯瞰，16:9 下整段時間四個天體都在畫面內
const FOLLOW_DIST = 0.9, EASE = 0.8;   // 跟隨行星時的距離；切換對準目標的秒數

export class Orbits {
  static async load(dir) {
    const r = await fetch(dir + 'orbits.json');
    const meta = r.ok ? await r.json().catch(() => null) : null;   // vite 對不存在的檔案回傳 index.html
    if (!meta?.samples || !meta.observer) throw new Error(`載入失敗：${dir}orbits.json，請執行 uv run python sim/orbits.py`);
    const o = new Orbits();
    o.meta = meta;
    o.data = new Float32Array(await loadBin(dir + 'orbits.bin', meta.samples * N_BODY * 3 * 4));
    return o;
  }

  // 天體 body 在模擬時間 t 的位置（線性內插）
  at(t, body, out = new THREE.Vector3()) {
    const { t0, dt, samples } = this.meta;
    const x = THREE.MathUtils.clamp((t - t0) / dt, 0, samples - 1), i = Math.min(Math.floor(x), samples - 2), w = x - i;
    const a = (i * N_BODY + body) * 3, b = a + N_BODY * 3, d = this.data;
    return out.set(d[a] + (d[b] - d[a]) * w, d[a + 1] + (d[b + 1] - d[a + 1]) * w, d[a + 2] + (d[b + 2] - d[a + 2]) * w);
  }

  // 觀測者的天頂方向（與 sky.py 同一公式）
  zenith(t, out = new THREE.Vector3()) {
    const { axis, e1, e2, omega, lat } = this.meta.observer, c = Math.cos(omega * t) * Math.cos(lat), s = Math.sin(omega * t) * Math.cos(lat);
    return out.set(...[0, 1, 2].map((k) => c * e1[k] + s * e2[k] + Math.sin(lat) * axis[k]));
  }
}

// 太空中的紀元名稱：沒有地平線，巨日與飛星只看距離（地面視角的 era() 另外要求太陽在地平線上、天已變冷）
const BIG = THREE.MathUtils.degToRad(5);
export function eraSpace(s, stableEnd, rSun) {
  if (s.t < stableEnd) return '恆紀元';
  if (s.ang.some((a) => a > BIG)) return '亂紀元・巨日';
  if (s.ang.every((a) => a < Math.asin(rSun))) return '亂紀元・飛星';   // 三顆都在 1 單位之外
  return '亂紀元';
}

// 固定種子的亂數：星空每次載入都相同
const mulberry = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

function makeStars(pxScale) {
  const N = 7000, rnd = mulberry(352143), pos = new Float32Array(N * 3), col = new Float32Array(N * 3), size = new Float32Array(N);
  const v = new THREE.Vector3(), tilt = new THREE.Quaternion().setFromEuler(new THREE.Euler(1.0, 0.3, 0.4));
  for (let i = 0; i < N; i++) {
    const a = rnd() * 2 * Math.PI, band = i % 5 < 2;   // 四成集中在一條銀河帶
    const y = band ? (rnd() + rnd() + rnd() - 1.5) * 0.22 : rnd() * 2 - 1, q = Math.sqrt(1 - y * y);
    v.set(q * Math.cos(a), y, q * Math.sin(a)).applyQuaternion(tilt).multiplyScalar(100).toArray(pos, i * 3);
    const mag = Math.pow(rnd(), band ? 9 : 6), warm = rnd(), b = 0.14 + 1.1 * mag;
    col.set([b * (0.75 + 0.25 * warm), b * 0.85, b * (1 - 0.3 * warm)], i * 3);
    size[i] = 1.8 + 1.8 * mag;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('size', new THREE.BufferAttribute(size, 1));
  const m = new THREE.ShaderMaterial({ uniforms: { uPx: pxScale }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: 'attribute vec3 color; attribute float size; uniform float uPx; varying vec3 vC; void main() { vC = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = max(size * uPx, 1.0); }',
    fragmentShader: 'varying vec3 vC; void main() { float d = length(gl_PointCoord - 0.5); gl_FragColor = vec4(vC * smoothstep(0.5, 0.1, d), 1.0); }' });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = -10;
  return p;
}

// 把軌跡取樣 { meta: { samples, t0, dt }, data } 寫進帶子的頂點；推演沙盒每次取樣後重寫
export function fillTrail(g, { meta: { samples: N, t0, dt }, data }, body) {
  const pos = g.attributes.position, tan = g.attributes.tangent3, info = g.attributes.info;
  const p = (i, k) => data[(Math.min(Math.max(i, 0), N - 1) * N_BODY + body) * 3 + k];
  for (let i = 0; i < N; i++) for (let s = 0; s < 2; s++) {
    for (let k = 0; k < 3; k++) { pos.array[i * 6 + s * 3 + k] = p(i, k); tan.array[i * 6 + s * 3 + k] = (p(i + 1, k) - p(i - 1, k)) / dt; }
    info.array[i * 4 + s * 2] = t0 + i * dt;
    info.array[i * 4 + s * 2 + 1] = s * 2 - 1;
  }
  pos.needsUpdate = tan.needsUpdate = info.needsUpdate = true;
}

// 一個天體的整段軌跡：面向鏡頭的帶子，頂點只建一次；「過去 TRAIL 單位漸淡」由著色器依 uT 決定，切掉的位置剛好在天體上
export function makeTrail(track, body, color, shared) {
  const N = track.meta.samples, idx = new Uint32Array((N - 1) * 6);
  for (let i = 0; i < N - 1; i++) idx.set([2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2], i * 6);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 6), 3));
  g.setAttribute('tangent3', new THREE.BufferAttribute(new Float32Array(N * 6), 3));
  g.setAttribute('info', new THREE.BufferAttribute(new Float32Array(N * 4), 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  fillTrail(g, track, body);
  const m = new THREE.ShaderMaterial({
    uniforms: { ...shared, uColor: { value: new THREE.Color(...color) } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    // 在視空間展開線寬：不做透視除法，跟隨行星時軌跡穿過鏡頭後方也不會翻面
    vertexShader: `attribute vec3 tangent3; attribute vec2 info; uniform float uPixel; varying float vT, vS;
      void main() { vec4 v = modelViewMatrix * vec4(position, 1.0); vec3 side = cross(normalize((modelViewMatrix * vec4(tangent3, 0.0)).xyz), normalize(v.xyz));
        v.xyz += side / max(length(side), 0.15) * info.y * uPixel * max(-v.z, 0.0); vT = info.x; vS = info.y; gl_Position = projectionMatrix * v; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uT, uFull, uStart; varying float vT, vS;
      void main() { float age = uT - vT, tail = age < 0.0 ? 0.0 : pow(max(1.0 - age / ${TRAIL.toFixed(2)}, 0.0), 1.6);
        float a = max(tail * 0.8, vT >= uStart ? uFull * 0.13 : 0.0); if (a < 0.002) discard;
        gl_FragColor = vec4(uColor * a * smoothstep(1.0, 0.4, abs(vS)), 1.0); }` });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  return mesh;
}

// 太陽表面的顯示亮度（模擬器）：只由溫度決定，與行星位置無關；大小另由半徑表現。
// 表面亮度 ∝ T⁴，可輸入的 1000~40000 K 相差 256 萬倍，螢幕顯示不了，因此取冪次壓縮：T_RANGE 的兩端對應 SHOWN 的兩端，
// 中間在對數座標上是直線（顯示亮度 ∝ T^0.58 ∝ 表面亮度^0.145，溫度加倍時 1.50 倍），範圍內沒有截斷。
// SHOWN 是相對亮度（Rec.709），依實測的螢幕反應選定：再高會進入 tone mapping 的飽和區（日面 8 位元亮度 > 240），再低則常見的太陽偏暗。
// 增益要除以顏色本身的亮度：正規化後的黑體色，40000 K 的藍只有 7400 K 的約 6 成亮，不補償時較熱的太陽反而較暗。
// 電影版與其沙盒沿用行星處照度的寫法（畫面已定案）
const SHOWN = [0.2, 1.7], SHOWN_POW = Math.log(SHOWN[1] / SHOWN[0]) / Math.log(T_RANGE[1] / T_RANGE[0]);
export const surfaceGain = (T) => {
  const [r, g, b] = blackbody(T);
  return SHOWN[0] * Math.pow(T / T_RANGE[0], SHOWN_POW) / (0.2126 * r + 0.7152 * g + 0.0722 * b);
};

export function makeSun(color, radius) {
  const u = { uColor: { value: new THREE.Color(...color) }, uGain: { value: 1 }, uTime: { value: 0 } }, g = new THREE.Group();
  const uR = { value: radius * 7 }, core = new THREE.Mesh(new THREE.SphereGeometry(radius, 48, 32), new THREE.ShaderMaterial({ uniforms: u,
    vertexShader: 'varying vec3 vN, vV, vP; void main() { vP = normalize(position); vec4 v = modelViewMatrix * vec4(position, 1.0); vN = normalMatrix * normal; vV = -v.xyz; gl_Position = projectionMatrix * v; }',
    // 臨邊昏暗＋緩慢翻動的米粒組織
    fragmentShader: `uniform vec3 uColor; uniform float uGain, uTime; varying vec3 vN, vV, vP;
      void main() { float mu = max(dot(normalize(vN), normalize(vV)), 0.0); vec3 q = vP * 9.0; float n = 0.0, a = 0.5;
        for (int i = 0; i < 4; i++) { q += sin(q.yzx * 1.3 + uTime * 0.25); n += a * sin(q.x) * sin(q.y) * sin(q.z); q *= 1.9; a *= 0.6; }
        gl_FragColor = vec4(mix(uColor * uColor, uColor, mu) * (0.45 + 0.55 * mu) * (1.0 + 0.45 * n) * uGain * 2.2, 1.0); }` }));
  g.add(core);
  // 光暈：面向鏡頭的加法圓盤，畫在本體之外
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: { ...u, uR },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: 'uniform float uR; varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0) + vec4(position.xy * uR, 0.0, 0.0)); }',
    fragmentShader: 'uniform vec3 uColor; uniform float uGain; varying vec2 vP; void main() { float r = length(vP), e = max(1.0 - r, 0.0); gl_FragColor = vec4(uColor * uGain * e * e * 0.05 / (r * r + 0.03), 1.0); }' }));
  halo.frustumCulled = false;
  g.add(halo);
  g.userData.gain = u.uGain;
  g.userData.time = u.uTime;
  g.userData.color = u.uColor;
  g.userData.setScale = (k) => { core.scale.setScalar(k); uR.value = radius * 7 * k; };
  return g;
}

// 行星：受三顆太陽照明（照度取自時間軸）；附觀測者的天頂箭頭與地平面圓盤
export function makePlanet(colors) {
  const g = new THREE.Group();
  const u = { uDir: { value: [0, 1, 2].map(() => new THREE.Vector3()) }, uLit: { value: colors.map(() => new THREE.Vector3()) } };
  g.add(new THREE.Mesh(new THREE.SphereGeometry(R_PLANET, 40, 24), new THREE.ShaderMaterial({ uniforms: u,
    vertexShader: 'varying vec3 vN; void main() { vN = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uDir[3]; uniform vec3 uLit[3]; varying vec3 vN; void main() { vec3 n = normalize(vN), c = vec3(0.05, 0.08, 0.09);
      for (int i = 0; i < 3; i++) c += uLit[i] * max(dot(n, uDir[i]), 0.0); gl_FragColor = vec4(c * vec3(0.75, 0.6, 0.45), 1.0); }` })));
  const obs = new THREE.Group(), mat = (color, opacity) => new THREE.MeshBasicMaterial({ color, opacity, transparent: true, side: THREE.DoubleSide, depthWrite: false });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.045, 48), mat(0x3fbf9f, 0.12)), ring = new THREE.Mesh(new THREE.RingGeometry(0.0435, 0.045, 64), mat(0x6fffd8, 0.9));
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.0009, 0.0009, 0.05, 8), mat(0x9fffe6, 1)), tip = new THREE.Mesh(new THREE.ConeGeometry(0.0035, 0.01, 12), mat(0x9fffe6, 1));
  for (const o of [disc, ring]) { o.rotation.x = -Math.PI / 2; o.position.y = R_PLANET; }
  stem.position.y = R_PLANET + 0.025;
  tip.position.y = R_PLANET + 0.055;
  obs.add(disc, ring, stem, tip);
  g.add(obs);
  g.userData = { u, obs };
  return g;
}

// 文字標籤：固定像素大小，在後製之後直接畫到畫布（不受曝光與 bloom 影響，錄影也錄得到）。anchor：文字框上對準天體的點
export function makeLabel(text, color, px, anchor) {
  const K = 2, c = document.createElement('canvas'), x = c.getContext('2d'), font = `500 ${px * K}px "PingFang TC", "Noto Sans TC", system-ui, sans-serif`;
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
  map.colorSpace = THREE.SRGBColorSpace;
  map.minFilter = THREE.LinearFilter;   // 2:1 縮小剛好取平均；mipmap 會讓小字發糊
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthTest: false, toneMapped: false }));
  s.center.set(...anchor);
  s.userData.size = [c.width / K, c.height / K];
  return s;
}

// 純太空舞台（不依賴預計算 orbits.bin）：供三體模擬器與 createSpace 共用。
export function createSpaceStage({ renderer, canvas, W, H, rSun = 0.02, fps = 30, centerVec = [0, 0, 0] }) {
  const scene = new THREE.Scene(), overlay = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const camera = new THREE.PerspectiveCamera(40, W / H, 0.005, 300), flat = new THREE.OrthographicCamera(0, W, H, 0, -1, 1);
  const uPx = { value: 1 }, trail = { uT: { value: 0 }, uFull: { value: 0 }, uStart: { value: 0 }, uPixel: { value: 0 } };
  const stars = makeStars(uPx);
  scene.add(stars);
  let source = null;   // { group, bodies, labels, center, update(dt) }

  const { composer, lens, bloom } = makeComposer(renderer, scene, camera, W * renderer.getPixelRatio(), H * renderer.getPixelRatio());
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
  const center = new THREE.Vector3(...centerVec), focus = new THREE.Vector3(), p = new THREE.Vector3();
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
    for (const l of [...extraOverlays, ...(source?.labels ?? [])]) l.scale.set(l.userData.size[0] * s, l.userData.size[1] * s, 1);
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
  const syncFollow = () => { const b = document.querySelector('#follow'); if (b) b.textContent = follow ? '對準質心 (F)' : '跟隨行星 (F)'; };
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
      p.copy(camera.position).sub(focus).setLength(zoom.from * Math.pow(zoom.to / zoom.from, zoom.s * zoom.s * (3 - 2 * zoom.s)));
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
    const { autoClear } = renderer;
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.render(overlay, flat);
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
    scene, overlay, camera, controls, composer, trail, center, rSun, extraOverlays,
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

export async function createSpace({ dir, tl, renderer, canvas, W, H }) {
  const orbits = await Orbits.load(dir), { meta } = orbits, range = tl.meta.t_sim;
  if (meta.t_sim.some((t, i) => Math.abs(t - range[i]) > 1e-6))
    throw new Error(`orbits.json 的時間窗 ${meta.t_sim} 與 timeline.json 的 ${range} 不同：請重跑 sim/orbits.py`);

  const stage = createSpaceStage({ renderer, canvas, W, H, rSun: meta.r_sun, fps: tl.meta.fps, centerVec: meta.center });
  const { scene, overlay, camera, controls, composer, trail } = stage;
  trail.uStart.value = range[0];
  const colors = tl.meta.sun_colors;
  const suns = colors.map((c) => makeSun(c, meta.r_sun * SUN_SCALE)), planet = makePlanet(colors), bodies = [...suns, planet];
  const data = new THREE.Group();   // 資料播放的物件；推演沙盒期間整組隱藏
  data.add(...bodies, ...bodies.map((_, i) => makeTrail(orbits, i, colors[i] ?? PLANET_COLOR, trail)));
  scene.add(data);
  const css = (c) => `#${new THREE.Color(...c).lerp(new THREE.Color(1, 1, 1), 0.35).getHexString()}`;
  const labels = [...colors.map((c, i) => makeLabel(`太陽 ${'ABC'[i]}`, css(c), 14, [-0.25, -0.35])), makeLabel('三體星', css(PLANET_COLOR), 14, [1.35, 1.1])];
  const note = makeLabel(`太陽大小放大 ${SUN_SCALE} 倍，三體星為示意大小；綠色圓盤＝觀測者的地平面，箭頭＝天頂`, '#a9a49c', 12, [0, 0]);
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
    update, setFollow: stage.setFollow, setFull, setSource, trail, meta, orbits, bodies, camera, controls, composer, state,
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
