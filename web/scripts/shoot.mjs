// 以 Playwright 驅動本機 Chrome（GPU）逐幀算圖存檔，或量測每幀耗時。
// 用法：node scripts/shoot.mjs [--scene chaotic_era] --frames 103 915 [--out DIR] [--w 1920 --h 1080] [--bench 120 --start 900]
//       node scripts/shoot.mjs --range 1 2700 --out ../renders/web_frames   （錄整段）
//       --view space：錄太空視角（亂紀元），預設地面視角
//       --mb N：運動模糊子幀數（快門 180°，見各場景的 index.js）；預設 8，1 = 不模糊
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const list = (k) => { const i = argv.indexOf(`--${k}`); if (i < 0) return null;
  const out = []; for (let j = i + 1; j < argv.length && !argv[j].startsWith('--'); j++) out.push(+argv[j]); return out; };
const W = +opt('w', 1920), H = +opt('h', 1080), OUT = opt('out', 'shots');
const SCENE = opt('scene', 'chaotic_era');
const MB = +opt('mb', 8);
const url = `${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=${SCENE}&record&w=${W}&h=${H}&mb=${MB}${opt('view', '') && `&view=${opt('view')}`}`;

const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader=false'] });
const page = await browser.newPage({ viewport: { width: W, height: H } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
const t0 = Date.now();
await page.goto(url);
await page.waitForFunction(() => document.body.classList.contains('ready') || window.__fail, null, { timeout: 180000 })
  .catch((e) => { console.log(errors.join('\n')); throw e; });
console.log(`=== ready in ${((Date.now() - t0) / 1000).toFixed(1)} s; GPU: ${await page.evaluate(() => {
  const B = window.trisolaris.backend;
  if (B?.isWebGPUBackend) return `WebGPU ${B.adapterInfo?.vendor ?? ''} ${B.adapterInfo?.architecture ?? ''}`;
  const gl = document.querySelector('#view').getContext('webgl2'); const d = gl.getExtension('WEBGL_debug_renderer_info');
  return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'unknown'; })} ===`);

const save = async (f) => {
  const data = await page.evaluate((fr) => { window.trisolaris.renderFrame(fr);
    return document.querySelector('#view').toDataURL('image/png'); }, f);
  fs.writeFileSync(path.join(OUT, `f_${String(f).padStart(4, '0')}.png`), Buffer.from(data.split(',')[1], 'base64'));
};
fs.mkdirSync(OUT, { recursive: true });
const frames = list('frames');
const range = list('range');
if (frames) for (const f of frames) await save(f);
if (range) {
  const t1 = Date.now();
  for (let f = range[0]; f <= range[1]; f++) {
    await save(f);
    if (f % 100 === 0) console.log(`frame ${f}  ${((Date.now() - t1) / (f - range[0] + 1)).toFixed(0)} ms/frame`);
  }
}
const bench = +opt('bench', 0);
if (bench) {
  const start = +opt('start', 900);
  // WebGPU 的繪製只是提交指令，前後都要等 GPU 做完才是真正的耗時；WebGL 版沿用原本的量法
  const ms = await page.evaluate(async ([s, n]) => { const T = window.trisolaris; await T.gpuSync?.(); const t = performance.now();
    for (let f = s; f < s + n; f++) T.renderFrame(f); await T.gpuSync?.(); return (performance.now() - t) / n; }, [start, bench]);
  console.log(`=== bench: ${ms.toFixed(1)} ms/frame (${(1000 / ms).toFixed(0)} fps) over ${bench} frames from ${start}, ${W}x${H} ===`);
}
if (errors.length) console.log(`=== ${errors.length} console messages ===\n` + [...new Set(errors)].slice(0, 20).join('\n'));
await browser.close();
