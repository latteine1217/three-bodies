// 人列計算機的算圖回歸測試（需先開 vite dev server）：陰影相機與陰影貼圖涵蓋範圍、錄影的跨次載入決定性、遠景人群幾何／體積 LOD 一致、
// 遠景地形（horizon.js）的邊界與遠平面、天空的暫存資源、旗色依原著（只有內存與顯示陣列有彩色旗）、人物照片材質與近遠景交界的亮度、遠景 DDA 的取樣混疊（同心圓、地平線雜訊帶）。
// 用法：HC_URL=http://localhost:5173/ node scripts/test_hc_render.mjs [section ...]
//   section：shadow、shadowedge、nearlist、determinism、lod、horizon、sky、bloom、bwflags、figtex、figflags、nearfar、wxgrime、earthfar、moire、look（省略時全部執行；bloom 測 engine/post_gpu.js，用三體模擬器的地表）
//   look：電影感升級（黃昏斜光、開場側逆光、沙塵、鼓樓燈火、bloom 門檻與色散、錄影景深與運動模糊）各效果「沒開／開錯」
import { chromium } from 'playwright';
import { HC_GPU } from './test_hc_util.mjs';
import { FILM, groundUrl, installFrames } from './ce_page.mjs';
import { arrayAt } from '../src/scenes/human_computer/shots.js';

const URL0 = (process.env.HC_URL ?? 'http://localhost:5173/').replace(/\/?$/, '/');
const only = process.argv.slice(2);
const run = (s) => only.length === 0 || only.includes(s);
const ARGS = ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'];
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };
const errors = [];
const watch = (page) => {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
};
const ready = (page) => page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 180000 });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ARGS });
const newContext = async (opt) => { const c = await browser.newContext(opt); await c.addInitScript(HC_GPU); return c; };

// 自由視角頁：鏡頭由測試直接擺放，shell 每幀呼叫 update（陰影、近景窗口跟著鏡頭）；
// frame() 等兩個 animation frame 後在同一個 task 內重算並讀回（不需 preserveDrawingBuffer）
async function freePage(w, h) {
  const ctx = await newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  watch(page);
  await page.goto(`${URL0}?scene=human_computer`);
  await ready(page);
  await page.addStyleTag({ content: '#hc-panel, #hc-cross, #hud, #bar { display: none !important; }' });
  await page.keyboard.press('KeyC');
  await page.waitForFunction(() => document.body.classList.contains('free'));
  // 切換後第一次 update 才把 fov 設成 70（index.js 的 wasCinematic）：等它跑過再改鏡頭
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.evaluate(() => {
    const d = window.trisolaris.debug;
    d.player.disable();
    d.live.start = d.live.stop = 1e9;   // 全陣待命：旗子放下、士兵靜止
  });
  return { ctx, page };
}

// 錄影頁（record 模式）：renderFrame(f) 依鏡頭腳本擺放鏡頭並算圖
async function recordPage(w, h) {
  const ctx = await newContext({ viewport: { width: w, height: h } });
  const page = await ctx.newPage();
  watch(page);
  await page.goto(`${URL0}?scene=human_computer&record&w=${w}&h=${h}`);
  await ready(page);
  return { ctx, page };
}

// ---------------------------------------------------------------- 陰影相機
if (run('shadow')) {
  console.log('=== 陰影貼圖中心：預設在鏡頭前方 30 m，可見的城樓／鼓樓／近景窗口蓋不住時才移過去（review hc-r3-fix Finding 2 後續）===');
  // 檢查 index.js fitShadow 的約定，不重做它的演算法（它用抽樣頂點；這裡用全部頂點）：
  //   1. 預設中心（鏡頭前方 30 m 的地面）已蓋住所有可見物件時，中心就在那裡（水平誤差 < 1 m；review 附註：index.js 曾在
  //      讀 snap(center, ly) 前覆寫 center，中心被丟到 ~2.8 km 外）；
  //   2. 最近的可見物件（比貼圖小時）整個在貼圖內。
  // 可見：在視錐內、離鏡頭 < 500 m。方陣內的鼓樓與近景窗口四周加淡出寬度（x 10 m、y 5 m），城樓不加
  const { ctx, page } = await recordPage(640, 360);
  const r = await page.evaluate(() => {
    const d = window.trisolaris.debug, T = d.THREE, fwd = new T.Vector3(), q = new T.Vector3();
    let sun = null, plat = null;
    d.scene.traverse((o) => { if (o.isDirectionalLight && o.castShadow) sun = o; if (!plat && o.isMesh && /^Platform/.test(o.name)) plat = o; });
    while (plat.parent !== d.scene) plat = plat.parent;
    const verts = (root) => {
      root.updateMatrixWorld(true);
      const out = [];
      root.traverse((o) => { if (!o.isMesh) return; const a = o.geometry.attributes.position;
        for (let k = 0; k < a.count; k++) out.push(q.fromBufferAttribute(a, k).applyMatrix4(o.matrixWorld).clone()); });
      return out;
    };
    const objs = [{ name: '城樓', pts: verts(plat), fade: false }, { name: '鼓樓', pts: verts(d.clock.root), fade: true }];
    const sc = sun.shadow.camera, RX = sc.right, RY = sc.top, S = 1.2, H = 3240;
    const frustum = new T.Frustum(), pv = new T.Matrix4();
    let worstFollow = { dist: -1, n: 0 }, worstCover = { out: -1, n: 0 };
    for (let f = 1; f <= window.trisolaris.frames; f += 15) {
      window.trisolaris.renderFrame(f);
      const lz = sun.target.position.clone().sub(sun.position).normalize();
      const lx = new T.Vector3(0, 1, 0).cross(lz).normalize(), ly = lz.clone().cross(lx);
      pv.multiplyMatrices(d.camera.projectionMatrix, d.camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(pv);
      const w = d.army.U.uWin.value, win = [];
      for (let i = 0; i < 9; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 9; k++)
        win.push(new T.Vector3(-H + w.x * S + w.z * S * i / 8, 4 * j, H - w.y * S - w.z * S * k / 8));
      const sets = [...objs, { name: '近景窗口', pts: win, fade: true }].map(({ name, pts, fade }) => {
        let e = null;
        for (const p of pts) {
          if (!frustum.containsPoint(p)) continue;
          const x = p.dot(lx), y = p.dot(ly), dist = p.distanceTo(d.camera.position);
          e = e ? { ...e, x0: Math.min(e.x0, x), x1: Math.max(e.x1, x), y0: Math.min(e.y0, y), y1: Math.max(e.y1, y), dist: Math.min(e.dist, dist) }
            : { name, fade, x0: x, x1: x, y0: y, y1: y, dist };
        }
        return e;
      }).filter((e) => e && e.dist < 500).sort((a, b) => a.dist - b.dist);
      const cx = sun.target.position.dot(lx), cy = sun.target.position.dot(ly);
      const outside = (e, x, y, m) => Math.max(0, e.x1 + m.x - (x + RX), x - RX - (e.x0 - m.x), e.y1 + m.y - (y + RY), y - RY - (e.y0 - m.y));
      d.camera.getWorldDirection(fwd);
      fwd.y = 0; fwd.normalize();
      const want = d.camera.position.clone().addScaledVector(fwd, 30).setY(0);
      const fm = (e) => (e.fade ? { x: 10, y: 5 } : { x: 0, y: 0 });
      if (sets.every((e) => outside(e, want.dot(lx), want.dot(ly), fm(e)) < 0.5)) {   // 0.5 m：texel 對齊的誤差以上
        const t = sun.target.position, dist = Math.hypot(t.x - want.x, t.z - want.z);
        worstFollow.n++;
        if (dist > worstFollow.dist) Object.assign(worstFollow, { dist, f });
      }
      const e = sets[0];
      if (e && e.x1 - e.x0 <= 2 * RX && e.y1 - e.y0 <= 2 * RY) {
        const out = outside(e, cx, cy, { x: 0, y: 0 });
        worstCover.n++;
        if (out > worstCover.out) Object.assign(worstCover, { out, f, name: e.name });
      }
    }
    return { worstFollow, worstCover };
  });
  const { worstFollow: a, worstCover: b } = r;
  check(a.n > 100 && a.dist < 1, `預設中心已蓋住可見物件的 ${a.n} 個取樣幀：中心與鏡頭前方 30 m 點的水平距離最大 ${a.dist.toFixed(3)} m（幀 ${a.f}；< 1 m）`);
  check(b.n > 20 && b.out < 2, `最近的可見物件比貼圖小的 ${b.n} 個取樣幀：它超出貼圖最多 ${b.out.toFixed(2)} m（幀 ${b.f}，${b.name}；`
    + '< 2 m：fitShadow 每個 2 m 體素只取極值頂點，被視錐切過的體素可能差到 2 m）');
  await ctx.close();
}

// ---------------------------------------------------------------- 陰影貼圖涵蓋範圍
if (run('shadowedge')) {
  console.log('=== 陰影貼圖涵蓋範圍：幀 1170、2850（固定機位）、1650 與 ±160 × ±60 m 的參考貼圖相同（review hc-r3-fix Finding 2）===');
  // 1170：加法器升空（城樓長影落在電路區）、1650：斜俯鼓樓（鼓樓長影）、2850：主幹上的騎兵與軍陣長影。
  // 2850 用固定機位、關沙塵：cavalry 鏡貼地 1 m，遠處長影壓成一線；沙塵又把遠處長影淡到門檻以下（v7 機位也只剩 5 px），
  // 照分鏡取幀攔不到貼圖切斷（review hc-v8-camera Finding 1）。
  // 2026-12-29 量：index.js 退回 ±40 × ±40 m、4096² 時 1170、2850、1650 各差 3、39、33 px，現行都是 0 px
  // 參考：光空間 ±160 m × ±60 m、texel 尺寸相同（16384 × 6144）的陰影貼圖，畫面內的陰影不會碰到它的邊界。
  // 受測：場景本身的貼圖，關閉方陣內的邊緣淡出（materials_gpu.js 的 SHADOW_U，經 debug 取得），只看貼圖範圍；相差 > 15/255 的像素應 ≤ 10
  // （修前 ±40 m 時為 175、17、1300：走道與主幹上的長影、騎兵與鼓樓的影子在貼圖邊界切斷）
  const { ctx, page } = await recordPage(960, 540);
  const r = await page.evaluate(() => {
    const d = window.trisolaris.debug, gpu = window.__hc;
    const SHADOW_U = d.SHADOW_U ?? { uHcArmyHalf: { value: 0 } };   // 修正前的版本沒有淡出
    let sun = null;
    d.scene.traverse((o) => { if (o.isDirectionalLight && o.castShadow) sun = o; });
    const sc = sun.shadow.camera, own = { l: sc.left, r: sc.right, t: sc.top, b: sc.bottom, w: sun.shadow.mapSize.x, h: sun.shadow.mapSize.y };
    const texel = (own.r - own.l) / own.w;
    const setMap = (rx, ry) => {
      Object.assign(sc, { left: -rx, right: rx, top: ry, bottom: -ry });
      sc.updateProjectionMatrix();
      sun.shadow.mapSize.set(Math.round(2 * rx / texel), Math.round(2 * ry / texel));
    };
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    const place = d.shots.place;
    const grab = (f) => {
      const fixed = f === 2850, sigma = d.dust.uDustSigma.value;
      if (fixed) {
        d.shots.place = (c) => { c.position.set(0, 20, 315); c.fov = 50; c.updateProjectionMatrix(); c.lookAt(-30, 1, 375); };
        d.dust.uDustSigma.value = 0;
      }
      window.trisolaris.renderFrame(f);
      d.shots.place = place;
      d.dust.uDustSigma.value = sigma;
      const px = new Uint8Array(sz.x * sz.y * 4);
      gpu.read(0, 0, sz.x, sz.y, px);
      return px;
    };
    const half = SHADOW_U.uHcArmyHalf.value;
    SHADOW_U.uHcArmyHalf.value = 0;
    const out = [];
    for (const f of [1170, 2850, 1650]) {
      const a = grab(f);
      setMap(160, 60);
      const ref = grab(f);
      setMap(own.r, own.t);
      let n = 0;
      for (let i = 0; i < a.length; i += 4)
        if (Math.max(Math.abs(a[i] - ref[i]), Math.abs(a[i + 1] - ref[i + 1]), Math.abs(a[i + 2] - ref[i + 2])) > 15) n++;
      out.push({ f, n });
    }
    SHADOW_U.uHcArmyHalf.value = half;
    return { out, own, texel };
  });
  console.log(`      場景的陰影貼圖：光空間 x ±${r.own.r} m、y ±${r.own.t} m，${r.own.w} × ${r.own.h}，texel ${(100 * r.texel).toFixed(2)} cm`);
  for (const { f, n } of r.out) check(n <= 10, `幀 ${f}（960×540）vs 參考貼圖：相差 > 15/255 的像素 ${n}（≤ 10）`);
  await ctx.close();
}

// ---------------------------------------------------------------- 近景士兵的格子名單
if (run('nearlist')) {
  console.log('=== 近景士兵的格子名單（army.js fillList）：主畫面與陰影都不漏格、嚴格遞增、只含有人的格子，實際繪製的數量等於名單長度 ===');
  // 參考：army.probeVisible 在 GPU 上跑 vertex shader 的同一套 WGSL 判斷（soldierCulled、hiBlend、occupied、uWin.w）。
  // 名單可以多（CPU 只做保守篩選），不可少：少一格就是畫面或影子缺一名士兵。多出來的只該是 H 接手的格子與視錐邊緣的少數
  const { ctx, page } = await recordPage(960, 540);
  const res = await page.evaluate(async () => {
    const d = window.trisolaris.debug, { THREE, army, renderer, shots, camera, sun, grid } = d, W = army.U.uWin.value, V3 = THREE.Vector3;
    const place0 = shots.place, l0 = army.near.children[0], nIndex = l0.geometry.index.count, HI = army.near.children[1].geometry.instanceCount;
    // 記下一幀內 LOD0 網格（含漸變 draw）實際送出的 instance 數
    const E = GPURenderPassEncoder.prototype, drawIndexed = E.drawIndexed;
    let draws = [];
    E.drawIndexed = function (n, i = 1, ...a) { if (n === nIndex) draws.push(i); return drawIndexed.call(this, n, i, ...a); };
    const inspect = async (list, cam, kind) => {
      const slots = [...list.slots.slice(0, list.count)], vis = await army.probeVisible(renderer, cam, kind), on = new Set(slots);
      const cell = (k) => [W.x + k % W.z, W.y + Math.floor(k / W.z)];
      return { n: slots.length, vis: vis.filter(Boolean).length, missing: vis.filter((v, k) => v && !on.has(k)).length,
        order: slots.every((k, i) => i === 0 || k > slots[i - 1]), empty: slots.filter((k) => !grid.occupied(...cell(k))).length };
    };
    // 畫一幀（pose 擺鏡頭，tweak 在場景更新之後、算圖之前再改狀態），檢查兩份名單
    const out = [];
    const shot = async (name, f, pose, tweak) => {
      if (pose) shots.place = (c) => { c.up.set(0, 1, 0); pose(c); c.updateProjectionMatrix(); };
      window.trisolaris.renderFrame(f);
      shots.place = place0;
      if (tweak) { tweak(); camera.updateMatrixWorld(); }
      draws = [];
      window.__hc.draw();
      const got = [...draws].sort((a, b) => a - b), { main, shadow } = army.lists;
      const want = [main.count, shadow.count, army.near.children[2].visible ? HI : 0].filter(Boolean).sort((a, b) => a - b);
      out.push({ name, main: await inspect(main, camera, 'main'), shadow: await inspect(shadow, sun.shadow.camera, 'shadow'), got, want });
    };
    const at = (x, y, z, yaw, pitch, fov = 50) => (c) => { c.position.set(x, y, z); c.fov = fov; c.rotation.set(pitch, yaw, 0, 'YXZ'); };
    const away = () => { sun.position.x += 2000; sun.target.position.x += 2000; sun.target.updateMatrixWorld(); };
    const C = -3240 + 1650.5 * 1.2, Z = 3240 - 1650.5 * 1.2;   // 內存部件 (5, 5) 中央
    const lookUp = () => { camera.position.y = 30; camera.rotation.set(Math.PI / 2, 0, 0, 'YXZ'); };
    for (const f of [120, 720, 1650, 2760, 3000]) await shot(`幀 ${f}`, f);
    await shot('陣中，陰影相機移走（主畫面有、陰影 0）', 60, at(C, 1.7, Z, 0.4, -0.05), away);
    await shot('鏡頭在 30 m 高朝天、陰影相機移走（兩者皆 0）', 60, at(C, 1.7, Z, 0.4, -0.05), () => { away(); lookUp(); });
    await shot('鏡頭在 30 m 高朝天（主畫面 0、陰影有）', 60, at(C, 1.7, Z, 0.4, -0.05), lookUp);
    await shot('近景窗口關閉（兩者皆 0）', 60, at(C, 1.7, Z, 0.4, -0.05), () => { W.w = 0; });
    await shot('更新之後直接改窗口', 60, at(C, 1.7, Z, 0.4, -0.05), () => { W.x += 7; W.y -= 5; });
    await shot('極低視角：離地 5 cm、水平', 60, at(C, 0.05, Z, 2.1, 0));
    await shot('極低視角：離地 5 cm、仰 40°', 60, at(C, 0.05, Z, 2.1, 0.7));
    for (const y of [3.9, 4.6, 5.3, 5.95, 6.05]) await shot(`H 與 LOD0 漸變：鏡頭高 ${y} m`, 60, at(C + 0.37, y, Z + 0.21, 0.9, -0.5));
    for (let k = 0; k < 6; k++) await shot(`窗口移動：格線 ${k % 2 ? '後' : '前'} 1 mm，第 ${k >> 1} 格`, 60, at(C + 0.6 + 1.2 * (k >> 1) + (k % 2 ? 1e-3 : -1e-3), 1.7, Z, 0, -0.1));
    await shot('方陣西南角', 60, at(-3238, 2, 3238, -0.8, -0.1));
    await shot('方陣東北角，望向陣外', 60, at(3238, 2, -3238, -0.8, -0.1));
    // 只留近景士兵：陰影貼圖改由 LOD0 mesh 自己觸發，在它的 onBeforeRender 與 draw 之間畫完；主畫面的數量不可被陰影的蓋掉
    const others = d.scene.children.filter((o) => (o.isMesh || o.isGroup || o.isPoints || o.isSprite) && o !== army.near && o.visible);
    await shot('只留近景士兵（陰影 pass 巢狀在 LOD0 的 draw 之前）', 1650, null, () => { for (const o of others) o.visible = false; });
    for (const o of others) o.visible = true;
    E.drawIndexed = drawIndexed;
    // GPU 實際讀到的名單（上傳、綁定哪個 buffer）：上面只看得到 CPU 端的陣列與數量，這裡比畫面。參考畫面在原本的 hook 之後
    // 把當次名單換成全部格子並整份上傳，由 shader 自己剔除。參考先畫：GPU 上留著 0…2303，漏傳或只傳一部分就會畫錯人。
    // 對照：單獨清空其中一份名單，畫面必須改變，證明這一幀看得到那份名單的內容
    const hook = l0.onBeforeRender, N = army.lists.main.slots.length, images = [];
    const grab = (after) => {
      l0.onBeforeRender = after ? function (r, scene, ...a) { hook.call(this, r, scene, ...a); after(scene.overrideMaterial?.isShadowPassMaterial ? 'shadow' : 'main'); } : hook;
      window.__hc.draw();
      l0.onBeforeRender = hook;
      return window.__hc.read(0, 0, window.__hc.width, window.__hc.height);
    };
    const all = (kind) => {
      const { slots, attr } = army.lists[kind];
      for (let k = 0; k < N; k++) slots[k] = k;
      attr.clearUpdateRanges();
      attr.needsUpdate = true;
      l0.geometry.instanceCount = N;
    };
    const differ = (a, b) => { let n = 0; for (let k = 0; k < a.length; k += 4) n += a[k] !== b[k] || a[k + 1] !== b[k + 1] || a[k + 2] !== b[k + 2] || a[k + 3] !== b[k + 3]; return n; };
    for (const f of [1650, 2760]) {
      window.trisolaris.renderFrame(f);
      const ref = grab(all), got = grab(), { main, shadow } = army.lists, n = [main.count, shadow.count];
      const without = (gone) => differ(ref, grab((kind) => { if (kind === gone) l0.geometry.instanceCount = 0; else all(kind); }));
      images.push({ f, N, n, diff: differ(ref, got), noMain: without('main'), noShadow: without('shadow') });
    }
    // 隨機鏡頭：不算圖，直接比對名單與 WGSL。視角 4°~100°、任意滾轉；陰影用場景的正交相機，中心在窗口附近
    let seed = 7;
    const rnd = (a, b) => { seed = (seed * 1664525 + 1013904223) >>> 0; return a + (b - a) * seed / 4294967296; };
    const sweep = { cams: 200, missing: 0, order: 0, empty: 0, extra: 0, vis: 0 };
    const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.2, 90000), sh = sun.shadow.camera.clone();
    cam.coordinateSystem = sh.coordinateSystem = renderer.coordinateSystem;
    for (let n = 0; n < sweep.cams; n++) {
      cam.fov = rnd(4, 100); cam.updateProjectionMatrix();
      cam.position.set(rnd(-3300, 3300), 10 ** rnd(-1.5, 2.3), rnd(-3300, 3300));
      cam.rotation.set(rnd(-1.5, 0.6), rnd(-Math.PI, Math.PI), n % 3 ? 0 : rnd(-1, 1), 'YXZ');
      cam.updateMatrixWorld();
      army.update(cam, 2, 0.001);
      const mid = grid.center(W.x + 24, W.y + 24).add(new V3(rnd(-120, 120), 0, rnd(-120, 120)));
      sh.position.copy(mid).addScaledVector(d.sunDir, 400); sh.lookAt(mid); sh.updateMatrixWorld();
      for (const [kind, c] of [['main', cam], ['shadow', sh]]) {
        army.fillList(army.lists[kind], c);
        const r = await inspect(army.lists[kind], c, kind);
        sweep.missing += r.missing; sweep.order += !r.order; sweep.empty += r.empty; sweep.vis += r.vis;
        if (kind === 'shadow' || army.U.uWinHi.value.w === 0) sweep.extra += r.n - r.vis;
      }
    }
    return { out, images, sweep, HI };
  });
  for (const { name, main: m, shadow: s, got, want } of res.out) {
    const ok = (l, hi) => l.missing === 0 && l.order && l.empty === 0 && l.n - l.vis <= hi + 60;
    check(ok(m, res.HI) && ok(s, 0) && got.join() === want.join(),
      `${name}：主畫面 ${m.n}（WGSL 可見 ${m.vis}、漏 ${m.missing}）、陰影 ${s.n}（可見 ${s.vis}、漏 ${s.missing}）；實際繪製 [${got}]，應為 [${want}]`);
  }
  const by = (k) => res.out.find((o) => o.name.startsWith(k));
  const a = by('幀 720'), b = by('陣中，陰影'), c = by('鏡頭在 30 m 高朝天、');
  check(a.main.n === 0 && a.shadow.n > 0 && b.main.n > 0 && b.shadow.n === 0 && c.main.n === 0 && c.shadow.n === 0,
    `涵蓋三種空名單：幀 720（${a.main.n}／${a.shadow.n}）、只有主畫面（${b.main.n}／${b.shadow.n}）、兩者皆空（${c.main.n}／${c.shadow.n}）`);
  for (const { f, N, n, diff, noMain, noShadow } of res.images)
    check(diff === 0 && noMain > 0 && noShadow > 0,
      `幀 ${f}：名單（${n.join('／')}）與全部 ${N} 格的畫面相異像素 ${diff}（= 0）；對照：清空主畫面名單差 ${noMain}、清空陰影名單差 ${noShadow}（都 > 0）`);
  const w = res.sweep;
  check(w.missing === 0 && w.order === 0 && w.empty === 0 && w.vis > 20000,
    `隨機 ${w.cams} 組鏡頭 × 2 份名單：可見 ${w.vis} 格、漏 ${w.missing}、順序錯 ${w.order}、空格 ${w.empty}；多送 ${w.extra} 格（不含 H 接手的）`);
  await ctx.close();
}

