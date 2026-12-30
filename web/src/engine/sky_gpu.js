// 原生 WebGPU 天空與太陽模組（對應 engine/sky.js）：
// 沿用 sky.js 的純數學／物理曲線函式（drawnRadius、atmoDensity、iceAmount、emberAmount、refractLift、starMatrix、sunHaze），
// 將 3D 多重散射 LUT 天空穹頂、四大氣光學（極寒冰晶／塌縮、巨日折射與日冕、雙色暮光、飛星微暈、高空焦土煙雲、近地沙塵）、
// 三顆太陽圓盤（日食遮擋、米粒組織、周邊減光、跨氣柱消光）與照明用 CubeCamera 完整改寫為 TSL／WGSL。
import * as THREE from 'three/webgpu';
import {
  Fn, wgslFn, uniform, varying, float, vec2, vec3, vec4, dot, cross, sin, cos, asin, acos,
  exp, log, pow, max, min, mix, clamp, abs, smoothstep, fwidth, texture3D, texture3DLevel,
  positionGeometry, modelWorldMatrix, cameraViewMatrix, cameraProjectionMatrix, cameraPosition,
  Discard, If,
} from 'three/tsl';
import {
  drawnRadius, atmoDensity, iceAmount, emberAmount, refractLift, starMatrix, sunHaze,
} from './sky.js';

export { drawnRadius, atmoDensity, iceAmount, emberAmount, refractLift, starMatrix, sunHaze };

const PI = Math.PI;
const SUN_DISTANCES = [24000, 36000, 48000];
const R_SUN = 0.02, FLY_NEAR = 1.0, FLY_FAR = 1.6;
const GIANT = THREE.MathUtils.degToRad(5);
const flying = (ang, dist = R_SUN / Math.sin(ang)) => {
  const from = Math.max(1, dist * Math.sin(ang) / Math.sin(GIANT) / FLY_NEAR);
  return THREE.MathUtils.smoothstep(dist, FLY_NEAR * from, FLY_FAR * from);
};
const isNearer = ({ ang, dist }, k, i) => (dist ? dist[k] < dist[i] : ang[k] > ang[i]) || ((dist ?? ang)[k] === (dist ?? ang)[i] && k < i);

