// 人列計算機人物幾何的離線回歸測試（不需 dev server）：直接解析 soldier.glb 與 platform.glb。
//   1. 法線朝外（review r3 第 2 項）：每個網格依位置焊接成連通塊，自每個面的中心沿面法線（繞序決定）射出射線，
//      數同一連通塊被穿過的次數：奇數 = 面朝內（射線從內部穿出）。另核對頂點法線與面法線同向。要求每個網格 ≥ 95%。
//   2. 近景士兵 SoldierBody_H 有唇（_part 10）的頂點（第 10 項）。
//   3. SoldierBody_H 的腰帶在每個方位都包住甲裙與胸甲（第 4 項）。
//   4. LOD0 的腿與鞋都在 H 的腿與鞋之內（第 3 項：LOD0 代 H 投影，外凸處會把陰影投到 H 的鞋面上）。
//   5. build.py soldier_material() 的色帶：每個部位編號查到自己的顏色與粗糙度（第 7 項；用 Blender 執行）。
//   6. 人物照片材質（hc-tex-figs）：figtex.js 每層的顏色、法線、粗糙度貼圖都在；城樓人物材質、士兵與騎兵的每個部位都有對應。
//      另核對（review r4）：FigLacquer 只有青銅甲釘是金屬（文官的笏不是）；figPlatform 對每種人物材質都接上反照率、粗糙度、金屬度與法線節點；
//      人物材質（PLATFORM_FIG）與建築材質（WEATHER）不重疊。
//   7. 建築材質（hc-tex-arch）：weathering.js WEATHER 表的每個材質在 platform.glb／clock.glb 內都有顏色與法線貼圖、不退化的 UV；meta.json 有台面高度 levels；
//      版築格網（weathering.js WX_GRID）與 tower.py 的版塊幾何一致。
//      UV 以公尺為單位：UV 面積 / 實際面積 < 0.25 的三角形算退化（texel 拉長 4 倍以上，含面積 0）；屋瓦沿坡向上 +v（review r4 第 4 項）。
//   8. 鼓樓朱漆柱（extras.py cyl_obj）側面的頂點法線水平（端面與側面不共用頂點平滑）。
// 用法：node scripts/test_hc_figures.mjs [glb 資料夾]（預設 public/scenes/human_computer）
//       BLENDER=/path/to/Blender 可覆寫 Blender 路徑；找不到 Blender 時第 5 節記為 FAIL
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = process.argv[2] ?? path.join(HERE, '../public/scenes/human_computer');
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };

// ---------------------------------------------------------------- glb 讀取
function readGlb(file) {
  const b = fs.readFileSync(file);
  const jl = b.readUInt32LE(12);
  const j = JSON.parse(b.subarray(20, 20 + jl).toString());
  const binStart = 20 + jl + 8;
  const bin = b.subarray(binStart, binStart + b.readUInt32LE(20 + jl));
  const N = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  const acc = (k) => {
    const a = j.accessors[k], v = j.bufferViews[a.bufferView], n = N[a.type];
    const T = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType];
    const stride = v.byteStride ?? n * T.BYTES_PER_ELEMENT;
    const base = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const out = new Float64Array(a.count * n);
    const dv = new DataView(bin.buffer);
    const get = { 5126: (o) => dv.getFloat32(o, true), 5125: (o) => dv.getUint32(o, true),
      5123: (o) => dv.getUint16(o, true), 5121: (o) => dv.getUint8(o) }[a.componentType];
    for (let i = 0; i < a.count; i++) for (let c = 0; c < n; c++) out[i * n + c] = get(base + i * stride + c * T.BYTES_PER_ELEMENT);
    return out;
  };
  const meshes = {};
  for (const m of j.meshes) {
    // 同一網格的多個 primitive 合併（頂點索引平移）
    const P = [], Nn = [], I = [], part = [], color = [];
    let off = 0, cn = 0;
    for (const p of m.primitives) {
      const pos = acc(p.attributes.POSITION), nor = acc(p.attributes.NORMAL), idx = acc(p.indices);
      const pa = p.attributes._PART !== undefined ? acc(p.attributes._PART) : null;
      for (const x of pos) P.push(x);
      for (const x of nor) Nn.push(x);
      for (const i of idx) I.push(i + off);
      if (pa) for (const x of pa) part.push(x);
      if (p.attributes.COLOR_0 !== undefined) {   // 頂點色（整數型別依 normalized 換回 0..1）
        const a = j.accessors[p.attributes.COLOR_0], k = { 5121: 255, 5123: 65535 }[a.componentType] ?? 1;
        cn = N[a.type];
        for (const x of acc(p.attributes.COLOR_0)) color.push(x / k);
      }
      off += pos.length / 3;
    }
    meshes[m.name] = { P: Float64Array.from(P), N: Float64Array.from(Nn), I: Uint32Array.from(I), part: part.length ? part : null,
      color: color.length ? color : null, cn };
  }
  return meshes;
}

// ---------------------------------------------------------------- 幾何工具
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vtx = (m, i) => [m.P[3 * i], m.P[3 * i + 1], m.P[3 * i + 2]];

// 射線與三角形（Möller–Trumbore）：回傳 t 或 -1
function rayTri(o, d, a, b, c) {
  const e1 = sub(b, a), e2 = sub(c, a), p = cross(d, e2), det = dot(e1, p);
  if (Math.abs(det) < 1e-14) return -1;
  const inv = 1 / det, s = sub(o, a), u = dot(s, p) * inv;
  if (u < 0 || u > 1) return -1;
  const q = cross(s, e1), v = dot(d, q) * inv;
  if (v < 0 || u + v > 1) return -1;
  return dot(e2, q) * inv;
}

// 依位置焊接（glTF 匯出時同一位置因法線、UV 不同會拆成多個頂點）後的連通塊：回傳每個三角形的塊編號
function components(m) {
  const key = new Map(), weld = new Int32Array(m.P.length / 3);
  for (let i = 0; i < weld.length; i++) {
    const k = `${Math.round(m.P[3 * i] * 1e5)},${Math.round(m.P[3 * i + 1] * 1e5)},${Math.round(m.P[3 * i + 2] * 1e5)}`;
    if (!key.has(k)) key.set(k, key.size);
    weld[i] = key.get(k);
  }
  const par = Int32Array.from({ length: key.size }, (_, i) => i);
  const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  for (let t = 0; t < m.I.length; t += 3) {
    const a = find(weld[m.I[t]]), b = find(weld[m.I[t + 1]]), c = find(weld[m.I[t + 2]]);
    par[b] = a; par[find(c)] = a;
  }
  const comp = new Int32Array(m.I.length / 3);
  for (let t = 0; t < comp.length; t++) comp[t] = find(weld[m.I[3 * t]]);
  return comp;
}

// 每個網格（可再以 faceFilter 只取部分三角形）的朝外比例：射線奇偶與頂點法線
function orientation(m, faceFilter = () => true, maxPerComp = 400) {
  const comp = components(m);
  const groups = new Map();
  for (let t = 0; t < comp.length; t++) {
    if (!groups.has(comp[t])) groups.set(comp[t], []);
    groups.get(comp[t]).push(t);
  }
  let out = 0, inn = 0, vOk = 0, vBad = 0;
  const worst = [];   // HC_DEBUG=1：列出朝內最多的連通塊（範圍與三角形數），找出是哪個建模函式
  for (const tris of groups.values()) {
    const inn0 = inn;
    const T = tris.map((t) => [vtx(m, m.I[3 * t]), vtx(m, m.I[3 * t + 1]), vtx(m, m.I[3 * t + 2])]);
    const cand = tris.map((t, k) => k).filter((k) => faceFilter(tris[k]));
    const step = Math.max(1, Math.ceil(cand.length / maxPerComp));
    for (let s = 0; s < cand.length; s += step) {
      const k = cand[s], [a, b, c] = T[k];
      const n = cross(sub(b, a), sub(c, a)), len = Math.hypot(...n);
      if (len < 1e-12) continue;
      const nn = n.map((x) => x / len);
      // 射線方向加一點固定的擾動，避免剛好穿過兩個三角形共用的邊（會被算兩次）
      const d = [nn[0] + 1.3e-3, nn[1] + 0.7e-3, nn[2] - 0.9e-3];
      const o = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
      let hits = 0;
      for (let q = 0; q < T.length; q++) {
        if (q === k) continue;
        if (rayTri(o, d, ...T[q]) > 1e-6) hits++;
      }
      if (hits % 2) inn++; else out++;
      const t = tris[k];
      let vn = [0, 0, 0];
      for (let c2 = 0; c2 < 3; c2++) { const i = m.I[3 * t + c2]; vn = [vn[0] + m.N[3 * i], vn[1] + m.N[3 * i + 1], vn[2] + m.N[3 * i + 2]]; }
      if (dot(vn, nn) > 0) vOk++; else vBad++;
    }
    if (process.env.HC_DEBUG && inn > inn0) {
      const ps = T.flat(), lo = [0, 1, 2].map((c) => Math.min(...ps.map((p) => p[c]))), hi = [0, 1, 2].map((c) => Math.max(...ps.map((p) => p[c])));
      worst.push({ inn: inn - inn0, tris: tris.length, lo: lo.map((x) => +x.toFixed(3)), hi: hi.map((x) => +x.toFixed(3)) });
    }
  }
  if (worst.length) console.log('  ' + worst.sort((x, y) => y.inn - x.inn).slice(0, 6).map((w) => JSON.stringify(w)).join('\n  '));
  return { out, inn, ratio: out / Math.max(1, out + inn), vRatio: vOk / Math.max(1, vOk + vBad), n: out + inn };
}

