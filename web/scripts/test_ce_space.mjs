// 亂紀元太空視角測試：切換來回地面畫面不變、天體位置與模擬資料一致、兩視角共用時間、缺檔報錯、主控台乾淨、效能。
// 用法：node scripts/test_ce_space.mjs [截圖輸出資料夾]（需 dev server 與 data/frames_dense.npz；HC_URL 可指定位址）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const BASE = `${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=chaotic_era`, OUT = process.argv[2];
const ROOT = fileURLToPath(new URL('../..', import.meta.url));
let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const errs = [];
const open = async (query, w = 1280, h = 720) => {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  p.on('pageerror', (e) => errs.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto(BASE + query);
  await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });
  return p;
};
const FRAMES = [300, 896, 1700];   // 恆紀元、巨日、飛星

// 1. 錄影模式：地面 → 太空（中間還換了時間）→ 地面，同一幀逐像素相同；太空確實是另一個畫面
{
  const p = await open('&record&w=1280&h=720');
  const r = await p.evaluate((frames) => {
    const T = window.trisolaris, d = T.debug, cv = document.querySelector('#view'), shot = (f) => { T.renderFrame(f); return cv.toDataURL(); };
    return frames.map((f) => { d.setView('ground'); const a = shot(f); d.setView('space'); const s = shot(f); shot(f + 200); d.setView('ground'); return { same: shot(f) === a, differs: s !== a }; });
  }, FRAMES);
  check('切換來回地面畫面逐像素相同（錄影）', r.every((x) => x.same && x.differs), JSON.stringify(r));

  // 2. 天體位置：以 Python 直接讀 npz（不經 orbits.bin），比世界座標與 1080p 投影
  const got = await p.evaluate((frames) => { const T = window.trisolaris, d = T.debug, S = d.space; d.setView('space');
    return frames.map((f) => { T.renderFrame(f); return { t: S.state.t, pos: S.bodies.map((o) => o.position.toArray()),
      vp: S.camera.projectionMatrix.clone().multiply(S.camera.matrixWorldInverse).elements.slice(), sun: d.space.state.sunDir.map((v) => v.toArray()) }; }); }, FRAMES);
  const py = `import json,sys,numpy as np
d=np.load('data/frames_dense.npz');t,y=d['t'],d['y']
print(json.dumps([[[np.interp(q,t,y[:,b*3+k]) for k in range(3)] for b in range(4)] for q in json.loads(sys.argv[1])]))`;
  const ref = JSON.parse(execFileSync('uv', ['run', 'python', '-c', py, JSON.stringify(got.map((g) => g.t))], { cwd: ROOT, encoding: 'utf8' }));
  const proj = (e, [x, y, z]) => { const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    return [(e[0] * x + e[4] * y + e[8] * z + e[12]) / w * 960, (e[1] * x + e[5] * y + e[9] * z + e[13]) / w * 540]; };
  let world = 0, px = 0;
  got.forEach((g, i) => g.pos.forEach((q, k) => { const [x, y, z] = ref[i][k], r3 = [x, z, -y], a = proj(g.vp, q), c = proj(g.vp, r3);
    world = Math.max(world, Math.hypot(...q.map((v, j) => v - r3[j]))); px = Math.max(px, Math.hypot(a[0] - c[0], a[1] - c[1])); }));
  check('天體位置與 npz 一致', world < 1e-3 && px < 1, `t = ${got.map((g) => g.t.toFixed(3)).join(' ')}：世界座標誤差 ${world.toExponential(1)}，投影 ${px.toExponential(1)} px`);

  // 3. 觀測者天頂：太空中太陽對天頂的仰角 = 地面視角同一幀的太陽仰角
  const elev = await p.evaluate((frames) => { const T = window.trisolaris, S = T.debug.space; let m = 0;
    for (const f of frames) { T.renderFrame(f); const up = S.orbits.zenith(S.state.t);
      for (let i = 0; i < 3; i++) m = Math.max(m, Math.abs(Math.asin(S.bodies[i].position.clone().sub(S.bodies[3].position).normalize().dot(up)) - Math.asin(S.state.sunDir[i].y))); }
    return m * 180 / Math.PI; }, FRAMES);
  check('觀測者地平面與地面天象一致', elev < 0.2, `太陽仰角最大差 ${elev.toFixed(3)}°`);

  // 4. 預設視角整段時間都看得到四個天體
  const off = await p.evaluate(() => { const T = window.trisolaris, S = T.debug.space; let m = 0;
    for (let f = 1; f <= T.frames; f += 25) { T.renderFrame(f); for (const o of S.bodies) { const q = o.position.clone().project(S.camera); m = Math.max(m, Math.abs(q.x), Math.abs(q.y)); } } return m; });
  check('預設視角涵蓋四個天體', off < 1, `畫面座標最大 ${off.toFixed(2)}（邊緣 = 1）`);
  await p.close();
}

