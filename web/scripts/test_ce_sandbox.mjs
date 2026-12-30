// 推演沙盒瀏覽器測試：載入目前時刻、推演與原資料一致、輸入檢查、開始／暫停／重置、推演中切換視角、離開後資料播放與地面畫面不變、效能。
// 用法：node scripts/test_ce_sandbox.mjs [截圖輸出資料夾]（需 dev server；HC_URL 可指定位址）
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

const URL_ = `${process.env.HC_URL ?? 'http://localhost:5173'}/?scene=chaotic_era&frame=300`, OUT = process.argv[2];
let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } }), errs = [];
p.on('pageerror', (e) => errs.push(e.message));
p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
await p.goto(URL_);
await p.waitForFunction(() => document.querySelector('#fps').textContent, null, { timeout: 120000 });
const settle = (ms = 700) => p.waitForTimeout(ms);
const md5 = async () => createHash('md5').update(await p.locator('#view').screenshot({ style: 'body > :not(#view) { visibility: hidden !important; }' })).digest('hex');
const ui = () => p.evaluate(() => { const s = window.trisolaris.debug.sandbox, q = (x) => document.querySelector(x); return { mode: s.mode, t: s.sim?.t, frame: +q('#time').value, space: document.body.classList.contains('space'),
  go: q('[data-act=go]').textContent, goOff: q('[data-act=go]').disabled, error: q('#sandbox .error').textContent, bad: [...document.querySelectorAll('#sandbox .bad')].map((e) => e.dataset.key).join(),
  locked: [...document.querySelectorAll('#sandbox [data-key]')].every((e) => e.disabled), era: q('#era').textContent, clock: q('#clock').textContent, readout: q('#readout').textContent,
  values: [...document.querySelectorAll('#sandbox [data-key]')].map((e) => (e.type === 'checkbox' ? e.checked : e.value)).join() }; });
const act = (a) => p.click(`[data-act=${a}]`), fill = (k, v) => p.fill(`[data-key="${k}"]`, v);

// 基準：暫停在 f300 的地面與太空畫面
await p.keyboard.press('KeyP');
await p.evaluate(() => { const s = document.querySelector('#time'); s.value = 300; s.dispatchEvent(new Event('input')); });
await settle();
const ground = await md5();

// 0. 剛切到太空、還沒畫第一幀就開啟沙盒：仍載入時間軸目前的幀（第一次進太空；去過太空後在地面換了時間）
const instant = [];
for (const f of [300, 1500]) {
  instant.push(await p.evaluate(async (f) => {
    const D = window.trisolaris.debug, q = (s) => document.querySelector(s), { frames } = await (await fetch('scenes/chaotic_era/timeline.json')).json();
    q('#time').value = f; q('#time').dispatchEvent(new Event('input'));
    const seen = D.space.state.t;
    await new Promise((done) => {
      new MutationObserver((_, o) => { if (document.body.classList.contains('space')) { o.disconnect(); q('#sandbox-open').click(); done(); } }).observe(document.body, { attributeFilter: ['class'] });
      q('#view-toggle').click();
    });
    const s = D.sandbox.sim, t = frames[f - 1].t, h = D.space.meta.dt, at = (u, i) => { const v = D.space.orbits.at(u, i); return [v.x, -v.z, v.y]; };
    let pos = 0, vel = 0;
    for (let i = 0; i < 4; i++) { const c = at(t, i), a = at(t - h, i), b = at(t + h, i); for (let k = 0; k < 3; k++) { pos = Math.max(pos, Math.abs(c[k] - s.x[i * 3 + k])); vel = Math.max(vel, Math.abs((b[k] - a[k]) / (2 * h) - s.v[i * 3 + k])); } }
    return { t, seen, pos, vel, early: D.space.state.t === seen };   // early：開啟時太空視角確實還沒更新
  }, f));
  await p.click('[data-act=close]'); await settle(300); await p.keyboard.press('KeyV'); await settle();
}
check('剛切到太空立即開啟：載入目前幀', instant.every((r) => r.early && r.seen !== r.t && r.pos < 2e-6 && r.vel < 2e-6), instant.map((r) => `t = ${r.t.toFixed(3)}（太空視角停在 ${r.seen.toFixed(3)}）位置誤差 ${r.pos.toExponential(1)}、速度誤差 ${r.vel.toExponential(1)}`).join('；'));
const edge = await p.evaluate(async () => {
  const { stateAt } = await import('/src/scenes/chaotic_era/sandbox.js'), { orbits } = window.trisolaris.debug.space, { t0, dt, samples } = orbits.meta, t1 = t0 + (samples - 1) * dt;
  const same = (a, b) => JSON.stringify(stateAt(orbits, a)) === JSON.stringify(stateAt(orbits, b));
  return { same: same(0, t0) && same(t1 + 9, t1), speed: [0, t1 + 9].map((t) => Math.min(...stateAt(orbits, t).vel.map((v) => Math.hypot(...v)))) };
});
check('時間超出資料範圍時夾到端點，速度不為 0', edge.same && edge.speed.every((v) => v > 0.01 && v < 100), `最小速率 ${edge.speed.map((v) => v.toFixed(2)).join('、')}`);
await p.evaluate(() => { const s = document.querySelector('#time'); s.value = 300; s.dispatchEvent(new Event('input')); });
await settle();
await p.keyboard.press('KeyV'); await settle();
const cam0 = await p.evaluate(() => window.trisolaris.debug.space.camera.position.toArray());