const soldier = readGlb(path.join(DIR, 'soldier.glb'));
const platform = readGlb(path.join(DIR, 'platform.glb'));

console.log('=== 1. 法線朝外（射線奇偶；每網格 ≥ 95%）===');
for (const [file, meshes] of [['soldier', soldier], ['platform', platform]]) {
  for (const [name, m] of Object.entries(meshes)) {
    const o = orientation(m);
    const msg = `${file}/${name}: 面朝外 ${(100 * o.ratio).toFixed(1)}%（外 ${o.out}／內 ${o.inn}），頂點法線同向 ${(100 * o.vRatio).toFixed(1)}%`;
    // 包磚的階梯（tower.step）每階是一個自同一底面升起、只有四個側面的開口方塊，相鄰兩階的側面重合、頂點焊成一塊：
    // 自一階北面射出的射線會穿過下一階的北面，奇偶判斷失效。QUAD_FACES 的繞序已逐面核對朝外，這裡只列出、不判定
    if (name === 'PlatformBrick') console.log(`INFO  ${msg}（階梯方塊互相重疊，射線奇偶不適用）`);
    else check(o.ratio >= 0.95 && o.vRatio >= 0.95, msg);
  }
}
// 報告的兩個取樣區：近景士兵的袖管（_part 1）、皇帝寬袖外側（|x| > 0.30 m、y 28.7~29.4 m）
for (const name of ['SoldierArmW_H', 'SoldierArmB_H']) {
  const m = soldier[name];
  const o = orientation(m, (t) => m.part[m.I[3 * t]] === 1, 1e9);
  check(o.ratio >= 0.95, `${name} 袖管（_part 1）: 面朝外 ${(100 * o.ratio).toFixed(1)}%（外 ${o.out}／內 ${o.inn}）`);
}
{
  const m = platform.PlatformFigSilk;
  const o = orientation(m, (t) => {
    const p = vtx(m, m.I[3 * t]);
    return Math.abs(p[0]) > 0.3 && p[1] > 28.7 && p[1] < 29.4;
  }, 1e9);
  check(o.n > 100 && o.ratio >= 0.95, `PlatformFigSilk 皇帝寬袖外側: 面朝外 ${(100 * o.ratio).toFixed(1)}%（外 ${o.out}／內 ${o.inn}）`);
}

console.log('=== 2. 近景士兵的唇 ===');
{
  const m = soldier.SoldierBody_H;
  const lip = [];
  for (let i = 0; i < m.part.length; i++) if (m.part[i] === 10) lip.push(vtx(m, i));
  // 唇在頭心（1.61 m）下 5~7 cm、臉前（glTF +Z 為正前）
  const onMouth = lip.filter((p) => p[1] > 1.53 && p[1] < 1.57 && p[2] > 0.06 && Math.abs(p[0]) < 0.03);
  check(lip.length >= 8 && onMouth.length === lip.length,
    `SoldierBody_H 有 ${lip.length} 個唇（_part 10）頂點，${onMouth.length} 個在嘴的位置（需 ≥ 8 且全部在嘴上）`);
}

console.log('=== 3. SoldierBody_H 腰帶包住甲裙與胸甲 ===');
{
  const m = soldier.SoldierBody_H;
  // 腰帶 = _part 8 且高度 0.98~1.05 m 的頂點；以它在 xz 平面的多邊形（由上往下看）求各方位的半徑
  const belt = [], armor = [];
  for (let i = 0; i < m.part.length; i++) {
    const p = vtx(m, i);
    if (m.part[i] === 8 && p[1] > 0.98 && p[1] < 1.05) belt.push(p);
    if (m.part[i] === 2 && p[1] > 0.995 && p[1] < 1.035) armor.push(p);
  }
  const ang = (p) => Math.atan2(p[0], p[2]);
  const ring = [...belt].sort((a, b) => ang(a) - ang(b));
  // 方位 θ 的射線與腰帶多邊形（同一方位取最小半徑：上下兩圈）的交點半徑
  const beltR = (th) => {
    const d = [Math.sin(th), Math.cos(th)];
    let best = Infinity;
    for (let k = 0; k < ring.length; k++) {
      const a = [ring[k][0], ring[k][2]], b = [ring[(k + 1) % ring.length][0], ring[(k + 1) % ring.length][2]];
      const e = [b[0] - a[0], b[1] - a[1]], den = d[0] * e[1] - d[1] * e[0];
      if (Math.abs(den) < 1e-12) continue;
      const t = (a[0] * e[1] - a[1] * e[0]) / den, s = (a[0] * d[1] - a[1] * d[0]) / den;
      if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9) best = Math.min(best, t);
    }
    return best;
  };
  let worst = Infinity, at = null;
  for (const p of armor) {
    const gap = beltR(ang(p)) - Math.hypot(p[0], p[2]);
    if (gap < worst) { worst = gap; at = p; }
  }
  check(belt.length > 20 && armor.length > 20 && worst >= 0.002,
    `腰帶高度內 ${armor.length} 個甲的頂點都在腰帶內側：最小餘隙 ${(1000 * worst).toFixed(1)} mm`
    + `（需 ≥ 2 mm；最差處 x ${at?.[0].toFixed(3)} z ${at?.[2].toFixed(3)}）`);
}

console.log('=== 4. LOD0 的腿與鞋在 H 之內 ===');
{
  const H = soldier.SoldierBody_H, L = soldier.SoldierBody_L0;
  // H 的腿與鞋（_part 7，高 < 0.7 m）是封閉的網格：點在內部 ⇔ 往 ±x 的射線各穿過奇數次
  const T = [];
  for (let t = 0; t < H.I.length; t += 3) {
    const v = [0, 1, 2].map((c) => H.I[t + c]);
    if (v.every((i) => H.part[i] === 7 && H.P[3 * i + 1] < 0.7)) T.push(v.map((i) => vtx(H, i)));
  }
  const inside = (p) => [[1, 0.0013, 0.0007], [-1, 0.0011, -0.0009]].every((d) => {
    let hits = 0;
    for (const tri of T) if (rayTri(p, d, ...tri) > 0) hits++;
    return hits % 2 === 1;
  });
  const pts = [];
  for (let i = 0; i < L.part.length; i++) if (L.part[i] === 7) pts.push(vtx(L, i));
  const out = pts.filter((p) => !inside(p));
  if (process.env.HC_DEBUG) for (const p of out) console.log("  outside", p.map((x) => x.toFixed(4)).join(" "));
  const ext = (a, k, f) => f(...a.map((p) => p[k]));
  check(pts.length > 0 && out.length === 0,
    `LOD0 腿與鞋 ${pts.length} 個頂點中 ${out.length} 個在 H 的腿與鞋之外`
    + `（LOD0 鞋高 ${ext(pts.filter((p) => p[1] < 0.055), 1, Math.max).toFixed(3)} m，`
    + `H 鞋高 ${ext(T.flat().filter((p) => p[1] < 0.055), 1, Math.max).toFixed(3)} m）`);
}