// ---------------------------------------------------------------- 錄影決定性
if (run('determinism')) {
  console.log('=== 錄影跨次載入、跨鎖死／熱啟動跳幀逐位元組相同：幀 230、540、720、2390、2760（review Finding 1、hc-cinematic Finding 6）===');
  // 230：開場空拍末段，城樓在 ~430 m 外；540：秦始皇近景；720：越肩看全陣，3.3 km 外的鼓樓在畫面內；
  // 2390：鎖死中（t ≈ 79.6，顯示陣列閃紅）；2760：熱啟動後在主幹內跟拍騎兵。
  // 兩次載入的算圖順序不同：第一次從 2760 開始、倒跳回鎖死再跳回開頭，第二次依序往後。同一幀的畫面不可依賴先前算過的幀
  // （電影模式的全陣、警報、騎兵、曝光、加法器都只由 t 決定）。例：騎兵若沿用自由視角的里程累計，依序算到 2760 時
  // 會多出首次啟動到鎖死之間跑過的距離
  const FRAMES = [230, 540, 720, 2390, 2760];
  const ORDER = { first: [2760, 2390, 230, 540, 720], second: [230, 540, 720, 2390, 2760] };
  // permute：載入後依 material.id 的相反順序重建 platform.glb／clock.glb 的材質（clone 取得新的 id），所有材質對的
  // id 先後都翻轉，等於最壞情況的非同步載入順序（自然載入約 1/6 的機率翻轉，見 review Finding 1；只靠重開頁面碰運氣
  // 的測試在修正前也常通過）。材質內容（貼圖、參數、節點）不變，畫面只可能因繪製順序而改變
  const grab = async (permute, order) => {
    const { ctx, page } = await recordPage(1920, 1080);
    const out = await page.evaluate(({ frames, order, permute }) => {
      const d = window.trisolaris.debug, gpu = window.__hc;
      const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
      const meshes = [];
      d.scene.traverse((o) => { if (o.isMesh && /^(Platform|Clock)/.test(o.name)) meshes.push(o); });
      if (permute) {
        const mats = [...new Set(meshes.map((o) => o.material))].sort((x, y) => y.id - x.id);
        const map = new Map(mats.map((m) => [m, m.clone()]));
        for (const o of meshes) o.material = map.get(o.material);
      }
      const ids = {};
      for (const o of meshes) if (/^(ClockRoofMesh|ClockWoodMesh|PlatformEarth|PlatformBrick)$/.test(o.name)) ids[o.name] = o.material.id;
      const px = new Uint8Array(sz.x * sz.y * 4);
      const byFrame = {};
      for (const f of order) {
        window.trisolaris.renderFrame(f);
        gpu.read(0, 0, sz.x, sz.y, px);   // 同一個 task 內讀回
        let s = '';
        for (let k = 0; k < px.length; k += 0x8000) s += String.fromCharCode.apply(null, px.subarray(k, k + 0x8000));
        byFrame[f] = btoa(s);
      }
      return { ids, shots: frames.map((f) => byFrame[f]), size: [sz.x, sz.y] };
    }, { frames: FRAMES, order, permute });
    await ctx.close();
    return { ...out, shots: out.shots.map((s) => Buffer.from(s, 'base64')) };
  };
  const a = await grab(false, ORDER.first), b = await grab(true, ORDER.second);
  const fmt = (ids) => Object.entries(ids).map(([k, v]) => `${k} ${v}`).join('、');
  console.log(`      material.id：第一次載入 {${fmt(a.ids)}}；第二次載入、反序重建材質 {${fmt(b.ids)}}`);
  FRAMES.forEach((f, k) => {
    const x = a.shots[k], y = b.shots[k];
    let n = 0, maxD = 0;
    for (let i = 0; i < x.length; i += 4) {
      const dm = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
      if (dm) { n++; maxD = Math.max(maxD, dm); }
    }
    const prev = (o) => (o.indexOf(f) ? `接在 ${o[o.indexOf(f) - 1]} 之後` : '載入後第一幀');
    check(n === 0, `幀 ${f}（${a.size.join('×')}）兩次載入（第一次${prev(ORDER.first)}；第二次${prev(ORDER.second)}、材質 id 反序）：相異像素 ${n}、最大差 ${maxD}/255`);
  });
}

