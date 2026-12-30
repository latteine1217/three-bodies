// 人列計算機的互動測試（需先開 vite dev server）：切自由視角、面板下令、準星點選輸入兵、在方陣中行走的碰撞。
// 用法：node scripts/test_hc_interact.mjs
import { chromium } from 'playwright';

const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await b.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(`[http ${r.status()}] ${r.url()}`); });
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await page.goto(`${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=human_computer`);
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
// dev server 的原始碼在測試途中改變時，Vite 會重新載入整頁：場景回到電影鏡頭開頭，之後的檢查全部失真（像是加法器不收斂）。直接中止並說明
page.on('framenavigated', (f) => {
  if (f !== page.mainFrame()) return;
  console.log('ABORT  測試途中頁面重新載入（dev server 的原始碼被修改？），結果無效，請重跑');
  process.exit(2);
});

console.log('=== 電影鏡頭 ===');
check(await page.$eval('#hc-panel', (e) => e.classList.contains('off')), '電影鏡頭時面板停用');
check((await page.textContent('#title')) === '三體遊戲・人列計算機', '標題');
// 太空／地面切換與推演沙盒是亂紀元專用（index.html 共用同一份標記）；按 V 也不可切換
const ceUi = () => page.evaluate(() => ['#view-toggle', '#space-tools', '#space-help', '#sandbox-open', '#sandbox']
  .filter((s) => getComputedStyle(document.querySelector(s)).display !== 'none').concat([...document.body.classList].filter((c) => ['has-view', 'space', 'sandbox'].includes(c))));
await page.keyboard.press('KeyV');
await sleep(400);
check((await ceUi()).length === 0, `不顯示亂紀元的太空視角、沙盒按鈕（電影鏡頭，按 V 之後：${(await ceUi()).join('、') || '無'}）`);

console.log('=== 自由視角與面板下令 ===');
await page.keyboard.press('KeyC');
await sleep(300);
check(await page.evaluate(() => document.body.classList.contains('free')), '按 C 切到自由視角');
check(!(await page.$eval('#hc-panel', (e) => e.classList.contains('off'))), '自由視角時面板可操作');
check((await ceUi()).length === 0, `自由視角也不顯示亂紀元的按鈕（${(await ceUi()).join('、') || '無'}）`);
await page.click('[data-p=front]');
await page.selectOption('#hc-tau', '0.1');
await page.fill('#hc-a', '200');
await page.fill('#hc-b', '100');
await page.click('#hc-order');
const t0 = Date.now();
await page.waitForFunction(() => window.trisolaris.debug.sim().readAdder() === 300, null, { timeout: 60000, polling: 200 })
  .then(() => check(true, `200 + 100 = 300（實際時間 ${((Date.now() - t0) / 1000).toFixed(1)} s，τ = 0.1）`))
  .catch(async () => check(false, `200 + 100 未在 60 s 內算出 300（目前 ${await page.evaluate(() => window.trisolaris.debug.sim().readAdder())}）`));
await sleep(600);
check((await page.textContent('#clock')).includes('200 + 100 = 300'), 'HUD 顯示算式與結果');
check((await page.textContent('#hc-out')) === '11001000 + 01100100 = 100101100', '面板顯示二進位結果');

console.log('=== 準星點選輸入兵 ===');
// 鏡頭放在 bit 3 的 a 輸入兵南方 4 m、眼高 1.7 m，對準它的胸口後點選：A 應從 200 變成 200 ^ 8 = 192
const picked = await page.evaluate(() => {
  const d = window.trisolaris.debug;
  const id = d.layout.inputs.a[3][1];
  const p = d.cellWorld(id);
  d.player.disable();
  d.camera.position.set(p.x, 1.7, p.z + 4);
  d.camera.lookAt(p.x, 1.1, p.z);
  d.camera.updateMatrixWorld();
  return { want: id, got: d.pickSoldier(), clicked: d.clickSoldier(), a: d.live.a };
});
check(picked.got === picked.want, `準星選到 a[3] 的輸入兵（cell ${picked.got}，預期 ${picked.want}）`);
check(picked.a === 192, `點選後 A = ${picked.a}（預期 192）`);
check((await page.inputValue('#hc-a')) === '192', '面板 A 同步為 192');
await page.waitForFunction(() => window.trisolaris.debug.sim().readAdder() === 292, null, { timeout: 60000, polling: 200 })
  .then(() => check(true, '重新傳令後收斂到 192 + 100 = 292'))
  .catch(() => check(false, '未收斂到 292'));

// 鏡頭放在輸入兵南方 0.6 m（兩排之間）、眼高 1.7 m，對準胸口點選
const click = (id) => page.evaluate((id) => {
  const d = window.trisolaris.debug, p = d.cellWorld(id);
  d.player.disable();
  d.camera.position.set(p.x, 1.7, p.z + 0.6);
  d.camera.lookAt(p.x, 1.1, p.z);
  d.camera.updateMatrixWorld();
  return d.clickSoldier();
}, id);
const layoutIds = await page.evaluate(() => { const L = window.trisolaris.debug.layout; return { cin: L.inputs.cin, a0: L.inputs.a[0][0] }; });
// #clock 在下一個 animation frame 才更新
const clock = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(
  () => r(document.querySelector('#clock').textContent)))));
const settle = (sum) => page.waitForFunction((sum) => document.querySelector('#clock').textContent.endsWith(`= ${sum}`), sum, { timeout: 60000, polling: 200 })
  .then(() => true, () => false);

console.log('=== 進位與新命令（review 3、2）===');
check((await click(layoutIds.cin)) === layoutIds.cin, '點選進位兵');
check((await clock()).includes('192 + 100 + 1 = …'), `點進位後 HUD 立即顯示新算式且結果待定：${await clock()}`);
check(await settle(293), '收斂到 192 + 100 + 1 = 293');
check((await page.textContent('#hc-out')).includes(' + 1 = '), `面板列出進位項：${await page.textContent('#hc-out')}`);
await page.fill('#hc-a', '1');
await page.fill('#hc-b', '1');
await page.click('#hc-order');
check((await clock()).endsWith('1 + 1 + 1 = …'), `新命令下達後不沿用舊答案：${await clock()}`);
check(await settle(3), '收斂到 1 + 1 + 1 = 3');

console.log('=== 回到電影鏡頭再接手（review 1、4）===');
await page.evaluate(() => { const b = document.querySelector('#play'); if (b.textContent === '暫停') b.click(); });
await page.$eval('#time', (el) => { el.value = 1561; el.oninput(); });
await page.keyboard.press('KeyC');
await sleep(500);
check(await page.evaluate(() => !document.body.classList.contains('free')), '回到電影鏡頭');
check((await clock()).includes('181 + 107 = 288'), `電影第 1561 幀重播腳本：${await clock()}`);
await page.keyboard.press('KeyC');
await sleep(300);
check((await page.inputValue('#hc-a')) === '181' && (await page.inputValue('#hc-b')) === '107', '接手時面板同步為腳本的 181、107');
check((await click(layoutIds.a0)) === layoutIds.a0, '接手後點選 a[0]');
check(await settle(287), `點 a[0] 後收斂到 180 + 107 = 287：${await clock()}`);