console.log('=== 5. build.py soldier_material() 色帶 ===');
{
  const blender = process.env.BLENDER ?? '/Applications/Blender.app/Contents/MacOS/Blender';
  const dir = path.resolve(HERE, '../../blender/scenes/human_computer');
  const py = `
import sys, json
sys.path.insert(0, ${JSON.stringify(dir)})
import bpy, build
mat = build.soldier_material()
nodes = mat.node_tree.nodes
norm = next(n for n in nodes if n.type == 'MATH' and n.operation == 'DIVIDE')
ramps = [n for n in nodes if n.type == 'VALTORGB' and n.inputs['Fac'].links and n.inputs['Fac'].links[0].from_node == norm]
bad = []
for pid, (c, r) in build.PALETTE.items():
    x = pid / norm.inputs[1].default_value
    got = [list(rp.color_ramp.evaluate(x))[:3] for rp in ramps]
    want = [list(c), [r, r, r]]
    if not any(max(abs(a - b) for a, b in zip(g, w)) < 1e-4 for g in got for w in want[:1]) or \\
       not any(max(abs(a - b) for a, b in zip(g, w)) < 1e-4 for g in got for w in want[1:]):
        bad.append(pid)
print('RESULT ' + json.dumps({'ramps': len(ramps), 'scale': norm.inputs[1].default_value, 'bad': bad}))
`;
  let res = null;
  try {
    const out = execFileSync(blender, ['--background', '--factory-startup', '--python-expr', py], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    res = line ? JSON.parse(line.slice(7)) : null;
  } catch (e) { console.log(`  Blender 執行失敗：${e.message.split('\n')[0]}`); }
  check(res && res.ramps === 2 && res.bad.length === 0,
    res ? `色帶除數 ${res.scale}，查錯的部位 ${JSON.stringify(res.bad)}（PALETTE 0~12 都要對）` : '無法以 Blender 檢查色帶');
}

console.log('=== 6. 人物的照片材質（figtex.js）：每個部位、每個人物材質都有對應的顏色、法線、粗糙度貼圖 ===');
{
  const SRC = path.join(HERE, '../src/scenes/human_computer');
  const figPath = path.join(SRC, 'figtex.js');
  if (!fs.existsSync(figPath)) check(false, 'src/scenes/human_computer/figtex.js 不存在（人物沒有照片材質）');
  else {
    const fig = await import(figPath);
    // 6a. 每層三張 1k 貼圖（顏色、OpenGL 法線、粗糙度）都在 public/common/textures/
    const TEX = path.join(HERE, '../public/common/textures');
    const missing = fig.FIG_LAYERS.flatMap(({ id }) => ['diff', 'nor_gl', 'rough'].map((k) => `${id}/${id}_${k}_1k.jpg`))
      .filter((f) => !fs.existsSync(path.join(TEX, f)));
    check(fig.FIG_LAYERS.length >= 6 && missing.length === 0,
      `${fig.FIG_LAYERS.length} 層（${fig.FIG_LAYERS.map((l) => l.key).join('、')}）的顏色／法線／粗糙度貼圖，缺 ${missing.length ? missing.join('、') : '0 張'}`);
    // 6b. platform.glb 以頂點顏色上色的材質（人物與青銅）中，除了青銅器（建築）都要在 PLATFORM_FIG
    const b = fs.readFileSync(path.join(DIR, 'platform.glb'));
    const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString());
    const vcol = new Set(j.meshes.flatMap((m) => m.primitives.filter((p) => p.attributes.COLOR_0 !== undefined)
      .map((p) => j.materials[p.material].name)));
    const uncovered = [...vcol].filter((n) => n !== 'Bronze' && !fig.PLATFORM_FIG[n]);
    check(vcol.size >= 5 && uncovered.length === 0, `platform.glb 頂點色材質 ${[...vcol].join('、')}：沒有照片材質的人物材質 ${uncovered.join('、') || '無'}`);
    // 6c. 近景士兵與騎兵：網格上出現的每個部位（_part）都在 army.js soldierTex／cavalry.js cavTex 有分支，
    //     例外是不需要織物細節的木杆、頭髮（已有程序化梳紋）、眼睛，以及旗面（放下時被壓窄、不是剛體，凹凸會變成雜訊；見 soldierTex）
    const branchParts = (file, fn) => {
      const src = fs.readFileSync(path.join(SRC, file), 'utf8');
      const body = src.split(`fn ${fn}(`)[1]?.split('\n}\n')[0] ?? '';
      return new Set([...body.matchAll(/part == (\d+)/g)].map((m) => +m[1]).concat(/part != 8/.test(body) ? [...Array(13).keys()].filter((k) => k !== 8) : []));
    };
    const soldierParts = new Set(Object.entries(soldier).filter(([n]) => /^Soldier(Body|Arm[WB])_(H|L0)$/.test(n)).flatMap(([, m]) => m.part ?? []));
    const sCover = branchParts('army_wgsl.js', 'soldierTex');
    const sMiss = [...soldierParts].filter((k) => ![3, 4, 5, 6, 9, 11].includes(k) && !sCover.has(k)).sort((x, y) => x - y);
    check(soldierParts.size >= 12 && sMiss.length === 0, `士兵網格的部位 ${[...soldierParts].sort((x, y) => x - y).join(',')}：沒有照片材質者 ${sMiss.join(',') || '無'}（木杆 3、旗面 4、5、頭髮 6、眼 9、11 除外）`);
    const cav = readGlb(path.join(DIR, 'cavalry.glb'));
    const cavParts = new Set(Object.values(cav).flatMap((m) => m.part ?? []));
    const cCover = branchParts('cavalry.js', 'cavTex');
    const cMiss = [...cavParts].filter((k) => k !== 8 && !cCover.has(k)).sort((x, y) => x - y);
    check(cavParts.size >= 12 && cMiss.length === 0, `騎兵網格的部位 ${[...cavParts].sort((x, y) => x - y).join(',')}：沒有照片材質者 ${cMiss.join(',') || '無'}（矛桿 8 除外）`);

    // 6d. FigLacquer 的金屬度（figtex.js LACQUER_METAL，WGSL 運算式在 JS 求值）：platform.glb 每種頂點色中，只有青銅甲釘
    //     (0.30, 0.22, 0.12) ≥ 0.85，其餘（漆甲、戟桿與旗桿、文官的笏 (0.78, 0.74, 0.60)）≤ 0.05（review r4 第 2 項）
    const plat = readGlb(path.join(DIR, 'platform.glb'));
    const lac = plat.PlatformFigLacquer;
    if (!lac?.color || typeof fig.LACQUER_METAL !== 'string') check(false, `platform.glb PlatformFigLacquer 的頂點色 ${lac?.color ? '有' : '缺'}、figtex.js LACQUER_METAL ${typeof fig.LACQUER_METAL}`);
    else {
      const smoothstep = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
      const metal = new Function('g', 'smoothstep', `return ${fig.LACQUER_METAL};`);
      const cols = new Map();
      for (let i = 0; i < lac.color.length; i += lac.cn) {
        const k = [0, 1, 2].map((c) => lac.color[i + c].toFixed(2)).join(',');
        cols.set(k, (cols.get(k) ?? 0) + 1);
      }
      const stud = '0.30,0.22,0.12', wrong = [];
      for (const [k, n] of cols) {
        const m = metal(+k.split(',')[1], smoothstep);
        if (k === stud ? m < 0.85 : m > 0.05) wrong.push(`(${k}) × ${n} 頂點 金屬度 ${m.toFixed(2)}`);
      }
      check(cols.has(stud) && wrong.length === 0, `FigLacquer ${cols.size} 種頂點色：甲釘 (${stud}) 為金屬、其餘不是；不符 ${wrong.join('；') || '無'}`);
    }
    // 6f. 華蓋與旗的布色覆寫（figtex.js CLOTH_LOOK，hc-look-color）：每個原色在 PlatformBanner 的頂點色裡都找得到（容差 0.02，
    //     同 WGSL）。Blender 端改了布色而網頁端沒跟上時，覆寫會靜默失效（華蓋又變回橘紅）
    {
      const ban = plat.PlatformBanner, miss = [];
      for (const [src] of fig.CLOTH_LOOK ?? []) {
        let hit = 0;
        for (let i = 0; ban?.color && i < ban.color.length; i += ban.cn) {
          if (Math.hypot(...[0, 1, 2].map((c) => ban.color[i + c] - src[c])) < 0.02) hit++;
        }
        if (hit === 0) miss.push(`(${src})`);
      }
      check((fig.CLOTH_LOOK?.length ?? 0) >= 2 && miss.length === 0, `布色覆寫 ${fig.CLOTH_LOOK?.length ?? 0} 色的原色都在 PlatformBanner 頂點色內（缺：${miss.join('、') || '無'}）`);
    }
    // 6e. figPlatform 對每種人物材質都要接上全部節點：少了任一個就是靜默失效（review r4 第 5 項）；不是人物材質時不可動
    const THREE = await import('three/webgpu');
    const { HcMaterial } = await import('../src/scenes/human_computer/materials_gpu.js');
    const tex = new THREE.DataArrayTexture(new Uint8Array(4 * fig.FIG_LAYERS.length), 1, 1, fig.FIG_LAYERS.length);
    const slots = (name) => {
      const m = HcMaterial.from(new THREE.MeshStandardMaterial({ name, vertexColors: true })), applied = fig.figPlatform(m, tex);
      return { applied, miss: ['hcColor', 'roughnessNode', 'metalnessNode', 'normalNode'].filter((k) => !m[k]) };
    };
    const lost = Object.keys(fig.PLATFORM_FIG).map((n) => [n, slots(n)]).filter(([, r]) => !r.applied || r.miss.length);
    const other = slots('Stone');
    check(Object.keys(fig.PLATFORM_FIG).length > 0 && lost.length === 0 && !other.applied && other.miss.length === 4,
      `figPlatform：${Object.keys(fig.PLATFORM_FIG).length} 種人物材質都接上反照率、粗糙度、金屬度、法線節點（缺：${lost.map(([n, r]) => `${n} ${r.miss}`).join('、') || '無'}），建築材質不受影響`);
  }
}

