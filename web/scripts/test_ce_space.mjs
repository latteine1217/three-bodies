// 三體模擬器太空視角測試：天體位置與推演一致、與地面天象一致、來回切換畫面不變、起始視角、跟隨、變速、慣性清除、環境光、缺檔報錯、效能。
// 用法：node scripts/test_ce_space.mjs（需 dev server；HC_URL 可指定位址）
import { chromium } from 'playwright';

const BASE = `${(process.env.HC_URL ?? 'http://localhost:5173').replace(/\/$/, '')}/?scene=simulator`;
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
  await p.evaluate(() => { window.__bodies = () => window.trisolaris.debug.stage.source.bodies; });   // 三顆太陽與行星
  return p;
};

// 1. 錄影模式（沒有動畫迴圈）：地面 → 太空 → 地面，同一時刻逐像素相同；太空確實是另一個畫面
const TIMES = [0.05, 2.9, 6.6];   // 恆紀元、巨日、飛星
{
  const p = await open('&view=ground&record&w=1280&h=720');
  // 推進到各時刻後暫停；t 是累計的模擬時間
  const r = await p.evaluate((times) => {
    const T = window.trisolaris, D = T.debug, cv = document.querySelector('#view'), shot = (n = 1) => { for (let i = 0; i < n; i++) T.renderFrame(1); return cv.toDataURL(); };
    // 錄影模式沒有鍵盤操作，以倍速停住時鐘
    document.querySelector('#speed').replaceChildren(new Option('stop', '1e-12', true, true));
    return times.map((t) => { D.advance(t - D.sim.t); D.setView('ground'); const a = shot(3); D.setView('space'); const s = shot(3); D.setView('ground'); return { t: D.sim.t, same: shot(3) === a, differs: s !== a }; });
  }, TIMES);
  check('切換來回地面畫面逐像素相同（錄影）', r.every((x) => x.same && x.differs), JSON.stringify(r));
  await p.close();

  // 1b. ?view=ground 開頁即為地表；預設為太空，與從地面切過去的畫面相同
  const still = (q, view) => q.evaluate((view) => { const T = window.trisolaris, D = T.debug, v0 = D.view; document.querySelector('#speed').replaceChildren(new Option('stop', '1e-12', true, true));
    if (view) D.setView(view); for (let i = 0; i < 3; i++) T.renderFrame(1); return [v0, document.querySelector('#view').toDataURL()]; }, view);
  const g = await open('&view=ground&record&w=1280&h=720'), [v1, ground] = await still(g), [, via] = await still(g, 'space'); await g.close();
  const q = await open('&record&w=1280&h=720'), [v2, direct] = await still(q);
  check('?view=ground 與預設的起始視角', v1 === 'ground' && v2 === 'space' && direct === via && direct !== ground, `起始 ${v1}／${v2}，與切換到太空相同 ${direct === via}，與地面不同 ${direct !== ground}`);

  // 2. 畫面上的天體位置 = 推演的位置（模擬座標 z 向上，畫面 Y 向上），另比 1080p 投影
  const pos = await q.evaluate((times) => { const T = window.trisolaris, D = T.debug, V = D.THREE.Vector3; let world = 0, px = 0, off = 0;
    for (const t of times) { D.advance(t - D.sim.t); T.renderFrame(1); const x = D.sim.x, cam = D.stage.camera;
      window.__bodies().forEach((o, i) => { const want = new V(x[i * 3], x[i * 3 + 2], -x[i * 3 + 1]), got = o.getWorldPosition(new V()); world = Math.max(world, got.distanceTo(want));
        const a = got.project(cam), c = want.project(cam); px = Math.max(px, Math.hypot((a.x - c.x) * 960, (a.y - c.y) * 540)); }); }
    return { world, px, n: window.__bodies().length }; }, TIMES);
  check('天體位置與推演一致', pos.n === 4 && pos.world < 1e-3 && pos.px < 1, `t = ${TIMES.join(' ')}：世界座標誤差 ${pos.world.toExponential(1)}，投影 ${pos.px.toExponential(1)} px`);

  // 3. 太空中太陽對觀測者天頂的仰角 = 同一時刻地面天象的仰角
  const elev = await q.evaluate(async (times) => { const D = window.trisolaris.debug, T = window.trisolaris, V = D.THREE.Vector3;
    const { horizon } = await import('/src/scenes/chaotic_era/live.js'), { makeObserver } = await import('/src/scenes/simulator/presets.js'), ob = makeObserver(D.config.observer);
    await D.ensureGround(); D.selectPreset('chaotic_era'); let m = 0;
    for (const t of times) { D.advance(t - D.sim.t); D.setView('space'); T.renderFrame(1); const [u0, u1, u2] = horizon(ob, D.sim.t).up, up = new V(u0, u2, -u1), B = window.__bodies().map((o) => o.getWorldPosition(new V())); D.setView('ground'); T.renderFrame(1);
      for (let i = 0; i < 3; i++) m = Math.max(m, Math.abs(Math.asin(B[i].sub(B[3]).normalize().dot(up)) - Math.asin(D.groundState.sunDir[i].y))); }
    D.setView('space'); return m * 180 / Math.PI; }, TIMES);
  check('太空的天體方位與地面天象一致', elev < 0.2, `太陽仰角最大差 ${elev.toFixed(3)}°`);

  // 4. 預設視角在「亂紀元」預設的前 10 單位（同影片的時間範圍）都看得到四個天體
  const off = await q.evaluate(() => { const T = window.trisolaris, D = T.debug, V = D.THREE.Vector3; let m = 0; D.selectPreset('chaotic_era'); D.stage.resetView();
    while (D.sim.t < 10) { D.advance(0.1); T.renderFrame(1); for (const o of window.__bodies()) { const v = o.getWorldPosition(new V()).project(D.stage.camera); m = Math.max(m, Math.abs(v.x), Math.abs(v.y)); } } return m; });
  check('預設視角涵蓋四個天體', off < 1, `畫面座標最大 ${off.toFixed(2)}（邊緣 = 1）`);
  await q.close();
}

