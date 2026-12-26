// 把大網格切塊，讓 three.js 的視錐剔除（主畫面與 4 層陰影各自）能跳過看不到的部分。
// 實測：地形 128 萬三角形與 1 萬顆岩塊各為單一網格時，每幀畫 2,340 萬三角形（主畫面＋4 層陰影都全畫），
// 720p 與 1080p 一樣慢 → 瓶頸在幾何量而非像素。
import * as THREE from 'three';

// 地形：依三角形重心的方位角與半徑分塊（地形是以原點為中心的徑向加密網格）
export function chunkTerrain(geo, nAng = 24, rings = [0, 40, 150, 500, 1500, 4000, 1e9]) {
  const idx = geo.index.array;
  const pos = geo.attributes.position.array;
  const nTri = idx.length / 3;
  const nRing = rings.length - 1;
  const bucketOf = new Int32Array(nTri);
  const counts = new Int32Array(nAng * nRing);
  for (let t = 0; t < nTri; t++) {
    let cx = 0, cz = 0;
    for (let k = 0; k < 3; k++) { const v = idx[3 * t + k]; cx += pos[3 * v]; cz += pos[3 * v + 2]; }
    cx /= 3; cz /= 3;
    const r = Math.hypot(cx, cz);
    let ring = 0;
    while (r >= rings[ring + 1]) ring++;
    const a = ring === 0 ? 0 : Math.floor(((Math.atan2(cz, cx) + Math.PI) / (2 * Math.PI)) * nAng) % nAng;
    const b = ring * nAng + a;
    bucketOf[t] = b;
    counts[b]++;
  }
  const remap = new Int32Array(pos.length / 3).fill(-1);
  const attrs = Object.entries(geo.attributes);
  const out = [];
  for (let b = 0; b < counts.length; b++) {
    if (!counts[b]) continue;
    const newIdx = new Uint32Array(counts[b] * 3);
    const used = [];
    let n = 0;
    for (let t = 0; t < nTri; t++) {
      if (bucketOf[t] !== b) continue;
      for (let k = 0; k < 3; k++) {
        const v = idx[3 * t + k];
        if (remap[v] < 0) { remap[v] = used.length; used.push(v); }
        newIdx[n++] = remap[v];
      }
    }
    const g = new THREE.BufferGeometry();
    for (const [name, attr] of attrs) {
      const sz = attr.itemSize;
      const arr = new attr.array.constructor(used.length * sz);
      for (let i = 0; i < used.length; i++) for (let c = 0; c < sz; c++) arr[i * sz + c] = attr.array[used[i] * sz + c];
      g.setAttribute(name, new THREE.BufferAttribute(arr, sz, attr.normalized));
    }
    g.setIndex(new THREE.BufferAttribute(newIdx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    for (const v of used) remap[v] = -1;
    out.push(g);
  }
  return out;
}

// 岩塊：依實例位置分到 cell×cell 公尺的格子，每格每種形狀一個 InstancedMesh（各自有包圍球可剔除）
export function chunkInstances(geo, material, matrices, offset, count, cell = 150) {
  const groups = new Map();
  const m = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const o = offset + 16 * i;
    const key = `${Math.floor(matrices[o + 12] / cell)},${Math.floor(matrices[o + 14] / cell)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  }
  const meshes = [];
  for (const list of groups.values()) {
    const im = new THREE.InstancedMesh(geo, material, list.length);
    list.forEach((o, i) => im.setMatrixAt(i, m.fromArray(matrices, o)));
    im.computeBoundingSphere();
    meshes.push(im);
  }
  return meshes;
}
