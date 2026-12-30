// 亂紀元原著細節動態效果（純確定性：只依 frame／time／state，錄影可逐像素重現）：
//   C2. 三階段極寒降雪粒子（水雪 → 厚重暗色二氧化碳乾冰雪 → 淡藍透明固態氧氮雲母雪）
//   C4 + C8. 恆紀元夜晚遠方篝火／城鎮微光，以及金字塔基座洞門火炬
//   C7. 巨日酷熱時湖泊蒸發升起的雪白水蒸氣雲
import * as THREE from 'three';

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smoothstep = (x, a, b) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// C2：三階段極寒降雪權重 { water, dryIce, mica, total }（對應第 4 章 L493-L497）
//   水雪：temp -0.32..-0.78；二氧化碳乾冰雪：-0.72..-1.04；固態氧氮雲母雪：-0.96..-1.14，極低溫大氣凝結後轉稀
export function snowWeights(temp) {
  const c = -temp;
  const water = smoothstep(c, 0.32, 0.52) * (1 - smoothstep(c, 0.72, 0.88));
  const dryIce = smoothstep(c, 0.70, 0.84) * (1 - smoothstep(c, 0.98, 1.10));
  const mica = smoothstep(c, 0.94, 1.04) * (1 - 0.82 * smoothstep(c, 1.12, 1.24));
  return { water, dryIce, mica, total: clamp01(water + dryIce + mica) };
}

// C4：恆紀元夜晚遠方篝火強度（只於 t < stableEnd 的夜晚點亮，進亂紀元即熄滅）
export function campfireStrength(t, stableEnd, night) {
  const era = 1 - smoothstep(t, stableEnd - 0.15, stableEnd + 0.08);
  return era * smoothstep(night, 0.18, 0.65);
}

// C8：金字塔洞門火炬強度（常溫至輕寒夜裡亮著，極寒真空或酷熱烈焰時熄滅）
export function torchStrength(night, temp) {
  return smoothstep(night, 0.12, 0.55) * (1 - smoothstep(-temp, 0.90, 1.12)) * (1 - smoothstep(temp, 0.55, 0.78));
}

// C7：湖泊蒸發水蒸氣雲強度（巨日酷熱 temp > 0.25 升起）
export function steamStrength(temp) {
  return smoothstep(temp, 0.24, 0.62);
}

function makeGlowTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d'), grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.24, 'rgba(255,255,255,0.62)');
  grd.addColorStop(0.58, 'rgba(255,255,255,0.14)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// ---------------------------------------------------------------- C2 三階段降雪
const SNOW_COUNT = 2800;
const BOX_XZ = 40, BOX_Y = 22;

function createSnow(scene) {
  const pos = new Float32Array(SNOW_COUNT * 3);
  const rnd = new Float32Array(SNOW_COUNT * 3);
  let s = 137137;
  const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < SNOW_COUNT; i++) {
    pos[i * 3] = (next() - 0.5) * BOX_XZ;
    pos[i * 3 + 1] = next() * BOX_Y;
    pos[i * 3 + 2] = (next() - 0.5) * BOX_XZ;
    rnd[i * 3] = next();       // 大小與速度變異
    rnd[i * 3 + 1] = next();   // 飄動相位
    rnd[i * 3 + 2] = next();   // 雲母閃爍頻率
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 3));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: {
      uCam: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uStage: { value: new THREE.Vector4() },   // x = water, y = dryIce, z = mica, w = total
      uHeight: { value: 1080 },
      uLight: { value: new THREE.Vector3(0.4, 0.45, 0.55) },
      uKnee: { value: 1 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aRnd;
      uniform vec3 uCam;
      uniform float uTime, uHeight;
      uniform vec4 uStage;
      varying vec3 vRnd;
      varying float vFade;
      void main() {
        float spd = mix(1.45, 3.2, uStage.y) * mix(1.0, 0.72, uStage.z) * (0.75 + 0.5 * aRnd.x);
        float sway = (0.85 - 0.5 * uStage.y) * (0.5 + 0.5 * aRnd.x);
        vec3 p = position;
        p.y -= uTime * spd;
        p.x += sin(uTime * 0.9 + aRnd.y * 6.283) * sway + uTime * 0.7;
        p.z += cos(uTime * 0.7 + aRnd.z * 6.283) * sway;
        // 捲回鏡頭周圍的固定世界盒（鏡頭移動時雪花保持世界座標連貫，不跟著鏡頭瞬移）
        vec3 rel = mod(p - uCam + vec3(${(BOX_XZ * 0.5).toFixed(1)}, 2.0, ${(BOX_XZ * 0.5).toFixed(1)}), vec3(${BOX_XZ.toFixed(1)}, ${BOX_Y.toFixed(1)}, ${BOX_XZ.toFixed(1)}))
          - vec3(${(BOX_XZ * 0.5).toFixed(1)}, 2.0, ${(BOX_XZ * 0.5).toFixed(1)});
        vec3 wp = uCam + rel;
        vec4 mv = modelViewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mv;
        float dist = max(-mv.z, 0.5);
        // 乾冰雪片較大較厚重、氧氮雲母雪較薄細；螢幕尺寸嚴格封頂 ≤ 6.5 px，不致混成星點大光斑
        float sz = (0.042 + 0.032 * uStage.y - 0.008 * uStage.z) * (0.7 + 0.6 * aRnd.x);
        gl_PointSize = clamp(sz * uHeight / dist, 1.2, 6.5 * (uHeight / 1080.0));
        vRnd = aRnd;
        // 離鏡頭太近（< 1.8 m）與遠端盒緣淡出，不貼臉也不露邊界
        vFade = smoothstep(1.6, 3.8, dist) * smoothstep(${(BOX_XZ * 0.5).toFixed(1)}, ${(BOX_XZ * 0.34).toFixed(1)}, length(rel.xz))
          * smoothstep(-0.3, 0.6, wp.y);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec4 uStage;
      uniform float uTime, uKnee;
      uniform vec3 uLight;
      varying vec3 vRnd;
      varying float vFade;
      void main() {
        vec2 q = gl_PointCoord - 0.5;
        float r = length(q);
        if (r > 0.5) discard;
        // 水雪：柔白圓片；乾冰：厚重灰暗凝塊；氧氮：薄透淡藍雲母片（隨相位微閃）
        float glint = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(uTime * (3.0 + 4.0 * vRnd.z) + vRnd.y * 25.0), 4.0);
        vec3 cWater = vec3(0.88, 0.92, 0.98) * max(uLight, vec3(0.14 * uKnee));
        vec3 cDry = vec3(0.11, 0.13, 0.17) * max(uLight * 0.6, vec3(0.08 * uKnee));
        vec3 cMica = vec3(0.55, 0.80, 1.0) * (0.28 + 0.62 * glint) * max(uLight * 0.9, vec3(0.20 * uKnee));
        float wSum = max(uStage.x + uStage.y + uStage.z, 1e-4);
        vec3 col = (cWater * uStage.x + cDry * uStage.y + cMica * uStage.z) / wSum;
        float shape = mix(smoothstep(0.5, 0.12, r), smoothstep(0.5, 0.25, r), uStage.y);
        float alpha = shape * vFade * uStage.w * mix(0.58, 0.82, uStage.y) * mix(1.0, 0.55, uStage.z);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
      }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.name = 'NovelSnow';
  pts.frustumCulled = false;
  pts.renderOrder = 4;
  scene.add(pts);
  return { pts, mat };
}

// ---------------------------------------------------------------- C4 + C8 篝火與金字塔洞門火炬
function createFires(scene, meta, glowTex) {
  const novel = meta.novel ?? {};
  const TORCH_COL = new THREE.Color(1.0, 0.44, 0.09);
  const FIRE_COL = new THREE.Color(1.0, 0.36, 0.06);
  const makeList = (coords, col, baseSize, gain) => (coords ?? []).map((p, k) => {
    const m = new THREE.SpriteMaterial({
      map: glowTex, color: col.clone(), blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const sp = new THREE.Sprite(m);
    sp.position.set(p[0], p[1], p[2]);
    sp.renderOrder = 3;
    scene.add(sp);
    return { sp, col, baseSize, gain, ph: k * 2.37 + 0.5 };
  });
  return {
    torches: makeList(novel.torches, TORCH_COL, 5.2, 6.5),
    campfires: makeList(novel.campfires, FIRE_COL, 3.2, 4.2),
  };
}

// ---------------------------------------------------------------- C7 湖泊蒸發水蒸氣雲
function createLakeSteam(scene, meta) {
  const lake = meta.novel?.lake;
  if (!lake) return null;
  const [cx, cy, cz] = lake.center;
  const N = 7;
  const base = [], dat = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + 0.4, r = (i === 0 ? 0.0 : 0.35 + 0.38 * ((i * 0.618) % 1));
    const x = cx + Math.cos(a) * lake.rx * r;
    const z = cz + Math.sin(a) * lake.ry * r;
    base.push(x, cy, z, 55 + 45 * ((i * 0.37) % 1));   // xyz, 高度 [m]
    dat.push(i * 11.3, 28 + 18 * ((i * 0.53) % 1));    // seed, 半寬 [m]
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(new Float32Array(base), 4));
  geo.setAttribute('iDat', new THREE.InstancedBufferAttribute(new Float32Array(dat), 2));
  geo.instanceCount = N;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 }, uSteam: { value: 0 }, uCol: { value: new THREE.Vector3(1, 0.96, 0.92) },
    },
    vertexShader: /* glsl */ `
      attribute vec4 iBase; attribute vec2 iDat;
      varying vec2 vP; varying float vSeed;
      void main() {
        vec3 c = iBase.xyz + vec3(0.0, iBase.w * 0.5, 0.0);
        vec3 v = normalize(c - cameraPosition);
        vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), v));
        // 越往上越膨脹成蘑菇雲冠狀
        float swell = mix(0.55, 1.45, smoothstep(0.0, 0.85, position.y));
        vec3 wp = iBase.xyz + vec3(0.0, position.y * iBase.w, 0.0) + r * (position.x * iDat.y * swell);
        vP = position.xy; vSeed = iDat.x;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uSteam; uniform vec3 uCol;
      varying vec2 vP; varying float vSeed;
      float h12(vec2 p) { vec3 a = fract(vec3(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
      float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h12(i), h12(i + vec2(1, 0)), f.x), mix(h12(i + vec2(0, 1)), h12(i + vec2(1, 1)), f.x), f.y); }
      void main() {
        vec2 q = vec2(vP.x, vP.y * 2.2 - uTime * 0.14 + vSeed);
        float n = 0.58 * vn(q * 2.4) + 0.42 * vn(q * 5.2 + 4.1);
        float colShape = exp(-vP.x * vP.x * mix(5.5, 2.2, vP.y));
        float cap = smoothstep(0.0, 0.16, vP.y) * (1.0 - smoothstep(0.45, 1.0, vP.y));
        float a = colShape * cap * smoothstep(0.28, 0.78, n) * uSteam * 0.48;
        if (a < 0.005) discard;
        gl_FragColor = vec4(uCol * (0.82 + 0.28 * vP.y), a);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'LakeSteam';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  scene.add(mesh);
  return { mesh, mat };
}

export function createNovelFx(meta, scene) {
  const glowTex = makeGlowTex();
  const snow = createSnow(scene);
  const fires = createFires(scene, meta, glowTex);
  const steam = createLakeSteam(scene, meta);
  const flick = (t, ph) => 1 + 0.12 * Math.sin(7.7 * t + ph) + 0.08 * Math.sin(14.3 * t + 2.1 * ph);

  function update(state, camera, time, exposure, hazeLength, H, opts) {
    const knee = 1 / Math.max(exposure, 1e-3);
    // C2 降雪
    const sw = snowWeights(state.temp);
    const sOn = (opts.snow ?? 1) * sw.total;
    snow.pts.visible = sOn > 0.005;
    if (snow.pts.visible) {
      const u = snow.mat.uniforms;
      u.uCam.value.copy(camera.position);
      u.uTime.value = time;
      u.uStage.value.set(sw.water, sw.dryIce, sw.mica, sOn);
      u.uHeight.value = H;
      u.uKnee.value = knee;
      const dayL = Math.min((state.energy[0] + state.energy[1] + state.energy[2]) * 0.12, 1.2);
      u.uLight.value.set(0.35 + dayL, 0.40 + dayL, 0.50 + dayL);
    }
    // C4 + C8 火光（洞門火炬與恆紀元篝火）
    const fOn = opts.fires ?? 1;
    const tStr = fOn * torchStrength(state.night, state.temp);
    const cStr = fOn * campfireStrength(state.t, meta.stable_end, state.night);
    const pixAng = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.max(H, 1);
    const updList = (list, str, minPx) => {
      for (const g of list) {
        g.sp.visible = str > 0.005;
        if (!g.sp.visible) continue;
        const d = g.sp.position.distanceTo(camera.position);
        const att = Math.exp(-d / Math.max(hazeLength, 500));
        g.sp.scale.setScalar(Math.max(g.baseSize, d * pixAng * minPx));
        g.sp.material.color.copy(g.col).multiplyScalar(g.gain * str * knee * flick(time, g.ph) * (0.35 + 0.65 * att));
      }
    };
    updList(fires.torches, tStr, 7);
    updList(fires.campfires, cStr, 4.5);
    // C7 湖泊水蒸氣雲
    if (steam) {
      const stStr = (opts.steam ?? 1) * steamStrength(state.temp);
      steam.mesh.visible = stStr > 0.005;
      if (steam.mesh.visible) {
        steam.mat.uniforms.uTime.value = time;
        steam.mat.uniforms.uSteam.value = stStr;
        // 白晝呈現受塵霧染暖的雪白蒸汽，炙烤黃昏／夜裡染上焦土暗紅
        const nw = smoothstep(state.night, 0.15, 0.75);
        const day = 0.78 * knee, night = 0.34 * knee;
        steam.mat.uniforms.uCol.value.set(
          THREE.MathUtils.lerp(1.00 * day, 1.00 * night, nw),
          THREE.MathUtils.lerp(0.84 * day, 0.26 * night, nw),
          THREE.MathUtils.lerp(0.68 * day, 0.09 * night, nw),
        );
      }
    }
  }

  return { update, snow, fires, steam };
}