console.log('=== 放旗後第一次就點兵（review 5）===');
await page.click('#hc-reset');
check((await click(layoutIds.a0)) === layoutIds.a0, '放旗後點選 a[0]');
check(await settle(288), `整組下令，收斂到 181 + 107 = 288：${await clock()}`);

console.log('=== 奔跑不穿過士兵（review 6）===');
const sprint = await page.evaluate(() => {
  const d = window.trisolaris.debug, p = d.player, c = d.grid.center(2792, 25);
  p.enable(d.camera);
  p.feet.set(c.x, 0, c.z + 0.6);
  d.camera.quaternion.identity();   // 朝北（−Z）
  p.keys.clear(); p.keys.add('KeyW'); p.keys.add('ShiftLeft');
  let near = Infinity;
  for (let k = 0; k < 10; k++) { p.update(0.06); near = Math.min(near, Math.hypot(p.feet.x - c.x, p.feet.z - c.z)); }
  p.keys.clear();
  return near;
});
check(sprint >= 0.38, `以 dt = 0.06 s 朝士兵奔跑，最近距離 ${sprint.toFixed(2)} m`);

console.log('=== 方陣中的行進距離與上下樓眼高（review sim-freeview 1、5）===');
// 8 個起點 × 24 個方向，固定 dt 奔跑／步行 3 s 的平均位移。基準是加入加減速之前的版本（瞬間全速）在同一組起點的結果；
// 容許差 10%：起步加速本身少走 v·0.1 s（奔跑 1.4 m = 4%），其餘是繞過士兵時轉向的延遲。繞開後改寫速度的版本為 25.0 m，會失敗
const ranks = await page.evaluate(() => {
  const d = window.trisolaris.debug, p = d.player, cam = d.camera.clone(), out = {};
  for (const [name, keys] of [['run', ['KeyW', 'ShiftLeft']], ['walk', ['KeyW']]]) {
    let sum = 0;
    for (let s = 0; s < 8; s++) for (let a = 0; a < 24; a++) {
      cam.position.set(-300 + s * 83.3, 1.7, 2400 + (s % 4) * 97.7);
      cam.rotation.set(0, (a + 0.37) * Math.PI / 12, 0, 'YXZ');
      p.enable(cam);
      for (const k of keys) p.keys.add(k);
      const x = p.feet.x, z = p.feet.z;
      for (let k = 0; k < 180; k++) p.update(1 / 60);
      sum += Math.hypot(p.feet.x - x, p.feet.z - z) / 192;
    }
    out[name] = sum;
  }
  // 大階梯奔跑：眼睛相對於腳的高度（站立 1.7 m）
  const eye = [9, -9], track = () => { const e = p.camera.position.y - p.feet.y; eye[0] = Math.min(eye[0], e); eye[1] = Math.max(eye[1], e); };
  for (const [y, z, yaw] of [[1.7, 3337.5, 0], [29.8, 3287, Math.PI]]) {
    cam.position.set(0, y, z);
    cam.rotation.set(0, yaw, 0, 'YXZ');
    p.enable(cam);
    p.keys.add('KeyW'); p.keys.add('ShiftLeft');
    for (let k = 0; k < 240 && (yaw || p.feet.z > 3286); k++) { p.update(1 / 60); track(); }
  }
  p.disable();
  return { ...out, eye };
});
for (const [k, name, base] of [['run', '奔跑', 34.24], ['walk', '步行', 9.81]])
  check(ranks[k] >= 0.9 * base, `方陣中${name} 3 s 平均前進 ${ranks[k].toFixed(1)} m（基準 ${base} m，需 ≥ ${(0.9 * base).toFixed(1)}）`);
check(ranks.eye[0] >= 1.4 && ranks.eye[1] <= 2, `奔跑上下大階梯，眼高在腳上 ${ranks.eye[0].toFixed(2)}~${ranks.eye[1].toFixed(2)} m（站立 1.70，需 1.4~2.0）`);

console.log('=== 加法器完成後點示範門（review-fix 1）===');
// HUD、面板與「示範門仍在傳令」要在同一幀取樣；取樣時傳令已結束（幀延遲 > 2τ）就重點一次，否則舊版也會通過
const notGate = await page.evaluate(() => window.trisolaris.debug.layout.demo.find((g) => g.op === 'NOT'));
let demo = null;
for (let k = 0; k < 5 && !demo?.pending; k++) {
  check((await click(notGate.in[0])) === notGate.in[0], '點選 NOT 示範門的輸入兵');
  demo = await page.evaluate((ids) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r({
    pending: window.trisolaris.debug.sim().hasPending((id) => ids.includes(id)),
    clock: document.querySelector('#clock').textContent, era: document.querySelector('#era').textContent,
    out: document.querySelector('#hc-out').textContent,
  })))), [notGate.in[0], notGate.out]);
}
check(demo.pending && demo.clock.endsWith('181 + 107 = 288') && demo.era !== '加法器運算中' && demo.out.endsWith('= 100100000'),
  `示範門傳令中（佇列有示範門事件：${demo.pending}），加法器結果維持 288：${demo.clock}／${demo.out}`);

console.log('=== 沿空走道水平看（review 7）===');
// 奇數尺寸的視口，中央像素的視線正好水平：沿南側走道（j = 5，無人）往西，方盒出口在 3240 m 外、不會碰到地面。
// 應與隱藏遠景時相同（天空）；舊版走滿 160 格後把剩餘權重填成漆甲色
await page.setViewportSize({ width: 1281, height: 721 });
await page.addStyleTag({ content: '#hc-cross { display: none !important; }' });
const centerPixel = async (farVisible) => {
  await page.evaluate((v) => {
    const d = window.trisolaris.debug;
    d.player.disable();
    d.army.far.visible = v;
    d.camera.position.set(0.6, 1.7, 3233.4);
    d.camera.lookAt(-100, 1.7, 3233.4);
  }, farVisible);
  return page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const d = window.trisolaris.debug, gl = d.renderer.getContext(), sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    d.composer.render();   // 同一個 task 內讀回，不需 preserveDrawingBuffer
    const px = new Uint8Array(4);
    gl.readPixels(Math.floor(sz.x / 2), Math.floor(sz.y / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    r({ px: [...px.slice(0, 3)], size: [sz.x, sz.y] });
  }))));
};
const withFar = await centerPixel(true), noFar = await centerPixel(false);
await page.evaluate(() => { window.trisolaris.debug.army.far.visible = true; });
await page.setViewportSize({ width: 1280, height: 720 });
const diff = Math.max(...withFar.px.map((v, k) => Math.abs(v - noFar.px[k])));
check(withFar.size[0] % 2 === 1 && diff <= 4,
  `走道中央像素 ${withFar.px} vs 隱藏遠景 ${noFar.px}（緩衝區 ${withFar.size.join('×')}，差 ${diff}）`);