// 1. 載入目前時刻：直接讀 orbits.bin 比對位置，速度以取樣差分比對
await p.click('#sandbox-open'); await settle(300);
const now = await p.evaluate(async () => {
  const D = window.trisolaris.debug, s = D.sandbox.sim, m = D.space.meta, t = D.space.state.t, d = new Float32Array(await (await fetch('scenes/chaotic_era/orbits.bin')).arrayBuffer());
  const i = Math.floor((t - m.t0) / m.dt), w = (t - m.t0) / m.dt - i, sim = (a, n) => { const o = (n * 4 + a) * 3; return [d[o], -d[o + 2], d[o + 1]]; };
  let pos = 0, vel = 0;
  for (let a = 0; a < 4; a++) { const p0 = sim(a, i), p1 = sim(a, i + 1); for (let k = 0; k < 3; k++) { pos = Math.max(pos, Math.abs(p0[k] + (p1[k] - p0[k]) * w - s.x[a * 3 + k])); vel = Math.max(vel, Math.abs((p1[k] - p0[k]) / m.dt - s.v[a * 3 + k])); } }
  return { t, pos, vel };
});
check('載入目前時刻＝orbits.bin', now.pos < 2e-6 && now.vel < 0.02, `t = ${now.t.toFixed(3)}，位置誤差 ${now.pos.toExponential(1)}，速度誤差 ${now.vel.toExponential(1)}`);
if (OUT) await p.screenshot({ path: `${OUT}/panel.png` });

// 2. 輸入檢查：每種錯誤都標出欄位且不能開始，改回後恢復
const cases = [['pos.0.0', 'abc'], ['vel.3.2', ''], ['mass.1', '0'], ['mass.1', '-2'], ['temp.2', '500'], ['temp.2', '99999']], seen = [];
for (const [k, v] of cases) {
  const old = await p.inputValue(`[data-key="${k}"]`);
  await fill(k, v); const u = await ui(); await fill(k, old); const back = await ui();
  seen.push(u.bad === k && u.goOff && u.error && !back.goOff && !back.error);
}
check('輸入檢查', seen.every(Boolean), cases.map((c, i) => `${c.join('=')} ${seen[i]}`).join('、'));

