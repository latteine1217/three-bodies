// 人列計算機遠景 DDA 的逐像素步數統計與 GPU 時間拆分（S4a 量測；結論見專案紀錄）。
// 用法：node scripts/dda_stats.mjs [--views f120,f720,...,ranks] [--rounds 5] [--frames 10] [--out report.json] [--no-time]
// 需要 dev server（HC_URL，預設 http://localhost:5173）與本機 Chrome；GPU 上不能有其他工作，先取得鎖 /private/tmp/three-bodies-gpu.lock。
//
// 場景原始碼不必配合：攔截 WebGPU 的 createRenderPipeline，取出遠景材質實際使用的 WGSL，以文字替換做出變體，
// 量測時在 setPipeline 換上，因此正式畫面與錄影不受影響。替換的錨點找不到（army_wgsl.js 改過）就直接中止。
// - 統計變體：在真正的主場景 pass（4× MSAA、同一個 rasterization）裡，把每個像素的計數寫進 storage buffer。
// - 計時變體：關掉或重複某一部分、或直接從事先記錄的狀態開始走（oracle：假設 tile 前綴完全免費得知時的收益上限）。
//   oracle 的起始狀態是原迴圈逐步累加出來的 f32，不是重算，所以畫面應與原版相同（same 欄是與原版不同的像素數）。
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values: opt } = parseArgs({
  allowNegative: true,
  options: {
    views: { type: 'string', default: 'f120,f720,f1650,f2760,f3000,ranks' }, rounds: { type: 'string', default: '5' },
    frames: { type: 'string', default: '10' }, out: { type: 'string' }, time: { type: 'boolean', default: true }, maps: { type: 'string' },
  },
});
const W = 1920, H = 1080, BASE = (process.env.HC_URL ?? 'http://localhost:5173').replace(/\/$/, '');

// ---------------------------------------------------------------- 頁面端
function install() {
  const P = window.__D = { hold: false, layouts: new WeakMap(), modules: new WeakMap(), far: null, farPipes: new Set(), use: null };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => raf((t) => { if (!P.hold) cb(t); });   // hold 之後頁面自己的迴圈就停了
  const D = GPUDevice.prototype, wrap = (o, n, f) => { const g = o[n]; o[n] = function (...a) { return f.call(this, g, a); }; };
  wrap(D, 'createShaderModule', function (g, a) { const m = g.apply(this, a); if (/fn farSurface/.test(a[0].code) && /@fragment/.test(a[0].code)) P.modules.set(m, a[0].code); return m; });
  wrap(D, 'createPipelineLayout', function (g, a) { const l = g.apply(this, a); P.layouts.set(l, [...a[0].bindGroupLayouts]); return l; });
  wrap(D, 'createTexture', function (g, [d]) { return g.call(this, d.format === 'depth32float' ? { ...d, usage: d.usage | GPUTextureUsage.COPY_SRC } : d); });
  // three 每次建 pipeline 都就地改寫同一個 descriptor：要連同巢狀物件複製下來（GPU 物件保留參照）
  const copy = (v) => (Array.isArray(v) ? v.map(copy) : v && typeof v === 'object' && !/^GPU(ShaderModule|PipelineLayout)$/.test(v.constructor?.name) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) : v);
  const note = (p, d) => { const code = d.fragment && P.modules.get(d.fragment.module); if (code && !P.sealed && d.multisample?.count === 4) { P.far = { code, desc: copy(d), groups: P.layouts.get(d.layout) }; P.farPipes.add(p); } return p; };
  wrap(D, 'createRenderPipeline', function (g, a) { return note(g.apply(this, a), a[0]); });
  wrap(D, 'createRenderPipelineAsync', async function (g, a) { return note(await g.apply(this, a), a[0]); });
  wrap(GPURenderPassEncoder.prototype, 'setPipeline', function (g, [p]) {
    if (!P.use || !P.farPipes.has(p)) return g.call(this, p);
    P.hits++;
    g.call(this, P.use.pipeline);
    if (P.use.group) this.setBindGroup(P.far.groups.length, P.use.group);
  });
}

