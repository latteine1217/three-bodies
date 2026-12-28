// 人列計算機人物幾何的離線回歸測試（不需 dev server）：直接解析 soldier.glb 與 platform.glb。
//   1. 法線朝外（review r3 第 2 項）：每個網格依位置焊接成連通塊，自每個面的中心沿面法線（繞序決定）射出射線，
//      數同一連通塊被穿過的次數：奇數 = 面朝內（射線從內部穿出）。另核對頂點法線與面法線同向。要求每個網格 ≥ 95%。
//   2. 近景士兵 SoldierBody_H 有唇（_part 10）的頂點（第 10 項）。
//   3. SoldierBody_H 的腰帶在每個方位都包住甲裙與胸甲（第 4 項）。
//   4. LOD0 的腿與鞋都在 H 的腿與鞋之內（第 3 項：LOD0 代 H 投影，外凸處會把陰影投到 H 的鞋面上）。
//   5. build.py soldier_material() 的色帶：每個部位編號查到自己的顏色與粗糙度（第 7 項；用 Blender 執行）。
//   6. 人物照片材質（hc-tex-figs）：figtex.js 每層的顏色、法線、粗糙度貼圖都在；城樓人物材質、士兵與騎兵的每個部位都有對應。
//      另核對（review r4）：FigLacquer 只有青銅甲釘是金屬（文官的笏不是）；figPlatformPatch 找不到 shader 錨點時丟錯；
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
      const body = src.split(`vec3 ${fn}(`)[1]?.split('\n}\n')[0] ?? '';
      return new Set([...body.matchAll(/part == (\d+)/g)].map((m) => +m[1]).concat(/part != 8/.test(body) ? [...Array(13).keys()].filter((k) => k !== 8) : []));
    };
    const soldierParts = new Set(Object.entries(soldier).filter(([n]) => /^Soldier(Body|Arm[WB])_(H|L0)$/.test(n)).flatMap(([, m]) => m.part ?? []));
    const sCover = branchParts('army.js', 'soldierTex');
    const sMiss = [...soldierParts].filter((k) => ![3, 4, 5, 6, 9, 11].includes(k) && !sCover.has(k)).sort((x, y) => x - y);
    check(soldierParts.size >= 12 && sMiss.length === 0, `士兵網格的部位 ${[...soldierParts].sort((x, y) => x - y).join(',')}：沒有照片材質者 ${sMiss.join(',') || '無'}（木杆 3、旗面 4、5、頭髮 6、眼 9、11 除外）`);
    const cav = readGlb(path.join(DIR, 'cavalry.glb'));
    const cavParts = new Set(Object.values(cav).flatMap((m) => m.part ?? []));
    const cCover = branchParts('cavalry.js', 'cavTex');
    const cMiss = [...cavParts].filter((k) => k !== 8 && !cCover.has(k)).sort((x, y) => x - y);
    check(cavParts.size >= 12 && cMiss.length === 0, `騎兵網格的部位 ${[...cavParts].sort((x, y) => x - y).join(',')}：沒有照片材質者 ${cMiss.join(',') || '無'}（矛桿 8 除外）`);

    // 6d. FigLacquer 的金屬度（figtex.js LACQUER_METAL，GLSL 運算式在 JS 求值）：platform.glb 每種頂點色中，只有青銅甲釘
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
    // 6e. figPlatformPatch 的每個 shader 錨點都要命中：少了任一個要丟錯，不可靜默失效（review r4 第 5 項）
    const VS = '#include <common>\n#include <begin_vertex>\n';
    const FS = ['//__MAT_DECL__', '#include <color_fragment>', '#include <roughnessmap_fragment>', '#include <metalnessmap_fragment>', '#include <normal_fragment_maps>'];
    const apply = (vs, fs) => {
      const sh = { uniforms: {}, vertexShader: vs, fragmentShader: fs.join('\n') };
      try { fig.figPlatformPatch({ name: 'FigLacquer', vertexColors: true }, null)(sh); return sh; } catch (e) { return e; }
    };
    const okAll = apply(VS, FS);
    const silent = [['#include <common>', apply('#include <begin_vertex>\n', FS)], ['#include <begin_vertex>', apply('#include <common>\n', FS)],
      ...FS.map((t) => [t, apply(VS, FS.filter((x) => x !== t))])].filter(([, r]) => !(r instanceof Error)).map(([t]) => t);
    check(!(okAll instanceof Error) && okAll.fragmentShader.includes('figBump') && silent.length === 0,
      `figPlatformPatch 錨點：全部存在時套用成功 ${!(okAll instanceof Error)}；缺少時沒有丟錯的錨點 ${silent.join('、') || '無'}`);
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

console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
