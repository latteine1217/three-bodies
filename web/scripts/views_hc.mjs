// 自由視角截圖（需 dev server）：node scripts/views_hc.mjs <輸出前綴> '[[[x,y,z],[看向 x,y,z],全陣啟動 0|1], ...]'
// 每個視角存成 <前綴>_<序號>.png（960×540）。座標為 three.js 世界座標（公尺）；HC_URL 可指定 dev server。
import { chromium } from 'playwright';
const out = process.argv[2];
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 960, height: 540 } });
await p.goto(`${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=human_computer`);
await p.waitForFunction(() => document.body.classList.contains('ready'));
await p.waitForTimeout(1500);
await p.keyboard.press('KeyC');
await p.waitForFunction(() => document.body.classList.contains('free'));
await p.addStyleTag({ content: '#hc-panel, #hud, #bar, #help { display: none !important; }' });
const H = 3240;
const views = JSON.parse(process.argv[3]);
for (const [k, [pos, look, active]] of views.entries()) {
  await p.evaluate(([pos, look, active]) => { const d = window.trisolaris.debug; d.player.disable();
    d.live.start = active ? -100 : 1e9; d.camera.position.set(...pos); d.camera.lookAt(...look); }, [pos, look, active]);
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${out}_${k}.png` });
}
await b.close();
