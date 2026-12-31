// 人列計算機各受光材質共用的部分（對應 WebGL 版 shaderlib.js 的 hook／FOG 與 army.js 的 fixHaze）：
//   HAZE       空氣透視＋沙塵；所有材質的最後一步
//   HC_LIGHTS  場景的光源清單：太陽之外的局部燈只在影響範圍內計算
//   HcMaterial MeshStandardNodeMaterial 加上這個場景要換掉的幾個光照項（環境光遮蔽、解析陰影、布的透光、陰影邊緣淡出）
import * as THREE from 'three/webgpu';
import {
  If, abs, cameraPosition, cameraViewMatrix, dFdx, dFdy, distance, faceDirection, float, inverseSqrt, lightShadowMatrix, materialReference, materialRoughness, max, min, modelNormalMatrix,
  normalLocal, normalView, normalViewGeometry, normalize, output, positionView, positionWorld, roughness, texture, uniform, uv, varying, vec3, vec4, diffuseColor,
} from 'three/tsl';
import { chunk, entry, named } from './wgsl_util.js';
import { DUST_WGSL, SKY_CUBE } from './sky_hc.js';

// ---------------------------------------------------------------- 空氣透視與沙塵
export const HAZE_LENGTH = named('uHazeLength', 10000);   // 晴朗的平原：亂紀元的 4 km 讓 6.5 km 見方的方陣從高空看整片發白
// 空氣透視取天空色的方向壓到地平線以上（直接取視線方向的話，鏡頭在高空時遠方地面會融入地平線以下的暗藍）。
// WebGPU 的 cube 是左手座標：取樣方向的 x 取負（three 的 CubeTextureNode 亦同）
export const HAZE = chunk(/* wgsl */ `
fn hazeColor(v: vec3f) -> vec3f {
  var d = normalize(v); d.y = max(d.y, 0.03); d = normalize(d);
  return textureSampleLevel(uSkyCube, uSkyCube_sampler, vec3f(-d.x, d.y, d.z), 0.0).xyz;
}
fn hcAtmosphere(c: vec3f, wp: vec3f, cam: vec3f) -> vec3f {
  let toFrag = wp - cam;
  return dustApply(mix(c, hazeColor(toFrag), 1.0 - exp(-length(toFrag) / render.uHazeLength)), cam, wp);
}
`, [DUST_WGSL, SKY_CUBE, HAZE_LENGTH]);
const FINISH = entry(/* wgsl */ `fn hcFinish(c: vec4f, wp: vec3f, cam: vec3f) -> vec4f { return vec4f(hcAtmosphere(c.xyz, wp, cam), c.w); }`, [HAZE]);

// ---------------------------------------------------------------- 陰影貼圖邊緣淡出
// 陰影貼圖只涵蓋鏡頭前方 160 m × 80 m（光空間，見 index.js 的 SHADOW_RX、SHADOW_RY），範圍外 three 一律當作照亮，
// 方陣裡地面與士兵的長影在貼圖邊界會一刀切斷、隨鏡頭滑動（review hc-r3-fix Finding 2）。方陣範圍內（|x|, |z| < uHcArmyHalf：
// 地面、士兵、騎兵、鼓樓）改為在貼圖邊緣 SHADOW_FADE（貼圖寬、高的比例：x 軸 10 m、y 軸 5 m，投到地面 13 m）內，
// 由貼圖的陰影漸變到退路：近景窗口的地面（材質的 hcShadowFallback）退到與遠景地面相同的解析陰影 sunShadow，長影在貼圖內外、
// 窗口內外都接得上；其他物件退到照亮。城樓在方陣外、不淡出：貼圖中心放在鏡頭前方 30 m 就是為了涵蓋城樓近景，淡出會讓
// 靠近貼圖邊緣的陰影變淡（實測幀 300 後牆的屋簷影）
const SHADOW_FADE = 0.0625;
// createArmy 設為 meta.half；scripts/test_hc_render.mjs 設為 0 以關閉淡出、單獨檢查陰影貼圖的涵蓋範圍
export const SHADOW_U = { uHcArmyHalf: named('uHcArmyHalf', 0) };
const shadowEdge = (name, fallback, includes) => entry(/* wgsl */ `fn ${name}(s: f32, sc: vec4f, wp: vec3f) -> f32 {
  if (max(abs(wp.x), abs(wp.z)) >= render.uHcArmyHalf) { return s; }
  let uv = sc.xy / sc.w; let e = min(uv, 1.0 - uv);
  let w = smoothstep(0.0, ${SHADOW_FADE}, min(e.x, e.y));
  if (w >= 1.0) { return s; }
  return mix(${fallback}, s, w);
}`, [SHADOW_U.uHcArmyHalf, ...includes]);
const EDGE_LIT = shadowEdge('hcShadowEdge', '1.0', []);
export const shadowEdgeDda = (trace) => shadowEdge('hcShadowEdgeDda', 'sunShadow(wp + vec3f(0.0, 0.02, 0.0))', [trace]);