console.log('=== 方陣中行走與碰撞 ===');
await page.click('[data-p=ranks]');
await sleep(200);
const walk = async (keys, ms) => {
  for (const k of keys) await page.keyboard.down(k);
  const samples = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    samples.push(await page.evaluate(() => {
      const d = window.trisolaris.debug, c = d.camera.position;
      const [i, j] = d.grid.cellOf(c.x, c.z);
      let near = Infinity;
      for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
        if (!d.grid.occupied(i + di, j + dj)) continue;
        const s = d.grid.center(i + di, j + dj);
        near = Math.min(near, Math.hypot(s.x - c.x, s.z - c.z));
      }
      return { x: c.x, z: c.z, near };
    }));
    await sleep(100);
  }
  for (const k of keys) await page.keyboard.up(k);
  return samples;
};
const s1 = await walk(['KeyW'], 3000);
const moved = Math.hypot(s1.at(-1).x - s1[0].x, s1.at(-1).z - s1[0].z);
check(moved > 6, `沿格線走道前進 3 s 移動 ${moved.toFixed(1)} m（步行 4 m/s）`);
const s2 = await walk(['KeyW', 'KeyD'], 3000);
const s3 = await walk(['KeyA'], 2000);
const minNear = Math.min(...[...s1, ...s2, ...s3].map((s) => s.near));
check(minNear > 0.3, `行走全程與最近士兵中心的距離 ≥ ${minNear.toFixed(2)} m（碰撞半徑 0.38 m）`);