console.log('=== 7. 建築材質：貼圖、UV 與風化表 ===');
{
  // 城樓與鼓樓的建築材質（weathering.js 的 WEATHER 表）都要有內嵌的法線貼圖與顏色貼圖（皮鼓面只有法線：單色牛皮），
  // 用到這些材質的網格都要有不退化的 TEXCOORD_0：鼓樓的圓柱曾因 bmesh 沒有 UV 層而沒有 UV（鼓面、鼓腔）
  // 或 UV 全為 0（與木構件合併的朱漆柱），法線貼圖只取到常數
  const FLAT_COLOR = new Set(['ClockHide']);
  let WEATHER = null;
  try { ({ WEATHER } = await import('../src/scenes/human_computer/weathering.js')); } catch (e) { console.log(`  ${e.message}`); }
  check(WEATHER !== null, '載入 weathering.js 的 WEATHER 表');
  const meta = JSON.parse(fs.readFileSync(path.join(DIR, 'meta.json'), 'utf8'));
  check(Array.isArray(meta.levels?.platform) && Array.isArray(meta.levels?.clock),
    `meta.json 有建築台面高度 levels：${JSON.stringify(meta.levels)}`);
  const found = new Set();
  for (const file of ['platform.glb', 'clock.glb']) {
    const b = fs.readFileSync(path.join(DIR, file));
    const jl = b.readUInt32LE(12);
    const j = JSON.parse(b.subarray(20, 20 + jl).toString());
    const bin = b.subarray(20 + jl + 8);
    const image = (ti) => {   // 貼圖 → 內嵌圖片的名稱與位元組數
      if (!ti) return null;
      const img = j.images[j.textures[ti.index].source];
      return { name: img.name, bytes: img.bufferView !== undefined ? j.bufferViews[img.bufferView].byteLength : 0 };
    };
    const uvOf = (k) => {
      const a = j.accessors[k], v = j.bufferViews[a.bufferView];
      if (a.componentType !== 5126 || a.type !== 'VEC2') throw new Error(`${file} TEXCOORD_0 不是 float VEC2`);
      const stride = v.byteStride ?? 8, base = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
      const dv = new DataView(bin.buffer), out = new Float64Array(a.count * 2);
      for (let i = 0; i < a.count; i++) { out[2 * i] = dv.getFloat32(base + i * stride, true); out[2 * i + 1] = dv.getFloat32(base + i * stride + 4, true); }
      return out;
    };
    const vec3Of = (k) => {
      const a = j.accessors[k], v = j.bufferViews[a.bufferView];
      if (a.componentType !== 5126 || a.type !== 'VEC3') throw new Error(`${file} POSITION 不是 float VEC3`);
      const stride = v.byteStride ?? 12, base = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
      const dv = new DataView(bin.buffer), out = new Float64Array(a.count * 3);
      for (let i = 0; i < a.count * 3; i++) out[i] = dv.getFloat32(base + Math.floor(i / 3) * stride + (i % 3) * 4, true);
      return out;
    };
    const sub3 = (P, i, k) => [0, 1, 2].map((c) => P[3 * i + c] - P[3 * k + c]);
    const cross3 = (x, y) => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    const dot3 = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
    const idxOf = (k) => {
      const a = j.accessors[k], v = j.bufferViews[a.bufferView];
      const T = { 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[a.componentType];
      const off = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
      return new T(bin.buffer.slice(off, off + a.count * T.BYTES_PER_ELEMENT));
    };
    j.materials.forEach((m, mi) => {
      if (!WEATHER?.[m.name]) return;
      found.add(m.name);
      const base = image(m.pbrMetallicRoughness?.baseColorTexture), nor = image(m.normalTexture);
      const texOk = nor?.bytes > 0 && (FLAT_COLOR.has(m.name) || base?.bytes > 0);
      let tris = 0, bad = 0;
      const roof = /Roof/.test(m.name) ? { n: 0, wrong: 0 } : null;
      for (const mesh of j.meshes) for (const p of mesh.primitives) {
        if (p.material !== mi) continue;
        const I = idxOf(p.indices);
        if (p.attributes.TEXCOORD_0 === undefined) { bad += I.length / 3; tris += I.length / 3; continue; }
        const uv = uvOf(p.attributes.TEXCOORD_0), P = vec3Of(p.attributes.POSITION);
        for (let t = 0; t < I.length; t += 3) {
          const [a, c, d] = [I[t], I[t + 1], I[t + 2]];
          const e1 = sub3(P, c, a), e2 = sub3(P, d, a), cr = cross3(e1, e2), A2 = Math.hypot(...cr);
          if (A2 < 1e-8) continue;   // 幾何本身面積 0 的三角形不畫，不計
          const du1 = uv[2 * c] - uv[2 * a], dv1 = uv[2 * c + 1] - uv[2 * a + 1], du2 = uv[2 * d] - uv[2 * a], dv2 = uv[2 * d + 1] - uv[2 * a + 1];
          tris++; if (Math.abs(du1 * dv2 - du2 * dv1) < 0.25 * A2) bad++;
          // 屋瓦方向：四坡的大屋面（面積 ≥ 0.05 m²、坡度 14~78°、法線的水平分量沿 x 或 z 軸；斜脊、筒瓦列的小面不算），
          // Blender 的 v（= 1 − glTF v）沿坡向上的導數須 > 0.1：貼圖上端是上瓦的窄頭，向上遞減則搭接上下顛倒、近 0 則拉成無縫的條帶
          const n = cr.map((x) => x / A2);
          if (!roof || A2 / 2 < 0.05 || n[1] < 0.2 || n[1] > 0.97 || Math.min(Math.abs(n[0]), Math.abs(n[2])) > 0.05 * Math.max(Math.abs(n[0]), Math.abs(n[2]))) continue;
          const h = [-n[1] * n[0], 1 - n[1] * n[1], -n[1] * n[2]], hl = Math.hypot(...h);   // 面內的沿坡向上方向
          const g11 = dot3(e1, e1), g12 = dot3(e1, e2), g22 = dot3(e2, e2), det = g11 * g22 - g12 * g12;
          const h1 = dot3(h, e1) / hl, h2 = dot3(h, e2) / hl;
          const al = (h1 * g22 - h2 * g12) / det, be = (h2 * g11 - h1 * g12) / det;   // 向上單位向量 = al·e1 + be·e2
          roof.n++; if (-(al * dv1 + be * dv2) <= 0.1) roof.wrong++;
        }
      }
      check(texOk && tris > 0 && bad / tris <= 0.001,
        `${file} ${m.name}：顏色 ${base ? `${base.name} ${(base.bytes / 1e6).toFixed(1)} MB` : '（單色）'}、`
        + `法線 ${nor ? `${nor.name} ${(nor.bytes / 1e6).toFixed(1)} MB` : '無'}；${tris} 個三角形中 UV 退化、拉伸 4 倍以上或缺少 ${bad} 個（需 ≤ 0.1%）`);
      if (roof) check(roof.n >= 20 && roof.wrong === 0, `${file} ${m.name}：${roof.n} 個屋坡大三角形中瓦片沿坡向上不是 +v（上下顛倒或對摺）${roof.wrong} 個（需 0）`);
    });
  }
  // 版築格網：weathering.js 畫版色與版縫的 WX_GRID 須與 tower.py 建版塊幾何的 LIFT0、LIFT、PANEL_L 相同（錯開時版色與版塊不對齊）
  {
    const { WX_GRID } = await import('../src/scenes/human_computer/weathering.js');
    const src = fs.readFileSync(path.join(HERE, '../../blender/scenes/human_computer/tower.py'), 'utf8');
    const m = src.match(/^LIFT0, LIFT, PANEL_L = ([\d.]+), ([\d.]+), ([\d.]+)$/m);
    const py = m ? m.slice(1).map(Number) : null;
    check(py && WX_GRID && py[0] === WX_GRID.lift0 && py[1] === WX_GRID.lift && py[2] === WX_GRID.panel,
      `版築格網 tower.py ${JSON.stringify(py)} 與 weathering.js WX_GRID ${JSON.stringify(WX_GRID)} 一致`);
    // 只比常數抓不到「改了程式沒重建 glb」或著色器座標公式與幾何錯開（review hc-polish 第 6、9 項：切向加 1e-5 使
    // 南北牆的 s 偏 3.3 cm）。改以 platform.glb 的夯土版塊頂點核對：牆面上的版界高度落在 lift0 + k·lift，
    // 版塊的豎邊在著色器的豎縫上（s 以 weathering.js 的 WX_TANGENT 運算式在 JS 求值；世界座標 = 網格座標 + 根節點平移）
    const { WX_TANGENT } = await import('../src/scenes/human_computer/weathering.js');
    const wgsl = { select: (f, t, c) => (c ? t : f), vec2f: (a, b) => [a, b], dot: (a, b) => a[0] * b[0] + a[1] * b[1],
      normalize: (a) => { const l = Math.hypot(a[0], a[1]); return [a[0] / l, a[1] / l]; } };
    const tangent = new Function('h', 'select', 'vec2f', 'dot', 'normalize', `return ${WX_TANGENT};`);
    const b = fs.readFileSync(path.join(DIR, 'platform.glb'));
    const jj = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString());
    const rootT = (jj.nodes.find((n) => n.name === 'Platform')?.translation) ?? [0, 0, 0];
    const earth = readGlb(path.join(DIR, 'platform.glb')).PlatformEarth;
    let nv = 0, onGrid = 0, nj = 0, onJoint = 0;
    const fr = (x) => Math.abs(x - Math.round(x));
    for (let t = 0; t < earth.I.length; t += 3) {
      const P3 = [0, 1, 2].map((k) => vtx(earth, earth.I[t + k]).map((x, c) => x + rootT[c]));
      const n = cross(sub(P3[1], P3[0]), sub(P3[2], P3[0])), len = Math.hypot(...n);
      // 只看版塊朝外（與背面）的大面（牆面收分 8%，|n.y| ≈ 0.08）：版與版之間 2.5 cm 寬的側面法線沿牆，不是著色器畫豎縫的面
      if (len < 0.2 || Math.abs(n[1] / len) > 0.15) continue;
      const tw = tangent([-n[2] / len, n[0] / len], wgsl.select, wgsl.vec2f, wgsl.dot, wgsl.normalize);
      const li = Math.floor(((P3[0][1] + P3[1][1] + P3[2][1]) / 3 - WX_GRID.lift0) / WX_GRID.lift);
      for (const p of P3) {
        nv++;
        if (fr((p[1] - WX_GRID.lift0) / WX_GRID.lift) < 0.002) onGrid++;
        nj++;
        if (fr((p[0] * tw[0] + p[2] * tw[1]) / WX_GRID.panel + 0.5 * (((li % 2) + 2) % 2)) < 0.002) onJoint++;
      }
    }
    check(nv > 5000 && onGrid / nv > 0.85 && onJoint / nj > 0.8,
      `platform.glb 夯土牆面 ${nv} 個頂點：高度在版界上 ${(100 * onGrid / nv).toFixed(1)}%（需 > 85%）、`
      + `在著色器豎縫上（±6 mm）${(100 * onJoint / nj).toFixed(1)}%（需 > 80%；其餘為牆角；切向偏 1e-5 時約 32%）`);
  }
  const missing = WEATHER ? Object.keys(WEATHER).filter((k) => !found.has(k)) : [];
  check(WEATHER !== null && missing.length === 0, `WEATHER 表的材質都在 glb 內（找不到：${JSON.stringify(missing)}）`);
  // 人物材質（figtex.js PLATFORM_FIG）與建築材質（WEATHER）兩者都改 color／roughness 的 chunk，名稱不可重疊
  // （index.js 只在執行期檢查 platform.glb 實際載入的材質；review r4 第 5 項）
  const { PLATFORM_FIG } = await import('../src/scenes/human_computer/figtex.js');
  const both = WEATHER ? Object.keys(PLATFORM_FIG).filter((k) => WEATHER[k]) : ['?'];
  check(both.length === 0, `PLATFORM_FIG 與 WEATHER 沒有共同的材質名（重疊：${both.join('、') || '無'}）`);
}

