// 三體模擬器瀏覽器整合測試：選單入口、太空即時啟動（不預載地表）、預設切換、儀表板圖表與分頁、輸入驗證、分享連結還原、按需載入地表、
// 地表自由視角（加減速、跳躍、滑鼠與觸控轉頭、打字不移動、來回太空保留位置）與行動端響應式版面。
// 用法：node scripts/test_simulator_ui.mjs [截圖輸出資料夾]（需 dev server；HC_URL 可指定位址）
// 測部署版（build:deploy 的輸出，只有模擬器）時加環境變數 DEPLOY=1：第 1 段改為檢查首頁直接進入模擬器、沒有選單。
import fs from 'node:fs';
import { chromium } from 'playwright';
import { buildPreset, encodeConfigHash } from '../src/scenes/simulator/presets.js';
import { PERIODIC, SOURCES, STABILITY_SOURCE, periodicSuns } from '../src/scenes/simulator/periodic.js';
import { DEFAULTS } from '../src/scenes/chaotic_era/nbody.js';

const BASE = process.env.HC_URL ?? 'http://localhost:5173';
const DEPLOY = process.env.DEPLOY === '1';
// 地表素材實際請求的檔名：部署版由 build_deploy.mjs 壓成 .gz，地圖檔另外改名；貼圖檔名不變
const asset = (f) => (!DEPLOY || f.endsWith('.jpg') ? f : f === 'terrain_maps.bin' ? 'terrain_maps_packed.bin.gz' : `${f}.gz`);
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

// 天體初值預設收合：要填數字前先展開
const openFields = (pg) => pg.evaluate(() => { for (const d of document.querySelectorAll('#sim-panel details')) d.open = true; });
// 情境預設在面板上沒有按鈕，用除錯入口切換
const selectPreset = (pg, id) => pg.evaluate((id) => window.trisolaris.debug.selectPreset(id), id);