console.log('=== 部件分區與總線（hc-zones）===');
// 分區配置的唯一來源是 components.js；這裡直接載入它比對 army.js 的結果。旗色以 army.probe（在 GPU 上跑與算圖相同的
// cellLook 與 occupied）取樣，不另寫一份 JS 版本
const zones = await page.evaluate(async () => {
  const d = window.trisolaris.debug, T = d.THREE;
  const C = await import('/src/scenes/human_computer/components.js');
  const out = {};
  // 總線主幹：沿每條主幹取三處、橫跨整個寬度的格子，以及主幹兩側緊鄰的部件格
  const trunk = [], beside = [];
  for (const { rect: [i0, j0, i1, j1], axis } of C.BUS.trunks) {
    for (const f of [0.2, 0.35, 0.8]) {   // 避開兩條主幹的交叉口
      if (axis === 'j') {
        const j = Math.floor(j0 + (j1 - j0) * f);
        for (let i = i0; i < i1; i++) trunk.push([i, j]);
        beside.push([i0 - 1, j], [i1, j]);
      } else {
        const i = Math.floor(i0 + (i1 - i0) * f);
        for (let j = j0; j < j1; j++) trunk.push([i, j]);
        beside.push([i, j0 - 1], [i, j1]);
      }
    }
  }
  out.trunkN = trunk.length; out.besideN = beside.length;
  out.jsTrunk = trunk.filter(([i, j]) => d.grid.occupied(i, j)).length;
  out.jsBeside = beside.filter(([i, j]) => d.grid.occupied(i, j)).length;
  if (!d.army.probe) { out.err = 'army.probe 不存在'; return out; }
  const pr = d.army.probe(d.renderer, [...trunk, ...beside]);
  out.glTrunk = pr.slice(0, trunk.length).filter((x) => x.occ).length;
  out.glBeside = pr.slice(trunk.length).filter((x) => x.occ).length;

  // 部件貼圖：以 texelFetch 讀回 GPU 上的內容，與 components.js 的 MODULE_MAP 逐格比對
  const tex = d.army.U.uModMap?.value;
  if (tex) {
    const mat = new T.ShaderMaterial({ uniforms: { m: { value: tex } },
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D m; void main() { gl_FragColor = vec4(texelFetch(m, ivec2(gl_FragCoord.xy), 0).r, 0.0, 0.0, 1.0); }' });
    const quad = new T.Mesh(new T.PlaneGeometry(2, 2), mat);
    quad.frustumCulled = false;
    const rt = new T.WebGLRenderTarget(C.GRID, C.GRID);
    d.renderer.setRenderTarget(rt);
    d.renderer.render(quad, new T.OrthographicCamera());
    const px = new Uint8Array(C.GRID * C.GRID * 4);
    d.renderer.readRenderTargetPixels(rt, 0, 0, C.GRID, C.GRID, px);
    d.renderer.setRenderTarget(null);
    out.modMismatch = [...C.MODULE_MAP].filter((v, k) => px[k * 4] !== v).length;
  }

  // 各部件的士兵：在該部件第一塊分區內以固定步距取有人的格子
  const cellsOf = (key, n) => {
    const [, x0, y0, x1, y1] = C.REGIONS.find((r) => r[0] === key);
    const cells = [];
    for (let k = 0; cells.length < n && k < 20 * n; k++) {
      const i = x0 * 300 + 20 + ((k * 7919) % ((x1 - x0 + 1) * 300 - 40)), j = y0 * 300 + 20 + ((k * 104729) % ((y1 - y0 + 1) * 300 - 40));
      if (d.grid.occupied(i, j) && C.componentAt(i, j) === C.ID[key]) cells.push([i, j]);
    }
    return cells;
  };
  const look = (key, n, at) => d.army.probe(d.renderer, cellsOf(key, n), at);
  const RUN = { time: 100, start: 40 };   // 啟動後 60 s（啟動波 ~12 s 內走遍全陣）
  // 舉旗：> 0.8（軍陣微擾讓 35% 的人只舉到 0.85，見 army.js cellPattern；放下與換旗中 < 0.5）
  const raised = (x) => Math.max(...x.fl) > 0.8;
  const flagColor = (x) => (x.fl[0] > x.fl[1] ? x.c0 : x.c1).map((v) => v.toFixed(2)).join(',');
  const W = d.army.U.uWhite.value.toArray().map((v) => v.toFixed(2)).join(','), B = d.army.U.uBlack.value.toArray().map((v) => v.toFixed(2)).join(',');
  const ram = look('ram', 200, RUN);
  out.ramColors = new Set(ram.filter(raised).map(flagColor)).size;
  out.ramRaised = ram.filter(raised).length;
  out.ramStandby = Math.max(...look('ram', 50, { time: 100, start: 1e9 }).map((x) => Math.max(...x.fl)));
  const disk = look('disk', 50, RUN);
  out.diskScribes = disk.filter((x) => x.kind === 2 && Math.max(...x.fl) === 0 && x.act > 0).length;
  out.diskN = disk.length;
  out.spareMax = Math.max(...look('spare', 50, RUN).map((x) => Math.max(...x.fl)));
  // 顯示陣列＝點陣螢幕（army.js displayLook／screenPix；hc-look-color）。螢幕座標 = 格 (i, j)。
  // 自檢（啟動後 12~24 s）：上半屏外框（x 150..5250、y 370..530，框寬 16 格、內縮 30 格開始填）裡的進度條，未完成的一段舉玄黑旗，
  // 翻成舊帛色到 x = 180 + 5040·(T − 12) / 10；下半屏「LOAD」字樣（左下角 (930, 60)、一點 36 格）。原著是綠色大旗，依使用者要求改色（hc-v8-assets）。
  // 抓得到「整片舉旗」：條外（框與條之間）、字外的格子必須放下；也抓得到綠旗
  const col = (c) => c.map((v) => v.toFixed(2)).join(',');
  const linen = (c) => c[0] >= c[1] && c[1] > c[2] && c[1] > 0.6 * c[0] && c[0] > 0.15;   // 舊帛：亮、低飽和的暖色
  const black = (c) => col(c) === B;
  const lit = (x) => x.kind === 1 && x.fl[0] > 0.95;
  const grid = (x0, x1, y0, y1, n) => { const c = []; for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) c.push([Math.round(x0 + (x1 - x0) * (a + 0.5) / n), Math.round(y0 + (y1 - y0) * (b + 0.5) / n)]); return c.filter(([i, j]) => d.grid.occupied(i, j)); };
  const P = (cells, at) => d.army.probe(d.renderer, cells, at);
  const barRow = grid(200, 5200, 420, 480, 15).slice(0, 256);   // 條內，沿 x 均勻
  const fill = [14, 17, 20].map((T) => P(barRow, { time: 40 + T, start: 40 }).filter((x) => lit(x) && linen(x.c0)).length);
  out.barFill = fill; out.barN = barRow.length;
  const at17 = { time: 57, start: 40 }, front = 180 + 5040 * 0.5;
  const ahead = P(grid(front + 100, 5200, 420, 480, 12), at17), behind = P(grid(200, front - 100, 420, 480, 12), at17);
  out.barBehindOk = behind.filter((x) => lit(x) && linen(x.c0)).length; out.barBehind = behind.length;
  out.barAheadOk = ahead.filter((x) => lit(x) && black(x.c0)).length; out.barAhead = ahead.length;
  const gap = P(grid(200, 5200, 388, 398, 12), at17);   // 框與條之間 y 386..400
  out.gapOk = gap.filter((x) => x.fl[0] < 0.05).length; out.gapN = gap.length;
  // 字樣 L 的豎筆（x 930..966、y 60..240）舉旗；L 右側的空白（x 970..1000、y 100..235）與字外的下半屏（x 1700..2300）放下
  const Lstem = P(grid(934, 962, 66, 234, 8), at17), Lgap = P(grid(970, 998, 100, 234, 6), at17), blank = P(grid(1700, 2300, 30, 280, 10), at17);
  out.lStem = Lstem.filter(lit).length; out.lStemN = Lstem.length;
  out.lGap = Lgap.filter((x) => x.fl[0] < 0.05).length + blank.filter((x) => x.fl[0] < 0.05).length; out.lGapN = Lgap.length + blank.length;
  // 警報（原著「显示阵列中出现了闪动的红色」）：亮相（0.3 s 後）「ERROR」的 E 豎筆（x mod 1100 ∈ [120, 164)、
  // 上半屏 y 340..560）舉紅旗、字外舉玄黑旗（紅不是整片平塗）；暗相（0.75 s 後，相位 0.78~0.9）全部放下（閃動）。抓得到「沒有警報」（舉紅旗的格子為 0）與「整片舉紅旗」
  const ePix = grid(1230, 1260, 350, 550, 8), field = grid(1030, 1090, 320, 590, 6).concat(grid(460, 660, 20, 280, 8));   // 兩處都在字串之間的空隙
  const on = { ...RUN, alarm: RUN.time - 0.3 }, off = { ...RUN, alarm: RUN.time - 0.75 };
  const isRed = (x) => x.fl[0] > 0.9 && x.c0[0] > 4 * x.c0[1] && x.c0[0] > 4 * x.c0[2];
  out.alarmField = P(field, on).filter((x) => x.fl[0] > 0.9 && black(x.c0)).length; out.alarmN = field.length;
  out.alarmRed = P(ePix, on).filter(isRed).length; out.alarmRedN = ePix.length;
  out.alarmOff = P(field.concat(ePix), off).filter((x) => x.fl[0] < 0.05).length;
  // 差分插件：舉起的旗只有左白右黑；唯讀記憶體：啟動後圖樣固定
  const diff = look('plugin_diff', 100, RUN).filter(raised);
  out.diffBW = diff.filter((x) => (x.fl[0] > x.fl[1] ? col(x.c0) === W : col(x.c1) === B)).length;
  out.diffN = diff.length;
  const rom0 = look('rom', 100, RUN), rom1 = look('rom', 100, { time: 130, start: 40 });
  out.romSame = rom0.filter((x, k) => x.fl.join() === rom1[k].fl.join() && raised(x)).length;
  return out;
});
check(zones.jsTrunk === 0 && zones.glTrunk === 0,
  `總線主幹 ${zones.trunkN} 格沒有步兵（JS grid.occupied 有人 ${zones.jsTrunk}、GLSL occupied 有人 ${zones.glTrunk ?? zones.err}）`);
check(zones.jsBeside === zones.besideN && zones.glBeside === zones.besideN,
  `主幹兩側 ${zones.besideN} 個部件格有人（JS ${zones.jsBeside}、GLSL ${zones.glBeside ?? zones.err}）`);
check(zones.modMismatch === 0, `部件貼圖讀回與 components.js 的 MODULE_MAP 一致（不符 ${zones.modMismatch ?? '貼圖不存在'} / 324 格）`);
check(zones.ramColors >= 5 && zones.ramRaised > 150, `內存舉旗 ${zones.ramRaised}/200 人、${zones.ramColors} 種旗色（至少 5 種；原著「多種顏色的旗幟」）`);
check(zones.ramStandby === 0, `全陣啟動前內存的旗子全部放下（最大舉起程度 ${zones.ramStandby}）`);
check(zones.diskN === 50 && zones.diskScribes === 50, `硬碟 ${zones.diskScribes}/${zones.diskN} 人是不持旗、在寫字的文士`);
check(zones.spareMax === 0, `備用擴展槽啟動後仍待命（最大舉起程度 ${zones.spareMax}）`);
check(zones.barN > 100 && zones.barFill[0] < zones.barFill[1] && zones.barFill[1] < zones.barFill[2],
  `顯示陣列自檢：進度條內 ${zones.barN} 格舉舊帛色旗的數目隨時間增加（啟動後 14／17／20 s：${zones.barFill.join('／')}）`);
check(zones.barBehind > 20 && zones.barBehindOk === zones.barBehind && zones.barAhead > 20 && zones.barAheadOk === zones.barAhead && zones.gapN > 20 && zones.gapOk === zones.gapN,
  `啟動後 17 s：填充前緣之後 ${zones.barBehindOk}/${zones.barBehind} 舉舊帛色旗、之前 ${zones.barAheadOk}/${zones.barAhead} 舉玄黑旗，框與條之間 ${zones.gapOk}/${zones.gapN} 放下`);
check(zones.lStemN > 20 && zones.lStem === zones.lStemN && zones.lGap === zones.lGapN,
  `「LOAD」的 L 豎筆 ${zones.lStem}/${zones.lStemN} 舉旗，字旁與字外 ${zones.lGap}/${zones.lGapN} 放下（不是整片舉旗）`);
check(zones.alarmN > 50 && zones.alarmRedN > 20 && zones.alarmRed === zones.alarmRedN && zones.alarmField === zones.alarmN && zones.alarmOff === zones.alarmN + zones.alarmRedN,
  `警報：亮相 ERROR 的 E 豎筆 ${zones.alarmRed}/${zones.alarmRedN} 舉紅旗、字外 ${zones.alarmField}/${zones.alarmN} 舉玄黑旗；暗相 ${zones.alarmOff}/${zones.alarmN + zones.alarmRedN} 放下（閃動）`);
check(zones.diffN > 20 && zones.diffBW === zones.diffN, `差分插件舉起的旗 ${zones.diffBW}/${zones.diffN} 為左白右黑`);
check(zones.romSame > 90, `唯讀記憶體在啟動後 60 s 與 90 s 的圖樣相同（${zones.romSame}/100）`);

console.log('=== 總線騎兵 ===');
// 取樣：每 7 名取 1 名騎兵的世界座標（update 寫入的 state，即畫面上的位置）與場景時間
const riders = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
  const d = window.trisolaris.debug, c = d.cavalry;
  if (!c) return r(null);
  const p = [];
  for (let k = 0; k < c.count; k += 7) p.push([c.state[k * 6], c.state[k * 6 + 1]]);
  r({ t: d.live.t, p });
}))));
await page.evaluate(() => { const d = window.trisolaris.debug; d.player.disable(); d.live.start = 1e9; d.live.stop = 1e9; });
const idle0 = await riders();
await sleep(600);
const idle1 = await riders();
const disp = (a, b) => a.p.map(([x, z], k) => Math.hypot(x - b.p[k][0], z - b.p[k][1]));
check(idle0 && Math.max(...disp(idle0, idle1)) < 1e-3,
  `全陣啟動前騎兵靜止（${idle0 ? `${idle0.p.length} 名取樣，最大位移 ${Math.max(...disp(idle0, idle1)).toFixed(4)} m` : '沒有 debug.cavalry'}）`);