// ---------------------------------------------------------------- WGSL 純數學輔助函式
const skyOpticsWGSL = wgslFn(`
  fn skyOptics(
    d: vec3<f32>,
    dRot: vec3<f32>,
    px: f32,
    s0: vec3<f32>, s1: vec3<f32>, s2: vec3<f32>,
    c0: vec3<f32>, c1: vec3<f32>, c2: vec3<f32>,
    hc0: vec3<f32>, hc1: vec3<f32>, hc2: vec3<f32>,
    gains: vec3<f32>,
    flys: vec3<f32>,
    angs: vec3<f32>,
    paramsA: vec4<f32>,
    paramsB: vec4<f32>,
    paramsC: vec4<f32>
  ) -> vec4<f32> {
    // paramsA: (uStars, uAtmo, uFreeze, uIce)
    // paramsB: (uFlyHalo, uEmber, uNight, uTime)
    // paramsC: (uSunAtmo, uKnee, uCamView, 0.0)
    let uStars = paramsA.x;
    let uAtmo = paramsA.y;
    let uFreeze = paramsA.z;
    let uIce = paramsA.w;
    let uFlyHalo = paramsB.x;
    let uEmber = paramsB.y;
    let uNight = paramsB.z;
    let uTime = paramsB.w;
    let uSunAtmo = paramsC.x;
    let uKnee = paramsC.y;

    var cld = 0.0;
    if (uEmber > 0.001 && d.y > 0.0 && d.y < 0.95) {
      let uv = d.xz / (d.y + 0.16) * 0.42;
      let n1 = fb2_3(uv + vec2<f32>(uTime * 0.012, uTime * 0.005));
      let n2 = vn2(uv * 2.5 - vec2<f32>(uTime * 0.018, -uTime * 0.008) + n1 * 0.65);
      cld = smoothstep(0.36, 0.78, n1 * 0.68 + n2 * 0.32)
        * smoothstep(0.0, 0.12, d.y) * smoothstep(0.95, 0.18, d.y) * uEmber;
    }

    var acc = vec3<f32>(0.0);
    if (uStars > 0.0) {
      let st = (starsFn(dRot, px, uFreeze) * 0.0018
        + galaxyFn(dRot) * 0.0011 * smoothstep(0.04, 0.45, d.y)) * uStars;
      acc += st * (1.0 - 0.85 * cld);
    }

    let sArr = array<vec3<f32>, 3>(s0, s1, s2);
    let cArr = array<vec3<f32>, 3>(c0, c1, c2);
    let hcArr = array<vec3<f32>, 3>(hc0, hc1, hc2);
    let gArr = array<f32, 3>(gains.x, gains.y, gains.z);
    let fArr = array<f32, 3>(flys.x, flys.y, flys.z);
    let aArr = array<f32, 3>(angs.x, angs.y, angs.z);

    // 巨日日冕流線
    let horC = smoothstep(-0.01, 0.04, d.y);
    if (uSunAtmo > 0.001 && horC > 0.0) {
      var cor = vec3<f32>(0.0);
      for (var i = 0; i < 3; i++) {
        let a = aArr[i];
        let big = smoothstep(0.044, 0.095, a);
        if (big <= 0.001) { continue; }
        let s = sArr[i];
        let up = smoothstep(-a, 0.12, s.y);
        if (up <= 0.001) { continue; }
        let th = acos(clamp(dot(d, s), -1.0, 1.0));
        if (th < a * 0.92 || th > a * 3.0) { continue; }
        let refAxis = select(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), abs(s.y) < 0.98);
        let t1 = normalize(cross(refAxis, s));
        let t2 = cross(s, t1);
        let phi = atan2(dot(d, t2), dot(d, t1));
        var ray = 0.48 + 0.26 * sin(phi * 5.0 + 0.8 + uTime * 0.07)
          + 0.16 * cos(phi * 9.0 - 1.4 - uTime * 0.05) + 0.10 * sin(phi * 15.0 + 2.3);
        ray = pow(clamp(ray, 0.0, 1.0), 1.8);
        let rad = exp(-max(th - a, 0.0) / (a * (0.34 + 0.58 * ray))) * smoothstep(a * 0.95, a * 1.04, th);
        cor += hcArr[i] * vec3<f32>(1.18, 0.88, 0.52)
          * (0.34 * uKnee * big * up * uSunAtmo * rad * (0.18 + 1.05 * ray));
      }
      acc += cor * horC;
    }

    // 冰晶光學（22° 暈、左右幻日、垂直光柱）＋飛星前向散射微暈
    let horI = smoothstep(-0.02, 0.05, d.y);
    if (horI > 0.0 && (uFlyHalo > 0.001 || uIce > 0.001)) {
      var iceAcc = vec3<f32>(0.0);
      let dh = normalize(d.xz + vec2<f32>(1e-6));
      var veil = -1.0;
      for (var i = 0; i < 3; i++) {
        let s = sArr[i];
        let el = s.y;
        let up = smoothstep(-0.06, 0.12, el);
        let gain = gArr[i];
        if (up <= 0.001 || gain <= 1e-5) { continue; }
        let cTh = clamp(dot(d, s), -1.0, 1.0);
        let sc = mix(vec3<f32>(1.0), cArr[i], 0.72);
        if (uFlyHalo > 0.001 && fArr[i] > 0.01 && cTh > 0.968) {
          let th = acos(cTh);
          let rel = clamp(gain / 0.0015, 0.25, 1.4);
          let au = (0.48 * exp(-th / 0.014) + 0.11 * exp(-th / 0.052)) * fArr[i] * up * uFlyHalo;
          iceAcc += sc * (uKnee * (0.30 + 0.70 * uAtmo) * rel * au);
        }
        if (uIce > 0.001) {
          let inRing = cTh > 0.80 && cTh < 0.945;
          let dEl = d.y - el;
          let lowSun = smoothstep(0.55, 0.06, el);
          var hCos = -1.0;
          if (lowSun > 0.001 && dot(s.xz, s.xz) > 1e-6) {
            hCos = clamp(dot(dh, normalize(s.xz)), -1.0, 1.0);
          }
          let inDog = lowSun > 0.001 && abs(dEl) < 0.16 && hCos > 0.84 && hCos < 0.96;
          let inPil = lowSun > 0.001 && dEl > -0.22 && dEl < 0.55 && hCos > 0.996;
          if (!inRing && !inDog && !inPil) { continue; }
          if (veil < 0.0) {
            let iuv = d.xz / (d.y + 0.24) * 0.55;
            veil = 0.42 + 0.58 * smoothstep(0.28, 0.76, fb2_2(iuv + vec2<f32>(uTime * 0.004, -uTime * 0.002)));
          }
          let w = smoothstep(0.0, 0.0007, gain) * (0.32 + 0.68 * clamp(gain / 0.003, 0.0, 1.0)) * up * uIce * veil;
          if (inRing) {
            let th = acos(cTh);
            let innerCut = smoothstep(0.352, 0.379, th);
            let disp = vec3<f32>(
              exp(-pow((th - 0.379) / 0.018, 2.0)),
              exp(-pow((th - 0.384) / 0.021, 2.0)),
              exp(-pow((th - 0.390) / 0.025, 2.0))
            ) * innerCut;
            let ring = mix(vec3<f32>(disp.g), disp, 0.32);
            let skirt = 0.32 * smoothstep(0.370, 0.392, th) * exp(-max(th - 0.392, 0.0) / 0.065);
            iceAcc += (ring * 0.048 + vec3<f32>(skirt * 0.048)) * sc * (uKnee * w);
          }
          if (inDog || inPil) {
            let dAz = acos(clamp(hCos, -1.0, 1.0));
            var extra = vec3<f32>(0.0);
            if (inDog) {
              let dogAz = 0.388 + 0.14 * el * el;
              let dogRaw = vec3<f32>(
                exp(-pow((dAz - dogAz + 0.007) / 0.020, 2.0)),
                exp(-pow((dAz - dogAz) / 0.026, 2.0)),
                exp(-pow((dAz - dogAz - 0.012) / 0.036, 2.0))
              ) * exp(-pow(dEl / 0.042, 2.0));
              extra += mix(vec3<f32>(dogRaw.g), dogRaw, 0.40) * 0.11;
            }
            if (inPil) {
              let pil = exp(-pow(dAz / 0.015, 2.0))
                * exp(-abs(dEl) / select(0.06, 0.14, dEl > 0.0))
                * smoothstep(0.010, 0.030, abs(dEl));
              extra += vec3<f32>(pil * 0.13);
            }
            iceAcc += extra * sc * (uKnee * w * lowSun);
          }
        }
      }
      acc += iceAcc * horI;
    }

    return vec4<f32>(acc, cld);
  }

  fn hash13(p_in: vec3<f32>) -> f32 {
    var p = fract(p_in * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  fn hash33(p: vec3<f32>) -> vec3<f32> {
    return vec3<f32>(hash13(p), hash13(p + 19.19), hash13(p + 47.7));
  }
  fn hash12(p: vec2<f32>) -> f32 {
    var a = fract(vec3<f32>(p.x, p.y, p.x) * 0.1031);
    a += dot(a, a.yzx + 33.33);
    return fract((a.x + a.y) * a.z);
  }
  fn vn2(p: vec2<f32>) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash12(i), hash12(i + vec2<f32>(1.0, 0.0)), f.x),
      mix(hash12(i + vec2<f32>(0.0, 1.0)), hash12(i + vec2<f32>(1.0, 1.0)), f.x),
      f.y
    );
  }
  fn fb2_2(p: vec2<f32>) -> f32 {
    return 0.65 * vn2(p) + 0.35 * vn2(p * 2.13 + 7.3);
  }
  fn fb2_3(p: vec2<f32>) -> f32 {
    return 0.55 * vn2(p) + 0.30 * vn2(p * 2.09 + 7.3) + 0.15 * vn2(p * 4.27 + 15.1);
  }
  fn vn(p: vec3<f32>) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(
        mix(hash13(i), hash13(i + vec3<f32>(1.0, 0.0, 0.0)), f.x),
        mix(hash13(i + vec3<f32>(0.0, 1.0, 0.0)), hash13(i + vec3<f32>(1.0, 1.0, 0.0)), f.x),
        f.y
      ),
      mix(
        mix(hash13(i + vec3<f32>(0.0, 0.0, 1.0)), hash13(i + vec3<f32>(1.0, 0.0, 1.0)), f.x),
        mix(hash13(i + vec3<f32>(0.0, 1.0, 1.0)), hash13(i + vec3<f32>(1.0, 1.0, 1.0)), f.x),
        f.y
      ),
      f.z
    );
  }
  fn fb(p: vec3<f32>) -> f32 {
    return 0.5 * vn(p) + 0.25 * vn(p * 2.1 + 5.0) + 0.125 * vn(p * 4.3 + 9.0) + 0.0625 * vn(p * 8.7 + 3.0);
  }
  fn starsFn(d: vec3<f32>, px: f32, uFreeze: f32) -> vec3<f32> {
    let x = d * 140.0;
    let n = floor(x);
    var acc = vec3<f32>(0.0);
    let sharp = 1.6 + 0.55 * uFreeze;
    for (var k = -1; k <= 1; k++) {
      for (var j = -1; j <= 1; j++) {
        for (var i = -1; i <= 1; i++) {
          let g = n + vec3<f32>(f32(i), f32(j), f32(k));
          let h = hash13(g + 101.0);
          if (h < 0.965) { continue; }
          let q = g + hash33(g);
          if (abs(length(q) - 140.0) > 0.5) { continue; }
          let r = length(normalize(q) - d) / px;
          let F = min(pow((h - 0.965) / 0.035 + 1e-4, -0.667), 18.0);
          let t = hash13(g + 7.0);
          var sc = mix(vec3<f32>(1.0, 0.72, 0.5), vec3<f32>(0.65, 0.8, 1.0), t);
          sc = mix(sc, vec3<f32>(0.92, 0.96, 1.0), 0.35 * uFreeze);
          acc += F * exp(-r * r * sharp) * sc;
        }
      }
    }
    return acc * (1.0 + 0.32 * uFreeze);
  }
  fn galaxyFn(d: vec3<f32>) -> vec3<f32> {
    let s = dot(d, normalize(vec3<f32>(0.55, 0.45, -0.7)));
    let n = fb(d * 5.0);
    let band = exp(-pow((s + (n - 0.47) * 0.16) / 0.17, 2.0));
    let lane = smoothstep(0.42, 0.62, fb(d * 9.0 + 20.0)) * exp(-pow(s / 0.07, 2.0));
    return mix(vec3<f32>(0.55, 0.65, 0.95), vec3<f32>(0.95, 0.88, 0.82), band * band)
      * band * (0.35 + 1.3 * n) * (1.0 - 0.45 * lane);
  }
`);