console.log('=== 8. 鼓樓朱漆柱的頂點法線：側面水平（不與端面共用頂點平滑）===');
{
  // ClockColumn（extras.py cyl_obj 的柱身與同材質的闌額）：側面三角形（面法線 |n.y| < 0.2）的頂點法線也須水平。
  // 舊版柱身與端面共用頂點又平滑著色，側面頂點法線上下傾斜約 45°（|n.y| 0.6~0.8），柱面光照像鼓起來。
  // 柱子收分 0.24 → 0.21 m／4.15 m，真正的側面法線 |n.y| ≈ 0.007；門檻 0.1
  const file = path.join(DIR, 'clock.glb');
  const b = fs.readFileSync(file);
  const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString());
  const mi = j.materials.findIndex((m) => m.name === 'ClockColumn');
  const names = j.meshes.filter((m) => m.primitives.some((p) => p.material === mi)).map((m) => m.name);
  const clockMeshes = readGlb(file);
  let side = 0, tilted = 0, worst = 0;
  for (const name of names) {
    const m = clockMeshes[name];
    for (let t = 0; t < m.I.length; t += 3) {
      const [a, c, d] = [m.I[t], m.I[t + 1], m.I[t + 2]];
      const n = cross(sub(vtx(m, c), vtx(m, a)), sub(vtx(m, d), vtx(m, a)));
      const len = Math.hypot(...n);
      if (len < 1e-9 || Math.abs(n[1] / len) >= 0.2) continue;
      side++;
      for (const i of [a, c, d]) {
        const ny = Math.abs(m.N[3 * i + 1]);
        worst = Math.max(worst, ny);
        if (ny > 0.1) { tilted++; break; }
      }
    }
  }
  check(mi >= 0 && side > 100 && tilted === 0,
    `clock.glb ClockColumn（網格 ${names.join('、') || '無'}）：${side} 個側面三角形中頂點法線 |n.y| > 0.1 的 ${tilted} 個（需 0；最大 |n.y| ${worst.toFixed(2)}）`);
}