// ---------------------------------------------------------------- 遠景人群 LOD
if (run('lod')) {
  console.log('=== 遠景人群：幾何（uLod = 0）與體積（uLod = 1）模式的亮度，100 m／h 12 m 與 400 m／h 30 m（review Finding 5）===');
  const { ctx, page } = await freePage(1280, 720);
  // 內存部件 (5, 5) 的中央（模組 300 格的第 150 格），四周 100 m 內都是士兵
  const T = [-3240 + 1650.5 * 1.2, 1.0, 3240 - 1650.5 * 1.2];
  const res = await page.evaluate(async ({ T }) => {
    const d = window.trisolaris.debug, gpu = window.__hc;
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    // 中央 240 × 160（CSS 像素）區域的平均 RGB
    const W = Math.round(240 * sz.x / 1280), H = Math.round(160 * sz.y / 720);
    const px = new Uint8Array(W * H * 4);
    const mean = () => {
      gpu.draw();
      gpu.read((sz.x - W) >> 1, (sz.y - H) >> 1, W, H, px);
      const m = [0, 0, 0];
      for (let k = 0; k < W * H; k++) for (let c = 0; c < 3; c++) m[c] += px[k * 4 + c];
      return m.map((v) => v / (W * H));
    };
    const face = d.army.U.uPal.value[4], face0 = face.clone();
    // fov 30°：中央區域上下 ±3.3°，俯角 3~10°（距離 70~210 m）全是人群，不含天空
    d.camera.fov = 30; d.camera.updateProjectionMatrix();
    const out = [];
    for (const [dist, hc] of [[100, 12], [400, 30]]) for (const phi of [0, 15, 45, 90, 135, 180]) {
      // phi：視線方位，0 = 朝北（看士兵正面）、90 = 朝西、180 = 朝南（看後腦）
      const a = phi * Math.PI / 180, dx = -Math.sin(a), dz = -Math.cos(a);
      d.camera.position.set(T[0] - dist * dx, hc, T[2] - dist * dz);
      d.camera.lookAt(T[0], T[1], T[2]);
      d.camera.updateMatrixWorld();
      const r = { phi, dist, hc };
      for (const lod of [0, 1]) {
        d.army.U.uLod.value = lod;
        await raf();
        const base = mean();
        face.setRGB(0, 0, 0); const f0 = mean();
        face.setRGB(1, 0, 0); const f1 = mean();
        face.copy(face0);
        r[lod ? 'vol' : 'geo'] = base;
                r[lod ? 'volFace' : 'geoFace'] = f1[0] - f0[0];
      }
      out.push(r);
    }
    d.army.U.uLod.value = -1;
    d.camera.fov = 70; d.camera.updateProjectionMatrix();
    return out;
  }, { T });
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  for (const r of res) {
    const dl = lum(r.vol) / lum(r.geo) - 1;
    const f = (c) => c.map((v) => v.toFixed(1)).join(',');
    const msg = (bound) => `${r.dist} m、h = ${r.hc} m、phi = ${String(r.phi).padStart(3)}°：geo [${f(r.geo)}] vs vol [${f(r.vol)}]，`
      + `亮度差 ${(100 * dl).toFixed(1)}%${bound}；臉部訊號 geo ${r.geoFace.toFixed(2)}、vol ${r.volFace.toFixed(2)}`;
    // 400 m 處士兵在畫面上只有 1~2 px，幾何模式本身已混疊、不是可靠的參考：只列出（review 修前 90°~180° 為 −37~−40%）
    if (r.dist === 100) check(Math.abs(dl) <= 0.15, msg('（≤ 15%）'));
    else console.log(`INFO  ${msg('')}`);
  }
  // 全陣停止後（自由視角 start 5、stop 15、t 30）旗子都已放下，體積模式的旗影應與待命時相同（review hc-look-light 第 4 項：
  // 修前停止後仍扣滿旗影，vol/geo 比待命低 20~25%）。以 vol / geo 在兩種狀態的比值比較
  const stop = await page.evaluate(async ({ T }) => {
    const d = window.trisolaris.debug, gpu = window.__hc;
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    const W = Math.round(240 * sz.x / 1280), H = Math.round(160 * sz.y / 720), px = new Uint8Array(W * H * 4);
    const lum = () => {
      gpu.draw();
      gpu.read((sz.x - W) >> 1, (sz.y - H) >> 1, W, H, px);
      let m = 0;
      for (let k = 0; k < W * H; k++) m += 0.2126 * px[k * 4] + 0.7152 * px[k * 4 + 1] + 0.0722 * px[k * 4 + 2];
      return m / (W * H);
    };
    d.camera.fov = 30; d.camera.updateProjectionMatrix();
    const out = [];
    for (const phi of [15, 45]) {
      const a = phi * Math.PI / 180;
      d.camera.position.set(T[0] + 100 * Math.sin(a), 12, T[2] + 100 * Math.cos(a));
      d.camera.lookAt(T[0], T[1], T[2]);
      d.camera.updateMatrixWorld();
      const r = { phi };
      for (const [name, st] of [['idle', { t: 30, start: 1e9, stop: 1e9 }], ['stopped', { t: 30, start: 5, stop: 15 }]]) {
        for (const lod of [0, 1]) {
          Object.assign(d.live, st);
          d.army.U.uLod.value = lod;
          await raf();
          r[name + lod] = lum();
        }
      }
      out.push(r);
    }
    d.army.U.uLod.value = -1;
    Object.assign(d.live, { start: 1e9, stop: 1e9 });
    d.camera.fov = 70; d.camera.updateProjectionMatrix();
    return out;
  }, { T });
  for (const r of stop) {
    const k = (r.stopped1 / r.stopped0) / (r.idle1 / r.idle0) - 1;
    check(Math.abs(k) < 0.05, `100 m、h = 12 m、phi = ${r.phi}°：停止後 vol/geo ${(r.stopped1 / r.stopped0).toFixed(3)} vs 待命 ${(r.idle1 / r.idle0).toFixed(3)}，差 ${(100 * k).toFixed(1)}%（|·| < 5%；修前 −20~−25%）`);
  }
  // 從北往南看後腦（phi = 180°）：幾何模式頭部的軟邊外環不可著膚色
  const back = res.find((r) => r.phi === 180 && r.dist === 100);
  check(back.geoFace <= 3, `phi = 180° 幾何模式的臉部訊號 ${back.geoFace.toFixed(2)}（看後腦，≤ 3；軟邊誤著膚色時 > 10）`);
  await ctx.close();
}

// ---------------------------------------------------------------- 遠景地形
if (run('horizon')) {
  console.log('=== 遠景地形：地面平面邊界的霧、遠平面、鏡頭不出地面平面（review Finding 6）===');
  const { ctx, page } = await freePage(640, 360);
  // 1. 遠景片段著色器還原的地形高度 h：地面平面邊緣（內圈 h = 0、往外 163 m 才到第二圈）應為 0。以 horizon 自己的
  //    著色器（只把輸出換成 h）從正上方正交投影算到浮點貼圖，取北緣中點與東北角各 100 m 見方（修前 70.6 m、141.3 m）
  const hz = await page.evaluate(async () => {
    const d = window.trisolaris.debug, T = d.THREE, R = d.renderer;
    let src = null;
    d.scene.traverse((o) => { if (o.name === 'Horizon') src = o; });
    const { priv } = await import('/src/scenes/human_computer/wgsl_util.js');
    const mat = new T.NodeMaterial();
    mat.vertexNode = src.material.vertexNode;
    mat.fragmentNode = T.TSL.vec4(priv(src.material.fragmentNode, 'hzH', 'float'), 0, 0, 1);
    mat.depthTest = mat.depthWrite = false;
    const mesh = new T.Mesh(src.geometry, mat);
    mesh.frustumCulled = false;
    const sc = new T.Scene().add(mesh);
    const N = 32, rt = window.__hc.target(N, N);
    const cam = new T.OrthographicCamera(-50, 50, 50, -50, 1, 10000);
    const prevRt = R.getRenderTarget(), prevC = R.getClearColor(new T.Color()), prevA = R.getClearAlpha();
    const at = async (x, z) => {
      cam.position.set(x, 3000, z);
      cam.up.set(0, 0, -1);
      cam.lookAt(x, 0, z);
      cam.updateMatrixWorld();
      R.setRenderTarget(rt);
      R.setClearColor(0, 0);
      R.render(sc, cam);
      const px = await window.__hc.readTarget(rt, 0, 0, N, N);
      let n = 0, maxAbs = 0;
      for (let k = 0; k < N * N; k++) if (px[k * 4 + 3] > 0.5) { n++; maxAbs = Math.max(maxAbs, Math.abs(px[k * 4])); }
      return { n, maxAbs };
    };
    const out = { mid: await at(0, -30050), corner: await at(30050, -30050) };
    R.setRenderTarget(prevRt); R.setClearColor(prevC, prevA);
    rt.dispose(); mat.dispose();
    return out;
  });
  for (const [k, name] of [['mid', '北緣中點'], ['corner', '東北角']])
    check(hz[k].n > 100 && hz[k].maxAbs < 0.5, `${name}外 100 m 見方（${hz[k].n} px）的地形高度 h 最大 ${hz[k].maxAbs.toFixed(2)} m（應為 0，< 0.5 m）`);
  // 2. 遠平面涵蓋整個地面平面：從一側邊緣看對角最遠 60·√2 km（修前 60 km，遠望對角時切出一道 22/255 的邊）
  const far = await page.evaluate(() => window.trisolaris.debug.camera.far);
  check(far >= 60000 * Math.SQRT2, `camera.far ${far} m（≥ 地面平面對角 ${(60000 * Math.SQRT2).toFixed(0)} m）`);
  // 3. 自由視角走不出地面平面：從東緣內 1 m 朝東奔跑 3 s
  const walk = await page.evaluate(() => {
    const d = window.trisolaris.debug, p = d.player;
    p.enable(d.camera);
    p.feet.set(29999, 0, 100);
    d.camera.lookAt(d.camera.position.x + 10, d.camera.position.y, d.camera.position.z);
    d.camera.quaternion.setFromAxisAngle(new d.THREE.Vector3(0, 1, 0), -Math.PI / 2);   // 朝東（+X）
    p.keys.clear(); p.keys.add('KeyW'); p.keys.add('ShiftLeft');
    let maxX = -Infinity;
    for (let k = 0; k < 50; k++) { p.update(0.06); maxX = Math.max(maxX, p.feet.x); }
    p.keys.clear();
    p.disable();
    return maxX;
  });
  check(walk <= 30000, `自由視角從東緣內 1 m 朝東奔跑 3 s，最遠 x = ${walk.toFixed(2)} m（≤ 30000，地面平面邊緣）`);
  await ctx.close();
}

// ---------------------------------------------------------------- 天空
if (run('sky')) {
  console.log('=== 天空：載入時的暫存資源要釋放（review Finding 9）===');
  const { ctx, page } = await recordPage(640, 360);
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug, info = d.renderer.info.memory;
    const { createSky } = await import('/src/scenes/human_computer/sky_hc.js');
    const t0 = info.textures;
    const sky = await createSky({ renderer: d.renderer, sunDir: new d.THREE.Vector3(-0.8, 0.37, 0.46).normalize(), sunColor: [1, 0.9, 0.78] });
    const dt = info.textures - t0;
    for (const t of [sky.hazeCube, sky.environment]) t.dispose();
    return { dt, keep: ['照片', 'hazeCube', 'environment'] };
  });
  check(r.dt === 3, `createSky 之後 GPU 上多出 ${r.dt} 個貼圖（應只剩 ${r.keep.join('、')} 3 個）`);
  await ctx.close();
}

// ---------------------------------------------------------------- 後製：停用 bloom
if (run('bloom')) {
  console.log('=== engine/post_gpu.js：bloom.enabled = false 時不可再疊加上一幀留下的 bloom（地表，固定資料幀 2500 巨日）===');
  // 幀 2500：巨日在畫面內
  const F = 2500, W = 1280, H = 720;
  // 讀回幀 F：bloomOn 決定先以 bloom 開啟算一次（緩衝留下巨日輝光）；最後一次算圖時 bloom 停用與否由 bloomFinal 決定
  const grab = async (warm, bloomFinal) => {
    const ctx = await newContext({ viewport: { width: W, height: H } });
    const page = await ctx.newPage();
    watch(page);
    await page.goto(groundUrl(URL0, W, H));
    await ready(page);
    await installFrames(page, { [F]: FILM.frames[F] });
    const s = await page.evaluate(({ F, warm, bloomFinal }) => {
      const d = window.trisolaris.debug, gpu = window.__hc;
      const { bloom } = d.ground;
      if (warm) { bloom.enabled = true; window.__ce.draw(F); }
      bloom.enabled = bloomFinal;
      window.__ce.draw(F);
      const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
      const px = new Uint8Array(sz.x * sz.y * 4);
      gpu.read(0, 0, sz.x, sz.y, px);
      let s = '';
      for (let k = 0; k < px.length; k += 0x8000) s += String.fromCharCode.apply(null, px.subarray(k, k + 0x8000));
      return btoa(s);
    }, { F, warm, bloomFinal });
    await ctx.close();
    return Buffer.from(s, 'base64');
  };
  const diff = (x, y) => {
    let n = 0, maxD = 0;
    for (let i = 0; i < x.length; i += 4) {
      const dm = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
      if (dm) { n++; maxD = Math.max(maxD, dm); }
    }
    return { n, maxD };
  };
  // 參考：新頁面從未開過 bloom（bloom 緩衝從未寫入）；受測：同一頁先開 bloom 算一次、再停用 bloom 重算
  const ref = await grab(false, false), on = await grab(false, true), off = await grab(true, false);
  const a = diff(on, ref), b = diff(off, ref);
  check(a.n > 10000, `前提：幀 ${F} 開 bloom 與無 bloom 的畫面不同（相異像素 ${a.n}、最大差 ${a.maxD}/255；> 10000 才測得出殘留）`);
  check(b.n === 0, `先開 bloom 算幀 ${F}、再停用 bloom 重算 vs 從未開過 bloom：相異像素 ${b.n}、最大差 ${b.maxD}/255（應為 0）`);
}

