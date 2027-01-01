// 三千萬大軍的算圖（5400 × 5400 名士兵，6.48 km 見方）：
//   近景：鏡頭前方 WIN × WIN 格的士兵用 Blender 匯出的網格（一次 instanced draw，位置、姿勢全在 vertex shader 依格子算），
//         有陰影貼圖；
//   遠景：整個方陣是一個盒子，fragment shader 沿視線做格子 DDA，與每格的「代理士兵」（身體圓柱、頭部球體、兩面旗的矩形）
//         求交，並以像素足跡做軟邊（遠處次像素的旗子自然平均成灰階，不閃爍）。寫入片段深度，與網格正確遮擋。
//         光照沿用 HcMaterial（把交點的位置、顏色、法線、粗糙度餵給 three 的光照），陰影以朝太陽的第二道 DDA 解析計算。
// 著色器本體在 army_wgsl.js。兩者共用同一套 WGSL（ARMY）：哪些格子有人、每格的隨機抖動、每名士兵的外觀（cellLook：舉哪面旗、旗色、持旗或持竹簡），
// 近景與遠景的顏色因此一致（LOD 交界不跳色）。部件分區（components.js 的 MODULE_MAP）上傳成 18 × 18 的貼圖。
// 座標：格子 (i, j) 的 i 向東（three +X）、j 向北（three −Z）；士兵面向南（three +Z，觀陣台方向）。
import * as THREE from 'three/webgpu';
import {
  attribute, cameraPosition, cameraProjectionMatrix, cameraViewMatrix, instanceIndex, normalGeometry, overrideNodes, positionGeometry,
  positionView, positionViewDirection, positionWorld, screenCoordinate, screenSize, storage, uniform, varying, vec2, vec4,
} from 'three/tsl';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GRID, PERIOD, MODULE_MAP, BUS, COMPONENTS, N_SIDE, OCC_W } from './components.js';
import { AISLE, ARMY, BIG, CELL_JITTER, COLLAR_DEF, CULL_R, CULL_Y, DETAIL, GROUND, NOISE, SOLDIER_TEX, TOP, TRACE, poseSrc } from './army_wgsl.js';
import { figTexChunk } from './figtex.js';
import { HcMaterial, SHADOW_U, shadowEdgeDda, toView, toViewFaced } from './materials_gpu.js';
import { chunk, entry, named, namedArray, namedTex, priv } from './wgsl_util.js';

export const WIN = 48;      // 近景網格窗口邊長（格）：57.6 m；最多 2304 名士兵 × 1,524 三角形（只畫名單上的，見 fillList）
// 高細節窗口（近景窗口內、鏡頭周圍 WIN_HI × WIN_HI 格，12 m 見方）：寫實的頭臉、手與方口履（SoldierBody_H 等，
// 8,150 三角形）。只用在 2~9 m 會被看清楚的人，其餘仍用 LOD0。成本控制（實測 16 格、全程開啟、自己投影時每幀多
// 5~26 ms；12 格時眼高 1.7 m、旗子揮動中多 3.7 ms）：只在鏡頭低於 HI_Y[1] 時畫；不投影（陰影貼圖由 LOD0 畫
// 這些格子；LOD0 的腿與鞋整個落在 H 之內，見 build.py soldier_body）
export const WIN_HI = 10;
// H 與 LOD0 的交接（review r3 第 3 項：原本鏡頭一跨過 6 m、或窗口每平移一格，邊界上的人整批換模型）：每名士兵的
// H 權重 w = 高度權重（鏡頭 HI_Y[0] → HI_Y[1] 由 1 降到 0）× 距離權重（格心到「鏡頭前方 rh 處」的切比雪夫距離
// HI_FADE[0] → HI_FADE[1] 由 1 降到 0）。每人依自己的雜湊值 t 在 w ∈ [t·(1 − XFADE), t·(1 − XFADE) + XFADE] 之間
// 由 LOD0 漸變到 H（混合比 b）：漸變中的人兩種模型以 4 × 4 Bayer 網點互補地各畫一部分，b 隨鏡頭連續變化。
// 換模型的人分散在 1.8 m 的距離帶與 2 m 的高度帶裡、各自在約 0.4 m 的移動內漸變完成，不再整批也不再單幀跳換。
// HI_FADE[1] = 4 格：窗口以四捨五入對齊格子，格心離窗口中心 ≤ 4 格者一定在窗口內，窗口平移本身不會讓任何人換模型。
// 網點只出現在漸變中的少數人身上（沒有 TAA，全帶網點會一直看得見）；discard 只放在 H 與「漸變中的 LOD0」兩個
// 100 格的小 draw，近景 LOD0 主 draw 不含 discard（Apple GPU 的隱藏面消除才不會失效）。
// 代價：H 的全細節範圍由 ±6 m 縮到 ±3 m（前方 6.6 m），3~4.8 m 的一圈裡兩種模型混雜
const HI_Y = [4.0, 6.0];
// HI_FADE、XFADE、TOP（盒子高度）、BIG（大旗倍率）：army_wgsl.js