console.log('=== 9. 城樓人物與鼓樓的離線幾何（review hc-polish 第 1、3、4、5、7 項）===');
{
  // glb 的網格名是 mesh 資料名，鼓樓上檐物件叫 ClockRoof（mesh 另有名字）：以節點名取網格
  const byNode = (file) => {
    const b = fs.readFileSync(file);
    const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString());
    const meshes = readGlb(file), out = {};
    for (const n of j.nodes) if (n.mesh !== undefined) out[n.name] = meshes[j.meshes[n.mesh].name];
    return out;
  };
  const tris = (m) => { const T = []; for (let t = 0; t < m.I.length; t += 3) T.push([vtx(m, m.I[t]), vtx(m, m.I[t + 1]), vtx(m, m.I[t + 2])]); return T; };
  // 鉛直射線用的 xz 格子索引：三角形登記在它 xz 外框涵蓋的格子
  const grid = (T, cell = 0.25) => {
    const G = new Map(), key = (i, k) => `${i},${k}`;
    T.forEach((t, n) => {
      const xs = t.map((p) => p[0]), zs = t.map((p) => p[2]);
      for (let i = Math.floor(Math.min(...xs) / cell); i <= Math.floor(Math.max(...xs) / cell); i++)
        for (let k = Math.floor(Math.min(...zs) / cell); k <= Math.floor(Math.max(...zs) / cell); k++) {
          if (!G.has(key(i, k))) G.set(key(i, k), []);
          G.get(key(i, k)).push(n);
        }
    });
    // (x, z) 處由上往下第一個表面的高度（沒有時 null）；below：只找低於此高度的表面
    return (x, z, below = 1e9) => {
      let best = null;
      for (const n of G.get(key(Math.floor(x / cell), Math.floor(z / cell))) ?? []) {
        const t = rayTri([x, below, z], [0, -1, 0], ...T[n]);
        if (t >= 0 && (best === null || below - t > best)) best = below - t;
      }
      return best;
    };
  };

  // 1. 鼓樓：斗栱、撩檐枋、椽、牆、柱（匯出時依材質併成 Clock{Black,Column,Wood,Plaster}Mesh）不可穿出瓦面
  //    （ClockRoofMesh，上檐與腰檐各為一個連通塊）。只看低於該屋面最高點的頂點：上層屋身穿過腰檐的開口往上長，
  //    高過腰檐屋脊線，不算。舊版上層斗栱與撩檐枋穿出上檐 55 cm
  {
    const C = byNode(path.join(DIR, 'clock.glb'));
    const parts = ['ClockBlackMesh', 'ClockColumnMesh', 'ClockWoodMesh', 'ClockPlasterMesh'];
    const R = C.ClockRoofMesh;
    if (!R || parts.some((k) => !C[k])) check(false, `clock.glb 缺少 ClockRoofMesh 或 ${parts.join('、')}`);
    else {
      const comp = components(R), G = new Map();
      for (let t = 0; t < comp.length; t++) { if (!G.has(comp[t])) G.set(comp[t], []); G.get(comp[t]).push(t); }
      const roofs = [...G.values()].filter((ts) => ts.length > 200).map((ts) => ts.map((t) => [0, 1, 2].map((k) => vtx(R, R.I[3 * t + k]))));
      for (const T of roofs) {
        const top = grid(T), ymax = Math.max(...T.flat().map((p) => p[1])), ymin = Math.min(...T.flat().map((p) => p[1]));
        let n = 0, out = 0, worst = 0;
        for (const name of parts) {
          const m = C[name];
          for (let i = 0; i < m.P.length / 3; i++) {
            const p = vtx(m, i);
            if (p[1] >= ymax) continue;
            const y = top(p[0], p[2]);
            if (y === null) continue;
            n++;
            if (p[1] > y + 0.01) { out++; worst = Math.max(worst, p[1] - y); }
          }
        }
        check(roofs.length >= 2 && n > 100 && out === 0, `clock.glb 屋面（簷口 ${ymin.toFixed(2)} m、頂 ${ymax.toFixed(2)} m）下方 ${n} 個構件頂點中穿出瓦面 ${out} 個（需 0；最多 ${(100 * worst).toFixed(1)} cm）`);
      }
    }
  }

  // 門檻：修正後腰帶比值最大 1.37、小布件最遠 4.1 cm；舊版 1.87／2.19、5.8~5.9 cm
  const BELT_RATIO = 1.6, FLOAT_MAX = 0.05;
  // 人物站位（figures.py build_figures；城樓局部座標 x、y、繞 z 轉角）。glb 網格座標 = (x, z, −y)，台頂 y = 28
  const TOP = 28, ex = 0, ey = 22.6;
  const FIGS = {
    emperor: [ex, ey, 0], canopy_bearer: [ex - 0.75, ey - 0.75, -45], guard0: [-2.3, ey - 0.3, 0], guard1: [2.3, ey - 0.3, 0],
    guard2: [-4.6, ey - 3.6, 0.2 * 180 / Math.PI], guard3: [4.6, ey - 3.6, -0.2 * 180 / Math.PI],
    official0: [-1.4, ey - 3.4, 0.15 * 180 / Math.PI], official1: [0.3, ey - 3.9, 0], official2: [1.9, ey - 3.3, -0.2 * 180 / Math.PI],
    signal_officer: [4.3, ey + 0.4, -25], newton: [-5.0, 16.6, 160], von_neumann: [-6.0, 17.4, -128],
  };
  const Pm = byNode(path.join(DIR, 'platform.glb'));
  const FIGMAT = ['PlatformFigSkin', 'PlatformFigures', 'PlatformFigSilk', 'PlatformFigLacquer', 'PlatformBronze'];
  // 人物局部座標（面向 +y、腳底 z = 0）：glb 點 → [x, y, z]
  const local = (name, p) => {
    const [fx, fy, deg] = FIGS[name], a = -deg * Math.PI / 180, dx = p[0] - fx, dy = -p[2] - fy;
    return [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a), p[1] - TOP];
  };
  const near = (name, p, r) => { const q = local(name, p); return Math.hypot(q[0], q[1]) < r; };
  // 點到三角形距離（Ericson, Real-Time Collision Detection 5.1.5）；退化三角形退回到三頂點的最近距離
  const ptTri = (p, a, b, c) => {
    const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap);
    const at = (o, u, f) => Math.hypot(...sub(p, o.map((x, i) => x + f * u[i])));
    let r;
    if (d1 <= 0 && d2 <= 0) return Math.hypot(...ap);
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) return Math.hypot(...bp);
    const vc = d1 * d4 - d3 * d2;
    const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp), vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d6 >= 0 && d5 <= d6) r = Math.hypot(...cp);
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) r = at(a, ab, d1 / (d1 - d3));
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) r = at(a, ac, d2 / (d2 - d6));
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) r = at(b, sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)));
    else { const den = 1 / (va + vb + vc); r = Math.hypot(...sub(p, a.map((x, i) => x + ab[i] * vb * den + ac[i] * vc * den))); }
    return Number.isFinite(r) ? r : Math.min(...[a, b, c].map((q) => Math.hypot(...sub(p, q))));
  };
  // 三角形集合的格子索引：回傳 f(p, rmax) = p 到集合的最近距離（超過 rmax 回傳 rmax）
  const triIndex = (T, cell = 0.05) => {
    const G = new Map(), key = (i, j, k) => `${i},${j},${k}`;
    T.forEach((t, n) => {
      const lo = [0, 1, 2].map((c) => Math.floor(Math.min(t[0][c], t[1][c], t[2][c]) / cell));
      const hi = [0, 1, 2].map((c) => Math.floor(Math.max(t[0][c], t[1][c], t[2][c]) / cell));
      for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) {
        const kk = key(i, j, k);
        if (!G.has(kk)) G.set(kk, []);
        G.get(kk).push(n);
      }
    });
    return (p, rmax) => {
      let best = rmax;
      const r = Math.ceil(rmax / cell), c0 = p.map((x) => Math.floor(x / cell));
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) for (let k = -r; k <= r; k++)
        for (const n of G.get(key(c0[0] + i, c0[1] + j, c0[2] + k)) ?? []) best = Math.min(best, ptTri(p, ...T[n]));
      return best;
    };
  };
  // 人物的各材質連通塊（局部座標，水平 0.55 m 內：相鄰人物至少隔 1 m）；encl = 外框包住人物軸心（上衣、下裳、腰帶）
  const figComps = (name) => {
    const out = [];
    for (const mat of ['FigSkin', 'Figures', 'FigSilk', 'FigLacquer', 'Bronze']) {
      const m = Pm[`Platform${mat}`], comp = components(m), G = new Map();
      for (let t = 0; t < comp.length; t++) {
        const q = [0, 1, 2].map((k) => local(name, vtx(m, m.I[3 * t + k])));
        if (!q.every((p) => Math.hypot(p[0], p[1]) < 0.55 && p[2] > -0.05 && p[2] < 2.4)) continue;
        if (!G.has(comp[t])) G.set(comp[t], []);
        G.get(comp[t]).push(q);
      }
      for (const T of G.values()) {
        const ps = T.flat(), lo = [0, 1, 2].map((c) => Math.min(...ps.map((p) => p[c]))), hi = [0, 1, 2].map((c) => Math.max(...ps.map((p) => p[c])));
        out.push({ mat, T, lo, hi, encl: lo[0] < 0 && hi[0] > 0 && lo[1] < 0 && hi[1] > 0 });
      }
    }
    return out;
  };
  const COMPS = Object.fromEntries(Object.keys(FIGS).map((n) => [n, figComps(n)]));
  const isCloth = (c) => c.mat === 'Figures' || c.mat === 'FigSilk';

  // 4. 每個主要人物在腳底到 1.6 m 間每 4 mm 的水平切片都有三角形（舊版馮·諾伊曼褲管回縮，鞋與褲之間 8 mm 全空）
  {
    const H = 1.6, dz = 0.004, gaps = [];
    for (const name of Object.keys(FIGS)) {
      const cov = new Uint8Array(Math.round(H / dz));
      for (const mn of FIGMAT) {
        const m = Pm[mn];
        for (let t = 0; t < m.I.length; t += 3) {
          const ps = [0, 1, 2].map((k) => vtx(m, m.I[t + k]));
          if (!ps.every((p) => near(name, p, 0.45))) continue;
          const ys = ps.map((p) => p[1] - TOP);
          for (let k = Math.max(0, Math.ceil(Math.min(...ys) / dz)); k <= Math.min(cov.length - 1, Math.floor(Math.max(...ys) / dz)); k++) cov[k] = 1;
        }
      }
      const empty = [...cov.keys()].filter((k) => k > 0 && !cov[k]);
      if (empty.length) gaps.push(`${name} ${(empty[0] * dz).toFixed(3)}~${(empty[empty.length - 1] * dz).toFixed(3)} m（${empty.length} 片）`);
    }
    check(gaps.length === 0, `12 名主要人物 0~1.6 m 的水平切片沒有空帶（${gaps.join('；') || '無'}）`);
  }

  // 3. 華蓋侍從兩手握住傘柄：柄是 FigLacquer 中顏色 (0.25, 0.04, 0.02)、高 > 1.5 m 的連通塊（同色的傘骨是橫的），
  //    以上下兩端環的中心為軸。軸 2.1 cm 半徑外 1.5 cm 內的皮膚頂點沿柄分成上下兩群（兩隻手）。
  //    舊版侍從為兒童體型，握點超出臂長，手離柄最近 4.6 cm
  {
    const L = Pm.PlatformFigLacquer, comp = components(L), G = new Map();
    for (let t = 0; t < comp.length; t++) {
      const i = L.I[3 * t], c = [0, 1, 2].map((k) => L.color[i * L.cn + k]);
      if (Math.abs(c[0] - 0.25) > 0.01 || Math.abs(c[1] - 0.04) > 0.01 || Math.abs(c[2] - 0.02) > 0.01 || !near('canopy_bearer', vtx(L, i), 1.5)) continue;
      if (!G.has(comp[t])) G.set(comp[t], []);
      G.get(comp[t]).push(...[0, 1, 2].map((k) => vtx(L, L.I[3 * t + k])));
    }
    const poles = [...G.values()].filter((ps) => Math.max(...ps.map((p) => p[1])) - Math.min(...ps.map((p) => p[1])) > 1.5);
    let msg = `傘柄 ${poles.length} 支`, ok = poles.length === 1;
    if (ok) {
      const pole = poles[0], ylo = Math.min(...pole.map((p) => p[1])), yhi = Math.max(...pole.map((p) => p[1]));
      const mean = (sel) => { const q = pole.filter(sel); return [0, 1, 2].map((k) => q.reduce((s, p) => s + p[k], 0) / q.length); };
      const a = mean((p) => p[1] < ylo + 0.05), b = mean((p) => p[1] > yhi - 0.05), d = sub(b, a), dl = Math.hypot(...d), u = d.map((x) => x / dl);
      const S = Pm.PlatformFigSkin, ts = [];
      for (let i = 0; i < S.P.length / 3; i++) {
        const p = vtx(S, i);
        if (!near('canopy_bearer', p, 0.9)) continue;
        const w = sub(p, a), t = dot(w, u);
        if (t < 0 || t > dl) continue;
        if (Math.hypot(...sub(w, u.map((x) => x * t))) < 0.021 + 0.015) ts.push(t);
      }
      ts.sort((x, y) => x - y);
      const groups = [];
      for (const t of ts) { if (!groups.length || t - groups[groups.length - 1].at(-1) > 0.06) groups.push([]); groups[groups.length - 1].push(t); }
      const big = groups.filter((g) => g.length >= 5);
      ok = big.length >= 2;
      msg += `（長 ${dl.toFixed(2)} m），柄 1.5 cm 內的皮膚頂點 ${ts.length} 個、沿柄分 ${big.length} 群（${big.map((g) => `${g.length} 點`).join('、')}；需 ≥ 2 群各 ≥ 5 點）`;
    }
    check(ok, `華蓋侍從兩手握住傘柄：${msg}`);
  }

  // 5a. 皇帝佩劍的劍柄（腰以上的青銅：鐔、劍首）不穿過寬袖（FigSilk）：線段（三角形的邊）與三角形相交（舊版劍首戳出左袖正面）
  // 5b. 文官雙手執笏、左右對稱：袖子（0.6~1.4 m）左右最外緣差 < 4 cm（舊版 official1 右袖模擬出一角尖刺，差 5.8 cm）
  {
    const segTri = (p, q, t) => { const d = sub(q, p), s = rayTri(p, d, ...t); return s > 0 && s < 1; };
    const pick = (mn, name, r, zlo, zhi) => tris(Pm[mn]).filter((t) => t.every((p) => near(name, p, r) && p[1] - TOP > zlo && p[1] - TOP < zhi));
    // 寬袖 = 不包住軸心的 FigSilk 連通塊；衣身 = 包住軸心的（上衣、下裳）：劍首也不可插進胸前的衣身
    const hilt = pick('PlatformBronze', 'emperor', 0.6, 0.7, 1.6);
    const toGlb = (q) => [q[0] + FIGS.emperor[0], q[2] + TOP, -(q[1] + FIGS.emperor[1])];   // 皇帝不轉：局部 → glb
    const silkC = COMPS.emperor.filter((c) => c.mat === 'FigSilk');
    const sleeves = silkC.filter((c) => !c.encl).flatMap((c) => c.T.map((t) => t.map(toGlb)));
    const robeT = silkC.filter((c) => c.encl).flatMap((c) => c.T.map((t) => t.map(toGlb)));
    const count = (S) => {
      let n = 0;
      for (const A of hilt) for (const B of S) for (const [X, Y] of [[A, B], [B, A]]) for (let e = 0; e < 3; e++) if (segTri(X[e], X[(e + 1) % 3], Y)) n++;
      return n;
    };
    const hits = count(sleeves), robeHits = count(robeT);
    check(hilt.length > 10 && sleeves.length > 1000 && hits === 0 && robeHits === 0,
      `皇帝劍柄（${hilt.length} 個青銅三角形）與寬袖（${sleeves.length} 個）相交 ${hits} 處、與衣身（${robeT.length} 個）相交 ${robeHits} 處（都需 0）`);
    const asym = [];
    for (const name of ['official0', 'official1', 'official2', 'emperor']) {
      let mx = -1, mn = 1;
      for (const m of ['PlatformFigures', 'PlatformFigSilk'].map((k) => Pm[k])) for (let i = 0; i < m.P.length / 3; i++) {
        const p = vtx(m, i);
        if (!near(name, p, 0.6)) continue;
        const q = local(name, p);
        if (q[2] < 0.6 || q[2] > 1.4) continue;
        mx = Math.max(mx, q[0]); mn = Math.min(mn, q[0]);
      }
      asym.push([name, mx + mn]);
    }
    check(asym.every(([, d]) => Math.abs(d) < 0.04), `雙手居中的人物袖子左右最外緣差：${asym.map(([n, d]) => `${n} ${(100 * d).toFixed(1)} cm`).join('、')}（需 < 4 cm）`);
  }

  // r3-1. 皇帝佩劍貼在腰際：護手（腰高附近的青銅塊）到衣身（包住軸心的上衣、下裳、大帶；寬袖不算）最近 ≤ 4 cm。
  //       上一輪為避開寬袖把護手外推到 x = −0.36，整把劍懸空，護手離衣身 14.7 cm
  {
    const C = COMPS.emperor, robe = triIndex(C.filter((c) => isCloth(c) && c.encl).flatMap((c) => c.T));
    const guard = C.filter((c) => c.mat === 'Bronze' && c.hi[2] < 1.4).sort((a, b) => Math.abs(a.lo[2] - 0.95) - Math.abs(b.lo[2] - 0.95))[0];
    let d = 0.3;
    for (const p of guard?.T.flat() ?? []) d = Math.min(d, robe(p, 0.3));
    check(guard && d <= 0.04, `皇帝佩劍護手（z ${guard?.lo[2].toFixed(2)} m）到衣身最近 ${(100 * d).toFixed(1)} cm（需 ≤ 4 cm）`);
  }

  // r3-2a. 腰帶貼著軀幹：包住軸心、高 < 0.1 m、在 0.75~1.25 m 的布帶，最大半徑 / 中位半徑 ≤ BELT_RATIO。
  //        上一輪華蓋侍從的腰帶把垂在腹前的前臂一起圍進去，前凸 14 cm（比值 1.87）
  // r3-2b. 頸部到腰的小布件（領緣、腰帶、綬、蔽膝；< 800 三角形、0.5~1.62 m）每個頂點離人物其他網格 ≤ FLOAT_MAX。
  //        上一輪華蓋侍從與三名文官的領緣頸後一段碰不到上衣、停在原始座標，懸空 5.8 cm
  {
    const ratios = [], floats = [];
    for (const [name, C] of Object.entries(COMPS)) {
      for (const c of C.filter((c) => isCloth(c) && c.encl && c.hi[2] - c.lo[2] < 0.1 && c.lo[2] > 0.75 && c.hi[2] < 1.25)) {
        const r = c.T.flat().map((p) => Math.hypot(p[0], p[1])).sort((a, b) => a - b);
        ratios.push([name, r.at(-1) / r[r.length >> 1]]);
      }
      for (const c0 of C.filter((c) => isCloth(c) && c.T.length < 800 && c.lo[2] > 0.5 && c.hi[2] < 1.62)) {
        const nn = triIndex(C.filter((c) => c !== c0).flatMap((c) => c.T));
        let w = 0;
        for (const p of c0.T.flat()) w = Math.max(w, nn(p, 0.12));
        floats.push([name, `${c0.lo[2].toFixed(2)}~${c0.hi[2].toFixed(2)} m`, w]);
      }
    }
    const badR = ratios.filter(([, r]) => r > BELT_RATIO), badF = floats.filter(([, , w]) => w > FLOAT_MAX);
    check(ratios.length >= 10 && badR.length === 0,
      `${ratios.length} 條腰帶最大／中位半徑 ≤ ${BELT_RATIO}（最大 ${Math.max(...ratios.map(([, r]) => r)).toFixed(2)}${badR.length ? '；超過：' + badR.map(([n, r]) => `${n} ${r.toFixed(2)}`).join('、') : ''}）`);
    check(floats.length >= 20 && badF.length === 0,
      `${floats.length} 個頸到腰的小布件離其他網格最遠 ${(100 * Math.max(...floats.map(([, , w]) => w))).toFixed(1)} cm（需 ≤ ${100 * FLOAT_MAX} cm${badF.length ? '；超過：' + badF.map(([n, z, w]) => `${n} ${z} ${(100 * w).toFixed(1)} cm`).join('、') : ''}）`);
  }

  // r3-3. 窄袖人物的手腕接著袖口：兩手（FigSkin 第二、三大的連通塊）到衣面（下裳、腰帶等腰以下包住軸心的除外：
  //       垂在身側的手本來就挨著下裳）最近 ≤ 2 cm。水平切片抓不到：手腕與軀幹同高。上一輪衛士與信號官袖口回縮，斷 2.3~2.5 cm；
  //       修正後 1.1~1.5 cm 是袖口離手腕的徑向餘隙（窄袖推離人體 min_d 1.4 cm），不是袖口回縮
  {
    const res = [];
    for (const name of ['guard0', 'guard1', 'guard2', 'guard3', 'signal_officer', 'canopy_bearer', 'newton', 'von_neumann']) {
      const C = COMPS[name], skins = C.filter((c) => c.mat === 'FigSkin').sort((a, b) => b.T.length - a.T.length);
      const nn = triIndex(C.filter((c) => isCloth(c) && !(c.encl && c.hi[2] < 1.15)).flatMap((c) => c.T));
      for (const h of skins.slice(1, 3)) {
        let d = 0.1;
        for (const p of h.T.flat()) d = Math.min(d, nn(p, 0.1));
        res.push([name, h.hi[2], d]);
      }
    }
    const bad = res.filter(([, , d]) => d > 0.02);
    check(res.length === 16 && bad.length === 0,
      `8 名窄袖人物 16 隻手到袖口最近 ≤ 2 cm（最大 ${(100 * Math.max(...res.map(([, , d]) => d))).toFixed(2)} cm${bad.length ? '；超過：' + bad.map(([n, z, d]) => `${n}（手高 ${z.toFixed(2)} m）${(100 * d).toFixed(2)} cm`).join('、') : ''}）`);
  }

  // 7. 旗桿底著地：PlatformWood 中高 > 5 m、粗 < 15 cm 的直立連通塊（16 名旗手的大旗），桿底到下方台面 ≤ 1 cm
  //    （舊版旗手的大旗桿底在台面上 5 cm）
  {
    const W = Pm.PlatformWood, comp = components(W), C = new Map();
    for (let t = 0; t < comp.length; t++) { if (!C.has(comp[t])) C.set(comp[t], []); C.get(comp[t]).push(t); }
    const floorT = ['PlatformPaving', 'PlatformStone', 'PlatformEarth', 'PlatformBrick', 'PlatformPlaster'].flatMap((k) => (Pm[k] ? tris(Pm[k]) : []));
    const floor = grid(floorT, 1.0);
    let n = 0;
    const bad = [];
    for (const ts of C.values()) {
      const ps = ts.flatMap((t) => [0, 1, 2].map((k) => vtx(W, W.I[3 * t + k])));
      const lo = [0, 1, 2].map((k) => Math.min(...ps.map((p) => p[k]))), hi = [0, 1, 2].map((k) => Math.max(...ps.map((p) => p[k])));
      if (hi[1] - lo[1] < 5 || hi[0] - lo[0] > 0.15 || hi[2] - lo[2] > 0.15) continue;
      n++;
      const base = ps.filter((p) => p[1] < lo[1] + 0.01), cx = base.reduce((s, p) => s + p[0], 0) / base.length, cz = base.reduce((s, p) => s + p[2], 0) / base.length;
      const f = floor(cx, cz, lo[1] + 0.5);
      if (f === null || Math.abs(lo[1] - f) > 0.01) bad.push(`(${cx.toFixed(1)}, ${cz.toFixed(1)}) ${f === null ? '下方沒有台面' : `離台面 ${(100 * (lo[1] - f)).toFixed(1)} cm`}`);
    }
    check(n >= 16 && bad.length === 0, `${n} 支大旗旗桿的桿底著地（不著地：${bad.slice(0, 4).join('；') || '無'}${bad.length > 4 ? ` 等 ${bad.length} 支` : ''}）`);
  }
}

