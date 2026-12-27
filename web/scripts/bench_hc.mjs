// 人列計算機的效能剖析：在幾個代表幀，各設定交錯輪流量 30 幀（最後讀回 1 像素同步），取 5 輪中位數。
// 用法：node scripts/bench_hc.mjs [W H]；量測時 GPU 上不能有其他工作
import { chromium } from 'playwright';
const W = +(process.argv[2] || 1920), H = +(process.argv[3] || 1080);
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: W, height: H } });
await p.goto(`${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=human_computer&record&w=${W}&h=${H}`);
await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
const r = await p.evaluate(() => {
  const d = window.trisolaris.debug;
  const gl = d.renderer.getContext(), px = new Uint8Array(4);
  const sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const cfg = {
    full: () => {},
    'far hidden': () => { d.army.far.visible = false; },
    'near hidden': () => { d.army.near.visible = false; },
  };
  const reset = () => { d.army.far.visible = d.army.near.visible = true; };
  const out = {};
  for (const f of [120, 330, 600, 1100, 1850, 2400, 2850, 3300]) {
    const ms = Object.fromEntries(Object.keys(cfg).map((k) => [k, []]));
    for (let round = 0; round < 5; round++) {
      for (const [k, set] of Object.entries(cfg)) {
        reset(); set();
        window.trisolaris.renderFrame(f); sync();
        const t = performance.now();
        for (let i = 0; i < 30; i++) window.trisolaris.renderFrame(f + i * 0.01);
        sync();
        ms[k].push((performance.now() - t) / 30);
      }
    }
    reset();
    out[f] = Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, v.sort((a, c) => a - c)[2].toFixed(1)]));
  }
  return out;
});
console.log(`=== ms/frame (median of 5), ${W}x${H} ===`);
for (const [f, v] of Object.entries(r)) console.log(`frame ${f}: ` + Object.entries(v).map(([k, x]) => `${k} ${x}`).join(' | '));
await b.close();
