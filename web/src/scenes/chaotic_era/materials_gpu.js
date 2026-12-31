// 原生 WebGPU 亂紀元／模擬器地表材質（對應 scenes/chaotic_era/materials.js）：
// 以 MeshStandardNodeMaterial + TSL／WGSL 完整移植 10 種地表、建築、岩塊、湖泊與原著地標材質，
// 並提供場景級空氣透視＋近地沙塵 fogNode（scene.fogNode）。
import * as THREE from 'three/webgpu';
import {
  Fn, fract, sin, wgsl, wgslFn, uniform, attribute, varying, float, int, vec2, vec3, vec4, dot, cross, exp, pow,
  max, min, mix, clamp, abs, sqrt, sign, smoothstep, step, reflect, dFdx, dFdy, fwidth,
  texture, cubeTexture, fog, If, positionGeometry, normalGeometry, positionWorld, modelWorldMatrix,
  positionView, normalView, cameraPosition, cameraViewMatrix, faceDirection, materialColor,
  materialRoughness, uv, renderGroup,
} from 'three/tsl';
import { tex } from '../../engine/shaderlib.js';

export const MAPS_BYTES = 2048 * 2048 * 3 * 4;

// 共用動態 uniform（與 materials.js / shaderlib.js 同語義）。放在 renderGroup：每次 render 更新一次、所有材質共用。
// 預設的 object group 只在物件自己有變動時更新，沒有掛 node 的材質（門洞）會一直用舊的霧量
export const sharedGPU = {
  skyCube: { value: null },
  hazeLength: uniform(4000.0).setGroup(renderGroup),
};
export const tempGPU = uniform(0.0).setGroup(renderGroup);
export const dustGPU = uniform(new THREE.Vector4(0, 80, 0, 0)).setGroup(renderGroup);
export const contactGPU = {
  map: { value: null },
  half: uniform(64.0),
  on: uniform(1.0),
};

// 風化（霜、積沙、焦黑）判斷「朝上程度」用的世界法線，與 WebGL 版 shaderlib.js 的 vWNormal 同式：直接以模型矩陣轉換。
// normalWorldGeometry 用反轉置矩陣，物件有非等比縮放時（皮卷、岩塊）方向不同，霜的範圍會跟著變。光照用的法線不受影響
const axisNormal = (n) => varying(modelWorldMatrix.mul(vec4(n, 0.0)).xyz.normalize(), 'vAxisNormal').normalize();