console.log('=== 10. 南面大階梯的踏面沒有貫通孔（review hc-polish-r3 第 4 項）===');
{
  // 沿階梯每 2 mm 一條東西向的線（城樓局部 y −54.32 ~ −4.5，x ±4.95：兩端與垂帶之間的 6 mm 是設計的縫，不在內；
  // 第一階鼻緣下與階前月台的石縫底下是地形（不在 platform.glb），落差 ≤ 0.25 m，不在內），
  // 取線上朝上的面（建築材質）組成頂面輪廓：沒有面、或比整條線的中位高度低 0.3 m 以上（超過一階 0.245 m）的一段即為孔
  //（貼地射線會掉下去；鼻緣下 4 mm 帶落到下一階的踏面不算）。
  // 舊版中途平台前緣 4 mm 帶上有 3 道石縫直通地面
  const P = readGlb(path.join(DIR, 'platform.glb'));
  const T = [];
  for (const [name, m] of Object.entries(P)) {
    if (/Fig|Bronze|Banner/.test(name)) continue;
    for (let t = 0; t < m.I.length; t += 3) {
      const q = [0, 1, 2].map((k) => vtx(m, m.I[t + k]));
      const n = cross(sub(q[1], q[0]), sub(q[2], q[0])), len = Math.hypot(...n);
      if (len < 1e-12 || n[1] / len < 0.7) continue;
      if (Math.max(...q.map((p) => p[0])) < -4.95 || Math.min(...q.map((p) => p[0])) > 4.95) continue;
      if (Math.max(...q.map((p) => p[2])) < 4.5 || Math.min(...q.map((p) => p[2])) > 54.32) continue;
      T.push(q);
    }
  }
  const BIN = 0.01, bins = new Map();
  T.forEach((q, i) => {
    const zs = q.map((p) => p[2]);
    for (let b = Math.floor(Math.min(...zs) / BIN); b <= Math.floor(Math.max(...zs) / BIN); b++) {
      if (!bins.has(b)) bins.set(b, []);
      bins.get(b).push(i);
    }
  });
  const holes = [];
  let lines = 0;
  for (let zc = 4.5 + 0.001; zc < 54.32; zc += 0.002) {
    lines++;
    const segs = [];   // [x0, x1, h]
    for (const i of bins.get(Math.floor(zc / BIN)) ?? []) {
      const q = T[i], pts = [];
      for (let e = 0; e < 3; e++) {
        const a = q[e], b = q[(e + 1) % 3];
        if ((a[2] - zc) * (b[2] - zc) > 0 || a[2] === b[2]) continue;
        const t = (zc - a[2]) / (b[2] - a[2]);
        pts.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
      if (pts.length < 2) continue;
      const xs = pts.map((p) => p[0]);
      segs.push([Math.min(...xs), Math.max(...xs), Math.max(...pts.map((p) => p[1]))]);
    }
    const cuts = [...new Set([-4.95, 4.95, ...segs.flatMap((g) => [g[0], g[1]]).filter((x) => x > -4.95 && x < 4.95)])].sort((a, b) => a - b);
    const prof = [];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const xm = (cuts[k] + cuts[k + 1]) / 2;
      let h = -Infinity;
      for (const g of segs) if (g[0] <= xm && xm <= g[1]) h = Math.max(h, g[2]);
      prof.push([cuts[k], cuts[k + 1], h]);
    }
    const hs = prof.filter((p) => p[2] > -Infinity).flatMap((p) => Array(Math.max(1, Math.round((p[1] - p[0]) * 100))).fill(p[2])).sort((a, b) => a - b);
    const med = hs.length ? hs[hs.length >> 1] : -Infinity;
    for (const [x0, x1, h] of prof) {
      if (x1 - x0 > 5e-4 && h < med - 0.3) holes.push(`局部 y ${(-zc).toFixed(3)}、x ${x0.toFixed(3)}~${x1.toFixed(3)}（${h === -Infinity ? '下方無面' : `低 ${(med - h).toFixed(2)} m`}）`);
    }
  }
  check(T.length > 1000 && holes.length === 0,
    `${lines} 條線（${T.length} 個朝上的面）：貫通孔 ${holes.length} 段${holes.length ? '：' + [...new Set(holes.map((h) => h.split('、')[0]))].join(' ') + '；例 ' + holes.slice(0, 2).join('；') : ''}`);
}

console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
