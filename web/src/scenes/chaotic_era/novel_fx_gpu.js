// 原生 WebGPU 亂紀元原著細節動態效果（對應 scenes/chaotic_era/novel_fx.js）：
// 沿用 novel_fx.js 的純數學權重函式（snowWeights、campfireStrength、torchStrength、steamStrength）。
// C2 三階段極寒降雪改以 InstancedBufferGeometry 四邊形實現（避免 WebGPU 1 px 點圖元限制）；
// C4/C8 篝火與火炬使用 SpriteNodeMaterial；C7 湖泊水蒸氣雲使用 InstancedBufferGeometry + TSL/WGSL。
import * as THREE from 'three/webgpu';
import {
  Fn, wgslFn, uniform, attribute, varying, float, vec2, vec3, vec4, sin, cos, exp, pow, max,
  mix, clamp, floor, smoothstep, cross, Discard, If, positionGeometry, modelViewMatrix,
  cameraProjectionMatrix, cameraViewMatrix, cameraPosition, viewportSize,
} from 'three/tsl';
import { snowWeights, campfireStrength, torchStrength, steamStrength } from './novel_fx.js';

export { snowWeights, campfireStrength, torchStrength, steamStrength };

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const smoothstepJS = (x, a, b) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

function makeGlowTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.24, 'rgba(255,255,255,0.62)');
  grd.addColorStop(0.58, 'rgba(255,255,255,0.14)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// ---------------------------------------------------------------- C2 三階段降雪（Instanced Quads）
const SNOW_COUNT = 2800;
const BOX_XZ = 40, BOX_Y = 22;

function createSnowGPU(scene) {
  const pos = new Float32Array(SNOW_COUNT * 3);
  const rnd = new Float32Array(SNOW_COUNT * 3);
  let s = 137137;
  const next = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < SNOW_COUNT; i++) {
    pos[i * 3] = (next() - 0.5) * BOX_XZ;
    pos[i * 3 + 1] = next() * BOX_Y;
    pos[i * 3 + 2] = (next() - 0.5) * BOX_XZ;
    rnd[i * 3] = next();
    rnd[i * 3 + 1] = next();
    rnd[i * 3 + 2] = next();
  }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -0.5, -0.5, 0,
    0.5, -0.5, 0,
    0.5, 0.5, 0,
    -0.5, 0.5, 0,
  ]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.setAttribute('aPos', new THREE.InstancedBufferAttribute(pos, 3));
  geo.setAttribute('aRnd', new THREE.InstancedBufferAttribute(rnd, 3));
  geo.instanceCount = SNOW_COUNT;

  const uCam = uniform(new THREE.Vector3());
  const uTime = uniform(0.0);
  const uStage = uniform(new THREE.Vector4());
  const uHeight = uniform(1080.0);
  const uLight = uniform(new THREE.Vector3(0.4, 0.45, 0.55));
  const uKnee = uniform(1.0);

  const aPos = attribute('aPos', 'vec3');
  const aRnd = attribute('aRnd', 'vec3');
  const vQuad = varying(positionGeometry.xy, 'vSnowQuad');
  const vRnd = varying(aRnd, 'vSnowRnd');
  const vFade = varying(float(0.0), 'vSnowFade');

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  mat.vertexNode = Fn(() => {
    const spd = mix(float(1.45), float(3.2), uStage.y)
      .mul(mix(float(1.0), float(0.72), uStage.z))
      .mul(float(0.75).add(aRnd.x.mul(0.5)));
    const sway = float(0.85).sub(uStage.y.mul(0.5)).mul(float(0.5).add(aRnd.x.mul(0.5)));
    const px = aPos.x.add(sin(uTime.mul(0.9).add(aRnd.y.mul(6.283))).mul(sway)).add(uTime.mul(0.7));
    const py = aPos.y.sub(uTime.mul(spd));
    const pz = aPos.z.add(cos(uTime.mul(0.7).add(aRnd.z.mul(6.283))).mul(sway));
    const p = vec3(px, py, pz);
    const halfBox = vec3(BOX_XZ * 0.5, 2.0, BOX_XZ * 0.5);
    const boxSize = vec3(BOX_XZ, BOX_Y, BOX_XZ);
    // 歐幾里得取餘數：p - box * floor(p / box)，避免負值折返錯誤
    const shifted = p.sub(uCam).add(halfBox);
    const rel = shifted.sub(boxSize.mul(floor(shifted.div(boxSize)))).sub(halfBox);
    const wp = uCam.add(rel);
    const mv = modelViewMatrix.mul(vec4(wp, 1.0));
    const clip = cameraProjectionMatrix.mul(mv).toVar();
    const dist = max(mv.z.negate(), 0.5);
    const sz = float(0.042).add(uStage.y.mul(0.032)).sub(uStage.z.mul(0.008)).mul(float(0.7).add(aRnd.x.mul(0.6)));
    const pxSize = clamp(sz.mul(uHeight).div(dist), 1.2, uHeight.div(1080.0).mul(6.5));
    clip.xy.addAssign(positionGeometry.xy.mul(pxSize).mul(2.0).div(viewportSize).mul(clip.w));
    vFade.assign(
      smoothstep(1.6, 3.8, dist)
        .mul(smoothstep(BOX_XZ * 0.5, BOX_XZ * 0.34, rel.xz.length()))
        .mul(smoothstep(-0.3, 0.6, wp.y)),
    );
    return clip;
  })();

  mat.fragmentNode = Fn(() => {
    const r = vQuad.length();
    If(r.greaterThan(0.5), () => { Discard(); });
    const glint = float(0.45).add(
      float(0.55).mul(pow(float(0.5).add(float(0.5).mul(sin(uTime.mul(float(3.0).add(vRnd.z.mul(4.0))).add(vRnd.y.mul(25.0))))), 4.0)),
    );
    const cWater = vec3(0.88, 0.92, 0.98).mul(max(uLight, vec3(uKnee.mul(0.14))));
    const cDry = vec3(0.11, 0.13, 0.17).mul(max(uLight.mul(0.6), vec3(uKnee.mul(0.08))));
    const cMica = vec3(0.55, 0.80, 1.0).mul(float(0.28).add(glint.mul(0.62))).mul(max(uLight.mul(0.9), vec3(uKnee.mul(0.20))));
    const wSum = max(uStage.x.add(uStage.y).add(uStage.z), 1e-4);
    const col = cWater.mul(uStage.x).add(cDry.mul(uStage.y)).add(cMica.mul(uStage.z)).div(wSum);
    const shape = mix(smoothstep(0.5, 0.12, r), smoothstep(0.5, 0.25, r), uStage.y);
    const alpha = shape.mul(vFade).mul(uStage.w)
      .mul(mix(float(0.58), float(0.82), uStage.y))
      .mul(mix(float(1.0), float(0.55), uStage.z));
    If(alpha.lessThan(0.01), () => { Discard(); });
    return vec4(col, alpha);
  })();
  mat.uniforms = { uCam, uTime, uStage, uHeight, uLight, uKnee };

  const pts = new THREE.Mesh(geo, mat);
  pts.name = 'NovelSnow';
  pts.frustumCulled = false;
  pts.renderOrder = 4;
  scene.add(pts);
  return { pts, mat };
}