// 5. 互動：按鈕與 V 切換、跟隨、效能
{
  const p = await open('&view=ground', 1920, 1080), settle = () => p.waitForTimeout(700);
  await p.waitForFunction(() => document.querySelector('#fps').textContent);   // ready 早於介面（shell）啟動
  const S = () => p.evaluate(() => { const D = window.trisolaris.debug; return { view: D.view, t: D.sim.t, gt: D.groundState.t, clock: document.querySelector('#clock').textContent, btn: document.querySelector('#view-toggle').textContent, orbit: D.stage.controls.enabled }; });
  const grab = () => p.locator('#view').screenshot({ style: 'body > :not(#view) { visibility: hidden !important; }' });   // 只比畫布
  await p.keyboard.press('KeyP'); await settle();
  const g0 = await S(), a = await grab();
  await p.click('#view-toggle'); await settle(); const s0 = await S();
  await p.keyboard.press('KeyV'); await settle(); const g1 = await S(), c = await grab();
  check('暫停時切換來回：時間與畫面不變', g0.view === 'ground' && s0.view === 'space' && g1.view === 'ground' && g0.t === s0.t && s0.t === g1.t && g0.gt === g1.gt && g0.clock === s0.clock && a.equals(c), `t = ${g0.t} / ${s0.t} / ${g1.t}`);
  check('切換按鈕的文字與軌道控制跟著視角', !g0.orbit && s0.orbit && !g1.orbit && s0.btn !== g0.btn && g1.btn === g0.btn, `「${g0.btn}」→「${s0.btn}」→「${g1.btn}」`);

  await p.keyboard.press('KeyV'); await settle(); await p.keyboard.press('KeyF'); await p.waitForTimeout(1300);
  const d = await p.evaluate(() => { const D = window.trisolaris.debug, s = D.stage, q = window.__bodies()[3].getWorldPosition(new D.THREE.Vector3()); return [s.camera.position.distanceTo(q), s.controls.target.distanceTo(q)]; });
  check('跟隨行星', Math.abs(d[0] - 0.9) < 0.05 && d[1] < 1e-6, `鏡頭距行星 ${d[0].toFixed(3)}，對準誤差 ${d[1].toExponential(1)}`);
  await p.keyboard.press('KeyF'); await p.keyboard.press('KeyP');
  const ms = await p.evaluate(async () => { const T = window.trisolaris, sync = T.gpuSync;
    T.renderFrame(1); await sync(); const t = performance.now(); for (let i = 0; i < 120; i++) T.renderFrame(1); await sync(); return (performance.now() - t) / 120; });
  check('太空視角推演中 1080p ≥ 60 fps', ms < 1000 / 60, `${ms.toFixed(1)} ms/幀（${(1000 / ms).toFixed(0)} fps）`);
  await p.close();
}

