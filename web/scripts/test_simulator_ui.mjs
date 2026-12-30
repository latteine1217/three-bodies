// 三體模擬器瀏覽器整合測試：選單入口、太空即時啟動（不預載地表）、預設切換、儀表板圖表與分頁、輸入驗證、分享連結還原、按需載入地表、
// 地表自由視角（加減速、跳躍、滑鼠與觸控轉頭、打字不移動、來回太空保留位置）與行動端響應式版面。
// 用法：node scripts/test_simulator_ui.mjs [截圖輸出資料夾]（需 dev server；HC_URL 可指定位址）
// 測部署版（build:deploy 的輸出，只有模擬器）時加環境變數 DEPLOY=1：第 1 段改為檢查首頁直接進入模擬器、沒有選單。
import fs from 'node:fs';
import { chromium } from 'playwright';

const BASE = process.env.HC_URL ?? 'http://localhost:5173';
const DEPLOY = process.env.DEPLOY === '1';
const OUT = process.argv[2];
if (OUT) fs.mkdirSync(OUT, { recursive: true });

let failed = 0;
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`);
  if (!ok) failed++;
};

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});

const errs = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errs.push(`console: ${m.text()}`); });

// 1. 首頁。部署版：直接進入模擬器，舊的電影版連結也是；dev：選單第一項為三體模擬器
if (DEPLOY) {
  for (const q of ['', '?scene=chaotic_era']) {
    await page.goto(`${BASE}/${q}`);
    await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
    const home = await page.evaluate(() => ({
      simulator: document.body.classList.contains('simulator'),
      menu: getComputedStyle(document.querySelector('#menu')).display,
      back: getComputedStyle(document.querySelector('#sim-back')).display,
    }));
    check(`部署版 /${q} 直接進入模擬器，沒有選單`, home.simulator && home.menu === 'none' && home.back === 'none', JSON.stringify(home));
  }
} else {
  await page.goto(BASE + '/');
  await page.waitForSelector('#menu li a');
  const menuItems = await page.evaluate(() => [...document.querySelectorAll('#menu li a')].map((a) => ({
    href: a.getAttribute('href'),
    title: a.querySelector('b')?.textContent,
  })));
  check('選單第一項為三體模擬器', menuItems[0]?.href === '?scene=simulator' && menuItems[0]?.title === '三體模擬器',
    menuItems.map((m) => m.title).join(' / '));
  if (OUT) await page.screenshot({ path: `${OUT}/menu.png` });
}

// 2. 啟動模擬器：直接進運行中太空視角，且未預載地表素材
const groundRequests = [];
page.on('request', (req) => { if (req.url().includes('scene.glb') || req.url().includes('terrain_maps')) groundRequests.push(req.url()); });
await page.goto(`${BASE}/?scene=simulator`);
await page.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 60000 });
await page.waitForTimeout(500);

const boot = await page.evaluate(() => {
  const D = window.trisolaris.debug;
  return {
    view: D.view,
    running: D.running,
    groundLoaded: !!D.ground,
    preset: D.config.preset,
    t: D.sim.t,
    era: document.querySelector('#era')?.textContent,
  };
});
check('模擬器啟動即運行太空視角', boot.view === 'space' && boot.running && boot.t > 0, `t=${boot.t.toFixed(3)}, era=${boot.era}`);
check('啟動時不預載地表大檔', !boot.groundLoaded && groundRequests.length === 0, `groundRequests=${groundRequests.length}`);

// 3. 推進模擬並確認儀表板 Canvas2D 有內容且三頁籤可切換
await page.evaluate(() => window.trisolaris.debug.advance(1.5));
await page.waitForTimeout(250);
const dashCheck = await page.evaluate(() => {
  const nonEmpty = (sel) => {
    const cv = document.querySelector(sel);
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 10) n++;
    return n;
  };
  return {
    ribbonPx: nonEmpty('[data-canvas="ribbon"]'),
    tempPx: nonEmpty('[data-canvas="temp"]'),
    stableKpi: document.querySelector('[data-kpi="stable"]')?.textContent,
  };
});
check('儀表板紀元時間帶與溫度圖已繪製', dashCheck.ribbonPx > 50 && dashCheck.tempPx > 50,
  `ribbonPx=${dashCheck.ribbonPx}, tempPx=${dashCheck.tempPx}, stable=${dashCheck.stableKpi}`);
if (OUT) await page.screenshot({ path: `${OUT}/space_desktop.png` });

await page.click('[data-tab="dist"]');
await page.waitForTimeout(180);
const distPx = await page.evaluate(() => {
  const cv = document.querySelector('[data-canvas="dist"]');
  const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 10) n++;
  return n;
});
check('距離折線圖分頁已繪製', distPx > 40, `distPx=${distPx}`);

await page.click('[data-tab="log"]');
await page.waitForTimeout(120);
await page.click('[data-tab="temp"]');

// 4. 切換預設：三日凌空
await page.click('[data-preset="three_suns"]');
await page.waitForTimeout(200);
await page.evaluate(() => window.trisolaris.debug.advance(0.6));
await page.waitForTimeout(200);
const p3 = await page.evaluate(() => ({
  preset: window.trisolaris.debug.config.preset,
  events: window.trisolaris.debug.telemetry.events.map((e) => e.text),
}));
check('切換三日凌空預設並推演', p3.preset === 'three_suns', `events=${p3.events.slice(0, 2).join('｜')}`);

// 4b. 週期解選單：選取即套用並顯示週期與來源；不算未套用的變更；改選情境預設後清空；分享連結可還原
const orbit = (pg) => pg.evaluate(() => {
  const D = window.trisolaris.debug, info = document.querySelector('[data-orbit-info]');
  return { preset: D.config.preset, selected: document.querySelector('[data-orbit]').value, contain: D.config.params.contain, vel: D.config.init.vel, running: D.running,
    info: info.hidden ? '' : info.innerText.replace(/\s+/g, ' '), href: info.querySelector('small a')?.href, focused: document.activeElement.matches('[data-orbit]'),
    dirty: !document.querySelector('[data-act="apply-foot"]').hidden, pressed: document.querySelectorAll('[data-preset][aria-pressed="true"]').length };
});
const ids = await page.$$eval('[data-orbit] option:not([disabled])', (l) => l.map((o) => o.value));
const missed = [];
for (const id of ids) {
  await page.selectOption('[data-orbit]', id);
  const s = await orbit(page);
  if (s.preset !== id || s.selected !== id || s.contain || !s.running || s.dirty || s.focused || s.pressed || !/週期 \d/.test(s.info) || !s.href) missed.push(id);
}
check('每一組週期解都能從選單套用，並顯示週期與來源', ids.length >= 12 && missed.length === 0, missed.join('、') || `${ids.length} 組`);
await page.selectOption('[data-orbit]', 'moth2');
const o1 = await orbit(page);
if (OUT) { await page.evaluate(() => window.trisolaris.debug.advance(3)); await page.waitForTimeout(300); await page.screenshot({ path: `${OUT}/periodic_desktop.png` }); }
await page.click('[data-act="share"]');
const orbitUrl = page.url();
await page.click('[data-preset="three_suns"]');
const o2 = await orbit(page);
check('改選情境預設後週期解選單清空', o2.selected === '' && o2.info === '' && o2.pressed === 1, JSON.stringify({ selected: o2.selected, info: o2.info, pressed: o2.pressed }));
const shared = await browser.newPage({ viewport: { width: 1440, height: 900 } });
shared.on('pageerror', (e) => errs.push(`shared pageerror: ${e.message}`));
await shared.goto(orbitUrl);
await shared.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 60000 });
const o3 = await orbit(shared);
check('週期解的分享連結還原選單、資訊與初值', o3.selected === 'moth2' && o3.info === o1.info && !o3.contain
  && o3.vel.flat().every((v, i) => Math.abs(v - o1.vel.flat()[i]) < 1e-5), o3.info);
await shared.close();

// 5. 輸入驗證與套用
await page.fill('[data-key="mass.0"]', '0');
await page.waitForTimeout(100);
const invalid = await page.evaluate(() => ({
  bad: document.querySelector('[data-key="mass.0"]').classList.contains('bad'),
  err: document.querySelector('#sim-panel .error').textContent,
  disabled: document.querySelector('[data-act="apply-foot"]').disabled,
}));
check('無效參數即時標錯並停用套用', invalid.bad && invalid.err.length > 0 && invalid.disabled, invalid.err);

await page.fill('[data-key="mass.0"]', '1.25');
await page.waitForTimeout(100);
await page.click('[data-act="apply-foot"]');
await page.waitForTimeout(150);
const appliedMass = await page.evaluate(() => window.trisolaris.debug.config.init.mass[0]);
check('修正後套用新初值生效', Math.abs(appliedMass - 1.25) < 1e-5, `mass0=${appliedMass}`);

// 6. 分享連結編碼與重載還原
await page.click('[data-act="share"]');
await page.waitForTimeout(150);
const sharedUrl = page.url();
check('分享按鈕寫入 #cfg= hash', sharedUrl.includes('#cfg='), sharedUrl.slice(sharedUrl.indexOf('#cfg=')).slice(0, 32) + '…');
await page.goto(sharedUrl);
await page.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 60000 });
const restoredMass = await page.evaluate(() => window.trisolaris.debug.config.init.mass[0]);
check('透過分享連結還原自訂初值', Math.abs(restoredMass - 1.25) < 1e-5, `mass0=${restoredMass}`);

// 7. 切到地表：按需載入三體星地表並渲染
await page.click('[data-preset="chaotic_era"]');
await page.waitForTimeout(150);
await page.click('#view-toggle');
await page.waitForFunction(() => window.trisolaris.debug.view === 'ground' && !!window.trisolaris.debug.ground, null, { timeout: 120000 });
await page.waitForTimeout(900);
const groundState = await page.evaluate(() => {
  const D = window.trisolaris.debug;
  return { view: D.view, hasGround: !!D.ground, hasPlayer: !!D.ground?.player, loaderHidden: document.querySelector('#sim-loader').hidden };
});
check('按需載入三體星地表並切入地面視角',
  groundState.view === 'ground' && groundState.hasGround && groundState.hasPlayer && groundState.loaderHidden,
  `groundRequests=${groundRequests.length}`);
if (OUT) await page.screenshot({ path: `${OUT}/ground_desktop.png` });

// 7b. 地表即自由視角：沒有自動鏡頭；加減速、跳躍、滑鼠轉頭、打字、來回太空
const pose = (pg) => pg.evaluate(() => { const { camera: c } = window.trisolaris.debug.ground.player, e = c.rotation.clone().reorder('YXZ'); return { x: c.position.x, y: c.position.y, z: c.position.z, yaw: e.y, pitch: e.x }; });
const moved = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const turned = (a, b) => Math.abs(Math.atan2(Math.sin(a.yaw - b.yaw), Math.cos(a.yaw - b.yaw))) + Math.abs(a.pitch - b.pitch);
const mode = () => page.evaluate(() => ({ free: document.body.classList.contains('free'), enabled: window.trisolaris.debug.ground.player.enabled,
  button: getComputedStyle(document.querySelector('#mode')).display, text: /對準太陽|電影鏡頭|\(C\)|C 離開/.test(document.body.innerText) }));
const m0 = await mode(), a0 = await pose(page);
await page.keyboard.press('KeyC');
await page.waitForTimeout(1500);
const m1 = await mode(), a1 = await pose(page);
check('地表直接是自由視角，畫面沒有自動鏡頭按鈕與 C 鍵', [m0, m1].every((m) => m.free && m.enabled && m.button === 'none' && !m.text), JSON.stringify(m1));
check('按 C 與等待 1.5 s 後鏡頭不自行移動或轉向', moved(a0, a1) < 1e-6 && turned(a0, a1) < 1e-6, `位移 ${moved(a0, a1).toFixed(4)} m、轉動 ${turned(a0, a1).toFixed(4)} rad`);

// 以固定 dt 同步呼叫 update，不受測試機幀率影響
const feel = await page.evaluate(() => {
  const P = window.trisolaris.debug.ground.player, start = P.camera.clone(), out = {};
  const reset = () => { P.enable(start); };
  const run = (sec, dt, each) => { for (let k = 0; k < Math.round(sec / dt); k++) { P.update(dt); each?.(); } };
  const speed = () => P.vel.length();
  reset(); P.keys.add('KeyW');
  run(1 / 60, 1 / 60); out.first = speed();
  run(0.6, 1 / 60); out.walk = speed();
  P.keys.add('ShiftLeft'); run(1 / 60, 1 / 60); out.runFirst = speed(); run(0.6, 1 / 60); out.run = speed();
  P.keys.clear(); run(1 / 60, 1 / 60); out.stopFirst = speed(); run(0.6, 1 / 60); out.stop = speed();
  out.dist = [1 / 120, 1 / 60, 1 / 20].map((dt) => { reset(); P.keys.add('KeyW'); const x = P.feet.x, z = P.feet.z; run(1, dt); return Math.hypot(P.feet.x - x, P.feet.z - z); });
  reset(); const y0 = P.camera.position.y; let peak = 0, dip = 0, air = 0;
  dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' })); dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' }));
  run(1.5, 1 / 60, () => { const h = P.camera.position.y - y0; peak = Math.max(peak, h); dip = Math.min(dip, h); if (!P.onGround) air += 1 / 60; });
  Object.assign(out, { peak, dip, air, rest: P.camera.position.y - y0 });
  reset();
  return out;
});
check('步行與奔跑有加減速', feel.first > 0 && feel.first < 2 && Math.abs(feel.walk - 4) < 0.1 && feel.runFirst < 8 && Math.abs(feel.run - 14) < 0.3 && feel.stopFirst > 5 && feel.stop < 0.02,
  `首幀 ${feel.first.toFixed(2)} → ${feel.walk.toFixed(2)} m/s；奔跑首幀 ${feel.runFirst.toFixed(2)} → ${feel.run.toFixed(2)}；放開首幀 ${feel.stopFirst.toFixed(2)} → ${feel.stop.toFixed(2)}`);
check('移動距離與幀率無關（120、60、20 fps）', Math.max(...feel.dist) - Math.min(...feel.dist) < 0.05, feel.dist.map((d) => `${d.toFixed(2)} m`).join('、'));
check('跳躍高度與落地緩衝', feel.peak > 1.1 && feel.peak < 1.5 && feel.air > 0.6 && feel.air < 1 && feel.dip < -0.01 && feel.dip > -0.08 && Math.abs(feel.rest) < 0.001,
  `最高 ${feel.peak.toFixed(2)} m、滯空 ${feel.air.toFixed(2)} s、落地下沉 ${(-feel.dip * 100).toFixed(1)} cm`);

const w0 = await pose(page);
await page.keyboard.down('KeyW'); await page.waitForTimeout(700); await page.keyboard.up('KeyW');
await page.waitForTimeout(500);
const w1 = await pose(page);
await page.waitForTimeout(300);
check('按住 W 前進、放開後停住', moved(w0, w1) > 1 && moved(w1, await pose(page)) < 1e-6, `前進 ${moved(w0, w1).toFixed(2)} m`);

// 打字不移動：輸入框內按 W、空白；走到一半改點輸入框也要停下
await page.focus('[data-key="mass.0"]');
await page.keyboard.down('KeyW'); await page.keyboard.press('Space'); await page.waitForTimeout(400); await page.keyboard.up('KeyW');
const typed = await pose(page);
await page.evaluate(() => document.activeElement.blur());
await page.keyboard.down('KeyW'); await page.waitForTimeout(200);
await page.focus('[data-key="mass.0"]'); await page.waitForTimeout(500);
const f0 = await pose(page); await page.waitForTimeout(300);
const f1 = await pose(page);
await page.keyboard.up('KeyW');
await page.evaluate(() => document.activeElement.blur());
check('輸入框打字時不移動', moved(w1, typed) < 1e-6 && Math.abs(typed.y - w1.y) < 1e-3 && moved(f0, f1) < 1e-6, `打字位移 ${moved(w1, typed).toFixed(4)} m（高度差 ${Math.abs(typed.y - w1.y).toExponential(1)}）、行走中改點輸入框後位移 ${moved(f0, f1).toFixed(4)} m`);
await page.click('[data-preset="chaotic_era"]');   // 還原輸入框內容

// 選完倍速後 WASD 立即有效（焦點不留在選單上）
await page.focus('#speed');
await page.selectOption('#speed', '2');
const s0 = await pose(page);
await page.keyboard.down('KeyW'); await page.waitForTimeout(500); await page.keyboard.up('KeyW');
await page.waitForTimeout(500);
check('選完倍速後按 W 立即移動', moved(s0, await pose(page)) > 1, `前進 ${moved(s0, await pose(page)).toFixed(2)} m`);
await page.selectOption('#speed', '1');

// 靈敏度：滑桿改變同一段滑鼠位移的轉角，不算未套用的初值變更
const turn = async (sens) => {
  await page.$eval('#sim-sens', (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, sens);
  await page.mouse.move(500, 450);
  await page.mouse.click(500, 450);
  await page.waitForFunction(() => window.trisolaris.debug.ground.player.controls.isLocked, null, { timeout: 5000 });
  await page.waitForTimeout(150);
  const p0 = await pose(page);
  await page.mouse.move(600, 450, { steps: 5 });
  await page.waitForTimeout(100);
  const p1 = await pose(page);
  await page.evaluate(() => document.exitPointerLock());
  await page.waitForTimeout(1500);   // 解鎖後約 1 秒內瀏覽器拒絕再次鎖定
  return turned(p0, p1);
};
const t1 = await turn(1), t2 = await turn(2);
const sens = await page.evaluate(() => ({ saved: localStorage.getItem('trisolaris.lookSensitivity'), dirty: !document.querySelector('[data-act="apply-foot"]').hidden }));
check('點畫面鎖定滑鼠後轉頭，靈敏度滑桿有效並記住', t1 > 0.15 && t1 < 0.25 && Math.abs(t2 / t1 - 2) < 0.05 && sens.saved === '2' && !sens.dirty,
  `100 px 轉 ${(t1 * 57.3).toFixed(1)}°（1×）、${(t2 * 57.3).toFixed(1)}°（2×）；${JSON.stringify(sens)}`);

const v0 = await pose(page);
await page.keyboard.press('KeyV');
await page.waitForFunction(() => window.trisolaris.debug.view === 'space', null, { timeout: 10000 });
await page.keyboard.down('KeyW'); await page.waitForTimeout(400); await page.keyboard.up('KeyW');
await page.keyboard.press('KeyV');
await page.waitForFunction(() => window.trisolaris.debug.view === 'ground', null, { timeout: 10000 });
await page.waitForTimeout(500);
const v1 = await pose(page);
check('回太空再回地表，位置與朝向保留', moved(v0, v1) < 1e-6 && turned(v0, v1) < 1e-6 && moved(v0, a0) > 1, `位移 ${moved(v0, v1).toFixed(4)} m、轉動 ${turned(v0, v1).toFixed(4)} rad`);
if (OUT) await page.screenshot({ path: `${OUT}/ground_desktop_walked.png` });

// 切回太空
await page.keyboard.press('KeyV');
await page.waitForFunction(() => window.trisolaris.debug.view === 'space', null, { timeout: 10000 });
await page.waitForTimeout(300);
check('從地表切回太空視角正常', await page.evaluate(() => window.trisolaris.debug.view === 'space'), 'ok');

// 8. 行動端窄螢幕響應式檢查（390×844）
const mob = await browser.newPage({ viewport: { width: 390, height: 844 } });
mob.on('pageerror', (e) => errs.push(`mob pageerror: ${e.message}`));
mob.on('console', (m) => { if (m.type() === 'error') errs.push(`mob console: ${m.text()}`); });
await mob.goto(`${BASE}/?scene=simulator`);
await mob.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 60000 });
await mob.waitForTimeout(400);
const mobState = await mob.evaluate(() => ({
  panelClosed: document.querySelector('#sim-panel').classList.contains('closed'),
  dashClosed: document.querySelector('#sim-dash').classList.contains('closed'),
  overflow: document.documentElement.scrollWidth > window.innerWidth,
}));
check('行動端預設收合抽屜與儀表板且無水平捲動', mobState.panelClosed && mobState.dashClosed && !mobState.overflow, JSON.stringify(mobState));
if (OUT) await mob.screenshot({ path: `${OUT}/mobile_space.png` });
await mob.click('#sim-panel-toggle');
await mob.selectOption('[data-orbit]', 'unequal_b1');
const mobOrbit = await mob.evaluate(() => {
  const box = (s) => document.querySelector(s).getBoundingClientRect(), p = box('#sim-panel');
  return { preset: window.trisolaris.debug.config.preset, overflow: document.documentElement.scrollWidth > innerWidth,
    inside: ['[data-orbit]', '[data-orbit-info]'].every((s) => { const r = box(s); return r.width > 0 && r.left >= p.left && r.right <= p.right && r.bottom <= p.bottom; }) };
});
check('手機寬度可選週期解，選單與資訊不超出面板', mobOrbit.preset === 'unequal_b1' && mobOrbit.inside && !mobOrbit.overflow, JSON.stringify(mobOrbit));
if (OUT) await mob.screenshot({ path: `${OUT}/periodic_mobile.png` });

// 9. 觸控裝置的地表操作：搖桿移動、拖曳轉頭、兩指同時、跳躍鈕
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const tp = await phone.newPage();
tp.on('pageerror', (e) => errs.push(`touch pageerror: ${e.message}`));
tp.on('console', (m) => { if (m.type() === 'error') errs.push(`touch console: ${m.text()}`); });
await tp.goto(`${BASE}/?scene=simulator&view=ground`);
await tp.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
await tp.waitForTimeout(500);
if (OUT) await tp.screenshot({ path: `${OUT}/mobile_ground.png` });
const cdp = await phone.newCDPSession(tp);
const touch = (type, ...pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([id, x, y]) => ({ id, x, y })) });
const q0 = await pose(tp);
await touch('touchStart', [1, 300, 400]);
for (let k = 1; k <= 10; k++) await touch('touchMove', [1, 300 - k * 10, 400]);
await touch('touchEnd');
await tp.waitForTimeout(150);
const q1 = await pose(tp);
await tp.waitForTimeout(200);
check('觸控拖曳轉視角，放手後不漂移、不位移', turned(q0, q1) > 0.3 && moved(q0, q1) < 1e-6 && turned(q1, await pose(tp)) < 1e-6, `100 px 轉 ${(turned(q0, q1) * 57.3).toFixed(0)}°`);
await touch('touchStart', [1, 90, 690]);
await touch('touchMove', [1, 90, 655]);
await tp.waitForTimeout(700);
const q2 = await pose(tp), walkV = await tp.evaluate(() => window.trisolaris.debug.ground.player.vel.length());
await touch('touchMove', [1, 90, 600]);
await touch('touchStart', [1, 90, 600], [2, 300, 400]);
for (let k = 1; k <= 5; k++) { await touch('touchMove', [1, 90, 600], [2, 300 + k * 10, 400]); await tp.waitForTimeout(60); }
await tp.waitForTimeout(400);
const q3 = await pose(tp), runV = await tp.evaluate(() => window.trisolaris.debug.ground.player.vel.length());
if (OUT) await tp.screenshot({ path: `${OUT}/mobile_ground_move.png` });
await touch('touchEnd');
await tp.waitForTimeout(600);
const q4 = await pose(tp);
await tp.waitForTimeout(300);
check('觸控搖桿移動：輕推步行、推到底奔跑、可同時轉頭、放手停住', moved(q1, q2) > 0.8 && walkV > 1 && walkV <= 4.1 && runV > 6 && turned(q2, q3) > 0.15 && moved(q4, await pose(tp)) < 1e-6,
  `步行 ${walkV.toFixed(1)} m/s、奔跑 ${runV.toFixed(1)} m/s、同時轉 ${(turned(q2, q3) * 57.3).toFixed(0)}°`);
await tp.tap('#touch-jump');
let hop = 0;
for (let k = 0; k < 12; k++) { hop = Math.max(hop, (await pose(tp)).y - q4.y); await tp.waitForTimeout(40); }
const layout = await tp.evaluate(() => {
  const box = (s) => document.querySelector(s).getBoundingClientRect(), hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const pads = ['#touch-stick', '#touch-jump'].map(box), bar = box('#bar');
  const clear = !pads.some((p) => hit(p, bar));
  document.querySelector('#sim-dash-toggle').click();
  const dash = box('#sim-dash'), clearDash = !['#touch-stick', '#touch-jump'].map(box).some((p) => hit(p, dash));
  return { clear, clearDash, overflow: document.documentElement.scrollWidth > innerWidth, locked: !!document.pointerLockElement, help: document.querySelector('#help').innerText.split('\n').join('／') };
});
if (OUT) await tp.screenshot({ path: `${OUT}/mobile_ground_dash.png` });
check('觸控跳躍鈕有效，搖桿與按鈕不被播放列或儀表板遮住', hop > 0.5 && layout.clear && layout.clearDash && !layout.overflow && !layout.locked, `跳 ${hop.toFixed(2)} m；${JSON.stringify(layout)}`);
await phone.close();

// 9b. 橫式手機：儀表板開啟時放不下搖桿，隱藏搖桿與跳躍鈕且不留看不見的移動區；收起後恢復
const land = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true });
const lp = await land.newPage();
lp.on('pageerror', (e) => errs.push(`landscape pageerror: ${e.message}`));
await lp.goto(`${BASE}/?scene=simulator&view=ground`);
await lp.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
const lcdp = await land.newCDPSession(lp);
const drag = async (x, y) => {
  const at = (type, ...pts) => lcdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
  const p0 = await pose(lp);
  await at('touchStart', { id: 1, x, y });
  await at('touchMove', { id: 1, x: x + 5, y: y - 30 });
  await lp.waitForTimeout(500);
  const p1 = await pose(lp);
  await at('touchEnd');
  await lp.waitForTimeout(400);
  return { move: moved(p0, p1), turn: turned(p0, p1) };
};
const padShown = () => lp.evaluate(() => ['#touch-stick', '#touch-jump'].map((s) => getComputedStyle(document.querySelector(s)).visibility === 'visible').join());
const stickAt = await lp.evaluate(() => { const r = document.querySelector('#touch-stick').getBoundingClientRect(); return [(r.left + r.right) / 2, (r.top + r.bottom) / 2]; });
const L0 = { pad: await padShown(), ...await drag(...stickAt) };
await lp.tap('#sim-dash-toggle');
await lp.waitForTimeout(200);
const L1 = { pad: await padShown(), ...await drag(200, 140) };
if (OUT) await lp.screenshot({ path: `${OUT}/mobile_landscape_dash.png` });
// 較寬的手機上儀表板右側仍露出原本的移動區（x < 45%、y > 45%）
await lp.setViewportSize({ width: 932, height: 430 });
await lp.waitForTimeout(200);
const L1w = { pad: await padShown(), ...await drag(395, 300) };
await lp.setViewportSize({ width: 844, height: 390 });
await lp.tap('#sim-dash-toggle');
await lp.waitForTimeout(200);
const L2 = { pad: await padShown(), ...await drag(...stickAt) };
check('橫式手機開儀表板時隱藏搖桿、拖曳仍可轉頭，收起後搖桿恢復',
  L0.pad === 'true,true' && L0.move > 0.5 && [L1, L1w].every((l) => l.pad === 'false,false' && l.move < 1e-6 && l.turn > 0.1) && L2.pad === 'true,true' && L2.move > 0.5,
  JSON.stringify([L0, L1, L1w, L2], (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
await land.close();

// 9c. 觸控控制只在模擬器啟用：其他場景不建立搖桿與跳躍鈕（部署版沒有這兩個場景）
if (!DEPLOY) {
  const made = [];
  for (const id of ['chaotic_era', 'human_computer']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const op = await ctx.newPage();
    op.on('pageerror', (e) => errs.push(`${id} pageerror: ${e.message}`));
    await op.goto(`${BASE}/?scene=${id}`);
    await op.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
    await op.evaluate(() => document.querySelector('#mode').click());
    await op.touchscreen.tap(195, 400);
    await op.waitForTimeout(200);
    made.push(await op.evaluate(() => `${document.body.classList.contains('free')}:${!!document.querySelector('#touch-pad')}`));
    await ctx.close();
  }
  check('亂紀元與人列計算機不建立觸控搖桿', made.join() === 'true:false,true:false', `自由視角:有搖桿 = ${made.join('、')}`);
}

check('全程無主控台錯誤', errs.length === 0, errs.join('；') || '0 errors');

await browser.close();
console.log(failed ? `\nFAIL (${failed})` : '\n=== all pass ===');
process.exit(failed ? 1 : 0);