// 在頁面內建立變體、統計與計時的工具
function kit({ W, H }) {
  const P = window.__D, T = window.trisolaris, dbg = T.debug, dev = dbg.renderer.backend.device, N = W * H, G = P.far.groups.length;
  const SB = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  const buf = (words) => dev.createBuffer({ size: words * 4, usage: SB });
  const sub = (s, from, to) => { const n = s.split(from).length - 1; if (n !== 1) throw new Error(`錨點出現 ${n} 次：${from.slice(0, 80)}`); return s.replace(from, () => to); };
  const all = (s, from, to, want) => { const n = s.split(from).length - 1; if (n !== want) throw new Error(`錨點出現 ${n} 次（應為 ${want}）：${from}`); return s.split(from).join(to); };
  const re = (s, from, to) => { if (!from.test(s)) throw new Error(`錨點不存在：${from}`); return s.replace(from, to); };
  const withPixel = (s, decl) => `${sub(sub(s, 'fn main( ', 'fn main( @builtin( position ) gFrag : vec4<f32>,\n\t'), 'nodeVar0 = farSurface(', `gPx = u32(gFrag.y) * ${W}u + u32(gFrag.x);\n\tnodeVar0 = farSurface(`)}\nvar<private> gPx: u32 = 0u;\n${decl}`;

  const CALL = 'if (!inWin && occupied(c)) { shadeCell(c, ro, rd, tPrev, min(tExit, tGround), &T, &A, &N, &R, &AO, &SH, &tDepth); nOcc++; }';
  const AFTER = '  // 地面：近景窗口內交給地面網格', NOCC = '  var nOcc = 0;\n';
  const noFlagMain = (s) => re(s, /let flagsOn = [^;]*;/, 'let flagsOn = false;');
  const noFlagShadow = (s) => re(s, /let flagsUp = [^;]*;/, 'let flagsUp = false;');

  // 統計欄位（每像素 32 個 u32；*F 是 f32）
  const F = ['frags', 'outcome', 'end', 'tStartF', 'prefixEmpty', 'empty', 'occ', 'steps', 'early', 'stepsBefore', 'shadeBefore', 'tOccF', 'tHitCellF', 'flagCoarse', 'flagFine', 'pattern',
    'shCalls', 'shSteps', 'shOcc', 'shPattern', 'shBody', 'shFlag', 'shTop', 'shCap', 'tEndF', 'tHitF', 'inWin', 'pure', 'geo', 'prims', 'startCell', 'inside'];
  const I = Object.fromEntries(F.map((k, i) => [k, i])), gs = (k) => `gS[${I[k]}]`;
  const statsCode = (s) => {
    s = re(s, /let p = ro \+ rd \* \(tN \+ 1e-3\);/, `${gs('outcome')} = 2u; ${gs('inside')} = select(0u, 1u, tN <= 0.0);\n  let p = ro + rd * (tN + 1e-3);`);
    s = sub(s, NOCC, `${NOCC}  ${gs('outcome')} = 3u; ${gs('tStartF')} = bitcast<u32>(tPrev); ${gs('startCell')} = u32(c.x) | (u32(c.y) << 16u); gLim = limB[gPx];\n  var seen = false; var hit = false; var cap = false;\n`);
    s = sub(s, CALL, `
    if (!cap && (tExit > gLim || tGround <= tExit || tExit >= tF)) {
      cap = true; let o = gPx * 8u;
      stateB[o] = u32(c.x) | (u32(c.y) << 16u); stateB[o + 1u] = bitcast<u32>(tMax.x); stateB[o + 2u] = bitcast<u32>(tMax.y); stateB[o + 3u] = bitcast<u32>(tPrev);
      stateB[o + 4u] = u32(nOcc); stateB[o + 5u] = u32(it);
    }
    ${gs('steps')}++;
    if (inWin) { ${gs('inWin')}++; }
    if (!inWin && occupied(c)) {
      if (!seen) { seen = true; ${gs('tOccF')} = bitcast<u32>(tPrev); }
      let Tb = T; let pb = gS[${I.prims}];
      shadeCell(c, ro, rd, tPrev, min(tExit, tGround), &T, &A, &N, &R, &AO, &SH, &tDepth); nOcc++;
      if (!hit) { if (gS[${I.prims}] != pb) { hit = true; ${gs('tHitCellF')} = bitcast<u32>(tPrev); } else { ${gs('shadeBefore')}++; } }
    } else { ${gs('empty')}++; if (!seen) { ${gs('prefixEmpty')}++; } }
    if (!hit) { ${gs('stepsBefore')}++; }`);
    s = sub(s, AFTER, `  ${gs('occ')} = u32(nOcc); ${gs('tEndF')} = bitcast<u32>(tPrev);
  if (!seen) { ${gs('tOccF')} = bitcast<u32>(tPrev); } if (!hit) { ${gs('tHitCellF')} = bitcast<u32>(tPrev); }
  ${gs('end')} = select(select(select(5u, 4u, nOcc >= 160), select(3u, 2u, T < 0.02), !capped), select(1u, 6u, groundInWin), ground);
${AFTER}`);
    s = sub(s, '  if (!body && !head && !fv && !fg) { return; }', `  if (!body && !head && !fv && !fg) { ${gs('early')}++; return; }\n  if (m >= 0.999) { ${gs('pure')}++; } else if (m <= 0.001) { ${gs('geo')}++; }`);
    s = re(s, /if \(fg\) \{/, `if (fg) { ${gs('flagCoarse')}++;`);
    s = sub(s, 'if ((fv || fg) && L.kind != 2) { cellPattern(c, &L); }', `if (fg) { ${gs('flagFine')}++; } if ((fv || fg) && L.kind != 2) { ${gs('pattern')}++; cellPattern(c, &L); }`);
    s = sub(s, '  if (p.a <= 0.003) { return; }\n  let w = *T * p.a;', `  if (p.a <= 0.003) { return; }\n  ${gs('prims')}++;\n  let w = *T * p.a;`);
    s = sub(s, '  for (var it = 0; it < 12; it++) {', `  ${gs('shCalls')}++;\n  for (var it = 0; it < 12; it++) { ${gs('shSteps')}++;`);
    s = sub(s, 'if ((bodyHead || flags) && occupied(c)) {', `if ((bodyHead || flags) && occupied(c)) { ${gs('shOcc')}++;`);
    s = sub(s, '< 1.45 * sc) { return 0.0; }', `< 1.45 * sc) { ${gs('shBody')}++; return 0.0; }`);
    s = sub(s, '< 0.115 * sc) { return 0.0; }', `< 0.115 * sc) { ${gs('shBody')}++; return 0.0; }`);
    s = re(s, /cellPattern\(c, &L\);(\s*for \(var s = 0; s < 2; s\+\+\))/, `${gs('shPattern')}++; cellPattern(c, &L);$1`);
    s = sub(s, 'P.y > F.y && P.y < F.z) { return 0.0; }', `P.y > F.y && P.y < F.z) { ${gs('shFlag')}++; return 0.0; }`);
    s = sub(s, 'if (yOut > yCap) { return 1.0; }', `if (yOut > yCap) { ${gs('shTop')}++; return 1.0; }`);
    s = sub(s, '  let q = p + rd * tIn;\n', `  ${gs('shCap')}++;\n  let q = p + rd * tIn;\n`);
    s = sub(s, 'if (!armyTrace(cam, rd, &alb, &n, &rough, &shadow, &ao, &P)) { discard; return vec3f(0.0); }',
      `${gs('outcome')} = 1u;\n  let got = armyTrace(cam, rd, &alb, &n, &rough, &shadow, &ao, &P);\n  if (got) { ${gs('outcome')} = 4u; ${gs('tHitF')} = bitcast<u32>(distance(cam, P)); }\n  statFlush();\n  if (!got) { discard; return vec3f(0.0); }`);
    return withPixel(s, `var<private> gS: array<u32, 32>; var<private> gLim: f32 = -1.0;
@group(${G}) @binding(0) var<storage, read_write> statA: array<atomic<u32>>;
@group(${G}) @binding(1) var<storage, read_write> statB: array<u32>;
@group(${G}) @binding(2) var<storage, read> limB: array<f32>;
@group(${G}) @binding(3) var<storage, read_write> stateB: array<u32>;
// 有 storage 寫入時 Metal 會逐 sample 執行（每像素 4 次、輸入都取像素中心；正式 pipeline 沒有寫入，只執行一次）：只留第一次
fn statFlush() {
  let o = gPx * 16u;
  if (atomicAdd(&statA[o], 1u) != 0u) { return; }
  for (var k = 1u; k < 16u; k++) { atomicStore(&statA[o + k], gS[k]); }
  for (var k = 0u; k < 16u; k++) { statB[o + k] = gS[16u + k]; }
}
`);
  };

  // 計時變體：group G 唯讀（0 起始狀態、1 每像素的浮點參數）
  const RO = `@group(${G}) @binding(0) var<storage, read> stateB: array<u32>;\n@group(${G}) @binding(1) var<storage, read> limB: array<f32>;\n`;
  const Z = 'select(0.0, 1.0, render.uLod > 5.0)';   // 執行時恆為 0，編譯器不知道
  const fromState = (s) => withPixel(sub(s, NOCC, `${NOCC}  { let o = gPx * 8u; let w = stateB[o]; c = vec2i(i32(w & 0xffffu), i32(w >> 16u)); tMax = vec2f(bitcast<f32>(stateB[o + 1u]), bitcast<f32>(stateB[o + 2u])); tPrev = bitcast<f32>(stateB[o + 3u]); nOcc = i32(stateB[o + 4u]); }\n`), RO);
  const noShadow = (s) => all(s, '= sunShadow(', '= noShadowAt(', 2) + '\nfn noShadowAt(p: vec3f) -> f32 { return 1.0; }\n';
  const CODE = {
    box: (s) => sub(s, '  volPrep(rd);\n', '  if (tPrev + tMax.x + tMax.y > render.uLod * 1e9) { return false; }\n  volPrep(rd);\n'),
    // 走同樣多步、只查佔用：步數取自統計（limB）
    walk: (s) => withPixel(sub(sub(s, CALL, 'if (!inWin && occupied(c)) { nOcc++; }\n    if (f32(it) + 1.0 >= limB[gPx]) { break; }'), AFTER, `  if (tPrev + f32(nOcc) > render.uLod * 1e9) { return false; }\n${AFTER}`), RO),
    trace: (s) => sub(s, AFTER, `  if (A.x + A.y + A.z + N.x + N.y + N.z + R + AO + SH.x + SH.y + tDepth + T > render.uLod * 1e9) { return false; }\n${AFTER}`),
    noShadow, noFlagMain, noFlagShadow,
    noFlags: (s) => noFlagShadow(noFlagMain(s)),
    noGround: (s) => sub(s, 'groundSurf(gP.xz, gdx, gdy, &ga, &gn, &gr);', 'ga = vec3f(0.2); gr = 0.9;'),
    dupShadow: (s) => all(s, '= sunShadow(', '= sunShadowTwice(', 2) + `\nfn sunShadowTwice(p: vec3f) -> f32 { let z = ${Z}; return sunShadow(p) + z * sunShadow(p + z); }\n`,
    dupPattern: (s) => sub(s, '{ cellPattern(c, &L); }\n', `{ cellPattern(c, &L); let z = ${Z}; var L2 = L; cellPattern(c + vec2i(i32(z)), &L2); L.fl += z * L2.fl; L.c0 += z * L2.c0; L.c1 += z * L2.c1; }\n`),
    state: fromState,
    // 已畫好的不透明物比視線起點近就不走、走到它後面就停（limB = 該距離）
    occl: (s) => withPixel(sub(sub(s, NOCC, `${NOCC}  let tOpq = limB[gPx]; if (tOpq < tPrev) { return false; }\n`), CALL, `if (tPrev > tOpq) { return false; }\n    ${CALL}`), RO),
  };
  // 對照用的迴圈改寫（格序、終止條件與累加順序都不變；實測全陣鏡頭慢 5~9 ms）：
  // phased：先走到下一個通過剔除的格子，再做 shadeCell，讓同一個 SIMD 群組的貴工作對齊
  const phased = (s) => {
    const cull = /  let yLo = min[\s\S]*?(?=  if \(!body && !head && !fv && !fg\) \{ return; \})/.exec(s)?.[0], loop = /  for \(var it = 0; it < 6000; it\+\+\) \{[\s\S]*?\n  \}\n/.exec(s)?.[0];
    if (!cull || !loop) throw new Error('phased 的錨點不存在');
    return sub(s, loop, `  var it = 0; var live = true;
  while (live) {
    var todo = false; var tExit = 0.0; var inWin = false;
    for (; it < 6000; it++) {
      tExit = min(min(tMax.x, tMax.y), tF);
      inWin = render.uWin.w > 0 && inRect(c, win);
      if (!inWin && occupied(c)) { nOcc++; if (cellTouched(c, ro, rd, tPrev, min(tExit, tGround))) { todo = true; break; } }
      if (tGround <= tExit) { ground = true; groundInWin = inWin; capped = false; live = false; break; }
      if (tExit >= tF) { capped = false; live = false; break; }
      if (nOcc >= 160) { live = false; break; }
      tPrev = tExit;
      if (tMax.x < tMax.y) { tMax.x += tDelta.x; c.x += stp.x; } else { tMax.y += tDelta.y; c.y += stp.y; }
    }
    if (!todo) { break; }
    shadeCell(c, ro, rd, tPrev, min(tExit, tGround), &T, &A, &N, &R, &AO, &SH, &tDepth);
    if (tGround <= tExit) { ground = true; groundInWin = inWin; capped = false; break; }
    if (T < 0.02 || tExit >= tF) { capped = false; break; }
    if (nOcc >= 160) { break; }
    tPrev = tExit;
    if (tMax.x < tMax.y) { tMax.x += tDelta.x; c.x += stp.x; } else { tMax.y += tDelta.y; c.y += stp.y; }
    it++;
  }
`) + `\nfn cellTouched(c: vec2i, ro: vec3f, rd: vec3f, tLo: f32, tHi: f32) -> bool {\n${cull}  return body || head || fv || fg;\n}\n`;
  };
  CODE.phased = phased;
  const entry = (binding, type) => ({ binding, visibility: GPUShaderStage.FRAGMENT, buffer: { type } });
  const LS = dev.createBindGroupLayout({ entries: [entry(0, 'storage'), entry(1, 'storage'), entry(2, 'read-only-storage'), entry(3, 'storage')] });
  const LT = dev.createBindGroupLayout({ entries: [entry(0, 'read-only-storage'), entry(1, 'read-only-storage')] });
  const build = async (code, layout) => {
    const module = dev.createShaderModule({ code }), bad = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error');
    if (bad.length) throw new Error(bad.slice(0, 3).map((m) => `${m.lineNum}: ${m.message} | ${code.split('\n')[m.lineNum - 1]}`).join('\n'));
    const d = P.far.desc;
    return dev.createRenderPipelineAsync({ ...d, layout: dev.createPipelineLayout({ bindGroupLayouts: [...P.far.groups, ...(layout ? [layout] : [])] }), fragment: { ...d.fragment, module } });
  };
  const group = (layout, bufs) => dev.createBindGroup({ layout, entries: bufs.map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const statA = buf(N * 16), statB = buf(N * 16), lim = buf(N), states = {};
  const read = async (src, words, Type) => {
    const b = dev.createBuffer({ size: words * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), e = dev.createCommandEncoder();
    e.copyBufferToBuffer(src, 0, b, 0, words * 4); dev.queue.submit([e.finish()]);
    await b.mapAsync(GPUMapMode.READ);
    const out = new Type(b.getMappedRange().slice(0)); b.destroy();
    return out;
  };
  const pinned = (v) => { if (v) { delete dbg.army.far.visible; dbg.army.far.visible = true; } else Object.defineProperty(dbg.army.far, 'visible', { configurable: true, enumerable: true, get: () => false, set() {} }); };
  const draw = (use, f) => { P.use = use; P.hits = 0; T.renderFrame(f); const ok = P.hits; P.use = null; if (use && !ok) throw new Error('遠景沒有畫到，變體未生效'); };
  // 跑一次統計：limits 是每像素的 t 上限，回傳 [A, B]；起始狀態寫入 states[name]
  async function collect(pipe, f, limits, name) {
    states[name] ??= buf(N * 8);
    dev.queue.writeBuffer(lim, 0, limits);
    const e = dev.createCommandEncoder(); for (const b of [statA, statB, states[name]]) e.clearBuffer(b); dev.queue.submit([e.finish()]);
    draw({ pipeline: pipe, group: group(LS, [statA, statB, lim, states[name]]) }, f);
    await T.gpuSync();
  }
  const column = (A, B, k) => { const i = I[k], src = i < 16 ? A : B, off = i % 16, isF = /F$/.test(k), v = isF ? new Float32Array(src.buffer) : src, out = new (isF ? Float32Array : Uint32Array)(N); for (let p = 0; p < N; p++) out[p] = v[p * 16 + off]; return out; };
  async function depth() {   // 遠景以外的不透明物到鏡頭的距離（沿視線）；沒有東西為 Infinity
    const { THREE, renderer, scene, camera } = dbg, rt = new THREE.RenderTarget(W, H, { type: THREE.HalfFloatType });
    rt.depthTexture = new THREE.DepthTexture(W, H, THREE.FloatType);
    pinned(false);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(rt); renderer.render(scene, camera); renderer.setRenderTarget(prev);
    pinned(true);
    const tex = renderer.backend.get(rt.depthTexture).texture, b = buf(N), e = dev.createCommandEncoder();
    e.copyTextureToBuffer({ texture: tex, aspect: 'depth-only' }, { buffer: b, bytesPerRow: W * 4 }, [W, H]); dev.queue.submit([e.finish()]);
    const d = await read(b, N, Float32Array), p = camera.projectionMatrix.elements, t = new Float32Array(N);
    for (let k = 0; k < N; k++) {
      if (d[k] >= 1) { t[k] = 1e30; continue; }
      const z = p[14] / (d[k] + p[10]), x = ((k % W + 0.5) / W * 2 - 1 + p[8]) / p[0], y = (1 - (Math.floor(k / W) + 0.5) / H * 2 + p[9]) / p[5];
      t[k] = Math.abs(z) * Math.hypot(1, x, y);
    }
    b.destroy(); rt.dispose();
    return t;
  }
  const image = (use, f) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true }); draw(use, f); g.drawImage(dbg.renderer.domElement, 0, 0); return g.getImageData(0, 0, W, H).data; };
  const differ = (a, b) => { let n = 0, m = 0; for (let k = 0; k < a.length; k += 4) { const d = Math.max(Math.abs(a[k] - b[k]), Math.abs(a[k + 1] - b[k + 1]), Math.abs(a[k + 2] - b[k + 2])); if (d) n++; m = Math.max(m, d); } return [n, m]; };
  window.__K = { P, T, dbg, dev, N, buf, build, group, LS, LT, CODE, statsCode, noFlagMain, statA, statB, lim, states, read, pinned, draw, collect, column, depth, image, differ };
}

async function analyse({ W, H, f, free }) {
  const K = window.__K, { N } = K, TX = W / 8, TY = H / 8, tile = (k) => (Math.floor(k / W) >> 3) * TX + ((k % W) >> 3);
  if (free) {   // 陣中：人列計算機面板「陣中」的位置與朝向（同 bench_backend.mjs 的 free）；時間固定在全陣運算中
    const HALF = 3240, S = 1.2, { camera, shots } = K.dbg;
    shots.place = () => { camera.position.set(-HALF + 2792 * S, 1.7, HALF - 25 * S); camera.fov = 70; camera.updateProjectionMatrix(); camera.lookAt(90, 1.5, HALF - 80); };
  }
  for (let i = 0; i < 60; i++) K.T.renderFrame(f);
  await K.T.gpuSync();
  const pipe = K.statsPipe ??= await K.build(K.statsCode(K.P.far.code), K.LS);
  const run = async (limits, name, p = pipe) => { await K.collect(p, f, limits, name); return [await K.read(K.statA, N * 16, Uint32Array), await K.read(K.statB, N * 16, Uint32Array)]; };
  const [A, B] = await run(new Float32Array(N).fill(-1), 'start'), C = (k) => K.column(A, B, k);
  const s = Object.fromEntries(['frags', 'outcome', 'end', 'tStartF', 'prefixEmpty', 'empty', 'occ', 'steps', 'early', 'stepsBefore', 'shadeBefore', 'tOccF', 'tHitCellF', 'flagCoarse', 'flagFine', 'pattern',
    'shCalls', 'shSteps', 'shOcc', 'shPattern', 'shBody', 'shFlag', 'shTop', 'shCap', 'tEndF', 'tHitF', 'inWin', 'pure', 'geo', 'prims', 'startCell', 'inside'].map((k) => [k, C(k)]));
  const tOpq = await K.depth(), R = { frame: f, free: !!free };
  const px = []; for (let k = 0; k < N; k++) if (s.outcome[k] >= 3) px.push(k);
  const share = (arr, keys) => Object.fromEntries(Object.entries(keys).map(([v, name]) => { let n = 0; for (const k of px) if (arr[k] === +v) n++; return [name, n / px.length]; }));
  const outcome = [0, 0, 0, 0, 0]; for (let k = 0; k < N; k++) outcome[s.outcome[k]]++;
  R.coverage = { 沒有片段: outcome[0] / N, 未命中盒子: outcome[1] / N, 整條在近景窗口: outcome[2] / N, 走完但捨棄: outcome[3] / N, 畫出: outcome[4] / N, 鏡頭在盒內: px.length ? s.inside[px[0]] : 0 };
  const dist = (v) => { const a = Float64Array.from(px, (k) => v[k]).sort(), q = (x) => a[Math.min(a.length - 1, Math.floor(x * a.length))]; let sum = 0; for (const x of a) sum += x; return { p50: q(0.5), p90: q(0.9), max: a.at(-1), mean: sum / a.length, total: sum }; };
  const len = (a, b) => Float32Array.from(a, (x, k) => x - b[k]);
  R.dist = Object.fromEntries(['steps', 'empty', 'inWin', 'occ', 'early', 'pure', 'geo', 'prims', 'prefixEmpty', 'stepsBefore', 'shadeBefore', 'flagCoarse', 'flagFine', 'pattern', 'shCalls', 'shSteps', 'shOcc', 'shPattern'].map((k) => [k, dist(s[k])]));
  R.dist.tStart = dist(s.tStartF); R.dist.prefixEmptyM = dist(len(s.tOccF, s.tStartF)); R.dist.beforeM = dist(len(s.tHitCellF, s.tStartF));
  R.end = share(s.end, { 1: '地面', 6: '地面（近景窗口內）', 2: '不透明', 3: '離開方陣', 4: '160 人上限', 5: '6000 步上限' });
  const tot = (k) => R.dist[k].total, shTot = ['shBody', 'shFlag', 'shTop', 'shCap'].map((k) => dist(s[k]).total);
  R.shadowEnd = Object.fromEntries(['身體或頭', '旗面', '高過遮擋物', '走滿 12 格'].map((n, i) => [n, shTot[i] / Math.max(tot('shCalls'), 1)]));
  // 被其他不透明物擋住的像素。MSAA 邊緣：取 3 × 3 鄰域最遠的距離，整個鄰域都擋住才算
  const opq = new Float32Array(N);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let m = 0; for (let j = Math.max(y - 1, 0); j <= Math.min(y + 1, H - 1); j++) for (let i = Math.max(x - 1, 0); i <= Math.min(x + 1, W - 1); i++) m = Math.max(m, tOpq[j * W + i]); opq[y * W + x] = m * 1.001 + 0.05; }
  let hid = 0, hidSteps = 0, pre = 0, preSteps = 0;
  for (const k of px) { if (s.outcome[k] === 4 && opq[k] < s.tHitF[k]) { hid++; hidSteps += s.steps[k]; } if (opq[k] < s.tStartF[k]) { pre++; preSteps += s.steps[k]; } }
  R.occluded = { 結果被擋住的像素: hid / px.length, 佔總步數: hidSteps / tot('steps'), 起點就被擋住的像素: pre / px.length, 起點被擋佔總步數: preSteps / tot('steps') };
  // 8 × 8 tile：各像素可略過到 t 上限之前；上限取 tile 內最小值（未進迴圈的像素不構成限制）
  const tileMin = (v) => { const m = new Float32Array(TX * TY).fill(1e30), out = new Float32Array(N); for (const k of px) { const t = tile(k); m[t] = Math.min(m[t], v[k]); } for (let k = 0; k < N; k++) out[k] = m[tile(k)]; return out; };
  const limits = { pixEmpty: s.tOccF, tileEmpty: tileMin(s.tOccF), pixBefore: s.tHitCellF, tileBefore: tileMin(s.tHitCellF) };
  const kind = new Uint8Array(TX * TY), cnt = new Uint8Array(TX * TY), sum = new Float64Array(TX * TY), mx = new Uint32Array(TX * TY), lo = new Uint32Array(TX * TY).fill(1e9), first = new Uint32Array(TX * TY), mixed = new Uint8Array(TX * TY);
  for (const k of px) { const t = tile(k); if (!cnt[t]++) first[t] = s.startCell[k]; else if (first[t] !== s.startCell[k]) mixed[t] = 1; sum[t] += s.steps[k]; mx[t] = Math.max(mx[t], s.steps[k]); lo[t] = Math.min(lo[t], s.prefixEmpty[k]); }
  // 起點在盒子外、貼著盒面進入（1）；起點由近景窗口跳出（2）；鏡頭在盒內但不在窗口（3）；混有未進迴圈的像素（4）
  const enter = new Float64Array(TX * TY);
  for (let t = 0; t < kind.length; t++) kind[t] = !cnt[t] ? 0 : cnt[t] < 64 ? 4 : 1;
  const used = []; for (let t = 0; t < kind.length; t++) if (kind[t]) used.push(t);
  const tq = (v, x) => { const a = used.map((t) => v[t]).sort((p, q) => p - q); return a[Math.floor(x * a.length)]; };
  let warp = 0, all = 0; for (const t of used) { warp += mx[t] * cnt[t]; all += sum[t]; }
  R.tiles = { 有走訪的tile: used.length, 混有未進迴圈的像素: used.filter((t) => kind[t] === 4).length / used.length, 進入格不只一種: used.filter((t) => mixed[t]).length / used.length,
    共同空格前綴p50: tq(lo, 0.5), 共同空格前綴p90: tq(lo, 0.9), 最大步數除以平均: warp / all };
  R.skip = {};
  for (const [name, v] of Object.entries(limits)) {
    await run(v, name);
    const st = await K.read(K.states[name], N * 8, Uint32Array);
    let it = 0, oc = 0, big = 0; const by = { full: [0, 0], edge: [0, 0] }, per = [];
    for (const k of px) { const n = st[k * 8 + 5]; it += n; oc += st[k * 8 + 4]; if (n >= 8) big++; per.push(n); const b = by[kind[tile(k)] === 4 ? 'edge' : 'full']; b[0] += n; b[1] += s.steps[k]; }
    per.sort((a, b) => a - b);
    R.skip[name] = { 略過步數佔總步數: it / tot('steps'), 略過的有人格佔有人格: oc / Math.max(tot('occ'), 1), 略過8步以上的像素: big / px.length, p50: per[px.length >> 1], p90: per[Math.floor(px.length * 0.9)], 完整tile: by.full[0] / Math.max(by.full[1], 1), 邊界tile: by.edge[0] / Math.max(by.edge[1], 1) };
  }
  // 首段空格 ≥ 20 格的像素（沿著走道或寬通道）
  let aisle = 0, aSteps = 0, aEmpty = 0; for (const k of px) if (s.empty[k] >= 20) { aisle++; aSteps += s.steps[k]; aEmpty += s.empty[k]; }
  R.aisle = { 空格20格以上的像素: aisle / px.length, 佔總步數: aSteps / tot('steps'), 其空格佔全部空格: aEmpty / Math.max(tot('empty'), 1) };
  // 關掉旗面後步數會變（少了遮擋）：給 noFlagMain 的計時對照用
  const nf = K.nfPipe ??= await K.build(K.statsCode(K.noFlagMain(K.P.far.code)), K.LS);
  const [A2, B2] = await run(new Float32Array(N).fill(-1), 'scratch', nf);
  const t2 = (k) => { const v = K.column(A2, B2, k); let n = 0; for (const p of px) n += v[p]; return n; };
  R.noFlagSteps = { steps: t2('steps') / tot('steps'), occ: t2('occ') / Math.max(tot('occ'), 1), shSteps: t2('shSteps') / Math.max(tot('shSteps'), 1) };
  Object.assign(K, { stepsF: Float32Array.from(s.steps), opq, f });
  const map = (v, top) => { const out = new Uint8Array(N); for (const k of px) out[k] = Math.min(255, 1 + 254 * v[k] / top); return out; };
  K.maps = { steps: map(s.steps, 60), early: map(s.early, 60), outcome: map(s.outcome, 4) };
  return R;
}

async function timing({ W, H, rounds, frames }) {
  const K = window.__K, { N, T, f } = K, { CODE, LT } = K, src = K.P.far.code;
  const param = (v) => { const b = K.buf(N); K.dev.queue.writeBuffer(b, 0, v); return b; };
  const bSteps = param(K.stepsF), bOpq = param(K.opq), pipes = K.pipes ??= {};
  const roVariants = new Set(['walk', 'state', 'occl']);
  for (const n of Object.keys(CODE)) pipes[n] ??= await K.build(CODE[n](src), roVariants.has(n) ? LT : null);
  const st = (name) => ({ pipeline: pipes.state, group: K.group(LT, [K.states[name], bSteps]) }), plain = (n) => ({ pipeline: pipes[n] });
  const V = { full: null, hidden: 'hidden', box: plain('box'), walk: { pipeline: pipes.walk, group: K.group(LT, [K.states.start, bSteps]) }, trace: plain('trace'),
    noShadow: plain('noShadow'), noFlagMain: plain('noFlagMain'), noFlagShadow: plain('noFlagShadow'), noFlags: plain('noFlags'), noGround: plain('noGround'), dupShadow: plain('dupShadow'), dupPattern: plain('dupPattern'), phased: plain('phased'),
    oracleStart: st('start'), oraclePixEmpty: st('pixEmpty'), oracleTileEmpty: st('tileEmpty'), oraclePixBefore: st('pixBefore'), oracleTileBefore: st('tileBefore'),
    occl: { pipeline: pipes.occl, group: K.group(LT, [K.states.start, bOpq]) } };
  const once = (u) => { if (u === 'hidden') { K.pinned(false); T.renderFrame(f); K.pinned(true); } else K.draw(u, f); };
  const names = Object.keys(V), ms = Object.fromEntries(names.map((n) => [n, []]));
  for (const n of names) { once(V[n]); await T.gpuSync(); }
  for (let r = 0; r < rounds; r++) for (let i = 0; i < names.length; i++) {
    const n = names[(i * 7 + r * 5) % names.length];   // 每輪換順序，溫度與時脈漂移不集中在同一個變體（19 與 7 互質）
    once(V[n]); await T.gpuSync();
    const t = performance.now();
    for (let k = 0; k < frames; k++) once(V[n]);
    await T.gpuSync();
    ms[n].push((performance.now() - t) / frames);
  }
  const ref = K.image(null, f), same = { full: K.differ(ref, K.image(null, f)) };
  for (const n of ['oracleStart', 'oraclePixEmpty', 'oracleTileEmpty', 'oraclePixBefore', 'oracleTileBefore', 'occl', 'phased', 'dupShadow', 'dupPattern', 'noShadow']) same[n] = K.differ(ref, K.image(V[n], f));
  bSteps.destroy(); bOpq.destroy();
  return { ms, same };
}

// ---------------------------------------------------------------- 執行
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgpu-developer-features'] });
const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1], problems = [], report = {};
try {
  for (const name of opt.views.split(',')) {
    const free = name === 'ranks', f = free ? 3000 : +name.slice(1);
    if (!Number.isInteger(f) || f < 1) throw new Error(`未知畫面 ${name}（f<影格> 或 ranks）`);
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(600000);
    page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') problems.push(`${name}: ${m.text()}`); });
    await page.addInitScript(install);
    await page.goto(`${BASE}/?scene=human_computer`);
    await page.waitForFunction(() => document.body.dataset.backendError || (document.body.classList.contains('ready') && window.trisolaris && window.__D.far), null, { polling: 100 });
    const failed = await page.evaluate(() => document.body.dataset.backendError);
    if (failed) throw new Error(failed);
    await page.evaluate(() => { window.__D.hold = window.__D.sealed = true; });   // sealed：之後建的 pipeline 是本腳本的變體
    await page.waitForTimeout(500);
    await page.evaluate(kit, { W, H });
    const r = report[name] = await page.evaluate(analyse, { W, H, f, free });
    if (problems.length) throw new Error(`${name} 的統計無效：${problems[0]}`);
    if (opt.maps) for (const k of ['steps', 'early', 'outcome']) {
      const b64 = await page.evaluate((k) => { const v = window.__K.maps[k]; let s = ''; for (let i = 0; i < v.length; i += 32768) s += String.fromCharCode(...v.subarray(i, i + 32768)); return btoa(s); }, k);
      writeFileSync(`${opt.maps}/${name}_${k}.pgm`, Buffer.concat([Buffer.from(`P5\n${W} ${H}\n255\n`), Buffer.from(b64, 'base64')]));
    }
    if (opt.time) {
      const { ms, same } = await page.evaluate(timing, { W, H, rounds: +opt.rounds, frames: +opt.frames });
      // 與同一輪 full 的差，取各輪中位數
      r.time = Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, { ms: median(v), saved: median(v.map((x, i) => ms.full[i] - x)), lo: Math.min(...v.map((x, i) => ms.full[i] - x)), hi: Math.max(...v.map((x, i) => ms.full[i] - x)), rounds: v }]));
      r.same = same;
    }
    console.log(`\n=== ${name} ===`);
    console.log(JSON.stringify({ ...r, time: undefined }, (k, v) => (typeof v === 'number' ? +v.toFixed(3) : v), 1).replace(/\n\s{3,}/g, ' '));
    if (r.time) for (const [k, v] of Object.entries(r.time)) console.log(`${k.padEnd(18)} ${v.ms.toFixed(2).padStart(7)} ms  省 ${v.saved.toFixed(2).padStart(6)}（${v.lo.toFixed(2)}~${v.hi.toFixed(2)}）`);
    if (opt.out) writeFileSync(opt.out, JSON.stringify(report, null, 1));
    await page.close();
  }
} finally { await browser.close(); }
if (problems.length) { console.error(`頁面錯誤：\n${problems.join('\n')}`); process.exitCode = 1; }