// 戰袍（線性 RGB，取代 meta.tunics 的紅綠紫藍）：暗紅、深褐、灰褐、藍黑，亮度相近，只有克制的個體差異
const TUNICS = [[0.135, 0.034, 0.026], [0.092, 0.060, 0.038], [0.088, 0.072, 0.055], [0.040, 0.046, 0.062]];
// 待命時各部件只靠戰袍顏色的輕微差異可辨（原著：待命時是「均勻的色彩」）：一半的人穿部件偏好的顏色（TUNICS 的索引），
// 其餘隨機；−1 = 不偏好
const TUNIC_BIAS = {
  alu: 0, control: 0, register: 0, status: 0, stack: 0, fpu: 0, cache: 3, display: 3, dispctl: 3,
  ram: 1, diskctl: 1, rom: 2, io: 2, plugin_diff: 2, plugin_fem: 2, plugin_spec: 2, spare: -1, disk: -1,
};
// ---------------------------------------------------------------- 建構
// 可無縫重複的 value-noise fBm：S × S，晶格週期 periods（權重逐個減半），回傳正規化到 ~[0, 1] 的高度（平均 ~0.5）
function valueFbm(S, periods, rnd) {
  const sm = (t) => t * t * (3 - 2 * t);
  const acc = new Float32Array(S * S);
  let amp = 1, tot = 0;
  for (const P of periods) {
    const lat = Float32Array.from({ length: P * P }, rnd), cell = S / P;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const fx = x / cell, fy = y / cell, x0 = Math.floor(fx), y0 = Math.floor(fy);
      const u = sm(fx - x0), v = sm(fy - y0), x1 = (x0 + 1) % P, y1 = (y0 + 1) % P;
      const a = lat[y0 * P + x0] + (lat[y0 * P + x1] - lat[y0 * P + x0]) * u;
      const b = lat[y1 * P + x0] + (lat[y1 * P + x1] - lat[y1 * P + x0]) * u;
      acc[y * S + x] += amp * (a + (b - a) * v);
    }
    tot += amp; amp *= 0.5;
  }
  for (let k = 0; k < S * S; k++) acc[k] /= tot;
  return acc;
}
const lcg = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
// 重複取樣的地面貼圖：有 mipmap 與各向異性過濾（WGSL 依像素足跡以 textureSampleGrad 取樣，高空看時才不閃爍）
function repeatTexture(data, S) {
  const t = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;   // 低角度看地面時足跡沿視線拉長：等向過濾會把雜訊沿畫面水平方向抹糊
  t.needsUpdate = true;
  return t;
}
// 地面用的大尺度雜訊：256 × 256 RGBA，每個通道一張 fBm（晶格週期 8、16、32、64）。確定性（固定種子），每次載入相同
function noiseTexture() {
  const S = 256, data = new Uint8Array(S * S * 4), rnd = lcg(352143);
  for (let ch = 0; ch < 4; ch++) {
    const h = valueFbm(S, [8, 16, 32, 64], rnd);
    for (let k = 0; k < S * S; k++) data[k * 4 + ch] = Math.round(255 * h[k]);
  }
  return repeatTexture(data, S);
}
// 地表起伏的高度場：256 × 256 fBm（晶格週期 4、8、16、32：一張有四個大起伏）。rg = 梯度 (dH/du, dH/dv)（每單位 uv，
// 除以最大值 G 後編碼到 0..1；WGSL 乘回 uReliefG），b = 高度 H。梯度預先算好，每個尺度一次取樣即得法線
function reliefTexture() {
  const S = 256, data = new Uint8Array(S * S * 4);
  const h = valueFbm(S, [4, 8, 16, 32], lcg(90127));
  const g = new Float32Array(S * S * 2);
  let G = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const k = y * S + x;
    g[2 * k] = (h[y * S + (x + 1) % S] - h[y * S + (x + S - 1) % S]) * S / 2;
    g[2 * k + 1] = (h[((y + 1) % S) * S + x] - h[((y + S - 1) % S) * S + x]) * S / 2;
    G = Math.max(G, Math.abs(g[2 * k]), Math.abs(g[2 * k + 1]));
  }
  for (let k = 0; k < S * S; k++) {
    data[k * 4] = Math.round(255 * (0.5 + 0.5 * g[2 * k] / G));
    data[k * 4 + 1] = Math.round(255 * (0.5 + 0.5 * g[2 * k + 1] / G));
    data[k * 4 + 2] = Math.round(255 * h[k]);
    data[k * 4 + 3] = 255;
  }
  return { tex: repeatTexture(data, S), G };
}

