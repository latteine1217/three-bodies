// 每幀耗時分布：各畫面的 CPU 時間（拆到模組與 three.js 內部階段）、每個 GPU pass 的時間、draw call、三角形與 pipeline 數。
// 用法：node scripts/profile_frame.mjs [--views sim_space,hc_near] [--rounds 3] [--frames 60] [--w 1920] [--h 1080]
//        [--ablate] [--uncapped] [--out report.json] [--shots DIR] [--list]
// 需要 dev server（HC_URL，預設 http://localhost:5173）與本機 Chrome；GPU 上不能有其他工作，先取得鎖：
//   mkdir /private/tmp/three-bodies-gpu.lock && { node scripts/profile_frame.mjs; rmdir /private/tmp/three-bodies-gpu.lock; }
// --ablate：逐一關掉部分工作，量 burst 差多少，當作最佳化收益的上限。搭配 --w 480 --h 270 可分出與解析度無關的幾何成本
//
// 場景原始碼不必配合：量測全部由這支腳本在頁面外加掛，一般瀏覽完全不受影響。
// - GPU：包住 beginRenderPass／beginComputePass，替每個 pass 寫入開始與結束的 timestamp，名稱取自 three 當下正在畫的場景或 QuadMesh。
//   three 0.188 的 GPUTimer 只給一段範圍的總時間，拆不到 pass，所以直接用 WebGPU 的 timestampWrites。
//   Apple GPU 的相鄰 pass 會重疊（後一個的頂點階段與前一個的片段階段同時跑），各 pass 的起訖長度不可相加。這裡報「獨占時間」：
//   依結束時間排序，每個 pass 只算還沒被先結束的 pass 占用的部分，合計等於 GPU 真正在忙的時間（busy）。代價是與前一個 pass 重疊的頂點工作
//   會算在前一個頭上；raw 欄（起訖長度）供對照。
// - CPU：frame 是動畫迴圈回呼（錄影模式是一次 renderFrame）的主執行緒時間。模組拆分來自另一段 V8 取樣剖析（100 µs），
//   每個樣本歸給呼叫堆疊中最內層、有列在規則裡的函式，所以各列相加等於總時間。取樣本身會讓 CPU 變慢，
//   因此依 frame 的中位數等比換算；scale 欄是換算倍率。
//   GPU 程序的 CPU（Dawn 驗證、Metal 編碼）不在主執行緒，由 SystemInfo 另外量，包含 Chrome 自己的合成。
// - 數量：另外一幀包住 draw 系列指令計數，不與計時同時進行。indirect draw 的三角形數由 GPU 讀回參數計算。
// 預設限幀（60 Hz）。負載低於 16.7 ms 的畫面 GPU 會降頻，限幀量到的 GPU 毫秒偏高；burst 欄是連續送出同一幀的吞吐量（滿頻），
// 供跨畫面比較與換算 fps 上限。CPU 也會降頻：frame 毫秒在輕負載畫面各輪可差數倍，看各輪數字再下結論。burst 在素材載完之後才做，不會餓死下載。
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { buildPreset, encodeConfigHash } from '../src/scenes/simulator/presets.js';

const { values: opt } = parseArgs({
  options: {
    views: { type: 'string' }, rounds: { type: 'string', default: '3' }, frames: { type: 'string', default: '60' },
    w: { type: 'string', default: '1920' }, h: { type: 'string', default: '1080' },
    ablate: { type: 'boolean', default: false }, uncapped: { type: 'boolean', default: false },
    out: { type: 'string' }, shots: { type: 'string' }, list: { type: 'boolean', default: false },
  },
});
const W = +opt.w, H = +opt.h, ROUNDS = +opt.rounds, FRAMES = +opt.frames;
const BASE = (process.env.HC_URL ?? 'http://localhost:5173').replace(/\/$/, '');

