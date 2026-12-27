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

console.log('=== 電影鏡頭 ===');
check(await page.$eval('#hc-panel', (e) => e.classList.contains('off')), '電影鏡頭時面板停用');
check((await page.textContent('#title')) === '三體遊戲・人列計算機', '標題');

console.log('=== 自由視角與面板下令 ===');
await page.keyboard.press('KeyC');
await sleep(300);
check(await page.evaluate(() => document.body.classList.contains('free')), '按 C 切到自由視角');
check(!(await page.$eval('#hc-panel', (e) => e.classList.contains('off'))), '自由視角時面板可操作');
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
await page.$eval('#time', (el) => { el.value = 1201; el.oninput(); });
await page.keyboard.press('KeyC');
await sleep(500);
check(await page.evaluate(() => !document.body.classList.contains('free')), '回到電影鏡頭');
check((await clock()).includes('181 + 107 = 288'), `電影第 1201 幀重播腳本：${await clock()}`);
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

console.log('=== 主控台 ===');
check(errors.length === 0, `沒有錯誤訊息${errors.length ? '：\n  ' + [...new Set(errors)].slice(0, 8).join('\n  ') : ''}`);
await b.close();
console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