// meta：public/scenes/human_computer/meta.json；zone：{ tex, rect: [i0, j0, w, h] }
// dirt、grass、mud、crack：地面貼圖 { diff, nor }
export function createArmy({ meta, soldierGlb, zone, dirt, grass, mud, crack, figTex, sunDir }) {
  SHADOW_U.uHcArmyHalf.value = meta.half;
  if (meta.module + meta.aisle !== PERIOD || meta.n_side !== GRID * PERIOD || meta.aisle !== AISLE) throw new Error('meta.json 與 components.js 的部件週期不符');
  // 白旗壓到米白舊布（hc-look-color：高空翻旗時 0.82 的白旗被照到過曝閃爍）；粗糙度 meta 已是 0.9。黑旗、戰袍等維持 meta
  // 軍陣配色（hc-tv-board，電視劇劇照 3、7）：漆甲偏藍的近黑色、綴繩與領暗紅（原本朱紅的繫帶在遠處把整片方陣染成橘紅）
  const PAL_LOOK = { 2: [0.030, 0.031, 0.036], 4: [0.75, 0.72, 0.65], 8: [0.20, 0.036, 0.027] };
  const pal = (k) => new THREE.Color(...(PAL_LOOK[k] ?? meta.palette[k].color));
  const nPal = Object.keys(meta.palette).length;
  if (nPal < 13) throw new Error(`meta.json 的 palette 只有 ${nPal} 色（需要 13：眼、唇、青銅帶鉤，見 build.py PALETTE）`);
  const arm = meta.arm;
  // 部件分區
  const modTex = new THREE.DataTexture(MODULE_MAP, GRID, GRID, THREE.RedFormat, THREE.UnsignedByteType);
  modTex.magFilter = modTex.minFilter = THREE.NearestFilter;
  modTex.needsUpdate = true;
  const occTex = new THREE.DataTexture(zone.bits, OCC_W, N_SIDE, THREE.RedIntegerFormat, THREE.UnsignedIntType);
  occTex.needsUpdate = true;
  const rect = ([i0, j0, i1, j1]) => new THREE.Vector4(i0, j0, i1 - i0, j1 - j0);
  if (BUS.trunks.length !== 2) throw new Error('army.js 只接受兩條總線主幹（uTrunkA、uTrunkB）');
  const relief = reliefTexture();
  // 具名 uniform（WGSL 以 render.uX、uX.value[i]、貼圖以名稱引用）。U.uX.value 是現值：純量、向量、貼圖就是節點本身，
  // 陣列是 { value: JS 陣列, node }，就地改元素即可（每次 render 上傳）
  const arr = (name, values, type) => ({ value: values, node: namedArray(name, values, type) });
  const U = {
    uSp: named('uSp', meta.spacing), uHalf: named('uHalf', meta.half),
    uTime: named('uTime', 0), uStart: named('uStart', 1e9), uStop: named('uStop', 1e9),
    uZone: namedTex('uZone', zone.tex), uZoneRect: named('uZoneRect', new THREE.Vector4(...zone.rect), 'ivec4'),
    uWin: named('uWin', new THREE.Vector4(0, 0, WIN, 1), 'ivec4'),
    uWinHi: named('uWinHi', new THREE.Vector4(0, 0, WIN_HI, 1), 'ivec4'),
    uHiFade: named('uHiFade', new THREE.Vector4(0, 0, 1, 0)),
    uShoulder: named('uShoulder', new THREE.Vector2(arm.shoulder[0], arm.shoulder[1])),
    uHand: named('uHand', new THREE.Vector2(arm.hand[0], arm.hand[2])),
    uRaise: named('uRaise', arm.raise), uTilt: named('uTilt', arm.pole_tilt), uFurl: named('uFurl', arm.furl),
    uFlagX0: named('uFlagX0', arm.flag.x0), uFlagW: named('uFlagW', arm.flag.x1 - arm.flag.x0),
    uPalette: arr('uPalette', Object.keys(meta.palette).map(pal), 'color'),
    uRough: arr('uRough', Object.values(meta.palette).map((p) => p.rough), 'float'),
    uTunics: arr('uTunics', TUNICS.map((c) => new THREE.Color(...c)), 'color'),
    uTunicBias: arr('uTunicBias', COMPONENTS.map((c) => (c ? TUNIC_BIAS[c.key] : -1)), 'int'),
    uTunicMean: arr('uTunicMean', COMPONENTS.map(() => new THREE.Color()), 'color'),
    uPal: arr('uPal', [7, 2, 8, 0, 0, 6, 4, 5].map(pal), 'color'),
    // 漆甲帶側面的平均色：網格士兵在 0.8~1.45 m 的各部位投影面積比例（soldier.glb，俯角 12°、方位平均；身體 80%、
    // 舉旗的兩臂 20%）：身體是漆甲 57%、甲片繫帶 26%、甲片間的戰袍 17%，手臂是袖子（戰袍）61%、旗桿 37%。
    // 合計漆甲 0.456、繫帶 0.208、旗桿木 0.074，戰袍 0.258（ARMOUR_TUNIC，逐人顏色）。
    // 另加手的膚色 3%：甲與繫帶改暗後（PAL_LOOK），手的亮度不再可以忽略。
    // 舊版整段塗漆甲色（亮度 0.031，網格是 0.085~0.107）：全陣啟動時遠景 DDA 比近景網格暗 6~9%（test_hc_render nearfar），
    // 均勻環境光下暗 9.4%
    uArmour: named('uArmour', pal(2).multiplyScalar(0.456).add(pal(8).multiplyScalar(0.208)).add(pal(3).multiplyScalar(0.074)).add(pal(0).multiplyScalar(0.03)), 'color'),
    uWhite: named('uWhite', pal(4), 'color'), uBlack: named('uBlack', pal(5), 'color'),
    uFlagZ0: named('uFlagZ0', arm.flag.z0), uFlagZ1: named('uFlagZ1', arm.flag.z1),
    // 大旗的旗桿：手以上的部分加長到旗面頂端（旗桿頂端比旗面高 4 cm，與 build.py 相同）
    uPoleBig: named('uPoleBig', (arm.flag.z0 + (arm.flag.z1 - arm.flag.z0) * BIG[1] + 0.04 - arm.hand[2]) / (arm.flag.z1 + 0.04 - arm.hand[2])),
    uModMap: namedTex('uModMap', modTex), uOcc: namedTex('uOcc', occTex), uTrunkA: named('uTrunkA', rect(BUS.trunks[0].rect), 'ivec4'), uTrunkB: named('uTrunkB', rect(BUS.trunks[1].rect), 'ivec4'),
    uAlarm: named('uAlarm', 1e9),
    uSunW: named('uSunW', sunDir.clone()), uPixAng: named('uPixAng', 0.001), uLod: named('uLod', -1),
    uDirtD: namedTex('uDirtD', dirt.diff), uDirtN: namedTex('uDirtN', dirt.nor),
    uGrassD: namedTex('uGrassD', grass.diff), uGrassN: namedTex('uGrassN', grass.nor),
    uMudD: namedTex('uMudD', mud.diff), uMudN: namedTex('uMudN', mud.nor), uCrackD: namedTex('uCrackD', crack.diff),
    uNoise: namedTex('uNoise', noiseTexture()),
    uRelief: namedTex('uRelief', relief.tex), uReliefG: named('uReliefG', relief.G),
  };
  // 各部件戰袍色的期望值（WGSL tunicIdx：一半穿偏好色、其餘四色均勻；沒有偏好時四色均勻）。每幀由 uTunics 重算
  // （測試會就地改 uTunics 的顏色），遠景體積模式用它代替逐人的雜湊（torsoVolColor）
  const tunicMean = () => {
    const T = U.uTunics.value, avg = new THREE.Color(0, 0, 0);   // THREE.Color() 預設是白色
    for (const c of T) avg.r += c.r / T.length, avg.g += c.g / T.length, avg.b += c.b / T.length;
    U.uTunicBias.value.forEach((b, k) => { const m = U.uTunicMean.value[k].copy(avg); if (b >= 0) m.lerp(T[b], 0.5); });
  };
  tunicMean();
  // 旗面代理：由與 vertex shader 相同的舉旗變換算出（放下：貼著身體；舉起：手前上方）。
  // 前移量上限 0.5 m、寬 0.55 m（大旗 1.1 m、置中），讓代理旗留在自己的格子內（DDA 一次只看一格）
  const flagAt = (r, [bw, bh] = [1, 1], furl = arm.furl) => {
    const ra = arm.raise * r, rp = arm.pole_tilt * r;
    const sy = arm.shoulder[1], hy = arm.hand[2];
    const hdy = hy - sy;
    const handY = sy + hdy * Math.cos(ra), handZ = hdy * Math.sin(ra);
    const lo = arm.flag.z0 - hy, hi = arm.flag.z0 + (arm.flag.z1 - arm.flag.z0) * bh - hy;
    return new THREE.Vector4(Math.min(handZ + Math.sin(rp) * (lo + hi) / 2, 0.5),
      handY + Math.cos(rp) * lo, handY + Math.cos(rp) * hi, 0.55 * bw * (furl + (1 - furl) * r));
  };
  U.uFlagLo = named('uFlagLo', flagAt(0));
  U.uFlagHi = named('uFlagHi', flagAt(1));
  U.uFlagLoB = named('uFlagLoB', flagAt(0, BIG, 0));   // 大旗放下時整面捲起（見 poseLocal）
  U.uFlagHiB = named('uFlagHiB', flagAt(1, BIG, 0));
  {
    // 一般旗另取身高倍率 1 ± 0.05（WGSL personScale）的兩端
    const F = [U.uFlagLoB.value, U.uFlagHiB.value, ...[0.95, 1.05].flatMap((k) => [U.uFlagLo, U.uFlagHi].map((u) => {
      const f = u.value.clone().multiplyScalar(k); f.w = u.value.w; return f; }))];
    const lo = (k) => Math.min(...F.map((f) => f[k])), hi = (k) => Math.max(...F.map((f) => f[k]));
    // 外擴 1 cm：WGSL 以內插求旗面範圍，邊界上的浮點誤差不可讓「碰得到」被判成「碰不到」
    U.uFlagBand = named('uFlagBand', new THREE.Vector4(lo('y') - 0.01, hi('z') + 0.01, lo('x') - 0.01, hi('x') + 0.01));
  }
  if (U.uFlagBand.value.y > TOP - 0.04) throw new Error(`旗面頂端 ${U.uFlagBand.value.y.toFixed(2)} m 超出遠景盒子 ${TOP} m`);

  // 一段 WGSL 只掛上它提到的 uniform 與貼圖（每個 stage 的 uniform buffer 與貼圖數有上限）
  const lib = (src, includes = []) => chunk(src, [...includes, ...Object.entries(U).filter(([k]) => new RegExp(`\\b${k}\\b`).test(src)).map(([, u]) => u.node ?? u)]);
  const armyLib = lib(COLLAR_DEF + ARMY, [chunk(NOISE)]), groundLib = lib(GROUND, [armyLib]), traceLib = lib(TRACE, [groundLib]);

  // 近景網格：身體＋兩臂合併，aSide 標示部位。LOD0 畫整個近景窗口（略過高細節窗口），H 只畫高細節窗口
  const soldierGeo = (lod, count) => {
    const parts = [[`SoldierBody_${lod}`, 0], [`SoldierArmW_${lod}`, 1], [`SoldierArmB_${lod}`, -1]].map(([name, side]) => {
      const src = soldierGlb.scene.getObjectByName(name);
      if (!src) throw new Error(`soldier.glb 缺少 ${name}`);
      const g = src.geometry.clone();
      for (const a of ['_part', '_seg']) if (!g.attributes[a]) throw new Error(`${name} 缺少屬性 ${a}（有：${Object.keys(g.attributes)}）`);
      g.setAttribute('aSide', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(side), 1));
      return g;
    });
    const merged = mergeGeometries(parts);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = merged.index;
    for (const [k, v] of Object.entries(merged.attributes)) geo.setAttribute(k, v);
    geo.instanceCount = count;
    return geo;
  };

  // 近景 LOD0 的格子名單：每次 draw 之前在 CPU 篩出可能看得到的格子，只畫這些（原本固定送 2304 名、由 vertex shader 退化掉
  // 看不到的，f720 主視錐內一名都沒有仍花約 5.5 ms）。值是窗口內的原編號（i + j·邊長），由小到大：繪製順序與全送時相同，
  // 錄影因此逐位元相同；GPU 端以 atomicAdd 附加的順序每次不同，不可用。主畫面與陰影的相機不同，各有一份。
  // 篩選只求不漏：精確判斷（soldierCulled、hiBlend、occupied、隱藏的部位）仍在 vertex shader
  const makeList = () => {
    const attr = new THREE.StorageBufferAttribute(new Uint32Array(WIN * WIN), 1);
    return { attr, slots: attr.array, count: 0, slot: storage(attr, 'uint').toReadOnly().element(instanceIndex) };
  };
  const lists = { main: makeList(), shadow: makeList() };
  const { occupied } = gridHelpers(meta, zone);
  const clipM = new THREE.Matrix4();
  // 與 WGSL soldierCulled 相同的四個側平面（視空間的平面法線長 × 包圍球半徑），格心取未抖動的位置，球半徑加上抖動與誤差：
  // WGSL 以 f32 計算，格心與相機平移的座標達數公里，相減後的位置誤差約為座標大小的 1e-7 倍，放寬 1e-6 倍另加 1 cm
  function fillList(list, camera) {
    const win = U.uWin.value, P = camera.projectionMatrix.elements, V = camera.matrixWorldInverse.elements;
    const M = clipM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    const R = CULL_R + Math.SQRT2 * CELL_JITTER / 2 + 0.01 + 1e-6 * (4 * meta.half + Math.hypot(V[12], V[13], V[14]));
    // 留下的條件：a·x + b·z + c ≥ 0（四個平面都成立）。x、y 兩軸各自取兩側法線較長者，與 WGSL 相同
    const planes = [0, 1].flatMap((ax) => {
      const len = (s) => Math.hypot(P[3] + s * P[ax], P[7] + s * P[4 + ax], P[11] + s * P[8 + ax]);
      const m = R * Math.max(len(1), len(-1));
      return [1, -1].map((s) => [M[3] + s * M[ax], M[11] + s * M[8 + ax], (M[7] + s * M[4 + ax]) * CULL_Y + M[15] + s * M[12 + ax] + m]);
    });
    const S = meta.spacing, n = win.w === 0 ? 0 : Math.min(win.z * win.z, WIN * WIN);
    let count = 0;
    for (let k = 0; k < n; k++) {
      const i = win.x + k % win.z, j = win.y + Math.floor(k / win.z);
      if (!occupied(i, j)) continue;
      const x = -meta.half + (i + 0.5) * S, z = meta.half - (j + 0.5) * S;
      if (planes.every(([a, b, c]) => a * x + b * z + c >= 0)) list.slots[count++] = k;
    }
    list.count = count;
    if (count) {
      list.attr.clearUpdateRanges();
      list.attr.addUpdateRange(0, count);
      list.attr.needsUpdate = true;
    }
  }
  // 在 draw 之前依實際的相機填名單：陰影相機在陰影 pass 開始時才定位，測試與運動模糊的子幀也會在 update() 之後改窗口。
  // 陰影 pass 可能巢狀執行：three 在主畫面第一個受影物件的 onBeforeRender 之後、draw 之前才畫陰影貼圖，那個物件可能就是
  // 這個 mesh，所以陰影畫完要把 instanceCount 還原成主畫面的數量
  function useLists(mesh) {
    const geo = mesh.geometry, isShadow = (scene) => scene.overrideMaterial?.isShadowPassMaterial === true;
    let outer = 0;
    mesh.onBeforeRender = (renderer, scene, camera) => {
      const list = isShadow(scene) ? lists.shadow : lists.main;
      if (list === lists.shadow) outer = geo.instanceCount;
      fillList(list, camera);
      geo.instanceCount = list.count;
    };
    mesh.onAfterRender = (renderer, scene) => { if (isShadow(scene)) geo.instanceCount = outer; };
  }

  // 頂點：姿勢與外觀一次算完，由回傳值（世界座標；網格在原點）與 private 變數輸出
  const vsArgs = {
    pos: positionGeometry, nrm: normalGeometry, part: attribute('_part', 'float'), seg: attribute('_seg', 'float'), side: attribute('aSide', 'float'),
    proj: cameraProjectionMatrix, view: cameraViewMatrix,
  };
  const soldierVertex = (mode, inst) => entry(/* wgsl */ `fn soldierVertex(pos: vec3f, nrm: vec3f, part: f32, seg: f32, side: f32, inst: u32, proj: mat4x4f, view: mat4x4f) -> vec3f {
  vxPos = pos; vxPart = part; vxSeg = seg; vxSide = side; vxInst = i32(inst); vxProj = proj; vxView = view;
  var c: vec2i; var L: Look;
  var n = nrm;
  let p = soldierWorld(&n, &c, &L);
  vNrm = n;
  let k = i32(part + 0.5);
  vAlb = partAlbedo(k, c, L, pos.y);
  vRgh = uRough.value[k].x;
  vInf = vec4f(part, side, f32(L.kind), hashc(c, 31) * 50.0);
  return p;
}`, [lib(poseSrc(mode) + 'var<private> vNrm: vec3f; var<private> vAlb: vec3f; var<private> vRgh: f32; var<private> vInf: vec4f;\n', [armyLib]), U.uRough.node])({ ...vsArgs, inst }).toVar();
  const surfLib = lib(COLLAR_DEF + DETAIL + SOLDIER_TEX + `var<private> sRough: f32; var<private> sNormal: vec3f;
// 4 × 4 Bayer 門檻 (k + 0.5) / 16
fn bayer(frag: vec2f) -> f32 {
  let q = vec2i(frag) & vec2i(3);
  let k = ((q.x ^ q.y) & 1) * 8 + (q.y & 1) * 4 + (((q.x ^ q.y) >> 1u) & 1) * 2 + ((q.y >> 1u) & 1);
  return (f32(k) + 0.5) / 16.0;
}
`, [chunk(NOISE), figTexChunk(figTex)]);
  // H 與 XF 依混合比以網點互補地 discard（見 hiBlend）；主 draw 不含 discard
  const DITHER = { L0: '', H: 'if (blend < 1.0 && bayer(frag) >= blend) { discard; }', XF: 'if (bayer(frag) < blend) { discard; }' };
  // mode：'L0' 近景主 draw、'H' 高細節、'XF' 漸變中的 LOD0
  const makeNear = (lod, count, mode) => {
    const mat = new HcMaterial({ side: THREE.DoubleSide });
    const vs = soldierVertex({ L0: 0, H: 2, XF: 3 }[mode], mode === 'L0' ? lists.main.slot : instanceIndex);
    const flat = (n) => varying(n).setInterpolation('flat');
    const vN = varying(priv(vs, 'vNrm', 'vec3')), nV = toViewFaced(vN);
    mat.positionNode = vs;
    if (mode === 'L0') mat.castShadowPositionNode = soldierVertex(1, lists.shadow.slot);   // 陰影貼圖：高細節窗口裡的人也由 LOD0 投影
    const surf = entry(/* wgsl */ `fn soldierSurface(rest: vec3f, restN: vec3f, info: vec4f, blend: f32, alb0: vec3f, rough0: f32, posV: vec3f, nV: vec3f, frag: vec2f) -> vec3f {
  ${DITHER[mode]}
  var alb = alb0; var rough = rough0;
  let dx = dpdx(rest); let dy = dpdy(rest);
  let h = hcDetail(rest, info, &alb, &rough, length(fwidth(rest)));
  let g = soldierTex(rest, normalize(restN), info, dx, dy, &alb, &rough);
  sRough = rough;
  sNormal = figBump(posV, nV, dpdx(h) + dot(g, dx), dpdy(h) + dot(g, dy));
  return alb;
}`, [surfLib])({
      rest: varying(positionGeometry), restN: varying(normalGeometry), info: flat(priv(vs, 'vInf', 'vec4')), blend: flat(priv(vs, 'gBlend', 'float')),
      alb0: varying(priv(vs, 'vAlb', 'vec3')), rough0: varying(priv(vs, 'vRgh', 'float')), posV: positionView, nV,
      frag: vec2(screenCoordinate.x, screenSize.y.sub(screenCoordinate.y)),
    }).toVar();
    mat.colorNode = vec4(surf, 1);
    mat.roughnessNode = priv(surf, 'sRough', 'float');
    mat.metalnessNode = priv(surf, 'gMetal', 'float');
    mat.normalNode = priv(surf, 'sNormal', 'vec3');
    mat.hcVertexN = priv(vs, 'vNrm', 'vec3');
    mat.hcGeoN = nV;
    mat.hcAO = positionWorld.y.smoothstep(0, 2.2).mul(0.55).add(0.45);   // 人群的環境光遮蔽：腳邊 0.45、旗子高度 1
    const m = new THREE.Mesh(soldierGeo(lod, count), mat);
    m.frustumCulled = false;
    m.castShadow = mode === 'L0';   // 陰影一律由 LOD0 主 draw 投影
    m.receiveShadow = true;
    if (mode === 'L0') useLists(m);
    return m;
  };
  const nearHi = makeNear('H', WIN_HI * WIN_HI, 'H');
  const nearXf = makeNear('L0', WIN_HI * WIN_HI, 'XF');
  const near = new THREE.Group();   // 近景各層：bench_hc 以 near.visible 一次切換
  near.add(makeNear('L0', WIN * WIN, 'L0'), nearHi, nearXf);

  // 遠景盒子：一律畫背面（鏡頭在盒內外都恰好涵蓋盒子的投影），實際表面由 armyTrace 決定。在盒外改畫正面並宣告
  // 深度只會變大，可讓被擋住的像素不必走 DDA；但 WGSL 的對應語法（frag_depth, greater）在 Chrome 159 仍是實驗功能，預設不能用
  const box = new THREE.BoxGeometry(2 * meta.half, TOP, 2 * meta.half);
  box.translate(0, TOP / 2, 0);
  const farMat = new HcMaterial({ side: THREE.BackSide });
  {
    const hit = entry(/* wgsl */ `fn farSurface(wp: vec3f, cam: vec3f, proj: mat4x4f, view: mat4x4f) -> vec3f {
  let rd = normalize(wp - cam);
  gRdDx = dpdx(rd); gRdDy = dpdy(rd);   // 同一條視線上任一點的方向都相同，跨過盒子的面也連續
  var alb: vec3f; var n: vec3f; var P: vec3f; var rough: f32; var shadow: f32; var ao: f32;
  if (!armyTrace(cam, rd, &alb, &n, &rough, &shadow, &ao, &P)) { discard; return vec3f(0.0); }
  fN = n; fPos = P; fRough = rough; fShadow = shadow; fAO = ao;
  let clip = proj * (view * vec4f(fPos, 1.0));
  fDepth = clip.z / clip.w;
  return alb;
}`, [traceLib, chunk('var<private> fN: vec3f = vec3f(0.0, 1.0, 0.0); var<private> fPos: vec3f; var<private> fRough: f32 = 1.0; var<private> fShadow: f32; var<private> fAO: f32; var<private> fDepth: f32 = 1.0;')])({
      wp: varying(positionGeometry), cam: cameraPosition, proj: cameraProjectionMatrix, view: cameraViewMatrix }).toVar();
    const P = priv(hit, 'fPos', 'vec3'), V = cameraViewMatrix.mul(vec4(P, 1)).xyz;
    farMat.depthNode = priv(hit, 'fDepth', 'float');
    farMat.colorNode = vec4(hit, 1);
    farMat.roughnessNode = priv(hit, 'fRough', 'float');
    farMat.normalNode = farMat.hcGeoN = toView(priv(hit, 'fN', 'vec3'));
    farMat.hcWorld = P;
    farMat.hcAO = priv(hit, 'fAO', 'float');
    farMat.hcEnvSpec = priv(hit, 'gEnvSpec', 'float');
    farMat.hcDirect = priv(hit, 'fShadow', 'float');
    // 光照用命中點，不是盒子表面
    const inFragment = (node, hitNode) => [node, (builder) => (builder.shaderStage === 'fragment' ? hitNode : node)];
    farMat.contextNode = overrideNodes([inFragment(positionWorld, P), inFragment(positionView, V), inFragment(positionViewDirection, V.negate().normalize())]);
  }
  const far = new THREE.Mesh(box, farMat);
  far.frustumCulled = false;
  far.renderOrder = 0.5;   // 其他不透明物件之後

  // 地面：與遠景共用 groundSurf；方陣內（有士兵的格子）環境光遮蔽 0.55，與遠景一致
  // 方陣範圍內（近景窗口除外）不畫：那裡的地面由遠景的 DDA 畫（含解析陰影）。兩者同時畫的話，3 km 外 24 位元深度
  // 只剩 5~20 m 的解析度，地面網格會蓋過 DDA 的士兵（實測高空鏡頭出現整塊整塊沒有士兵的區域）
  const groundMat = new HcMaterial();
  {
    const surf = entry(/* wgsl */ `fn groundSurface(wp: vec3f) -> vec3f {
  let inside = max(abs(wp.x), abs(wp.z)) < render.uHalf;
  if (inside && !(render.uWin.w > 0 && inRect(cellAt(wp), vec4i(render.uWin.xy, render.uWin.zz)))) { discard; }
  var alb: vec3f; var n: vec3f; var rough: f32;
  groundSurf(wp.xz, dpdx(wp.xz), dpdy(wp.xz), &alb, &n, &rough);
  mN = n; mRough = rough;
  if (inside) { mAO = groundOpen(cellAt(wp)); }
  return alb;
}`, [groundLib, chunk('var<private> mN: vec3f; var<private> mRough: f32; var<private> mAO: f32 = 1.0;')])({ wp: positionWorld }).toVar();
    groundMat.colorNode = vec4(surf, 1);
    groundMat.roughnessNode = priv(surf, 'mRough', 'float');
    groundMat.normalNode = toView(priv(surf, 'mN', 'vec3'));
    groundMat.hcAO = priv(surf, 'mAO', 'float');
    groundMat.hcShadowFallback = shadowEdgeDda(traceLib);   // 陰影貼圖邊緣退到解析陰影
  }
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2), groundMat);
  ground.receiveShadow = true;
  ground.name = 'Ground';

  // 近景窗口：鏡頭前方（窗口中心在鏡頭前 WIN/2 − 8 格），並夾在方陣內，從觀陣台看出去時涵蓋最前面幾十排
  const fwd = new THREE.Vector3();
  function update(camera, time, pixAng) {
    U.uTime.value = time;
    U.uPixAng.value = pixAng;
    tunicMean();
    camera.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    const reach = (WIN / 2 - 8) * meta.spacing;
    const cx = camera.position.x + fwd.x * reach, cz = camera.position.z + fwd.z * reach;
    const N = meta.n_side;
    const ci = THREE.MathUtils.clamp(Math.floor((cx + meta.half) / meta.spacing), WIN / 2, N - WIN / 2);
    const cj = THREE.MathUtils.clamp(Math.floor((meta.half - cz) / meta.spacing), WIN / 2, N - WIN / 2);
    U.uWin.value.set(ci - WIN / 2, cj - WIN / 2, WIN, 1);
    // 高細節窗口：中心在鏡頭前方 rh（3 格），四捨五入對齊格子（格心離 (hx, hz) ≤ 4 格者一定在窗口內，見 HI_FADE），
    // 夾在近景窗口內
    const rh = (WIN_HI / 2 - 2) * meta.spacing;
    const hx = camera.position.x + fwd.x * rh, hz = camera.position.z + fwd.z * rh;
    const hi = THREE.MathUtils.clamp(Math.round((hx + meta.half) / meta.spacing), ci - WIN / 2 + WIN_HI / 2, ci + WIN / 2 - WIN_HI / 2);
    const hj = THREE.MathUtils.clamp(Math.round((meta.half - hz) / meta.spacing), cj - WIN / 2 + WIN_HI / 2, cj + WIN / 2 - WIN_HI / 2);
    // 鏡頭升高時 H 權重由 1 漸降到 0；到 HI_Y[1] 以上（城樓、空拍）高細節窗口整個不畫：近處的人已小到看不出五官，
    // 頂點成本卻不變
    const wy = 1 - THREE.MathUtils.smoothstep(camera.position.y, HI_Y[0], HI_Y[1]);
    const hiOn = wy > 0;
    nearHi.visible = nearXf.visible = hiOn;
    U.uWinHi.value.set(hi - WIN_HI / 2, hj - WIN_HI / 2, WIN_HI, hiOn ? 1 : 0);
    U.uHiFade.value.set(hx, hz, wy, 0);
  }

  // 顯示陣列的紅色警報：從場景時間 t 起閃動；null = 關（鏡頭腳本與測試用）
  const alarm = (t) => { U.uAlarm.value = t ?? 1e9; };

  // 測試用：在 GPU 上以與算圖相同的 WGSL 計算指定格子的 cellLook 與 occupied，回傳 [{ fl, c0, c1, kind, type, act, occ,
  // scale, yaw, headYaw, rawScale }]（身高倍率、身體與頭的朝向 rad、顯示陣列歸 1 之前的倍率）的 Promise。
  // at：暫時覆寫 { time, start, stop, alarm }（場景時間，秒）
  const PROBE_MAX = 256;   // 列寬 256 × 16 bytes = 4096，符合 WebGPU 讀回的 256 bytes 對齊
  const probeCells = Array.from({ length: PROBE_MAX }, () => new THREE.Vector2());
  const probeMat = new THREE.NodeMaterial();
  probeMat.fragmentNode = entry(/* wgsl */ `fn probeCell(frag: vec2f) -> vec4f {
  let c = uCells.value[i32(frag.x)].xy;
  let L = cellLook(c);
  let row = i32(frag.y);
  if (row == 0) { return vec4f(L.fl, f32(L.kind), select(0.0, 1.0, occupied(c))); }
  if (row == 1) { return vec4f(L.c0, f32(L.typ)); }
  if (row == 2) { return vec4f(L.c1, L.act); }
  return vec4f(select(personScale(c), 1.0, L.kind == 1), personYaw(c, L.kind), personScale(c));
}`, [armyLib, namedArray('uCells', probeCells, 'ivec2')])({ frag: screenCoordinate.xy });
  const probeQuad = new THREE.QuadMesh(probeMat);
  async function probe(renderer, cells, at = {}) {
    if (cells.length > PROBE_MAX) throw new Error(`probe 一次最多 ${PROBE_MAX} 格`);
    const keys = { time: 'uTime', start: 'uStart', stop: 'uStop', alarm: 'uAlarm' };
    const saved = Object.fromEntries(Object.values(keys).map((k) => [k, U[k].value]));
    for (const [k, u] of Object.entries(keys)) if (at[k] !== undefined) U[u].value = at[k];
    cells.forEach(([i, j], k) => probeCells[k].set(i, j));
    const rt = new THREE.RenderTarget(PROBE_MAX, 4, { type: THREE.FloatType, depthBuffer: false });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    probeQuad.render(renderer);
    renderer.setRenderTarget(prev);
    for (const [k, v] of Object.entries(saved)) U[k].value = v;
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, PROBE_MAX, 4);
    rt.dispose();
    const at4 = (row, k) => [...px.slice((row * PROBE_MAX + k) * 4, (row * PROBE_MAX + k) * 4 + 4)];
    return cells.map((_, k) => {
      const [f0, f1, kind, occ] = at4(0, k), [r0, g0, b0, type] = at4(1, k), [r1, g1, b1, act] = at4(2, k), [scale, yaw, headYaw, rawScale] = at4(3, k);
      return { fl: [f0, f1], c0: [r0, g0, b0], c1: [r1, g1, b1], kind, type, act, occ: occ > 0.5, scale, yaw, headYaw, rawScale };
    });
  }

  // 測試用：以 vertex shader 的同一套 WGSL 判斷窗口內每一格在 camera 下畫不畫得到，回傳 WIN × WIN 個布林值（依原編號）的 Promise。
  // kind：'main' 主畫面、'shadow' 陰影貼圖
  const probeP = uniform(new THREE.Matrix4()), probeV = uniform(new THREE.Matrix4());
  const visQuad = Object.fromEntries(Object.entries({ main: 0, shadow: 1 }).map(([kind, mode]) => {
    const m = new THREE.NodeMaterial();
    m.fragmentNode = entry(/* wgsl */ `fn probeVisible(frag: vec2f, proj: mat4x4f, view: mat4x4f) -> vec4f {
  let k = i32(frag.y) * ${WIN} + i32(frag.x);
  let c = render.uWin.xy + vec2i(k % render.uWin.z, k / render.uWin.z);
  vxProj = proj; vxView = view;
  let drawn = render.uWin.w != 0 && occupied(c) && !soldierCulled(cellCenter(c)) && !(SOLDIER_MODE == 0 && hiBlend(c) > 0.0);
  return vec4f(select(0.0, 1.0, drawn));
}`, [lib(poseSrc(mode), [armyLib])])({ frag: screenCoordinate.xy, proj: probeP, view: probeV });
    return [kind, new THREE.QuadMesh(m)];
  }));
  async function probeVisible(renderer, camera, kind) {
    probeP.value.copy(camera.projectionMatrix);
    probeV.value.copy(camera.matrixWorldInverse);
    const rt = new THREE.RenderTarget(WIN, WIN, { type: THREE.FloatType, depthBuffer: false });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt);
    visQuad[kind].render(renderer);
    renderer.setRenderTarget(prev);
    const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, WIN, WIN);
    rt.dispose();
    return Array.from({ length: WIN * WIN }, (_, k) => px[k * 4] > 0.5);
  }

  // groundLib：近處草叢碎石（ground_detail.js）的 vertex shader 用
  return { near, far, ground, U, update, alarm, probe, probeVisible, lists, fillList, groundLib };
}

// ---------------------------------------------------------------- JS 端的格子查詢（碰撞、點選士兵）
// zone.bits：components.js 的 buildOccupancy，與 WGSL 的 occupied() 是同一份資料（test_hc_layout.mjs 另以 GPU 讀回比對）
export function gridHelpers(meta, zone) {
  const { spacing: S, half: H, n_side: N } = meta;
  const occupied = (i, j) => i >= 0 && j >= 0 && i < N && j < N && ((zone.bits[j * OCC_W + (i >> 5)] >>> (i & 31)) & 1) === 1;
  const center = (i, j) => new THREE.Vector3(-H + (i + 0.5) * S, 0, H - (j + 0.5) * S);
  const cellOf = (x, z) => [Math.floor((x + H) / S), Math.floor((H - z) / S)];
  return { occupied, center, cellOf };
}