// ---- 畫面 ----
const preset = (id) => { const p = buildPreset(id); return encodeConfigHash({ init: p.init, params: p.params, observer: p.observer, preset: id }); };
const CHAOS = preset('chaotic_era'), THREE_SUNS = preset('three_suns');
// t：推進到的模擬時間；look：[方位角, 仰角]（度）、'sun' 最高的太陽、'torch' 洞門火炬
// 地表的推演照常進行但降到千分之一速：天空與陰影每幀都更新，畫面停在同一時刻。推演本身的 CPU 成本因此看太空視角（1× 速）
const ground = (title, cfg, t, look) => ({ title, kind: 'sim', query: 'scene=simulator&view=ground', hash: `cfg=${cfg}`, t, look });
const film = (title, frame) => ({ title, kind: 'hc', query: 'scene=human_computer', frame });
const record = (title, frame, mb) => ({ title, kind: 'record', query: `scene=human_computer&record&w=${W}&h=${H}&mb=${mb}`, frame });
const VIEWS = {
  sim_space: { title: '模擬器・太空視角（1× 推演）', kind: 'sim', query: 'scene=simulator', hash: `cfg=${CHAOS}`, t: 6 },
  ground_day: ground('模擬器・地表白天', CHAOS, 1.28, [40, 2]),
  ground_night_snow: ground('模擬器・地表夜晚（降雪＋火炬）', CHAOS, 4.26, 'torch'),
  ground_chaos: ground('模擬器・地表亂紀元（三日凌空）', THREE_SUNS, 0.55, 'sun'),
  hc_far: film('人列計算機・遠景（f1650）', 1650),
  hc_rim: film('人列計算機・越肩全陣（f720，即時，無景深）', 720),
  hc_near: { title: '人列計算機・近景軍陣（自由視角「陣中」，全陣運算）', kind: 'hc', query: 'scene=human_computer', place: 'ranks' },
  hc_cavalry: film('人列計算機・騎兵奔馳（f2760）', 2760),
  rec_dof: record('錄影・越肩全陣（f720，景深，8 子幀）', 720, 8),
  rec_cavalry: record('錄影・騎兵（f2760，16 子幀）', 2760, 16),
};
if (opt.list) { for (const [k, v] of Object.entries(VIEWS)) console.log(k.padEnd(18), v.title); process.exit(0); }
const names = opt.views ? opt.views.split(',') : Object.keys(VIEWS);
for (const n of names) if (!VIEWS[n]) throw new Error(`未知畫面 ${n}（可用：${Object.keys(VIEWS)}）`);

// 對照實驗：關掉一部分工作，量 burst 差多少，作為最佳化收益的上限。on(D) 在頁面內執行，回傳還原函式
// 岩石的影子由另外的代理網格 RockShadow（rock_shadow_gpu.js）畫，要一起關
const ABLATE = {
  sim: {
    '岩石不投影': () => window.__P.noCast(window.__P.meshes((o) => o.isInstancedMesh || o.name === 'RockShadow')),
    '地形不投影': () => window.__P.noCast(window.__P.meshes((o) => o.name === 'GroundChunk')),
    '完全沒有投影物': () => window.__P.noCast(window.__P.meshes(() => true)),
    '隱藏岩石': () => window.__P.hide(window.__P.meshes((o) => o.isInstancedMesh || o.name === 'RockShadow')),
    '隱藏地形': () => window.__P.hide(window.__P.meshes((o) => o.name === 'GroundChunk')),
    '隱藏天空': (D) => window.__P.hide([D.ground.sky.dome]),
    '隱藏雪、火與蒸氣': () => window.__P.hide(window.__P.all((o) => o.isPoints || o.isSprite)),
    '隱藏建築': () => window.__P.hide(window.__P.meshes((o) => o.castShadow && !o.isInstancedMesh && o.name !== 'RockShadow' && o.name !== 'GroundChunk')),
    '不更新環境光': (D) => { const e = D.ground.opts.envEvery; D.ground.opts.envEvery = 1e9; return () => { D.ground.opts.envEvery = e; }; },
    // 更新幀的成本 = 「不更新環境光」省的 − 這一項（負值）；整幀的差，含沒有 timestamp 的 copy 與送出指令
    '每幀都更新環境光': (D) => { const e = D.ground.opts.envEvery; D.ground.opts.envEvery = 1; return () => { D.ground.opts.envEvery = e; }; },
    '關閉 bloom': (D) => { D.ground.bloom.enabled = false; return () => { D.ground.bloom.enabled = true; }; },
  },
  hc: {
    '隱藏遠景 DDA': (D) => window.__P.hide([D.army.far]),
    '隱藏近景士兵': (D) => window.__P.hide([D.army.near]),
    '近景士兵不投影': (D) => window.__P.noCast(D.army.near.children),
    '隱藏騎兵與揚塵': (D) => window.__P.hide([D.cavalry.group]),
    '隱藏城樓與鼓樓': (D) => window.__P.hide(window.__P.meshes((o) => o.renderOrder > -1 && o.renderOrder < 0)),
    '隱藏地面': (D) => window.__P.hide([D.army.ground]),
    '隱藏草石': (D) => window.__P.hide([D.groundDetail.group]),
    '完全沒有投影物': (D) => window.__P.noCast(window.__P.meshes((o) => o.castShadow)),
    '關閉 bloom': (D) => { D.bloom.enabled = false; return () => { D.bloom.enabled = true; }; },
  },
};