// ---------------------------------------------------------------- 光源
// 局部光源（鼓樓燈火的點光、開場側逆光的聚光）只在影響範圍內計算：範圍外的距離衰減本來就是 0（cutoff 距離外為 0），略過不改變
// 結果。uHcLocal[0]：點光（xyz 中心、w 半徑），[1]：聚光；w < 0 表示不限（index.js 設定）
const LOCAL = [named('uHcLocalP', new THREE.Vector4(0, 0, 0, -1)), named('uHcLocalS', new THREE.Vector4(0, 0, 0, -1))];
export const LOCAL_LIGHTS_U = { uHcLocal: { value: LOCAL.map((n) => n.value) } };
class HcLightsNode extends THREE.LightsNode {
  static get type() { return 'HcLightsNode'; }
  setupLights(builder, nodes) {
    const local = [[], []];
    for (const n of nodes) {
      if (n.light?.isPointLight) local[0].push(n);
      else if (n.light?.isSpotLight) local[1].push(n);
      else n.build(builder);   // 環境光（EnvironmentNode）與太陽
    }
    const wp = builder.material.hcWorld ?? positionWorld;
    local.forEach((list, k) => {
      if (list.length) If(LOCAL[k].w.lessThan(0).or(distance(wp, LOCAL[k].xyz).lessThan(LOCAL[k].w)), () => { for (const n of list) n.build(builder); });
    });
  }
}
// 所有材質共用；index.js 建好光源後以 setLights() 填入（必須在第一次算圖前）
export const HC_LIGHTS = new HcLightsNode();

class HcLightingModel extends THREE.PhysicalLightingModel {
  constructor(mat) { super(); this.mat = mat; }
  direct(data, builder) {
    const { lightNode, lightColor, lightDirection, reflectedLight } = data;
    if (!lightNode.light.isDirectionalLight) {   // 只在衰減不為 0 時算 BRDF
      If(max(lightColor.r, lightColor.g, lightColor.b).greaterThan(0), () => super.direct(data, builder));
      return;
    }
    super.direct(data, builder);
    // 布的透光：與 Lambert 漫射同單位，hcTrans 即背光面相對正面漫射的比例；不受陰影貼圖影響（同 WebGL 版）
    if (this.mat.hcTrans) {
      reflectedLight.directDiffuse.addAssign(this.mat.hcTrans.mul(1 / Math.PI).mul(diffuseColor.rgb)
        .mul(lightNode.baseColorNode ?? lightNode.colorNode).mul(max(normalView.negate().dot(lightDirection), 0)));
    }
  }
  indirect(builder) {   // 直射光全部加完之後
    const { hcDirect } = this.mat, r = builder.context.reflectedLight;
    if (hcDirect) { r.directDiffuse.mulAssign(hcDirect); r.directSpecular.mulAssign(hcDirect); }
    super.indirect(builder);
  }
  // 人群、方陣地面的遮蔽直接乘在環境光上（漫射與鏡面同一個係數，不用 three 的 multi-bounce 與 specular occlusion 近似）
  ambientOcclusion(builder) {
    const { hcAO, hcEnvSpec } = this.mat, r = builder.context.reflectedLight;
    if (!hcAO) return;
    r.indirectDiffuse.mulAssign(hcAO);
    r.indirectSpecular.mulAssign(hcEnvSpec ? hcAO.mul(hcEnvSpec) : hcAO);
  }
}

// 太陽的陰影座標（與 ShadowNode 內部相同的矩陣），供邊緣淡出；index.js 建好太陽後設定
let shadowMatrix = null;
export const setSun = (light) => { shadowMatrix = lightShadowMatrix(light); };