export function terrainMapsGPU(buf, aniso) {
  const dim = Math.round(Math.sqrt(buf.byteLength / 12));
  if (dim * dim * 12 !== buf.byteLength || (dim !== 2048 && dim !== 1024)) {
    throw new Error(`terrain_maps 大小不符：${buf.byteLength} 位元組`);
  }
  const t = new THREE.DataArrayTexture(new Uint8Array(buf), dim, dim, 3);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------- 共用 WGSL 雜訊與溫度函式
const NOISE_WGSL_SRC = `
  fn hash13M(p_in: vec3<f32>) -> f32 {
    var p = fract(p_in * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  fn hash22M(p: vec2<f32>) -> vec2<f32> {
    var a = fract(vec3<f32>(p.x, p.y, p.x) * vec3<f32>(0.1031, 0.1030, 0.0973));
    a += dot(a, a.yzx + 33.33);
    return fract((a.xx + a.yz) * a.zy);
  }
  fn vnoiseM(p: vec3<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(
        mix(hash13M(i), hash13M(i + vec3<f32>(1.0, 0.0, 0.0)), u.x),
        mix(hash13M(i + vec3<f32>(0.0, 1.0, 0.0)), hash13M(i + vec3<f32>(1.0, 1.0, 0.0)), u.x),
        u.y
      ),
      mix(
        mix(hash13M(i + vec3<f32>(0.0, 0.0, 1.0)), hash13M(i + vec3<f32>(1.0, 0.0, 1.0)), u.x),
        mix(hash13M(i + vec3<f32>(0.0, 1.0, 1.0)), hash13M(i + vec3<f32>(1.0, 1.0, 1.0)), u.x),
        u.y
      ),
      u.z
    );
  }
  fn fbmM(p_in: vec3<f32>, oct: i32) -> f32 {
    var p = p_in;
    var a = 0.5;
    var s = 0.0;
    var n = 0.0;
    for (var i = 0; i < 8; i++) {
      if (i >= oct) { break; }
      s += a * vnoiseM(p);
      n += a;
      p = p * 2.03 + 17.1;
      a *= 0.5;
    }
    return s / n;
  }
  fn maprM(v: f32, a: f32, b: f32) -> f32 {
    return clamp((v - a) / (b - a), 0.0, 1.0);
  }
  fn rot2v(a: f32, v: vec2<f32>) -> vec2<f32> {
    let c = cos(a);
    let s = sin(a);
    return vec2<f32>(c * v.x - s * v.y, s * v.x + c * v.y);
  }
  fn lum3M(c: vec3<f32>) -> f32 {
    return dot(c, vec3<f32>(0.2126, 0.7152, 0.0722));
  }
  fn coldBandM(uTemp: f32) -> f32 { return maprM(uTemp, -0.3, -1.2); }
  fn hotBandM(uTemp: f32) -> f32 { return maprM(uTemp, 0.25, 0.65); }
  fn frostCoverM(P: vec3<f32>, up: f32, cavity: f32, uTemp: f32) -> f32 {
    let cold = coldBandM(uTemp);
    if (cold <= 0.0) { return 0.0; }
    let n = 0.55 * fbmM(P * 0.35, 4) + 0.45 * fbmM(P * 2.7 + 11.0, 3);
    let v = 0.42 * n + 0.30 * cavity + 0.40 * up;
    return smoothstep(1.02 - 0.62 * cold, 1.22 - 0.62 * cold, v + 0.12) * min(1.0, cold * 3.0);
  }
  fn frostColM(P: vec3<f32>) -> vec3<f32> {
    return mix(vec3<f32>(0.50, 0.62, 0.74), vec3<f32>(0.84, 0.89, 0.93), fbmM(P * 0.9 + 5.0, 4));
  }
  fn voronoiEdgeM(x: vec2<f32>) -> f32 {
    let n = floor(x);
    let f = fract(x);
    var mg = vec2<f32>(0.0);
    var mr = vec2<f32>(0.0);
    var md = 8.0;
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let g = vec2<f32>(f32(i), f32(j));
        let r = g + hash22M(n + g) - f;
        let d = dot(r, r);
        if (d < md) { md = d; mr = r; mg = g; }
      }
    }
    md = 8.0;
    for (var j = -2; j <= 2; j++) {
      for (var i = -2; i <= 2; i++) {
        let g = mg + vec2<f32>(f32(i), f32(j));
        let r = g + hash22M(n + g) - f;
        if (dot(mr - r, mr - r) > 1e-5) {
          md = min(md, dot(0.5 * (mr + r), normalize(r - mr)));
        }
      }
    }
    return md;
  }
`;

const NOISE_INC = wgsl(NOISE_WGSL_SRC);

const vnoise3WGSL = wgslFn(`
  fn vnoise3(p: vec3<f32>) -> f32 { return vnoiseM(p); }
`, [NOISE_INC]);

// 空氣透視＋近地指數沙塵（掛載到 scene.fogNode，所有 fog:true 的地表與建築材質共用）
export function createGroundFogNode(skyCubeTex) {
  const fogColor = Fn(() => {
    const toFrag = positionWorld.sub(cameraPosition);
    const fd = max(toFrag.length(), 1e-5);
    const fdir = toFrag.div(fd);
    return cubeTexture(skyCubeTex, vec3(fdir.x, max(fdir.y, 0.0), fdir.z), 0).rgb;
  })();

  const fogFactor = Fn(() => {
    const toFrag = positionWorld.sub(cameraPosition);
    const fd = toFrag.length();
    const hx = toFrag.y.div(dustGPU.y);
    const hInt = abs(hx).lessThan(1e-3).select(
      float(1.0),
      float(1.0).sub(exp(hx.negate())).div(hx),
    );
    const dn = vnoise3WGSL({ p: vec3(positionWorld.x.mul(0.006), positionWorld.z.mul(0.006), dustGPU.z) });
    const tau = dustGPU.x.mul(fd)
      .mul(exp(max(cameraPosition.y, 0.0).negate().div(dustGPU.y)))
      .mul(hInt)
      .mul(float(0.55).add(dn.mul(0.9)));
    return float(1.0).sub(exp(fd.negate().div(sharedGPU.hazeLength).sub(tau)));
  })();

  return fog(fogColor, fogFactor);
}

// ---------------------------------------------------------------- 地表材質
const groundPreWGSL = wgslFn(`
  fn groundPre(P: vec3<f32>, NgY: f32, relief: f32, tmZ: f32, inMid: f32) -> vec4<f32> {
    let n1 = fbmM(P * 0.11, 4);
    let n2 = fbmM(vec3<f32>(P.x * 0.011, P.y * 0.011, 3.0), 4);
    let slope = 1.0 - NgY;
    let rock = smoothstep(0.035, 0.16, slope + (n1 - 0.5) * 0.10 + (relief - 0.5) * 0.12);
    let sand = maprM(tmZ * inMid + (n1 - 0.5) * 1.1 + (n2 - 0.5) * 1.3, 0.06, 0.42) * (1.0 - rock);
    return vec4<f32>(n1, n2, rock, sand);
  }
`, [NOISE_INC]);

const groundStrataWGSL = wgslFn(`
  fn groundStrata(P: vec3<f32>, dist: f32, n2: f32) -> vec3<f32> {
    let farS = smoothstep(300.0, 2500.0, dist);
    let zS = P.z + 6.0 * n2;
    var strata = 0.0;
    if (farS < 1.0) { strata = fbmM(vec3<f32>(P.x * 0.004, P.y * 0.004, zS * 0.55), 4); }
    if (farS > 0.0) { strata = mix(strata, fbmM(vec3<f32>(P.x * 0.004, P.y * 0.004, zS * 0.07), 4), farS); }
    return mix(vec3<f32>(0.60, 0.55, 0.52), vec3<f32>(1.30, 1.20, 1.06), maprM(strata, 0.33, 0.67));
  }
`, [NOISE_INC]);

const groundToneWGSL = wgslFn(`
  fn groundTone(
    P: vec3<f32>, NgY: f32, colIn: vec3<f32>,
    rock: f32, sand: f32, openness: f32, cracks: f32, occ: f32, dist: f32, uTemp: f32
  ) -> vec4<f32> {
    var col = colIn * mix(vec3<f32>(1.10, 1.02, 0.94), vec3<f32>(0.72, 0.66, 0.62), maprM(fbmM(P * 0.004, 4), 0.3, 0.7));
    let sp = rot2v(0.35, P.xy) * vec2<f32>(0.09, 0.55);
    let streak = fbmM(vec3<f32>(sp.x, sp.y, 2.0), 3);
    col *= mix(1.0, mix(0.80, 1.14, maprM(streak, 0.3, 0.7)), 1.0 - rock);
    col *= mix(0.50, 1.18, openness) * (1.0 - 0.80 * cracks);
    let cold = coldBandM(uTemp);
    let hot = hotBandM(uTemp);
    var frost = 0.0;
    if (cold > 0.0) {
      let cavity = 0.5 * (1.0 - openness) + 0.5 * (1.0 - maprM(lum3M(col), 0.04, 0.28));
      let fp = rot2v(0.35, P.xy) * vec2<f32>(0.25, 1.1);
      frost = frostCoverM(P, 0.88 * smoothstep(0.60, 0.97, NgY), cavity * 0.8 + 0.35 * fbmM(vec3<f32>(fp.x, fp.y, 7.0), 3), uTemp) * (1.0 - 0.85 * cracks);
    }
    col = mix(col, vec3<f32>(0.055, 0.042, 0.036) * (0.4 + 0.7 * lum3M(col) / 0.2), hot);
    let outCol = mix(col, frostColM(P) * mix(0.75, 1.0, openness), frost) * (1.0 - 0.72 * occ);
    return vec4<f32>(outCol, frost);
  }
`, [NOISE_INC]);

const groundRoughEmisRippleWGSL = wgslFn(`
  fn groundRoughness(P: vec3<f32>, sand: f32, rock: f32, frost: f32, dist: f32) -> f32 {
    var gRough = mix(mix(0.92, 0.97, sand), 0.86, rock);
    if (frost > 0.0) {
      gRough = mix(gRough, mix(0.85, 0.28, maprM(fbmM(P * 0.45 + 40.0, 4), 0.56, 0.68)), frost);
    }
    return max(gRough, 0.85 * smoothstep(30.0, 250.0, dist));
  }
`, [NOISE_INC]);

const groundLavaWGSL = wgslFn(`
  fn groundLava(P: vec3<f32>, e1: f32, e2: f32, cellPx: f32, rock: f32, inMid: f32, uTemp: f32) -> vec3<f32> {
    let hot = hotBandM(uTemp);
    if (hot <= 0.001) { return vec3<f32>(0.0); }
    let heatN = maprM(fbmM(P * 0.045 + 3.0, 4), 0.38, 0.66);
    let wd = 0.004 + 0.022 * fbmM(P * 0.9 + 9.0, 3) * heatN;
    let wm = max(cellPx, 0.014);
    let c1 = (1.0 - smoothstep(0.0, max(wd, wm), e1)) * min(1.0, 1.4 * wd / wm);
    let px2 = cellPx * 4.0;
    let c2 = (1.0 - smoothstep(0.0, max(0.02, px2), e2)) * min(1.0, 0.02 / max(px2, 1e-4));
    let glow = exp(-e1 * 22.0) * 0.02 * step(e1, 0.249);
    let I = (c1 + 0.22 * c2 * heatN + glow) * (0.12 + 0.88 * heatN) * hot * (1.0 - 0.75 * rock) * inMid;
    return mix(vec3<f32>(0.9, 0.10, 0.006), vec3<f32>(1.0, 0.52, 0.07), smoothstep(0.15, 0.7, c1 * heatN)) * I * 12.0;
  }
`, [NOISE_INC]);

const rippleSlopeWGSL = wgslFn(`
  fn rippleSlope(p: vec3<f32>) -> f32 {
    return 9.0 * cos(p.x * 18.0 + 6.0 * (fbmM(p * 0.9, 3) * 2.0 - 1.0));
  }
`, [NOISE_INC]);

function rot2JS(ang, v) {
  const c = Math.cos(ang), s = Math.sin(ang);
  return vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));
}