// 啟動 20 s 後（啟動波 400 m/s 走完 4.6 km 並加速完畢）
await page.evaluate(() => { const d = window.trisolaris.debug; d.live.start = d.live.t - 20; });
const run0 = await riders();
await sleep(600);
const run1 = await riders();
if (run0) {
  const v = disp(run0, run1).map((x) => x / (run1.t - run0.t)).sort((a, b) => a - b);
  check(v[0] > 2 && v[v.length >> 1] > 9.5 && v[v.length >> 1] < 14.5,
    `啟動後騎兵奔馳：速度中位數 ${v[v.length >> 1].toFixed(1)} m/s、最慢 ${v[0].toFixed(1)} m/s（折返弧上的弦長較短）`);
} else check(false, '啟動後騎兵奔馳（沒有 debug.cavalry）');
// 全部騎兵在多個時刻：馬身四角（前後 1.3 m、左右 0.4 m）都在 BUS 的主幹或環線矩形內，且彼此中心相距 ≥ 3 m
const inBus = await page.evaluate(async () => {
  const d = window.trisolaris.debug, c = d.cavalry;
  if (!c) return null;
  const { BUS } = await import('/src/scenes/human_computer/components.js');
  const rects = [...BUS.trunks, ...BUS.ring].map((b) => b.rect);
  const { spacing: S, half: H } = { spacing: 1.2, half: 3240 };
  const inside = (x, z) => { const i = (x + H) / S, j = (H - z) / S;
    return rects.some(([i0, j0, i1, j1]) => i >= i0 && i < i1 && j >= j0 && j < j1); };
  const out = { outside: 0, minGap: Infinity, n: c.count, times: [] };
  const start = 50;
  for (const t of [0, start + 1, start + 6, start + 33.3, start + 250, start + 1234.5, start + 1240, start + 1241.5]) {
    const s = c.compute(t, start, t > start + 1239 ? start + 1239 : 1e9);   // 最後兩個時刻：停下中、停下後
    out.times.push(t);
    const cell = new Map();
    for (let k = 0; k < c.count; k++) {
      const x = s[k * 6], z = s[k * 6 + 1], hx = s[k * 6 + 2], hz = s[k * 6 + 3];
      for (const [f, l] of [[1.3, 0.4], [1.3, -0.4], [-1.3, 0.4], [-1.3, -0.4]])
        if (!inside(x + hx * f - hz * l, z + hz * f + hx * l)) { out.outside++; break; }
      const key = (gx, gz) => gx * 100003 + gz;
      const gx = Math.floor(x / 4), gz = Math.floor(z / 4);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++)
        for (const [x2, z2] of cell.get(key(gx + a, gz + b)) ?? []) out.minGap = Math.min(out.minGap, Math.hypot(x - x2, z - z2));
      const k2 = key(gx, gz);
      if (!cell.has(k2)) cell.set(k2, []);
      cell.get(k2).push([x, z]);
    }
  }
  return out;
});
check(inBus && inBus.outside === 0, inBus ? `${inBus.n} 名騎兵在 ${inBus.times.length} 個時刻（含啟動前、停下後）全在總線矩形內（出界 ${inBus.outside} 次）`
  : '騎兵在總線範圍內（沒有 debug.cavalry）');
check(inBus && inBus.minGap >= 3, `騎兵不重疊：中心最近距離 ${inBus?.minGap.toFixed(2)} m（≥ 3 m）`);

console.log('=== 部件標籤 ===');
const labelState = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
  const l = window.trisolaris.debug.labels;
  r({ visible: !!l?.visible, shown: l?.shown ?? 0, box: document.querySelector('#hc-labels')?.checked ?? null });
}))));
await page.evaluate(() => { const d = window.trisolaris.debug; d.player.disable(); d.camera.position.set(0, 900, 4100); d.camera.lookAt(0, 0, 0); });
check(!(await labelState()).visible, '自由視角預設不顯示標籤');
await page.keyboard.press('KeyL');
const lOn = await labelState();
check(lOn.visible && lOn.shown >= 10 && lOn.box === true, `按 L 顯示標籤：高空畫出 ${lOn.shown} 個，面板勾選同步（${lOn.box}）`);
await page.keyboard.press('KeyL');
const lOff = await labelState();
check(!lOff.visible && lOff.shown === 0 && lOff.box === false, '再按 L 隱藏標籤');
await page.click('#hc-labels').catch(() => {});
check((await labelState()).visible, '面板勾選「部件標籤」顯示標籤');
await page.click('#hc-labels').catch(() => {});