// 額外的輸入（節點，皆可為 null）：
//   hcColor    最後的反照率：以 diffuseColor（材質色 × 貼圖 × 頂點色）為輸入改寫
//   hcWorld    片段的世界座標（遠景 DDA 的命中點）；null = 網格表面
//   hcVertexN  世界空間的頂點法線（vertex stage 求值）；null = 網格法線
//   hcGeoN     套用細節前的檢視空間法線，算幾何粗糙度用；null = 網格法線
//   hcAO、hcEnvSpec、hcDirect、hcTrans  見 HcLightingModel；hcShadowFallback  見 shadowEdgeDda
export class HcMaterial extends THREE.MeshStandardNodeMaterial {
  static get type() { return 'HcMaterial'; }
  constructor(params) {
    super(params);
    this.fog = false;   // 空氣透視在 outputNode
    this.lightsNode = HC_LIGHTS;
    this.hcWorld = this.hcVertexN = this.hcGeoN = this.hcAO = this.hcEnvSpec = this.hcDirect = this.hcTrans = null;
    this.hcColor = this.hcShadowFallback = null;
  }
  // glTF 的 MeshStandardMaterial → HcMaterial（顏色、貼圖、頂點色、粗糙度等照抄）
  static from(src) {
    const m = new HcMaterial();
    m.name = src.name;
    m.copy(src);
    m.fog = false;
    return m;
  }
  // 檢視空間的網格法線（未套法線貼圖；雙面材質的背面翻轉）
  geometryNormal() { return this.side === THREE.DoubleSide ? normalViewGeometry.mul(faceDirection) : normalViewGeometry; }
  // 套用法線貼圖後的檢視空間法線。three r188 的 NormalMapNode 以未經貼圖變換的原始 uv 求切線方向，貼圖帶旋轉時（木紋、漆料
  // 轉 90°）凹凸的受光方向會錯；這裡與 WebGL 版相同，用取樣的 uv（含 texture.matrix）求
  mappedNormal() {
    const N = this.geometryNormal().toVar(), map = this.normalMap;
    map.updateMatrix();
    const st = uniform(map.matrix.clone()).mul(vec3(uv(map.channel), 1)).xy.toVar();
    const q0 = N.cross(dFdx(positionView)), q1 = dFdy(positionView).cross(N), sx = dFdx(st), sy = dFdy(st);
    const T = q1.mul(sx.x).add(q0.mul(sy.x)).toVar(), B = q1.mul(sx.y).add(q0.mul(sy.y)).toVar();
    const det = max(T.dot(T), B.dot(B)), k = det.equal(0).select(0, inverseSqrt(det)).mul(this.side === THREE.DoubleSide ? faceDirection : 1);
    const n = texture(map).xyz.mul(2).sub(1).toVar(), scale = materialReference('normalScale', 'vec2');
    return normalize(T.mul(k).mul(n.x.mul(scale.x)).add(B.mul(k).mul(n.y.mul(scale.y))).add(N.mul(n.z)));
  }
  setupNormal(builder) { return !this.normalNode && this.normalMap ? this.mappedNormal() : super.setupNormal(builder); }
  setupDiffuseColor(builder) {
    super.setupDiffuseColor(builder);
    if (this.hcColor) diffuseColor.rgb.assign(this.hcColor);
  }
  setup(builder) {
    const wp = this.hcWorld ?? positionWorld;
    // three 的 normalBias 用含細節擾動的法線；這裡用頂點法線（同 WebGL），太陽的 shadow.normalBias 設 0
    const n = this.hcVertexN ?? modelNormalMatrix.mul(normalLocal);
    this.receivedShadowPositionNode = varying(positionWorld.add(normalize(n).mul(0.02)));
    const sc = shadowMatrix.mul(this.receivedShadowPositionNode), edge = this.hcShadowFallback ?? EDGE_LIT;
    this.receivedShadowNode = (s) => edge({ s: float(s), sc, wp });
    this.outputNode = FINISH({ c: output, wp, cam: cameraPosition });
    super.setup(builder);
  }
  setupLightingModel() { return new HcLightingModel(this); }
  setupVariants(builder) {
    super.setupVariants(builder);
    if (!this.hcGeoN) return;
    // 與 three 的 getRoughness 相同，只換掉法線
    const d = max(abs(dFdx(this.hcGeoN)), abs(dFdy(this.hcGeoN)));
    roughness.assign(min(max(float(this.roughnessNode ?? materialRoughness), 0.045).add(max(d.x, d.y, d.z)), 1));
  }
}
// 世界空間的向量 → 檢視空間單位向量；雙面材質的背面翻轉
export const toView = (n) => normalize(cameraViewMatrix.mul(vec4(n, 0)).xyz);
export const toViewFaced = (n) => toView(n).mul(faceDirection);