// 地面材質要等地形資料下載完才能建立；貼圖先由這裡開始下載，與地形同時進行（tex 有快取，重複呼叫取得同一張）
export function groundTexturesGPU(aniso) {
  const a = Math.min(8, aniso);
  return {
    sandD: tex('sandy_gravel_02', 'diff', a), sandN: tex('sandy_gravel_02', 'nor_gl', a),
    crustD: tex('rock_boulder_cracked', 'diff', a), crustN: tex('rock_boulder_cracked', 'nor_gl', a),
    cliffD: tex('cliff_side', 'diff', a), cliffN: tex('cliff_side', 'nor_gl', a),
  };
}

export function groundMaterialGPU(aniso, maps, meta, contactTex) {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const { sandD, sandN, crustD, crustN, cliffD, cliffN } = groundTexturesGPU(aniso);
  const mapSizeX = float(2 * meta.half[0]);
  const mapSizeY = float(2 * meta.half[1]);
  const mapSizeZ = float(meta.crack_tile);

  // 在同一個 Fn 內算出 diffuse、roughness、emissive、worldNormal，透過 struct/共用計算避免重複取樣
  const sampleLayer = (tD, tN, p, px, py, ang, size, offX, offY, w, cAcc, nAcc) => {
    If(w.greaterThan(0.0), () => {
      const inv = 1 / size;
      const pRot = ang === 0 ? p : rot2JS(ang, p);
      const dxRot = ang === 0 ? px : rot2JS(ang, px);
      const dyRot = ang === 0 ? py : rot2JS(ang, py);
      const uvL = pRot.mul(inv).add(vec2(offX, offY));
      const dxL = dxRot.mul(inv);
      const dyL = dyRot.mul(inv);
      cAcc.addAssign(texture(tD, uvL).grad(dxL, dyL).rgb.mul(w));
      const t = texture(tN, uvL).grad(dxL, dyL).rgb.mul(2.0).sub(1.0);
      const nXY = ang === 0 ? t.xy : rot2JS(-ang, t.xy);
      nAcc.addAssign(vec3(nXY.x, nXY.y, t.z).mul(w));
    });
  };

  // 在單一 Fn 內算出 diffuse、roughness、emissive、worldNormal，打包進 mat4 供四通道共用（避免重複取樣 4 次）
  const gMat4 = Fn(() => {
    const P = vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y).toVar('gP');
    const dist = positionWorld.sub(cameraPosition).length().toVar('gDist');
    const dPx = dFdx(P.xy).toVar('gDPx');
    const dPy = dFdy(P.xy).toVar('gDPy');
    const pxl = max(dPx.length(), dPy.length()).toVar('gPxl');

    // 俯視地形圖（layer 0 中圖、layer 1 近圖）
    const ext = max(abs(P.x), abs(P.y));
    const inNear = float(1.0).sub(smoothstep(0.80, 0.97, ext.mul(2.0).div(mapSizeY)));
    const inMid = float(1.0).sub(smoothstep(0.80, 0.97, ext.mul(2.0).div(mapSizeX))).toVar('gInMid');
    const tm0 = texture(maps, P.xy.div(mapSizeX).add(0.5)).depth(int(0));
    const tm1 = texture(maps, P.xy.div(mapSizeY).add(0.5)).depth(int(1));
    const tm = mix(tm0, tm1, inNear).toVar('gTm');
    const nmX = tm.x.mul(2.0).sub(1.0);
    const nmZ = tm.y.mul(2.0).sub(1.0).negate();
    const nmY = sqrt(max(float(1.0).sub(nmX.mul(nmX).add(nmZ.mul(nmZ))), 0.02));
    const Ng = mix(axisNormal(normalGeometry), vec3(nmX, nmY, nmZ), inMid).normalize().toVar('gNg');
    const relief = mix(float(0.5), tm.w, inMid);
    const openness = clamp(relief.sub(0.22).div(0.40), 0.0, 1.0).toVar('gOpen');

    const pre = vec4(0.0).toVar('gPre');
    pre.assign(groundPreWGSL({ P, NgY: Ng.y, relief, tmZ: tm.z, inMid }));
    const n1 = pre.x;
    const n2 = pre.y;
    const rock = pre.z;
    const sandRaw = pre.w;
    const farT = smoothstep(25.0, 160.0, dist).toVar('gFarT');
    const vari = clamp(n1.sub(0.35).div(0.30), 0.0, 1.0).toVar('gVari');

    // 預先在均勻控制流算好側投影螢幕導數
    const pX = vec2(P.x, P.z.add(n1.mul(0.35))).toVar('gPX');
    const pY = vec2(P.y, pX.y).toVar('gPY');
    const xx = dFdx(pX).toVar('gXX');
    const xy = dFdy(pX).toVar('gXY');
    const yx = dFdx(pY).toVar('gYX');
    const yy = dFdy(pY).toVar('gYY');

    const cSand = vec3(0.0).toVar();
    const nSand = vec3(0.0).toVar();
    If(sandRaw.greaterThan(0.0), () => {
      sampleLayer(sandD, sandN, P.xy, dPx, dPy, 0.0, 2.53, 0.0, 0.0, float(1.0).sub(vari), cSand, nSand);
      sampleLayer(sandD, sandN, P.xy, dPx, dPy, 0.9, 7.84, 0.37, 0.71, vari, cSand, nSand);
      cSand.mulAssign(vec3(1.42, 1.16, 0.90));
    });

    const cCrust = vec3(0.0).toVar();
    const nCrust = vec3(0.0).toVar();
    const kMix = float(0.25).add(vari.mul(0.5));
    sampleLayer(crustD, crustN, P.xy, dPx, dPy, 0.4, 2.6, 0.0, 0.0, float(1.0).sub(farT).mul(float(1.0).sub(kMix)), cCrust, nCrust);
    sampleLayer(crustD, crustN, P.xy, dPx, dPy, 2.0, 8.7, 0.0, 0.0, float(1.0).sub(farT).mul(kMix), cCrust, nCrust);
    sampleLayer(crustD, crustN, P.xy, dPx, dPy, 2.0, 41.0, 0.0, 0.0, farT, cCrust, nCrust);
    cCrust.mulAssign(vec3(0.62, 0.58, 0.55));

    const swRaw = pow(abs(vec2(Ng.z, Ng.x)).add(1e-3), vec2(4.0));
    const sw = swRaw.div(swRaw.x.add(swRaw.y)).toVar('gSw');
    const cRock = vec3(0.0).toVar();
    const tRock = vec3(0.0).toVar();
    If(rock.greaterThan(0.0), () => {
      sampleLayer(cliffD, cliffN, pX, xx, xy, 0.0, 3.4, 0.0, 0.0, sw.x.mul(float(1.0).sub(farT)), cRock, tRock);
      sampleLayer(cliffD, cliffN, pY, yx, yy, 0.0, 3.4, 0.31, 0.31, sw.y.mul(float(1.0).sub(farT)), cRock, tRock);
      sampleLayer(cliffD, cliffN, pX, xx, xy, 0.0, 27.0, 0.0, 0.0, sw.x.mul(farT), cRock, tRock);
      sampleLayer(cliffD, cliffN, pY, yx, yy, 0.0, 27.0, 0.31, 0.31, sw.y.mul(farT), cRock, tRock);
      const rLum = dot(cRock, vec3(0.2126, 0.7152, 0.0722));
      cRock.assign(mix(vec3(rLum), cRock, 0.55).mul(vec3(1.02, 0.88, 0.76)).mul(groundStrataWGSL({ P, dist, n2 })));
    });

    // 龜裂網（layer 2）
    const ck = texture(maps, P.xy.div(mapSizeZ)).depth(int(2)).toVar('gCk');
    const cellPx = pxl.mul(16 / 48).toVar('gCellPx');
    const e1 = ck.x.mul(0.25).toVar('gE1');
    const e2 = ck.y.mul(0.25).toVar('gE2');
    const crackZone = clamp(n2.add(n1.sub(0.5).mul(0.35)).sub(0.36).div(0.16), 0.0, 1.0).mul(float(1.0).sub(rock)).toVar('gCZone');
    const cw = float(0.010).add(n1.mul(0.022));
    const line1 = float(1.0).sub(smoothstep(cw.mul(0.4), max(cw, cellPx), e1)).mul(min(float(1.0), cw.div(max(cellPx, 1e-4))));
    const px4 = cellPx.mul(4.0);
    const line2 = float(1.0).sub(smoothstep(0.02, max(float(0.06), px4), e2)).mul(min(float(1.0), float(0.06).div(max(px4, 1e-4))));
    const cracks = max(line1, line2.mul(0.55).mul(clamp(n1.sub(0.45).div(0.15), 0.0, 1.0)))
      .mul(crackZone).mul(float(1.0).sub(sandRaw.mul(0.8))).toVar('gCracks');
    cCrust.mulAssign(mix(float(1.0), float(0.80).add(ck.z.mul(0.40)), crackZone).mul(mix(float(1.0), float(0.92).add(ck.w.mul(0.16)), crackZone)));

    const cCrustLum = clamp(dot(cCrust, vec3(0.2126, 0.7152, 0.0722)).sub(0.05).div(0.25), 0.0, 1.0);
    const sand = smoothstep(0.25, 0.75, sandRaw.add(float(0.5).sub(cCrustLum).mul(0.55).mul(sandRaw).mul(float(1.0).sub(sandRaw)).mul(4.0))).toVar('gSand');
    const colMix = mix(mix(cCrust, cSand, sand), cRock, rock);

    // 岩塊落地接觸陰影
    const cuv = positionWorld.xz.div(contactGPU.half.mul(2.0)).add(0.5);
    const inContact = cuv.x.greaterThan(0.0).and(cuv.y.greaterThan(0.0)).and(cuv.x.lessThan(1.0)).and(cuv.y.lessThan(1.0));
    const occ = inContact.select(texture(contactTex, clamp(cuv, 0.0, 1.0)).level(0).r.mul(contactGPU.on), float(0.0));

    const toned = vec4(0.0).toVar('gToned');
    toned.assign(groundToneWGSL({ P, NgY: Ng.y, colIn: colMix, rock, sand, openness, cracks, occ, dist, uTemp: tempGPU }));
    const diffuse = toned.rgb;
    const frost = toned.a;
    const gRough = groundRoughEmisRippleWGSL({ P, sand, rock, frost, dist });
    const gEmis = groundLavaWGSL({ P, e1, e2, cellPx, rock, inMid, uTemp: tempGPU });

    // 世界空間法線
    const T = vec3(float(1.0).sub(Ng.x.mul(Ng.x)), Ng.y.mul(Ng.x).negate(), Ng.z.mul(Ng.x).negate()).normalize().toVar('gT');
    const B = cross(Ng, T).toVar('gB');
    const nTop = mix(nCrust, nSand, sand);
    const dTop = T.mul(nTop.x).add(B.mul(nTop.y))
      .mul(mix(mix(float(1.15), float(1.0), sand), float(0.7), frost))
      .mul(float(1.0).sub(smoothstep(8.0, 60.0, dist).mul(0.55)));
    const dSide = vec3(sw.x, 0.0, sw.y.negate()).mul(tRock.x).add(vec3(0.0, 1.0, 0.0).mul(tRock.y))
      .mul(mix(float(2.2), float(1.4), frost));
    const nW = Ng.add(mix(dTop, dSide, rock)).normalize().toVar();

    If(dist.lessThan(40.0).and(crackZone.greaterThan(0.0)), () => {
      const eps = max(float(0.03), pxl);
      const gx = texture(maps, P.xy.add(vec2(eps, 0.0)).div(mapSizeZ)).depth(int(2)).level(0).x
        .sub(texture(maps, P.xy.sub(vec2(eps, 0.0)).div(mapSizeZ)).depth(int(2)).level(0).x);
      const gy = texture(maps, P.xy.add(vec2(0.0, eps)).div(mapSizeZ)).depth(int(2)).level(0).x
        .sub(texture(maps, P.xy.sub(vec2(0.0, eps)).div(mapSizeZ)).depth(int(2)).level(0).x);
      const wBend = exp(e1.mul(-38.0)).mul(2.4).mul(crackZone)
        .mul(float(1.0).sub(sand.mul(0.7))).mul(float(1.0).sub(smoothstep(20.0, 40.0, dist)));
      nW.assign(nW.sub(T.mul(gx).add(B.mul(gy)).mul(wBend)).normalize());
    });

    const cold = clamp(tempGPU.add(0.3).div(-0.9), 0.0, 1.0);
    const zone = sand.mul(float(1.0).sub(cold.mul(0.45))).mul(float(1.0).sub(smoothstep(40.0, 90.0, dist)));
    If(zone.greaterThan(0.01), () => {
      nW.assign(nW.sub(T.mul(rippleSlopeWGSL({ p: P }).mul(zone).mul(0.010))).normalize());
    });

    return packMat4WGSL({
      c0: vec4(diffuse, gRough),
      c1: vec4(gEmis, 0.0),
      c2: vec4(nW, 0.0),
    });
  })().toConst('gPacked');

  mat.colorNode = vec4(gMat4.element(0).xyz, 1.0);
  mat.roughnessNode = gMat4.element(0).w;
  mat.emissiveNode = gMat4.element(1).xyz;
  mat.normalNode = gMat4.element(2).xyz.transformNormalByViewMatrix(cameraViewMatrix).normalize();
  return mat;
}