// 3. 開始／鎖定／暫停／繼續／重置
const before = await ui();
await act('go'); await settle(1500);
const r1 = await ui();
check('開始後推進並鎖定輸入', r1.mode === 'run' && r1.t > 0.1 && r1.locked && r1.frame === before.frame, `t = ${r1.t.toFixed(2)}｜${r1.era}｜${r1.readout.replaceAll('\n', '｜')}`);
await p.keyboard.press('KeyV'); await settle(500);
const v = await ui();
await p.keyboard.press('KeyV'); await settle(500);
const v2 = await ui();
check('推演中按 V：切到地面再切回，推演不中斷', !v.space && v.mode === 'run' && v.t > r1.t && v2.space && v2.mode === 'run' && v2.t > v.t, `t = ${r1.t.toFixed(2)} → ${v.t.toFixed(2)} → ${v2.t.toFixed(2)}`);
await p.keyboard.press('KeyP'); const a1 = await ui(); await settle(400); const a2 = await ui();
await act('go'); await settle(400); const a3 = await ui();
check('暫停與繼續', a1.mode === 'pause' && a1.t === a2.t && a3.mode === 'run' && a3.t > a2.t, `${a1.t.toFixed(3)} → ${a2.t.toFixed(3)} → ${a3.t.toFixed(3)}`);
await act('reset'); await settle(200); const a4 = await ui();
check('重置回輸入值', a4.mode === 'edit' && a4.t === 0 && !a4.locked && a4.values === before.values, `${a4.go}｜t = ${a4.t}`);

// 4. 從目前時刻推演 1 單位後仍與原資料的軌跡相符（獨立積分器 DOP853）
const follow = await p.evaluate(() => { const D = window.trisolaris.debug, { sim, advance } = D.sandbox, t = D.space.state.t; let e = 0; advance(1);
  for (let a = 0; a < 4; a++) { const q = D.space.orbits.at(t + sim.t, a); e = Math.max(e, Math.hypot(q.x - sim.x[a * 3], q.y - sim.x[a * 3 + 2], q.z + sim.x[a * 3 + 1])); } return { e, t: sim.t, drift: sim.drift() }; });
check('推演 1 單位與原資料相符', follow.e < 0.01 && Math.abs(follow.drift) < 1e-6, `最大位置差 ${follow.e.toExponential(1)}，能量漂移 ${follow.drift.toExponential(1)}`);

// 5. 預設、收束與顯示、效能
await p.click('[data-preset=random]'); const rnd = await ui();
await p.click('[data-preset=figure8]'); const fig = await ui();
check('8 字形與隨機預設可直接開始', !rnd.goOff && !fig.goOff && rnd.values !== fig.values, '皆無輸入錯誤');
await fill('vel.2.1', '-4'); await act('go');
await p.evaluate(() => window.trisolaris.debug.sandbox.advance(1.6)); await settle(200);
const out = await ui();
check('飛太遠時顯示折返中', out.readout.includes('折返中'), out.readout.split('\n')[1]);
await act('reset'); await p.click('[data-preset=figure8]'); await act('go'); await p.evaluate(() => window.trisolaris.debug.sandbox.advance(1.5)); await settle(2500);
if (OUT) await p.screenshot({ path: `${OUT}/running.png` });
const ms = await p.evaluate(() => { const D = window.trisolaris.debug, gl = D.renderer.getContext(), px = new Uint8Array(4), sync = () => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  sync(); const t = performance.now(); for (let i = 0; i < 120; i++) D.space.update(300, 1 / 60); sync(); return (performance.now() - t) / 120; });
check('推演中 1080p ≥ 60 fps', ms < 1000 / 60, `${ms.toFixed(1)} ms/幀（${(1000 / ms).toFixed(0)} fps）`);

// 5b. 每幀步數有上限：兩顆質量 0.02 的太陽接觸距離短，基準步長等分成 14 份；4×、一幀 100 ms 需約 6500 步，只算到上限
await act('reset'); await fill('mass.0', '0.02'); await fill('mass.1', '0.02'); await fill('pos.3.0', '3'); await p.selectOption('#speed', '4'); await act('go');
const cap = await p.evaluate(() => { const D = window.trisolaris.debug, s = D.sandbox.sim, n = s.steps; D.space.update(300, 0.1); return { n: s.steps - n, dt: s.dt }; });
check('每幀步數有上限', cap.n > 1000 && cap.n <= 5001, `${cap.n} 步，步長 ${cap.dt.toExponential(2)}`);
await p.selectOption('#speed', '1');

