// 三體模擬器瀏覽器整合測試：選單入口、太空即時啟動（不預載地表）、預設切換、儀表板圖表與分頁、輸入驗證、分享連結還原、按需載入地表與行動端響應式版面。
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

check('全程無主控台錯誤', errs.length === 0, errs.join('；') || '0 errors');

await browser.close();
console.log(failed ? `\nFAIL (${failed})` : '\n=== all pass ===');
process.exit(failed ? 1 : 0);
