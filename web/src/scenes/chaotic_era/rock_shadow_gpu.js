// 岩石陰影的 GPU 資料流：岩石矩陣只上傳一次，每層 CSM 在畫陰影前以 compute 選出要畫的岩石，每款、每級網格一次 indirect draw。
// - 剔除：影子不會被主相機任何像素讀到的岩石。不改變畫面，只是陰影貼圖上沒人讀的地方少了岩石
// - 換網格：投影不到 LOD_TEXELS 寬的岩石改畫凸包，差異小於陰影貼圖的解析度。不因為小就整顆不畫：實測沒有更快，且會少影子
// 主畫面的岩石仍由 ground_gpu.js 的分塊 InstancedMesh 負責。
//
// 需要 WebGPU 的 indirect-first-instance（每款從共用名單的不同位置開始取）；沒有時由呼叫端改回分塊各自投影。
// 名單以 atomic 附加，順序每次可能不同：陰影只寫深度、取最小值，與順序無關。有顏色或混合的繪製不可沿用這份名單。
import * as THREE from 'three/webgpu';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import { Fn, If, atomicAdd, atomicLoad, atomicStore, instanceIndex, instancedBufferAttribute, mat4, positionGeometry, storage, uint, uniform, wgslFn } from 'three/tsl';

const FIRST_LAYER = 8;   // 第 k 層 cascade 的代理網格只在 layer 8 + k；主相機只有 layer 0，看不到
const LOD_TEXELS = 2;    // 以第 0 層的 texel 計。凸包輪廓最多差寬度的 7%；4 texel 時貼近鏡頭的岩石看得出差異
const LODS = 2;          // 0 原網格、1 凸包
const ARGS = 5;          // drawIndexedIndirect：indexCount、instanceCount、firstIndex、baseVertex、firstInstance

// 岩石該畫哪一級網格，LODS 表示不畫。把局部包圍盒轉到光的裁切空間（正交投影，w 恆為 1），要碰到 [-1, 1]² × [0, 1] 以及這一層會被取樣的範圍（edges，見 sampledEdges）才畫。
// 級別看投影寬度（texels：裁切空間的半寬換成門檻的倍數，門檻以第 0 層的 texel 計）。各層用同一把尺，重疊的層級裡同一顆岩石才會同級。
// 多留 1e-3（2048 貼圖的 1 texel，深度約 4 m）吸收 f32 誤差：寧可多畫，不可漏
const rockLod = wgslFn(/* wgsl */`
  fn rockLod(clip: mat4x4<f32>, edgesA: mat4x4<f32>, edgesB: mat4x4<f32>, m: mat4x4<f32>, center: vec3<f32>, halfSize: vec3<f32>, texels: f32) -> u32 {
    let t = clip * m;
    let c = (t * vec4<f32>(center, 1.0)).xyz;
    let size = abs(t[0].xyz) * halfSize.x + abs(t[1].xyz) * halfSize.y + abs(t[2].xyz) * halfSize.z;
    let e = size + 1e-3;
    if (any(c + e < vec3<f32>(-1.0, -1.0, 0.0)) || any(c - e > vec3<f32>(1.0))) { return ${LODS}u; }
    if (c.z - e.z > edgesA[0].w) { return ${LODS}u; }
    for (var i = 0; i < 4; i++) {
      let a = edgesA[i]; let b = edgesB[i];
      if (dot(a.xy, c.xy) - dot(abs(a.xy), e.xy) > a.z || dot(b.xy, c.xy) - dot(abs(b.xy), e.xy) > b.z) { return ${LODS}u; }
    }
    return select(0u, 1u, max(size.x, size.y) * texels < 1.0);
  }
`);