const packMat4WGSL = wgslFn(`
  fn packMat4(c0: vec4<f32>, c1: vec4<f32>, c2: vec4<f32>) -> mat4x4<f32> {
    return mat4x4<f32>(c0, c1, c2, vec4<f32>(0.0, 0.0, 0.0, 1.0));
  }
`);

// ---------------------------------------------------------------- 建築石材
const stoneWeatherWGSL = wgslFn(`
  fn stoneWeather(baseCol: vec3<f32>, P: vec3<f32>, nwY: f32, uTemp: f32, weather: f32) -> vec4<f32> {
    var col = baseCol;
    if (weather > 0.5) {
      col *= mix(vec3<f32>(1.0), vec3<f32>(0.62, 0.55, 0.48), maprM(fbmM(P * 0.05, 6), 0.35, 0.75));
      col *= mix(vec3<f32>(1.0), vec3<f32>(0.6, 0.55, 0.5), maprM(fbmM(P * vec3<f32>(0.4, 0.4, 0.033), 4), 0.45, 0.7));
      let sandLine = maprM(P.z + fbmM(P * 0.3, 4) * 2.0, 4.0, 0.5);
      col = mix(col, vec3<f32>(0.5, 0.3, 0.17), sandLine);
      let block = hash13M(floor(vec3<f32>(P.x / 3.0, P.y / 3.0, P.z / 1.5) + 0.01));
      col *= 0.78 + 0.44 * block;
      let chip = maprM(fbmM(P * 1.3 + 50.0, 4), 0.60, 0.68);
      col = mix(col, col * 1.55 + vec3<f32>(0.03, 0.02, 0.01), chip * 0.6);
      col = mix(col, vec3<f32>(0.46, 0.30, 0.18), smoothstep(0.6, 0.95, nwY) * (0.45 + 0.55 * maprM(fbmM(P * 0.8, 3), 0.35, 0.6)));
    }
    col = mix(col, vec3<f32>(0.055, 0.042, 0.036) * (0.5 + 2.0 * lum3M(col)), hotBandM(uTemp));
    let sFrost = frostCoverM(P, smoothstep(-0.1, 0.9, nwY), 1.0 - maprM(lum3M(col), 0.05, 0.4), uTemp);
    col = mix(col, frostColM(P), sFrost);
    return vec4<f32>(col, sFrost);
  }
`, [NOISE_INC]);