const sunSurfaceWGSL = wgslFn(`
  fn sunSurface(vP: vec3<f32>, uT: f32, uBig: f32) -> f32 {
    let gran = vnS(vP * 26.0 + uT * 0.4) * 0.6 + vnS(vP * 60.0 - uT * 0.6) * 0.4;
    let cell = vnS(vP * 7.0 + 3.0) * 0.6 + vnS(vP * 15.0) * 0.4;
    return mix(1.0, (0.72 + 0.56 * gran) * mix(1.0, 0.45, smoothstep(0.72, 0.86, cell)) * (0.85 + 0.3 * cell), uBig);
  }
  fn hash13S(p_in: vec3<f32>) -> f32 {
    var p = fract(p_in * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  fn vnS(p: vec3<f32>) -> f32 {
    let i = floor(p);
    var f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(
        mix(hash13S(i), hash13S(i + vec3<f32>(1.0, 0.0, 0.0)), f.x),
        mix(hash13S(i + vec3<f32>(0.0, 1.0, 0.0)), hash13S(i + vec3<f32>(1.0, 1.0, 0.0)), f.x),
        f.y
      ),
      mix(
        mix(hash13S(i + vec3<f32>(0.0, 0.0, 1.0)), hash13S(i + vec3<f32>(1.0, 0.0, 1.0)), f.x),
        mix(hash13S(i + vec3<f32>(0.0, 1.0, 1.0)), hash13S(i + vec3<f32>(1.0, 1.0, 1.0)), f.x),
        f.y
      ),
      f.z
    );
  }
`);