console.log('=== 第二輪 review（agy）===');
// 2：騎兵在自由視角停下、減速途中重啟不可瞬移；start 改回 1e9 再啟動後步態相位仍前進（舊碼累加 1e9 秒里程，Float32 相位凍結）。
// 直接以合成的時間呼叫 update（同一個 evaluate 內沒有 animation frame 插進來）
const cav = await page.evaluate(() => {
  const d = window.trisolaris.debug, c = d.cavalry, cam = d.camera, pa = d.army.U.uPixAng.value;
  const pos = () => Array.from({ length: c.count }, (_, k) => [c.state[k * 6], c.state[k * 6 + 1], c.state[k * 6 + 4]]);
  const F = 1 / 30;
  c.update(cam, 100, 40, 1e9, false, pa);
  c.update(cam, 110, 40, 110, false, pa);          // 全陣待命：開始減速
  c.update(cam, 110.5, 40, 110, false, pa);
  const p0 = pos();
  c.update(cam, 110.5 + F, 110.5 + F, 1e9, false, pa);   // 減速途中再次啟動
  const p1 = pos();
  const jump = Math.max(...p0.map(([x, z], k) => Math.hypot(x - p1[k][0], z - p1[k][1])));
  c.update(cam, 120, 40, 1e9, false, pa);
  c.update(cam, 121, 1e9, 1e9, false, pa);          // 改回待命（start = 1e9）
  c.update(cam, 122, 122, 1e9, false, pa);          // 再啟動
  c.update(cam, 140, 122, 1e9, false, pa);
  const g0 = pos();
  c.update(cam, 140 + F, 122, 1e9, false, pa);
  const g1 = pos();
  const moved = g0.filter(([, , ph], k) => ph >= 0 && ph < 1 && Math.abs(g1[k][2] - ph) > 1e-4).length;
  return { jump, moved, n: c.count };
});
check(cav.jump < 1, `騎兵減速途中重啟，單幀最大位移 ${cav.jump.toFixed(2)} m（< 1 m）`);
check(cav.moved > cav.n * 0.9, `改回待命再啟動後步態相位仍在 [0, 1) 並前進（${cav.moved}/${cav.n}）`);
// 6：顯示陣列由進度條換成標誌時不可單幀突變（start = 40：T = 24 s 即 t = 64）
const dispPop = await page.evaluate(async () => {
  const d = window.trisolaris.debug;
  const C = await import('/src/scenes/human_computer/components.js');
  const cells = [];
  for (let k = 0; cells.length < 120 && k < 4000; k++) {
    const i = 20 + ((k * 7919) % 5360), j = 20 + ((k * 104729) % 560);
    if (d.grid.occupied(i, j) && C.componentAt(i, j) === C.ID.display) cells.push([i, j]);
  }
  const a = d.army.probe(d.renderer, cells, { time: 63.98, start: 40 }), b = d.army.probe(d.renderer, cells, { time: 64.02, start: 40 });
  return { n: cells.length, maxD: Math.max(...a.map((x, k) => Math.abs(x.fl[0] - b[k].fl[0]) + Math.abs(x.fl[1] - b[k].fl[1]))) };
});
check(dispPop.n > 50 && dispPop.maxD < 0.15, `顯示陣列 T = 24 s 前後 0.04 s 旗子變化最大 ${dispPop.maxD.toFixed(3)}（${dispPop.n} 名，< 0.15）`);
// 3：鼓樓可站上、會擋路：從正南 13 m 朝北走，眼高應升到台基上（2.4 + 1.7 m）
await page.evaluate(() => { const d = window.trisolaris.debug; d.camera.position.set(6.6, 1.7, 6.4); d.camera.lookAt(6.6, 1.7, -20);
  d.player.enable(d.camera); });
let maxY = 0;
await page.keyboard.down('KeyW');
for (let k = 0; k < 40; k++) { maxY = Math.max(maxY, await page.evaluate(() => window.trisolaris.debug.camera.position.y)); await sleep(100); }
await page.keyboard.up('KeyW');
check(maxY > 3.9, `朝北走上鼓樓台基：最高眼高 ${maxY.toFixed(2)} m（> 3.9 m）`);
// 再審查 1、2：鼓手手臂（每幀擺動）不在碰撞網格內；鼓樓南面階梯走到台面的地面高度一路不下降（頂階與收分台基之間不可有縫）
const clockGeo = await page.evaluate(() => {
  const d = window.trisolaris.debug, P = d.player, root = d.clock.root;
  const isArm = (o) => { for (let p = o; p; p = p.parent) if (/^ClockArm/.test(p.name)) return true; return false; };
  const arms = []; root.traverse((o) => { if (o.isMesh && isArm(o)) arms.push(o); });
  const cx = root.position.x, cz = root.position.z;
  const prof = [];
  for (let dz = 11.2; dz >= 7.0; dz -= 0.02) prof.push(P.groundAt(cx, 3.0, cz + dz) ?? -1);
  let drop = 0;
  for (let k = 1; k < prof.length; k++) drop = Math.max(drop, prof[k - 1] - prof[k]);
  return { arms: arms.length, armSolid: [...P.ground, ...(P.obstacles ?? [])].filter(isArm).length, drop, top: Math.max(...prof) };
});
check(clockGeo.arms > 0 && clockGeo.armSolid === 0, `鼓手手臂 ${clockGeo.arms} 個網格都不參與碰撞（${clockGeo.armSolid} 個在碰撞清單內）`);
check(clockGeo.drop < 0.05 && clockGeo.top > 2.3, `鼓樓南面階梯到台面的地面高度不下降（最大下降 ${clockGeo.drop.toFixed(2)} m，最高 ${clockGeo.top.toFixed(2)} m）`);
// review hc-polish 第 2 項：由南面大階梯（階前月台，城樓局部 y = −56.5）朝北步行、奔跑上城樓頂（台頂 28 m，局部 y = −4.5 起；
// 再往北 0.75 m 是主殿台基的石階與石欄，不在本項）。
// 直接以固定 dt 呼叫 player.update（0.05 與 0.016 s），不受測試機幀率影響。舊版石縫 1.2 cm、單步前瞻整幀步長，6 例全部卡在階上
const stairs = await page.evaluate(() => {
  const d = window.trisolaris.debug, P = d.player, Z0 = 3281;   // 城樓根節點 z（局部 y → 世界 z = Z0 − y）
  const out = [];
  for (const [x, dt, run] of [[0, 0.05, false], [1.5, 0.05, false], [-2.0, 0.016, false], [0, 0.016, true], [0.5, 0.05, true], [-3.2, 0.016, true]]) {
    d.camera.position.set(x, 1.7, Z0 + 56.5);
    d.camera.lookAt(x, 1.7, 0);
    P.enable(d.camera);
    P.keys.clear();
    P.keys.add('KeyW');
    if (run) P.keys.add('ShiftLeft');
    let t = 0;
    while (t < 40 && P.feet.z > Z0 + 4.4) { P.update(dt); t += dt; }
    P.keys.clear();
    out.push({ x, dt, run, t, y: P.feet.y, z: P.feet.z - Z0 });
  }
  return out;
});
for (const r of stairs) {
  check(r.y > 27.9 && r.z <= 4.4, `由南面大階梯${r.run ? '奔跑' : '步行'}上城樓頂（x = ${r.x}、dt = ${r.dt}）：${r.t.toFixed(1)} s 後腳高 ${r.y.toFixed(2)} m、局部 y = ${(-r.z).toFixed(2)}（需 > 27.9 m、≥ −4.4：上到台頂 0.1 m）`);
}
// 5：勾選「部件標籤」後，C 仍能切回電影鏡頭
await page.click('#hc-labels').catch(() => {});
await page.keyboard.press('KeyC');
await sleep(300);
check(!(await page.evaluate(() => document.body.classList.contains('free'))), '勾選部件標籤後按 C 切回電影鏡頭');