export function stoneMaterialGPU(aniso, id, size, tint, normalScale = 1.0, weathering = true) {
  const rep = (t) => { const c = t.clone(); c.repeat.set(1 / size, 1 / size); c.needsUpdate = true; return c; };
  const diffTex = rep(tex(id, 'diff', aniso));
  const roughTex = rep(tex(id, 'rough', aniso));
  const norTex = rep(tex(id, 'nor_gl', aniso));

  const mat = new THREE.MeshStandardNodeMaterial({
    normalMap: norTex,
    normalScale: new THREE.Vector2(normalScale, normalScale),
    color: new THREE.Color(...tint),
    roughness: 1,
    metalness: 0,
  });

  const uvScaled = uv().mul(1 / size);
  const res = Fn(() => {
    const baseCol = texture(diffTex, uvScaled).rgb.mul(materialColor);
    const P = vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y);
    const nwY = axisNormal(normalGeometry).y;
    return stoneWeatherWGSL({ baseCol, P, nwY, uTemp: tempGPU, weather: float(weathering ? 1.0 : 0.0) });
  })().toConst('stoneRes');

  mat.colorNode = vec4(res.rgb, 1.0);
  mat.roughnessNode = mix(texture(roughTex, uvScaled).g.mul(materialRoughness), float(0.6), res.a);
  return mat;
}