// 0. 第一次開啟的體驗：太陽都在畫面內、標籤不重疊、停止與失敗時有下一步。ONLY=first 只跑這一段（含 0a）
const booted = (pg) => pg.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
{
  const DEVICES = { 桌面: { viewport: { width: 1440, height: 900 } }, 直式手機: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, 橫式手機: { viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true } };
  const start = async (device, query = '', before) => {
    const ctx = await browser.newContext(DEVICES[device]), pg = await ctx.newPage(), thrown = [];
    pg.on('pageerror', (e) => thrown.push(e.message));
    await before?.(pg);
    await pg.goto(`${BASE}/?scene=simulator${query}`);
    await booted(pg);
    await pg.waitForTimeout(300);
    return { ctx, pg, thrown };
  };
  // 三顆太陽的圓面是否都在視窗內、沒有被任何介面元件蓋住。span：三顆太陽在畫面上的最大間距（px）
  const suns = (pg) => pg.evaluate(() => {
    const { stage, THREE } = window.trisolaris.debug, cam = stage.camera, W = innerWidth, H = innerHeight;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const px = (v) => { const q = v.clone().project(cam); return [(q.x + 1) / 2 * W, (1 - q.y) / 2 * H]; };
    const boxes = ['#hud', '#sim-back', '#view-toggle', '#sim-top-tools', '#sim-panel', '#sim-dash', '#bar', '#sim-notices'].map((s) => [s, document.querySelector(s)?.getBoundingClientRect()]).filter(([, r]) => r?.width > 0 && r.height > 0);
    const out = [], at = [];
    stage.source.bodies.slice(0, 3).forEach((b, i) => {
      const [x, y] = px(b.position), r = Math.abs(px(b.position.clone().addScaledVector(right, b.children[0].geometry.parameters.radius * b.children[0].scale.x))[0] - x);
      at.push([x, y]);
      if (x - r < 0 || x + r > W || y - r < 0 || y + r > H) out.push(`${'ABC'[i]} 出界 (${x | 0}, ${y | 0})`);
      for (const [s, q] of boxes) if (x + r > q.left && x - r < q.right && y + r > q.top && y - r < q.bottom) out.push(`${'ABC'[i]} 被 ${s} 蓋住 (${x | 0}, ${y | 0})`);
    });
    return { out, span: Math.max(...[[0, 1], [0, 2], [1, 2]].map(([i, j]) => Math.hypot(at[i][0] - at[j][0], at[i][1] - at[j][1]))) };
  });
  // 逐段推進並檢查，涵蓋太陽走到軌道最遠處
  const follow = async (pg, span, n = 12) => {
    const bad = []; let widest = 0;
    for (let k = 0; k <= n; k++) {
      const s = await suns(pg);
      widest = Math.max(widest, s.span);
      if (s.out.length) bad.push(`t+${(k * span / n).toFixed(1)} ${s.out.join('、')}`);
      await pg.evaluate((dt) => window.trisolaris.debug.advance(dt), span / n);
      await pg.waitForTimeout(40);
    }
    return { bad, widest };
  };
  const choose = async (pg, id, wait = 1100) => {
    await pg.evaluate(() => document.querySelector('#sim-orbit').click());
    await pg.click(`[data-orbit-id="${id}"]`);
    await pg.waitForTimeout(wait);   // 停止提示收起時鏡頭會平滑移動
  };
  const view = (pg) => pg.evaluate(() => { const { camera: c, controls } = window.trisolaris.debug.stage; return [...c.position.clone().sub(controls.target).toArray(), c.projectionMatrix.elements[8], c.projectionMatrix.elements[9]]; });
  const far = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

  // 0a. 取景與重試的邊界情況。ONLY=review 只跑這一段
  const reach = (pg, v) => pg.waitForFunction((v) => window.trisolaris?.debug.view === v, v, { timeout: 60000 }).then(() => true, () => false);
  const hold = (pg) => pg.evaluate(() => { if (window.trisolaris.debug.running) dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP' })); });
  // 重新計算取景後鏡頭會移動多少：0 表示目前的取景符合現在的版面
  const drift = async (pg) => { const a = await view(pg); await pg.evaluate(() => window.trisolaris.debug.stage.refit(true)); await pg.waitForTimeout(100); return far(a, await view(pg)); };
  {
    // 週期解後段：數值失效後的假軌跡不可把鏡頭拉遠；太陽真的飛離時鏡頭也不可超出 far
    for (const device of ['桌面', '直式手機']) {
      const { ctx, pg } = await start(device), bad = [], dist = [];
      for (const [id, times] of [['goggles', [78, 79, 80]], ['unequal_r4', [74, 76, 78, 79]], ['freefall44', [81, 84, 90]]]) for (const t of times) {
        const r = await pg.evaluate(([id, t]) => {
          const T = window.trisolaris, D = T.debug, { stage } = D, cam = stage.camera;
          D.selectPreset(id); D.advance(t); stage.resetView(); T.renderFrame(1);
          const on = stage.source.bodies.slice(0, 3).filter((b) => { const q = b.position.clone().project(cam); return Math.abs(q.x) < 1 && Math.abs(q.y) < 1 && q.z < 1; }).length;
          return { on, dist: cam.position.distanceTo(stage.controls.target), max: stage.controls.maxDistance, far: cam.far, t: D.sim.t };
        }, [id, t]);
        dist.push(`${id}@${r.t.toFixed(0)} ${r.dist.toFixed(1)}（${r.on} 顆）`);
        if (!(r.dist < r.far * 0.8 && r.max < r.far * 0.8) || r.on < (id === 'freefall44' ? 2 : 3) || (id !== 'freefall44' && r.dist > 25)) bad.push(`${id}@${t}`);
      }
      check(`${device}：週期解後段重設視角，太陽仍在畫面內`, bad.length === 0, dist.join('、'));
      await ctx.close();
    }
    {
      const { ctx, pg } = await start('桌面');
      // 非有限值停住後重設視角，再重跑：鏡頭一直是有限值
      await pg.evaluate(() => { const { sim } = window.trisolaris.debug; sim.step = () => { sim.x[0] = NaN; }; }); await pg.waitForTimeout(300);
      await pg.click('#reset-view'); await pg.waitForTimeout(200); const v0 = await view(pg);
      await pg.click('[data-act="rerun"]'); await pg.waitForTimeout(300); const v1 = await view(pg), s1 = await suns(pg);
      check('數值發散後重設視角再重跑，鏡頭與太陽正常', [...v0, ...v1].every((v) => Number.isFinite(v)) && s1.out.length === 0, `${v0.map((v) => v?.toFixed(2))} → ${v1.map((v) => v?.toFixed(2))} ${s1.out}`);

      // 已墜毀的行星不影響取景
      await pg.click('#reset-view');
      const crash = await pg.evaluate(() => { const D = window.trisolaris.debug; D.selectPreset('three_suns'); while (D.sim.crashed < 0) D.advance(0.05); D.advance(0.5); D.stage.resetView();
        return { planet: D.stage.source.extent().planet.length / 3, dist: D.stage.camera.position.distanceTo(D.stage.controls.target) }; });
      check('已墜毀的行星不納入取景範圍', crash.planet === 0, JSON.stringify(crash));
      await ctx.close();
    }
    {
      // 跟隨期間改變版面，結束跟隨後符合新的版面；使用者縮放過則不調整
      const { ctx, pg } = await start('桌面'); await hold(pg); await pg.click('[data-act="fold"]'); await pg.waitForTimeout(1000);
      await pg.keyboard.press('KeyF'); await pg.waitForTimeout(1100);
      await pg.setViewportSize({ width: 390, height: 844 }); await pg.waitForTimeout(300);
      await pg.keyboard.press('KeyF'); await pg.waitForTimeout(1200);
      const s = await suns(pg), d = await drift(pg);
      check('跟隨期間轉向，結束後用新的取景', d < 1e-3 && s.out.length === 0, `與新取景相差 ${d.toFixed(3)} ${s.out.join('、')}`);
      const offset = () => pg.evaluate(() => { const { view: v } = window.trisolaris.debug.stage.camera; return [v.offsetX / v.fullWidth, v.offsetY / v.fullHeight]; });
      await pg.mouse.move(195, 450); await pg.mouse.wheel(0, 240); await pg.waitForTimeout(900);
      const o0 = await offset(); await pg.keyboard.press('KeyF'); await pg.waitForTimeout(1100);
      await pg.setViewportSize({ width: 1440, height: 900 }); await pg.waitForTimeout(300);
      await pg.keyboard.press('KeyF'); await pg.waitForTimeout(1200); const o1 = await offset();
      check('使用者縮放過：跟隨期間改變版面後畫面偏移不變', far(o0, o1) < 1e-6, `${o0.map((v) => v.toFixed(3))} → ${o1.map((v) => v.toFixed(3))}`);
      await ctx.close();
    }
    {
      // 匯入的初值與同名預設不同：範圍要涵蓋實際會走到的地方
      const p = buildPreset('figure8'); p.init.vel[0] = p.init.vel[0].map((v) => v * 1.6);
      const { ctx, pg } = await start('桌面', `#cfg=${encodeConfigHash({ ...p, preset: 'figure8' })}`);
      const r = await pg.evaluate(() => { const D = window.trisolaris.debug, { source } = D.stage; D.stage.resetView();
        const size = (a) => { let m = 0; for (let i = 0; i < a.length; i += 3) m = Math.max(m, Math.hypot(a[i], a[i + 1], a[i + 2])); return m; };
        const want = size(source.extent().suns); let went = 0; for (let k = 0; k < 50; k++) { D.advance(0.1); went = Math.max(went, ...source.bodies.slice(0, 3).map((b) => b.position.distanceTo(source.center))); }
        return { preset: D.config.preset, want, went }; });
      check('匯入的初值與預設不同時，取景範圍涵蓋實際軌跡', r.preset === 'figure8' && r.want >= r.went - 0.02, JSON.stringify(r));
      await ctx.close();
    }
    // 在地表時的版面變化：回到太空後取景符合太空的介面
    for (const device of Object.keys(DEVICES)) {
      const { ctx, pg } = await start(device, '&view=ground'), log = []; await hold(pg);
      const back = async (name) => { await pg.click('#view-toggle'); await reach(pg, 'space'); await pg.waitForTimeout(500); const s = await suns(pg), d = await drift(pg); log.push([name, d, s.out]); };
      const down = async () => { await pg.click('#view-toggle'); await reach(pg, 'ground'); await pg.waitForTimeout(400); };
      await back('由地表開啟');
      await down(); await pg.click('#sim-dash-toggle'); await pg.waitForTimeout(100); await back('開關儀表板');
      const { width, height } = DEVICES[device].viewport;
      await down(); await pg.setViewportSize({ width: height, height: width }); await pg.waitForTimeout(400); await back('轉向');
      check(`${device}：由地表回到太空後，取景符合太空的版面`, log.every(([, d, out]) => d < 1e-3 && out.length === 0), log.map(([n, d, out]) => `${n} ${d.toFixed(3)} ${out.join('、')}`).join('；'));
      await ctx.close();
    }
    // 任何素材下載失敗後重試：進入地表，且滑鼠與鍵盤只作用一份（失敗的那次不可留下監聽）；多個素材同時失敗時，重試一次就要成功
    const watch = (pg) => pg.addInitScript(() => {
      const add = EventTarget.prototype.addEventListener; window.__listeners = {};
      EventTarget.prototype.addEventListener = function (type, ...a) { if (['mousemove', 'pointerlockchange', 'keydown', 'keyup', 'pointerdown'].includes(type)) window.__listeners[type] = (window.__listeners[type] ?? 0) + 1; return add.call(this, type, ...a); };
    });
    // 進入地表後：滑鼠移動 100 px 的轉角（度），與註冊過的輸入監聽數量
    const input = (pg) => pg.evaluate(() => {
      const listeners = JSON.stringify(Object.entries(window.__listeners).sort()), { camera } = window.trisolaris.debug, canvas = document.querySelector('#view');   // 先讀數量，之後的操作才不會影響它
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas });   // 無頭瀏覽器不能真的鎖定滑鼠
      document.dispatchEvent(new Event('pointerlockchange'));
      const q = camera.quaternion.clone(); document.dispatchEvent(new MouseEvent('mousemove', { movementX: 100 }));
      return { turn: q.angleTo(camera.quaternion) * 180 / Math.PI, listeners };
    });
    let normal;
    {
      const { ctx, pg } = await start('桌面', '', watch);
      await pg.click('#view-toggle'); await reach(pg, 'ground'); await pg.waitForTimeout(500);
      normal = await input(pg);
      await ctx.close();
    }
    for (const [name, files] of [['單張貼圖', ['cliff_side_diff_2k.jpg']], ['貼圖與岩塊', ['cliff_side_diff_2k.jpg', 'rocks.bin']], ['地形', ['ground_height.bin']], ['建築', ['scene.glb']], ['岩塊', ['rocks.glb']], ['地圖檔', ['terrain_maps.bin']]].map(([n, list]) => [n, list.map(asset)])) {
      const { ctx, pg } = await start('桌面', '', watch); let block = true, asked = 0;
      for (const f of files) await pg.route(`**/${f}`, (r) => { asked += f === files[0]; return block ? r.fulfill({ status: 404 }) : r.continue(); });
      await pg.click('#view-toggle');
      const reason = () => pg.waitForFunction(() => document.querySelector('[data-notice="load"]:not([hidden]) [data-reason]')?.textContent, null, { timeout: 60000 }).then((h) => h.jsonValue(), () => '');
      const why = await reason(); await pg.waitForTimeout(1500); block = false;
      await pg.click('[data-act="retry"]');
      const went = await Promise.race([reach(pg, 'ground'), pg.waitForTimeout(1500).then(reason).then((m) => m || new Promise(() => {}))]); await pg.waitForTimeout(500);
      const now = await pg.evaluate(() => ({ view: window.trisolaris.debug.view, notice: !document.querySelector('[data-notice="load"]').hidden }));
      check(`${name}載入失敗，恢復後按重試進入地表`, files.some((f) => why.includes(f)) && went === true && now.view === 'ground' && !now.notice && asked === 2, JSON.stringify({ why, went, asked, ...now }));
      const got = went === true ? await input(pg) : null;
      check(`${name}重試後，滑鼠轉角與輸入監聽和正常載入相同`, normal.turn > 5 && Math.abs(got?.turn - normal.turn) < 0.01 && got.listeners === normal.listeners, `100 px 轉 ${got?.turn.toFixed(2)}°，正常 ${normal.turn.toFixed(2)}°；監聽 ${got?.listeners}，正常 ${normal.listeners}`);
      await ctx.close();
    }
  }
  if (process.env.ONLY === 'review') { await browser.close(); console.log(failed ? `\nFAIL (${failed})` : '\n=== all pass ==='); process.exit(failed ? 1 : 0); }

  for (const device of Object.keys(DEVICES)) {
    const { ctx, pg, thrown } = await start(device);
    const bad = [], widest = {}, short = Math.min(...Object.values(DEVICES[device].viewport));
    const run = async (name, span) => { const r = await follow(pg, span); widest[name] = Math.round(r.widest); bad.push(...r.bad.map((s) => `${name} ${s}`)); };
    await run('開場', 5);
    // 半徑 0.84、0.90、1.52、2.14、2.21
    for (const id of ['broucke_r7', 'freefall55', 'yarn', 'iia_4', 'broucke_a1']) { await choose(pg, id); await run(id, Math.min(PERIODIC.find((o) => o.id === id).T, 12)); }
    check(`${device}：開場與選軌道後三顆太陽都在沒被遮住的區域`, bad.length === 0 && Object.values(widest).every((v) => v > short * 0.3), bad.slice(0, 4).join('；') || `最大間距 ${JSON.stringify(widest)} px`);
    // 全部週期解：光暈（亮度 > 48/255）占畫面的比例有上限，太陽都在沒被遮住的區域，看得見的標籤不壓到日面也不互相重疊
    const all = { glow: [], out: [], label: [], hidden: [] };
    for (const { id, T } of PERIODIC) {
      await choose(pg, id, 250);
      for (let k = 0; k < 5; k++) {
        const s = await suns(pg), g = await pg.evaluate((dt) => {
          const Tr = window.trisolaris, { stage, advance } = Tr.debug, W = innerWidth, H = innerHeight, half = H / 2 / Math.tan(stage.camera.fov * Math.PI / 360);
          stage.resetView(); Tr.renderFrame(1);
          const c = new OffscreenCanvas(240, Math.round(240 * H / W)), x = c.getContext('2d'); x.drawImage(document.querySelector('#view'), 0, 0, c.width, c.height);
          const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0;
          for (let i = 0; i < d.length; i += 4) n += Math.max(d[i], d[i + 1], d[i + 2]) > 48;
          const L = stage.source.labels.filter((l) => l.visible).map((l) => { const a = l.position.x - l.center.x * l.scale.x, b = l.position.y - l.center.y * l.scale.y; return [a, b, a + l.scale.x, b + l.scale.y]; });
          const D = stage.source.bodies.slice(0, 3).map((b) => { const v = b.position.clone().applyMatrix4(stage.camera.matrixWorldInverse), q = b.position.clone().project(stage.camera); return [(q.x + 1) / 2 * W, (q.y + 1) / 2 * H, b.children[0].geometry.parameters.radius * b.children[0].scale.x * half / -v.z]; });
          const hit = L.some((l, i) => D.some(([x, y, r]) => Math.hypot(Math.max(l[0] - x, x - l[2], 0), Math.max(l[1] - y, y - l[3], 0)) < r) || L.slice(0, i).some((o) => o[0] < l[2] && l[0] < o[2] && o[1] < l[3] && l[1] < o[3]));
          const seen = stage.source.labels.slice(0, 3).filter((l) => l.visible).length;
          advance(dt);
          return { glow: n / d.length * 4, hit, seen };
        }, Math.min(T, 12) / 5);
        all.glow.push([g.glow, id]);
        if (s.out.length) all.out.push(`${id} ${s.out.join('、')}`);
        if (g.hit) all.label.push(id);
        if (g.seen < 3) all.hidden.push(id);
      }
    }
    all.glow.sort((a, b) => b[0] - a[0]);
    check(`${device}：24 組週期解的光暈都不超過畫面的 10%，太陽都在沒被遮住的區域`, PERIODIC.length === 24 && all.glow[0][0] < 0.1 && all.out.length === 0, `最大 ${all.glow.slice(0, 3).map(([v, id]) => `${id} ${(v * 100).toFixed(1)}%`).join('、')}${all.out.length ? `；${all.out.slice(0, 3).join('；')}` : ''}`);
    check(`${device}：24 組週期解的標籤不壓到日面、不互相重疊`, all.label.length === 0 && all.hidden.length <= 3, `${all.label.join('、') || '0 組壓到'}；120 個時刻中 ${all.hidden.length} 個有太陽標籤因擁擠而隱藏`);
    await selectPreset(pg, 'binary_distant');   // 換成大的軌道但鏡頭不動，再按「重設視角」
    await pg.click('#reset-view');
    const reset = await follow(pg, 5, 6);
    check(`${device}：重設視角後三顆太陽都在沒被遮住的區域`, reset.bad.length === 0, reset.bad.slice(0, 3).join('；') || 'ok');
    if (device === '桌面') {
      // 沒動過鏡頭：收合面板後重新對準；自己縮放後：開關面板與改變視窗大小都不動鏡頭
      const v0 = await view(pg); await pg.click('[data-act="fold"]'); await pg.waitForTimeout(1200);
      const v1 = await view(pg), s1 = await suns(pg);
      await pg.mouse.move(500, 450); await pg.mouse.wheel(0, 240); await pg.waitForTimeout(900);
      const v2 = await view(pg); await pg.click('#sim-panel-toggle'); await pg.waitForTimeout(1200);
      const v3 = await view(pg); await pg.setViewportSize({ width: 1300, height: 900 }); await pg.waitForTimeout(400);
      const v4 = await view(pg);
      check('收合面板後重新對準；使用者縮放後不再自動調整鏡頭', far(v0, v1) > 0.05 && s1.out.length === 0 && far(v1, v2) > 0.05 && far(v2, v3) < 1e-3 && far(v2, v4) < 1e-3, `收合 ${far(v0, v1).toFixed(2)}、縮放 ${far(v1, v2).toFixed(2)}、之後 ${far(v2, v3).toExponential(1)}／${far(v2, v4).toExponential(1)}`);
    } else {
      await pg.setViewportSize({ width: DEVICES[device].viewport.height, height: DEVICES[device].viewport.width }); await pg.waitForTimeout(400);
      const turned = await suns(pg);
      check(`${device}轉向後三顆太陽仍在畫面內`, turned.out.length === 0, turned.out.join('、') || 'ok');
    }

    // 標籤：以固定 1/30 s 逐幀推進，看得見的標籤矩形不重疊；位移扣掉天體本身的位移後連續，換位置只發生在看不見時；透明度不閃
    await selectPreset(pg, 'chaotic_era');
    const L = await pg.evaluate(() => {
      const T = window.trisolaris, { stage } = T.debug, W = innerWidth, H = innerHeight;
      stage.resetView();
      const read = () => stage.source.labels.map((l, i) => {
        const b = stage.source.bodies[i].position.clone().project(stage.camera), x = l.position.x - l.center.x * l.scale.x, y = l.position.y - l.center.y * l.scale.y;
        return { on: l.visible, a: l.material.opacity, x, y, r: x + l.scale.x, t: y + l.scale.y, dx: x - (b.x + 1) / 2 * W, dy: y - (b.y + 1) / 2 * H };
      });
      const suns = stage.source.bodies.slice(0, 3), half = H / 2 / Math.tan(stage.camera.fov * Math.PI / 360);
      const out = { disc: Infinity, overlap: 0, jump: 0, drop: 0, frames: 0, moves: 0, seen: [0, 0, 0, 0], first: null };
      let prev = null;
      for (let f = 0; f < 1500; f++) {
        T.renderFrame(1);
        const now = read();
        out.first ??= now.map((l) => l.on);
        const discs = suns.map((b) => { const v = b.position.clone().applyMatrix4(stage.camera.matrixWorldInverse), q = b.position.clone().project(stage.camera); return [(q.x + 1) / 2 * W, (q.y + 1) / 2 * H, b.children[0].geometry.parameters.radius * b.children[0].scale.x * half / -v.z]; });
        now.forEach((l, i) => {
          if (l.on) for (const [x, y, r] of discs) out.disc = Math.min(out.disc, Math.hypot(Math.max(l.x - x, x - l.r, 0), Math.max(l.y - y, y - l.t, 0)) - r);
          out.seen[i] += l.on / 1500;
          for (const q of now.slice(0, i)) if (l.on && q.on) out.overlap = Math.max(out.overlap, Math.min(l.r, q.r) - Math.max(l.x, q.x) > 0 ? Math.min(l.t, q.t) - Math.max(l.y, q.y) : 0);
          const p = prev?.[i];
          if (!p) return;
          const d = Math.hypot(l.dx - p.dx, l.dy - p.dy);
          if (d > 3) out.moves++;
          if (l.on && p.on) { out.jump = Math.max(out.jump, d); out.drop = Math.max(out.drop, Math.abs(l.a - p.a)); }
        });
        prev = now; out.frames++;
      }
      return out;
    });
    check(`${device}：標籤互不重疊、不壓到日面，移動時不跳動`, L.overlap <= 0 && L.disc > 0 && L.jump <= 3 && L.drop < 0.5 && L.moves > 0 && L.first.every(Boolean) && L.seen.every((v) => v > 0.6),
      `重疊 ${L.overlap.toFixed(1)} px、離日面最近 ${L.disc.toFixed(1)} px、相對天體最大位移 ${L.jump.toFixed(1)} px、透明度每幀最多變 ${L.drop.toFixed(2)}、換位 ${L.moves} 次、開場四個標籤 ${L.first}、可見比例 ${L.seen.map((v) => v.toFixed(2)).join(' ')}`);
    check(`${device}：這一段沒有未攔截的錯誤`, thrown.length === 0, thrown.join('；') || 'ok');
    await ctx.close();
  }

  // 按鈕文字、暫停鈕、面板、停止與墜毀的提示、地表載入失敗與重試
  const shown = (pg, s) => pg.evaluate((s) => { const e = document.querySelector(s), r = e?.getBoundingClientRect(); if (!r?.width) return null; const top = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return { text: e.innerText.trim(), hit: e.contains(top), inside: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, bottom: r.top > innerHeight * 0.7 }; }, s);
  const tap = (pg, s) => pg.click(s, { timeout: 5000 }).catch(() => {});   // 按不到時由後面的檢查報告，不中斷其他項目
  const notice = (pg, k) => shown(pg, `[data-notice="${k}"]`);
  const running = (pg) => pg.evaluate(() => window.trisolaris.debug.running);
  const pause = async (pg) => { const b = await shown(pg, '#bar [data-act="run"]'); if (!b?.hit) return { ok: false, b }; const r0 = await running(pg); await tap(pg, '#bar [data-act="run"]'); await pg.waitForTimeout(200);
    const r1 = await running(pg), t1 = (await shown(pg, '#bar [data-act="run"]')).text; await tap(pg, '#bar [data-act="run"]'); await pg.waitForTimeout(150);
    return { ok: b.bottom && b.inside && b.text === '暫停' && r0 && !r1 && t1 === '繼續' && await running(pg) && await pg.evaluate(() => document.activeElement === document.body), b, t1 }; };
  for (const device of ['桌面', '直式手機']) {
    const touch = device !== '桌面', key = (s, k) => (touch ? s : `${s} (${k})`);
    const { ctx, pg, thrown } = await start(device);
    const space = { view: (await shown(pg, '#view-toggle')).text, follow: (await shown(pg, '#follow')).text, reset: (await shown(pg, '#reset-view')).text }, p0 = await pause(pg);

    if (touch) await tap(pg, '#sim-panel-toggle');
    const panel = await pg.evaluate(() => ({ name: document.querySelector('[data-orbit-name]').innerText, act: document.querySelector('#sim-orbit').innerText, fields: [...document.querySelectorAll('#sim-panel [data-key]')].filter((e) => e.checkVisibility()).length,
      first: document.querySelector('.sim-body').firstElementChild.contains(document.querySelector('#sim-orbit')), tools: ['share', 'export', 'import'].every((a) => document.querySelector(`[data-act="${a}"]`).checkVisibility()) }));
    check(`${device}：面板第一眼是目前軌道與選擇按鈕，數字欄位收合`, panel.name === '亂紀元' && panel.act.includes('選擇軌道') && panel.fields === 0 && panel.first && panel.tools, JSON.stringify(panel));
    await selectPreset(pg, 'figure8'); const named = await pg.$eval('[data-orbit-name]', (e) => e.innerText);
    await pg.evaluate(() => { const e = document.querySelector('[data-key="latDeg"]'); e.value = '10'; e.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-act="apply"]').click(); });
    const custom = await pg.$eval('[data-orbit-name]', (e) => e.innerText);
    check(`${device}：目前軌道的名稱跟著組態`, named === '8 字形' && custom === '自訂初值', `${named} → ${custom}`);
    if (touch) await tap(pg, '#sim-panel-toggle');

    // 真正的相撞（三日凌空，t ≈ 9.84；行星先在途中墜毀）
    await selectPreset(pg, 'three_suns');
    await pg.evaluate(() => { const D = window.trisolaris.debug; while (D.sim.crashed < 0) D.advance(0.05); });
    await pg.waitForTimeout(250);
    const c0 = await notice(pg, 'crash'), h0 = await notice(pg, 'halt'), r0 = await running(pg);
    await tap(pg, '[data-act="close-crash"]'); await pg.waitForTimeout(250);
    const c1 = await notice(pg, 'crash'), r1 = await running(pg);
    check(`${device}：行星墜毀的提示可關閉，太陽繼續推演`, /三體星墜入太陽 [ABC]/.test(c0?.text) && c0.hit && c0.inside && !h0 && r0 && !c1 && r1, JSON.stringify(c0));
    await pg.evaluate(() => { window.trisolaris.debug.stage.resetView(); window.trisolaris.debug.advance(12); }); await pg.waitForTimeout(1200);
    const h1 = await notice(pg, 'halt'), s1 = await suns(pg);
    if (OUT) await pg.screenshot({ path: `${OUT}/halted_${touch ? 'mobile' : 'desktop'}.png` });
    await tap(pg, '[data-act="rerun"]'); await pg.waitForTimeout(250);
    const again = await pg.evaluate(() => ({ t: window.trisolaris.debug.sim.t, preset: window.trisolaris.debug.config.preset })), h2 = await notice(pg, 'halt');
    await pg.evaluate(() => window.trisolaris.debug.advance(12)); await pg.waitForTimeout(250);
    await tap(pg, '[data-act="other"]'); await pg.waitForTimeout(200);
    const opened = await pg.evaluate(() => document.querySelector('#orbit-gallery').open);
    await tap(pg, '[data-orbit-id="figure8"]'); await pg.waitForTimeout(250);
    const h3 = await notice(pg, 'halt'), r3 = await running(pg);
    check(`${device}：推演停止時顯示原因，可重跑或選擇其他軌道`, h1?.text.includes('太陽 A 與太陽 C 相撞，推演停止') && h1.text.includes('重跑') && h1.text.includes('選擇其他軌道') && h1.hit && h1.inside && s1.out.length === 0 && again.t < 1 && again.preset === 'three_suns' && !h2 && opened && !h3 && r3,
      JSON.stringify({ text: h1?.text, suns: s1.out, again, opened }));
    await pg.evaluate(() => { const { sim, advance } = window.trisolaris.debug; sim.step = () => { sim.x[0] = NaN; }; advance(0.01); }); await pg.waitForTimeout(250);
    const nan = await notice(pg, 'halt'); await tap(pg, '[data-act="rerun"]'); await pg.waitForTimeout(200);
    check(`${device}：數值發散也有原因與重跑`, nan?.text.includes('數值發散') && await running(pg) && !(await notice(pg, 'halt')), nan?.text);

    // 地表素材第一次請求失敗：訊息一直在，重試成功；失敗的那一次不留下重複的燈光
    const lights = () => pg.evaluate(() => { let n = 0; window.trisolaris.debug.scene.traverse((o) => { n += !!o.isLight; }); return n; });
    let block = true;
    await pg.route(`**/${asset('rocks.bin')}`, (r) => (block ? r.fulfill({ status: 404 }) : r.continue()));
    await tap(pg, '#view-toggle');
    await pg.waitForFunction(() => !document.querySelector('[data-notice="load"]')?.hidden, null, { timeout: 60000 });
    await pg.waitForTimeout(3500);   // 超過舊提示的 2.4 s，其他素材也下載完
    const f = await notice(pg, 'load'), left = await lights(), state = await pg.evaluate(() => ({ view: window.trisolaris.debug.view, loader: !document.querySelector('#sim-loader').hidden, btn: document.querySelector('#view-toggle').disabled }));
    if (OUT) await pg.screenshot({ path: `${OUT}/load_failed_${touch ? 'mobile' : 'desktop'}.png` });
    block = false;
    await tap(pg, '[data-act="retry"]');
    await reach(pg, 'ground'); await pg.waitForTimeout(500);
    const ok = { gone: !(await notice(pg, 'load')), lights: await lights(), want: await pg.evaluate(() => window.trisolaris.debug.ground?.csm.lights.length + 1) };   // 陰影燈與夜間燈
    check(`${device}：地表載入失敗的原因留在畫面上，重試後進入地表`, f?.text.includes('地表載入失敗') && f.text.includes('rocks.bin') && f.hit && f.inside && state.view === 'space' && !state.loader && !state.btn && left === 0 && ok.gone && ok.lights === ok.want && thrown.every((m) => m.includes('rocks.bin')),
      JSON.stringify({ f, state, left, ok, thrown }));
    const p1 = await pause(pg), ground = (await shown(pg, '#view-toggle')).text;
    await tap(pg, '#view-toggle'); await reach(pg, 'space'); await pg.waitForTimeout(200);
    const back = (await shown(pg, '#view-toggle')).text;
    check(`${device}：首次「前往地表」、之後「回到地表」，觸控裝置不顯示鍵名`, space.view === key('前往地表', 'V') && ground === key('從太空看', 'V') && back === key('回到地表', 'V') && space.follow === key('跟隨行星', 'F') && space.reset === key('重設視角', 'R'), JSON.stringify({ ...space, ground, back }));
    check(`${device}：底部列的暫停鈕在太空與地表都可用`, p0.ok && p1.ok && await pg.evaluate(() => document.querySelectorAll('[data-act="run"]').length === 1), JSON.stringify([p0, p1]));
    if (touch) {   // 地表的提示讓開搖桿與跳躍鈕
      await tap(pg, '#view-toggle'); await reach(pg, 'ground');
      await selectPreset(pg, 'three_suns'); await pg.evaluate(() => window.trisolaris.debug.advance(12)); await pg.waitForTimeout(300);
      const clear = await pg.evaluate(() => { const b = (s) => document.querySelector(s)?.getBoundingClientRect() ?? {}, n = b('[data-notice="halt"]'); return n.width > 0 && n.top > b('#hud').bottom && ['#touch-stick', '#touch-jump', '#bar'].every((s) => n.bottom <= b(s).top); });
      check('手機地表的停止提示不蓋住搖桿、跳躍鈕與狀態文字', clear, String(clear));
    }
    await ctx.close();

    // ?view=ground 開頁時失敗：退回太空視角並顯示同一個訊息，可重試
    let cut = true;
    const ctx2 = await browser.newContext(DEVICES[device]), gp = await ctx2.newPage(), threw = [];
    gp.on('pageerror', (e) => threw.push(e.message));
    await gp.route(`**/${asset('rocks.bin')}`, (r) => (cut ? r.fulfill({ status: 404 }) : r.continue()));
    await gp.goto(`${BASE}/?scene=simulator&view=ground`);
    const ready = await gp.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 30000 }).then(() => true, () => false);
    if (!ready) check(`${device}：?view=ground 載入失敗時退回太空視角並可重試`, false, `停在「${await gp.$eval('#loading', (e) => e.textContent)}」；${threw.join('；')}`);
    else {
      await gp.waitForTimeout(300);
      const gn = await notice(gp, 'load'), gv = await gp.evaluate(() => window.trisolaris.debug.view), gb = (await shown(gp, '#view-toggle')).text, gs = await suns(gp);
      cut = false;
      await tap(gp, '[data-act="retry"]');
      const went = await reach(gp, 'ground');
      check(`${device}：?view=ground 載入失敗時退回太空視角並可重試`, gv === 'space' && gn?.text.includes('地表載入失敗') && gn.text.includes('rocks.bin') && gn.hit && gb === key('前往地表', 'V') && gs.out.length === 0 && went && threw.length === 0, JSON.stringify({ gv, gn, gb, suns: gs.out, went, threw }));
    }
    await ctx2.close();
  }
}
if (process.env.ONLY === 'first') { await browser.close(); console.log(failed ? `\nFAIL (${failed})` : '\n=== all pass ==='); process.exit(failed ? 1 : 0); }