// ---- 頁面端 ----
function install() {
  const P = window.__P = { on: false, hold: false, frame: 0, cpu: [], passes: [], stack: [], counting: null, topology: new WeakMap(), created: 0, parked: [], at: [] };
  const raf = window.requestAnimationFrame.bind(window);
  P.raf = raf;
  // 包住動畫迴圈：記錄每幀主執行緒時間；hold 時把回呼停住，讓 burst 獨占 GPU。
  // 同一個畫面更新有兩個回呼（shell 的 tick 與 three 推進 frameId 的內部迴圈），時間戳相同的算同一幀
  let last = null;
  window.requestAnimationFrame = (cb) => raf(function run(t) {
    if (P.hold) { P.parked.push(cb); return; }
    P.begin(t); try { cb(t); } finally { P.end(); }
  });
  let t0 = 0;
  P.begin = (t) => {
    if (P.on && (t === undefined || t !== last)) { P.cpu.push(0); P.at.push(performance.now()); P.frame = P.cpu.length - 1; last = t; }
    t0 = performance.now();
  };
  P.end = () => { if (P.on && P.cpu.length) P.cpu[P.cpu.length - 1] += performance.now() - t0; };
  // 在 hold 狀態下畫一幀。自由視角（free）沒有 renderFrame 可用（它一律走電影鏡頭）：直接呼叫停住的動畫回呼，它們登記的下一輪先收起來
  P.draw = (f, free) => {
    if (!free) { window.trisolaris.renderFrame(f); return; }
    const now = performance.now(), cbs = P.parked.splice(0), held = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => P.parked.push(cb);
    try { for (const cb of cbs) cb(now); } finally { window.requestAnimationFrame = held; }
  };
  P.pause = async () => { P.hold = true; await new Promise((ok) => setTimeout(ok, 50)); };
  P.release = () => { P.hold = false; for (const cb of P.parked.splice(0)) window.requestAnimationFrame(cb); };

  for (const n of ['createRenderPipeline', 'createRenderPipelineAsync']) {
    const make = GPUDevice.prototype[n];
    GPUDevice.prototype[n] = function (d) {
      P.created++;
      const note = (p) => { P.topology.set(p, [d.primitive?.topology ?? 'triangle-list', d.label ?? '']); return p; }, r = make.call(this, d);
      return r instanceof Promise ? r.then(note) : note(r);
    };
  }

  // ---- 每個 pass 的 timestamp
  const SIZE = 4096;
  let sets = [];
  P.arm = () => { for (const s of sets) s.set.destroy(); sets = []; P.passes = []; P.cpu = []; P.at = []; P.frame = 0; last = null; P.on = true; };
  const slot = (device) => {
    let s = sets.at(-1);
    if (!s || s.n + 2 > SIZE) sets.push(s = { set: device.createQuerySet({ type: 'timestamp', count: SIZE }), n: 0 });
    const k = s.n; s.n += 2;
    return { set: s, k };
  };
  for (const n of ['beginRenderPass', 'beginComputePass']) {
    const begin = GPUCommandEncoder.prototype[n];
    GPUCommandEncoder.prototype[n] = function (d = {}) {
      const name = P.stack.at(-1) ?? d.label ?? '', msaa = [...(d.colorAttachments ?? [])].some((a) => a?.resolveTarget);
      let desc = d;
      if (P.on && P.device) {
        const { set, k } = slot(P.device);
        P.passes.push({ frame: P.frame, name, msaa, compute: n === 'beginComputePass', set, k });
        desc = { label: d.label, colorAttachments: d.colorAttachments, depthStencilAttachment: d.depthStencilAttachment, occlusionQuerySet: d.occlusionQuerySet,
          timestampWrites: { querySet: set.set, beginningOfPassWriteIndex: k, endOfPassWriteIndex: k + 1 } };
      }
      const pass = begin.call(this, desc);
      if (P.counting) P.counting.passes.set(pass, P.counting.row(name, msaa));
      return pass;
    };
  }
  P.disarm = async () => {
    P.on = false;
    const enc = P.device.createCommandEncoder(), out = [];
    for (const s of sets) {
      const bytes = s.n * 8, a = P.device.createBuffer({ size: bytes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
      s.buf = P.device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      enc.resolveQuerySet(s.set, 0, s.n, a, 0);
      enc.copyBufferToBuffer(a, 0, s.buf, 0, bytes);
    }
    P.device.queue.submit([enc.finish()]);
    let origin = null;
    for (const s of sets) { await s.buf.mapAsync(GPUMapMode.READ); s.t = new BigUint64Array(s.buf.getMappedRange()); }
    for (const p of P.passes) { const b = p.set.t[p.k]; if (b && (origin === null || b < origin)) origin = b; }
    for (const p of P.passes) {
      const b = p.set.t[p.k], e = p.set.t[p.k + 1];
      out.push({ frame: p.frame, name: p.name, msaa: p.msaa, compute: p.compute, b: Number(b - origin) / 1e6, e: Number(e - origin) / 1e6, ok: b > 0n && e >= b });
    }
    for (const s of sets) { s.buf.unmap(); s.buf.destroy(); }
    return { cpu: P.cpu, interval: (P.at.at(-1) - P.at[0]) / (P.at.length - 1), passes: out };
  };

  // ---- 數量：包住一幀的 draw 系列指令
  const E = GPURenderPassEncoder.prototype, pipe = new WeakMap();
  const wrap = (n, f) => { const fn = E[n]; E[n] = function (...a) { if (P.counting) f(this, a); return fn.apply(this, a); }; };
  const add = (pass, verts, inst, args) => {
    const r = P.counting.passes.get(pass);
    if (!r) return;
    const [topology, label] = P.topology.get(pipe.get(pass)) ?? ['triangle-list', '?'];
    const key = label.replace(/^renderPipeline_/, ''), m = r.by[key] ??= { draws: 0, tris: 0 };
    const count = (verts, inst) => { const tris = topology === 'triangle-list' ? verts / 3 * inst : topology === 'triangle-strip' ? (verts - 2) * inst : 0; r.tris += tris; m.tris += tris; };
    r.draws++; m.draws++; r.indirect += !!args; r.pipes.add(pipe.get(pass));
    if (args) P.counting.reads.push({ ...args, count }); else count(verts, inst);
  };
  // indirect 的數量在 GPU 上，同一個緩衝之後還會改寫：當下就複製前兩個參數（頂點或索引數、實例數），幀畫完再讀回。
  // 產生參數的 compute 在這個 render pass 開始前已經送出，複製到的就是這次 draw 用的值
  const indirect = (buffer, offset) => {
    const copy = P.device.createBuffer({ size: 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), enc = P.device.createCommandEncoder();
    enc.copyBufferToBuffer(buffer, offset, copy, 0, 8);
    P.device.queue.submit([enc.finish()]);
    return { copy };
  };
  wrap('setPipeline', (p, [x]) => pipe.set(p, x));
  wrap('draw', (p, [n, i = 1]) => add(p, n, i));
  wrap('drawIndexed', (p, [n, i = 1]) => add(p, n, i));
  wrap('drawIndirect', (p, [b, o]) => add(p, 0, 0, indirect(b, o)));
  wrap('drawIndexedIndirect', (p, [b, o]) => add(p, 0, 0, indirect(b, o)));
  P.count = async (draw) => {
    const rows = [], c = P.counting = { passes: new WeakMap(), row: (name, msaa) => { const r = { name, msaa, draws: 0, tris: 0, indirect: 0, pipes: new Set(), by: {} }; rows.push(r); return r; }, reads: [], bytes: 0, writes: 0 };
    const write = GPUQueue.prototype.writeBuffer;
    GPUQueue.prototype.writeBuffer = function (b, o, d, s, n) { c.writes++; c.bytes += n !== undefined ? n * (ArrayBuffer.isView(d) ? d.BYTES_PER_ELEMENT ?? 1 : 1) : d.byteLength; return write.apply(this, arguments); };
    try { draw(); } finally { P.counting = null; GPUQueue.prototype.writeBuffer = write; }
    for (const { copy, count } of c.reads) { await copy.mapAsync(GPUMapMode.READ); count(...new Uint32Array(copy.getMappedRange())); copy.destroy(); }
    const all = new Set(rows.flatMap((r) => [...r.pipes]));
    return { rows: rows.map(({ pipes, ...r }) => ({ ...r, pipes: pipes.size })), pipelinesUsed: all.size, pipelinesCreated: P.created, writes: c.writes, bytes: c.bytes };
  };

  // ---- 對照實驗用：鎖住 castShadow、visible（場景每幀會自己改寫）
  const pin = (list, key) => { for (const o of list) { const v = o[key]; Object.defineProperty(o, key, { configurable: true, enumerable: true, get: () => false, set() {} }); (o.__pin ??= {})[key] = v; } return () => { for (const o of list) { delete o[key]; o[key] = o.__pin[key]; } }; };
  P.noCast = (list) => pin(list, 'castShadow');
  P.hide = (list) => pin(list, 'visible');
  P.all = (test) => { const out = []; window.trisolaris.debug.scene.traverse((o) => { if (test(o)) out.push(o); }); return out; };
  P.meshes = (test) => P.all((o) => o.isMesh && test(o));
}

// 接上 renderer：記錄目前正在畫的場景或 QuadMesh 的名稱，供 pass 命名
function attach() {
  const P = window.__P, { renderer } = window.trisolaris.debug, draw = renderer._renderScene;
  if (typeof draw !== 'function') throw new Error('three 的 renderer._renderScene 不存在，pass 無法命名：three 改版後要更新這支腳本');
  P.device = renderer.backend.device;
  if (!P.device.features.has('timestamp-query')) throw new Error('這張 GPU 或這個瀏覽器不支援 timestamp-query');
  renderer._renderScene = function (scene, camera, ...a) {
    const rt = this.getRenderTarget(), quad = scene.isQuadMesh && scene.name;
    P.stack.push(scene.name && !quad ? scene.name : quad ? `${quad}${scene.material?.name ? ` (${scene.material.name})` : ''}` : scene.material?.name || rt?.texture?.name || (rt?.isCubeRenderTarget ? 'cube' : rt ? 'target' : 'canvas'));
    try { return draw.call(this, scene, camera, ...a); } finally { P.stack.pop(); }
  };
  // 環境光預濾的 compute 不在任何場景之內，以 compute node 的名稱命名；陰影內的 compute 仍沿用該陰影的名稱
  const compute = renderer.compute;
  renderer.compute = function (nodes, ...a) {
    const name = [nodes].flat()[0]?.name, named = /^Env/.test(name);
    if (named) P.stack.push(name);
    try { return compute.call(this, nodes, ...a); } finally { if (named) P.stack.pop(); }
  };
}

async function setup(v) {
  const T = window.trisolaris, D = T.debug, DEG = Math.PI / 180, $ = (s) => document.querySelector(s);
  if (v.kind === 'sim') {
    if (v.look) $('#speed').replaceChildren(new Option('profile', '0.001', true, true));
    D.advance(Math.max(v.t - D.sim.t, 0.02));
    if (v.look) {
      T.renderFrame(1);   // 讓 groundState 反映推進後的天空
      const cam = D.ground.player.camera, s = D.groundState;
      let [az, el] = Array.isArray(v.look) ? v.look : [0, 0];
      if (v.look === 'sun') { const top = s.sunDir.reduce((a, b) => (b.y > a.y ? b : a)); az = Math.atan2(top.x, -top.z) / DEG; el = 15; }
      if (v.look === 'torch') { const p = D.ground.novelFx.fires.torches[0].sp.position; az = Math.atan2(p.x, -p.z) / DEG; el = 5; }
      cam.position.set(0, D.ground.player.groundAt(0, 50, 0) + 1.65, 0);
      cam.rotation.set(el * DEG, -az * DEG, 0, 'YXZ');
      D.ground.player.enable(cam);
    }
  } else if (v.kind === 'hc') {
    if (v.frame) { $('#play').click(); $('#time').value = v.frame; $('#time').dispatchEvent(new Event('input')); }
    else { $('#mode').click(); $(`[data-p=${v.place}]`).click(); $('#hc-array').click(); }
  }
}

// ---- CPU 剖析的歸類規則：[名稱, 檔名, 函式名]；同一個樣本取呼叫堆疊最內層符合的規則
const MODULES = [
  ['三體積分 nbody.js', /nbody\.js/, /./], ['地平天象 live.js', /live\.js/, /./], ['紀元統計 telemetry.js', /telemetry\.js/, /./],
  ['儀表板與面板 DOM', /dashboard\.js/, /./], ['軌跡頂點 fillTrail', /space_data\.js/, /fillTrail/],
  ['模擬器 index.js 其餘', /simulator\/index\.js/, /./], ['太空舞台 space_gpu.js', /space_gpu\.js/, /./],
  ['地表 applyState 其餘', /ground_gpu\.js/, /./], ['天空 uniform sky_gpu.js', /sky_gpu\.js/, /^(update|setLook|starMatrix|flying|drawnRadius)/],
  ['天空 cube 重畫', /sky_gpu\.js/, /renderCube/], ['環境光預濾', /env_prefilter_gpu\.js/, /./], ['環境光預濾', /three/, /^fromCubemap$/],
  ['雪火蒸氣 novel_fx', /novel_fx_gpu\.js/, /./], ['第一人稱 player.js', /player\.js/, /./],
  ['岩石陰影剔除 rock_shadow_gpu', /rock_shadow_gpu\.js/, /./],
  ['士兵窗口 army.js', /army\.js/, /./], ['騎兵與鼓手 cavalry.js', /cavalry\.js/, /./], ['加法器 circuit.js', /circuit\.js/, /./],
  ['電路區旗子 updateZone', /human_computer\/index\.js/, /^updateZone$/], ['陰影範圍 fitShadow', /human_computer\/index\.js/, /^(fitShadow|visibleExtent)$/],
  ['燈光 updateLights', /human_computer\/index\.js/, /^updateLights$/], ['人列 index.js 其餘', /human_computer\/index\.js/, /./],
  ['部件標籤 labels.js', /labels\.js/, /./], ['分鏡 shots.js', /shots\.js/, /./], ['播放介面 shell.js', /shell\.js/, /./],
  ['render：陰影', /three/, /^updateShadow$/], ['render：bloom', /BloomNode/, /./],
  ['render：主場景與後製', /post_gpu\.js/, /./],
];
const STAGES = [
  ['場景遍歷與剔除', /^project$/], ['矩陣 updateMatrixWorld', /^updateMatrixWorld$/], ['排序', /^sort$/],
  ['節點 uniform 更新', /^(updateForRender|updateBefore|updateAfter|updateNode|updateBeforeNode)$/],
  ['綁定與上傳 bindings', /^(_update|updateSharedForRender|_updateBindings|_updateGroup|updateBinding|writeBuffer)$/],
  ['render object 查找', /^(get|getChainMap|getForRender|getDynamicCacheKey|getMaterialCacheKey|getCacheKey|needsRefresh)$/],
  ['draw 編碼', /^(draw|_draw)$/], ['pass 開始與送出', /^(beginRender|finishRender|submit)$/],
  ['物件迴圈其餘', /^(_renderObjects|renderObject|_renderObjectDirect|_renderTransparents)$/], ['render 其餘', /^(_renderScene|render)$/],
];
function breakdown(profile) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const info = new Map();
  const of = (id) => {
    if (info.has(id)) return info.get(id);
    const { functionName: f, url } = byId.get(id).callFrame, up = parent.has(id) ? of(parent.get(id)) : { module: null, stage: null };
    const native = f === '(garbage collector)' ? '垃圾回收' : null;
    const mod = native ?? MODULES.find(([, file, fn]) => file.test(url) && fn.test(f))?.[0];
    const isThree = /three/.test(url), stage = (isThree || !url) ? STAGES.find(([, fn]) => fn.test(f))?.[0] : null;
    const r = { module: mod ?? up.module, stage: stage && (up.stage || /^(_renderScene|render)$/.test(f)) ? stage : isThree || !url ? up.stage : null };
    info.set(id, r);
    return r;
  };
  const modules = {}, stages = {}, self = {};
  let total = 0;
  profile.samples.forEach((id, k) => {
    const dt = (profile.timeDeltas[k + 1] ?? 0) / 1000, n = byId.get(id), f = n.callFrame.functionName;
    if (f === '(idle)' || f === '(program)') return;   // 主執行緒沒有 JS 在跑
    const r = of(id);
    if (!r.module) return;                             // 腳本自己的工作、計時回呼以外的東西
    total += dt;
    modules[r.module] = (modules[r.module] ?? 0) + dt;
    if (r.stage) stages[r.stage] = (stages[r.stage] ?? 0) + dt;
    const key = `${f || '(anonymous)'} ${n.callFrame.url.split('/').pop().replace(/\?.*/, '')}`;
    self[key] = (self[key] ?? 0) + dt;
  });
  return { modules, stages, self, total };
}

// ---- 統計 ----
const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return !s.length ? 0 : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mapMedian = (list) => Object.fromEntries([...new Set(list.flatMap(Object.keys))].map((k) => [k, median(list.map((x) => x[k] ?? 0))]));
// pass 名稱歸類；陰影依燈的編號（CSM 各層依序建立）編成第 1、2…層
function grouper(all) {
  const id = (n) => +(/ID (\d+)/.exec(n)?.[1] ?? 0), lights = [...new Set(all.filter((n) => /^Shadow Map/.test(n)).map(id))].sort((a, b) => a - b);
  return ({ name, msaa, compute }) => {
    if (/^Shadow Map/.test(name)) return `陰影${lights.length > 1 ? ` cascade ${lights.indexOf(id(name))}` : ''}${compute ? '（compute 剔除）' : ''}`;
    if (/PMREM|cube|pmrem|^Env/i.test(name)) return '環境光（天空 cube＋預濾）';
    if (compute) return `compute ${name}`;
    if (/^Bloom/.test(name)) return 'bloom（12 pass）';
    if (/RTT/.test(name)) return '景深 DOF';
    if (/Motion Blur/.test(name)) return '運動模糊累積';
    if (/Render Pipeline/.test(name)) return 'lens 與 tone mapping';
    if (msaa) return '主場景（4× MSAA）';
    return name === 'canvas' ? '標籤疊畫' : `其他（${name}）`;
  };
}
function gpuStats({ cpu, passes }, group) {
  const bad = passes.filter((p) => !p.ok).length, sorted = passes.filter((p) => p.ok).sort((a, b) => a.e - b.e);
  const covered = [];   // 已算過的時段，互不重疊、由早到晚
  const frames = new Map();
  for (const p of sorted) {
    // 較晚開始的短 pass 可能先結束（夾在兩個 render pass 之間的 compute），所以要扣掉實際重疊，不能只從上一個結束時間起算
    let own = p.e - p.b, from = p.b;
    while (covered.length && covered.at(-1)[1] > p.b) { const [b, e] = covered.pop(); own -= e - Math.max(b, p.b); from = Math.min(from, b); }
    covered.push([from, p.e]);
    const f = frames.get(p.frame) ?? frames.set(p.frame, { own: {}, raw: {}, named: {}, busy: 0 }).get(p.frame), g = group(p);
    f.own[g] = (f.own[g] ?? 0) + own; f.raw[g] = (f.raw[g] ?? 0) + p.e - p.b; f.named[p.name] = (f.named[p.name] ?? 0) + own; f.busy += own;
  }
  // 環境光每 3 幀才更新一次：這種 pass 取平均才是每幀成本，其餘取中位數
  const rows = [...frames.values()], keys = [...new Set(rows.flatMap((r) => Object.keys(r.own)))];
  const stat = (get, k) => { const v = rows.map((r) => get(r)[k] ?? 0); return v.filter((x) => x > 0).length < rows.length * 0.9 ? v.reduce((a, b) => a + b, 0) / v.length : median(v); };
  return {
    cpu: median(cpu), busy: rows.reduce((a, r) => a + r.busy, 0) / rows.length, bad,
    own: Object.fromEntries(keys.map((k) => [k, stat((r) => r.own, k)])), raw: Object.fromEntries(keys.map((k) => [k, stat((r) => r.raw, k)])),
    named: Object.fromEntries([...new Set(rows.flatMap((r) => Object.keys(r.named)))].map((k) => [k, rows.reduce((a, r) => a + (r.named[k] ?? 0), 0) / rows.length])),
  };
}

// ---- 執行 ----
const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  // enable-webgpu-developer-features：timestamp 不再量化成 100 µs；LocalNetworkAccessChecks：下面改寫過標頭的頁面會被擋掉 vite 的 WebSocket
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgpu-developer-features', '--disable-features=LocalNetworkAccessChecks',
    ...(opt.uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [])],
});
const system = await browser.newBrowserCDPSession();
const gpuProcess = async () => (await system.send('SystemInfo.getProcessInfo')).processInfo.find((p) => /gpu/i.test(p.type))?.cpuTime ?? NaN;
const problems = [], report = {};
if (opt.shots) mkdirSync(opt.shots, { recursive: true });

