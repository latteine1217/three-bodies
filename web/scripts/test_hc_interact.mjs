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

await page.goto('http://localhost:5173/?scene=human_computer');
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