const errs = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errs.push(`console: ${m.text()}`); });
// 記錄在地表視角中才建立的 render pipeline：載入時的暖機應已全部建好，之後才建立會在遊玩中停頓
await page.addInitScript(() => {
  window.__latePipelines = [];
  if (!window.GPUDevice) return;   // about:blank 不是安全來源，沒有 WebGPU
  for (const n of ['createRenderPipeline', 'createRenderPipelineAsync']) {
    const make = GPUDevice.prototype[n];
    GPUDevice.prototype[n] = function (d) {
      if (window.trisolaris?.debug.view === 'ground') window.__latePipelines.push(d.label);
      return make.call(this, d);
    };
  }
});

// 1. 首頁。部署版：直接進入模擬器，舊的電影版連結也是；dev：選單恰有兩個場景，舊的電影版連結回到選單並說明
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
  check('選單恰有三體模擬器與人列計算機', menuItems.map((m) => m.href).join() === '?scene=simulator,?scene=human_computer' && menuItems[0].title === '三體模擬器',
    menuItems.map((m) => m.title).join(' / '));
  if (OUT) await page.screenshot({ path: `${OUT}/menu.png` });
  await page.goto(`${BASE}/?scene=chaotic_era`);
  await page.waitForSelector('#menu li a');
  const old = await page.evaluate(() => ({ text: document.querySelector('#menu p').textContent, items: document.querySelectorAll('#menu li a').length, menu: document.body.classList.contains('menu') }));
  check('舊的電影版連結回到選單並顯示找不到場景', old.menu && old.items === 2 && old.text.includes('找不到場景「chaotic_era」'), old.text);
}