async function loadLut() {
  const [meta, buf] = await Promise.all([
    fetch('common/sky_lut.json').then((r) => r.json()),
    fetch('common/sky_lut.bin').then((r) => r.arrayBuffer()),
  ]);
  const { n_elev: N, width: W, height: H } = meta;
  const rgb = new Uint16Array(buf);
  const rgba = new Uint16Array(N * W * H * 4);
  const one = THREE.DataUtils.toHalfFloat(1);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    rgba[j] = rgb[i]; rgba[j + 1] = rgb[i + 1]; rgba[j + 2] = rgb[i + 2]; rgba[j + 3] = one;
  }
  const t = new THREE.Data3DTexture(rgba, W, H, N);
  t.type = THREE.HalfFloatType;
  t.format = THREE.RGBAFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return { tex: t, meta };
}

function buildSkyMaterial(lut, sharedU, isCamView) {
  const uNElev = float(lut.meta.n_elev);
  const uEMin = float(lut.meta.e_min);
  const uPow = float(lut.meta.power);
  const uCamView = float(isCamView ? 1.0 : 0.0);

  const skyOne = Fn(([d, s]) => {
    const es = max(asin(clamp(s.y, -1.0, 1.0)), uEMin);
    const ev = asin(clamp(d.y, -1.0, 1.0));
    const dh = d.xz;
    const sh = s.xz;
    const noHoriz = dot(dh, dh).lessThan(1e-8).or(dot(sh, sh).lessThan(1e-8));
    const daz = noHoriz.select(
      float(0.0),
      acos(clamp(dot(dh.normalize(), sh.normalize()), -1.0, 1.0)),
    );
    const kf = uNElev.sub(1.0).mul(pow(clamp(es.sub(uEMin).div(float(PI * 0.5).sub(uEMin)), 0.0, 1.0), float(1.0).div(uPow)));
    const uv3 = vec3(
      float(0.5).add(daz.div(2.0 * PI)),
      ev.div(PI).add(0.5),
      kf.add(0.5).div(uNElev),
    );
    return texture3DLevel(lut.tex, uv3, 0).rgb;
  });

  const starTint = Fn(([d, s, base, col]) => {
    const out = base.toVar();
    If(sharedU.uDual.greaterThan(0.001), () => {
      const low = smoothstep(0.45, -0.05, s.y);
      const nearSun = float(0.35).add(float(0.65).mul(pow(max(dot(d, s), 0.0), 2.0)));
      const lumC = max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 0.25);
      const lumB = dot(base, vec3(0.2126, 0.7152, 0.0722));
      const pure = col.div(lumC).mul(lumB);
      out.assign(mix(base, pure, sharedU.uDual.mul(float(0.35).add(low.mul(0.48))).mul(nearSun)));
    });
    return out;
  });

  const hazy = Fn(([cIn, d, s, gain, a, hCol, hazeW]) => {
    const out = cIn.toVar();
    If(hazeW.greaterThan(0.0), () => {
      const th = acos(clamp(dot(d, s), -1.0, 1.0));
      const up = smoothstep(a.negate(), 0.35, asin(clamp(s.y, -1.0, 1.0)));
      const au = float(10.0).mul(gain).mul(up)
        .mul(exp(max(th.sub(a), 0.0).negate().div(a.mul(2.5).add(0.14))))
        .mul(smoothstep(-0.08, 0.02, d.y));
      const y = dot(cIn, vec3(0.2126, 0.7152, 0.0722));
      const target = hCol.mul(y.mul(float(1.0).add(up.mul(0.4))).add(au));
      out.assign(mix(cIn, target, hazeW.mul(float(1.0).sub(smoothstep(0.9, 2.4, th).mul(0.35)))));
    });
    return out;
  });

  const skyAll = Fn(([d]) => {
    const c = vec3(0.0).toVar();
    const dirs = sharedU.uSunDir;
    const tints = sharedU.uSunTint;
    const cols = sharedU.uSunCol;
    const hCols = sharedU.uHazeCol;
    const gains = [sharedU.uSunGain.x, sharedU.uSunGain.y, sharedU.uSunGain.z];
    const hazes = [sharedU.uHaze.x, sharedU.uHaze.y, sharedU.uHaze.z];
    const angs = [sharedU.uSunAng.x, sharedU.uSunAng.y, sharedU.uSunAng.z];
    for (let i = 0; i < 3; i++) {
      const s = skyOne(d, dirs[i]).mul(starTint(d, dirs[i], tints[i], cols[i])).mul(gains[i]).mul(sharedU.uAtmo);
      c.addAssign(hazy(s, d, dirs[i], gains[i], angs[i], hCols[i], hazes[i]));
    }
    const l = dot(c, vec3(0.2126, 0.7152, 0.0722)).div(sharedU.uKnee);
    If(l.greaterThan(0.5), () => {
      c.mulAssign(float(0.5).add(float(0.22).mul(log(float(1.0).add(l.sub(0.5).div(0.22))))).div(l));
    });
    return c;
  });

  const vDir = varying(positionGeometry, 'vSkyDir');
  const mat = new THREE.MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    fog: false,
  });
  mat.vertexNode = Fn(() => {
    const p = cameraProjectionMatrix.mul(cameraViewMatrix.mul(modelWorldMatrix.mul(vec4(positionGeometry, 1.0))));
    return vec4(p.x, p.y, p.w, p.w);
  })();
  mat.fragmentNode = Fn(() => {
    const d = vDir.normalize().toConst();
    // fwidth 必在均勻控制流執行，避免 WGSL 驗證錯誤
    const px = max(fwidth(d).length().mul(0.7), 1e-5);
    const c = skyAll(d).add(
      vec3(0.32, 0.42, 0.75).mul(sharedU.uGlow).mul(sharedU.uAtmo).mul(float(1.0).sub(uCamView.mul(0.6))),
    ).toVar();

    if (isCamView) {
      const dRot = sharedU.uStarRot.mul(d);
      const opt = skyOpticsWGSL({
        d,
        dRot,
        px,
        s0: sharedU.uSunDir[0],
        s1: sharedU.uSunDir[1],
        s2: sharedU.uSunDir[2],
        c0: sharedU.uSunCol[0],
        c1: sharedU.uSunCol[1],
        c2: sharedU.uSunCol[2],
        hc0: sharedU.uHazeCol[0],
        hc1: sharedU.uHazeCol[1],
        hc2: sharedU.uHazeCol[2],
        gains: sharedU.uSunGain,
        flys: sharedU.uSunFly,
        angs: sharedU.uSunAng,
        paramsA: vec4(sharedU.uStars, sharedU.uAtmo, sharedU.uFreeze, sharedU.uIce),
        paramsB: vec4(sharedU.uFlyHalo, sharedU.uEmber, sharedU.uNight, sharedU.uTime),
        paramsC: vec4(sharedU.uSunAtmo, sharedU.uKnee, uCamView, 0.0),
      });
      c.addAssign(opt.rgb);
      const cld = opt.a;
      If(cld.greaterThan(0.001), () => {
        const nW = smoothstep(0.12, 0.72, sharedU.uNight);
        const under = float(1.0).sub(cld.mul(0.62)).mul(smoothstep(0.68, 0.04, d.y));
        const nightCld = mix(vec3(0.05, 0.018, 0.012), vec3(1.15, 0.18, 0.03), under)
          .mul(sharedU.uKnee).mul(float(0.26).add(sharedU.uEmber.mul(0.24)));
        const dayCld = c.mul(vec3(0.90, 0.78, 0.68));
        c.assign(mix(c, mix(dayCld, nightCld, nW), cld.mul(float(0.28).add(nW.mul(0.56)))));
      });
    }

    // 沙塵層地平線融合（cubeMap 的地平線以下維持 LUT 原值，不改變地面反光照明）
    const applyDust = Fn(() => {
      const tau = sharedU.uDust.x.mul(sharedU.uDust.y)
        .mul(exp(sharedU.uDust.z.negate().div(sharedU.uDust.y)))
        .div(max(d.y, 1e-3))
        .mul(exp(max(d.y, 0.0).mul(-8.0)));
      const h = skyAll(vec3(d.x, 0.04, d.z).normalize())
        .add(vec3(0.32, 0.42, 0.75).mul(sharedU.uGlow).mul(sharedU.uAtmo).mul(0.6)).toVar();
      const hLum = dot(h, vec3(0.2126, 0.7152, 0.0722));
      h.assign(mix(h, sharedU.uDustTint.mul(hLum), sharedU.uDust.w));
      c.assign(mix(h, c, exp(tau.negate())));
    });
    if (isCamView) {
      applyDust();
    } else {
      If(d.y.greaterThan(-0.08), () => { applyDust(); });
    }
    return vec4(c, 1.0);
  })();
  return mat;
}