// ---------------------------------------------------------------- 散落岩塊（InstancedMesh，三向投影＋螢幕導數凹凸）
const rockFullWGSL = wgslFn(`
  fn rockFull(
    rcIn: vec3<f32>, rockRVal: f32, vLocal: vec3<f32>, P: vec3<f32>, nwY: f32,
    vRnd: f32, vBase: f32, uTemp: f32
  ) -> mat4x4<f32> {
    var rc = rcIn * vec3<f32>(0.95, 0.72, 0.58);
    let strata = fbmM(vec3<f32>(vLocal.x * 0.7, vLocal.y * 0.7, vLocal.z * 9.0 + vRnd * 20.0), 4);
    let rLum = 0.8 * dot(rc, vec3<f32>(0.3, 0.59, 0.11))
      + 0.7 * fbmM(vLocal * 3.0, 6) + 0.6 * fbmM(vLocal * 11.0 + 4.0, 4) + 0.5 * strata;
    rc *= mix(vec3<f32>(0.72, 0.66, 0.64), vec3<f32>(1.18, 1.08, 0.98), vRnd) * mix(0.66, 1.22, maprM(strata, 0.3, 0.7));
    rc *= mix(0.6, 1.0, maprM(fbmM(vLocal * 5.0 + 8.0, 4), 0.32, 0.52));
    let sand = max(
      smoothstep(0.55, 0.95, nwY) * 0.75 * maprM(fbmM(P * 1.6, 4), 0.35, 0.6),
      maprM(vBase + 0.35 * fbmM(P * 2.5, 3), 0.42, 0.12) * 0.85
    );
    rc = mix(rc, vec3<f32>(0.27, 0.17, 0.11), sand);
    rc = mix(rc, vec3<f32>(0.055, 0.042, 0.036) * (0.5 + 2.0 * lum3M(rc)), hotBandM(uTemp));
    let rFrost = frostCoverM(P, smoothstep(-0.15, 0.85, nwY), 1.0 - maprM(rLum, 0.7, 1.4), uTemp);
    let outCol = mix(rc, frostColM(P), rFrost);
    let outRough = mix(rockRVal, 0.6, rFrost);
    return mat4x4<f32>(
      vec4<f32>(outCol, outRough),
      vec4<f32>(rLum, rFrost, 0.0, 0.0),
      vec4<f32>(0.0),
      vec4<f32>(0.0, 0.0, 0.0, 1.0)
    );
  }
`, [NOISE_INC]);