// 2. 啟動模擬器：直接進運行中太空視角，且未預載地表素材
const groundRequests = [];
page.on('request', (req) => { if (req.url().includes('scene.glb') || req.url().includes('ground_height') || req.url().includes('terrain_maps')) groundRequests.push(req.url()); });
await page.goto(`${BASE}/?scene=simulator`);
await page.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 60000 });
await page.waitForTimeout(500);

const boot = await page.evaluate(async () => {
  const D = window.trisolaris.debug;
  await window.trisolaris.gpuSync();
  return {
    view: D.view,
    running: D.running,
    groundLoaded: !!D.ground,
    preset: D.config.preset,
    presetButtons: document.querySelectorAll('#sim-panel [data-preset]').length,
    t: D.sim.t,
    era: document.querySelector('#era')?.textContent,
    isWebGPU: D.renderer?.backend?.isWebGPUBackend === true,
    backendType: window.trisolaris.backend?.type,
  };
});
check('模擬器使用原生 WebGPU 後端（無退回 WebGL）', boot.isWebGPU && boot.backendType === 'webgpu', `backend=${boot.backendType}, isWebGPU=${boot.isWebGPU}`);
check('模擬器啟動即運行太空視角', boot.view === 'space' && boot.running && boot.t > 0, `t=${boot.t.toFixed(3)}, era=${boot.era}`);
check('面板沒有情境預設按鈕，開場仍是亂紀元', boot.presetButtons === 0 && boot.preset === 'chaotic_era', `按鈕 ${boot.presetButtons} 個、preset=${boot.preset}`);
check('啟動時不預載地表大檔', !boot.groundLoaded && groundRequests.length === 0, `groundRequests=${groundRequests.length}`);

// 2b. 無 WebGPU 支援時明確告知，禁止隱式退回 WebGL
{
  const noGpu = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await noGpu.addInitScript(() => { Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }); });
  await noGpu.goto(`${BASE}/?scene=simulator`);
  await noGpu.waitForFunction(() => !!document.body.dataset.backendError, null, { timeout: 15000 });
  const fb = await noGpu.evaluate(() => ({
    ready: document.body.classList.contains('ready'),
    msg: document.querySelector('#loading')?.textContent ?? '',
    hasApi: !!window.trisolaris,
  }));
  check('無 WebGPU 時顯示明確錯誤且不退回 WebGL', !fb.ready && !fb.hasApi && fb.msg.includes('WebGPU'), fb.msg);
  await noGpu.close();
}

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
await selectPreset(page, 'three_suns');
await page.waitForTimeout(200);
await page.evaluate(() => window.trisolaris.debug.advance(0.6));
await page.waitForTimeout(200);
const p3 = await page.evaluate(() => ({
  preset: window.trisolaris.debug.config.preset,
  events: window.trisolaris.debug.telemetry.events.map((e) => e.text),
}));
check('切換三日凌空預設並推演', p3.preset === 'three_suns', `events=${p3.events.slice(0, 2).join('｜')}`);

