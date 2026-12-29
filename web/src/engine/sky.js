// 天空：三顆太陽各自查 Blender 多重散射天空 LUT（blender/export_sky_lut.py）後疊加，
// 再加星空（只在鏡頭直視時）與夜間氣輝。與 build_world() 的組成一致：
//   sky = Σ_i LUT(view, sun_i) · mix(1, sunColor_i, 0.6) · SKY_GAIN · min(flux_i, 60)
//       + airglow · NIGHT_GLOW · night（鏡頭直視時 ×0.4）+ stars · 8 · night
import * as THREE from 'three';

const SKY_GLSL = /* glsl */ `
precision highp sampler3D;
uniform sampler3D uLut;
uniform vec3 uSunDir[3];
uniform vec3 uSunTint[3];
uniform float uSunGain[3];
uniform float uGlow;
uniform float uStars;
uniform mat3 uStarRot;       // 地平座標 → 慣性座標（星空固定在慣性座標，隨行星自轉轉動）
uniform float uCamView;      // 1 = 鏡頭直視（加星空、氣輝 ×0.4）；0 = 照明用 cube map
uniform float uNElev, uEMin, uPow;
varying vec3 vDir;
const float PI = 3.14159265;

vec3 skyOne(vec3 d, vec3 s) {
  float es = max(asin(clamp(s.y, -1.0, 1.0)), uEMin);
  float ev = asin(clamp(d.y, -1.0, 1.0));
  vec2 dh = d.xz, sh = s.xz;
  float daz = (dot(dh, dh) < 1e-8 || dot(sh, sh) < 1e-8) ? 0.0 : acos(clamp(dot(normalize(dh), normalize(sh)), -1.0, 1.0));
  float kf = (uNElev - 1.0) * pow(clamp((es - uEMin) / (PI * 0.5 - uEMin), 0.0, 1.0), 1.0 / uPow);
  return texture(uLut, vec3(0.5 + daz / (2.0 * PI), ev / PI + 0.5, (kf + 0.5) / uNElev)).rgb;
}
float hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 hash33(vec3 p) { return vec3(hash13(p), hash13(p + 19.19), hash13(p + 47.7)); }
// Blender Voronoi F1（scale 140）於視線方向：距特徵點 < 0.05 處為星，亮度 = 隨機色 R^4
float stars(vec3 d) {
  vec3 x = d * 140.0, n = floor(x), f = fract(x);
  float best = 8.0, b = 0.0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 g = vec3(i, j, k), o = hash33(n + g);
    float dist = length(g + o - f);
    if (dist < best) { best = dist; b = hash13(n + g + 101.0); }
  }
  return clamp((0.05 - best) / 0.05, 0.0, 1.0) * pow(b, 4.0);
}
void main() {
  vec3 d = normalize(vDir);
  vec3 c = vec3(0.0);
  for (int i = 0; i < 3; i++) c += skyOne(d, uSunDir[i]) * uSunTint[i] * uSunGain[i];
  c += vec3(0.32, 0.42, 0.75) * uGlow * (1.0 - 0.6 * uCamView);
  if (uCamView > 0.5) c += vec3(0.8, 0.85, 1.0) * stars(uStarRot * d) * uStars;
  gl_FragColor = vec4(c, 1.0);
}`;

const VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = p.xyww;   // 永遠在最遠處
}`;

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

// 太陽本體的擺放距離：須在地形（最遠 6.7 km）之外，否則落日會畫在遠山前面；三顆依真實遠近（視半徑大者近）
// 分層，日食時近的才會整個遮住遠的
const SUN_DISTANCES = [10000, 15000, 20000];

// 地平座標（three.js：東 = +X、天頂 = +Y、北 = -Z）→ 慣性座標，與 sim/sky.py 的觀測者座標系相同
export function starMatrix({ omega, lat }, t, out) {
  const c = Math.cos(omega * t), s = Math.sin(omega * t), cl = Math.cos(lat), sl = Math.sin(lat);
  return out.set(-s, c * cl, c * sl, c, s * cl, s * sl, 0, sl, -cl);
}

export class Sky {
  static async create(meta) {
    const s = new Sky();
    await s.init(meta);
    return s;
  }

  async init(meta) {
    this.meta = meta;
    const lut = await loadLut();
    const mk = (camView) => new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: SKY_GLSL, side: THREE.BackSide, depthWrite: false,
      uniforms: {
        uLut: { value: lut.tex }, uSunDir: { value: [0, 1, 2].map(() => new THREE.Vector3(0, 1, 0)) },
        uSunTint: { value: meta.sun_colors.map((c) => new THREE.Vector3(...c.map((x) => 0.4 + 0.6 * x))) },
        uSunGain: { value: [0, 0, 0] }, uGlow: { value: 0 }, uStars: { value: 0 }, uStarRot: { value: new THREE.Matrix3() }, uCamView: { value: camView },
        uNElev: { value: lut.meta.n_elev }, uEMin: { value: lut.meta.e_min }, uPow: { value: lut.meta.power },
      },
    });
    this.domeMat = mk(1);
    this.cubeMat = mk(0);
    this.cubeMat.uniforms = { ...this.domeMat.uniforms, uCamView: { value: 0 } };  // 共用太陽狀態
    const geo = new THREE.SphereGeometry(1, 48, 24);
    this.dome = new THREE.Mesh(geo, this.domeMat);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = -1;
    // 照明／空氣透視用的低解析度 cube map（天空平滑、不含星點）
    this.cubeScene = new THREE.Scene();
    this.cubeScene.add(new THREE.Mesh(geo, this.cubeMat));
    this.cubeRT = new THREE.WebGLCubeRenderTarget(64, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.cubeCam = new THREE.CubeCamera(0.1, 10, this.cubeRT);
    // 太陽本體：發光強度 40（與 Blender 相同）
    this.suns = meta.sun_colors.map((c) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(...c).multiplyScalar(40), fog: false }));
      m.frustumCulled = false;
      return m;
    });
  }

  addTo(scene) {
    scene.add(this.dome, ...this.suns);
  }

  update(state, camera) {
    const u = this.domeMat.uniforms;
    starMatrix(this.meta.spin, state.t, u.uStarRot.value);
    for (let i = 0; i < 3; i++) {
      u.uSunDir.value[i].copy(state.sunDir[i]);
      u.uSunGain.value[i] = this.meta.sky_gain * Math.min(state.flux[i], 60);
      const rank = state.ang.filter((a, k) => a > state.ang[i] || (a === state.ang[i] && k < i)).length;
      const D = SUN_DISTANCES[rank], r = D * Math.sin(state.ang[i]);   // 球的視半徑 = asin(r / D)
      this.suns[i].position.copy(state.sunDir[i]).multiplyScalar(D).add(camera.position);
      this.suns[i].scale.setScalar(r);
    }
    u.uGlow.value = this.meta.night_glow * state.night;
    u.uStars.value = 8 * state.night;
    this.dome.position.copy(camera.position);
    this.dome.scale.setScalar(camera.far * 0.9);
  }

  renderCube(renderer) {
    this.cubeCam.update(renderer, this.cubeScene);
    return this.cubeRT.texture;
  }
}
