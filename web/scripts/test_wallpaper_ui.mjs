// 動態桌布瀏覽器測試：?wallpaper 只有畫面、30 fps 上限、頁面隱藏與恢復、參數、WebGL context 遺失；未帶參數時模擬器維持原樣；
// 本機版（dist-wallpaper/index.html）以 file:// 開啟即為桌布，且不發出請求。
// 用法：npm run test:wallpaper，或先 npm run build:wallpaper 再 node scripts/test_wallpaper_ui.mjs [截圖輸出資料夾]（自行啟動暫時的 vite server）
import fs from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const LOCAL = new URL('../dist-wallpaper/index.html', import.meta.url).href;

const OUT = process.argv[2];
if (OUT) fs.mkdirSync(OUT, { recursive: true });
let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };

const server = await createServer({ server: { port: 5190, strictPort: false }, logLevel: 'error' });
await server.listen();
const BASE = server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const errs = [];
const open = async (query, base = `${BASE}?scene=simulator`) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  page.requests = [];
  page.on('request', (q) => { if (!q.url().startsWith('data:')) page.requests.push(q.url()); });
  // headless 分頁不會真的被隱藏：改寫 document.hidden 並送出事件
  await page.addInitScript(() => { window.hide = (on) => { Object.defineProperty(document, 'hidden', { value: on, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }; });
  await page.goto(base + query);
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
  await page.waitForTimeout(500);
  return page;
};
const state = (p) => p.evaluate(() => window.trisolaris.debug.state);
const shown = (p) => p.evaluate(() => [...document.body.children].filter((e) => !['SCRIPT', 'STYLE'].includes(e.tagName) && getComputedStyle(e).display !== 'none').map((e) => e.id || e.tagName));

try {
  const plain = await open('');
  const base = await plain.evaluate(() => ({ api: 'director' in window.trisolaris.debug, cls: document.body.classList.contains('wallpaper'), overlay: window.trisolaris.debug.stage.overlay.visible,
    pointer: getComputedStyle(document.querySelector('#view')).pointerEvents, opacity: document.querySelector('#view').style.opacity, panel: !!document.querySelector('#sim-panel') }));
  const cam = () => plain.evaluate(() => window.trisolaris.debug.stage.camera.position.toArray());
  const c0 = await cam(); await plain.waitForTimeout(700); const c1 = await cam();
  const ui = await shown(plain);
  check('未帶 ?wallpaper：不啟用桌布邏輯、介面照常、鏡頭不自動環繞', !base.api && !base.cls && base.overlay && base.pointer === 'auto' && base.panel && ['hud', 'bar', 'sim-ui'].every((id) => ui.includes(id))
    && Math.hypot(...c0.map((v, k) => v - c1[k])) < 1e-3, JSON.stringify({ ...base, ui, move: Math.hypot(...c0.map((v, k) => v - c1[k])) }));
  await plain.close();

  const p = await open('&wallpaper&preset=figure8');
  check('?wallpaper 只剩畫布', (await shown(p)).join() === 'view' && await p.evaluate(() => document.body.innerText.trim() === '' && !window.trisolaris.debug.stage.overlay.visible), (await shown(p)).join());
  const a = await state(p), w0 = Date.now(); await p.waitForTimeout(3000);
  const b = await state(p), fps = (b.frames - a.frames) / ((Date.now() - w0) / 1000);
  check('動畫進行且不超過 30 fps', fps > 15 && fps < 31 && b.t > a.t && b.preset === 'figure8', `${fps.toFixed(1)} fps`);
  if (OUT) await p.screenshot({ path: `${OUT}/wallpaper_web.png` });
  await p.evaluate(() => window.hide(true));
  const h0 = await state(p); await p.waitForTimeout(2500); const h1 = await state(p);
  await p.evaluate(() => window.hide(false)); await p.waitForTimeout(300);
  const h2 = await state(p), perSec = (b.t - a.t) / 3;
  check('頁面隱藏後完全不動，恢復後不追趕', h0.t === h1.t && h0.frames === h1.frames && h2.t > h1.t && h2.t - h1.t < perSec, `隱藏 2.5 s，恢復 0.3 s 後前進 ${((h2.t - h1.t) / perSec).toFixed(2)} s 的量`);
  await p.evaluate(() => { window.trisolaris.debug.sim.x[0] = NaN; window.trisolaris.debug.advance(1); });
  const n0 = await state(p); await p.evaluate(() => window.trisolaris.debug.advance(4)); const n1 = await state(p);
  check('數值發散後淡出，重播固定的預設', n0.broken && n0.opacity < 1 && !n1.broken && n1.preset === 'figure8' && n1.t < 1, JSON.stringify({ n0: n0.opacity, n1: n1.opacity }));
  // 真正的相撞：把播放中的推演換成會相撞的隨機初值（種子 18，t = 1.258），其餘流程不動
  const hit = await p.evaluate(async () => {
    const { NBody } = await import('/src/scenes/chaotic_era/nbody.js'), { buildPreset } = await import('/src/scenes/simulator/presets.js'), D = window.trisolaris.debug;
    const seeded = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    D.advance(3);   // 淡入完成
    const cfg = buildPreset('random', seeded(18)), sim = D.sim, out = { steps: 0 };
    Object.assign(sim, new NBody(cfg.init, cfg.params));
    while (!sim.collision && out.steps++ < 3000) D.advance(1 / 30);
    out.t = sim.collision?.t; out.end = D.state; D.advance(1); out.fade = D.state.opacity; out.held = sim.t; D.advance(3.5); out.next = D.state;
    return out;
  });
  check('太陽相撞後淡出並換組', Math.abs(hit.t - 1.258) < 0.01 && hit.end.broken && hit.held === hit.t && hit.fade < 1 && !hit.next.broken && hit.next.opacity === 1 && hit.next.t < 1, `相撞 t = ${hit.t?.toFixed(3)}，1 秒後不透明度 ${hit.fade.toFixed(2)}，4.5 秒後新一組 t = ${hit.next.t.toFixed(2)}`);
  await p.setViewportSize({ width: 900, height: 1000 }); await p.waitForTimeout(300);
  const size = await p.evaluate(() => { const v = document.querySelector('#view'), { composer: q } = window.trisolaris.debug.stage; return [v.width, v.height, q.renderTarget2.width, q.renderTarget2.height, innerWidth * Math.min(devicePixelRatio, 1.5)]; });
  check('改變尺寸後畫布與後製解析度一致', size[0] === size[2] && size[1] === size[3] && size[0] === size[4], size.join());
  // 換到像素密度不同的螢幕，視窗尺寸不變：只改 devicePixelRatio，不送出任何事件
  const ratio1 = [];
  for (const dpr of [1, 2]) {
    await p.evaluate((v) => Object.defineProperty(window, 'devicePixelRatio', { value: v, configurable: true }), dpr); await p.waitForTimeout(300);
    ratio1.push(...await p.evaluate(() => [document.querySelector('#view').width, window.trisolaris.debug.stage.composer.renderTarget2.width]));
  }
  check('只有像素密度改變時更新畫布與後製解析度', ratio1.join() === '900,900,1350,1350', ratio1.join());
  const fake = (w, h) => p.evaluate(([w, h]) => { Object.defineProperty(window, 'innerWidth', { value: w, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: h, configurable: true }); dispatchEvent(new Event('resize')); }, [w, h]);
  await fake(0, 0); await p.waitForTimeout(500); await fake(900, 1000); await p.waitForTimeout(200);
  const z = await p.evaluate(() => { const { rig, stage } = window.trisolaris.debug; return { dist: rig.dist, aspect: stage.camera.aspect, cam: stage.camera.position.toArray(), w: document.querySelector('#view').width }; });
  check('播放中尺寸變成 0×0 再恢復，鏡頭正常', [z.dist, z.aspect, ...z.cam].every(Number.isFinite) && Math.abs(z.aspect - 0.9) < 1e-6 && z.w === 1350, JSON.stringify(z));
  await p.close();

  const fast = await open('&wallpaper&preset=figure8&speed=2');
  const f0 = await state(fast); await fast.evaluate(() => window.trisolaris.debug.advance(5)); const f1 = await state(fast);
  const slow = await open('&wallpaper&preset=figure8');
  const s0 = await state(slow); await slow.evaluate(() => window.trisolaris.debug.advance(5)); const s1 = await state(slow);
  const ratio = (f1.t - f0.t) / (s1.t - s0.t);
  check('&speed=2 為預設速度的四倍', Math.abs(ratio - 4) < 0.4, ratio.toFixed(2));
  check('全程無主控台錯誤（dev server）', errs.length === 0, errs.join('；') || '0 errors');

  const local = await open('', LOCAL);
  const l0 = await state(local); await local.waitForTimeout(1500); const l1 = await state(local);
  check('本機版以 file:// 開啟即為桌布，只有一個請求', (await shown(local)).join() === 'view' && l1.t > l0.t && local.requests.length === 1, `t ${l0.t.toFixed(3)} → ${l1.t.toFixed(3)}，請求 ${local.requests.length}`);
  if (OUT) await local.screenshot({ path: `${OUT}/wallpaper_local.png` });
  const q = await open('?preset=moth1&speed=2', LOCAL);
  const q0 = await state(q); await q.evaluate(() => window.trisolaris.debug.advance(5)); const q1 = await state(q);
  // 預設速度下 5 秒最多推進 5 × 0.5 × RATE / omega = 0.29
  check('本機版支援 ?preset= 與 ?speed=', q0.preset === 'moth1' && q1.t - q0.t > 0.5, `${q0.preset}，5 秒推進 t = ${(q1.t - q0.t).toFixed(2)}`);
  check('全程無主控台錯誤（本機版）', errs.length === 0, errs.join('；') || '0 errors');
  const reloaded = q.waitForEvent('load', { timeout: 10000 });
  await q.evaluate(() => document.querySelector('#view').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
  await reloaded;
  await q.waitForFunction(() => document.body.classList.contains('ready')); await q.waitForTimeout(1000);
  const r0 = await state(q);
  check('WebGL context 遺失後自動重新載入並繼續播放', r0.frames > 5 && r0.t < q1.t && r0.preset === 'moth1', JSON.stringify(r0));

  // 初始化失敗：以假時鐘快轉，前 fails 次載入時 WebGL 建立失敗。回傳各次載入的時刻（秒）
  const failing = async (url, fails, seconds) => {
    const page = await browser.newPage(), at = [];
    let now = 0;
    page.on('load', () => at.push(now));
    await page.clock.install();
    let n = 0;
    await page.addInitScript((k) => {
      const c = +(sessionStorage.getItem('loads') ?? 0) + 1;
      sessionStorage.setItem('loads', c);
      if (c > k) return;
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (t, ...a) { return t.startsWith('webgl') ? null : get.call(this, t, ...a); };
    }, fails);
    await page.goto(url);
    await page.waitForTimeout(300);
    for (; now < seconds; now++) { await page.clock.runFor(1000); await page.waitForTimeout(at.length > n ? 250 : 15); n = at.length; }
    const ready = await page.evaluate(() => document.body.classList.contains('ready'));
    await page.close();
    return { at, ready };
  };
  const gaps = ({ at }) => at.slice(1).map((t, k) => t - at[k]);
  const f4 = await failing(LOCAL, 5, 215), near = (g, w) => g.length === w.length && g.every((v, k) => Math.abs(v - w[k]) <= 2);
  check('WebGL 建立失敗時以 5、15、60、60… 秒重載，成功後停止', near(gaps(f4), [5, 15, 60, 60, 60]) && f4.ready, `間隔 ${gaps(f4).join('、')} s，ready=${f4.ready}`);
  const fp = await failing(`${BASE}?scene=simulator`, 99, 90);
  check('公開網站模式初始化失敗時不重載', fp.at.length === 1 && !fp.ready, `載入 ${fp.at.length} 次`);
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? `\nFAIL (${failed})` : '\nALL PASS');
process.exit(failed ? 1 : 0);
