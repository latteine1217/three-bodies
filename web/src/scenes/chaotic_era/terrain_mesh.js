// 地形素材的重建（純計算，不依賴 three.js）：由高度檔重建網格、部署版俯視貼圖的打包與還原。
// 網格：高度檔由 blender/scenes/chaotic_era/terrain.py 的 save_heights 寫出，
// 頂點順序、三角形切法與法線加權都與 Blender 匯出的網格相同，踩地高度、輪廓與明暗才不會變。
// 座標：Blender (x, y, z) → three.js (x, z, -y)。

const MAGIC = 'TRH1', HEADER = 16;

export function parseHeights(buf, name = 'ground_height.bin') {
  const head = new DataView(buf);
  if (buf.byteLength < HEADER || String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== MAGIC) {
    throw new Error(`${name} 不是地形高度檔（缺檔或舊版）：請重新匯出或複製`);
  }
  const nAng = head.getUint32(4, true), nRad = head.getUint32(8, true);
  const bytes = HEADER + 8 * nRad + 4 * (nRad * nAng + 1);
  if (buf.byteLength !== bytes) throw new Error(`${name} 大小不符：${buf.byteLength} ≠ ${bytes} 位元組，請重新匯出或複製`);
  return {
    nAng,
    radii: new Float64Array(buf, HEADER, nRad),
    height: new Float32Array(buf, HEADER + 8 * nRad, nRad * nAng + 1),
  };
}

// 頂點：第 i 環第 j 個方位 = i * nAng + j，最後一個是中心點。方位角由北（-Z）往東（+X）量，j 以取模接回，接縫沒有重複頂點
export function buildTerrain({ nAng, radii, height }) {
  const nRad = radii.length, center = nRad * nAng;
  const position = new Float32Array(3 * (center + 1));
  for (let j = 0; j < nAng; j++) {
    const a = j * 2 * Math.PI / nAng, s = Math.sin(a), c = Math.cos(a);
    for (let i = 0; i < nRad; i++) {
      const v = i * nAng + j;
      position[3 * v] = radii[i] * s;
      position[3 * v + 1] = height[v];
      position[3 * v + 2] = -radii[i] * c;
    }
  }
  position[3 * center + 1] = height[center];

  const index = new Uint32Array(6 * (nRad - 1) * nAng + 3 * nAng);
  const sum = new Float64Array(position.length);
  // 法線：每個四邊形（與中心三角形）一個面法線，依頂點處的夾角加權，與 Blender 的平滑法線相同。
  // three 的 computeVertexNormals 以三角形面積加權，相鄰環面積差 2.8%、陡坡處法線會差到數十度
  const face = (ids, nx, ny, nz) => {
    const L = Math.hypot(nx, ny, nz), n = ids.length;
    if (!(L > 0)) return;
    for (let k = 0; k < n; k++) {
      const o = 3 * ids[k], p = 3 * ids[(k + n - 1) % n], q = 3 * ids[(k + 1) % n];
      const ax = position[p] - position[o], ay = position[p + 1] - position[o + 1], az = position[p + 2] - position[o + 2];
      const bx = position[q] - position[o], by = position[q + 1] - position[o + 1], bz = position[q + 2] - position[o + 2];
      const cos = (ax * bx + ay * by + az * bz) / Math.sqrt((ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz));
      const w = Math.acos(Math.min(1, Math.max(-1, cos))) / L;
      sum[o] += nx * w; sum[o + 1] += ny * w; sum[o + 2] += nz * w;
    }
  };
  const quad = [0, 0, 0, 0], tri = [center, 0, 0];
  let t = 0;
  for (let i = 0; i < nRad - 1; i++) for (let j = 0; j < nAng; j++) {
    const j1 = (j + 1) % nAng;
    const a = quad[0] = i * nAng + j, b = quad[1] = i * nAng + j1, c = quad[2] = a + nAng - j + j1, d = quad[3] = a + nAng;
    const A = 3 * a, B = 3 * b, C = 3 * c, D = 3 * d;
    const bx = position[B] - position[A], by = position[B + 1] - position[A + 1], bz = position[B + 2] - position[A + 2];
    const cx = position[C] - position[A], cy = position[C + 1] - position[A + 1], cz = position[C + 2] - position[A + 2];
    const dx = position[D] - position[A], dy = position[D + 1] - position[A + 1], dz = position[D + 2] - position[A + 2];
    // Blender 的切法：沿對角線 ac；兩個三角形會對折（ac 兩側的 b、d 落在同一邊）時改沿 bd
    const flip = (by * cz - bz * cy) * (dy * cz - dz * cy) + (bz * cx - bx * cz) * (dz * cx - dx * cz)
      + (bx * cy - by * cx) * (dx * cy - dy * cx) > 0;
    index.set(flip ? [a, b, d, b, c, d] : [a, b, c, a, c, d], t);
    t += 6;
    const ex = dx - bx, ey = dy - by, ez = dz - bz;   // 四邊形的面法線 = 兩條對角線 ac × bd
    face(quad, cy * ez - cz * ey, cz * ex - cx * ez, cx * ey - cy * ex);
  }
  for (let j = 0; j < nAng; j++) {
    const b = tri[1] = (j + 1) % nAng, c = tri[2] = j;
    index[t++] = center; index[t++] = b; index[t++] = c;
    const O = 3 * center, B = 3 * b, C = 3 * c;
    const bx = position[B] - position[O], by = position[B + 1] - position[O + 1], bz = position[B + 2] - position[O + 2];
    const cx = position[C] - position[O], cy = position[C + 1] - position[O + 1], cz = position[C + 2] - position[O + 2];
    face(tri, by * cz - bz * cy, bz * cx - bx * cz, bx * cy - by * cx);
  }

  const normal = new Float32Array(position.length);
  for (let o = 0; o < sum.length; o += 3) {
    const L = Math.hypot(sum[o], sum[o + 1], sum[o + 2]) || 1;
    for (let k = 0; k < 3; k++) normal[o + k] = sum[o + k] / L;
  }
  return { position, normal, index };
}