async function profileView(name) {
  const v = VIEWS[name], page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(300000);
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`${name}: ${m.text()}`); });
  // 跨來源隔離的頁面，performance.now() 的解析度才有 5 µs（否則 100 µs）
  await page.route((u) => u.pathname === '/', async (r) => { const res = await r.fetch(); await r.fulfill({ response: res, headers: { ...res.headers(), 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' } }); });
  await page.addInitScript(install);
  await page.goto(`${BASE}/?${v.query}${v.hash ? `#${v.hash}` : ''}`);
  await page.waitForFunction(() => document.body.dataset.backendError || (document.body.classList.contains('ready') && window.trisolaris), null, { polling: 100 });
  const failed = await page.evaluate(() => document.body.dataset.backendError);
  if (failed) throw new Error(failed);
  await page.evaluate(attach);
  await page.evaluate(setup, v);
  const rec = v.kind === 'record';
  if (rec) await page.evaluate(() => window.__P.pause());   // 錄影沒有播放迴圈，three 的內部迴圈也停住，只剩 renderFrame
  const frames = rec ? Math.max(Math.round(FRAMES / 10), 4) : FRAMES;
  // 一幀：錄影模式直接指定影格並等 GPU 完成；即時模式由頁面自己的動畫迴圈驅動
  const runFrames = (n) => page.evaluate(async ({ n, f }) => {
    const P = window.__P, T = window.trisolaris;
    if (f) { for (let i = 0; i < n; i++) { P.begin(); T.renderFrame(f); P.end(); await T.gpuSync(); } return; }
    await new Promise((ok) => { let k = 0; const step = () => (k++ >= n ? ok() : P.raf(step)); P.raf(step); });
  }, { n, f: rec ? v.frame : 0 });
  await runFrames(rec ? 3 : 120);   // 著色器編譯、曝光與環境光就緒
  await page.waitForTimeout(1000);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
  const raws = [], cpus = [], burst = [], wall = [], gpuCpu = [];
  const free = !!v.place, frame = v.frame ?? 1;
  const burstOnce = (n) => page.evaluate(async ({ n, f, free, rec }) => {
    const P = window.__P, T = window.trisolaris;
    await P.pause();
    await T.gpuSync();
    const t = performance.now();
    for (let i = 0; i < n; i++) P.draw(f, free);
    await T.gpuSync();
    const ms = (performance.now() - t) / n;
    if (!rec) P.release();
    return ms;
  }, { n, f: frame, free, rec });
  for (let r = 0; r < ROUNDS; r++) {
    const g0 = await gpuProcess();
    await page.evaluate(() => window.__P.arm());
    await runFrames(frames);
    const data = await page.evaluate(() => window.__P.disarm());
    wall.push(data.interval);
    gpuCpu.push((await gpuProcess() - g0) * 1000 / data.cpu.length);
    raws.push(data);
    await page.evaluate(() => { window.__P.cpu = []; window.__P.passes = []; });
    await cdp.send('Profiler.start');
    await runFrames(frames);
    const { profile } = await cdp.send('Profiler.stop');
    cpus.push(breakdown(profile));
    burst.push(await burstOnce(rec ? 3 : 30));
  }
  const group = grouper(raws.flatMap((d) => d.passes.map((p) => p.name)));
  const gpu = raws.map((d) => gpuStats(d, group)), cpu = median(gpu.map((g) => g.cpu));
  const scaled = (pick) => mapMedian(cpus.map((c) => Object.fromEntries(Object.entries(pick(c)).map(([k, x]) => [k, x / c.total * cpu]))));
  // 環境光每 3 幀更新一次，所以即時模式連數 3 幀取平均
  const counted = rec ? 1 : 3;
  const counts = await page.evaluate(async ({ f, free, n }) => {
    const P = window.__P;
    await P.pause();
    const r = await P.count(() => { for (let i = 0; i < n; i++) P.draw(f, free); });
    P.release();
    return r;
  }, { f: frame, free, n: counted });
  for (const k of ['writes', 'bytes']) counts[k] = Math.round(counts[k] / counted);
  for (const r of counts.rows) for (const m of [r, ...Object.values(r.by)]) { m.draws /= counted; m.tris /= counted; }
  const pass = {};
  for (const r of counts.rows) {
    const p = pass[group(r)] ??= { passes: 0, draws: 0, tris: 0, by: {} };
    p.passes += 1 / counted; p.draws += r.draws; p.tris += r.tris;
    for (const [k, m] of Object.entries(r.by)) { const b = p.by[k] ??= { draws: 0, tris: 0 }; b.draws += m.draws; b.tris += m.tris; }
  }
  const row = report[name] = {
    title: v.title, cpu, cpuRounds: gpu.map((g) => g.cpu), busy: median(gpu.map((g) => g.busy)), busyRounds: gpu.map((g) => g.busy), wall: median(wall),
    gpuProcessCpu: median(gpuCpu), burst: median(burst), burstRounds: burst, badTimestamps: gpu.reduce((a, g) => a + g.bad, 0),
    gpu: mapMedian(gpu.map((g) => g.own)), gpuRaw: mapMedian(gpu.map((g) => g.raw)), gpuNamed: mapMedian(gpu.map((g) => g.named)),
    modules: scaled((c) => c.modules), stages: scaled((c) => c.stages), self: scaled((c) => c.self), cpuScale: cpu / median(cpus.map((c) => c.total / frames)),
    draws: counts.rows.reduce((a, r) => a + r.draws, 0), tris: counts.rows.reduce((a, r) => a + r.tris, 0),
    pipelinesUsed: counts.pipelinesUsed, pipelinesCreated: counts.pipelinesCreated, writes: counts.writes, bytes: counts.bytes, pass,
  };
  if (opt.ablate && !rec) {
    const list = ABLATE[v.kind], onGround = v.kind !== 'sim' || v.look;   // 太空視角沒有可關的重工作
    row.ablate = {};
    for (const [label, on] of onGround ? Object.entries(list) : []) {
      const diff = [];
      for (let r = 0; r < ROUNDS; r++) {
        const base = await burstOnce(20);
        await page.evaluate(`window.__undo = (${on})(window.trisolaris.debug)`);
        await burstOnce(3);
        const off = await burstOnce(20);
        await page.evaluate(() => { window.__undo(); });
        await burstOnce(3);
        diff.push(base - off);
      }
      row.ablate[label] = { ms: median(diff), rounds: diff };
    }
  }
  if (opt.shots) await page.screenshot({ path: `${opt.shots}/${name}.png` });
  await page.close();
  return row;
}

const f2 = (x) => (x ?? 0).toFixed(2), table = (o, min = 0.02) => Object.entries(o).filter(([, x]) => x >= min).sort((a, b) => b[1] - a[1]);
console.log(`=== ${W}x${H} dpr 1，${opt.uncapped ? '不限幀' : '限幀'}，${ROUNDS} 輪 × ${FRAMES} 幀，中位數（ms／幀）===`);
for (const name of names) {
  const r = await profileView(name);
  console.log(`\n--- ${name}：${r.title}`);
  console.log(`CPU ${f2(r.cpu)}（各輪 ${r.cpuRounds.map(f2).join(' ')}）  GPU busy ${f2(r.busy)}（${r.busyRounds.map(f2).join(' ')}）  幀間隔 ${f2(r.wall)}  burst ${f2(r.burst)}（${r.burstRounds.map(f2).join(' ')}）  GPU 程序 CPU ${f2(r.gpuProcessCpu)}`);
  console.log(`draw ${Math.round(r.draws)}  三角形 ${(r.tris / 1e6).toFixed(2)} M  pipeline 本幀 ${r.pipelinesUsed}／已建 ${r.pipelinesCreated}  writeBuffer ${r.writes} 次 ${(r.bytes / 1024).toFixed(0)} KiB  無效 timestamp ${r.badTimestamps}`);
  console.log('  GPU pass                      獨占    raw   draw   三角形 M');
  for (const [k, x] of table(r.gpu, 0)) console.log(`  ${k.padEnd(26)} ${f2(x).padStart(6)} ${f2(r.gpuRaw[k]).padStart(6)} ${String(Math.round(r.pass[k]?.draws ?? 0)).padStart(6)} ${((r.pass[k]?.tris ?? 0) / 1e6).toFixed(3).padStart(8)}`);
  console.log(`  CPU 模組（scale ${f2(r.cpuScale)}）：${table(r.modules).map(([k, x]) => `${k} ${f2(x)}`).join('；')}`);
  console.log(`  render 內部：${table(r.stages).map(([k, x]) => `${k} ${f2(x)}`).join('；')}`);
  if (r.ablate) for (const [k, a] of Object.entries(r.ablate)) console.log(`  關掉「${k}」省 ${f2(a.ms)}（${a.rounds.map(f2).join(' ')}）`);
}
await browser.close();
if (opt.out) writeFileSync(opt.out, JSON.stringify({ W, H, ROUNDS, FRAMES, uncapped: opt.uncapped, report, problems }, null, 1));
for (const p of new Set(problems)) console.log(`[console error] ${p}`);
process.exitCode = problems.length ? 1 : 0;
