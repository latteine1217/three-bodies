// 主板版圖（components.js 的 moduleLayout、buildOccupancy）：空格在遠景 DDA、近景網格、陰影射線、玩家碰撞一致，人數減少 ≤ 12%。
// 需 dev server：HC_URL=http://localhost:<port> node scripts/test_hc_layout.mjs
import { chromium } from 'playwright';

const URL0 = process.env.HC_URL ?? 'http://localhost:5173';
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await b.newPage({ viewport: { width: 960, height: 960 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${URL0}/?scene=human_computer&record&w=960&h=960&mb=1`);
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 180000 });

console.log('=== 人數：全部 5400 × 5400 格逐格數（含電路區、扣掉通道與總線主幹）===');
const n = await page.evaluate(async () => {
  const d = window.trisolaris.debug, C = await import('/src/scenes/human_computer/components.js');
  const N = 5400, U = d.army.U, Z = U.uZoneRect.value;
  let now = 0, old = 0;   // old：改版前的規則（部件西、南側 10 格通道與主幹以外全滿；電路區不變）
  const per = {};
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const o = d.grid.occupied(i, j), z = i >= Z.x && j >= Z.y && i < Z.x + Z.z && j < Z.y + Z.w;
    const was = z ? o : i % 300 >= 10 && j % 300 >= 10 && !C.isTrunk(i, j);
    now += o; old += was;
    if (was && !z) { const k = C.COMPONENTS[C.componentAt(i, j)].key, p = per[k] ??= [0, 0]; p[0]++; p[1] += o; }
  }
  return { now, old, per };
});
const cutPct = 100 * (1 - n.now / n.old);
console.log(`      改版前 ${n.old.toLocaleString()} 人 → 現在 ${n.now.toLocaleString()} 人（−${(n.old - n.now).toLocaleString()}）`);
console.log('      各部件的空格：' + Object.entries(n.per).map(([k, [a, c]]) => `${k} ${(100 * (1 - c / a)).toFixed(1)}%`).join('、'));
check(cutPct <= 12 && cutPct > 0, `人數減少 ${cutPct.toFixed(2)}%（> 0 且 ≤ 12%）`);
const flat = Object.entries(n.per).filter(([k, [a, c]]) => (k === 'display') !== (a === c)).map(([k]) => k);
check(flat.length === 0, `每種部件內部都有版圖，只有顯示陣列（一人一個像素）滿員（不符：${flat.join('、') || '無'}）`);

console.log('=== 輸入輸出：台前（部件內第 0~46 排，教學區與加法器四周）維持滿員 ===');
const front = await page.evaluate(async () => {
  const d = window.trisolaris.debug, C = await import('/src/scenes/human_computer/components.js'), Z = d.army.U.uZoneRect.value;
  let n = 0, empty = 0;
  for (let j = 0; j < 5400; j++) for (let i = 0; i < 5400; i++) {
    const x = i % 300 - 10, y = j % 300 - 10;
    if (x < 0 || y < 0 || y > 46 || C.COMPONENTS[C.componentAt(i, j)].key !== 'io' || C.isTrunk(i, j)) continue;
    if (i >= Z.x && j >= Z.y && i < Z.x + Z.z && j < Z.y + Z.w) continue;   // 電路區
    n++; empty += !d.grid.occupied(i, j);
  }
  return { n, empty };
});
check(front.n > 0 && front.empty === 0, `電路區以外 ${front.n} 格，空格 ${front.empty}（= 0）`);

console.log('=== 顯示控制器、輸入輸出（開場與結尾的主要鏡頭）：沒有貫穿部件的平行長條（round 1 的走線像田壟）===');
const lines = await page.evaluate(async () => {
  const d = window.trisolaris.debug, C = await import('/src/scenes/human_computer/components.js'), out = {};
  for (let my = 0; my < 18; my++) for (let mx = 0; mx < 18; mx++) {
    const key = C.COMPONENTS[C.componentAt(mx * 300, my * 300)].key;
    if (key !== 'dispctl' && key !== 'io') continue;
    // 一條 = 部件內連續的列（或行），九成以上的格子是空的
    for (const along of [0, 1]) {
      let n = 0, prev = false;
      for (let p = 14; p < 296; p++) {   // 避開部件四周的通道與主幹旁
        let e = 0;
        for (let q = 10; q < 300; q++) e += !(along ? d.grid.occupied(mx * 300 + p, my * 300 + q) : d.grid.occupied(mx * 300 + q, my * 300 + p));
        const line = e > 0.9 * 290; if (line && !prev) n++; prev = line;
      }
      out[key] = Math.max(out[key] ?? 0, n);
    }
  }
  return out;
});
for (const [k, v] of Object.entries(lines)) check(v <= 2, `${k}：同一方向貫穿部件的縫最多 ${v} 條（≤ 2，含總線主幹）`);

console.log('=== 文士：近景網格與遠景代理的平均亮度（深衣、竹簡、白領；14 m 高、三個方位）===');
const sc = await page.evaluate(() => {
  const d = window.trisolaris.debug, s = d.shots, w = d.army.U.uWin.value, gl = d.renderer.getContext(), px = new Uint8Array(960 * 960 * 4);
  const place = s.place, set = w.set, x = 700, z = -2700;
  const mean = () => { window.trisolaris.renderFrame(60); gl.readPixels(0, 0, 960, 960, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let m = 0; for (let k = 0; k < px.length; k += 4) m += 0.2126 * px[k] + 0.7152 * px[k + 1] + 0.0722 * px[k + 2]; return m / (px.length / 4); };
  const out = [0, 90, 180].map((phi) => {
    const dx = Math.sin(phi * Math.PI / 180), dz = Math.cos(phi * Math.PI / 180);
    s.place = (c, t) => { c.position.set(x + dx * 12, 14, z + dz * 12); c.fov = 24; c.updateProjectionMatrix(); c.lookAt(x - dx * 12, 0.8, z - dz * 12); return s.shotAt(t); };
    const near = mean();
    w.set = function (a, b, c) { return set.call(this, a, b, c, 0); };   // 關掉近景窗口：全部由遠景 DDA 畫
    const far = mean();
    w.set = set;
    return [phi, near, far];
  });
  s.place = place;
  return out;
});
for (const [phi, a, c] of sc) check(Math.abs(c / a - 1) < 0.12, `phi ${phi}°：近景 ${a.toFixed(1)}、遠景 ${c.toFixed(1)}，差 ${(100 * (c / a - 1)).toFixed(1)}%（< 12%）`);

console.log('=== 同一批格子：碰撞（JS）、GLSL occupied、近景網格與遠景 DDA 實際畫出來的人 ===');
// 每種部件取一個 40 × 40 格的窗口，正上方俯視：把士兵的顏色全換成純綠，格心那個像素是綠的就是畫了人（文士的冠是固定色，近景改看有沒有畫到東西）
const r = await page.evaluate(async () => {
  const d = window.trisolaris.debug, { THREE, army, renderer, grid } = d, U = army.U;
  const C = await import('/src/scenes/human_computer/components.js');
  window.trisolaris.renderFrame(60);   // 待命：旗子都放下，不遮住格心
  const green = (c) => c.setRGB(0, 1, 0);
  for (const u of [U.uPalette, U.uTunics, U.uPal]) u.value.forEach(green);
  green(U.uArmour.value);
  d.dust.uDustSigma.value = 0;
  const S = 480, rt = new THREE.WebGLRenderTarget(S, S, { type: THREE.FloatType });
  const cam = new THREE.PerspectiveCamera(24, 1, 1, 1000), px = new Float32Array(S * S * 4), v = new THREE.Vector3();
  const hidden = d.scene.children.filter((o) => o.isMesh || o.isGroup || o.isPoints || o.isSprite).map((o) => [o, o.visible]);
  const out = {};
  const seen = new Set();
  for (let m = 0; m < 324; m++) {
    const id = C.MODULE_MAP[m], key = C.COMPONENTS[id].key;
    if (seen.has(id)) continue;
    seen.add(id);
    const i0 = (m % 18) * 300 + 130, j0 = Math.floor(m / 18) * 300 + 130, cells = [];
    for (let j = j0; j < j0 + 40; j++) for (let i = i0; i < i0 + 40; i++) cells.push([i, j]);
    const js = cells.map(([i, j]) => grid.occupied(i, j)), gl = [];
    for (let k = 0; k < cells.length; k += 256) gl.push(...army.probe(renderer, cells.slice(k, k + 256)).map((x) => x.occ));
    const mid = grid.center(i0 + 20, j0 + 20);
    cam.position.set(mid.x, 130, mid.z); cam.up.set(0, 0, -1); cam.lookAt(mid.x, 0, mid.z); cam.updateMatrixWorld();
    const draw = (mode) => {
      army.update(cam, 2, 2 * Math.tan(Math.PI * 12 / 180) / S);
      for (const [o] of hidden) o.visible = false;
      U.uLod.value = 0;   // 遠景取逐人幾何
      if (mode === 'near') { army.near.visible = true; U.uWin.value.set(i0 - 4, j0 - 4, 48, 1); } else { army.far.visible = true; U.uWin.value.w = 0; }
      renderer.setRenderTarget(rt); renderer.setClearColor(0, 0); renderer.clear(); renderer.render(d.scene, cam);
      renderer.readRenderTargetPixels(rt, 0, 0, S, S, px);
      return cells.map(([i, j]) => {
        v.copy(grid.center(i, j)); v.y = 1.6; v.project(cam);
        const q = 4 * (Math.floor((v.y * 0.5 + 0.5) * S) * S + Math.floor((v.x * 0.5 + 0.5) * S));
        return mode === 'near' ? px[q + 3] > 0 : px[q + 1] > 3 * px[q] + 1e-4;   // 近景那張只有士兵，有畫到就是人；遠景那張含地面
      });
    };
    const near = draw('near'), far = draw('far');
    const bad = (a) => a.filter((x, k) => x !== js[k]).length;
    out[key] = { empty: js.filter((x) => !x).length, gl: bad(gl), near: bad(near), far: bad(far) };
  }
  for (const [o, vis] of hidden) o.visible = vis;
  renderer.setRenderTarget(null);
  return out;
});
for (const [k, x] of Object.entries(r)) {
  check(x.gl === 0 && x.near === 0 && x.far === 0 && (k === 'display' || x.empty > 0),
    `${k}：1600 格中空格 ${x.empty}；與碰撞不符 GLSL ${x.gl}、近景網格 ${x.near}、遠景 DDA ${x.far}（都 = 0，且除顯示陣列外有空格）`);
}
check(errors.length === 0, `主控台沒有錯誤${errors.length ? '：' + errors.slice(0, 3).join(' | ') : ''}`);
await b.close();
console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