export function rockMaterialGPU(aniso) {
  const mat = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 });
  const rockD = tex('rock_face_03', 'diff', aniso);
  const rockR = tex('rock_face_03', 'rough', aniso);

  const aRock = attribute('aRock', 'vec3');   // 岩塊落地點（instanceMatrix 的平移）
  const vLocal = varying(positionGeometry, 'vRockLocal');
  const vLocalN = varying(normalGeometry, 'vRockLocalN');
  const vRnd = varying(fract(sin(dot(aRock, vec3(12.9898, 78.233, 37.719))).mul(43758.5453)), 'vRockRnd');
  const vBase = varying(positionWorld.y.sub(aRock.y), 'vRockBase');

  const triplanar = (t, p, w) => texture(t, p.yz).mul(w.x).add(texture(t, p.xz).mul(w.y)).add(texture(t, p.xy).mul(w.z));

  const rPack = Fn(() => {
    const rp = vLocal.add(vRnd.mul(37.0)).div(1.2);
    const twRaw = pow(abs(vLocalN.normalize()), vec3(4.0));
    const tw = twRaw.div(twRaw.x.add(twRaw.y).add(twRaw.z));
    const rcIn = triplanar(rockD, rp, tw).rgb;
    const rockRVal = triplanar(rockR, rp, tw).r;
    const P = vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y);
    const nwY = axisNormal(attribute('aRockX', 'vec3').mul(normalGeometry.x).add(attribute('aRockY', 'vec3').mul(normalGeometry.y)).add(attribute('aRockZ', 'vec3').mul(normalGeometry.z))).y;
    return rockFullWGSL({ rcIn, rockRVal, vLocal, P, nwY, vRnd, vBase, uTemp: tempGPU });
  })().toConst('rockPack');

  mat.colorNode = vec4(rPack.element(0).xyz, 1.0);
  mat.roughnessNode = rPack.element(0).w;
  mat.normalNode = Fn(() => {
    const rLum = rPack.element(1).x;
    const vSigmaX = dFdx(positionView);
    const vSigmaY = dFdy(positionView);
    const vN = normalView.normalize();
    const R1 = cross(vSigmaY, vN);
    const R2 = cross(vN, vSigmaX);
    const fDet = dot(vSigmaX, R1).mul(faceDirection);
    const fade = float(1.0).sub(smoothstep(0.03, 0.12, fwidth(vLocal).length()));
    const dH = vec2(dFdx(rLum), dFdy(rLum)).mul(0.045).mul(fade);
    const vGrad = sign(fDet).mul(R1.mul(dH.x).add(R2.mul(dH.y)));
    const perturbed = vN.mul(abs(fDet)).sub(vGrad);
    return abs(fDet).greaterThan(1e-10).select(perturbed.normalize(), vN);
  })();

  return mat;
}

// ---------------------------------------------------------------- C8 巨擺多股粗麻繩
const cableShadeWGSL = wgslFn(`
  fn cableShade(baseCol: vec3<f32>, P: vec3<f32>, uTemp: f32) -> vec4<f32> {
    let twist = 0.5 + 0.5 * sin(P.z * 14.0 + P.x * 8.0 + fbmM(P * 3.0, 3) * 4.0);
    var col = baseCol * (0.68 + 0.52 * twist);
    col = mix(col, vec3<f32>(0.04, 0.03, 0.025), hotBandM(uTemp));
    let rFrost = frostCoverM(P, 0.5, 0.6, uTemp);
    col = mix(col, frostColM(P), rFrost);
    return vec4<f32>(col, rFrost);
  }
`, [NOISE_INC]);

export function cableMaterialGPU() {
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x4a3826, metalness: 0, roughness: 0.92 });
  const res = Fn(() => {
    const P = vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y);
    return cableShadeWGSL({ baseCol: materialColor, P, uTemp: tempGPU });
  })().toConst('cableRes');
  mat.colorNode = vec4(res.rgb, 1.0);
  mat.roughnessNode = mix(materialRoughness, float(0.65), res.a);
  return mat;
}

// ---------------------------------------------------------------- 金字塔洞門與乾倉門洞深暗石口
export function portalVoidMaterialGPU() {
  return new THREE.MeshStandardNodeMaterial({ color: 0x0b0908, metalness: 0, roughness: 0.96 });
}

// ---------------------------------------------------------------- C8 觀星台青銅器
const bronzeShadeWGSL = wgslFn(`
  fn bronzeShade(baseCol: vec3<f32>, P: vec3<f32>, nwY: f32, uTemp: f32) -> vec4<f32> {
    let pat = maprM(fbmM(P * 0.45, 4), 0.35, 0.72);
    var col = mix(baseCol, vec3<f32>(0.14, 0.24, 0.20), pat * 0.45);
    col = mix(col, vec3<f32>(0.08, 0.04, 0.03), hotBandM(uTemp) * 0.8);
    let bFrost = frostCoverM(P, smoothstep(-0.1, 0.85, nwY), 0.4, uTemp);
    col = mix(col, frostColM(P), bFrost);
    return vec4<f32>(col, bFrost);
  }
`, [NOISE_INC]);

export function bronzeMaterialGPU() {
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x4d3d24, metalness: 0.72, roughness: 0.46 });
  const res = Fn(() => {
    const P = vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y);
    return bronzeShadeWGSL({ baseCol: materialColor, P, nwY: axisNormal(normalGeometry).y, uTemp: tempGPU });
  })().toConst('bronzeRes');
  mat.colorNode = vec4(res.rgb, 1.0);
  mat.roughnessNode = mix(materialRoughness, float(0.62), res.a);
  return mat;
}