function buildSunMesh(colArr) {
  const uCol = uniform(new THREE.Vector3(...colArr));
  const uLevel = uniform(40.0);
  const uBig = uniform(0.0);
  const uT = uniform(0.0);
  const uDustTau = uniform(0.0);
  const uSunCenter = uniform(new THREE.Vector3(0, 1, 0));
  const uSunAtmo = uniform(1.0);
  const uAtmo = uniform(1.0);
  const uHot = uniform(0.0);
  const occ0 = new THREE.Vector4(0, 0, 0, 2);
  const occ1 = new THREE.Vector4(0, 0, 0, 2);
  const uOcc0 = uniform(occ0);
  const uOcc1 = uniform(occ1);

  const refractR = Fn(([e]) => float(0.0045).div(max(e, -0.02).add(0.095)).mul(smoothstep(0.30, 0.04, e)));

  const vP = varying(positionGeometry, 'vSunSurfP');
  const vN = varying(modelWorldMatrix.mul(vec4(positionGeometry, 0.0)).xyz.normalize(), 'vSunSurfN');
  const vW = varying(vec3(0.0), 'vSunSurfW');

  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    fog: false,
  });

  mat.vertexNode = Fn(() => {
    const wPos = modelWorldMatrix.mul(vec4(positionGeometry, 1.0)).xyz.toVar();
    const rel = wPos.sub(cameraPosition).toVar();
    const k = uBig.mul(uSunAtmo).mul(uAtmo);
    If(k.greaterThan(0.001), () => {
      const D = rel.length();
      const dir = rel.div(D);
      const e = asin(clamp(dir.y, -1.0, 1.0));
      const e0 = asin(clamp(uSunCenter.y, -1.0, 1.0));
      const de = refractR(e).sub(refractR(e0)).mul(k);
      const en = clamp(e.add(de), -1.55, 1.55);
      const ch = dir.xz.length();
      const h = ch.greaterThan(1e-6).select(dir.xz.div(ch), vec2(1.0, 0.0));
      rel.assign(vec3(h.x.mul(cos(en)), sin(en), h.y.mul(cos(en))).mul(D));
      wPos.assign(cameraPosition.add(rel));
    });
    vW.assign(rel);
    const p = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(wPos, 1.0)));
    return vec4(p.x, p.y, p.w, p.w);
  })();

  mat.fragmentNode = Fn(() => {
    const v = vW.normalize();
    If(dot(v, uOcc0.xyz).greaterThan(uOcc0.w).or(dot(v, uOcc1.xyz).greaterThan(uOcc1.w)), () => {
      Discard();
    });
    const mu = clamp(dot(vN.normalize(), v).negate(), 0.0, 1.0);
    const lowBand = smoothstep(0.18, 0.01, v.y).mul(uBig).mul(uSunAtmo).mul(uAtmo);
    const mirage = lowBand.mul(float(0.045).add(uHot.mul(0.045)))
      .mul(sin(v.y.mul(195.0).add(uT.mul(2.4))).mul(0.65).add(sin(v.y.mul(340.0).sub(uT.mul(3.7))).mul(0.35)));
    const muEff = clamp(mu.add(mirage), 0.0, 1.0);
    const limb = mix(vec3(1.0), pow(vec3(max(muEff, 0.02)), vec3(0.25, 0.45, 0.75)), uBig);
    const surf = sunSurfaceWGSL({ vP, uT, uBig });
    const airLow = float(1.0).div(max(v.y.add(0.055), 0.028));
    const ext = exp(vec3(0.35, 0.8, 1.7).negate().mul(uDustTau).div(max(v.y.add(0.06), 0.03)));
    const extCross = exp(
      vec3(0.005, 0.075, 0.24).negate().mul(airLow).mul(smoothstep(0.24, 0.0, v.y)).mul(uBig).mul(uSunAtmo).mul(uAtmo),
    );
    const baseCol = mix(uCol, pow(max(uCol, vec3(0.0)), vec3(1.5)), uBig);
    return vec4(baseCol.mul(uLevel).mul(limb).mul(surf).mul(ext).mul(extCross), uBig);
  })();

  mat.uniforms = {
    uCol, uLevel, uBig, uT, uDustTau, uSunCenter, uSunAtmo, uAtmo, uHot,
    uOcc: { value: [occ0, occ1] },
  };
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), mat);
  m.frustumCulled = false;
  return m;
}