// 5c. 太陽相撞：顯示是哪兩顆，天體、時間與地面天象都停住，不能繼續；重置後可再推演
await act('reset'); await p.click('[data-preset=figure8]');
for (const [k, x] of [['pos.0', [-0.2, 0, 0]], ['pos.1', [0.2, 0, 0]], ['pos.2', [0, 3, 0]], ['pos.3', [0, -2, 0]], ['vel.0', [0, 0, 0]], ['vel.1', [0, 0, 0]]]) for (let i = 0; i < 3; i++) await fill(`${k}.${i}`, String(x[i]));
await act('go'); await p.evaluate(() => window.trisolaris.debug.sandbox.advance(1)); await settle(300);
const frozen = () => p.evaluate(() => { const S = window.trisolaris.debug.sandbox; return { hit: S.sim.collision, t: S.sim.t, mode: S.mode, sky: JSON.stringify([S.live.sun, S.live.el]), off: document.querySelector('#sandbox [data-act=go]').disabled }; });
const h1 = await frozen(), hu = await ui();
await p.keyboard.press('KeyP'); await p.keyboard.press('KeyV'); await settle(600);
const h2 = await frozen(), hg = await ui();
await p.keyboard.press('KeyV'); await settle(300);
check('太陽相撞：顯示並停住，天空不再前進', h1.hit?.i === 0 && h1.hit.j === 1 && h1.off && h1.mode === 'pause' && JSON.stringify(h1) === JSON.stringify(h2) && [hu, hg].every((u) => u.era === '太陽 A 與太陽 B 相撞，推演停止'), `t = ${h1.t.toFixed(3)}｜${hu.era}｜${hg.era}`);
await act('reset'); await p.click('[data-preset=figure8]'); await act('go'); await settle(400);
const again = await ui();
check('相撞後重置可再推演', again.mode === 'run' && again.t > 0, `t = ${again.t.toFixed(3)}`);

// 6. 沙盒內質心漂移、轉動並縮放鏡頭、切換跟隨後直接離開
const followText = () => p.textContent('#follow'), camAt = () => p.evaluate(() => window.trisolaris.debug.space.camera.position.toArray()), gap = (a, c) => Math.hypot(...a.map((x, i) => x - c[i]));
const label0 = await followText();
await act('reset'); await p.click('[data-preset=figure8]'); await fill('vel.2.1', '-4'); await act('go');
await p.evaluate(() => window.trisolaris.debug.sandbox.advance(1));
await p.mouse.move(1200, 500); await p.mouse.down(); await p.mouse.move(1450, 600, { steps: 5 }); await p.mouse.up(); await p.mouse.wheel(0, 400);
await p.keyboard.press('KeyF'); await settle(1000);
const moved = { cam: gap(await camAt(), cam0), label: await followText() };
check('沙盒內鏡頭與跟隨狀態確實改變', moved.cam > 0.5 && moved.label !== label0, `鏡頭移動 ${moved.cam.toFixed(2)}，${label0} → ${moved.label}`);

// 離開沙盒：時間、鏡頭、地面畫面都與進入前相同，資料播放能繼續
await act('close'); await settle(300);
const end = await ui(), cam1 = await camAt(), label1 = await followText();
check('離開後時間與鏡頭還原', end.mode === 'off' && end.frame === before.frame && gap(cam1, cam0) < 1e-6 && label1 === label0 && end.clock.includes('模擬時間'), `${end.clock}｜鏡頭差 ${gap(cam1, cam0).toExponential(1)}｜${label1}`);
await p.keyboard.press('KeyV'); await settle();
const g2 = await md5();
check('離開後地面畫面不變（md5）', g2 === ground, `${ground} / ${g2}`);
await p.keyboard.press('KeyP'); await settle(500);
const play = await ui();
check('資料播放可繼續', play.frame > end.frame, `f${end.frame} → f${play.frame}`);
check('主控台無錯誤', errs.length === 0, errs.slice(0, 3).join('｜') || '0 則');
await b.close();
process.exit(failed ? 1 : 0);