// ---------------------------------------------------------------- 俯視貼圖（terrain_maps）的部署格式
// 原檔是 2048² × 3 層 RGBA8（通道意義見 terrain.py）。部署版縮成一半，各通道量化後存成差分平面，再由 build_deploy.mjs gzip。
// 格式："TRM1"、uint32 邊長，12 個 uint8 量化級數（層 × 通道），接著 12 個平面，每個樣本 = 量化值 − (左 + 上) >> 1，模 256。
export const MAPS_DIM = 2048;
const MAPS_MAGIC = 'TRM1', MAPS_HEADER = 20, PLANES = 12;
// 量化間距（0~255 中的幾級）。以 24 個固定視角與 2048 原檔的畫面差選定，每個視角都不得比單純縮成 1024 差。
// 第 0 層的法線與凹處不能再粗：巨擺、金字塔前整平的地面會整片偏色
const STEPS = [1, 1, 2, 1, 3, 3, 3, 3, 3, 4, 4, 4];
const SHARPEN = 0.6;   // 降採樣的修正量：0 = 盒濾（放大後偏糊），1 = 雙線性放大後最接近原檔（縮小時反而較差）

export function packMaps(src) {
  const D = MAPS_DIM / 2, S = MAPS_DIM;
  if (src.length !== S * S * PLANES) throw new Error(`terrain_maps.bin 大小不符：${src.length} ≠ ${S * S * PLANES} 位元組`);
  const out = new Uint8Array(MAPS_HEADER + PLANES * D * D);
  out.set([...MAPS_MAGIC].map((c) => c.charCodeAt(0)));
  new DataView(out.buffer).setUint32(4, D, true);
  const box = new Float32Array(D * D), cur = new Float32Array(D * D), next = new Float32Array(D * D), q = new Uint8Array(D * D);
  for (let p = 0; p < PLANES; p++) {
    const at = (x, y) => src[((p >> 2) * S * S + y * S + x) * 4 + (p & 3)];
    for (let y = 0; y < D; y++) for (let x = 0; x < D; x++) {
      box[y * D + x] = (at(2 * x, 2 * y) + at(2 * x + 1, 2 * y) + at(2 * x, 2 * y + 1) + at(2 * x + 1, 2 * y + 1)) / 4;
    }
    cur.set(box);
    // 反覆把「原檔 − 雙線性放大」的 2×2 平均加回去。放大後 2×2 平均的權重 = 每軸 (1/8, 3/4, 1/8)，不必真的放大
    for (let it = 0; it < 3; it++) {
      for (let y = 0; y < D; y++) {
        const r = y * D, u = ((y + D - 1) % D) * D, d = ((y + 1) % D) * D;
        for (let x = 0; x < D; x++) {
          const l = (x + D - 1) % D, e = (x + 1) % D;
          const row = (o) => 0.125 * (cur[o + l] + cur[o + e]) + 0.75 * cur[o + x];
          next[r + x] = Math.min(255, Math.max(0, cur[r + x] + box[r + x] - 0.125 * (row(u) + row(d)) - 0.75 * row(r)));
        }
      }
      cur.set(next);
    }
    const levels = out[8 + p] = Math.floor(255 / STEPS[p]), base = MAPS_HEADER + p * D * D;
    for (let i = 0; i < D * D; i++) q[i] = Math.round((box[i] + SHARPEN * (cur[i] - box[i])) * levels / 255);
    for (let y = 0, i = 0; y < D; y++) for (let x = 0; x < D; x++, i++) out[base + i] = q[i] - (((x ? q[i - 1] : 0) + (y ? q[i - D] : 0)) >> 1);
  }
  return out;
}

// 回傳 RGBA8 × 3 層；未打包的 2048 原檔（開發版）原樣傳回
export function unpackMaps(buf, name = 'terrain_maps') {
  if (buf.byteLength === MAPS_DIM * MAPS_DIM * PLANES) return buf;
  const src = new Uint8Array(buf);
  if (buf.byteLength < MAPS_HEADER || String.fromCharCode(...src.subarray(0, 4)) !== MAPS_MAGIC) {
    throw new Error(`${name} 不是地形貼圖檔，或大小不符（${buf.byteLength} 位元組）：請重新匯出或複製`);
  }
  const D = new DataView(buf).getUint32(4, true), bytes = MAPS_HEADER + PLANES * D * D;
  if (buf.byteLength !== bytes) throw new Error(`${name} 大小不符：${buf.byteLength} ≠ ${bytes} 位元組，請重新匯出或複製`);
  const out = new Uint8Array(PLANES * D * D), q = new Uint8Array(D * D);
  for (let p = 0; p < PLANES; p++) {
    const base = MAPS_HEADER + p * D * D, first = (p >> 2) * D * D * 4 + (p & 3);
    const value = Uint8Array.from({ length: 256 }, (_, i) => Math.round(i * 255 / src[8 + p]));
    for (let y = 0, i = 0; y < D; y++) for (let x = 0; x < D; x++, i++) {
      q[i] = src[base + i] + (((x ? q[i - 1] : 0) + (y ? q[i - D] : 0)) >> 1);
      out[first + 4 * i] = value[q[i]];
    }
  }
  return out.buffer;
}