// 主相機的畫面在第 l 層只有一段視深會取樣該層陰影貼圖（CSMShadowNode 的 _setupFade：相鄰兩層各外擴半個 margin）。
// 把這段視錐中高度在受影面範圍 heights 內的部分投到光的裁切空間，寫成凸包的邊（法向朝外，n·p ≤ d）：整個落在外面的岩石，影子不會被任何像素讀到。
// 平行光下投影物與它的影子在這個平面上是同一處，所以邊只比 xy；深度另比一次，比所有受影面都遠離光的岩石也照不出影子。
// pad、padZ 為取樣點的最大偏移（裁切空間）。out 的每欄一條邊：[nx, ny, d, 受影面的最大深度]
const _p = new THREE.Vector3(), _q = new THREE.Vector3();
function sampledEdges(csm, l, clip, heights, pad, padZ, out) {
  const { camera, breaks, maxFar } = csm, far = Math.min(maxFar, camera.far), last = breaks.length - 1, P = camera.projectionMatrix.elements;
  const lo = l ? breaks[l - 1] * (1 - breaks[l - 1] / 8) : 0, hi = l < last ? breaks[l] * (1 + breaks[l] / 8) : 1;
  const ends = [lo, hi].map((b) => { const d = camera.near + b * (far - camera.near);
    return [[-1.01, -1.01], [1.01, -1.01], [1.01, 1.01], [-1.01, 1.01]].map(([x, y]) => new THREE.Vector3((x + P[8]) * d / P[0], (y + P[9]) * d / P[5], -d).applyMatrix4(camera.matrixWorld)); });   // 1%：MSAA 的插值點可能略出畫面
  const pts = [];
  let deep = -10;   // 裁切空間外：畫面裡沒有受影面時全部不畫
  const add = (p) => { _q.copy(p).applyMatrix4(clip); pts.push([_q.x, _q.y]); deep = Math.max(deep, _q.z); };
  const edge = (a, b) => {
    for (const h of heights) if ((a.y - h) * (b.y - h) < 0) add(_p.lerpVectors(a, b, (h - a.y) / (b.y - a.y)));
  };
  for (let i = 0; i < 4; i++) {
    for (const e of ends) { if (e[i].y >= heights[0] && e[i].y <= heights[1]) add(e[i]); edge(e[i], e[(i + 1) % 4]); }
    edge(ends[0][i], ends[1][i]);
  }
  // Andrew 單調鏈。最多 8 條邊，多的捨去最短的：少一條邊只會多留岩石
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list) => { const h = []; for (const q of list) { while (h.length > 1 && (h.at(-1)[0] - h.at(-2)[0]) * (q[1] - h.at(-2)[1]) <= (h.at(-1)[1] - h.at(-2)[1]) * (q[0] - h.at(-2)[0])) h.pop(); h.push(q); } return h.slice(0, -1); };
  const ring = [...half(pts), ...half(pts.reverse())];
  const edges = ring.map((a, i) => { const b = ring[(i + 1) % ring.length], x = b[1] - a[1], y = a[0] - b[0], len = Math.hypot(x, y); return { len, e: [x / len, y / len, (x * a[0] + y * a[1]) / len + pad] }; }).sort((a, b) => b.len - a.len);
  for (let i = 0; i < 8; i++) [...(edges[i]?.e ?? [0, 0, 1]), deep + padZ].forEach((v, j) => { out[i >> 2].elements[(i & 3) * 4 + j] = v; });
}

// 簡化網格：26 個方向（面、邊、角）上最遠的頂點的凸包。岩石是被平面切過的球，近乎凸體，這樣取點會留住切平的底面與外輪廓
function hull(geometry) {
  const pos = geometry.attributes.position, v = new THREE.Vector3(), d = new THREE.Vector3(), picked = new Map();
  for (let n = 0; n < 27; n++) {
    if (n === 13) continue;   // (0, 0, 0)
    d.set(n % 3 - 1, Math.floor(n / 3) % 3 - 1, Math.floor(n / 9) - 1);
    let best = -Infinity, far = 0;
    for (let i = 0; i < pos.count; i++) { const h = v.fromBufferAttribute(pos, i).dot(d); if (h > best) { best = h; far = i; } }
    v.fromBufferAttribute(pos, far);
    picked.set(v.toArray().join(), v.clone());
  }
  const g = new ConvexGeometry([...picked.values()]);
  g.setIndex([...Array(g.attributes.position.count).keys()]);
  return g;
}

