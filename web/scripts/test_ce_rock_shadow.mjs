// 地表岩石陰影的 GPU 剔除（rock_shadow_gpu.js，需先開 vite dev server）：
//   three    CSMShadowNode 的淡出公式沒變：sets 的取樣視深是照這條公式另抄的，three 改了它看不出來
//   sets     每層 cascade 的名單：不漏掉任何會照到畫面取樣點的岩石（以主相機視錐內的取樣點核對，與剔除的算法無關），
//            沒有重複、款式與網格級別正確、各層同級；涵蓋空／滿名單、分塊 250 m 邊界、光視錐邊界、同一工作內換視角、換主光、改變長寬比
//   lossless 關掉換網格後，最終 RGBA 與原本的畫法（岩石分塊各自投影）逐位元相同：剔除不影響畫面
//   lod      開啟換網格：重畫的深度與 RGBA 逐位元相同；與原本的畫法相比沒有 2×2 像素以上的完整漏影
//   motion   連續移動（貼地行走、跨 cascade、跨 250 m 邊界、日出）：逐幀沒有完整漏影，差異不會逐幀閃動
//   fallback 裝置沒有 indirect-first-instance 時改由分塊各自投影，RGBA 與原本的畫法相同
//   live     首次進地表與暖機、推演、暫停、轉頭：每畫一層陰影恰好一次 compute，沒畫陰影就沒有 compute
//   ref      設定 REF_URL（改動前版本的 dev server）時，另與該版本逐位元比對最終 RGBA
// 用法：HC_URL=http://localhost:5173 [REF_URL=http://localhost:5174] node scripts/test_ce_rock_shadow.mjs
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { groundUrl, installFrames } from './ce_page.mjs';

const BASE = (process.env.HC_URL ?? 'http://localhost:5173').replace(/\/$/, ''), REF = process.env.REF_URL?.replace(/\/$/, '');
const W = 1920, H = 1080;
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };

console.log('=== three ===');
{
  // 去掉註解與空白後的 _setupFade（three 0.188）
  const src = CSMShadowNode.prototype._setupFade.toString().replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '').replace(/\s+/g, ''), hash = createHash('sha256').update(src).digest('hex').slice(0, 16);
  const ok = hash === '2c8e9c92162ef711';
  check(ok, `CSMShadowNode 的淡出公式與核對過的版本相同（${hash}）${ok ? '' : '：重看 rock_shadow_gpu.js 的 sampledEdges（lo、hi）與本檔 verify 的 z0、z1，確認後再更新雜湊'}`);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const errors = [];
const launch = async (w = W, h = H) => {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  page.setDefaultTimeout(180000);
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
};

// 固定狀態：film_frames.json 的天空，鏡頭改成站在地面平視（az、el 為度）。[名稱, 幀, 位置, az, el]
const STATES = [
  ['白天', 191, [0, 0], 40, 2],
  ['低仰角', 680, [0, 0], 250, 3],
  ['低仰角・背對太陽', 680, [0, 0], 70, 3],
  ['三日凌空', 640, [0, 0], 140, 5],
  ['夜晚降雪', 1500, [0, 0], 320, 2],
  ['白天・岩石區外緣', 191, [260, -180], 300, -5],
  ['低仰角・遠處', 678, [-300, 200], 80, 0],
];