// ---------------------------------------------------------------- C4 + C8 篝火與金字塔洞門火炬
function createFiresGPU(scene, meta, glowTex) {
  const novel = meta.novel ?? {};
  const TORCH_COL = new THREE.Color(1.0, 0.44, 0.09);
  const FIRE_COL = new THREE.Color(1.0, 0.36, 0.06);
  const makeList = (coords, col, baseSize, gain) => (coords ?? []).map((p, k) => {
    const m = new THREE.SpriteNodeMaterial({
      map: glowTex,
      color: col.clone(),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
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
const steamNoiseWGSL = wgslFn(`
  fn steamNoise(q: vec2<f32>) -> f32 {
    return 0.58 * vn2St(q * 2.4) + 0.42 * vn2St(q * 5.2 + 4.1);
  }
  fn h12St(p: vec2<f32>) -> f32 {
    var a = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
    a += dot(a, a.yzx + 33.33);
    return fract((a.x + a.y) * a.z);
  }
  fn vn2St(p: vec2<f32>) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(h12St(i), h12St(i + vec2<f32>(1.0, 0.0)), f.x),
      mix(h12St(i + vec2<f32>(0.0, 1.0)), h12St(i + vec2<f32>(1.0, 1.0)), f.x),
      f.y
    );
  }
`);

function createLakeSteamGPU(scene, meta) {
  const lake = meta.novel?.lake;
  if (!lake) return null;
  const [cx, cy, cz] = lake.center;
  const N = 7;
  const base = [], dat = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + 0.4;
    const r = (i === 0 ? 0.0 : 0.35 + 0.38 * ((i * 0.618) % 1));
    const x = cx + Math.cos(a) * lake.rx * r;
    const z = cz + Math.sin(a) * lake.ry * r;
    base.push(x, cy, z, 55 + 45 * ((i * 0.37) % 1));
    dat.push(i * 11.3, 28 + 18 * ((i * 0.53) % 1));
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.setAttribute('iBase', new THREE.InstancedBufferAttribute(new Float32Array(base), 4));
  geo.setAttribute('iDat', new THREE.InstancedBufferAttribute(new Float32Array(dat), 2));
  geo.instanceCount = N;

  const uTime = uniform(0.0);
  const uSteam = uniform(0.0);
  const uCol = uniform(new THREE.Vector3(1, 0.96, 0.92));

  const iBase = attribute('iBase', 'vec4');
  const iDat = attribute('iDat', 'vec2');
  const vP = varying(positionGeometry.xy, 'vSteamP');
  const vSeed = varying(iDat.x, 'vSteamSeed');

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  mat.vertexNode = Fn(() => {
    const c = iBase.xyz.add(vec3(0.0, iBase.w.mul(0.5), 0.0));
    const v = c.sub(cameraPosition).normalize();
    const r = cross(vec3(0.0, 1.0, 0.0), v).normalize();
    const swell = mix(float(0.55), float(1.45), smoothstep(0.0, 0.85, positionGeometry.y));
    const wp = iBase.xyz.add(vec3(0.0, positionGeometry.y.mul(iBase.w), 0.0))
      .add(r.mul(positionGeometry.x.mul(iDat.y).mul(swell)));
    return cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(wp, 1.0)));
  })();
  mat.fragmentNode = Fn(() => {
    const q = vec2(vP.x, vP.y.mul(2.2).sub(uTime.mul(0.14)).add(vSeed));
    const n = steamNoiseWGSL({ q });
    const colShape = exp(vP.x.mul(vP.x).negate().mul(mix(float(5.5), float(2.2), vP.y)));
    const cap = smoothstep(0.0, 0.16, vP.y).mul(float(1.0).sub(smoothstep(0.45, 1.0, vP.y)));
    const a = colShape.mul(cap).mul(smoothstep(0.28, 0.78, n)).mul(uSteam).mul(0.48);
    If(a.lessThan(0.005), () => { Discard(); });
    return vec4(uCol.mul(float(0.82).add(vP.y.mul(0.28))), a);
  })();
  mat.uniforms = { uTime, uSteam, uCol };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'LakeSteam';
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  scene.add(mesh);
  return { mesh, mat };
}

export function createNovelFxGPU(meta, scene) {
  const glowTex = makeGlowTex();
  const snow = createSnowGPU(scene);
  const fires = createFiresGPU(scene, meta, glowTex);
  const steam = createLakeSteamGPU(scene, meta);
  const flick = (t, ph) => 1 + 0.12 * Math.sin(7.7 * t + ph) + 0.08 * Math.sin(14.3 * t + 2.1 * ph);

  function update(state, camera, time, exposure, hazeLength, H, opts) {
    const knee = 1 / Math.max(exposure, 1e-3);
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
    if (steam) {
      const stStr = (opts.steam ?? 1) * steamStrength(state.temp);
      steam.mesh.visible = stStr > 0.005;
      if (steam.mesh.visible) {
        steam.mat.uniforms.uTime.value = time;
        steam.mat.uniforms.uSteam.value = stStr;
        const nw = smoothstepJS(state.night, 0.15, 0.75);
        const day = 0.78 * knee;
        const night = 0.34 * knee;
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