// ---------------------------------------------------------------- 旗色依原著
// 原著第十八章：主板士兵以白旗、黑旗表示 0、1；內存的士兵拿「多種顏色的旗幟」；顯示陣列有綠色大旗進度條、
// 閃動的紅色、各色標誌。內存用彩色旗；顯示陣列依使用者要求（hc-v8-assets）改為玄黑、舊帛、米白，只有警報是暗朱色；
// 其餘部件（含原著沒有的快取、插件、浮點協處理器）與騎兵只能黑白
if (run('bwflags')) {
  console.log('=== 旗色依原著：內存有彩色旗、顯示陣列只有警報是紅的，其餘部件與騎兵只能黑白（hc-flags-novel、hc-v8-assets）===');
  // 1. 靜態：army_wgsl.js 的 WGSL 在內存（colorFlags）與顯示陣列（displayLook）兩個函式以外，只把 uWhite、uBlack 指定給旗色
  //    L.c0、L.c1（遠景 DDA、近景、高細節層共用這套 WGSL，旗色全由這兩個欄位決定）；colorFlags 只在 Z_RAM 分支呼叫；
  //    騎兵小旗（_part 10）用黑旗色，不依總線上色
  const fs = await import('node:fs');
  const src = (f) => fs.readFileSync(new URL(`../src/scenes/human_computer/${f}`, import.meta.url), 'utf8');
  const armySrc = src('army_wgsl.js'), cavSrc = src('cavalry.js');
  const outside = armySrc.replace(/\nfn (colorFlags|displayLook)\([^)]*\) \{[\s\S]*?\n\}\n/g, '\n');
  const bad = [...outside.matchAll(/\bL\.c[01]\s*=\s*([^;]+);/g)].map((m) => m[1].trim()).filter((v) => !/^render\.u(White|Black)$/.test(v));
  const ctor = [...armySrc.matchAll(/\bLook\(vec2f\(0\.0\),\s*([\w.]+),\s*([\w.]+),/g)].filter((m) => m[1] !== 'render.uWhite' || m[2] !== 'render.uBlack');
  // 每個 colorFlags( 呼叫所在的分支 = 它之前最近的 `typ == Z_…`
  const cfCalls = [...outside.matchAll(/\bcolorFlags\(/g)].map((m) => [...outside.slice(0, m.index).matchAll(/typ == (Z_\w+)/g)].pop()?.[1] ?? '?');
  const cfOk = cfCalls.length > 0 && cfCalls.every((z) => z === 'Z_RAM');
  check(bad.length === 0 && ctor.length === 0, `army_wgsl.js 在 colorFlags、displayLook 以外指定給 L.c0／L.c1 的值只有 uWhite、uBlack`
    + `（其他：${[...new Set(bad)].join('、') || '無'}；Look 建構子例外 ${ctor.length}）`);
  check(cfOk, `多色旗 colorFlags 只用於內存（呼叫 ${cfCalls.length} 處，所在分支：${cfCalls.join('、') || '無'}）`);
  const cavFlag = cavSrc.match(/k == 10\) \{ cAlb = render\.(\w+)/)?.[1];
  check(cavFlag === 'uFlagBlack' && !/uBusCol/.test(cavSrc), `騎兵小旗（_part 10）的顏色 ${cavFlag ?? '找不到'}（應為 uFlagBlack，且不再有 uBusCol）`);

  const { ctx, page } = await freePage(960, 540);
  // 2. GPU 取樣（army.probe 跑與算圖相同的 cellLook）：各部件、各時段（顯示陣列的進度條、標誌、警報），舉起的旗
  //    （舉起程度 > 0.01）：內存、顯示陣列以外一律左手白旗、右手黑旗；內存要有彩色旗（非白非黑）；
  //    顯示陣列警報以外只有低飽和的玄黑、舊帛、米白（HSV S < 0.35，不可有綠），警報時要有紅旗
  const pr = await page.evaluate(async () => {
    const d = window.trisolaris.debug, U = d.army.U;
    const C = await import('/src/scenes/human_computer/components.js');
    const W = U.uWhite.value.toArray(), B = U.uBlack.value.toArray();
    const same = (c, ref) => c.every((v, k) => Math.abs(v - ref[k]) < 1e-4);
    const cellsOf = (key, n) => {
      const [, x0, y0, x1, y1] = C.REGIONS.find((r) => r[0] === key);
      const cells = [];
      for (let k = 0; cells.length < n && k < 20 * n; k++) {
        const i = x0 * 300 + 10 + ((k * 7919) % ((x1 - x0 + 1) * 300 - 20)), j = y0 * 300 + 10 + ((k * 104729) % ((y1 - y0 + 1) * 300 - 20));
        if (d.grid.occupied(i, j) && C.componentAt(i, j) === C.ID[key]) cells.push([i, j]);
      }
      return cells;
    };
    const keys = C.COMPONENTS.filter((c) => c && !['disk', 'spare'].includes(c.key)).map((c) => c.key);
    const COLOR_OK = new Set(['ram', 'display']);   // 原著寫了旗色的部件
    const times = [{ time: 57, start: 40 }, { time: 70, start: 40 }, { time: 100, start: 40 }, { time: 100.4, start: 40, alarm: 100 },
      { time: 101.1, start: 40, alarm: 100 }];
    const out = { n: 0, raised: 0, bad: [], white: 0, black: 0, colored: { ram: 0, display: 0 }, raisedIn: { ram: 0, display: 0 }, alarmRed: 0, alarmN: 0, tint: 0, hues: new Set() };
    for (const key of keys) for (const at of times) {
      for (const x of await d.army.probe(d.renderer, cellsOf(key, 120), at)) {
        out.n++;
        const big = x.kind === 1;
        for (const s of [0, 1]) {
          if (x.fl[s] <= 0.01) continue;
          out.raised++;
          const c = s ? x.c1 : x.c0;
          if (same(c, W)) out.white++;
          else if (same(c, B)) out.black++;
          if (COLOR_OK.has(key)) {
            out.raisedIn[key]++;
            if (!same(c, W) && !same(c, B)) out.colored[key]++;
            if (key === 'display') {
              if (at.alarm) { out.alarmN++; if (c[0] > 3 * c[1] && c[0] > 3 * c[2]) out.alarmRed++; }
              else {
                out.hues.add(c.map((v) => v.toFixed(2)).join());
                const mx = Math.max(...c), mn = Math.min(...c);
                if (!same(c, B) && (mx - mn > 0.35 * mx || c[1] > c[0])) out.tint++;   // 線性 RGB
              }
            }
            if (big && s !== 0) { out.badN = (out.badN ?? 0) + 1; out.bad.push(`${key} 大旗在右手`); }
            continue;
          }
          const ok = !big && same(c, s ? B : W);
          if (!ok && out.bad.length < 6) out.bad.push(`${key}@${at.time}${at.alarm ? '（警報）' : ''} ${s ? '右' : '左'} [${c.map((v) => v.toFixed(2))}]`);
          if (!ok) out.badN = (out.badN ?? 0) + 1;
        }
      }
    }
    out.hues = [...out.hues];
    return out;
  });
  check(pr.raised > 1000 && !pr.badN, `${pr.n} 人次、舉起的旗 ${pr.raised} 面：內存與顯示陣列以外左白右黑，不符者 ${pr.badN ?? 0}`
    + `${pr.bad.length ? '（例：' + pr.bad.join('；') + '）' : ''}`);
  check(pr.white > 100 && pr.black > 100, `白旗與黑旗都有用到（白 ${pr.white}、黑 ${pr.black}）`);
  check(pr.colored.ram > 0.3 * pr.raisedIn.ram && pr.raisedIn.ram > 100, `內存有彩色旗：舉起 ${pr.raisedIn.ram} 面，非白非黑 ${pr.colored.ram}（> 30%）`);
  check(pr.hues.length >= 2 && pr.tint === 0, `顯示陣列警報以外只有低飽和的旗：${pr.hues.length} 種（${pr.hues.join('；')}），帶色或偏綠的 ${pr.tint} 面（= 0）`);
  check(pr.alarmRed > 5 && pr.alarmRed < 0.6 * pr.alarmN, `顯示陣列警報：舉起 ${pr.alarmN} 面，其中紅旗 ${pr.alarmRed}（有紅字，但不到 60%：不是整片紅）`);

  // 3. 畫面：把旗以外會上色的東西（士兵各部位、戰袍、騎兵毛色與騎士）改成灰，比較「旗子舉起／放下」（騎兵：有／無騎兵）
  //    兩張圖，相異的像素即旗子、手臂、人馬與其影子；其中帶色（RGB 最大減最小 ≥ 32/255）的比例：黑白的部件與騎兵應接近 0，
  //    內存與顯示陣列（color: true）應明顯帶色（黑白旗實測全部 < 32；彩旗近景大多 > 100）。
  //    顯示陣列的標誌與進度條（hc-v8-assets）：不可有綠色主導（G − max(R, B) ≥ 4）的像素；v7 的磷光綠在 500 m 空拍是 13.2%。
  //    警報與內存：帶色 > 10%
  //    鏡頭涵蓋近景網格（30 m）、高細節層（眼高 1.7 m）與遠景 DDA（500 m 空拍）。黑白部件的鏡頭俯看（自由鏡頭 fov 70°）、不見地平線，
  //    騎兵鏡頭在唯讀記憶體旁（j ≈ 750，顯示陣列在 j < 600），畫面裡只有受測部件（遠處內存、顯示陣列的彩旗不入鏡）
  const views = [
    { name: '顯示陣列 標誌（45 m）', pos: [-500, 45, 3200], look: [-500, 0, 2950], T: 40, noGreen: true },
    { name: '顯示陣列 進度條（45 m）', pos: [-2400, 45, 3200], look: [-2400, 0, 2950], T: 16, noGreen: true },
    { name: '顯示陣列 警報（45 m）', pos: [-500, 45, 3200], look: [-500, 0, 2950], T: 40, alarm: 0.3, color: true },
    { name: '顯示陣列 空拍（500 m，遠景 DDA）', pos: [-300, 500, 3600], look: [-300, 0, 2700], T: 40, noGreen: true },
    { name: '內存（30 m）', pos: [-1626, 30, 1700], look: [-1626, 0, 1580], T: 40, color: true },
    { name: '內存 眼高（高細節層）', pos: [-1794, 1.7, 1600], look: [-1700, 1.2, 1600], T: 40, color: true },
    { name: '快取（30 m，俯角 45°）', pos: [-906, 30, 980], look: [-906, 0, 950], T: 40 },
    { name: '差分插件（30 m，俯角 45°）', pos: [-2706, 30, 2060], look: [-2706, 0, 2030], T: 40 },
    { name: '浮點協處理器（30 m，俯角 45°）', pos: [2334, 30, 1340], look: [2334, 0, 1310], T: 40 },
    { name: '總線騎兵（南北主幹，唯讀記憶體旁）', pos: [6, 20, 2330], look: [6, 0, 2320], T: 40, cav: true },
  ];
  const px = await page.evaluate(async (views) => {
    const d = window.trisolaris.debug, gpu = window.__hc, U = d.army.U;
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    const grey = (c) => c.setRGB(0.2, 0.2, 0.2);
    U.uPalette.value.forEach(grey); U.uTunics.value.forEach(grey);
    U.uPal.value.forEach((c, k) => { if (k < 6) grey(c); });   // 6、7 是遠景代理的白旗、黑旗
    // 後製的色散會在黑白旗的交界鑲上紅、藍邊（與旗色無關），測試時關掉
    d.lens.uniforms.uDispersion.value = 0;
    // 量旗面本身的顏色，與光線設計無關：黃昏的暖色太陽（≈ 3200 K）與沙塵把白旗照成橘色（帶色 46%），10° 的太陽讓舉旗的
    // 長影使「相異像素」加倍（帶色像素數不變、比例減半）。改用白光、灰色沙塵、原本 22° 的太陽（方位不變），門檻不變；
    // 側逆光與鼓樓燈火關掉
    d.sun.color.setRGB(1, 1, 1);
    {
      const s = d.sunDir, az = Math.atan2(s.x, -s.z), e = 22 * Math.PI / 180;
      s.set(Math.sin(az) * Math.cos(e), Math.sin(e), -Math.cos(az) * Math.cos(e));
      U.uSunW.value.copy(s); d.dust.uDustSunDir.value.copy(s);
    }
    d.dust.uDustCol.value.set(0.75, 0.75, 0.75);
    { const m = d.dust.uDustSun.value, a = (m.x + m.y + m.z) / 3; m.set(a, a, a); }
    Object.assign(d.look, { rim: false, drum: false });
    // 天光同理改成均勻的灰（hc-tv-board：塵天的環境光是橘褐色，白旗會帶色；門檻不變）
    {
      const T = d.THREE, sc = new T.Scene(), pm = new T.PMREMGenerator(d.renderer);
      sc.background = new T.Color(0.2, 0.2, 0.2);
      d.scene.environment = pm.fromScene(sc).texture;
      pm.dispose();
    }
    d.cavalry.U.uCoats.value.forEach(grey); d.cavalry.U.uCavPal.value.forEach(grey);
    const grab = async () => {
      await raf();
      gpu.draw();
      const a = new Uint8Array(sz.x * sz.y * 4);
      gpu.read(0, 0, sz.x, sz.y, a);
      return a;
    };
    const out = [];
    for (const v of views) {
      d.camera.position.set(...v.pos); d.camera.lookAt(...v.look); d.camera.updateMatrixWorld();
      const on = () => { d.live.start = d.live.t - v.T; d.live.stop = 1e9; d.army.alarm(v.alarm ? d.live.t - v.alarm : null); };
      on();
      if (v.cav) d.cavalry.group.visible = true;
      const a = await grab();
      if (v.cav) { d.cavalry.group.visible = false; on(); } else { d.live.start = 1e9; d.army.alarm(null); }
      const b = await grab();
      d.cavalry.group.visible = true; d.army.alarm(null);
      let n = 0, sat = 0;
      for (let k = 0; k < a.length; k += 4) {
        if (Math.max(Math.abs(a[k] - b[k]), Math.abs(a[k + 1] - b[k + 1]), Math.abs(a[k + 2] - b[k + 2])) <= 12) continue;
        n++;
        if (v.noGreen ? a[k + 1] - Math.max(a[k], a[k + 2]) >= 4 : Math.max(a[k], a[k + 1], a[k + 2]) - Math.min(a[k], a[k + 1], a[k + 2]) >= 32) sat++;
      }
      out.push({ name: v.name, n, sat, color: !!v.color, noGreen: !!v.noGreen });
    }
    return out;
  }, views);
  for (const r of px) {
    const pct = (100 * r.sat / Math.max(r.n, 1)).toFixed(2);
    if (r.color) check(r.n > 2000 && r.sat / r.n > 0.1, `${r.name}：舉旗前後相異 ${r.n} px，其中帶色 ${r.sat}（${pct}%，彩色旗應 > 10%）`);
    else if (r.noGreen) check(r.n > 2000 && r.sat / r.n < 0.005, `${r.name}：舉旗前後相異 ${r.n} px，其中綠色主導 ${r.sat}（${pct}%，應 < 0.5%）`);
    else check(r.n > 2000 && r.sat / r.n < 0.005, `${r.name}：舉旗前後相異 ${r.n} px，其中帶色 ${r.sat}（${pct}%，黑白旗應 < 0.5%）`);
  }
  await ctx.close();
}

// ---------------------------------------------------------------- 人物照片材質
if (run('figtex')) {
  console.log('=== 人物照片材質（figtex.js）：每層都有法線與粗糙度，近景士兵 H、城樓人物、騎兵的法線、粗糙度、亮度細節都有作用（hc-tex-figs）===');
  const { ctx, page } = await freePage(960, 540);
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug, gpu = window.__hc, T = d.figTex;
    if (!T?.isDataArrayTexture) return { err: 'debug.figTex 不存在或不是 DataArrayTexture（人物沒有照片材質）' };
    const { width: S, height: S2, depth: L, data } = T.image;
    // 1. 每層的法線（GB）與粗糙度（A）不是常數：標準差（/255）
    const layers = [];
    for (let l = 0; l < L; l++) {
      const m = [0, 0, 0, 0], q = [0, 0, 0, 0], N = S * S2, o = l * N * 4;
      for (let i = 0; i < N; i += 7) for (let c = 0; c < 4; c++) { const v = data[o + i * 4 + c]; m[c] += v; q[c] += v * v; }
      const n = Math.ceil(N / 7);
      layers.push(m.map((v, c) => Math.sqrt(Math.max(q[c] / n - (v / n) ** 2, 0))));
    }
    // 2. 畫面：把某些通道換成「無細節」（比值 1、法線朝外）後與原圖的平均絕對差（/255）
    const raf = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2()), W = sz.x, H = sz.y, px = new Uint8Array(W * H * 4);
    const grab = () => { gpu.draw(); gpu.read(0, 0, W, H, px); return px.slice(); };
    const orig = data.slice();
    const setFlat = (chs) => { data.set(orig); for (let i = 0; i < data.length; i += 4) for (const c of chs) data[i + c] = 128; T.needsUpdate = true; };
    const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) s += Math.abs(a[i + c] - b[i + c]); return s / (W * H * 3); };
    const Hh = 3240, Sp = 1.2, cx = (i) => -Hh + (i + 0.5) * Sp, cz = (j) => Hh - (j + 0.5) * Sp;
    const st = d.cavalry.state, k = 40, x = st[k * 6], z = st[k * 6 + 1], hx = st[k * 6 + 2], hz = st[k * 6 + 3];
    const views = {
      '近景士兵 H': [[cx(2792) + 0.6, 1.65, cz(30) + 0.6], [cx(2792) - 0.6, 1.2, cz(32)], 55],
      '秦始皇與隨從': [[0.0, 29.9, Hh + 16.6], [0, 29.4, Hh + 18.4], 40],
      '騎兵': [[x + hx * 2.5 - hz * 3.0, 1.7, z + hz * 2.5 + hx * 3.0], [x, 1.1, z], 40],
    };
    const out = {};
    for (const [name, [pos, look, fov]] of Object.entries(views)) {
      d.camera.position.set(...pos); d.camera.lookAt(...look); d.camera.fov = fov; d.camera.updateProjectionMatrix();
      await raf();
      setFlat([]); const ref = grab();
      const o = {};
      for (const [key, chs] of [['all', [0, 1, 2, 3]], ['normal', [1, 2]], ['rough', [3]], ['albedo', [0]]]) { setFlat(chs); o[key] = diff(ref, grab()); }
      setFlat([]);
      out[name] = o;
    }
    d.camera.fov = 70; d.camera.updateProjectionMatrix();
    return { layers, out, L, S };
  });
  if (r.err) check(false, r.err);
  else {
    check(r.L === 6 && r.S === 1024, `貼圖陣列 ${r.S}² × ${r.L} 層（應為 1024² × 6）`);
    r.layers.forEach((sd, l) => check(sd[1] > 2 && sd[2] > 2 && sd[3] > 2,
      `第 ${l} 層：法線 x/y 標準差 ${sd[1].toFixed(1)}/${sd[2].toFixed(1)}、粗糙度 ${sd[3].toFixed(1)}、亮度 ${sd[0].toFixed(1)}（/255；法線與粗糙度都要 > 2，不是常數）`));
    for (const [name, o] of Object.entries(r.out)) {
      const f = (v) => v.toFixed(3);
      check(o.normal > 0.05 && o.rough > 0.01 && o.albedo > 0.05,
        `${name}：細節換成平的後畫面平均差（/255）全部 ${f(o.all)}、法線 ${f(o.normal)}、粗糙度 ${f(o.rough)}、亮度 ${f(o.albedo)}（法線、亮度 > 0.05，粗糙度 > 0.01）`);
    }
  }
  await ctx.close();
}

