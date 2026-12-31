// 自由視角煙霧測試：切到自由模式，走 3 秒、跑 3 秒、跳一次，印出位置、FPS 與頁面錯誤。
// 用法：node scripts/walk_test.mjs [截圖輸出資料夾，預設目前目錄] [場景 id，預設 human_computer]
import { chromium } from 'playwright';
const S = process.argv[2] || '.';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
p.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text()); });
await p.goto(`${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=${process.argv[3] || 'human_computer'}&frame=100`);
await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
await p.waitForTimeout(1500);
await p.screenshot({ path: `${S}/walk_0_cinematic.png` });
const pos = () => p.evaluate(() => window.trisolaris.debug.camera.position.toArray().map((x) => +x.toFixed(2)));
await p.keyboard.press('KeyP');           // 暫停時間，方便比較
await p.keyboard.press('KeyC');           // 切到自由視角
await p.waitForTimeout(500);
const p0 = await pos();
await p.keyboard.down('KeyW'); await p.waitForTimeout(3000); await p.keyboard.up('KeyW');
const p1 = await pos();
await p.keyboard.down('ShiftLeft'); await p.keyboard.down('KeyW'); await p.waitForTimeout(3000);
await p.keyboard.up('KeyW'); await p.keyboard.up('ShiftLeft');
const p2 = await pos();
await p.keyboard.press('Space'); await p.waitForTimeout(250);
const pj = await pos(); await p.waitForTimeout(1200);
const pl = await pos();
await p.screenshot({ path: `${S}/walk_1_free.png` });
const fps = await p.evaluate(() => document.querySelector('#fps').textContent);
console.log(JSON.stringify({ p0, after_walk3s: p1, after_run3s: p2, jump_peak: pj, landed: pl, fps }));
console.log('errors', errs.slice(0, 5));
await b.close();