// 5b. 變速、慣性、回地面首幀的環境光
{
  const p = await open('&view=ground'), settle = () => p.waitForTimeout(700);
  await p.waitForFunction(() => document.querySelector('#fps').textContent);
  await p.keyboard.press('KeyV'); await settle();
  // [ ]：選單與實際推演速率都要改變。推演速率隨天上最快的東西調整，把行星放到遠處，只剩固定的自轉，速率才能互相比較
  await p.evaluate(() => { for (const [k, v] of [['pos.3.1', 9], ['vel.3.1', 30]]) { const e = document.querySelector(`[data-key="${k}"]`); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); } document.querySelector('[data-act="apply"]').click(); });
  const speed = () => p.evaluate(() => +document.querySelector('#speed').value);
  const rate = async () => { const s = () => p.evaluate(() => [performance.now(), window.trisolaris.debug.sim.t]);
    const a = await s(); await p.waitForTimeout(800); const c = await s(); return (c[1] - a[1]) / (c[0] - a[0]) * 1000; };
  const v0 = await speed(), r0 = await rate();
  await p.keyboard.press('BracketRight'); const v1 = await speed(), r1 = await rate();
  await p.keyboard.press('BracketLeft'); await p.keyboard.press('BracketLeft'); const v2 = await speed(), r2 = await rate();
  const near = (r, v) => Math.abs(r / r0 / (v / v0) - 1) < 0.2;
  check('太空視角 [ ] 變速', v1 > v0 && v2 < v0 && near(r1, v1) && near(r2, v2), `${v0}× ${r0.toFixed(3)}、${v1}× ${r1.toFixed(3)}、${v2}× ${r2.toFixed(3)} 單位/秒`);

  // 拖曳放開後仍在滑行時離開太空：離開當下鏡頭不跳，切回後不再漂移。同一個 evaluate 內同步執行，不受動畫迴圈影響
  await p.keyboard.press('KeyP');
  await p.mouse.move(500, 300); await p.mouse.down(); await p.mouse.move(800, 340, { steps: 4 }); await p.mouse.up();
  const m = await p.evaluate(() => { const T = window.trisolaris, D = T.debug, cam = D.stage.camera.position;
    const a = cam.clone(); T.renderFrame(1); const glide = cam.distanceTo(a), c = cam.clone();
    D.setView('ground'); T.renderFrame(1); const jump = cam.distanceTo(c);
    D.setView('space'); for (let i = 0; i < 30; i++) T.renderFrame(1); return { glide, jump, drift: cam.distanceTo(c) }; });
  check('離開太空視角清掉拖曳慣性', m.glide > 1e-3 && m.jump < 1e-9 && m.drift < 1e-6, `離開前每幀滑 ${m.glide.toExponential(1)}，離開時跳 ${m.jump.toExponential(1)}，切回後漂移 ${m.drift.toExponential(1)}`);

  // 回地面首幀就重算環境光：envEvery = 3，連試 3 次涵蓋計數器的每個相位；對照組不切換，3 幀只算 1 次
  const env = await p.evaluate(() => { const T = window.trisolaris, D = T.debug, sky = D.ground.sky, orig = sky.renderCube; let n = 0;
    sky.renderCube = function (...a) { n++; return orig.apply(this, a); };
    const count = () => { n = 0; T.renderFrame(1); return n; };
    const first = [0, 1, 2].map(() => { D.setView('space'); T.renderFrame(1); D.setView('ground'); return count(); });
    const plain = [0, 1, 2].map(count);
    sky.renderCube = orig; return { first, plain }; });
  check('回地面首幀即重算環境光', env.first.join() === '1,1,1' && env.plain.reduce((a, c) => a + c) === 1, `切回首幀 ${env.first}；未切換連續 3 幀 ${env.plain}`);
  await p.close();
}
check('主控台無錯誤', errs.length === 0, errs.slice(0, 3).join('｜') || '0 則');

// 6. 地表素材缺檔、截斷：載入時丟錯，畫面上的訊息說明原因；錄影模式中止，不退回太空視角
for (const [name, reply, want] of [['缺 rocks.bin', { status: 404 }, /HTTP 404.*rocks\.bin/], ['rocks.bin 截斷', { status: 200, body: 'x' }, /rocks\.bin 大小不符/]]) {
  const p = await b.newPage(), msgs = [];
  p.on('pageerror', (e) => msgs.push(e.message));
  await p.route('**/rocks.bin', (r) => r.fulfill(reply));
  await p.goto(`${BASE}&view=ground&record&w=320&h=180`);
  const text = await p.waitForFunction(() => { const s = document.querySelector('[data-notice="load"]:not([hidden]) [data-reason]')?.textContent; return s?.includes('rocks.bin') && s; }, null, { timeout: 60000 }).then((h) => h.jsonValue(), () => '沒有提示');
  await p.waitForTimeout(200);
  check(`${name}時明確報錯`, want.test(text) && msgs.some((m) => want.test(m)) && !(await p.evaluate(() => document.body.classList.contains('ready'))), text);
  await p.close();
}
await b.close();
process.exit(failed ? 1 : 0);