// ---------------------------------------------------------------- 人物貼圖的 mipmap 與旗面
if (run('figflags')) {
  console.log('=== 人物貼圖陣列有完整 mip 鏈與各向異性過濾、最粗一層退回比值 1；放下的旗面不因貼圖出現雜訊般的密紋（hc-tex-figs）===');
  // 1. 遠處 mipmap 自然退回原色的前提：GPU 上的貼圖有 log2(1024) + 1 = 11 層、三線性過濾、各向異性 = min(4, 硬體上限)
  //    （至少 4 才不在掠射角糊掉；上限 4 是效能：16× 時近景窗口每次取樣最多展開 16 個 texel，review r4 第 1 項），
  //    最粗一層（1 × 1）每層的亮度比值、粗糙度比值 ≈ 128（比值 1）、法線 ≈ 平的
  // 2. 陣中近景（同 figtex 的「近景士兵 H」）畫面頂端 24% 只有天空、旗桿與放下的旗：照片材質 vs 細節換成平的，
  //    高頻能量（亮度的離散 Laplacian 絕對值平均）比值 ≤ 1.1。放下的旗面被壓成約 1/10 寬，若貼了凹凸，斜率放大成密紋（1.45）
  const { ctx, page } = await freePage(960, 540);
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug, gpu = window.__hc, T = d.figTex;
    if (!T?.isDataArrayTexture) return { err: 'debug.figTex 不存在（人物沒有照片材質）' };
    const raf = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    await raf();   // 確保貼圖已上傳
    const { backend } = d.renderer, { texture: tex } = backend.get(T), samplers = tex ? gpu.samplersOf(tex) : [];
    if (!samplers.length) return { err: '貼圖陣列或 sampler 尚未建立在 GPU 上' };
    const levels = tex.mipLevelCount, trilinear = samplers.every((s) => s.minFilter === 'linear' && s.magFilter === 'linear' && s.mipmapFilter === 'linear');
    const aniso = Math.min(...samplers.map((s) => s.maxAnisotropy ?? 1)), anisoMax = d.renderer.getMaxAnisotropy();
    // 最粗一層（1 × 1）逐層複製到緩衝讀回
    const buf = backend.device.createBuffer({ size: 256 * T.image.depth, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const enc = backend.device.createCommandEncoder();
    for (let l = 0; l < T.image.depth; l++)
      enc.copyTextureToBuffer({ texture: tex, mipLevel: levels - 1, origin: [0, 0, l] }, { buffer: buf, offset: 256 * l, bytesPerRow: 256 }, [1, 1, 1]);
    backend.device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const raw = new Uint8Array(buf.getMappedRange()), top = Array.from({ length: T.image.depth }, (_, l) => [...raw.slice(256 * l, 256 * l + 4)]);
    buf.destroy();
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2()), W = sz.x, H = sz.y, px = new Uint8Array(W * H * 4);
    const grab = () => { gpu.draw(); gpu.read(0, 0, W, H, px); return px.slice(); };
    const data = T.image.data, orig = data.slice();
    const flat = (on) => { data.set(orig); if (on) data.fill(128); T.needsUpdate = true; };
    const y0 = Math.round(H * 0.76);   // readPixels 第一列是底端：y0 以上為畫面頂端 24%
    const hf = (a) => {
      const L = (x, y) => { const o = (y * W + x) * 4; return 0.2126 * a[o] + 0.7152 * a[o + 1] + 0.0722 * a[o + 2]; };
      let s = 0, n = 0;
      for (let y = y0 + 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++, n++) s += Math.abs(4 * L(x, y) - L(x - 1, y) - L(x + 1, y) - L(x, y - 1) - L(x, y + 1));
      return s / n;
    };
    const Hh = 3240, Sp = 1.2, cx = (i) => -Hh + (i + 0.5) * Sp, cz = (j) => Hh - (j + 0.5) * Sp;
    d.camera.position.set(cx(2792) + 0.6, 1.65, cz(30) + 0.6); d.camera.lookAt(cx(2792) - 0.6, 1.2, cz(32));
    d.camera.fov = 55; d.camera.updateProjectionMatrix();
    await raf();
    flat(false); const eTex = hf(grab());
    flat(true); const ePlain = hf(grab());
    flat(false);
    d.camera.fov = 70; d.camera.updateProjectionMatrix();
    return { levels, trilinear, aniso, anisoMax, top, S: T.image.width, eTex, ePlain };
  });
  if (r.err) check(false, r.err);
  else {
    const want = Math.log2(r.S) + 1;
    check(r.levels === want && r.trilinear, `GPU 上的貼圖陣列 ${r.levels} 層 mip（應為 ${want}）、三線性過濾 ${r.trilinear}`);
    check(r.aniso === Math.min(4, r.anisoMax), `各向異性過濾 ${r.aniso}（硬體上限 ${r.anisoMax}；應 = min(4, 上限)）`);
    r.top.forEach((c, l) => check(Math.abs(c[0] - 128) <= 3 && Math.abs(c[3] - 128) <= 3 && Math.abs(c[1] - 128) <= 8 && Math.abs(c[2] - 128) <= 8,
      `第 ${l} 層最粗一層 mip RGBA ${c.join(',')}（亮度、粗糙度比值 128 ± 3；法線 128 ± 8）`));
    const ratio = r.eTex / r.ePlain;
    check(ratio <= 1.1, `近景畫面頂端（旗面）高頻能量：照片材質 ${r.eTex.toFixed(2)} / 細節換成平的 ${r.ePlain.toFixed(2)} = ${ratio.toFixed(3)}（≤ 1.1）`);
  }
  await ctx.close();
}

// ---------------------------------------------------------------- 近景網格與遠景 DDA 的交界
if (run('nearfar')) {
  console.log('=== 近景與遠景交界（22~45 m）的平均亮度：照片材質不可讓近景網格士兵變亮或變暗（hc-tex-figs）===');
  // 鏡頭在內存部件中央、高 8 m，看前方 22~45 m（近景窗口的遠端，接著就是遠景 DDA）的士兵，取畫面中央區域的平均亮度：
  //   1. 近景網格士兵：照片材質 vs 細節換成平的（比值 1、法線朝外）。遠景 DDA 代理不貼圖，兩者相同即交界不因貼圖跳色。
  //   2. 全陣啟動（旗子舉起）：近景網格 vs 關掉近景窗口、全由 DDA 畫。待命時不比：DDA 代理依設計不畫放下的旗（見 army.js）
  const { ctx, page } = await freePage(960, 540);
  const res = await page.evaluate(async () => {
    const d = window.trisolaris.debug, gpu = window.__hc, U = d.army.U, T = d.figTex;
    if (!T?.isDataArrayTexture) return { err: 'debug.figTex 不存在（人物沒有照片材質）' };
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    const W = Math.round(480 * sz.x / 960), H = Math.round(120 * sz.y / 540), px = new Uint8Array(W * H * 4);
    const mean = () => {
      gpu.draw();
      gpu.read((sz.x - W) >> 1, (sz.y - H) >> 1, W, H, px);
      const m = [0, 0, 0];
      for (let k = 0; k < W * H; k++) for (let c = 0; c < 3; c++) m[c] += px[k * 4 + c];
      return m.map((v) => v / (W * H));
    };
    const orig = T.image.data.slice();
    const flat = (on) => { T.image.data.set(orig); if (on) for (let i = 0; i < orig.length; i += 4) T.image.data.fill(128, i, i + 4); T.needsUpdate = true; };
    const x = -3240 + 1650.5 * 1.2, z = 3240 - 1650.5 * 1.2;
    d.camera.fov = 40; d.camera.updateProjectionMatrix();
    const out = [];
    for (const [phi, start] of [[0, 1e9], [30, 1e9], [0, -100], [30, -100]]) {
      const a = phi * Math.PI / 180;
      d.camera.position.set(x, 8, z);
      d.camera.lookAt(x - Math.sin(a) * 32, 0.8, z - Math.cos(a) * 32);
      d.live.start = start;
      await raf();
      const tex = mean();
      flat(true); const plain = mean(); flat(false);
      let far = null;
      if (start < 0) {
        const w = U.uWin.value.w;
        U.uWin.value.w = 0; d.army.near.visible = false;
        far = mean();
        U.uWin.value.w = w; d.army.near.visible = true;
      }
      out.push({ phi, active: start < 0, tex, plain, far });
    }
    d.live.start = 1e9;
    d.camera.fov = 70; d.camera.updateProjectionMatrix();
    return { out };
  });
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  if (res.err) check(false, res.err);
  else for (const r of res.out) {
    const tag = `phi = ${r.phi}°${r.active ? '、全陣啟動' : '、待命'}`;
    const d1 = lum(r.tex) / lum(r.plain) - 1;
    check(Math.abs(d1) <= 0.02, `${tag}：近景網格 照片材質 ${lum(r.tex).toFixed(1)} vs 無細節 ${lum(r.plain).toFixed(1)}，亮度差 ${(100 * d1).toFixed(2)}%（≤ 2%）`);
    if (r.far) {
      const d2 = lum(r.tex) / lum(r.far) - 1;
      check(Math.abs(d2) <= 0.06, `${tag}：近景網格（照片材質）${lum(r.tex).toFixed(1)} vs 全 DDA ${lum(r.far).toFixed(1)}，亮度差 ${(100 * d2).toFixed(1)}%（≤ 6%）`);
    }
  }
  await ctx.close();
}

// ---------------------------------------------------------------- 建築風化在圓柱上不混疊
if (run('wxgrime')) {
  console.log('=== 建築風化的牆腳髒污在平滑圓柱上不混疊成豎紋（weathering.js；review r4 第 3 項）===');
  // 髒污曾以「沿牆座標」s = dot(P.xz, 切線) 取樣：切線隨圓柱法線轉動，ds/d弧長 ≈ 到原點距離 / 半徑（主殿朱漆柱 3.3 km 外、
  // r 0.34 m 約 9,700 倍；鼓樓朱漆柱 9 m、r 0.225 m 約 40 倍），雜訊每像素跳一格。近拍柱腳，暫時把該材質換成只輸出
  // 髒污量 grime 本身（不經光照：漆面的法線貼圖與鏡面反射逐像素變化，比畫面亮度會混入它們），算到浮點貼圖（不經色調映射與 8 位元量化）；
  // 取柱面中央一塊，水平相鄰像素的 |Δgrime| 平均 / grime 平均：平滑的髒污 < 0.03，混疊時斑點雜訊每像素跳一格。
  // grime 設為 10（強度 1、髒污帶加高到 4~13 m）：取景內整片都在髒污帶裡，只剩 ±25% 的斑點起伏；雜訊的取樣座標與頻率不變
  const { ctx, page } = await freePage(960, 540);
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug, gpu = window.__hc, T = d.THREE;
    const raf = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const sz = d.renderer.getDrawingBufferSize(new T.Vector2()), W = sz.x, H = sz.y;
    const cw = Math.round(W * 0.06), ch = Math.round(H * 0.3);
    const rt = gpu.target(W, H);
    const lum = async () => {
      d.renderer.setRenderTarget(rt);
      d.renderer.render(d.scene, d.camera);
      d.renderer.setRenderTarget(null);
      const px = await gpu.readTarget(rt, (W - cw) >> 1, (H - ch) >> 1, cw, ch);
      const L = new Float32Array(cw * ch);
      for (let i = 0; i < L.length; i++) L[i] = px[4 * i];
      return L;
    };
    const { WEATHER, weathering } = await import('/src/scenes/human_computer/weathering.js');
    const { HcMaterial } = await import('/src/scenes/human_computer/materials_gpu.js');
    const { priv } = await import('/src/scenes/human_computer/wgsl_util.js');
    const meta = await fetch('scenes/human_computer/meta.json').then((r) => r.json());
    const mesh = (name) => { let m = null; d.scene.traverse((o) => { if (o.isMesh && o.name === name) m = o; }); return m; };
    // 柱腳的取景：由網格底部的頂點找出各根柱子（中心、半徑），從離世界原點最遠的一根（舊寫法放大最多）起逐一試 16 個方位，鏡頭在柱面外 1.3 m、柱腳上方 0.25 m，
    // 看柱腳上方 0.15 m；取景框中央與上下緣三條射線都先打到這根柱子（不被欄杆、梁、別的柱子擋住）才採用
    const blockers = [];
    d.scene.traverse((o) => { if (o.isMesh && !o.isInstancedMesh && o.geometry.boundsTree) blockers.push(o); });
    const rc = new T.Raycaster();
    const footView = (name) => {
      const m = mesh(name);
      m.updateWorldMatrix(true, false);
      const pos = m.geometry.attributes.position, v = new T.Vector3();
      let y0 = Infinity;
      for (let i = 0; i < pos.count; i++) y0 = Math.min(y0, v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld).y);
      const cols = [];   // 底部頂點依距離 0.8 m 內歸成一根柱子
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
        if (v.y > y0 + 0.05) continue;
        const g = cols.find((c) => Math.hypot(c[0][0] - v.x, c[0][1] - v.z) < 0.8);
        if (g) g.push([v.x, v.z]); else cols.push([[v.x, v.z]]);
      }
      cols.sort((a, b) => Math.hypot(...b[0]) - Math.hypot(...a[0]));
      for (const pts of cols) {
        const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cz = pts.reduce((s, p) => s + p[1], 0) / pts.length;
        const r = Math.max(...pts.map((p) => Math.hypot(p[0] - cx, p[1] - cz)));
        for (let k = 0; k < 16; k++) {
          const a = k * Math.PI / 8, dx = Math.cos(a), dz = Math.sin(a);
          const eye = new T.Vector3(cx + dx * (r + 1.3), y0 + 0.25, cz + dz * (r + 1.3));
          const ok = [0.15, 0.03, 0.27].every((h) => {
            const tgt = new T.Vector3(cx + dx * r * 0.5, y0 + h, cz + dz * r * 0.5);
            rc.set(eye, tgt.clone().sub(eye).normalize());
            return rc.intersectObjects(blockers, false)[0]?.object === m;
          });
          if (ok) return [name, eye.toArray(), [cx, y0 + 0.15, cz], 35];
        }
      }
      return [name, null];
    };
    const views = {
      '主殿朱漆柱（PlatformRed，3.3 km 外）': footView('PlatformRed'),
      '鼓樓朱漆柱（ClockColumnMesh）': footView('ClockColumnMesh'),
    };
    const res = {};
    for (const [name, [mname, p, look, fov]] of Object.entries(views)) {
      if (!p) { res[name] = { err: `${mname} 找不到不被遮擋的柱腳取景` }; continue; }
      d.camera.position.set(...p); d.camera.lookAt(...look); d.camera.fov = fov; d.camera.updateProjectionMatrix();
      await raf();
      // 同一份風化著色器，只留髒污（粗糙度增量 hcWxRough = 0.12·髒污 + 0.3·積塵，積塵設 0），輸出換成髒污量
      const m = mesh(mname), mat = m.material, w0 = WEATHER[mat.name];
      if (!w0 || !mat.hcColor) { res[name] = { err: `${mname} 沒有風化` }; continue; }
      const surf = new HcMaterial();
      surf.name = mat.name;
      WEATHER[mat.name] = { ...w0, macro: 0, streak: 0, dust: 0, bump: 0, grime: 10 };
      weathering(surf, mname.startsWith('Clock') ? meta.levels.clock : meta.levels.platform);
      WEATHER[mat.name] = w0;
      const dbg = new T.NodeMaterial();
      dbg.side = mat.side;
      dbg.fragmentNode = T.TSL.vec4(priv(surf.hcColor, 'hcWxRough', 'float').div(0.12), 0, 0, 1);
      m.material = dbg;
      const g = await lum();
      m.material = mat;
      let a = 0, h = 0, n = 0;
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw - 1; x++, n++) {
        const k = y * cw + x;
        a += Math.abs(g[k]); h += Math.abs(g[k + 1] - g[k]);
      }
      res[name] = { mean: a / n, hf: h / n };
    }
    rt.dispose();
    d.camera.fov = 70; d.camera.updateProjectionMatrix();
    return res;
  });
  for (const [name, o] of Object.entries(r)) {
    if (o.err) { check(false, `${name}：${o.err}`); continue; }
    const ratio = o.hf / Math.max(o.mean, 1e-6);
    // 髒污量 = 帶內強度 × (1 − |法線 y|)：鼓樓朱漆柱的頂點法線上下傾斜約 45°（另案），帶內只有 ~0.36
    check(o.mean > 0.2 && ratio < 0.03,
      `${name}：髒污量平均 ${o.mean.toFixed(3)}（需 > 0.2，取景在髒污帶內），水平相鄰 |Δgrime| / grime ${ratio.toFixed(4)}（需 < 0.03）`);
  }
  await ctx.close();
}