export class SkyGPU {
  static async create(meta) {
    const s = new SkyGPU();
    await s.init(meta);
    return s;
  }

  async init(meta) {
    this.meta = meta;
    this.spin = meta.spin;
    const lut = await loadLut();

    const sunDirVecs = [0, 1, 2].map(() => new THREE.Vector3(0, 1, 0));
    const sunTintVecs = meta.sun_colors.map((c) => new THREE.Vector3(...c.map((x) => 0.4 + 0.6 * x)));
    const sunColVecs = meta.sun_colors.map((c) => new THREE.Vector3(...c));
    const hazeColVecs = [0, 1, 2].map(() => new THREE.Vector3(1, 1, 1));

    const uSunGain = uniform(new THREE.Vector3(0, 0, 0));
    const uSunFly = uniform(new THREE.Vector3(0, 0, 0));
    const uHaze = uniform(new THREE.Vector3(0, 0, 0));
    const uSunAng = uniform(new THREE.Vector3(0, 0, 0));
    const uStarRot = uniform(new THREE.Matrix3());
    const uGlow = uniform(0.0);
    const uStars = uniform(0.0);
    const uDust = uniform(new THREE.Vector4(0, 80, 0, 0));
    const uDustTint = uniform(new THREE.Vector3(1, 1, 1));
    const uKnee = uniform(1.0);
    const uAtmo = uniform(1.0);
    const uFreeze = uniform(0.0);
    const uIce = uniform(0.0);
    const uFlyHalo = uniform(1.0);
    const uEmber = uniform(0.0);
    const uNight = uniform(0.0);
    const uTime = uniform(0.0);
    const uSunAtmo = uniform(1.0);
    const uDual = uniform(1.0);

    const sharedU = {
      uSunDir: sunDirVecs.map((v) => uniform(v)),
      uSunTint: sunTintVecs.map((v) => uniform(v)),
      uSunCol: sunColVecs.map((v) => uniform(v)),
      uHazeCol: hazeColVecs.map((v) => uniform(v)),
      uSunGain, uSunFly, uHaze, uSunAng, uStarRot, uGlow, uStars,
      uDust, uDustTint, uKnee, uAtmo, uFreeze, uIce, uFlyHalo, uEmber, uNight, uTime, uSunAtmo, uDual,
    };
    this._u = sharedU;
    this._sunDirVecs = sunDirVecs;
    this._sunTintVecs = sunTintVecs;
    this._sunColVecs = sunColVecs;
    this._hazeColVecs = hazeColVecs;

    this.domeMat = buildSkyMaterial(lut, sharedU, true);
    this.cubeMat = buildSkyMaterial(lut, sharedU, false);
    // 相容測試與呼叫端對 domeMat.uniforms（如 uStarRot、uStars、uSunCol）的讀取
    this.domeMat.uniforms = {
      uStarRot,
      uStars,
      uGlow,
      uKnee,
      uDust,
      uDustTint,
      uAtmo,
      uFreeze,
      uIce,
      uFlyHalo,
      uEmber,
      uNight,
      uTime,
      uSunAtmo,
      uDual,
      uSunDir: { value: sunDirVecs },
      uSunTint: { value: sunTintVecs },
      uSunCol: { value: sunColVecs },
      uHazeCol: { value: hazeColVecs },
    };

    const geo = new THREE.SphereGeometry(1, 48, 24);
    this.dome = new THREE.Mesh(geo, this.domeMat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -1;

    this.cubeScene = new THREE.Scene();
    const cubeDome = new THREE.Mesh(geo, this.cubeMat);
    cubeDome.frustumCulled = false;
    this.cubeScene.add(cubeDome);
    this.cubeRT = new THREE.CubeRenderTarget(64, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cubeCam = new THREE.CubeCamera(0.1, 10, this.cubeRT);

    this.suns = meta.sun_colors.map((c) => buildSunMesh(c));
  }

  addTo(scene) {
    scene.add(this.dome, ...this.suns);
  }

  setSunColors(colors) {
    (colors ?? this.meta.sun_colors).forEach((c, i) => {
      this._sunTintVecs[i].set(...c.map((x) => 0.4 + 0.6 * x));
      this._sunColVecs[i].set(...c);
      this.suns[i].material.uniforms.uCol.value.set(...c);
    });
  }

  setSpin(spin) {
    this.spin = spin ?? this.meta.spin;
  }

  update(state, camera) {
    const u = this._u;
    const drawn = [0, 1, 2].map((i) => drawnRadius(state.ang[i], state.dist?.[i]));
    starMatrix(this.spin, state.t, u.uStarRot.value);
    const gains = [0, 0, 0];
    const flys = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      this._sunDirVecs[i].copy(state.sunDir[i]);
      gains[i] = this.meta.sky_gain * Math.min(state.flux[i], 60);
      flys[i] = flying(state.ang[i], state.dist?.[i]);
      const nearer = [0, 1, 2].filter((k) => k !== i && isNearer(state, k, i));
      const D = SUN_DISTANCES[nearer.length];
      const r = D * Math.sin(drawn[i]);
      this.suns[i].material.uniforms.uOcc.value.forEach((v, j) => {
        const k = nearer[j];
        if (k === undefined) v.set(0, 0, 0, 2);
        else v.set(...state.sunDir[k], Math.cos(drawn[k]));
      });
      this.suns[i].material.uniforms.uSunCenter.value.copy(state.sunDir[i]);
      this.suns[i].position.copy(state.sunDir[i]).multiplyScalar(D).add(camera.position);
      this.suns[i].scale.setScalar(r);
    }
    u.uSunGain.value.set(gains[0], gains[1], gains[2]);
    u.uSunFly.value.set(flys[0], flys[1], flys[2]);
    u.uGlow.value = this.meta.night_glow * state.night;
    const lit = (state.energy[0] + state.energy[1] + state.energy[2]) / this.meta.sun_light_gain;
    u.uStars.value = 8 * state.night * state.night * (1 - THREE.MathUtils.smoothstep(lit, 0.02, 0.12));
    this.dome.position.copy(camera.position);
    this.dome.scale.setScalar(camera.far * 0.9);
  }

  setLook(state, camera, exposure, time, dust) {
    const u = this._u;
    const thin = dust.thin ?? 1;
    const rho = 1 - thin * (1 - atmoDensity(state.temp));
    const freeze = thin * THREE.MathUtils.smoothstep(-state.temp, 0.82, 1.22);
    const hot = THREE.MathUtils.smoothstep(state.temp, 0.25, 0.65);
    u.uKnee.value = 1 / exposure;
    u.uDust.value.set(dust.sigma, dust.height, Math.max(camera.position.y, 0), dust.mix);
    u.uDustTint.value.copy(dust.tint);
    u.uAtmo.value = rho;
    u.uFreeze.value = freeze;
    u.uIce.value = (dust.ice ?? 1) * iceAmount(state.temp);
    u.uFlyHalo.value = dust.flyHalo ?? 1;
    u.uEmber.value = (dust.ember ?? 1) * emberAmount(state.temp);
    u.uNight.value = state.night;
    u.uTime.value = time;
    u.uSunAtmo.value = dust.sunAtmo ?? 1;
    u.uDual.value = dust.dual ?? 1;
    const hazes = [0, 0, 0];
    const angs = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      hazes[i] = dust.haze * sunHaze(state, i, state.temp);
      angs[i] = state.ang[i];
      const el = Math.max(state.sunDir[i].y, 0);
      const air = Math.min(1 / (el + 0.06), 10) - 1;
      const t = this._sunTintVecs[i];
      const h = this._hazeColVecs[i];
      h.set(t.x * 1.1, t.y * Math.exp(-0.05 * air), t.z * 0.92 * Math.exp(-0.14 * air));
      h.divideScalar(0.2126 * h.x + 0.7152 * h.y + 0.0722 * h.z);
      const m = this.suns[i].material.uniforms;
      const big = THREE.MathUtils.smoothstep(THREE.MathUtils.radToDeg(state.ang[i]), 1.5, 4.5);
      m.uBig.value = big;
      m.uLevel.value = THREE.MathUtils.lerp(THREE.MathUtils.lerp(30, 120, flying(state.ang[i], state.dist?.[i])), 6, big) / exposure;
      m.uT.value = time;
      m.uDustTau.value = dust.sigma * dust.height * 1.5;
      m.uSunAtmo.value = dust.sunAtmo ?? 1;
      m.uAtmo.value = rho;
      m.uHot.value = hot;
    }
    u.uHaze.value.set(hazes[0], hazes[1], hazes[2]);
    u.uSunAng.value.set(angs[0], angs[1], angs[2]);
  }

  renderCube(renderer) {
    this.cubeCam.update(renderer, this.cubeScene);
    return this.cubeRT.texture;
  }
}
