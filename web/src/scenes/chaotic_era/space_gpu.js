// 太空視角（WebGPU）：背景星空、太陽本體與光暈、行星三日照明、軌道帶、文字標籤與後製（TSL／NodeMaterial）。
// 天體位置由場景透過 setSource 提供；常數與 CPU 輔助函式在 space_data.js。
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, attribute, varying, varyingProperty, storage, vertexIndex, renderGroup, float, uint, vec2, vec3, vec4, dot, cross, sin, min, max, pow, mix, abs,
  smoothstep, Discard, If, positionGeometry, normalGeometry, positionView, normalView,
  modelViewMatrix, cameraProjectionMatrix, viewportSize,
} from 'three/tsl';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { makePostGPU } from '../../engine/post_gpu.js';
import { TRAIL, TRAIL_STRIDE, TrailRing } from './space_data.js';

const PLANET = 3;
const R_PLANET = 0.015;
const TRAIL_PX = 2.4;
// 起始視角：方向固定；距離由 fit() 依軌跡範圍與畫面空位決定，沒有軌跡資料時為 HOME_DIST
const HOME = new THREE.Vector3(0.55, 0.62, 1).normalize();
const HOME_X = new THREE.Vector3(0, 1, 0).cross(HOME).normalize();
const HOME_Y = HOME.clone().cross(HOME_X);
const HOME_DIST = 5.6;
const MAX_DIST = 220;      // 鏡頭最遠的距離：比 far（300）近，注視點後方 80 單位內的天體不會被裁掉
const FIT_PAD = 26;        // 軌跡與可用區域邊緣的間距（px），留給光暈與標籤
const HALO = 7;            // 光暈半徑是日面的幾倍
const HALO_SPAN = 0.2;     // 自動取景時，最大一顆太陽的光暈直徑不超過畫面邊長（長寬的幾何平均）的這個比例；再近光暈會蓋過軌跡
// 標籤在天體的四個方位 [x, y]：右上、左下、左上、右下。重疊時換到下一個空的位置
const LABEL_SLOTS = [[1, 1], [-1, -1], [-1, 1], [1, -1]];
const LABEL_OFF = 1.15;    // 標籤最近的角離天體中心 1.15√2 ≈ 1.6 倍日面半徑（另加 LABEL_GAP），避開日面與最亮的內圈光暈
const LABEL_GAP = 6;       // 標籤與別的標籤、日面的間距小於此值（px）時隨間距淡出，貼齊時完全透明
const LABEL_FADE = 0.15;   // 淡入淡出的秒數
const FOLLOW_DIST = 0.9;
const EASE = 0.8;

const mulberry = (a) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// WebGPU 硬體點圖元固定為 1 px，改用 InstancedBufferGeometry 螢幕對齊四邊形畫出指定的星點尺寸與柔邊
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

// 四條軌跡共用的資料：取樣環（storage buffer）與時間。共用的 uniform 放 renderGroup，每次 render 更新一次。
// samples 為取樣數，dt 為取樣間隔。CPU 端每次取樣呼叫 ring.push，並更新 uOldest、uT0（最舊取樣的時間）、uT（目前時間）
export function makeTrailSourceGPU(samples, dt) {
  const attr = new THREE.StorageBufferAttribute(new Float32Array(samples * TRAIL_STRIDE), 4);
  const buffer = storage(attr, 'vec4').toReadOnly();
  const uOldest = uniform(0, 'uint').setGroup(renderGroup);
  const uT0 = uniform(0.0).setGroup(renderGroup);
  const uT = uniform(0.0).setGroup(renderGroup);
  // 第 body 個天體（uint 節點）帶子的第 index 個頂點：每個取樣兩個，偶數在 −1 側、奇數在 +1 側。切線是前後取樣的差，兩端夾住
  const vertex = (index, body) => {
    const i = index.shiftRight(uint(1)).toVar();
    const at = (k) => buffer.element(uOldest.add(k).mod(uint(samples)).mul(uint(TRAIL_STRIDE / 4)).add(body)).xyz;
    return {
      position: at(i),
      tangent: at(min(i.add(uint(1)), uint(samples - 1))).sub(at(max(i, uint(1)).sub(uint(1)))).div(dt),
      time: uT0.add(float(i).mul(dt)),
      side: float(index.bitAnd(uint(1))).mul(2.0).sub(1.0),
    };
  };
  return { ring: new TrailRing(attr), samples, uOldest, uT0, uT, vertex };
}