// 4b. 週期解圖鑑：在懸浮窗點選即套用並關閉，面板顯示週期與來源；不算未套用的變更；改選情境預設後清空；分享連結可還原
const openGallery = async (pg) => { await pg.click('#sim-orbit'); await pg.waitForFunction(() => [...document.querySelectorAll('#orbit-gallery[open] .track')].every((t) => t.querySelectorAll('path').length === 3) && document.querySelector('#orbit-gallery').open); };
const pick = async (pg, id) => { await openGallery(pg); await pg.click(`[data-orbit-id="${id}"]`); await pg.waitForFunction(() => !document.querySelector('#orbit-gallery').open && document.activeElement === document.body); };
const orbit = (pg) => pg.evaluate(() => {
  const D = window.trisolaris.debug, info = document.querySelector('[data-orbit-info]');
  return { preset: D.config.preset, selected: [...document.querySelectorAll('.cell[aria-pressed="true"]')].map((b) => b.dataset.orbitId).join(), label: document.querySelector('[data-orbit-name]').innerText.trim(), thumb: document.querySelectorAll('#sim-orbit path').length, contain: D.config.params.contain, collide: D.config.params.collide, point: document.querySelector('[data-key="pointMass"]').checked, vel: D.config.init.vel, running: D.running,
    info: info.hidden ? '' : info.innerText.replace(/\s+/g, ' '), links: [...info.querySelectorAll('a')].map((a) => a.href), open: document.querySelector('#orbit-gallery').open,
    dirty: !document.querySelector('[data-act="apply-foot"]').hidden };
});
const o0 = await orbit(page), lazy = await page.evaluate(() => !performance.getEntriesByType('resource').some((e) => e.name.includes('orbit_paths')));
check('未選週期解時按鈕顯示目前軌道，軌跡資料尚未載入', o0.label === '三日凌空' && o0.selected === '' && !o0.thumb && lazy, JSON.stringify({ label: o0.label, lazy }));
const ids = await page.$$eval('#orbit-gallery [data-orbit-id]', (l) => l.map((o) => o.dataset.orbitId));
const missed = [], unlabeled = [], unsourced = [];
for (const id of ids) {
  await pick(page, id);
  const s = await orbit(page), o = PERIODIC.find((q) => q.id === id), { holds } = o;
  if (s.preset !== id || s.selected !== id || s.contain || s.collide !== false || !s.point || !s.running || s.dirty || s.open || s.label !== o.name || s.thumb !== 3 || !/週期 \d/.test(s.info) || !s.links.includes(SOURCES[o.src].url)) missed.push(id);
  if (o.data ? !(s.info.includes('數值：Three Body Orbits（CC BY 4.0）') && s.links.some((l) => l.startsWith('https://www.threebodyorbits.com/')) && s.links.includes('https://creativecommons.org/licenses/by/4.0/')) : s.info.includes('Three Body Orbits')) unsourced.push(id);
  if (o.stable !== undefined && !s.links.includes(o.stableSrc ? SOURCES[o.stableSrc].url : STABILITY_SOURCE.url)) unsourced.push(id);
  if (holds ? !s.info.includes(`不穩定解，約 ${holds} 個週期後偏離`) : s.info.includes('不穩定')) unlabeled.push(id);
}
check('每一組週期解都能從懸浮窗點選套用，並顯示週期與來源', ids.length === PERIODIC.length && missed.length === 0, missed.join('、') || `${ids.length} 組`);
check('不穩定的週期解標示可維持的週期數', unlabeled.length === 0 && PERIODIC.some((o) => o.holds), unlabeled.join('、') || `${PERIODIC.filter((o) => o.holds).length} 組有標示`);
check('Three Body Orbits 的 5 組標示數值來源與授權，穩定性連到各自出處', unsourced.length === 0 && PERIODIC.filter((o) => o.data).length === 5, unsourced.join('、') || 'ok');
{
  // 格子的可讀名稱與短標示；開啟時焦點在目前的格子且看得到；鍵盤可選；Esc、關閉鈕、點背景不改變軌道，焦點不留在按鈕上
  await pick(page, 'freefall55');
  const cells = await page.$$eval('#orbit-gallery .cell', (l) => l.map((b) => [b.dataset.orbitId, b.tagName, b.querySelector('b').textContent, b.querySelector('small').textContent]));
  const wrong = cells.filter(([id, tag, name, note]) => { const o = PERIODIC.find((q) => q.id === id); return tag !== 'BUTTON' || name !== o.name || note !== (o.stable ? '穩定' : o.holds ? `約 ${o.holds} 個週期` : ''); });
  check('每格是按鈕，標示名稱與「穩定／約 N 個週期」', wrong.length === 0, wrong.map((c) => c.join(' ')).join('；') || `${cells.length} 格`);
  const before = await page.evaluate(() => { window.trisolaris.debug.config.probe = true; return window.trisolaris.debug.config.preset; });   // 重新套用會換掉 config 物件，標記就不見
  const kept = () => page.evaluate(() => { const D = window.trisolaris.debug; return !document.querySelector('#orbit-gallery').open && D.config.probe === true && document.activeElement === document.body; });
  await openGallery(page);
  const at = await page.evaluate(() => { const c = document.activeElement, r = c.getBoundingClientRect(), l = document.querySelector('#orbit-gallery .list').getBoundingClientRect(); return { id: c.dataset.orbitId, seen: r.top >= l.top && r.bottom <= l.bottom }; });
  check('開啟時捲動到目前軌道並取得焦點', at.id === before && at.seen, JSON.stringify(at));
  if (OUT) await page.screenshot({ path: `${OUT}/gallery_desktop.png` });
  const closed = {};
  await page.keyboard.press('Escape'); await page.waitForTimeout(100); closed.esc = await kept();
  await openGallery(page); await page.click('#orbit-gallery [data-close]'); await page.waitForTimeout(100); closed.button = await kept();
  await openGallery(page); await page.mouse.click(8, 450); await page.waitForTimeout(100); closed.backdrop = await kept();
  await openGallery(page); const h = await page.locator('#orbit-gallery h2').boundingBox();
  await page.mouse.move(h.x + 5, h.y + 5); await page.mouse.down(); await page.mouse.move(8, 450); await page.mouse.up(); await page.waitForTimeout(100);
  closed.dragOut = await page.evaluate(() => document.querySelector('#orbit-gallery').open);   // 窗內按下、窗外放開不算點背景
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  check('Esc、關閉鈕、點背景都能關閉，不改變軌道也不留焦點', Object.values(closed).every(Boolean), JSON.stringify(closed));
  await openGallery(page);
  await page.keyboard.press('Shift+Tab'); const prev = await page.evaluate(() => document.activeElement.dataset.orbitId);
  await page.keyboard.press('Enter'); await page.waitForTimeout(150);
  const typed = await orbit(page);
  check('Tab 與 Enter 可選取', prev === 'freefall44' && typed.preset === prev && !typed.open, `${prev} → ${typed.preset}`);
}
{
  // 按住 Enter／Space 開窗：重複的按鍵不會立刻選取（重跑）目前的軌道；放開後再按才選取
  const seen = {};
  for (const key of ['Enter', 'NumpadEnter', 'Space']) {
    await page.evaluate(() => { window.trisolaris.debug.config.probe = true; });
    await page.focus('#sim-orbit');
    await page.keyboard.down(key);
    for (let k = 0; k < 4; k++) { await page.waitForTimeout(60); await page.keyboard.down(key); }   // 已按下時再 down 為重複事件
    if (key !== 'Space') await page.waitForFunction(() => !document.querySelector('.cell .track:empty'));
    await page.keyboard.up(key); await page.waitForTimeout(100);
    seen[key] = await page.evaluate(() => document.querySelector('#orbit-gallery').open && window.trisolaris.debug.config.probe === true);
    if (seen[key]) await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
  }
  await page.focus('#sim-orbit'); await page.keyboard.press('Enter'); await page.waitForTimeout(100); await page.keyboard.press('Enter'); await page.waitForTimeout(100);
  seen.pick = await page.evaluate(() => !document.querySelector('#orbit-gallery').open && !window.trisolaris.debug.config.probe);
  check('按住 Enter 或 Space 開窗不會立刻選取，放開再按才選取', Object.values(seen).every(Boolean), JSON.stringify(seen));

  // 太空視角：拖曳進行中開窗，繼續拖也不轉鏡頭；放開、關窗後移動滑鼠也不轉。先等拖曳本身的阻尼慣性停下
  const offset = () => page.evaluate(() => { const { camera, controls } = window.trisolaris.debug.stage; return camera.position.clone().sub(controls.target).toArray(); });
  const gap = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const c0 = await offset();
  await page.mouse.move(500, 450); await page.mouse.down(); await page.mouse.move(560, 450, { steps: 5 });
  await page.evaluate(() => document.querySelector('#sim-orbit').click());
  await page.waitForTimeout(100); const open0 = await offset();
  let c1 = open0;
  for (let k = 0, prev = null; k < 60 && !(prev && gap(prev, c1) < 1e-5); k++) { prev = c1; await page.waitForTimeout(300); c1 = await offset(); }   // 慣性按幀衰減，低幀率時較久，不能等固定時間
  await page.mouse.move(760, 500, { steps: 10 }); await page.waitForTimeout(400);
  const c2 = await offset();
  await page.mouse.up(); await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  await page.mouse.move(500, 450, { steps: 5 }); await page.waitForTimeout(400);
  const c3 = await offset();
  await page.mouse.down(); await page.mouse.move(560, 450, { steps: 5 }); await page.mouse.up(); await page.waitForTimeout(300);
  const c4 = await offset();
  check('太空視角拖曳中開窗後，繼續拖曳與關窗後移動都不轉鏡頭，之後可再拖曳', gap(c0, c1) > 0.05 && gap(c1, c2) < 1e-3 && gap(c2, c3) < 1e-3 && gap(c3, c4) > 0.05,
    `繼續拖 ${gap(c1, c2).toFixed(4)}、關窗後 ${gap(c2, c3).toFixed(4)}、再拖 ${gap(c3, c4).toFixed(2)}；開窗後慣性 ${gap(open0, c1).toFixed(3)}`);
}
await pick(page, 'moth2');
const o1 = await orbit(page);
if (OUT) { await page.evaluate(() => window.trisolaris.debug.advance(3)); await page.waitForTimeout(300); await page.screenshot({ path: `${OUT}/periodic_desktop.png` }); }
await page.click('[data-act="share"]');
const orbitUrl = page.url();
await selectPreset(page, 'three_suns');
const o2 = await orbit(page);
check('改選情境預設後週期解清空', o2.selected === '' && o2.label === '三日凌空' && !o2.thumb && o2.info === '' && o2.preset === 'three_suns', JSON.stringify({ preset: o2.preset, selected: o2.selected, info: o2.info }));
const shared = await browser.newPage({ viewport: { width: 1440, height: 900 } });
shared.on('pageerror', (e) => errs.push(`shared pageerror: ${e.message}`));
await shared.goto(orbitUrl);
await shared.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 60000 });
await shared.waitForSelector('#sim-orbit path', { state: 'attached' });
const o3 = await orbit(shared);
check('週期解的分享連結還原按鈕、資訊與初值', o3.selected === 'moth2' && o3.label === '飛蛾 II' && o3.thumb === 3 && o3.info === o1.info && !o3.contain && o3.collide === false && o3.point
  && JSON.stringify(o3.vel) === JSON.stringify(o1.vel), o3.info);
await shared.close();

// 5. 輸入驗證與套用
await openFields(page);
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

// 5b. 點質量預設：勾選反映組態；只改緯度後套用仍忽略碰撞、軌道初值逐位元不變，分享後亦同；取消勾選則恢復碰撞
{
  const state = () => page.evaluate(() => { const D = window.trisolaris.debug, c = D.config; return { collide: D.sim.p.collide, box: document.querySelector('[data-key="pointMass"]').checked, lat: c.observer.latDeg, preset: c.preset, orbit: JSON.stringify([c.init.mass, c.init.pos, c.init.vel]) }; });
  const edit = (key, f) => page.evaluate(([k, v]) => {
    const e = document.querySelector(`[data-key="${k}"]`);
    if (typeof v === 'boolean') e.checked = v; else e.value = v;
    e.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('[data-act="apply"]').click();
  }, [key, f]);
  const normal = await state();
  await pick(page, 'butterfly1');
  const a = await state();
  await edit('latDeg', '10');
  const b = await state();
  await page.click('[data-act="share"]');
  await page.waitForTimeout(150);
  const url = page.url();
  await page.goto('about:blank');
  await page.goto(url);
  await page.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 60000 });
  await openFields(page);
  const c = await state();
  await edit('pointMass', false);
  const d = await state();
  check('點質量預設改緯度後套用仍忽略碰撞，分享亦同', normal.collide && !normal.box && [a, b, c].every((s) => s.collide === false && s.box && s.orbit === a.orbit) && b.lat === 10 && c.lat === 10 && b.preset === null,
    JSON.stringify([a, b, c].map((s) => [s.collide, s.box, s.lat, s.preset])));
  check('取消「點質量」後套用恢復碰撞', d.collide === true && !d.box, `collide=${d.collide}`);
  await selectPreset(page, 'chaotic_era');   // 還原成下一段分享測試的自訂初值
  await page.fill('[data-key="mass.0"]', '1.25');
  await page.click('[data-act="apply-foot"]');
  await page.waitForTimeout(150);
}

// 6. 分享連結編碼與重載還原
await page.click('[data-act="share"]');
await page.waitForTimeout(150);
const sharedUrl = page.url();
check('分享按鈕寫入 #cfg= hash', sharedUrl.includes('#cfg='), sharedUrl.slice(sharedUrl.indexOf('#cfg=')).slice(0, 32) + '…');
await page.goto(sharedUrl);
await page.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 60000 });
await openFields(page);
const restoredMass = await page.evaluate(() => window.trisolaris.debug.config.init.mass[0]);
check('透過分享連結還原自訂初值', Math.abs(restoredMass - 1.25) < 1e-5, `mass0=${restoredMass}`);

// 7. 切到地表：按需載入三體星地表並渲染
await selectPreset(page, 'chaotic_era');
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
const latePipelines = await page.evaluate(async () => {
  const { camera } = window.trisolaris.debug.ground.player, start = camera.quaternion.clone();
  for (let i = 0; i < 8; i++) {   // 轉一圈，身後的物件也不應觸發編譯
    camera.rotateOnWorldAxis(camera.up, Math.PI / 4);
    await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
  }
  camera.quaternion.copy(start);
  return window.__latePipelines;
});
check('進地表後轉一圈不再編譯新的 pipeline', latePipelines.length === 0, latePipelines.join(', '));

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
await selectPreset(page, 'chaotic_era');   // 還原輸入框內容

// 選完倍速後 WASD 立即有效（焦點不留在選單上）
await page.focus('#speed');
await page.selectOption('#speed', '2');
const s0 = await pose(page);
await page.keyboard.down('KeyW'); await page.waitForTimeout(500); await page.keyboard.up('KeyW');
await page.waitForTimeout(500);
check('選完倍速後按 W 立即移動', moved(s0, await pose(page)) > 1, `前進 ${moved(s0, await pose(page)).toFixed(2)} m`);
await page.selectOption('#speed', '1');