// ---------------------------------------------------------------- C7 隨溫度變化的湖泊
const lakeShadeWGSL = wgslFn(`
  fn lakeShade(P: vec3<f32>, uTemp: f32, dustZ: f32) -> mat4x4<f32> {
    let ice = smoothstep(-0.22, -0.68, uTemp);
    let deepIce = smoothstep(-0.55, -1.08, uTemp);
    let dry = smoothstep(0.22, 0.62, uTemp);
    let water = (1.0 - ice) * (1.0 - dry);
    let t = dustZ * 6.0;
    let waterCol = vec3<f32>(0.025, 0.048, 0.068);
    let w1 = fbmM(vec3<f32>(P.x * 0.22 + t * 0.35, P.y * 0.22 - t * 0.2, t * 0.08), 3);
    let w2 = fbmM(vec3<f32>(P.x * 0.65 - t * 0.25, P.y * 0.65 + t * 0.4, t * 0.12), 3);
    let rip = vec2<f32>(w1 - 0.5, w2 - 0.5) * 0.075 * water;
    let iceN = fbmM(P * 0.14, 4);
    let dustCover = mix(0.32, 0.78, deepIce) * (0.65 + 0.55 * iceN);
    let iceBase = mix(vec3<f32>(0.46, 0.56, 0.66), vec3<f32>(0.30, 0.22, 0.16), dustCover);
    let mudN = fbmM(P * 0.25 + 4.0, 4);
    let ck = 1.0 - smoothstep(0.0, 0.08, voronoiEdgeM(P.xy * 0.32 + mudN * 0.5));
    var dryCol = mix(vec3<f32>(0.18, 0.13, 0.09), vec3<f32>(0.05, 0.035, 0.03), ck * 0.75);
    dryCol = mix(dryCol, vec3<f32>(0.045, 0.035, 0.03), hotBandM(uTemp) * 0.6);
    let diffuse = mix(mix(waterCol, iceBase, ice), dryCol, dry);
    let lRough = mix(mix(0.06 + 0.05 * w1, mix(0.35, 0.82, dustCover), ice), 0.92, dry);
    let lNormal = normalize(vec3<f32>(rip.x, 1.0, rip.y));
    let dryGlow = vec3<f32>(0.85, 0.14, 0.015) * ck * smoothstep(0.45, 0.85, uTemp) * dry * 1.4;
    return mat4x4<f32>(
      vec4<f32>(diffuse, lRough),
      vec4<f32>(lNormal, water),
      vec4<f32>(dryGlow, 0.0),
      vec4<f32>(0.0, 0.0, 0.0, 1.0)
    );
  }
`, [NOISE_INC]);

export function lakeMaterialGPU(skyCubeTex) {
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x0e1820, metalness: 0.05, roughness: 0.08 });
  const lPack = Fn(() => {
    const P = vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y);
    return lakeShadeWGSL({ P, uTemp: tempGPU, dustZ: dustGPU.z });
  })().toConst('lakePack');

  const lNormal = lPack.element(1).xyz;
  const water = lPack.element(1).w;
  const dryGlow = lPack.element(2).xyz;

  mat.colorNode = vec4(lPack.element(0).xyz, 1.0);
  mat.roughnessNode = lPack.element(0).w;
  mat.normalNode = lNormal.transformNormalByViewMatrix(cameraViewMatrix).normalize();
  mat.emissiveNode = Fn(() => {
    const emis = dryGlow.toVar();
    If(water.greaterThan(0.01), () => {
      const V = cameraPosition.sub(positionWorld).normalize();
      const R = reflect(V.negate(), lNormal);
      const F = float(0.04).add(float(0.96).mul(pow(float(1.0).sub(clamp(dot(V, lNormal), 0.0, 1.0)), 4.0)));
      const refl = cubeTexture(skyCubeTex, vec3(R.x, max(R.y, 0.02), R.z), 0).rgb;
      emis.addAssign(refl.mul(F).mul(water).mul(0.72));
    });
    return emis;
  })();

  return mat;
}

// ---------------------------------------------------------------- C9 曠野枯樹
const woodShadeWGSL = wgslFn(`
  fn woodShade(baseCol: vec3<f32>, P: vec3<f32>, nwY: f32, uTemp: f32) -> vec4<f32> {
    let bark = fbmM(vec3<f32>(P.x * 6.0, P.y * 6.0, P.z * 1.4), 4);
    var col = baseCol * (0.65 + 0.75 * bark);
    col = mix(col, vec3<f32>(0.035, 0.025, 0.02), hotBandM(uTemp));
    let wFrost = frostCoverM(P, smoothstep(-0.1, 0.85, nwY), 0.55, uTemp);
    col = mix(col, frostColM(P), wFrost);
    return vec4<f32>(col, wFrost);
  }
`, [NOISE_INC]);

export function woodMaterialGPU() {
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x3b2f24, metalness: 0, roughness: 0.92 });
  const res = Fn(() => {
    const P = vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y);
    return woodShadeWGSL({ baseCol: materialColor, P, nwY: axisNormal(normalGeometry).y, uTemp: tempGPU });
  })().toConst('woodRes');
  mat.colorNode = vec4(res.rgb, 1.0);
  mat.roughnessNode = mix(materialRoughness, float(0.65), res.a);
  return mat;
}

// ---------------------------------------------------------------- C9 廢棄脫水人皮卷
const fiberShadeWGSL = wgslFn(`
  fn fiberShade(baseCol: vec3<f32>, P: vec3<f32>, absNwY: f32, uTemp: f32) -> vec4<f32> {
    let grain = fbmM(P * 8.0, 4);
    var col = baseCol * (0.72 + 0.55 * grain);
    col = mix(col, vec3<f32>(0.04, 0.03, 0.025), hotBandM(uTemp));
    let fFrost = frostCoverM(P, smoothstep(0.0, 0.9, absNwY), 0.5, uTemp);
    col = mix(col, frostColM(P), fFrost);
    return vec4<f32>(col, fFrost);
  }
`, [NOISE_INC]);

export function dryFiberMaterialGPU() {
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x7a6248, metalness: 0, roughness: 0.88, side: THREE.DoubleSide });
  const res = Fn(() => {
    const P = vec3(positionWorld.x, positionWorld.z.negate(), positionWorld.y);
    return fiberShadeWGSL({ baseCol: materialColor, P, absNwY: abs(axisNormal(normalGeometry).y), uTemp: tempGPU });
  })().toConst('fiberRes');
  mat.colorNode = vec4(res.rgb, 1.0);
  mat.roughnessNode = mix(materialRoughness, float(0.62), res.a);
  return mat;
}