// source：makeTrailSourceGPU 的回傳值；uPixel：各條軌跡共用的線寬
export function makeTrailGPU(source, body, color, uPixel) {
  const { samples: N, ring, uT } = source;
  const idx = new Uint32Array((N - 1) * 6);
  for (let i = 0; i < N - 1; i++) idx.set([2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 1, 2 * i + 3, 2 * i + 2], i * 6);
  const g = new THREE.BufferGeometry();
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  // 沒有 position 屬性：three 排序透明物件時要的包圍球改由取樣環算（只在第一次畫時算一次）
  g.computeBoundingSphere = () => {
    g.boundingSphere = new THREE.Sphere().setFromPoints(Array.from({ length: N }, (_, i) => new THREE.Vector3().fromArray(ring.data, ring.offset(i) + body * 4)));
  };

  const uColor = uniform(new THREE.Color(...color));
  const uBody = uniform(body, 'uint');   // 不寫成常數：四條軌跡的著色器相同，才能共用 pipeline
  const vT = varyingProperty('float', 'vTrailT');
  const vS = varyingProperty('float', 'vTrailS');

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  mat.vertexNode = Fn(() => {
    const p = source.vertex(vertexIndex, uBody);
    vT.assign(p.time);
    vS.assign(p.side);
    const v = modelViewMatrix.mul(vec4(p.position, 1.0)).toVar();
    const tanV = modelViewMatrix.mul(vec4(p.tangent, 0.0)).xyz.normalize();
    const side = cross(tanV, v.xyz.normalize());
    v.xyz.addAssign(side.div(max(side.length(), 0.15)).mul(p.side).mul(uPixel).mul(max(v.z.negate(), 0.0)));
    return cameraProjectionMatrix.mul(v);
  })();
  mat.fragmentNode = Fn(() => {
    const age = uT.sub(vT);
    const tail = age.lessThan(0.0).select(
      float(0.0),
      pow(max(float(1.0).sub(age.div(TRAIL)), 0.0), 1.6),
    );
    const a = tail.mul(0.8);
    If(a.lessThan(0.002), () => { Discard(); });
    return vec4(uColor.mul(a).mul(smoothstep(1.0, 0.4, abs(vS))), 1.0);
  })();
  mat.uniforms = { uColor };

  const mesh = new THREE.Mesh(g, mat);
  mesh.frustumCulled = false;
  return mesh;
}

export function makeSunGPU(color, radius) {
  const uColor = uniform(new THREE.Color(...color));
  const uGain = uniform(1.0);
  const uTime = uniform(0.0);
  const uR = uniform(radius * HALO);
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
  g.userData.radius = radius;
  g.userData.setScale = (k) => { core.scale.setScalar(k); uR.value = radius * HALO * k; g.userData.radius = radius * k; };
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

  g.userData = { radius: R_PLANET, u: { uDir: { value: dirVecs }, uLit: { value: litVecs } } };
  return g;
}

// slot：偏好的方位，LABEL_SLOTS 之一
export function makeLabelGPU(text, color, px, slot) {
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
  s.userData.size = [c.width / K, c.height / K];
  s.userData.slots = [slot, ...LABEL_SLOTS.filter((q) => q.join() !== slot.join())];
  s.userData.slot = slot;
  return s;
}

// 標籤互不重疊，也不壓到任何太陽的日面：依序為太陽 A、B、C、三體星，後面的讓前面的。讓位時先淡出、在看不見時換位置、再淡入，所以不會跳動。
// fresh：不經淡入直接到位（換軌道、重設視角的第一幀）
// 標籤的 userData.disc 為所屬天體畫出的半徑（px）；discs 為畫面上的日面 [x, y, r]
const boxOf = (l, [sx, sy] = l.userData.slot) => {
  const { x: w, y: h } = l.scale, d = l.userData.disc * LABEL_OFF + LABEL_GAP;
  const x = l.position.x + (sx > 0 ? d : -d - w), y = l.position.y + (sy > 0 ? d : -d - h);
  return [x, y, x + w, y + h];
};
const discGap = (b, [x, y, r]) => Math.hypot(Math.max(b[0] - x, x - b[2], 0), Math.max(b[1] - y, y - b[3], 0)) - r;
const gapOf = (a, b) => Math.max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]);
function placeLabels(labels, discs, dt, w, h, fresh) {
  const shown = labels.filter((l) => l.visible);
  for (const l of labels) {
    if (!l.visible) l.material.opacity = 0;
    if (fresh) l.userData.slot = l.userData.slots[0];
  }
  shown.forEach((l, i) => {
    const before = shown.slice(0, i);
    const room = (slot) => { const b = boxOf(l, slot); return Math.min(...before.map((o) => gapOf(b, boxOf(o))), ...discs.map((q) => discGap(b, q))); };
    const inside = (slot) => { const b = boxOf(l, slot); return b[0] >= 0 && b[1] >= 0 && b[2] <= w && b[3] <= h; };
    const old = l.material.opacity, now = l.userData.slot;
    let want = 1;
    if (room(now) < LABEL_GAP || !inside(now)) {
      const free = l.userData.slots.find((s) => room(s) >= LABEL_GAP + 2 && inside(s));
      if (free && !(fresh || old < 0.02)) want = 0;
      else if (free) l.userData.slot = free;
      else if (room(now) <= 0) want = 0;
    }
    let a = fresh ? want : old + THREE.MathUtils.clamp(want - old, -dt / LABEL_FADE, dt / LABEL_FADE);
    const box = boxOf(l);
    for (const o of before) {
      const { opacity } = o.material, gap = gapOf(box, boxOf(o));
      if (opacity > 0.02) a = Math.min(a, gap <= 0 ? 0 : 1 - opacity * Math.max(1 - gap / LABEL_GAP, 0));
    }
    for (const q of discs) a = Math.min(a, Math.max(discGap(box, q) / LABEL_GAP, 0));
    // 換到新位置後，等後面的標籤讓開才淡入
    if (!fresh && old < 0.02 && shown.slice(i + 1).some((o) => o.material.opacity > 0.02 && gapOf(box, boxOf(o)) <= 0)) a = 0;
    l.material.opacity = a;
    l.center.set((l.position.x - box[0]) / l.scale.x, (l.position.y - box[1]) / l.scale.y);
  });
  for (const l of shown) l.visible = l.material.opacity > 0.02;
}