// ---- 頁面端
function install() {
  const D = window.trisolaris.debug, G = D.ground, { renderer, camera, THREE: T } = D, DEG = Math.PI / 180;
  const device = renderer.backend.device, hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
  const X = window.__rs = {}, WIDE = G.meta.sensor_width_mm / 2 / Math.tan(35 * DEG) / camera.aspect;   // 垂直視野 70 度
  X.cam = ([x, z], az, el, up = 1.65) => {
    const e = new T.Euler(el * DEG, -az * DEG, 0, 'YXZ'), q = new T.Quaternion().setFromEuler(e);
    return [x, G.player.groundAt(x, 500, z) + up, z, q.x, q.y, q.z, q.w, 24];
  };
  // 深度貼圖不一定能直接複製，以 compute 讀成 storage buffer
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var t: texture_depth_2d;
    @group(0) @binding(1) var<storage, read_write> o: array<u32>;
    @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) p: vec3<u32>) {
      let n = textureDimensions(t).x;
      o[p.y * n + p.x] = bitcast<u32>(textureLoad(t, p.xy, 0));
    }` });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
  X.depth = async (l) => {
    const tex = renderer.backend.get(G.csm.lights[l].shadow.map.depthTexture).texture, n = tex.width, size = n * n * 4;
    const a = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }), b = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = device.createCommandEncoder(), pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: { buffer: a } }] }));
    pass.dispatchWorkgroups(n / 8, n / 8); pass.end();
    enc.copyBufferToBuffer(a, 0, b, 0, size);
    device.queue.submit([enc.finish()]);
    await b.mapAsync(GPUMapMode.READ);
    const d = new Float32Array(b.getMappedRange().slice(0));
    a.destroy(); b.destroy();
    return d;
  };
  X.rgba = () => {
    const c = document.createElement('canvas'), v = renderer.domElement; c.width = v.width; c.height = v.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(v, 0, 0);
    return g.getImageData(0, 0, c.width, c.height).data;
  };
  // 一幀的指紋：四層深度與 RGBA 的雜湊；drawn 為寫到深度的 texel 數，確認比對的不是空貼圖
  X.print = async (f, cam) => {
    window.__ce.draw(f, cam);
    const rgba = X.rgba(), out = { rgba: hex(await crypto.subtle.digest('SHA-256', rgba)), depth: [], drawn: [] };
    for (let l = 0; l < 4; l++) {
      const d = await X.depth(l);
      out.depth.push(hex(await crypto.subtle.digest('SHA-256', d)));
      out.drawn.push(d.reduce((n, v) => n + (v < 1), 0));
    }
    return out;
  };
  const S = G.rockShadows;
  if (!S) return;
  const chunks = D.scene.children.filter((o) => o.isInstancedMesh && o.geometry.attributes.aRock);
  X.chunks = chunks;
  // 換回原本的畫法：代理網格不投影，岩石分塊依 250 m 規則投影
  X.original = (on) => {
    for (const m of S.meshes) m.castShadow = !on;
    for (const c of chunks) c.castShadow = on && c.boundingSphere.center.distanceTo(camera.position) - c.boundingSphere.radius < 250;
  };
  // 最容易看出換網格的鏡頭：遊玩時的廣角（texel 最大），蹲在剛好低於門檻的岩石旁 dist 公尺，看著它的影子。由大到小取 n 顆；any 為真時不限門檻，取最大的
  X.beside = (f, n, dist, any) => {
    window.__ce.draw(f, [...X.cam([0, 0], 0, 0).slice(0, 7), WIDE]);
    const cam = G.csm.lights[0].shadow.camera, texel = (cam.right - cam.left) / 2048, t = new T.Matrix4(), v = new T.Vector3(), q = new T.Quaternion(), sun = G.csm.lightDirection, out = [];
    M.forEach((m, i) => {
      const s = one.setFromBufferAttribute(kinds[kindOf(i)].attributes.position).getSize(v), e = t.multiplyMatrices(cam.matrixWorldInverse, m).elements;
      const w = Math.max(...[0, 1].map((c) => Math.abs(e[c]) * s.x + Math.abs(e[4 + c]) * s.y + Math.abs(e[8 + c]) * s.z)) / texel;
      if (any || w < S.lodTexels) out.push([w, i]);
    });
    return out.sort((a, b) => b[0] - a[0]).slice(0, n).map(([w, i]) => {
      const p = new T.Vector3().setFromMatrixPosition(M[i]), side = new T.Vector3(-sun.z, 0, sun.x).normalize(), eye = p.clone().addScaledVector(side, dist);
      eye.y = G.player.groundAt(eye.x, 500, eye.z) + 1;
      q.setFromRotationMatrix(t.lookAt(eye, p.addScaledVector(v.set(sun.x, 0, sun.z).normalize(), 0.3), new T.Vector3(0, 1, 0)));
      return [...eye.toArray(), ...q.toArray(), WIDE];
    });
  };
  // 三張畫面：目前的版本、原本的畫法、岩石不投影。完整漏影：原本有明顯影子（與不投影差 > 16/255）而現在少了一半以上，且連成 2×2
  let last = null;
  X.compare = (f, cam, motion) => {
    const shot = () => { window.__ce.draw(f, cam); return X.rgba(); };
    const now = shot();
    camera.position.set(...cam.slice(0, 3)); X.original(true); const was = shot(); X.original(false);
    for (const m of S.meshes) m.castShadow = false; const none = shot(); for (const m of S.meshes) m.castShadow = true;
    const w = renderer.domElement.width, n = now.length / 4, lost = new Uint8Array(n), off = new Int16Array(n), r = { shadow: 0, diff: 0, max: 0, lost: 0, block: 0, flicker: 0 };
    for (let i = 0; i < n; i++) {
      let d0 = 0, d1 = 0;
      for (let c = 0; c < 3; c++) { const j = i * 4 + c; if (Math.abs(was[j] - none[j]) > Math.abs(d0)) d0 = was[j] - none[j]; if (Math.abs(was[j] - now[j]) > Math.abs(d1)) d1 = was[j] - now[j]; }
      off[i] = d1; r.shadow += Math.abs(d0) > 16; r.diff += Math.abs(d1) > 2; r.max = Math.max(r.max, Math.abs(d1));
      if (Math.abs(d0) > 16 && d1 * d0 > 0 && Math.abs(d1) > Math.abs(d0) / 2) { lost[i] = 1; r.lost++; }
      if (motion && last && Math.abs(d1 - last[i]) > 16) r.flicker++;   // 與原本畫法的差在相鄰兩幀間跳動
    }
    for (let i = w + 1; i < n; i++) if (lost[i] && lost[i - 1] && lost[i - w] && lost[i - w - 1]) r.block++;
    last = off;
    return r;
  };
  X.printOriginal = async (f, cam) => {
    camera.position.set(...cam.slice(0, 3));
    X.original(true);
    try { return await X.print(f, cam); } finally { X.original(false); }
  };

  // CPU 參考：每顆岩石全部頂點投影到光的裁切空間後的範圍
  const kinds = S.first.map((_, k) => S.meshes[k].geometry), M = [], chunk = [], byMatrix = new Map();   // 名單存的是矩陣，以內容認出是哪一顆
  chunks.forEach((c, j) => c.userData.rocks.forEach((i, n) => { const m = new T.Matrix4(); c.getMatrixAt(n, m); M[i] = m; chunk[i] = j; byMatrix.set(m.elements.join(), i); }));
  if (byMatrix.size !== S.total) throw new Error('有兩顆岩石的矩陣相同，無法核對名單');
  const kindOf = (i) => S.first.findLastIndex((s) => s <= i);
  // 需要的岩石：主相機視錐內、落在該層取樣視深（CSMShadowNode 的淡入淡出公式）且在受影面高度內的取樣點，
  // 朝光看過去、偏移 reach 以內有岩石擋著就是需要。只用取樣點，不用視錐的幾何，所以能檢查 sampledEdges
  const ground = new T.Box3(), one = new T.Box3();
  D.scene.traverse((o) => { if (o.isMesh && o.receiveShadow) ground.union(one.setFromObject(o)); });
  X.verify = async () => {
    const K = S.first.length, L = G.csm.lights.length, Q = S.meshes.length / L, N = S.total, csm = G.csm.node;
    const args = new Uint32Array(await renderer.getArrayBufferAsync(S.args)), list = new Float32Array(await renderer.getArrayBufferAsync(S.list));
    const near = chunks.map((c) => c.boundingSphere.center.distanceTo(camera.position) - c.boundingSphere.radius < 250);
    const r = { counts: [], need: [], missing: 0, wrong: 0, loose: 0, edge: 0, simple: 0, near: near.filter(Boolean).length, chunks: chunks.length, total: N };
    const t = new T.Matrix4(), v = new T.Vector3(), level = new Int8Array(N).fill(-1), box = kinds.slice(0, K).map((g) => new T.Box3().setFromBufferAttribute(g.attributes.position).getSize(new T.Vector3()));
    const cam0 = G.csm.lights[0].shadow.camera, texel = (cam0.right - cam0.left) / 2048, far = Math.min(csm.maxFar, camera.far);
    for (let l = 0; l < L; l++) {
      const cam = G.csm.lights[l].shadow.camera, clip = new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), listed = new Uint8Array(N);
      let count = 0;
      for (let q = 0; q < Q; q++) {
        const a = (l * Q + q) * 5, n = args[a + 1], k = q % K, lod = Math.floor(q / K);
        if (args[a] !== S.meshes[q].geometry.index.count || args[a + 2] || args[a + 3] || args[a + 4] !== (l * Q / K + lod) * N + S.first[k]) r.wrong++;
        for (let j = 0; j < n; j++) {
          const at = (args[a + 4] + j) * 16, i = byMatrix.get(list.subarray(at, at + 16).join());
          if (i === undefined || listed[i] || kindOf(i) !== k || !near[chunk[i]]) { r.wrong++; continue; }
          listed[i] = 1; r.simple += lod;
          // 級別：光空間包圍盒寬不到門檻才換網格；同一顆在各層同級。門檻上下 0.1% 不判
          const e = t.multiplyMatrices(cam.matrixWorldInverse, M[i]).elements, s = box[k];
          const w = Math.max(...[0, 1].map((c) => Math.abs(e[c]) * s.x + Math.abs(e[4 + c]) * s.y + Math.abs(e[8 + c]) * s.z)) / texel;
          if (Math.abs(w / S.lodTexels - 1) > 1e-3 && (lod !== +(w < S.lodTexels) || (level[i] >= 0 && level[i] !== lod))) r.wrong++;
          level[i] = lod;
        }
        count += n;
      }
      // 實際讀陰影貼圖的位置離取樣點最遠多少（裁切空間）：沿法線偏移 normalBias 公尺，加 PCF 圓盤半徑 radius texel
      const { shadow } = G.csm.lights[l], reach = 2 * (shadow.normalBias / (cam.right - cam.left) + shadow.radius / shadow.mapSize.width);
      // 岩石在光的裁切空間的範圍，依外擴 reach 後的格子分桶
      const B = 256, bins = new Map(), lo = new Float64Array(N * 3), hi = new Float64Array(N * 2), need = new Uint8Array(N), cell = (x) => Math.floor((x + 1) / 2 * B);
      for (let i = 0; i < N; i++) {
        if (!near[chunk[i]]) continue;
        const e = t.multiplyMatrices(clip, M[i]).elements, p = kinds[kindOf(i)].attributes.position.array, a = [1e9, 1e9, 1e9], b = [-1e9, -1e9, -1e9];
        for (let n = 0; n < p.length; n += 3) for (let c = 0; c < 3; c++) {
          const x = e[c] * p[n] + e[4 + c] * p[n + 1] + e[8 + c] * p[n + 2] + e[12 + c];
          if (x < a[c]) a[c] = x; if (x > b[c]) b[c] = x;
        }
        const hit = b[0] >= -1 && a[0] <= 1 && b[1] >= -1 && a[1] <= 1 && b[2] >= 0 && a[2] <= 1;
        if (listed[i] && Math.max(...[0, 1].map((c) => Math.max(-1 - b[c], a[c] - 1) - 2 * (b[c] - a[c]))) > 2e-3) r.loose++;
        if (!hit) continue;
        if (a[0] < -1 || b[0] > 1 || a[1] < -1 || b[1] > 1) r.edge++;   // 跨在光視錐邊上的
        lo.set(a, i * 3); hi.set(b.slice(0, 2), i * 2);
        for (let x = Math.max(cell(a[0] - reach), 0); x <= Math.min(cell(b[0] + reach), B - 1); x++) for (let y = Math.max(cell(a[1] - reach), 0); y <= Math.min(cell(b[1] + reach), B - 1); y++) { const key = x * B + y; if (!bins.has(key)) bins.set(key, []); bins.get(key).push(i); }
      }
      const c0 = csm.breaks[l - 1] ?? 0, c1 = csm.breaks[l], z0 = l ? c0 - 0.25 * c0 ** 2 / 2 : 0, z1 = l < L - 1 ? c1 + 0.25 * c1 ** 2 / 2 : 1, inv = new T.Matrix4().multiplyMatrices(clip, camera.matrixWorld), P = camera.projectionMatrix.elements;
      const D3 = 90;
      for (let a = 0; a <= D3; a++) for (let b = 0; b <= D3; b++) for (let c = 0; c <= D3; c++) {
        const d = camera.near + (z0 + (z1 - z0) * c / D3) * (far - camera.near);
        v.set((a / D3 * 2 - 1) * d / P[0], (b / D3 * 2 - 1) * d / P[5], -d);
        const y = t.copy(camera.matrixWorld).elements, h = y[1] * v.x + y[5] * v.y + y[9] * v.z + y[13];
        if (h < ground.min.y || h > ground.max.y) continue;
        v.applyMatrix4(inv);
        for (const i of bins.get(cell(v.x) * B + cell(v.y)) ?? []) if (v.z >= lo[i * 3 + 2] && Math.hypot(Math.max(lo[i * 3] - v.x, v.x - hi[i * 2], 0), Math.max(lo[i * 3 + 1] - v.y, v.y - hi[i * 2 + 1], 0)) <= reach) need[i] = 1;
      }
      for (let i = 0; i < N; i++) if (need[i] && !listed[i]) r.missing++;
      r.counts.push(count); r.need.push(need.reduce((x, y) => x + y, 0));
    }
    return r;
  };
  // 250 m 邊界：把相機放到某分塊剛好在門檻內／外 d 公尺
  X.boundary = (j, d) => { const { center: c, radius } = chunks[j].boundingSphere; return [c.x + 250 + radius + d, c.y, c.z]; };
}

// 記錄岩石剔除的 compute 與陰影繪製的順序；要在地表載入前掛上，才看得到暖機。
// 只記由 rock_shadow_gpu.js 呼叫的 compute（看呼叫堆疊，它的 compute node 沒有名稱），環境光等其他 compute 不算
function spy() {
  const { renderer } = window.trisolaris.debug, log = window.__log = [], compute = renderer.compute, render = renderer.render;
  renderer.compute = function (n, ...a) { if (/rock_shadow_gpu\.js/.test(new Error().stack)) log.push('c'); return compute.call(this, n, ...a); };
  renderer.render = function (s, c, ...a) { const shadow = /^Shadow Map/.test(s.name ?? ''); if (shadow) log.push(`s${s.name}`); const r = render.call(this, s, c, ...a); if (shadow) log.push('e'); return r; };
}
// 每次陰影繪製（s…e）之內恰有一次 compute，之外沒有；回傳每盞燈的次數
function tally(log) {
  const per = {};
  let ok = true, cur = null, n = 0;
  for (const x of log) {
    if (x === 'c') { if (cur) n++; else ok = false; }
    else if (x === 'e') { ok &&= n === 1; per[cur] = (per[cur] ?? 0) + 1; cur = null; } else { cur = x; n = 0; }
  }
  return { ok, per: Object.values(per) };
}

async function open(url, before) {
  const page = await launch();
  if (before) await page.addInitScript(before);
  await page.goto(groundUrl(url, W, H));
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
  await installFrames(page);
  await page.evaluate(install);
  return page;
}
const print = (page, [, f, pos, az, el], fn = 'print') => page.evaluate(([f, pos, az, el, fn]) => window.__rs[fn](f, window.__rs.cam(pos, az, el)), [f, pos, az, el, fn]);
const same = (a, b) => a.rgba === b.rgba && a.depth.every((d, l) => d === b.depth[l]);
const diff = (a, b) => `RGBA ${a.rgba === b.rgba ? '同' : '異'}、深度 ${a.depth.map((d, l) => (d === b.depth[l] ? '同' : '異')).join('')}`;

const page = await open(BASE);

console.log('=== sets ===');
{
  const run = (label, pick, extra) => page.evaluate(async ([f, cam, extra]) => {
    const X = window.__rs, { camera, ground: G } = window.trisolaris.debug;
    if (extra === 'twice') window.__ce.draw(f, X.cam([200, 200], 10, 0));   // 同一個工作內先畫別的視角，GPU 還沒做完
    if (extra === 'aspect') { camera.aspect = 0.5; camera.updateProjectionMatrix(); G.onResize(540, 1080); }
    window.__ce.draw(f, Array.isArray(cam[0]) ? X.cam(...cam) : cam);
    const r = await X.verify();
    if (extra === 'aspect') { camera.aspect = 1920 / 1080; camera.updateProjectionMatrix(); G.onResize(1920, 1080); }
    return r;
  }, [pick[0], pick[1], extra]).then((r) => {
    check(r.missing === 0 && r.wrong === 0 && r.loose === 0, `${label}：名單 ${r.counts.join('/')} ⊇ 需要 ${r.need.join('/')}（共 ${r.total}，啟用分塊 ${r.near}/${r.chunks}，跨邊界 ${r.edge}）漏 ${r.missing}、錯 ${r.wrong}、過鬆 ${r.loose}`);
    return r;
  });
  const all = [];
  for (const [name, f, pos, az, el] of STATES) all.push(await run(name, [f, [pos, az, el]]));
  for (let k = 0; k < 8; k++) all.push(await run(`繞一圈 ${k * 45}°`, [k % 2 ? 678 : 191, [[120 * Math.cos(k), 120 * Math.sin(k)], k * 45, -10 + 5 * k]]));
  check(all.reduce((n, r) => n + r.edge, 0) > 100, `光視錐邊界有足夠樣本：${all.reduce((n, r) => n + r.edge, 0)} 顆跨界`);
  const empty = await run('空名單（離所有分塊 250 m 以上）', [191, [0, 4000, 0, 0, 0, 0, 1, 24]]);
  check(empty.counts.every((n) => n === 0) && empty.near === 0, `空名單：${empty.counts}`);
  // 滿名單：暫時把所有分塊視為啟用（半徑放大到一定在門檻內），光從正上方、最遠一層涵蓋全部
  const full = await page.evaluate(async () => {
    const X = window.__rs, { ground: G, camera } = window.trisolaris.debug, saved = X.chunks.map((c) => c.boundingSphere.radius);
    for (const c of X.chunks) c.boundingSphere.radius = 1e4;
    window.__ce.draw(595, X.cam([0, 0], 0, 0));
    const a = await X.verify();
    window.__ce.draw(595, [0, 900, 900, -Math.sin(Math.PI / 8), 0, 0, Math.cos(Math.PI / 8), 24]);
    const b = await X.verify();
    X.chunks.forEach((c, i) => { c.boundingSphere.radius = saved[i]; });
    return [a, b];
  });
  for (const r of full) check(r.missing === 0 && r.wrong === 0 && r.loose === 0, `全部分塊啟用：名單 ${r.counts.join('/')} ⊇ 需要 ${r.need.join('/')}（共 ${r.total}）`);
  check(full.some((r) => Math.max(...r.counts) > 0.95 * r.total), `滿名單：某一層收下 ${Math.max(...full.flatMap((r) => r.counts))}／${full[0].total} 顆`);
  for (const j of [0, 37, 90]) {
    const near = [];
    for (const d of [-0.001, 0.001]) near.push((await run(`分塊 ${j} 在 250 m 門檻${d < 0 ? '內' : '外'} 1 mm`, [191, [...await page.evaluate(([j, d]) => window.__rs.boundary(j, d), [j, d]), 0, 0, 0, 1, 24]])).near);
    check(near[0] > near[1], `分塊 ${j} 過門檻後停用：啟用 ${near.join(' → ')}`);
  }
  await run('同一工作內換視角', [191, [[0, 0], 200, 0]], 'twice');
  await run('換主光（f885 的第 2 顆太陽）', [885, [[0, 0], 40, 2]]);
  await run('再換主光（f2490 的第 1 顆太陽）', [2490, [[0, 0], 40, 2]]);
  await run('改變長寬比', [191, [[0, 0], 40, 2]], 'aspect');
  await run('改回長寬比', [191, [[0, 0], 40, 2]]);
}

console.log('=== lossless ===');
const setLod = (p, v) => p.evaluate((v) => { window.trisolaris.debug.ground.rockShadows.lodTexels = v; }, v);
const LOD = await page.evaluate(() => window.trisolaris.debug.ground.rockShadows.lodTexels);
const prints = [];
await setLod(page, 0);
for (const s of STATES) {
  const a = await print(page, s), o = await print(page, s, 'printOriginal');
  prints.push(o);
  check(a.rgba === o.rgba, `${s[0]}：只剔除、不換網格，RGBA 與原本的畫法逐位元相同`);
}
await setLod(page, LOD);
{
  // 反例：岩石完全不投影時畫面必須不同，證明上面比的確實包含岩石的影子
  const none = await page.evaluate(async ([f, pos, az, el]) => { const S = window.trisolaris.debug.ground.rockShadows; for (const m of S.meshes) m.castShadow = false;
    const r = await window.__rs.print(f, window.__rs.cam(pos, az, el)); for (const m of S.meshes) m.castShadow = true; return r; }, STATES[0].slice(1));
  check(none.rgba !== prints[0].rgba, '反例：岩石不投影時畫面不同');
}

console.log('=== lod ===');
const compare = (s, motion) => page.evaluate(([f, pos, az, el, up, motion]) => window.__rs.compare(f, window.__rs.cam(pos, az, el, up), motion), [s[1], s[2], s[3], s[4], s[5] ?? 1.65, motion]);
for (const s of [...STATES, ['貼地', 191, [0, 0], 40, -25, 0.5], ['遠山', 191, [0, 0], 300, 6, 30], ['俯瞰', 680, [0, 0], 70, -12, 60]]) {
  const a = await print(page, s), b = await print(page, s), r = await compare(s);
  check(same(a, b), `${s[0]}：重畫的四層深度與 RGBA 逐位元相同（${diff(a, b)}）`);
  check(r.block === 0, `${s[0]}：沒有 2×2 以上的完整漏影（岩石影子 ${r.shadow} px；差 > 2 有 ${r.diff} px、最大 ${r.max}；漏影 ${r.lost} px、2×2 ${r.block}）`);
}

// 三日凌空（f640）的影子被另外兩顆太陽填掉，原本的畫法也沒有明顯的岩石影子，所以看最大的岩石，且不要求影子的像素數
for (const [name, f, any] of [['白天', 191], ['低仰角', 680], ['日落前（8 度）', 678], ['三日凌空', 640, true]]) for (const dist of any ? [5, 12] : [1.5, 4]) {
  const all = await page.evaluate(([f, d, any]) => window.__rs.beside(f, 12, d, any).map((c) => window.__rs.compare(f, c)), [f, dist, any]), max = (k) => Math.max(...all.map((r) => r[k])), block = all.reduce((n, r) => n + r.block, 0);
  check(block === 0 && (any || max('shadow') > 1000), `${name}・蹲在${any ? '最大' : '剛低於門檻'}的 12 顆岩石旁 ${dist} m：2×2 漏影 ${block}；岩石影子最多 ${max('shadow')} px；差 > 2 最多 ${max('diff')} px、最大 ${max('max')}`);
}

console.log('=== motion ===');
for (const [name, n, at] of [
  ['貼地行走', 30, (i) => [191, [i * 0.05, i * 0.05], 40, -15, 1]],
  ['低仰角背對太陽行走', 30, (i) => [680, [i * 0.05, 0], 70, 0]],
  ['跨 cascade（後退，岩石由近層換到遠層）', 30, (i) => [680, [-150 - i * 6, 60], 85, 0]],
  ['跨 250 m 邊界', 30, (i) => [191, [180 + i * 2, -120], 300, -2]],
  ['轉頭', 30, (i) => [680, [0, 0], 40 + i * 2, 2]],
  ['日出（連續幀）', 30, (i) => [665 + i, [0, 0], 70, 2]],
]) {
  const sum = { block: 0, flicker: 0, max: 0, diff: 0, shadow: 0 };
  for (let i = 0; i < n; i++) { const [f, pos, az, el, up] = at(i), r = await compare([name, f, pos, az, el, up], i > 0); for (const k in sum) sum[k] = k === 'block' ? sum[k] + r[k] : Math.max(sum[k], r[k]); }
  check(sum.block === 0 && sum.flicker < 10, `${name}（${n} 幀）：2×2 漏影 ${sum.block}、單幀閃動最多 ${sum.flicker} px（岩石影子最多 ${sum.shadow} px；差 > 2 最多 ${sum.diff} px、最大 ${sum.max}）`);
}

console.log('=== fallback ===');
{
  // 裝置建立時略過這項功能，three 就看不到它
  const old = await open(BASE, () => { const has = GPUSupportedFeatures.prototype.has; GPUSupportedFeatures.prototype.has = function (n) { return n !== 'indirect-first-instance' && has.call(this, n); }; });
  const r = await print(old, STATES[0]);
  check(await old.evaluate(() => window.trisolaris.debug.ground.rockShadows === null) && same(r, prints[0]), `沒有 indirect-first-instance：分塊各自投影，結果與原本的畫法逐位元相同（${diff(r, prints[0])}）`);
  await old.close();
}

if (REF) {
  console.log('=== ref ===');
  const old = await open(REF);
  check(await old.evaluate(() => !window.trisolaris.debug.ground.rockShadows), 'REF_URL 是改動前的版本');
  for (const [i, s] of STATES.entries()) {
    const r = await print(old, s);
    check(same(r, prints[i]), `${s[0]}：本版的原畫法與改動前的版本逐位元相同（${diff(r, prints[i])}），上面的比較基準成立`);
  }
  await old.close();
}
await page.close();

console.log('=== live ===');
{
  const live = await launch(1280, 720);
  await live.goto(`${BASE}/?scene=simulator&preset=chaotic_era`);
  await live.waitForFunction(() => document.body.classList.contains('ready') && window.trisolaris);
  await live.evaluate(spy);
  const take = (ms) => live.evaluate(async (ms) => { window.__log.length = 0; if (ms) await new Promise((ok) => setTimeout(ok, ms)); return window.__log.slice(); }, ms);
  await live.evaluate(() => window.trisolaris.debug.ensureGround());
  const warm = tally(await live.evaluate(() => window.__log.slice()));
  check(warm.ok && warm.per.length === 4 && warm.per.every((n) => n === 1), `載入與暖機：四層各 ${warm.per.join('/')} 次，compute 與陰影一對一`);
  await live.evaluate(() => { const D = window.trisolaris.debug;
    document.querySelector('#speed').replaceChildren(new Option('test', '0.001', true, true));   // 推演照常但天空幾乎不動，測試期間一直是白天
    D.advance(1.28 - D.sim.t); window.__log.length = 0; D.setView('ground'); });
  const first = tally(await live.evaluate(async () => { await new Promise((ok) => setTimeout(ok, 1500)); return window.__log.slice(); }));
  check(first.ok && first.per.length === 4 && first.per.every((n) => n === first.per[0] && n > 1), `首次進地表並推演：四層各 ${first.per.join('/')} 次，compute 與陰影一對一`);
  await live.evaluate(install);
  await live.evaluate(() => { if (window.trisolaris.debug.running) dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP' })); });
  await live.waitForTimeout(500);
  const lit = await live.evaluate(() => { const D = window.trisolaris.debug; return !D.running && D.groundState.energy[D.ground.getShadowSun()] > 0; });
  check(lit, '測試期間已暫停且主光在地平線上');
  const idle = await take(800);
  check(idle.length === 0, `暫停且視角不變：沒有陰影也沒有 compute（${idle.length}）`);
  const verify = () => live.evaluate(() => window.__rs.verify());
  const ok = (r) => r.missing === 0 && r.wrong === 0 && r.loose === 0;
  check(ok(await verify()), '暫停時名單仍正確');
  await live.evaluate(() => { window.__log.length = 0; const { camera: c } = window.trisolaris.debug.ground.player; c.rotateOnWorldAxis(c.up, 1); });
  await live.waitForTimeout(500);
  const turn = tally(await live.evaluate(() => window.__log.slice())), turned = await verify();
  check(turn.ok && turn.per.length === 4 && turn.per.every((n) => n === 1) && ok(turned), `暫停時轉頭：四層各 ${turn.per.join('/')} 次，名單正確 ${turned.counts.join('/')}`);
  await live.evaluate(() => { window.__log.length = 0; });
  await live.setViewportSize({ width: 800, height: 900 });
  await live.waitForTimeout(800);
  const size = tally(await live.evaluate(() => window.__log.slice())), sized = await verify();
  check(size.ok && size.per.length === 4 && ok(sized), `改變視窗大小：四層各 ${size.per.join('/')} 次，名單正確 ${sized.counts.join('/')}`);
  await live.close();
}

await browser.close();
check(errors.length === 0, `0 主控台錯誤${errors.length ? `：${[...new Set(errors)].slice(0, 5).join(' | ')}` : ''}`);
console.log(fails ? `=== ${fails} FAIL ===` : '=== all pass ===');
process.exit(fails ? 1 : 0);