console.log('=== 第三輪 review（近景士兵）===');
// 8 / 3：以 GPU 直接執行 army.js 的 hcDetail（原始碼取自 ?raw），在指定的局部座標取樣顏色與高度
const det = await page.evaluate(async () => {
  const d = window.trisolaris.debug, THREE = d.THREE, U = d.army.U;
  const src = (await import('/src/scenes/human_computer/army.js?raw')).default;
  const glsl = (name) => src.split(`const ${name} = /* glsl */ \``)[1].split('\n`;')[0];
  const DETAIL = glsl('COLLAR_DEF') + '\n' + glsl('DETAIL');   // 領色的宣告在 DETAIL 之外，與場景用同一份
  const pts = [];   // [p, info(part, aSide, kind, w), fw]
  const body = (part) => [part, 0, 0, 7.3];
  const back = (y, r, part) => {   // 背後中線兩側（方位角 ±(π − 1e-5)）
    const a = Math.PI - 1e-5;
    pts.push([[Math.sin(a) * r, y, Math.cos(a) * r], body(part), 0.001], [[-Math.sin(a) * r, y, Math.cos(a) * r], body(part), 0.001]);
  };
  for (const y of [0.878, 0.99, 1.086, 1.19, 1.294, 1.398]) back(y, 0.24, 2);   // 漆甲奇數排（排內不跨甲片邊界）
  for (const y of [0.55, 0.62, 0.7]) back(y, 0.26, 1);                         // 戰袍下擺
  for (const y of [1.66, 1.7]) back(y, 0.1, 6);                                // 頭髮
  const nSeam = pts.length / 2;
  for (const x of [0.1, -0.1]) pts.push([[x, 0.02, 0.05], body(7), 0.001], [[x, 0.04, 0.1], body(7), 0.001]);   // 鞋面
  pts.push([[0.1, 0.25, 0.06], body(7), 0.001]);                               // 小腿（行縢）
  // 像素足跡 1.2 cm：細節剛好全部淡出，1.2 cm 寬的綴繩恰好蓋滿一個像素
  pts.push([[0, 1.216, 0.2], body(2), 0.012], [[0, 1.19, 0.2], body(2), 0.012]);   // 綴繩、甲片
  const N = pts.length;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uPalette: U.uPalette, uRough: U.uRough, uP: { value: pts.map((q) => new THREE.Vector3(...q[0])) },
      uI: { value: pts.map((q) => new THREE.Vector4(...q[1])) }, uFw: { value: pts.map((q) => q[2]) } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform vec3 uPalette[${U.uPalette.value.length}];\nuniform float uRough[${U.uRough.value.length}];
      uniform vec3 uP[${N}];\nuniform vec4 uI[${N}];\nuniform float uFw[${N}];\n${DETAIL}
      void main() { int k = int(gl_FragCoord.x); vec3 alb = vec3(0.5); float r = 0.5;
        float h = hcDetail(uP[k], uI[k], alb, r, uFw[k]); gl_FragColor = vec4(alb, h * 1000.0); }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  const rt = new THREE.WebGLRenderTarget(N, 1, { type: THREE.FloatType });
  const prev = d.renderer.getRenderTarget();
  d.renderer.setRenderTarget(rt);
  d.renderer.render(quad, new THREE.OrthographicCamera());
  const px = new Float32Array(N * 4);
  d.renderer.readRenderTargetPixels(rt, 0, 0, N, 1, px);
  d.renderer.setRenderTarget(prev);
  rt.dispose(); mat.dispose();
  const at = (k) => [...px.slice(4 * k, 4 * k + 4)];
  let seam = 0;
  for (let k = 0; k < nSeam; k++) { const a = at(2 * k), b = at(2 * k + 1); seam = Math.max(seam, ...a.map((v, c) => Math.abs(v - b[c]))); }
  const shoe = [0, 1, 2, 3].map((k) => at(2 * nSeam + k)), calf = at(2 * nSeam + 4), cord = at(2 * nSeam + 5), plate = at(2 * nSeam + 6);
  const red = U.uPalette.value[8];
  return { seam, shoe: Math.max(...shoe.map((s) => Math.max(Math.abs(s[0] - 0.5), Math.abs(s[1] - 0.5), Math.abs(s[2] - 0.5), Math.abs(s[3])))),
    calf: Math.abs(calf[0] - 0.5) + Math.abs(calf[3]),
    cord: Math.max(Math.abs(cord[0] - red.r), Math.abs(cord[1] - red.g), Math.abs(cord[2] - red.b)), plate: Math.abs(plate[0] - 0.5) };
});
check(det.seam < 2e-3, `hcDetail 背後中線兩側（甲片、戰袍、頭髮）連續：最大差 ${det.seam.toFixed(4)}（< 0.002）`);
check(det.shoe < 1e-4 && det.calf > 1e-3, `行縢不畫到鞋上：鞋面改變 ${det.shoe.toFixed(4)}（= 0），小腿仍有行縢 ${det.calf.toFixed(3)}`);
check(det.cord < 0.02 && det.plate < 1e-4, `細節淡出後胸甲仍有朱紅綴繩（與 LOD0 同高）：與 uPalette[8] 差 ${det.cord.toFixed(3)}，排間不變 ${det.plate.toFixed(4)}`);

// 3：H／LOD0 的交接。鏡頭固定，只改變決定 LOD 的鏡頭（army.update 的參數），兩張圖的差就是 LOD 造成的跳變
const lod = await page.evaluate(() => {
  const d = window.trisolaris.debug, cam = d.camera, gl = d.renderer.getContext(), U = d.army.U;
  d.player.disable();
  const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, T = 30;
  const pixAng = 2 * Math.tan(cam.fov * Math.PI / 360) / H, lodCam = cam.clone();
  const set = (c, p, at) => { c.position.set(...p); c.lookAt(...at); c.updateMatrixWorld(); };
  const grab = () => { d.composer.render(); const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px); return px; };
  const shot = (p, at, lp = p) => { set(cam, p, at); set(lodCam, lp, at); d.army.update(lodCam, T, pixAng); return grab(); };
  const diff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4)
    if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 25) n++; return n; };
  const g = d.grid.center(2720, 310), A = [g.x, 1.2, g.z], P = (y) => [g.x, y, g.z + 3];
  // 鏡頭在 4~6 m 間每升 2 cm（含 review 的 5.99 → 6.01 m）的跳變 vs 同畫面近處全 H 與全 LOD0 的差
  const batch = diff(shot(P(6.01), A, [g.x, 1.7, g.z + 3]), shot(P(6.01), A, [g.x, 10, g.z + 3]));
  let worst = 0, at = 0;
  for (const y of [4.0, 4.3, 4.6, 4.9, 5.2, 5.5, 5.8, 5.99]) {
    const n = diff(shot(P(y + 0.02), A, P(y)), shot(P(y + 0.02), A));
    if (n > worst) { worst = n; at = y; }
  }
  // 眼高 1.7 m、高細節窗口平移一格（四個方向）：窗口邊界上的人權重已是 0，畫面不可有任何變化
  const eye = [g.x + 6.3, 1.7, g.z + 3], look = [g.x + 6.3, 1.2, g.z - 7];
  const base = shot(eye, look);
  let snap = 0;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    set(cam, eye, look); set(lodCam, eye, look); d.army.update(lodCam, T, pixAng);
    U.uWinHi.value.x += dx; U.uWinHi.value.y += dy;
    snap = Math.max(snap, diff(base, grab()));
  }
  return { batch, worst, at, snap };
});
check(lod.batch > 1000 && lod.worst < 0.1 * lod.batch,
  `鏡頭在 4~6 m 每升 2 cm 的 LOD 跳變最大 ${lod.worst} px（@ ${lod.at} m），< 整批 H↔LOD0 ${lod.batch} px 的 10%`);