export function createSpaceStageGPU({ renderer, canvas, W, H, fps = 30 }) {
  const scene = new THREE.Scene();
  const overlay = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const camera = new THREE.PerspectiveCamera(40, W / H, 0.005, 300);
  const flat = new THREE.OrthographicCamera(0, W, H, 0, -1, 1);

  const uPx = uniform(1.0);
  const uPixel = uniform(0.0).setGroup(renderGroup);   // 軌跡線寬，四條共用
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
  const center = new THREE.Vector3();
  const focus = new THREE.Vector3();
  const p = new THREE.Vector3();
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(HOME, HOME_DIST);

  // zoom：進行中的鏡頭移動。pan：連同畫面偏移移到起始視角；auto：不是使用者要求的，使用者一動鏡頭就停止
  let follow = false, k = 0, zoom = null, w = W, h = H;
  let extent = null, touched = false, fresh = true;   // touched：使用者自己轉動或縮放過，之後不再自動調整鏡頭
  let home = { dist: HOME_DIST, x: 0, y: 0 };   // 起始視角的距離，與注視點偏離畫面中央的比例（向右、向下為正）
  const shift = { x: 0, y: 0 };
  controls.addEventListener('start', () => { touched = true; if (zoom?.auto) zoom = null; });
  const applyShift = () => { camera.setViewOffset(w, h, -shift.x * w, -shift.y * h, w, h); };

  // 起始視角：把軌跡範圍放進沒有被介面遮住的區域。source.extent() 為 { suns, planet, radius }，前兩者是相對質心的點 [x, y, z, …]；
  // source.clearRect(半寬, 半高) 回傳最適合這個形狀的空位 { x, y, w, h }（px），沒有時用整個畫面。
  // 三顆太陽一定放得下；行星常飛得很遠，只在不超過 HOME_DIST 時才為它拉遠
  function fit() {
    if (!extent) return;
    const { suns, planet, radius } = extent;
    let ax = 0, ay = 0;
    for (let i = 0; i < suns.length; i += 3) { p.fromArray(suns, i); ax = Math.max(ax, Math.abs(p.dot(HOME_X))); ay = Math.max(ay, Math.abs(p.dot(HOME_Y))); }
    const r = source.clearRect?.(ax + radius, ay + radius) ?? { x: 0, y: 0, w, h };
    const f = h / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));   // 距離 1 時，單位長度的像素數 × 2
    const fx = f / Math.max(r.w - 2 * FIT_PAD, 20), fy = f / Math.max(r.h - 2 * FIT_PAD, 20);
    const reach = (points) => {
      let d = 0;
      for (let i = 0; i < points.length; i += 3) {
        p.fromArray(points, i);
        d = Math.max(d, p.dot(HOME) + Math.max((Math.abs(p.dot(HOME_X)) + radius) * fx, (Math.abs(p.dot(HOME_Y)) + radius) * fy));
      }
      return d;
    };
    const glow = HALO * radius * f / (HALO_SPAN * Math.sqrt(w * h));
    const dist = suns.length ? Math.min(Math.max(reach(suns), Math.min(reach(planet), HOME_DIST), glow), MAX_DIST) : HOME_DIST;
    controls.maxDistance = Math.min(Math.max(25, dist * 1.5), MAX_DIST);
    home = { dist, x: (r.x + r.w / 2) / w - 0.5, y: (r.y + r.h / 2) / h - 0.5 };
  }
  const goHome = () => {
    zoom = null;
    camera.position.copy(controls.target).addScaledVector(HOME, home.dist);
    Object.assign(shift, { x: home.x, y: home.y });
    applyShift();
  };
  // 可用區域改變（開關面板、介面就緒）：使用者沒動過鏡頭才重新對準，instant 為 false 時平滑移動
  const refit = (instant = false) => {
    if (touched) return;
    fit();
    if (follow) return;   // 跟隨行星時不動鏡頭，結束跟隨再移到新的取景
    if (instant) { goHome(); fresh = true; return; }
    zoom = { s: 0, from: camera.position.distanceTo(controls.target), to: home.dist, x: shift.x, y: shift.y, pan: true, auto: true };
  };

  function layout() {
    camera.aspect = w / h;
    applyShift();
    Object.assign(flat, { right: w, top: h });
    flat.updateProjectionMatrix();
    uPx.value = h / 1080 * renderer.getPixelRatio();
    uPixel.value = TRAIL_PX * Math.max(h, 720) / 1080 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / h;
    const s = Math.max(h / 1080, 0.85);
    for (const l of source?.labels ?? []) {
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
    zoom = { s: 0, from: camera.position.distanceTo(controls.target), to: on ? FOLLOW_DIST : home.dist, x: shift.x, y: shift.y, pan: !on && !touched };
  };
  const syncFollow = () => {
    const b = document.querySelector('#follow');
    if (b) b.innerHTML = `${follow ? '對準質心' : '跟隨行星'}<kbd> (F)</kbd>`;
  };
  const resetView = () => {
    stopInertia();
    follow = false; k = 0; touched = false; fresh = true;
    extent = source?.extent?.() ?? null;
    fit();
    controls.target.copy(source?.center ?? center);
    goHome();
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
      const e = zoom.s * zoom.s * (3 - 2 * zoom.s);
      p.copy(camera.position).sub(focus).setLength(zoom.from * Math.pow(zoom.to / zoom.from, e));
      camera.position.copy(focus).add(p);
      if (zoom.pan) {
        shift.x = THREE.MathUtils.lerp(zoom.x, home.x, e);
        shift.y = THREE.MathUtils.lerp(zoom.y, home.y, e);
        applyShift();
      }
      if (zoom.s === 1) zoom = null;
    }
    controls.update(dt);
    camera.updateMatrixWorld();
    stars.position.copy(camera.position);

    renderer.toneMappingExposure = 1;
    lens.uniforms.uTime.value = frame / fps;
    composer.render();

    const discs = [];
    shown.forEach((b, i) => {
      // 畫出的半徑：透視下偏離畫面光軸的球會拉長，取長軸
      p.copy(b.position).applyMatrix4(camera.matrixWorldInverse);
      const disc = b.userData.radius * h / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.max(-p.z, camera.near) * Math.hypot(1, p.x / p.z, p.y / p.z);
      const front = p.z < 0;
      tags[i].userData.disc = disc;
      p.copy(b.position).project(camera);
      tags[i].visible = b.visible && p.z < 1 && Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1;
      tags[i].position.set(Math.round((p.x * 0.5 + 0.5) * w), Math.round((p.y * 0.5 + 0.5) * h), 0);
      if (i !== PLANET && b.visible && front) discs.push([tags[i].position.x, tags[i].position.y, disc]);
    });
    placeLabels(tags, discs, dt, w, h, fresh);
    fresh = false;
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
    fresh = true;
    layout();
  }

  return {
    scene, overlay, camera, controls, composer, bloom, lens, uPixel,
    layout, stopInertia, setFollow, syncFollow, resetView, refit, renderWith, setSource,
    update(frame, dt) {
      if (!source) return;
      source.update(dt);
      renderWith(frame, dt, source.bodies, source.labels);
    },
    setActive(on) {
      controls.enabled = on;
      if (!on) stopInertia();
    },
    resize(nw, nh) { w = nw; h = nh; composer.setSize(w, h); layout(); refit(true); },
    bindUI() {
      const fb = document.querySelector('#follow');
      const toggleF = () => { setFollow(!follow); syncFollow(); };
      if (fb) fb.onclick = toggleF;
      addEventListener('keydown', (e) => {
        if (!controls.enabled || e.repeat || e.target.matches?.('input:not([type=range]), textarea, select')) return;
        if (e.code === 'KeyF') toggleF();
      });
    },
    get source() { return source; },
  };
}