// ---------------------------------------------------------------- 遠景版築的時間穩定度
if (run('earthfar')) {
  console.log('=== 遠景（400~950 m）的夯土牆：鏡頭每幀上移 0.25 px，牆面像素的幀間變化（review hc-polish 第 6 項）===');
  // 版築的版縫、層線與每版明暗在遠處小於一個像素：沒有依像素足跡淡出時，鏡頭微動就整面閃爍。牆面像素 = 有無 PlatformEarth
  // 兩張畫面相異處（內縮 2 px）。變化 > 4/255 的像素：舊版（逐版明暗與鼓出不淡出、切向偏 1e-5）400 m 4.3%、650 m 5.7%、950 m 10.1%；
  // 夯層與版築的調變整個關掉時 1.4%、1.4%、4.3%（950 m 一像素約 1.15 m，剩下的是貼圖與版塊幾何本身），門檻依此取
  const { ctx, page } = await freePage(1280, 720);
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug, gpu = window.__hc;
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2()), W = sz.x, H = sz.y, px = new Uint8Array(W * H * 4);
    const grab = () => { gpu.draw(); gpu.read(0, 0, W, H, px); return px.slice(); };
    const earth = [];
    d.scene.traverse((o) => { if (o.isMesh && o.name === 'PlatformEarth') earth.push(o); });
    if (!earth.length) return { err: '場景裡沒有 PlatformEarth' };
    const fov = 50, Z = 3281 + 35;   // 第一層台南面牆（城樓局部 y = −35）的世界 z
    d.camera.fov = fov; d.camera.updateProjectionMatrix();
    // 門檻在午後光線（太陽 22°、方位 240°、強度 4、無沙塵、曝光 −0.2 EV、無對比曲線）下取得；黃昏的太陽（10°、215°）從正面打亮南面牆，同樣的
    // 次像素貼圖閃爍在 8 位元上放大（650 m：0.53% → 3.5%，關掉太陽 0%）。檢查在午後光線下做（量的是遠處淡出，與光線設計無關），
    // 黃昏光線的數值另列 INFO
    const lensU = d.lens.uniforms;
    const dusk = { pos: d.sun.position.clone(), color: d.sun.color.clone(), I: d.sun.intensity, sigma: d.dust.uDustSigma.value,
      exp: d.renderer.toneMappingExposure, con: lensU.uContrast.value };
    const setLight = (calib) => {
      if (calib) {
        d.sun.position.copy(d.sun.target.position).addScaledVector(new d.THREE.Vector3(-0.803, 0.3746, 0.4636).normalize(), 400);
        d.sun.color.setRGB(1, 0.9, 0.78); d.sun.intensity = 4; d.dust.uDustSigma.value = 0;
        d.renderer.toneMappingExposure = Math.pow(2, -0.2); lensU.uContrast.value = 1;
      } else {
        d.sun.position.copy(dusk.pos); d.sun.color.copy(dusk.color); d.sun.intensity = dusk.I; d.dust.uDustSigma.value = dusk.sigma;
        d.renderer.toneMappingExposure = dusk.exp; lensU.uContrast.value = dusk.con;
      }
    };
    const out = [];
    for (const calib of [true, false]) for (const D of [400, 650, 950]) {
      setLight(calib);
      const step = 0.25 * D * 2 * Math.tan(fov * Math.PI / 360) / H;   // 牆面上 0.25 px 的高度
      const at = (k) => { d.camera.position.set(0, 30 + k * step, Z + D); d.camera.lookAt(0, 14 + k * step, Z); d.camera.updateMatrixWorld(); };
      at(0);
      const a = grab();
      earth.forEach((o) => { o.visible = false; });
      const b = grab();
      earth.forEach((o) => { o.visible = true; });
      // 牆面內部：本身與 2 px 內的鄰點都是牆（輪廓、牆前的欄杆與人物邊緣隨鏡頭移動本來就會變）
      const wall = new Uint8Array(W * H), mask = [];
      for (let i = 0; i < W * H; i++) wall[i] = Math.abs(a[i * 4] - b[i * 4]) + Math.abs(a[i * 4 + 1] - b[i * 4 + 1]) + Math.abs(a[i * 4 + 2] - b[i * 4 + 2]) > 12;
      for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
        let all = 1;
        for (let dy = -2; dy <= 2 && all; dy++) for (let dx = -2; dx <= 2; dx++) if (!wall[(y + dy) * W + x + dx]) { all = 0; break; }
        if (all) mask.push(y * W + x);
      }
      const cmp = (p, q) => {
        let s = 0, n4 = 0;
        for (const i of mask) {
          let m = 0;
          for (let c = 0; c < 3; c++) { const v = Math.abs(p[i * 4 + c] - q[i * 4 + c]); s += v; m = Math.max(m, v); }
          if (m > 4) n4++;
        }
        return [s / (3 * mask.length), n4 / mask.length];
      };
      const still = cmp(a, grab());
      let prev = a, sm = 0, sf = 0;
      for (let k = 1; k <= 8; k++) { at(k); const f = grab(); const [m, fr] = cmp(prev, f); sm += m; sf += fr; prev = f; }
      out.push({ D, calib, n: mask.length, mean: sm / 8, frac: sf / 8, still });
    }
    setLight(false);
    d.camera.fov = 70; d.camera.updateProjectionMatrix();
    return { out };
  });
  if (r.err) check(false, r.err);
  else for (const o of r.out) {
    const lim = { 400: 0.025, 650: 0.025, 950: 0.06 }[o.D];
    if (!o.calib) {
      console.log(`INFO  黃昏光線 ${o.D} m：牆面 ${o.n} px，幀間平均差 ${o.mean.toFixed(2)}/255、變化 > 4/255 的像素 ${(100 * o.frac).toFixed(2)}%`);
      continue;
    }
    check(o.n > 300 && o.frac < lim,
      `午後光線 ${o.D} m：牆面 ${o.n} px，幀間平均差 ${o.mean.toFixed(2)}/255、變化 > 4/255 的像素 ${(100 * o.frac).toFixed(2)}%（需 < ${100 * lim}%；不動時 ${(100 * o.still[1]).toFixed(2)}%）`);
  }
  await ctx.close();
}

// ---------------------------------------------------------------- 遠景 DDA 的取樣混疊
if (run('moire')) {
  console.log('=== 遠景 DDA 的取樣混疊：650 m 空拍的同心圓紋、低空望地平線的彩色雜訊帶（hc-web-artifacts）===');
  // 兩個自由視角的固定機位（1920×1080、fov 55°，取自 v6 影片幀 2850、1850 的鏡頭）：
  //   1. 空拍（650 m 高、俯角 34°，全陣待命、旗子放下）：舊版體積模式的身體依「這一格內射線段中點的高度」取色，
  //      中點落在戰袍還是漆甲由格線的相位決定，在暗色方陣上拍出同心圓（週期 ~10 px）。量法：方陣內 320×192 的區域切成
  //      64×64 的塊，各自做 2D DFT（Hann 窗），取週期 6~16 px 頻帶內最強的單一頻率分量的振幅（灰階），各塊取中位數。
  //      同心圓是單一頻率的條紋：舊版色度 1.66、亮度 1.31，修後 0.12、0.54（亮度剩下的是地面的斑駁）。
  //      不用「最大 / 中位數」的比值：修後逐人隨機的戰袍色在體積模式取期望值，雜訊底變低，比值反而變大
  //   2. 地平線（騎兵主幹旁 8.3 m 高、近乎水平地看北方，全陣啟動 8.6 s）：舊版每條視線只取樣前幾面旗，3 km 外一個像素
  //      本該是數百面旗的平均，卻是隨機一兩面旗的顏色。量法：方陣北緣到前方 1.5 km 的地平線那幾列，相鄰像素的亮度差、
  //      色度差（|ΔCb| + |ΔCr|）平均（避開中央主幹的騎兵）。舊版亮度 5.7、色度 12.1，修後 0.8、1.5
  const { ctx, page } = await freePage(1920, 1080);
  const res = await page.evaluate(async () => {
    const d = window.trisolaris.debug, gpu = window.__hc, c = d.camera;
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const W = gpu.width, H = gpu.height;
    const grab = async (pos, dir, T) => {
      c.fov = 55; c.updateProjectionMatrix();
      c.position.set(...pos); c.lookAt(pos[0] + dir[0], pos[1] + dir[1], pos[2] + dir[2]); c.updateMatrixWorld();
      d.live.start = T == null ? 1e9 : d.live.t - T; d.live.stop = 1e9;
      await raf();
      gpu.draw();
      const a = new Uint8Array(W * H * 4);
      gpu.read(0, 0, W, H, a);
      // 上下翻成畫面座標；Y 亮度、Cb = B − Y、Cr = R − Y
      const Y = new Float32Array(W * H), Cb = new Float32Array(W * H), Cr = new Float32Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const k = 4 * ((H - 1 - y) * W + x), i = y * W + x;
        Y[i] = 0.2126 * a[k] + 0.7152 * a[k + 1] + 0.0722 * a[k + 2]; Cb[i] = a[k + 2] - Y[i]; Cr[i] = a[k] - Y[i];
      }
      return { Y, Cb, Cr };
    };
    // 64×64 塊的 2D DFT（列、行各做一次 1D），回傳週期 6~16 px 頻帶內最強分量的正弦振幅（灰階）
    const N = 64, cs = Float64Array.from({ length: N }, (_, k) => Math.cos(2 * Math.PI * k / N)),
      sn = Float64Array.from({ length: N }, (_, k) => Math.sin(2 * Math.PI * k / N));
    const hann = Float64Array.from({ length: N }, (_, k) => 0.5 - 0.5 * Math.cos(2 * Math.PI * k / (N - 1)));
    const hannSum = hann.reduce((a, v) => a + v, 0) ** 2;
    const peakAmp = (I, x0, y0) => {
      let mean = 0;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) mean += I[(y0 + y) * W + x0 + x];
      mean /= N * N;
      const re = new Float64Array(N * N), im = new Float64Array(N * N);
      for (let y = 0; y < N; y++) for (let u = 0; u < N; u++) {
        let sr = 0, si = 0;
        for (let x = 0; x < N; x++) { const v = (I[(y0 + y) * W + x0 + x] - mean) * hann[x] * hann[y], k = (u * x) % N; sr += v * cs[k]; si -= v * sn[k]; }
        re[y * N + u] = sr; im[y * N + u] = si;
      }
      let best = 0;
      for (let v = 0; v < N; v++) for (let u = 0; u < N; u++) {
        const fu = (u < N / 2 ? u : u - N) / N, fv = (v < N / 2 ? v : v - N) / N, f = Math.hypot(fu, fv);
        if (f < 1 / 16 || f > 1 / 6) continue;
        let sr = 0, si = 0;
        for (let y = 0; y < N; y++) { const k = (v * y) % N; sr += re[y * N + u] * cs[k] + im[y * N + u] * sn[k]; si += im[y * N + u] * cs[k] - re[y * N + u] * sn[k]; }
        best = Math.max(best, sr * sr + si * si);
      }
      return 2 * Math.sqrt(best) / hannSum;
    };
    const median = (a) => a.slice().sort((p, q) => p - q)[a.length >> 1];
    // 1. 空拍：堆棧下方的部件（畫面 x 1050~1370、y 700~892）
    const P1 = await grab([126.26, 620.49, 790.98], [-0.1147, -0.5639, -0.8179], null);
    const tiles = [];
    for (let y = 700; y + N <= 892; y += N) for (let x = 1050; x + N <= 1370; x += N) tiles.push([x, y]);
    const ring = { Y: median(tiles.map(([x, y]) => peakAmp(P1.Y, x, y))), Cr: median(tiles.map(([x, y]) => peakAmp(P1.Cr, x, y))) };
    // 2. 地平線：方陣北緣（z = −3240）旗面頂（3.6 m）到前方 1.5 km 地面的那幾列
    const P2 = await grab([-13, 8.3, 2820.94], [0.0348, -0.0124, -0.9993], 8.6);
    const row = (p) => Math.round((1 - new d.THREE.Vector3(...p).project(c).y) / 2 * H);
    const y0 = row([0, 3.6, -3240]) - 1, y1 = row([0, 0, c.position.z - 1500]);
    let sY = 0, sC = 0, n = 0;
    for (let y = y0; y <= y1; y++) for (let x = 1; x < W; x++) {
      if (x > 860 && x < 1100) continue;
      const k = y * W + x;
      sY += Math.abs(P2.Y[k] - P2.Y[k - 1]); sC += Math.abs(P2.Cb[k] - P2.Cb[k - 1]) + Math.abs(P2.Cr[k] - P2.Cr[k - 1]); n++;
    }
    // 3. 低機位（review hc-web-artifacts Finding 1）：鏡頭低於戰袍上緣 0.8 m 時，平視或俯 3° 的視錐裡仍有向上、水平的視線
    //    打到遠景（體積模式）的人群。torsoVolColor 曾只為向下的視線推導，向上時分母落到下限，算出 1e5 量級的反照率，
    //    經 bloom 整幅畫面變白（89%）。量法：整幅畫面亮度 ≥ 250 的像素比例；正常時是 0（遠景人群與天空都暗於 200）
    const lit = [];
    for (const [name, pos, dir] of [
      ['步兵區 y 0.6 m 平視', [0, 0.6, 2000], [0.25, 0.002, -0.968]],
      ['步兵區 y 0.6 m 俯 3°', [0, 0.6, 2000], [0.25, -0.05, -0.967]],
      ['文士區 y 0.6 m 平視', [0, 0.6, -2400], [0.25, 0.002, -0.968]],
      ['文士區 y 0.6 m 俯 3°', [0, 0.6, -2400], [0.25, -0.05, -0.967]],
    ]) {
      const P = await grab(pos, dir, null);
      let hi = 0;
      for (let i = 0; i < W * H; i++) if (P.Y[i] >= 250) hi++;
      lit.push({ name, pct: 100 * hi / (W * H) });
    }
    // 4. 純體積模式的旗面與過渡區（m < 0.999，flagPrim）的交界（review Finding 2）：同一畫面以 uLod 0.998 與 1.0 各算一次，
    //    中央區域的平均亮度應相同。運作中的部件隨時約四分之一的人在換旗（兩面都部分舉起）；舊版兩面旗的密度以
    //    step(0.02, 舉起程度) 計，另一面旗一離開 0.02 密度就翻倍，交界處 CACHE 亮 2.7%。375 m、俯角 ~36°、fov 40°，
    //    中央 360×240 像素都是方陣；全陣啟動 40 s
    const seam = [], T0 = d.live.t + 60;   // 兩次取樣共用的場景時鐘（40~40.3 s 亮度每秒變 ~7%，各隔幾個 animation frame 取樣的話，GPU 忙時差到 1%）
    for (const [name, x, z] of [['CACHE', -900, 900], ['ALU', -540, 540], ['RAM', -1260, 1260]]) {
      const Ys = [];
      for (const lod of [0.998, 1.0]) {
        d.army.U.uLod.value = lod;
        const pos = [x, 220, z + 305];
        c.fov = 40; c.updateProjectionMatrix();
        c.position.set(...pos); c.lookAt(x, 1, z); c.updateMatrixWorld();
        d.live.start = d.live.t - 40; d.live.stop = 1e9;
        await raf();   // 讓近景窗口、陰影跟上鏡頭；之後把時鐘固定在 T0（啟動後剛好 40 s）再算
        d.army.U.uTime.value = T0; d.army.U.uStart.value = T0 - 40; d.dust.uDustOff.value.set(2.5 * T0, T0);
        gpu.draw();
        const bw = 360, bh = 240, a = new Uint8Array(bw * bh * 4);
        gpu.read((W - bw) >> 1, (H - bh) >> 1, bw, bh, a);
        let s = 0;
        for (let k = 0; k < bw * bh; k++) s += 0.2126 * a[4 * k] + 0.7152 * a[4 * k + 1] + 0.0722 * a[4 * k + 2];
        Ys.push(s / (bw * bh));
      }
      seam.push({ name, y998: Ys[0], y1: Ys[1] });
    }
    d.army.U.uLod.value = -1;
    d.live.start = 1e9; c.fov = 70; c.updateProjectionMatrix();
    return { ring, tiles: tiles.length, hz: { y0, y1, Y: sY / n, C: sC / n }, lit, seam };
  });
  check(res.ring.Cr < 0.6 && res.ring.Y < 0.9, `650 m 空拍（待命）同心圓：${res.tiles} 塊、週期 6~16 px 最強分量的振幅 `
    + `色度 ${res.ring.Cr.toFixed(2)}（< 0.6）、亮度 ${res.ring.Y.toFixed(2)}（< 0.9）`);
  check(res.hz.Y < 2.5 && res.hz.C < 4, `地平線雜訊帶（第 ${res.hz.y0}~${res.hz.y1} 列）：相鄰像素亮度差 ${res.hz.Y.toFixed(2)}（< 2.5）、`
    + `色度差 ${res.hz.C.toFixed(2)}（< 4）`);
  for (const r of res.lit) check(r.pct < 0.5, `低機位不過曝（${r.name}）：亮度 ≥ 250 的像素 ${r.pct.toFixed(2)}%（< 0.5%）`);
  // 門檻 1%：大片均勻區域的亮度跳變約 1~2% 開始看得出來（Weber）；待命時（沒有換旗）兩者差 ~0.02%
  for (const r of res.seam) {
    const dY = 100 * (r.y1 / r.y998 - 1);
    check(Math.abs(dY) < 1, `${r.name} 啟動 40 s、375 m：uLod 0.998 → 1.0 平均亮度 ${r.y998.toFixed(2)} → ${r.y1.toFixed(2)}`
      + `（${dY >= 0 ? '+' : ''}${dY.toFixed(2)}%，|Δ| < 1%）`);
  }
  await ctx.close();
}