// 圖鑑開啟時鍵盤與滑鼠都不傳到場景：玩家不動不轉、不暫停、不鎖定游標、不切視角；關閉後 WASD 立即有效，Space 是跳躍而不是再開窗
{
  await openGallery(page);
  const run = () => page.evaluate(() => ({ running: window.trisolaris.debug.running, view: window.trisolaris.debug.view, locked: !!document.pointerLockElement, open: document.querySelector('#orbit-gallery').open }));
  const g0 = await pose(page), r0 = await run();
  const keys = async () => {
    for (const k of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) { await page.keyboard.down(k); await page.waitForTimeout(150); await page.keyboard.up(k); }
    for (const k of ['KeyP', 'KeyV', 'KeyR', 'BracketRight']) await page.keyboard.press(k);
  };
  await keys();
  await page.click('#orbit-gallery h2');   // 點不可聚焦的地方後，按鍵事件的目標是 body
  await keys();
  const h = await page.locator('#orbit-gallery h2').boundingBox();
  await page.mouse.move(h.x + 5, h.y + 5); await page.mouse.down(); await page.mouse.move(h.x + 200, h.y + 60, { steps: 5 }); await page.mouse.up();
  await page.mouse.wheel(0, 300);
  await page.mouse.move(8, 450); await page.mouse.wheel(0, 300); await page.waitForTimeout(300);
  const g1 = await pose(page), r1 = await run(), speed = await page.$eval('#speed', (e) => e.value);
  await page.keyboard.press('Escape'); await page.waitForTimeout(100);
  await page.keyboard.down('KeyW'); await page.waitForTimeout(500); await page.keyboard.up('KeyW'); await page.keyboard.press('Space'); await page.waitForTimeout(500);
  const g2 = await pose(page), r2 = await run();
  check('圖鑑開啟時 WASD、P 等按鍵與拖曳、滾輪不影響場景', r0.open && r1.open && moved(g0, g1) < 1e-6 && turned(g0, g1) < 1e-6 && r0.running && r1.running && r1.view === 'ground' && !r1.locked && speed === '1', `位移 ${moved(g0, g1).toFixed(4)} m；${JSON.stringify(r1)}`);
  check('關閉圖鑑後按 W 立即移動，Space 不會再開窗', moved(g1, g2) > 1 && !r2.open && !r2.locked, `前進 ${moved(g1, g2).toFixed(2)} m`);
}

// 開窗前已在進行的輸入：按住 W、游標鎖定，開窗時都要停下
{
  await page.keyboard.down('KeyW'); await page.waitForTimeout(300);
  await openGallery(page);
  const h0 = await pose(page);
  for (let k = 0; k < 5; k++) { await page.waitForTimeout(100); await page.keyboard.down('KeyW'); }   // 系統的重複按鍵
  const h1 = await pose(page);
  await page.keyboard.up('KeyW'); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  check('按住 W 時開窗，玩家停住，關窗後不會自己走', moved(h0, h1) < 1e-6 && moved(h1, await pose(page)) < 1e-6, `開窗後位移 ${moved(h0, h1).toFixed(3)} m`);

  await page.mouse.click(500, 450);
  await page.waitForFunction(() => window.trisolaris.debug.ground.player.controls.isLocked, null, { timeout: 5000 });
  await page.focus('#sim-orbit'); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
  const l0 = await pose(page), locked = await page.evaluate(() => !!document.pointerLockElement);
  await page.mouse.move(700, 500, { steps: 5 }); await page.waitForTimeout(200);
  const l1 = await pose(page);
  if (locked) await page.evaluate(() => document.exitPointerLock());
  await page.click('#orbit-gallery [data-close]');
  await page.waitForTimeout(1500);   // 解鎖後約 1 秒內瀏覽器拒絕再次鎖定
  check('游標鎖定時以鍵盤開窗會解除鎖定，移動滑鼠不轉視角', !locked && turned(l0, l1) < 1e-6, `鎖定 ${locked}、轉動 ${turned(l0, l1).toFixed(3)} rad`);
}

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

// 7c. 太空、地面、儀表板說同一件事：觀測者傳給星空、溫度名稱、地面受照、放大標示、太陽亮度、墜毀與相撞
{
  const hud = () => page.evaluate(() => ({ era: document.querySelector('#era').textContent, clock: document.querySelector('#clock').textContent, readout: document.querySelector('#readout').textContent, dash: document.querySelector('[data-stat="temp-now"]').textContent }));
  const view = async (v) => { if (await page.evaluate(() => window.trisolaris.debug.view) !== v) await page.keyboard.press('KeyV'); await page.waitForFunction((v) => window.trisolaris.debug.view === v, v, { timeout: 10000 }); await page.waitForTimeout(250); };
  const gains = () => page.evaluate(() => window.trisolaris.debug.stage.source.bodies.slice(0, 3).map((b) => b.userData.gain.value));
  const s1 = await hud(), g1 = await gains();
  await page.evaluate(() => window.trisolaris.debug.advance(1)); await page.waitForTimeout(250);
  const g2 = await gains();
  check('太空標示全球平均與放大顯示', /全球平均 -?\d+ °C/.test(s1.readout) && s1.readout.includes('太陽與行星為放大顯示') && s1.dash.startsWith('全球平均'), `${s1.readout.replace('\n', '｜')}；儀表板 ${s1.dash}`);
  check('太空的太陽亮度不隨行星位置改變', g1.join() === g2.join() && new Set(g1).size === 3, g1.map((v) => v.toFixed(2)).join(' / '));
  await page.evaluate(() => { document.querySelector('[data-key="latDeg"]').closest('details').open = true; });
  await page.fill('[data-key="spinScale"]', '2'); await page.fill('[data-key="latDeg"]', '-60');
  await page.click('[data-act="apply-foot"]');
  await view('ground');
  const g = await page.evaluate(() => { const D = window.trisolaris.debug, sp = D.ground.sky.spin; return { ratio: sp.omega / D.ground.sky.meta.spin.omega, lat: sp.lat * 180 / Math.PI, up: D.ground.sky.domeMat.uniforms.uStarRot.value.elements[5] }; });
  const s2 = await hud();
  check('改自轉與緯度後，地面星空使用同一個觀測者', Math.abs(g.ratio - 2) < 1e-6 && Math.abs(g.lat + 60) < 1e-6 && Math.abs(g.up - Math.sin(-Math.PI / 3)) < 1e-3, JSON.stringify(g));
  check('地面標示當地溫度與地面受照', /^當地 -?\d+ °C　地面受照 \d+\.\d\d×$/.test(s2.readout), s2.readout);
  await view('space');
  // 數值發散與相撞的文字分開：兩者都讓推演停住（broken），有相撞時說相撞
  const halt = async (hit) => {
    await selectPreset(page, 'chaotic_era');
    await page.evaluate((hit) => { const { sim, advance } = window.trisolaris.debug; sim.step = () => { sim.x[0] = NaN; if (hit) sim.collision = hit; }; advance(0.01); }, hit);
    await page.waitForTimeout(300);
    await page.keyboard.press('KeyP');   // 停住後不能再切回推演
    await page.waitForTimeout(150);
    return { ...await hud(), ...await page.evaluate(() => { const b = document.querySelector('[data-act="run"]'); return { btn: b.textContent, title: b.title, disabled: b.disabled, running: window.trisolaris.debug.running, text: document.body.innerText }; }) };
  };
  const nan = await halt(null), hit = await halt({ i: 1, j: 2, t: 0 });
  check('數值發散的文字', nan.era.includes('數值發散') && nan.btn === '已發散' && nan.disabled && !nan.running && !nan.text.includes('相撞'), `${nan.era}｜${nan.btn}`);
  check('相撞時不說發散', hit.era === '太陽 B 與太陽 C 相撞，推演停止' && hit.title === hit.era && hit.btn === '已停止' && hit.disabled && !hit.running && !hit.text.includes('發散'), `${hit.era}｜${hit.btn}（提示：${hit.title}）`);
  await selectPreset(page, 'chaotic_era');
  await page.waitForTimeout(200);
  const again = await page.evaluate(() => { const b = document.querySelector('[data-act="run"]'); return { btn: b.textContent, title: b.title, disabled: b.disabled }; });
  check('重選預設後按鈕恢復', again.btn === '暫停' && !again.disabled && again.title.startsWith('暫停'), JSON.stringify(again));
  await page.evaluate(() => { const { sim } = window.trisolaris.debug; sim.crashed = 2; window.trisolaris.debug.advance(0.1); });
  await page.waitForTimeout(300);
  const d1 = await hud(), n1 = await page.evaluate(() => window.trisolaris.debug.telemetry.history.length);
  await page.evaluate(() => window.trisolaris.debug.advance(0.5)); await page.waitForTimeout(200);
  const d2 = await hud(), n2 = await page.evaluate(() => window.trisolaris.debug.telemetry.history.length);
  check('墜毀後儀表板保留墜毀前的值', d1.dash.startsWith('墜毀前') && d1.dash === d2.dash && !d1.dash.includes('照度 0.00') && n1 === n2 && !d1.readout.includes('°C'), `${d1.era}｜${d1.dash}｜歷史 ${n1} → ${n2}`);
  await selectPreset(page, 'chaotic_era');
}

// 7c-2. 真正的相撞，由畫面迴圈推進到相撞為止：隨機種子 18 由地面看；三日凌空由太空看（行星已先墜毀）。兩視角、儀表板、事件日誌說同一件事
{
  const seeded = (a) => () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (const [id, first, at, text] of [['random', 'ground', 1.258, '太陽 B 與太陽 C 相撞'], ['three_suns', 'space', 9.836, '太陽 A 與太陽 C 相撞']]) {
    const cp = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    cp.on('pageerror', (e) => errs.push(`collision pageerror: ${e.message}`));
    await cp.goto(`${BASE}/?scene=simulator&view=${first}#cfg=${encodeConfigHash({ ...buildPreset(id, seeded(18)), preset: null })}`);
    await cp.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
    await cp.evaluate((at) => { document.querySelector('[data-act="reset"]').click(); window.trisolaris.debug.advance(at - 0.03); }, at);
    const before = await cp.evaluate(() => window.trisolaris.debug.sim.collision);
    await cp.waitForFunction(() => window.trisolaris.debug.sim.collision, null, { timeout: 60000 });
    const look = async () => { await cp.waitForTimeout(400); return cp.evaluate(() => { const D = window.trisolaris.debug, q = (s) => document.querySelector(s), run = q('[data-act="run"]');
      return { view: D.view, t: D.sim.t, hit: D.sim.collision.t, running: D.running, era: q('#era').textContent, clock: q('#clock').textContent, readout: q('#readout').textContent, dash: q('[data-stat="temp-now"]').textContent, btn: run.textContent, title: run.title, off: run.disabled,
        ev: D.telemetry.events.filter((e) => e.kind === 'collision').length, log: q('[data-log]').innerText, body: document.body.innerText, n: D.telemetry.history.length }; }); };
    await cp.click('[data-tab="log"]');
    const a = await look();
    if (OUT) await cp.screenshot({ path: `${OUT}/collision_${id}_${first}.png` });
    await cp.keyboard.press('KeyP');
    await cp.keyboard.press('KeyV');
    await cp.waitForFunction((v) => window.trisolaris.debug.view !== v, first, { timeout: 120000 });
    const b = await look();
    if (OUT) await cp.screenshot({ path: `${OUT}/collision_${id}_${b.view}.png` });
    const same = (r) => r.era === `${text}，推演停止` && r.title === r.era && r.btn === '已停止' && r.off && !r.running && !r.clock.includes('暫停') && r.t === r.hit && Math.abs(r.t - at) < 0.01 && r.ev === 1 && r.log.split(text).length === 2 && !r.body.includes('發散');
    check(`真正相撞（${id}）：兩視角、儀表板、事件日誌一致，推演停止`, !before && same(a) && same(b) && a.t === b.t && a.n === b.n && a.dash === b.dash, [a, b].map((r) => `${r.view} ${r.era}｜${r.clock}｜${r.readout.replace('\n', ' ')}｜${r.dash}｜${r.btn}｜事件 ${r.ev}`).join(' ‖ '));
    await cp.close();
  }
}