// kinds：每款岩石的 { geometry, count }，依序對應 matrices（每顆 16 個 float）；chunkOf：每顆所屬的分塊；chunks：分塊的 { center, radius }。
// receivers：所有受影的網格，第一次畫陰影時用來算高度範圍。side 與主畫面岩石的材質相同，陰影才畫同一面
export function createRockShadowsGPU({ scene, csm, kinds, matrices, chunkOf, chunks, range, side, receivers }) {
  const cameras = csm.lights.map((l) => l.shadow.camera);
  const total = chunkOf.length, K = kinds.length, L = cameras.length, Q = K * LODS;
  const first = [];   // 每款的第一顆
  kinds.reduce((sum, k, i) => { first[i] = sum; return sum + k.count; }, 0);

  const info = new Uint32Array(total * 2);   // 款式、分塊
  const boxes = new Float32Array(K * 8);     // 局部包圍盒的中心與半寬
  const size = new THREE.Vector3(), mid = new THREE.Vector3();
  kinds.forEach(({ geometry, count }, k) => {
    for (let i = first[k]; i < first[k] + count; i++) info.set([k, chunkOf[i]], i * 2);
    geometry.computeBoundingBox();
    geometry.boundingBox.getCenter(mid).toArray(boxes, k * 8);
    geometry.boundingBox.getSize(size).multiplyScalar(0.5).toArray(boxes, k * 8 + 4);
  });
  const matrixAttr = new THREE.StorageBufferAttribute(matrices, 16);
  const infoAttr = new THREE.StorageBufferAttribute(info, 2);
  const boxAttr = new THREE.StorageBufferAttribute(boxes, 4);
  const nearAttr = new THREE.StorageBufferAttribute(new Uint32Array(chunks.length), 1);
  const geometries = [...kinds.map((k) => k.geometry), ...kinds.map((k) => hull(k.geometry))];   // [級][款]
  // 以下各層、各級分開存放：名單 [層][級][顆]，計數與 draw 參數 [層][級][款]
  // 名單直接放矩陣並當成頂點緩衝：陰影的 vertex shader 與 InstancedMesh 相同，深度才逐位元相同（改在 shader 內以編號查矩陣，捨入會差 1 ULP）
  const listAttr = new THREE.StorageInstancedBufferAttribute(new Float32Array(L * LODS * total * 16), 16);
  const countAttr = new THREE.StorageBufferAttribute(new Uint32Array(L * Q), 1);
  const args = new THREE.IndirectStorageBufferAttribute(new Uint32Array(L * Q * ARGS), 1);
  for (let l = 0; l < L; l++) for (let q = 0; q < Q; q++) args.array.set([geometries[q].index.count, 0, 0, 0, (l * LODS + Math.floor(q / K)) * total + first[q % K]], (l * Q + q) * ARGS);

  const clip = uniform(new THREE.Matrix4()), edges = [uniform(new THREE.Matrix4()), uniform(new THREE.Matrix4())], layer = uniform(0, 'uint'), texels = uniform(0);
  const counts = storage(countAttr, 'uint', L * Q).toAtomic();
  const starts = storage(new THREE.StorageBufferAttribute(new Uint32Array(first), 1), 'uint', K).toReadOnly();
  const slot = layer.mul(Q).add(instanceIndex);
  const clear = Fn(() => { atomicStore(counts.element(slot), uint(0)); })().compute(Q);
  const cull = Fn(() => {
    const it = storage(infoAttr, 'uvec2', total).toReadOnly().element(instanceIndex).toVar();
    If(storage(nearAttr, 'uint', chunks.length).toReadOnly().element(it.y).notEqual(0), () => {
      const box = storage(boxAttr, 'vec4', K * 2).toReadOnly();
      const m = storage(matrixAttr, 'mat4', total).toReadOnly().element(instanceIndex);
      const lod = rockLod({ clip, edgesA: edges[0], edgesB: edges[1], m, center: box.element(it.x.mul(2)).xyz, halfSize: box.element(it.x.mul(2).add(1)).xyz, texels }).toVar();
      If(lod.lessThan(LODS), () => {
        const n = atomicAdd(counts.element(layer.mul(Q).add(lod.mul(K)).add(it.x)), uint(1));
        storage(listAttr, 'mat4', L * LODS * total).element(layer.mul(LODS).add(lod).mul(total).add(starts.element(it.x)).add(n)).assign(m);
      });
    });
  })().compute(total);
  const pack = Fn(() => {
    storage(args, 'uint', L * Q * ARGS).element(slot.mul(ARGS).add(1)).assign(atomicLoad(counts.element(slot)));
  })().compute(Q);
  const passes = [clear, cull, pack];

  const material = new THREE.MeshBasicNodeMaterial({ side });
  const column = (c) => instancedBufferAttribute(new THREE.InterleavedBufferAttribute(listAttr, 4, c * 4));
  material.castShadowPositionNode = mat4(column(0), column(1), column(2), column(3)).mul(positionGeometry).xyz;

  const meshes = [];
  for (let l = 0; l < L; l++) {
    cameras[l].layers.enable(FIRST_LAYER + l);
    geometries.forEach((geometry, q) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', geometry.attributes.position);
      g.setIndex(geometry.index);
      g.setIndirect(args, (l * Q + q) * ARGS * 4);
      const mesh = new THREE.Mesh(g, material);
      mesh.name = 'RockShadow';
      mesh.castShadow = true;
      mesh.frustumCulled = false;   // 位置由 GPU 決定
      mesh.layers.set(FIRST_LAYER + l);
      meshes.push(mesh);
    });
  }
  scene.add(...meshes);

  // 級聯相機的矩陣在畫該層陰影時才確定；這個 hook 在矩陣更新之後、收集物件之前執行，每畫一層陰影剛好一次
  const layerOf = new Map(cameras.map((c, l) => [c, l]));
  const before = scene.onBeforeRender;
  let heights = null;
  scene.onBeforeRender = function (renderer, s, camera, target) {
    before.call(this, renderer, s, camera, target);
    const l = layerOf.get(camera);
    if (l === undefined) return;
    if (!heights) {
      const box = new THREE.Box3(), one = new THREE.Box3();
      for (const m of receivers) box.union(one.setFromObject(m));
      heights = [box.min.y - 10, box.max.y + 10];   // 10 m：鐘擺擺動與 normalBias
    }
    layer.value = l;
    texels.value = (camera.right - camera.left) / (cameras[0].right - cameras[0].left) * csm.lights[0].shadow.mapSize.width / api.lodTexels;
    clip.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // 取樣點離受影面的距離：normalBias（公尺）加 PCF 半徑與雙線性濾波（texel）
    const { shadow } = csm.lights[l], pad = 2 * (shadow.normalBias / (camera.right - camera.left) + (shadow.radius + 1) / shadow.mapSize.width), padZ = shadow.normalBias / (camera.far - camera.near);
    sampledEdges(csm, l, clip.value, heights, pad, padZ, edges.map((e) => e.value));
    renderer.compute(passes);
  };

  const api = {
    meshes, args, list: listAttr, first, total,
    lodTexels: LOD_TEXELS,   // 測試設為 0 可關掉換網格
    // 離相機 range 內的分塊才投影。旗標在 CPU 算（f64），與原本逐分塊切換 castShadow 的邊界一致
    update(position) {
      chunks.forEach(({ center, radius }, c) => {
        const on = +(center.distanceTo(position) - radius < range);
        if (nearAttr.array[c] === on) return;
        nearAttr.array[c] = on;
        nearAttr.needsUpdate = true;
      });
    },
  };
  return api;
}