// ---------------------------------------------------------------- 電影感升級（光線、大氣、後製）
// 每個效果都以「開 vs 關」的畫面差異檢查（debug.look 的開關、debug.dust 的沙塵密度），不只檢查參數
if (run('look')) {
  const W = 640, H = 360;
  const FACE_MIN = 45;   // verdict 臉部平均亮度的下限（0~255）
  // 讀回目前畫面的亮度（Rec.709，0~255），列由上而下
  const lumaOf = (page) => page.evaluate(() => {
    const d = window.trisolaris.debug, gpu = window.__hc;
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    const px = gpu.last;   // render() 在算圖的 task 內留下的畫面
    const out = new Array(sz.x * sz.y);
    for (let y = 0; y < sz.y; y++) for (let x = 0; x < sz.x; x++) {
      const k = ((sz.y - 1 - y) * sz.x + x) * 4;
      out[y * sz.x + x] = 0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2];
    }
    return out;
  });
  const render = (page, f, set) => page.evaluate(([f, set]) => {
    const d = window.trisolaris.debug;
    Object.assign(d.look, set.look ?? {});
    if (set.sigma !== undefined) d.dust.uDustSigma.value = set.sigma;
    window.trisolaris.renderFrame(f);
    window.__hc.keep();
  }, [f, set]);
  // 世界座標點投影到畫面（像素，列由上而下）
  const project = (page, pts) => page.evaluate((pts) => {
    const d = window.trisolaris.debug, v = new d.THREE.Vector3();
    return pts.map((p) => { v.set(...p).project(d.camera); return [(v.x + 1) / 2 * 640, (1 - v.y) / 2 * 360, v.z]; });
  }, pts);
  const boxMean = (L, [x0, y0, x1, y1]) => {
    let s = 0, n = 0;
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(H, Math.ceil(y1)); y++)
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(W, Math.ceil(x1)); x++) { s += L[y * W + x]; n++; }
    return n ? s / n : NaN;
  };
  const DEF = { look: { rim: true, fill: true, drum: true, dof: true }, sigma: undefined };

  console.log('=== 黃昏斜光：太陽仰角 8~12°（長影）===');
  const { ctx, page } = await recordPage(W, H);
  const info = await page.evaluate(() => {
    const d = window.trisolaris.debug;
    d.look.base = { sigma: d.dust.uDustSigma.value };
    window.trisolaris.renderFrame(1000);
    const uses = (root, node) => { let hit = false; root.traverse((n) => { if (n === node) hit = true; }); return hit; };
    return { elev: Math.asin(d.sunDir.y) * 180 / Math.PI, sunY: d.sun.position.clone().sub(d.sun.target.position).normalize().y,
      thr: d.bloom.threshold * d.renderer.toneMappingExposure, disp: d.lens.uniforms.uDispersion.value,
      horizonShared: uses(d.scene.getObjectByName('Horizon').material.fragmentNode, d.dust.uDustSigma) };
  });
  const sigma0 = await page.evaluate(() => window.trisolaris.debug.dust.uDustSigma.value);
  DEF.sigma = sigma0;
  check(info.elev >= 8 && info.elev <= 12, `太陽仰角 ${info.elev.toFixed(1)}°（8~12°）`);
  check(Math.abs(Math.asin(info.sunY) * 180 / Math.PI - info.elev) < 0.1, `陰影光源（DirectionalLight）與天空、遠景用同一個太陽方向（光源仰角 ${(Math.asin(info.sunY) * 180 / Math.PI).toFixed(2)}°）`);

  console.log('=== 後製：bloom 只讓高光泛光、色散極輕 ===');
  // 門檻以曝光後的值計（bloom 在 tone mapping 前，輸出時才乘曝光）：Blender Glare threshold 1.5
  check(Math.abs(info.thr - 1.5) < 1e-6, `bloom 門檻（乘上曝光）${info.thr.toFixed(3)}（= 1.5）`);
  check(Math.abs(info.disp - 0.002) < 1e-9, `色散 uDispersion ${info.disp}（0.002 ≈ Blender dispersion 0.004；舊值 0.006 ≈ 0.012）`);

  console.log('=== 開場側逆光：幀 541（emperor）秦始皇的輪廓變亮；t ≥ 21 s 關閉 ===');
  // 秦始皇頭部 (0, 29.7, HALF + 18.4)：畫面框取頭到腰（高 1.4 m、寬 ±0.7 m）
  {
    const half = await page.evaluate(() => window.trisolaris.debug.army.U.uHalf.value);
    await render(page, 541, { ...DEF, look: { ...DEF.look, rim: true } });
    const on = await lumaOf(page);
    const pts = await project(page, [[-0.7, 30.3, half + 18.4], [0.7, 30.3, half + 18.4], [-0.7, 28.6, half + 18.4], [0.7, 28.6, half + 18.4]]);
    await render(page, 541, { ...DEF, look: { ...DEF.look, rim: false } });
    const off = await lumaOf(page);
    const bx = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    let lit = 0;
    for (let y = Math.max(0, Math.floor(bx[1])); y < Math.min(H, bx[3]); y++)
      for (let x = Math.max(0, Math.floor(bx[0])); x < Math.min(W, bx[2]); x++) if (on[y * W + x] - off[y * W + x] > 20) lit++;
    const mOn = boxMean(on, bx), mOff = boxMean(off, bx);
    check(mOn > mOff * 1.05 && lit > 150, `秦始皇（畫面框 ${bx.map((v) => v.toFixed(0)).join(',')}）側逆光開／關：平均亮度 ${mOff.toFixed(1)} → ${mOn.toFixed(1)}（> +5%），變亮 > 20/255 的像素 ${lit}（> 150）`);
    await render(page, 700, DEF);
    const rimI = await page.evaluate(() => window.trisolaris.debug.rim.intensity);
    check(rimI === 0, `t = 23.3 s（his-view）側逆光強度 ${rimI}（開場三鏡之後為 0）`);
  }

  console.log('=== verdict 補光：幀 2551 秦始皇的臉不死黑，補光弱於側逆光、只在 verdict ===');
  {
    const half = await page.evaluate(() => window.trisolaris.debug.army.U.uHalf.value);
    // 臉的下半部（冕旒之下、衣領之上）：以頭部中心 (0, 29.6) 為準
    const face = async (look) => {
      await render(page, 2551, { ...DEF, look: { ...DEF.look, ...look } });
      const p = await project(page, [[0.1, 29.68, half + 18.3], [-0.1, 29.54, half + 18.3]]), x = p.map((v) => v[0]), y = p.map((v) => v[1]);
      return { m: boxMean(await lumaOf(page), [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)]), x, y,
        ...(await page.evaluate(() => { const d = window.trisolaris.debug; const e = (l) => l.intensity / l.position.distanceToSquared(d.rim.target.position); return { rim: e(d.rim), fill: e(d.fill) }; })) };
    };
    const on = await face({}), off = await face({ fill: false }), none = await face({ fill: false, rim: false });
    check(on.m > FACE_MIN && on.m > 1.2 * off.m, `臉部（畫面 x ${on.x.map((v) => v.toFixed(0))}、y ${on.y.map((v) => v.toFixed(0))}）平均亮度：無燈 ${none.m.toFixed(1)}、只有側逆光 ${off.m.toFixed(1)}、加補光 ${on.m.toFixed(1)}（> ${FACE_MIN} 且 > 1.2 倍）`);
    check(on.rim > 0 && on.fill > 0 && on.fill < 0.5 * on.rim, `照度：側逆光 ${on.rim.toFixed(2)}、補光 ${on.fill.toFixed(2)}（極弱：< 一半）`);
    const other = [];
    for (const f of [541, 2450, 2701]) { await render(page, f, DEF); other.push(await page.evaluate(() => window.trisolaris.debug.fill.intensity)); }
    check(other.every((v) => v === 0), `幀 541、2450、2701 補光強度 ${other.join('、')}（都為 0）`);
  }

  console.log('=== cavalry 地面震動的時刻對得上騎兵掠過（shots.js quake.at）===');
  {
    // 獨立於 shots.js 的推算：用 cavalry.compute（畫面用的那一份狀態）量每名奔馳騎兵離鏡頭最近的時刻
    const start = arrayAt(88).start;
    const r = await page.evaluate((start) => {
      const d = window.trisolaris.debug, s = d.shots.SHOTS.find((x) => x.name === 'cavalry'), c = d.camera.clone(), best = new Map();
      for (let t = s.t0; t < s.t1; t += 1 / 30) {
        d.shots.place(c, t);
        const st = d.cavalry.compute(t, start, 1e9);
        for (let k = 0; k < d.cavalry.count; k++) {
          const r = Math.hypot(st[k * 6] - c.position.x, st[k * 6 + 1] - c.position.z);
          if (r < 4 && st[k * 6 + 5] > 0.2 && !(best.get(k)?.r <= r)) best.set(k, { r, t });
        }
      }
      return { at: s.quake.at, pass: [...best.values()].filter((p) => p.t < s.t1 - 0.05).sort((a, b) => a.t - b.t) };
    }, start);
    check(r.pass.length === r.at.length && r.pass.every((p, k) => Math.abs(p.t - r.at[k]) < 0.1) && r.pass.every((p) => p.r > 2),
      `騎兵 4 m 內掠過的時刻 ${r.pass.map((p) => `${p.t.toFixed(2)}（${p.r.toFixed(1)} m）`).join('、')}；quake.at ${r.at.map((t) => t.toFixed(2)).join('、')}（差 < 0.1 s，且不穿過鏡頭）`);
  }

  console.log('=== 鼓樓燈火：幀 3001（fire）鼓樓四周變亮、燈火是畫面最亮處之一 ===');
  {
    await render(page, 3001, DEF);
    const on = await lumaOf(page);
    const pts = await project(page, [[6.6 - 12, 0, -6.6 - 12], [6.6 + 12, 0, -6.6 + 12], [6.6 - 12, 0, -6.6 + 12], [6.6 + 12, 0, -6.6 - 12], [6.6, 12, -6.6]]);
    await render(page, 3001, { ...DEF, look: { ...DEF.look, drum: false } });
    const off = await lumaOf(page);
    const bx = [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
    let hot = 0;
    for (let y = Math.max(0, Math.floor(bx[1])); y < Math.min(H, bx[3]); y++)
      for (let x = Math.max(0, Math.floor(bx[0])); x < Math.min(W, bx[2]); x++) if (on[y * W + x] > 200 && on[y * W + x] - off[y * W + x] > 40) hot++;
    const mOn = boxMean(on, bx), mOff = boxMean(off, bx);
    check(mOn > mOff * 1.1 && hot > 40, `鼓樓（畫面框 ${bx.map((v) => v.toFixed(0)).join(',')}）燈火開／關：平均亮度 ${mOff.toFixed(1)} → ${mOn.toFixed(1)}（> +10%），亮度 > 200 且由燈火造成的像素 ${hot}（> 40）`);
  }

  console.log('=== 沙塵：霧量隨距離單調增加；遠景 DDA、horizon.js 與天空都吃到同一個霧 ===');
  check(info.horizonShared, 'horizon.js 的沙塵 uniform 與方陣材質共用同一個物件（同一個霧）');
  {
    // 幀 2761 的場景、固定機位（v7 cavalry 鏡同一時刻的 4.6 m 高、50°）：沿主幹望向地平線。v8 的 cavalry 鏡貼地 1 m，
    // 畫面下半幾乎全是 50 m 內的地面，量不到遠處的霧量，所以不跟著分鏡走。由畫面底部到地平線分 8 帶，比較沙塵開／關的平均亮度差（近處的帶應近乎不變、
    // 遠處的帶差得多，且逐帶不減；容許 1.5/255 的起伏：帶內有騎兵、長影）
    await page.evaluate(() => {
      const sh = window.trisolaris.debug.shots;
      sh.__place = sh.place;
      sh.place = (c) => { c.position.set(0, 4.575, 315); c.fov = 50; c.updateProjectionMatrix(); c.lookAt(0, 2, 395); };
    });
    await render(page, 2761, DEF);
    const on = await lumaOf(page);
    const hz = await page.evaluate(() => {
      const d = window.trisolaris.debug, c = d.camera, f = new d.THREE.Vector3();
      c.getWorldDirection(f); f.y = 0; f.normalize();
      const v = c.position.clone().addScaledVector(f, 40000).setY(0).project(c);
      return (1 - v.y) / 2 * 360;
    });
    await render(page, 2761, { ...DEF, sigma: 0 });
    const off = await lumaOf(page);
    await page.evaluate(() => { const sh = window.trisolaris.debug.shots; sh.place = sh.__place; });
    const y0 = H - 1, y1 = Math.floor(hz) - 2, nb = 8, bands = [];
    for (let b = 0; b < nb; b++) {
      const ya = y0 - (y0 - y1) * (b / nb) ** 0.5, yb = y0 - (y0 - y1) * ((b + 1) / nb) ** 0.5;   // 開根號：遠處（靠地平線）的帶較窄
      let s = 0, n = 0;
      for (let y = Math.ceil(yb); y <= Math.floor(ya); y++) for (let x = 0; x < W; x++) { s += Math.abs(on[y * W + x] - off[y * W + x]); n++; }
      bands.push(n ? s / n : 0);
    }
    const mono = bands.every((v, k) => k === 0 || v >= bands[k - 1] - 1.5);
    check(mono && bands[nb - 1] > 8 && bands[nb - 1] > 3 * bands[0], `幀 2761 由近到遠 8 帶的霧量（沙塵開／關的平均亮度差，地平線在第 ${hz.toFixed(0)} 列）：`
      + `${bands.map((v) => v.toFixed(1)).join(' → ')}（逐帶不減、最遠 > 8 且 > 3 倍最近）`);
    // 天空：地平線上方 4 列（沙塵層）與天頂附近（層外）
    const skyBand = (L, ya, yb) => { let s = 0; for (let y = ya; y < yb; y++) for (let x = 0; x < W; x++) s += L[y * W + x]; return s / ((yb - ya) * W); };
    const dH = Math.abs(skyBand(on, Math.floor(hz) - 6, Math.floor(hz) - 2) - skyBand(off, Math.floor(hz) - 6, Math.floor(hz) - 2));
    check(dH > 3, `天空貼地平線處受沙塵影響（開／關差 ${dH.toFixed(1)}/255 > 3）`);
    // 遠景 DDA：幀 3511（finale，高空俯看全陣）中央 1/3 幾乎全是遠景 DDA
    await render(page, 3511, DEF);
    const fOn = await lumaOf(page);
    await render(page, 3511, { ...DEF, sigma: 0 });
    const fOff = await lumaOf(page);
    const dd = Math.abs(boxMean(fOn, [0, H * 0.5, W, H * 0.75]) - boxMean(fOff, [0, H * 0.5, W, H * 0.75]));
    check(dd > 1, `遠景 DDA（幀 3511 畫面下半中段）受沙塵影響（開／關平均亮度差 ${dd.toFixed(2)}/255 > 1）`);
    await render(page, 1, DEF);
  }

  console.log('=== 錄影景深：只在錄影的高台三鏡（emperor、his-view、verdict）開啟，對焦於秦始皇 ===');
  {
    await render(page, 541, { ...DEF, look: { ...DEF.look, dof: true } });
    const en = await page.evaluate(() => window.trisolaris.debug.dof.enabled);
    const on = await lumaOf(page);
    await render(page, 541, { ...DEF, look: { ...DEF.look, dof: false } });
    const off = await lumaOf(page);
    let n = 0;
    for (let i = 0; i < on.length; i++) if (Math.abs(on[i] - off[i]) > 4) n++;
    check(en && n > 3000, `幀 541（emperor）景深開啟（enabled ${en}），開／關相差 > 4/255 的像素 ${n}（> 3000）`);
    for (const [f, want] of [[700, true], [2551, true], [400, false], [900, false], [2450, false], [2701, false]]) {
      await render(page, f, DEF);
      const r = await page.evaluate(() => {
        const d = window.trisolaris.debug, h = d.army.U.uHalf.value;
        const z = -new d.THREE.Vector3(0, 29.7, h + 18.4).applyMatrix4(d.camera.matrixWorldInverse).z;
        return { en: d.dof.enabled, focus: d.dof.uniforms.uFocus.value, z };
      });
      check(r.en === want && (!want || Math.abs(r.focus - r.z) < 0.01), `幀 ${f} 景深${want ? `開啟，對焦 ${r.focus.toFixed(2)} m = 秦始皇頭部的深度 ${r.z.toFixed(2)} m` : '關閉'}`);
    }
  }

  console.log('=== 沙塵與不經材質的發光體：鼓樓燈火光暈的衰減讀 uniform 的現值（review hc-look-light 第 5 項）===');
  {
    // 幀 3511（finale 高空）：光暈顏色 = 基準 × exp(−τ)；關掉沙塵時應恰好少掉這個衰減（修前 dustT 讀常數，開關無效）
    const g = await page.evaluate((sigma) => {
      const d = window.trisolaris.debug, out = {};
      for (const sg of [sigma, 0]) { d.dust.uDustSigma.value = sg; window.trisolaris.renderFrame(3511); out[sg ? 'on' : 'off'] = d.glows[0].sp.material.color.r; }
      d.dust.uDustSigma.value = sigma;
      const ro = d.camera.position, p = d.glows[0].sp.position, H = d.dust.uDustH.value;
      const L = ro.distanceTo(p), y0 = Math.max(ro.y, 0), y1 = Math.max(p.y, 0), dy = (y1 - y0) / H, e0 = Math.exp(-y0 / H);
      out.tau = sigma * L * (Math.abs(dy) < 1e-3 ? e0 : (e0 - Math.exp(-y1 / H)) / dy);
      return out;
    }, sigma0);
    const ratio = g.off / g.on;
    check(g.tau > 0.01 && Math.abs(ratio / Math.exp(g.tau) - 1) < 1e-3,
      `幀 3511 光暈顏色 沙塵開 ${g.on.toFixed(3)}／關 ${g.off.toFixed(3)}：比值 ${ratio.toFixed(4)}（應為 exp(τ) = ${Math.exp(g.tau).toFixed(4)}）`);
    const skySrc = (await import('node:fs')).readFileSync(new URL('../src/scenes/human_computer/sky_hc.js', import.meta.url), 'utf8');
    const haze = skySrc.match(/const HAZE_CUBE = \/\* wgsl \*\/ `([\s\S]*?)`;/);
    check(haze && !/skyDust|dustApply/.test(haze[1].replace(/\/\/.*$/gm, '')),
      '空氣透視 haze cube（sky_hc.js HAZE_CUBE）不烘焙沙塵：材質先混向它、再以即時 uniform 加沙塵（烘進去會重複一次，且關掉沙塵時仍殘留）');
  }

  console.log('=== 體積模式的旗影跟著啟動波：幀 1561 → 1562（heart，t = 52.0 → 52.03 啟動）遠方未舉旗的軍陣不可單幀變暗（review 第 4 項）===');
  {
    const band = [];
    for (const f of [1560, 1561, 1562, 1563]) { await render(page, f, DEF); band.push(boxMean(await lumaOf(page), [0, 40, W, 120])); }
    const rel = band.slice(1).map((v, k) => v / band[k] - 1);
    check(Math.abs(rel[1]) < 0.02, `畫面頂端第 40~120 列平均亮度 ${band.map((v) => v.toFixed(2)).join(' → ')}：`
      + `1561 → 1562 ${(100 * rel[1]).toFixed(1)}%（|·| < 2%；相鄰幀 ${(100 * rel[0]).toFixed(1)}%、${(100 * rel[2]).toFixed(1)}%；修前整片 −6.6%）`);
    await render(page, 1, DEF);
  }
  await ctx.close();
  {
    const fp = await freePage(W, H);
    const dofFree = await fp.page.evaluate(() => window.trisolaris.debug.dof);
    check(dofFree === null, '互動模式（非錄影）沒有景深 pass（每幀 33 ms 預算）');
    // 側逆光只屬於電影開場：自由視角的時鐘走過 21 s 不可突然熄滅（review 第 6 項：修前 t = 10 時 70、t = 22 時 0）
    const rimFree = await fp.page.evaluate(async () => {
      const d = window.trisolaris.debug, raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const out = [];
      for (const t of [10, 22, 85]) { d.live.t = t; await raf(); out.push({ t: d.live.t, rim: d.rim.intensity, haze: d.rimHaze.visible, fill: d.fill.intensity }); }
      return out;
    });
    check(rimFree[2].t >= 85 && rimFree[2].t < 88 && rimFree.every((r) => r.rim === 0 && r.fill === 0 && !r.haze),
      `自由視角 ${rimFree.map((r) => `t = ${r.t.toFixed(1)} s 側逆光 ${r.rim}、補光 ${r.fill}、光暈 ${r.haze ? '開' : '關'}`).join('；')}（含 verdict 時段，都應關閉）`);
    await fp.ctx.close();
  }

  console.log('=== 運動模糊：子幀累積（&mb=4）逐幀決定性，且畫面與不模糊不同 ===');
  {
    const grabFrame = async (url, seq) => {
      const c = await newContext({ viewport: { width: W, height: H } });
      const p = await c.newPage();
      watch(p);
      await p.goto(url);
      await ready(p);
      const out = [];
      for (const f of seq) { await p.evaluate((f) => { window.trisolaris.renderFrame(f); window.__hc.keep(); }, f); out.push(await lumaOf(p)); }
      await c.close();
      return out;
    };
    const F = 2761;
    const mb = await grabFrame(`${URL0}?scene=human_computer&record&w=${W}&h=${H}&mb=4`, [F, 3001, F]);
    const one = await grabFrame(`${URL0}?scene=human_computer&record&w=${W}&h=${H}&mb=1`, [F]);
    let same = 0, diff = 0;
    for (let i = 0; i < mb[0].length; i++) { if (mb[0][i] === mb[2][i]) same++; if (Math.abs(mb[0][i] - one[0][i]) > 4) diff++; }
    check(same === mb[0].length, `同一頁幀 ${F} 重算（中間算過幀 3001）：相同像素 ${same}/${mb[0].length}（應全部相同）`);
    check(diff > 500, `幀 ${F} 運動模糊 vs 不模糊：相差 > 4/255 的像素 ${diff}（> 500：奔馳的騎兵與鏡頭運動被抹開）`);
  }
  console.log('=== 運動模糊的快門窗不跨剪輯點、後製用幀時間本身的狀態（review hc-look-light 第 1、2 項）===');
  {
    const c = await newContext({ viewport: { width: W, height: H } });
    const p = await c.newPage();
    watch(p);
    await p.goto(`${URL0}?scene=human_computer&record&w=${W}&h=${H}&mb=4`);
    await ready(p);
    // 每一幀所有子幀的鏡頭時間（攔截 shots.place）都要落在這一幀所屬的鏡頭內、且 ≥ 0：第 1 幀與每個剪輯點的首幀
    const cut = await p.evaluate(() => {
      const d = window.trisolaris.debug, S = d.shots, place = S.place, log = [];
      S.place = (cam, t) => { log.push(t); return place(cam, t); };
      const bad = [];
      const frames = [1, ...S.SHOTS.slice(1).map((s) => Math.round(s.t0 * 30) + 1)];
      for (const f of frames) {
        log.length = 0;
        window.trisolaris.renderFrame(f);
        const own = S.shotAt((f - 1) / 30);
        for (const t of log) if (t < 0 || S.shotAt(t) !== own) bad.push(`幀 ${f}（${own.name}）子幀 t = ${t.toFixed(4)}（${S.shotAt(t).name}）`);
      }
      S.place = place;
      return { n: frames.length, bad };
    });
    check(cut.bad.length === 0, `第 1 幀與 ${cut.n - 1} 個剪輯點首幀：子幀都在同一鏡頭內且 t ≥ 0`
      + (cut.bad.length ? `；違反 ${cut.bad.length} 處，如 ${cut.bad.slice(0, 3).join('、')}` : ''));
    // 剪輯點首幀 451（tower → emperor）的畫面：應與不模糊的 451 相近，而不是混進前一個鏡頭（修前與 mb=1 平均差 39.5/255）
    const lum451 = (await (async () => { await p.evaluate(() => { window.trisolaris.renderFrame(451); window.__hc.keep(); }); return lumaOf(p); })());
    const one = await (async () => {
      const c1 = await newContext({ viewport: { width: W, height: H } });
      const p1 = await c1.newPage();
      watch(p1);
      await p1.goto(`${URL0}?scene=human_computer&record&w=${W}&h=${H}&mb=1`);
      await ready(p1);
      const out = [];
      for (const f of [450, 451]) { await p1.evaluate((f) => { window.trisolaris.renderFrame(f); window.__hc.keep(); }, f); out.push(await lumaOf(p1)); }
      await c1.close();
      return out;
    })();
    const md = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
    const dSame = md(lum451, one[1]), dPrev = md(one[0], one[1]);
    check(dSame < 0.25 * dPrev, `幀 451 運動模糊 vs 不模糊平均差 ${dSame.toFixed(1)}/255（< 1/4 個剪輯：450 vs 451 為 ${dPrev.toFixed(1)}/255）`);
    // 淡入（幀 15）、淡出（幀 3660）：後製實際用到的曝光 = 幀時間的 EXPOSURE × fade；
    // 幀 3511（finale 拉升、開標籤）算完後鏡頭與全陣時間是幀時間本身（標籤投影用它；修前停在最後一個子幀，相機差 1.2 m）
    const st = await p.evaluate(() => {
      const d = window.trisolaris.debug, out = [];
      const op = d.composer, orig = op.render;   // 運動模糊的子幀直接畫場景，composer.render 每幀只跑一次後製
      let seen = NaN;
      op.render = function (...a) { seen = d.renderer.toneMappingExposure; return orig.apply(this, a); };
      for (const f of [15, 3660]) {
        window.trisolaris.renderFrame(f);
        out.push({ f, seen, want: d.EXPOSURE * d.shots.fadeAt((f - 1) / 30) });
      }
      op.render = orig;
      window.trisolaris.renderFrame(3511);
      const t = 3510 / 30, cam = d.camera.clone();
      d.shots.place(cam, t);
      return { exp: out, dt: d.army.U.uTime.value - t, dCam: cam.position.distanceTo(d.camera.position) };
    });
    for (const e of st.exp) check(Math.abs(e.seen - e.want) < 1e-9, `幀 ${e.f} 後製用的曝光 ${e.seen.toFixed(5)}（應為幀時間的 ${e.want.toFixed(5)}）`);
    check(Math.abs(st.dt) < 1e-9 && st.dCam < 1e-6, `幀 3511 算完後全陣時間差 ${st.dt.toExponential(1)} s、鏡頭位置差 ${st.dCam.toExponential(1)} m（都應為 0）`);
    await c.close();
  }
}

console.log('=== 主控台 ===');
check(errors.length === 0, `沒有錯誤訊息${errors.length ? '：\n  ' + [...new Set(errors)].slice(0, 8).join('\n  ') : ''}`);
await browser.close();
console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