// 7c-3. 點質量模式的數值失效：自由落體 F27（Li & Liao 2019）在 t ≈ 15.45 交會到 7e-5。推演停在當下，畫面、按鈕、事件日誌說明原因，不能再繼續；重跑可恢復
{
  const s = periodicSuns({ m: [1, 0.8, 0.4], x: [[-0.5, 0], [0.5, 0], [0.0839240210, 0.3307729197]], v: [[0, 0], [0, 0], [0, 0]] });
  const init = { mass: s.mass, temp: [5000, 3900, 6200], pos: [...s.pos, [2.2, 0, 0]], vel: [...s.vel, [0, 1, 0]] };
  const fp = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  fp.on('pageerror', (e) => errs.push(`imprecise pageerror: ${e.message}`));
  await fp.goto(`${BASE}/?scene=simulator#cfg=${encodeConfigHash({ init, params: { ...DEFAULTS, collide: false, contain: false }, observer: { spinScale: 1, latDeg: 25 }, preset: null })}`);
  await fp.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
  await fp.click('[data-tab="log"]');
  const look = async () => { await fp.waitForTimeout(400); return fp.evaluate(() => { const D = window.trisolaris.debug, q = (s) => document.querySelector(s), run = q('[data-act="run"]');
    return { t: D.sim.t, running: D.running, era: q('#era').textContent, btn: run.textContent, title: run.title, off: run.disabled, log: q('[data-log]').innerText, body: document.body.innerText }; }); };
  await fp.evaluate(() => { document.querySelector('[data-act="reset"]').click(); window.trisolaris.debug.advance(15.3); });   // 距失效點 t ≈ 15.45 留 0.15：look() 先播放 400 ms 才取樣，機器快時會走 0.05 以上，before 必須仍在失效之前
  const before = await look();
  await fp.waitForFunction(() => !window.trisolaris.debug.running, null, { timeout: 60000 });
  const a = await look();
  if (OUT) await fp.screenshot({ path: `${OUT}/imprecise.png` });
  await fp.keyboard.press('KeyP');
  await fp.evaluate(() => window.trisolaris.debug.advance(0.5));
  const b = await look(), text = '近距離交會超出數值精度';
  const stopped = (r) => r.era === `${text}，推演停止` && r.title === r.era && r.btn === '已停止' && r.off && !r.running && r.log.split(text).length === 2 && !r.body.includes('發散');
  await fp.click('[data-act="reset"]');
  const again = await look();
  check('數值失效時停止推演並說明原因，重跑可恢復', before.running && before.t < 15.45 && stopped(a) && stopped(b) && a.t === b.t && Math.abs(a.t - 15.4526) < 0.01 && again.running && !again.off && again.t < 15, `${a.era}｜t = ${a.t.toFixed(4)}｜${a.btn}｜重跑後 t = ${again.t.toFixed(2)}`);
  await fp.close();
}

// 7d. 分享連結直接開在地表：第一次載入地表時，星空就使用組態的觀測者；太陽 A 被太陽 B 全遮，地面、儀表板扣掉同一份照度
{
  const init = { mass: [1, 1, 1], temp: [6000, 5000, 4000], pos: [[2, 0, 0], [0.3, 0, 0], [0, -4, 0], [0, 0, 0]], vel: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] };
  const hash = encodeConfigHash({ init, params: { ...DEFAULTS, contain: false }, observer: { spinScale: 4, latDeg: -60 } });
  const gp = await browser.newPage({ viewport: { width: 960, height: 600 } });
  gp.on('pageerror', (e) => errs.push(`ground hash pageerror: ${e.message}`));
  await gp.goto(`${BASE}/?scene=simulator&view=ground#cfg=${hash}`);
  await gp.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
  const spin = await gp.evaluate(() => { const { sky } = window.trisolaris.debug.ground; return { ratio: sky.spin.omega / sky.meta.spin.omega, lat: sky.spin.lat * 180 / Math.PI }; });
  check('分享連結直接開在地表，星空使用組態的觀測者', Math.abs(spin.ratio - 4) < 1e-6 && Math.abs(spin.lat + 60) < 1e-6, JSON.stringify(spin));
  await gp.evaluate(() => { document.querySelector('[data-act="reset"]').click(); document.querySelector('[data-act="run"]').click(); });   // 停在 t = 0
  await gp.waitForTimeout(500);
  const e = await gp.evaluate(() => { const D = window.trisolaris.debug, s = D.groundState; return { t: D.sim.t, flux: [...s.flux], energy: [...s.energy], dist: s.dist && [...s.dist], dash: D.telemetry.latest.flux }; });
  check('全食時地面與儀表板都扣掉被遮的太陽', e.t === 0 && e.flux[0] === 0 && e.energy[0] === 0 && e.flux[1] > 0 && Math.abs(e.flux[0] + e.flux[1] + e.flux[2] - e.dash) < 1e-9, `地面 ${e.flux.map((f) => f.toFixed(3)).join(' / ')}，儀表板合計 ${e.dash.toFixed(3)}`);
  check('地面畫面使用真實距離', !!e.dist && [2, 0.3, 4].every((d, i) => Math.abs(e.dist[i] - d) < 1e-9), JSON.stringify(e.dist));

  // 7d-1. 與 WebGL 版相同的資源設定：四層陰影 bias 一致；岩塊 chunk 共用頂點、索引與 BVH（12 款岩石）
  const res = await page.evaluate(() => {
    const { scene, ground } = window.trisolaris.debug, rocks = [];
    scene.traverse((o) => { if (o.isInstancedMesh && o.geometry.attributes.aRock) rocks.push(o.geometry); });
    return {
      bias: ground.csm.lights.map((l) => l.shadow.bias), rocks: rocks.length,
      vertices: new Set(rocks.map((g) => g.attributes.position)).size, indices: new Set(rocks.map((g) => g.index)).size,
      bvh: rocks.filter((g) => g.boundsTree).length, kinds: ground.meta.rock_counts.length,
    };
  });
  check('四層陰影 bias 一致，岩塊 chunk 共用幾何與 BVH', res.bias.length === 4 && res.bias.every((b) => b === -0.0002)
    && res.rocks > res.kinds && res.vertices === res.kinds && res.indices === res.kinds && res.bvh === res.rocks, JSON.stringify(res));

  // 7d-2. 地表 CSM 陰影按需更新：以 renderFrame 同步推進並檢查 4 層 light.shadow.autoUpdate（不依賴絕對時間或 FPS）
  {
    const syncRes = await gp.evaluate(() => {
      const D = window.trisolaris.debug, { csm, composer, player: P } = D.ground;
      const pause = () => { if (D.running) document.querySelector('[data-act="run"]').click(); };
      const resume = () => { if (!D.running) document.querySelector('[data-act="run"]').click(); };
      const step = () => {
        window.trisolaris.renderFrame(1);
        const f = csm.lights.map((l) => l.shadow.autoUpdate);
        return { on: f.every(Boolean), off: f.every((v) => !v), lit: D.groundState.energy[D.ground.getShadowSun()] > 0 };
      };
      const init = {
        maps: csm.lights.length === 4 && csm.lights.every((l) => !!l.shadow.map),
        globalOn: composer.renderer.shadowMap.enabled && composer.renderer.backend?.isWebGPUBackend === true,
      };
      // 白天（chaotic_era）：切換預設、暫停省繪、移動（含 player.update 貼地浮點雜訊）、轉頭、重設、恢復推演
      D.selectPreset('chaotic_era');
      pause();
      const preset = [step(), step(), step()];
      const nx = P.feet.x + 0.5, g = P.groundAt(nx, P.feet.y, P.feet.z);
      P.feet.set(nx, g ?? P.feet.y, P.feet.z); P.eye = P.eyeV = 0; P.sync();
      const moved = [0, 1, 2].map(() => { P.update(1 / 60); return step(); });
      P.look(0.25, 0);
      const turned = [step(), step(), step()];
      document.querySelector('[data-act="reset"]').click();
      pause();
      const reset = [step(), step(), step()];
      resume();
      const resumed = [step(), step(), step()];
      // 夜間省繪與日出（three_suns：t≈0.412 全夜無直射光、t≈0.454 日出）
      D.selectPreset('three_suns');
      D.advance(0.408);
      const night = [];
      let sunrise = null;
      for (let k = 0; k < 20; k++) {
        const r = step();
        if (r.lit) { sunrise = r; break; }
        night.push(r);
      }
      pause();
      const afterSunrise = step();
      // 留待下一段測試縮放與回地面：切回白天 chaotic_era 並暫停穩定
      D.selectPreset('chaotic_era');
      pause();
      step(); step();
      return { init, preset, moved, turned, reset, resumed, night, sunrise, afterSunrise };
    });

    // 投影改變（viewport resize）與回地面（KeyV）：以 composer.render 計幀並設上限，避免永遠等待
    await gp.evaluate(() => {
      const { composer, csm } = window.trisolaris.debug.ground, orig = composer.render;
      const spy = { log: [], restore: () => { composer.render = orig; } };
      composer.render = function (...a) {
        const f = csm.lights.map((l) => l.shadow.autoUpdate);
        spy.log.push({ on: f.every(Boolean), off: f.every((v) => !v) });
        return orig.apply(this, a);
      };
      window.__shadowSpy = spy;
    });
    await gp.setViewportSize({ width: 820, height: 600 });
    await gp.waitForFunction(() => {
      const L = window.__shadowSpy.log, i = L.findLastIndex((x) => x.on);
      return L.length >= 30 || (i >= 0 && L.length >= i + 3);
    }, null, { timeout: 5000 });
    const resized = await gp.evaluate(() => {
      const L = window.__shadowSpy.log, i = L.findLastIndex((x) => x.on);
      return i >= 0 && L.length >= i + 3 && L.slice(i + 1, i + 3).every((x) => x.off);
    });
    await gp.keyboard.press('KeyV');
    await gp.waitForFunction(() => window.trisolaris.debug.view === 'space', null, { timeout: 5000 });
    await gp.evaluate(() => { window.__shadowSpy.log.length = 0; });
    await gp.keyboard.press('KeyV');
    await gp.waitForFunction(() => window.trisolaris.debug.view === 'ground' && window.__shadowSpy.log.length >= 3, null, { timeout: 5000 });
    const back = await gp.evaluate(() => {
      const out = window.__shadowSpy.log.slice(0, 3);
      window.__shadowSpy.restore();
      delete window.__shadowSpy;
      return out;
    });

    const pulse = (a) => a[0].on && a.slice(1).every((x) => x.off);
    check('地表 CSM 陰影按需更新（暫停省繪、移動／轉頭／縮放／預設／重設／回地面／恢復、夜間省繪與日出）',
      syncRes.init.maps && syncRes.init.globalOn
      && pulse(syncRes.preset) && pulse(syncRes.moved) && pulse(syncRes.turned) && pulse(syncRes.reset)
      && syncRes.resumed.every((x) => x.lit && x.on)
      && syncRes.night.length >= 3 && syncRes.night.every((x) => !x.lit && x.off)
      && !!syncRes.sunrise?.on && syncRes.afterSunrise.off
      && resized && pulse(back),
      JSON.stringify({
        init: syncRes.init,
        preset: syncRes.preset.map((x) => x.on),
        moved: syncRes.moved.map((x) => x.on),
        turned: syncRes.turned.map((x) => x.on),
        reset: syncRes.reset.map((x) => x.on),
        resumed: syncRes.resumed.map((x) => x.on),
        night: `${syncRes.night.length} 幀全關=${syncRes.night.every((x) => x.off)}`,
        sunrise: [syncRes.sunrise?.on, syncRes.afterSunrise.off],
        resized,
        back: back.map((x) => x.on),
      }));
  }

  await gp.close();
}