check(lod.snap === 0, `高細節窗口平移一格，畫面改變 ${lod.snap} px（= 0：窗口邊界上沒有人在畫 H）`);

console.log('=== 電影鏡頭的分段全陣狀態與切換（review hc-cinematic Finding 2、5、6）===');
{
  // 暫停在電影第 f 幀（兩個 animation frame 後 update 與 HUD 已更新），回傳 HUD 與全陣參數
  const raf2 = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const state = () => page.evaluate(() => {
    const d = window.trisolaris.debug, U = d.army.U;
    return { era: document.querySelector('#era').textContent, start: U.uStart.value, stop: U.uStop.value, alarm: U.uAlarm.value,
      exposure: d.renderer.toneMappingExposure, live: { t: d.live.t, start: d.live.start, stop: d.live.stop } };
  });
  const cinemaAt = async (f) => {
    if (await page.evaluate(() => document.body.classList.contains('free'))) { await page.keyboard.press('KeyC'); await sleep(300); }
    await page.evaluate(() => { const b = document.querySelector('#play'); if (b.textContent === '暫停') b.click(); });
    await page.$eval('#time', (el, f) => { el.value = f; el.oninput(); }, f);
    await raf2();
    return state();
  };
  const toFree = async () => { await page.keyboard.press('KeyC'); await sleep(300); await raf2(); return state(); };
  // 自由視角的時鐘跳到 t（之後每幀再加實際的 dt）
  const freeAt = async (t) => { await page.evaluate((t) => { window.trisolaris.debug.live.t = t; }, t); await raf2(); return state(); };
  // 場景的基準曝光（index.js EXPOSURE；黃昏光線改為 +0.4 EV）：由場景提供，不在測試裡寫死
  const EXPOSURE = await page.evaluate(() => window.trisolaris.debug.EXPOSURE);

  // HUD：啟動當幀（t = 52.0）已是運算中；鎖死期間顯示鎖死
  check((await cinemaAt(1561)).era === '全陣運算中', `電影第 1561 幀（t = 52.0，啟動當幀）HUD「${(await state()).era}」（應為 全陣運算中）`);
  const lock = await cinemaAt(2461);
  check(lock.era === '系統鎖死' && lock.alarm === 77.5 && lock.stop === 77.5,
    `電影第 2461 幀（t = 82，鎖死中）HUD「${lock.era}」、uStop ${lock.stop}、uAlarm ${lock.alarm}（應為 系統鎖死、77.5、77.5）`);

  // (1) 第 1 幀（淡入中、啟動前）切自由視角：曝光還原、尚未發生的啟動不帶進來，時鐘走過 52 s 也不自行啟動
  const f1 = await cinemaAt(1);
  check(f1.exposure === 0, `前提：電影第 1 幀淡入中，曝光 ${f1.exposure}（= 0）`);
  const free1 = await toFree();
  check(Math.abs(free1.exposure - EXPOSURE) < 1e-9 && free1.live.start === 1e9 && free1.live.stop === 1e9,
    `第 1 幀切自由視角：曝光 ${free1.exposure.toFixed(4)}（${EXPOSURE.toFixed(4)}）、live.start ${free1.live.start}、live.stop ${free1.live.stop}（都應為 1e9）`);
  const free1b = await freeAt(55);
  check(free1b.start === 1e9 && free1b.era !== '全陣運算中',
    `未按全陣啟動、自由視角時鐘走到 ${free1b.live.t.toFixed(1)} s：uStart ${free1b.start}、HUD「${free1b.era}」（不可自行啟動）`);

  // (2) t = 70（啟動後、鎖死前）切自由視角：已發生的啟動帶進來，尚未發生的鎖死不帶，走到 80 s 不鎖死
  await cinemaAt(2101);
  const free2 = await toFree();
  check(free2.live.start === 52 && free2.live.stop === 1e9, `t = 70 切自由視角：live.start ${free2.live.start}（52）、live.stop ${free2.live.stop}（1e9）`);
  const free2b = await freeAt(80);
  check(free2b.stop === 1e9 && free2b.alarm === 1e9 && free2b.era === '全陣運算中',
    `自由視角走到 ${free2b.live.t.toFixed(1)} s：uStop ${free2b.stop}、uAlarm ${free2b.alarm}、HUD「${free2b.era}」（不鎖死）`);

  // (3) t = 82（鎖死中）切自由視角：警報解除、全陣停在鎖死；再切回電影鏡頭，警報與分段狀態依腳本重建
  await cinemaAt(2461);
  const free3 = await toFree();
  check(free3.alarm === 1e9 && free3.live.start === 52 && free3.live.stop === 77.5 && free3.era !== '系統鎖死',
    `t = 82 切自由視角：uAlarm ${free3.alarm}（1e9）、live.start ${free3.live.start}、live.stop ${free3.live.stop}（52、77.5）、HUD「${free3.era}」`);
  const back3 = await cinemaAt(2461);
  check(back3.alarm === 77.5 && back3.start === 52 && back3.stop === 77.5 && back3.era === '系統鎖死' && Math.abs(back3.exposure - EXPOSURE) < 1e-9,
    `切回電影第 2461 幀：uStart ${back3.start}、uStop ${back3.stop}、uAlarm ${back3.alarm}、曝光 ${back3.exposure.toFixed(4)}、HUD「${back3.era}」`);
  const after = await cinemaAt(2701);
  check(after.start === 88 && after.stop === 1e9 && after.alarm === 1e9 && after.era === '全陣運算中',
    `電影第 2701 幀（t = 90，熱啟動後）：uStart ${after.start}、uStop ${after.stop}、uAlarm ${after.alarm}、HUD「${after.era}」`);
}

console.log('=== 主控台 ===');
check(errors.length === 0, `沒有錯誤訊息${errors.length ? '：\n  ' + [...new Set(errors)].slice(0, 8).join('\n  ') : ''}`);
await b.close();
console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