// 5. 互動：按鈕與 V 切換、時間共用、第一人稱位置保留
{
  const p = await open('&frame=300', 1920, 1080);
  await p.waitForFunction(() => document.querySelector('#fps').textContent);   // ready 早於介面（shell）啟動
  const S = () => p.evaluate(() => ({ space: document.body.classList.contains('space'), f: +document.querySelector('#time').value, clock: document.querySelector('#clock').textContent,
    era: document.querySelector('#era').textContent, cam: window.trisolaris.debug.camera.position.toArray(), st: window.trisolaris.debug.space.state.t, gt: window.trisolaris.debug.state.t }));
  const drag = (f) => p.evaluate((v) => { const s = document.querySelector('#time'); s.value = v; s.dispatchEvent(new Event('input')); }, f);
  const settle = () => p.waitForTimeout(700);
  // 只比畫布：介面文字（fps 會變）與按鈕的滑鼠停留樣式不算
  const grab = () => p.locator('#view').screenshot({ style: '#hud, #bar, #help, #space-help, #view-toggle { visibility: hidden !important; }' });
  await p.keyboard.press('KeyP');
  await drag(300); await settle();
  const g0 = await S(), a = await grab();
  if (OUT) await p.screenshot({ path: `${OUT}/toggle_ground.png` });
  await p.click('#view-toggle'); await settle();
  const s0 = await S();
  if (OUT) await p.screenshot({ path: `${OUT}/toggle_space.png` });
  await p.keyboard.press('KeyV'); await settle();
  const g1 = await S(), c = await grab();
  check('暫停時切換來回：時間與畫面不變', !g0.space && s0.space && !g1.space && g0.f === s0.f && s0.f === g1.f && g0.clock === s0.clock && s0.st === g0.gt && a.equals(c), `f${g0.f} → f${s0.f} → f${g1.f}，t = ${g0.gt} / ${s0.st}`);

  await p.keyboard.press('KeyV'); await settle();
  for (const [f, era] of [[300, '恆紀元'], [896, '亂紀元・巨日'], [1700, '亂紀元・飛星']]) {   // 太空中拖曳時間
    await drag(f); await p.waitForTimeout(200);
    const s = await S();
    check(`太空視角拖曳到 f${f}`, s.f === f && s.era === era && s.clock.includes(`t = ${s.st.toFixed(2)}`), `${s.era}｜${s.clock}`);
    if (OUT) await p.screenshot({ path: `${OUT}/space_f${String(f).padStart(4, '0')}.png` });
  }
  await p.keyboard.press('KeyV'); await settle();
  const g2 = await S();
  check('拖曳後回地面：t 相同', g2.f === 1700 && g2.gt === g2.st, `地面 t = ${g2.gt}，太空 t = ${g2.st}`);

  await p.keyboard.press('KeyP');   // 播放中切換：時間連續前進，不重置
  const p0 = await S(); await p.keyboard.press('KeyV'); await settle(); const p1 = await S(); await p.waitForTimeout(500); const p2 = await S();
  check('播放中切換時間連續', p1.space && p1.f > p0.f && p2.f > p1.f && p2.f - p0.f < 120, `f ${p0.f} → ${p1.f} → ${p2.f}`);
  await p.keyboard.press('KeyF'); await p.keyboard.press('KeyT'); await p.waitForTimeout(1300);
  const d = await p.evaluate(() => { const s = window.trisolaris.debug.space; return [s.camera.position.distanceTo(s.bodies[3].position), s.controls.target.distanceTo(s.bodies[3].position)]; });
  check('跟隨行星', Math.abs(d[0] - 0.9) < 0.05 && d[1] < 1e-6, `鏡頭距行星 ${d[0].toFixed(3)}，對準誤差 ${d[1].toExponential(1)}`);
  if (OUT) await p.screenshot({ path: `${OUT}/space_follow.png` });

  await p.keyboard.press('KeyP'); await p.keyboard.press('KeyV'); await settle();   // 自由視角位置保留；太空中 WASD、C 不影響地面
  await p.keyboard.press('KeyC'); await settle();
  const w0 = await S(); await p.keyboard.press('KeyV'); await settle();
  await p.keyboard.press('KeyC'); await p.keyboard.down('KeyW'); await p.waitForTimeout(500); await p.keyboard.up('KeyW');
  await p.keyboard.press('KeyV'); await settle();
  const w1 = await S(), free = await p.evaluate(() => document.body.classList.contains('free'));
  await p.keyboard.down('KeyW'); await p.waitForTimeout(500); await p.keyboard.up('KeyW');
  const w2 = await S(), dist = (x, y) => Math.hypot(...x.cam.map((v, i) => v - y.cam[i]));
  check('自由視角切換後停在原處且能繼續走', free && dist(w0, w1) < 1e-6 && dist(w1, w2) > 0.5, `切換位移 ${dist(w0, w1).toFixed(4)} m，之後走 ${dist(w1, w2).toFixed(2)} m`);

  const ms = await p.evaluate(() => { const D = window.trisolaris.debug, gl = D.renderer.getContext(), px = new Uint8Array(4), sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    D.setView('space'); window.trisolaris.renderFrame(900); sync(); const t = performance.now(); for (let i = 0; i < 120; i++) window.trisolaris.renderFrame(900 + i); sync(); const r = (performance.now() - t) / 120; D.setView('ground'); return r; });
  check('太空視角 1080p ≥ 60 fps', ms < 1000 / 60, `${ms.toFixed(1)} ms/幀（${(1000 / ms).toFixed(0)} fps）`);
  await p.close();
}
check('主控台無錯誤', errs.length === 0, errs.slice(0, 3).join('｜') || '0 則');

// 6. 缺檔、截斷：載入時丟錯，載入畫面也顯示原因
for (const [name, reply, want] of [['缺 orbits.bin', { status: 404 }, /HTTP 404.*orbits\.bin/], ['orbits.bin 截斷', { status: 200, body: 'x' }, /orbits\.bin 大小不符/]]) {
  const p = await b.newPage(), msgs = [];
  p.on('pageerror', (e) => msgs.push(e.message));
  await p.route('**/orbits.bin', (r) => r.fulfill(reply));
  await p.goto(BASE + '&record&w=320&h=180');
  await p.waitForFunction(() => document.querySelector('#loading').textContent.includes('orbits.bin'), null, { timeout: 60000 }).catch(() => {});
  const text = await p.textContent('#loading');
  await p.waitForTimeout(200);
  check(`${name}時明確報錯`, want.test(text) && msgs.some((m) => want.test(m)) && !(await p.evaluate(() => document.body.classList.contains('ready'))), text);
  await p.close();
}
await b.close();
process.exit(failed ? 1 : 0);