// 7e. 太空的太陽亮度：量螢幕像素，不只看增益（tone mapping 在高端會飽和）。只換畫面中央太陽的溫度，日面亮度須逐級上升
{
  const init = { mass: [1, 1, 1], temp: [5800, 5800, 5800], pos: [[-1.2, 0, 0], [0, 0, 0], [1.2, 0, 0], [0, 2, 0]], vel: [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] };
  const sp = await browser.newPage({ viewport: { width: 1280, height: 720 } }), temps = [1000, 2000, 3400, 7400, 15000, 40000], level = [];
  sp.on('pageerror', (e) => errs.push(`space gain pageerror: ${e.message}`));
  await sp.goto(`${BASE}/?scene=simulator#cfg=${encodeConfigHash({ init, params: { ...DEFAULTS, contain: false }, observer: { spinScale: 1, latDeg: 25 } })}`);
  await sp.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
  await sp.evaluate(() => { for (let e = document.querySelector('[data-key="temp.1"]'); e; e = e.parentElement) if (e.tagName === 'DETAILS') e.open = true; });
  for (const T of temps) {
    await sp.fill('[data-key="temp.1"]', String(T));
    await sp.evaluate(() => { document.querySelector('[data-act="apply-foot"]').click(); document.querySelector('[data-act="run"]').click(); });   // 停在 t = 0
    await sp.waitForTimeout(500);
    const png = (await sp.screenshot(OUT ? { path: `${OUT}/space_sun_${T}K.png` } : {})).toString('base64');
    level.push(await sp.evaluate(async (png) => {
      const { stage } = window.trisolaris.debug, im = new Image(); im.src = `data:image/png;base64,${png}`; await im.decode();
      const c = document.createElement('canvas'); c.width = im.width; c.height = im.height;
      const x = c.getContext('2d'); x.drawImage(im, 0, 0);
      const s = stage.source.bodies[1], v = s.getWorldPosition(s.position.clone()).project(stage.camera);
      const d = x.getImageData(Math.round((v.x + 1) / 2 * im.width) - 2, Math.round((1 - v.y) / 2 * im.height) - 2, 5, 5).data;
      let l = 0;
      for (let i = 0; i < d.length; i += 4) l += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 25;
      return l;
    }, png));
  }
  check('太空中較熱的太陽在螢幕上較亮（1000~40000 K）', level.every((l, i) => !i || l - level[i - 1] >= 4), temps.map((T, i) => `${T} K ${level[i].toFixed(0)}`).join('、'));
  await sp.close();
}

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
// 圖鑑在直向與橫向手機都不溢出，至少 2 欄，捲到底時關閉鈕仍在畫面內
for (const [name, width, height] of [['portrait', 390, 844], ['landscape', 844, 390]]) {
  await mob.setViewportSize({ width, height });
  await openGallery(mob);
  const g = await mob.evaluate(() => {
    const d = document.querySelector('#orbit-gallery'), l = d.querySelector('.list'), box = (e) => e.getBoundingClientRect();
    l.scrollTop = 1e6;
    const c = box(d.querySelector('[data-close]')), r = box(d), last = box([...d.querySelectorAll('.cell')].at(-1));
    const out = { columns: getComputedStyle(d.querySelector('.grid')).gridTemplateColumns.split(' ').length, scrolls: l.scrollTop > 0,
      overflow: document.documentElement.scrollWidth > innerWidth || l.scrollWidth > l.clientWidth || r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight,
      close: c.top >= 0 && c.bottom <= innerHeight && c.right <= innerWidth, last: last.bottom <= r.bottom };
    l.scrollTop = 0;
    return out;
  });
  check(`圖鑑在 ${width}×${height} 可捲動、無溢出，關閉鈕可見`, g.columns >= 2 && g.scrolls && !g.overflow && g.close && g.last, JSON.stringify(g));
  if (OUT) await mob.screenshot({ path: `${OUT}/gallery_${name}.png` });
  await mob.keyboard.press('Escape');
}
await mob.setViewportSize({ width: 390, height: 844 });
await pick(mob, 'unequal_b1');
const folded = await mob.evaluate(() => document.querySelector('#sim-panel').classList.contains('closed'));   // 選完收起面板，露出軌道
await mob.click('#sim-panel-toggle');
const mobOrbit = await mob.evaluate(() => {
  const box = (s) => document.querySelector(s).getBoundingClientRect(), p = box('#sim-panel');
  return { preset: window.trisolaris.debug.config.preset, overflow: document.documentElement.scrollWidth > innerWidth,
    inside: ['#sim-orbit', '[data-orbit-info]'].every((s) => { const r = box(s); return r.width > 0 && r.left >= p.left && r.right <= p.right && r.bottom <= p.bottom; }) };
});
check('手機寬度可選週期解，選完收起面板；按鈕與資訊不超出面板', folded && mobOrbit.preset === 'unequal_b1' && mobOrbit.inside && !mobOrbit.overflow, JSON.stringify(mobOrbit));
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

// 9a. 平板（面板與搖桿並存）：按住搖桿時開窗，玩家停住；同一根手指繼續拖也不動，關窗後搖桿可再使用
{
  const tablet = await browser.newContext({ viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true }), bp = await tablet.newPage();
  bp.on('pageerror', (e) => errs.push(`tablet pageerror: ${e.message}`));
  bp.on('console', (m) => { if (m.type() === 'error') errs.push(`tablet console: ${m.text()}`); });
  await bp.goto(`${BASE}/?scene=simulator&view=ground`);
  await bp.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
  const bc = await tablet.newCDPSession(bp), at = (type, ...pts) => bc.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y]) => ({ id: 1, x, y })) });
  const t0 = await pose(bp);
  await at('touchStart', [80, 500]); await at('touchMove', [80, 455]); await bp.waitForTimeout(400);
  const t1 = await pose(bp);
  await bp.evaluate(() => document.querySelector('#sim-orbit').click());
  const t2 = await pose(bp); await bp.waitForTimeout(400);
  const t3 = await pose(bp);
  await at('touchMove', [125, 455]); await bp.waitForTimeout(300); await at('touchMove', [80, 540]); await bp.waitForTimeout(300);
  const t4 = await pose(bp);
  await at('touchEnd'); await bp.tap('#orbit-gallery [data-close]'); await bp.waitForTimeout(300);
  const t5 = await pose(bp);
  await at('touchStart', [80, 500]); await at('touchMove', [80, 455]); await bp.waitForTimeout(400); await at('touchEnd');
  const t6 = await pose(bp);
  check('按住搖桿時開窗，玩家停住，同一指繼續拖也不動，關窗後搖桿可再使用', moved(t0, t1) > 0.3 && moved(t2, t3) < 1e-6 && moved(t3, t4) < 1e-6 && turned(t3, t4) < 1e-6 && moved(t4, t5) < 1e-6 && moved(t5, t6) > 0.3,
    `開窗前 ${moved(t0, t1).toFixed(2)} m、開窗後 ${moved(t2, t3).toFixed(3)} m、繼續拖 ${moved(t3, t4).toFixed(3)} m、關窗後 ${moved(t5, t6).toFixed(2)} m`);
  await tablet.close();
}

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

// 9c. 觸控控制只在模擬器啟用：人列計算機不建立搖桿與跳躍鈕（部署版沒有這個場景）
if (!DEPLOY) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const op = await ctx.newPage();
  op.on('pageerror', (e) => errs.push(`human_computer pageerror: ${e.message}`));
  await op.goto(`${BASE}/?scene=human_computer`);
  await op.waitForFunction(() => document.body.classList.contains('ready') && document.querySelector('#fps')?.textContent, null, { timeout: 120000 });
  await op.evaluate(() => document.querySelector('#mode').click());
  await op.touchscreen.tap(195, 400);
  await op.waitForTimeout(200);
  const made = await op.evaluate(() => `${document.body.classList.contains('free')}:${!!document.querySelector('#touch-pad')}`);
  await ctx.close();
  check('人列計算機不建立觸控搖桿', made === 'true:false', `自由視角:有搖桿 = ${made}`);
}

// 10. WebGPU 裝置中斷：以替換 GPUDevice.lost 注入。就緒後中斷要停止推演與繪製；載入中中斷時訊息不可被載入進度或 ready 蓋掉
for (const early of [false, true]) {
  const dp = await browser.newPage({ viewport: { width: 640, height: 360 } });   // 中斷會記錄 console.error，不計入 errs
  const crashes = [];
  dp.on('pageerror', (e) => crashes.push(e.message));
  await dp.addInitScript((early) => {
    const lost = new Promise((r) => { window.__lose = () => r({ reason: 'unknown', message: 'injected loss' }); });
    Object.defineProperty(GPUDevice.prototype, 'lost', { get() { if (early) setTimeout(window.__lose, 50); return lost; } });
    window.__submits = 0;
    const { submit } = GPUQueue.prototype;
    GPUQueue.prototype.submit = function (...a) { window.__submits++; return submit.apply(this, a); };
  }, early);
  await dp.goto(`${BASE}/?scene=simulator&view=ground`);
  await dp.waitForFunction(() => window.trisolaris, null, { timeout: 120000 });
  await dp.waitForTimeout(500);
  const state = () => dp.evaluate(() => ({
    submits: window.__submits, t: window.trisolaris.debug.sim.t, ready: document.body.classList.contains('ready'),
    shown: getComputedStyle(document.querySelector('#loading')).opacity, msg: document.querySelector('#loading').textContent,
  }));
  const live = await state();
  if (!early) { await dp.evaluate(() => window.__lose()); await dp.waitForTimeout(500); }
  const a = await state();
  await dp.waitForTimeout(800);
  const b = await state();
  check(`${early ? '載入中' : '就緒後'}裝置中斷：停止推演與繪製，保留中斷訊息`,
    (early || (live.ready && live.submits > 0 && live.t > 0)) && a.submits === b.submits && a.t === b.t
      && !b.ready && b.shown === '1' && b.msg.includes('裝置中斷') && crashes.length === 0,
    JSON.stringify({ live, a, b, crashes }));
  await dp.close();
}

check('全程無主控台錯誤', errs.length === 0, errs.join('；') || '0 errors');

await browser.close();
console.log(failed ? `\nFAIL (${failed})` : '\n=== all pass ===');
process.exit(failed ? 1 : 0);
