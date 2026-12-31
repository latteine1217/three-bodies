// 亂紀元畫面質感的回歸測試（需先開 vite dev server）。每段都以「關掉該效果」或反例畫面對照，沒接上或開錯時會 FAIL：
//   sun      巨日比周圍天空亮、邊緣比中心暗且偏暖（舊版是全白的平面圓）；小太陽維持亮點
//   horizon  沙塵讓遠方地面與天空在地平線的落差變小
//   giantsky 太陽很近時天空不是藍的；恆紀元、夜晚、飛星期的天空不變；逐幀沒有跳變（以 haze: 0 = 舊版天空對照）
//   stars    夜晚星星多而小（沒有大光斑）、白晝沒有星星
//   contact  岩塊落地陰影只壓暗地面，不改天空
//   frost    冰封畫面同時有霜與露出的岩石；恆紀元沒有霜
//   lava     酷熱時有熔岩、平時沒有；裂縫有熱有冷
//   heat     熱浪只在酷熱時啟用、只動地平線附近
//   terrain  天際線有山（不是平線）、近景有岩脊與明暗；機位在地面以上、太陽不被地形擋住
//   slide    鏡頭平移時地面貼圖不滑動；素材缺檔時不會啟動
//   record   景深、運動模糊只在錄影；子幀不跨越切鏡；同一幀重算逐像素相同
// 用法：HC_URL=http://localhost:5173 node scripts/test_ce_look.mjs
import { chromium } from 'playwright';

const URL0 = (process.env.HC_URL ?? 'http://localhost:5173').replace(/\/$/, '');
const W = 960, H = 540;
const SLIDE_MIN = 0.95;   // 每一處山坡都要高於此值（尺度隨距離變化的舊寫法：最差 0.76、8 處有 5 處以上不到 0.95）
const REL_MIN = 0.05;   // f2685 近地面局部對比下限
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const errors = [];
async function open(query, setup) {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await setup?.(page);
  await page.goto(`${URL0}/?scene=chaotic_era&${query}`);
  await page.waitForFunction(() => document.body.classList.contains('ready') || window.__fail, null, { timeout: 120000 });
  return page;
}
// 算第 f 幀，回傳由上往下的 RGBA；set 為 { opts 鍵: 值 }，contact 特別處理，算完還原
const shot = async (page, f, set = {}) => Uint8Array.from(Buffer.from(await page.evaluate(([f, set]) => {
  const d = window.trisolaris.debug, old = { ...d.opts };
  const { contact, ...o } = set;
  Object.assign(d.opts, o);
  if (contact !== undefined) d.contact.on.value = contact;
  window.trisolaris.renderFrame(f);
  Object.assign(d.opts, old); d.contact.on.value = 1;
  const c = document.createElement('canvas'); c.width = d.renderer.domElement.width; c.height = d.renderer.domElement.height;
  const g = c.getContext('2d'); g.drawImage(d.renderer.domElement, 0, 0);
  const a = g.getImageData(0, 0, c.width, c.height).data; let s = '';
  for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768));
  return btoa(s);
}, [f, set]), 'base64'));
const px = (a, x, y) => { const k = (Math.round(y) * W + Math.round(x)) * 4; return [a[k], a[k + 1], a[k + 2]]; };
const lum = (p) => 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
// 圓環平均色
const ring = (a, cx, cy, r) => { const s = [0, 0, 0]; let n = 0;
  for (let i = 0; i < 48; i++) { const x = cx + r * Math.cos(i * Math.PI / 24), y = cy + r * Math.sin(i * Math.PI / 24);
    if (x < 0 || y < 0 || x >= W || y >= H) continue; const p = px(a, x, y); n++; for (let k = 0; k < 3; k++) s[k] += p[k]; }
  return s.map((v) => v / n); };
const sunAt = (page, i) => page.evaluate((i) => { const d = window.trisolaris.debug, m = d.sky.suns[i], V = d.THREE.Vector3;
  const p = m.position.clone().project(d.camera), up = new V(0, 1, 0).applyQuaternion(d.camera.quaternion);
  const q = m.position.clone().addScaledVector(up, m.scale.x).project(d.camera);
  return { x: (p.x + 1) / 2, y: (1 - p.y) / 2, r: Math.abs(q.y - p.y) / 2, big: m.material.uniforms.uBig.value }; }, i);

const page = await open(`record&w=${W}&h=${H}&mb=1`);

console.log('=== sun ===');
{
  const a = await shot(page, 885), s = await sunAt(page, 1), cx = s.x * W, cy = s.y * H, r = s.r * H;
  const mid = ring(a, cx, cy, r * 0.3), limb = ring(a, cx, cy, r * 0.94), out = ring(a, cx, cy, r * 1.5);
  check(s.big > 0.9, `f885 巨日視為有表面的圓盤：uBig = ${s.big.toFixed(2)}`);
  check(lum(mid) > lum(out) + 8, `f885 圓盤比周圍天空亮：${lum(mid).toFixed(0)} > ${lum(out).toFixed(0)} + 8`);
  check(lum(limb) < lum(mid) - 2 && limb[0] - limb[2] > mid[0] - mid[2] + 6,
    `f885 周邊減光且偏暖：亮度 ${lum(limb).toFixed(0)} < ${lum(mid).toFixed(0)}，R−B ${(limb[0] - limb[2]).toFixed(0)} > ${(mid[0] - mid[2]).toFixed(0)}`);
  await shot(page, 1030);
  const b = await page.evaluate(() => Math.max(...window.trisolaris.debug.sky.suns.map((m) => m.material.uniforms.uBig.value)));
  check(b === 0, `f1030 小太陽維持亮點：uBig = ${b}`);
}

console.log('=== horizon ===');
{
  // f191 的金字塔（750 m 外）與同高度左右天空的色差：沙塵讓遠景融進天空
  const box = (a, cx, cy) => { const s = [0, 0, 0]; for (let y = cy - 8; y < cy + 8; y++) for (let x = cx - 8; x < cx + 8; x++) { const p = px(a, x, y); for (let k = 0; k < 3; k++) s[k] += p[k] / 256; } return s; };
  const con = (a) => { const p = box(a, 267, 300), l = box(a, 180, 285), r = box(a, 360, 285); return Math.hypot(...p.map((v, k) => v - (l[k] + r[k]) / 2)); };
  const on = con(await shot(page, 191)), off = con(await shot(page, 191, { dust: 0 }));
  check(on < 0.9 * off, `f191 金字塔與天空的色差：有沙塵 ${on.toFixed(1)} < 0.9 × 無沙塵 ${off.toFixed(1)}`);
}

console.log('=== giantsky ===');
{
  // 直接讀天空（照明用、不含星星與鏡頭後製）在指定方向的線性顏色 × 曝光。dirs 為世界方向；'side' = 與最亮太陽夾 90°、偏上方 40°
  const probe = (frames, dirs, haze) => page.evaluate(async ([frames, dirs, haze]) => {
    const d = window.trisolaris.debug, { THREE: T, sky, renderer: r } = d, old = d.opts.haze;
    const rt = new T.RenderTarget(1, 1, { type: T.FloatType }), cam = new T.PerspectiveCamera(0.5, 1, 0.1, 10);
    d.opts.haze = haze;
    const out = [];   // WebGPU 的讀回是非同步的：逐方向畫完就等它讀回，不影響下一次繪製
    for (const f of frames) { window.trisolaris.renderFrame(f);
      const u = sky.domeMat.uniforms, gain = u.uSunGain.value.toArray(), i = [0, 1, 2].reduce((a, b) => (Math.asin(u.uSunDir.value[b].y) > 0 && gain[b] > gain[a]) || u.uSunDir.value[a].y <= 0 ? b : a), s = u.uSunDir.value[i], row = [];
      out.push(row);
      for (const v of dirs) { const p = new T.Vector3().crossVectors(s, new T.Vector3(0, 1, 0)).normalize(), q = new T.Vector3().crossVectors(p, s);
        const w = v === 'side' ? p.multiplyScalar(Math.cos(0.7)).addScaledVector(q, Math.sin(0.7)) : new T.Vector3(...v).normalize();
        cam.lookAt(w); cam.updateMatrixWorld(); r.setRenderTarget(rt); r.render(sky.cubeScene, cam);
        r.setRenderTarget(null);
        const buf = await r.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1);
        row.push([0, 1, 2].map((k) => buf[k] * r.toneMappingExposure)); } }
    d.opts.haze = old; rt.dispose(); return out; }, [frames, dirs, haze]);
  const sat = (c) => (Math.max(...c) - Math.min(...c)) / Math.max(...c), F = [885, 915, 2468];
  const day = sat((await probe([191], ['side'], 1))[0][0]);
  const now = await probe(F, ['side'], 1), was = await probe(F, ['side'], 0);
  F.forEach((f, i) => { const c = now[i][0], o = was[i][0];
    check(sat(c) < 0.7 * day && c[2] < c[0], `f${f} 離巨日 90° 不是藍天：飽和度 ${sat(c).toFixed(2)} < 0.7 × 恆紀元 ${day.toFixed(2)}，B/R ${(c[2] / c[0]).toFixed(2)} < 1`);
    check(!(sat(o) < 0.7 * day && o[2] < o[0]), `f${f} 舊版天空通不過上一項：飽和度 ${sat(o).toFixed(2)}，B/R ${(o[2] / o[0]).toFixed(2)}`); });
  for (const [f, name] of [[191, '恆紀元白晝'], [1062, '日落'], [690, '酷熱的夜晚'], [1500, '飛星期']]) {
    const a = await shot(page, f), b = await shot(page, f, { haze: 0 }); let m = 0; a.forEach((v, i) => { m = Math.max(m, Math.abs(v - b[i])); });
    check(m <= 3, `f${f} ${name}與舊版天空最大差 ${m} ≤ 3`); }
  // 日暈不可滲到地平線以下：照明 cube map 的下半球是地面反光，漏光會讓岩塊由下往上受光。取巨日同方位、d.y = -0.3
  const Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  for (const f of [873, 885, 2490]) {
    const w = await page.evaluate((f) => { window.trisolaris.renderFrame(f); const u = window.trisolaris.debug.sky.domeMat.uniforms, g = u.uSunGain.value.toArray(), s = u.uSunDir.value[g.indexOf(Math.max(...g))], h = Math.hypot(s.x, s.z), c = Math.sqrt(1 - 0.09); return [s.x / h * c, -0.3, s.z / h * c]; }, f);
    const a = Y((await probe([f], [w], 1))[0][0]), b = Y((await probe([f], [w], 0))[0][0]);
    check(a < 2 * b, `f${f} 地平線下照明亮度 ${a.toFixed(4)} < 2 × 舊版 ${b.toFixed(4)}`); }
  // 沙塵濃度（天空沙塵層與遠景空氣透視共用）逐幀連續：以平常濃度 1/2200 為單位。用匯出的 energy 會在太陽跨過地平線時單幀跳 0.55
  const sig = await page.evaluate(() => { const o = []; for (let f = 856; f <= 886; f++) { window.trisolaris.renderFrame(f); o.push(window.trisolaris.debug.dust.value.x * 2200); } return o; });
  const jump = Math.max(...sig.slice(1).map((v, i) => Math.abs(v - sig[i])));
  check(jump < 0.3 && Math.max(...sig) > 1.5, `f856~886 沙塵濃度逐幀最大差 ${jump.toFixed(2)} < 0.3，最濃 ${Math.max(...sig).toFixed(2)} > 1.5`);
  // 逐幀連續：固定世界方向（不受切鏡影響），v / (1 + v) 壓到 0~1 後相鄰幀的最大差；太陽升落本來就快，以舊版同一段為基準
  const dirs = [[1, 0.3, 0], [-1, 0.3, 0], [0, 0.3, 1], [0, 0.3, -1], [0.2, 1, 0.1]], tone = (v) => v / (1 + v);
  const step = (a) => Math.max(...a.slice(1).flatMap((c, i) => c.flatMap((p, j) => p.map((v, k) => Math.abs(tone(v) - tone(a[i][j][k]))))));
  for (const [s, name] of [[570, '進入酷熱'], [664, '酷熱入夜'], [856, '巨日升起'], [2455, '巨日逼近']]) {
    const fr = Array.from({ length: 31 }, (_, i) => s + i), a = step(await probe(fr, dirs, 1)), b = step(await probe(fr, dirs, 0));
    check(a < Math.max(0.05, 1.5 * b), `f${s}~${s + 30} ${name}逐幀最大差 ${a.toFixed(3)} < max(0.05, 1.5 × 舊版 ${b.toFixed(3)})`); }
}

console.log('=== stars ===');
{
  // 星點 = 比 4 px 外的四鄰平均亮 25 以上的像素；連通區面積
  const blobs = (a, y1) => { const hit = new Uint8Array(W * H), size = [];
    for (let y = 6; y < y1; y++) for (let x = 6; x < W - 6; x++) {
      const bg = (lum(px(a, x - 5, y)) + lum(px(a, x + 5, y)) + lum(px(a, x, y - 5)) + lum(px(a, x, y + 5))) / 4;
      if (lum(px(a, x, y)) > bg + 25) hit[y * W + x] = 1; }
    for (let i = 0; i < hit.length; i++) if (hit[i]) { let n = 0; const st = [i]; hit[i] = 0;
      while (st.length) { const k = st.pop(); n++; for (const o of [1, -1, W, -W, W + 1, W - 1, -W + 1, -W - 1]) if (hit[k + o]) { hit[k + o] = 0; st.push(k + o); } }
      size.push(n); }
    return size.sort((p, q) => q - p); };
  const n = blobs(await shot(page, 1661), 180), d = blobs(await shot(page, 191), 180);
  check(n.length > 60, `f1661 夜空上方三分之一的星點 ${n.length} > 60`);
  check(n[0] <= 30, `f1661 最大星點 ${n[0]} px ≤ 30（不是光斑）`);
  check(d.length === 0, `f191 白晝星點 ${d.length} = 0`);
}

console.log('=== contact ===');
{
  const a = await shot(page, 800), b = await shot(page, 800, { contact: 0 });
  let dark = 0, light = 0, sky = 0;
  for (let k = 0; k < a.length; k += 4) { const e = lum(a.subarray(k, k + 3)) - lum(b.subarray(k, k + 3)), y = Math.floor(k / 4 / W);
    if (e < -4) dark++; if (e > 4) light++; if (y < 80 && Math.abs(e) > 2) sky++; }
  check(dark > 800 && light < dark * 0.02 && sky === 0, `f800 只壓暗岩塊邊地面：變暗 ${dark} px > 800、變亮 ${light} px、天空變動 ${sky} px = 0`);
}

console.log('=== frost ===');
{
  // 地平線以下：霜 = 偏藍且比畫面中位數亮；露出的岩石 = 偏紅
  const frac = async (f) => { const a = await shot(page, f); let blue = 0, warm = 0, n = 0;
    for (let y = Math.round(H * 0.75); y < H; y++) for (let x = 0; x < W; x++) { const p = px(a, x, y); n++; if (p[2] > p[0] + 8) blue++; if (p[0] > p[2] + 8) warm++; }
    return [blue / n, warm / n]; };
  const c = await frac(1420), w = await frac(420);
  check(c[0] > 0.5 && c[1] > 0.005, `f1420 冰封：霜 ${(100 * c[0]).toFixed(0)}% > 50%，露出岩石 ${(100 * c[1]).toFixed(1)}% > 0.5%`);
  check(w[0] < 0.02, `f420 恆紀元沒有霜：${(100 * w[0]).toFixed(1)}% < 2%`);
}

console.log('=== lava ===');
{
  const hotPx = async (f) => { const a = await shot(page, f), v = [];
    for (let y = Math.round(H * 0.88); y < H; y++) for (let x = 0; x < W; x++) { const p = px(a, x, y); if (p[0] > p[2] + 70 && p[0] > 110) v.push(p); }
    // 門檻 0.8：舊版（粗細亮度一致）0.97、新版 0.60。每 40 px 寬一格的最強紅色（R−B）：裂縫有熱有冷時各格差很多
    const tile = Array.from({ length: W / 40 }, () => 0);
    for (let y = Math.round(H * 0.88); y < H; y++) for (let x = 0; x < W; x++) { const p = px(a, x, y), t = Math.floor(x / 40); tile[t] = Math.max(tile[t], p[0] - p[2]); }
    tile.sort((p, q) => p - q);
    return { length: v.length, lo: tile[Math.floor(tile.length * 0.15)], hi: tile[Math.floor(tile.length * 0.85)] }; };
  const h = await hotPx(660), c = await hotPx(420);
  check(h.length > 1000, `f660 熔岩 ${h.length} px > 1000`);
  check(h.lo < 0.8 * h.hi, `f660 裂縫有熱有冷：各格最強 R−B 的 15 百分位 ${h.lo} < 0.8 × 85 百分位 ${h.hi}`);
  check(c.length < 50, `f420 沒有熔岩：${c.length} px < 50`);
}

console.log('=== heat ===');
{
  const a = await shot(page, 660), hor = 1 - await page.evaluate(() => window.trisolaris.debug.lens.uniforms.uHorizon.value);
  const b = await shot(page, 660, { heat: 0 }), diff = (y0, y1) => { let s = 0, n = 0;
    for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) for (let x = 0; x < W; x++) { s += Math.abs(lum(px(a, x, y)) - lum(px(b, x, y))); n++; } return s / n; };
  const hy = Math.round(hor * H), near = diff(hy - 12, hy + 12), far = diff(0, hy - 160);
  check(near > 0.8 && far < 0.05, `f660 熱浪只動地平線附近：近 ${near.toFixed(2)} > 0.8、遠 ${far.toFixed(3)} < 0.05`);
  await shot(page, 1500);
  const u = await page.evaluate(() => window.trisolaris.debug.lens.uniforms.uHeat.value);
  check(u === 0, `f1500 冰封時熱浪關閉：${u}`);
}

console.log('=== terrain ===');
{
  const t = await page.evaluate(() => {
    const d = window.trisolaris.debug, V = d.THREE.Vector3, ray = new d.THREE.Raycaster(), ground = [], solid = [];
    ray.firstHitOnly = true;
    d.scene.updateMatrixWorld(true);
    d.scene.traverse((o) => { if (!o.isMesh || !(o.castShadow || o.receiveShadow)) return; if (o.name === 'GroundChunk') ground.push(o); solid.push(o); });
    const hit = (o, dir, set) => { ray.set(o, dir); ray.far = 30000; return ray.intersectObjects(set, false)[0]; };
    // 天際線：自原點眼高，每 1° 方位的最高地形仰角（頂點）
    const sky = new Float64Array(360).fill(-90), eye = 1.7, slopes = [];
    for (const g of ground) { const p = g.geometry.attributes.position.array, n = g.geometry.attributes.normal.array;
      for (let i = 0; i < p.length; i += 3) { const r = Math.hypot(p[i], p[i + 2]);
        if (r > 8 && r < 60) slopes.push(Math.acos(Math.min(1, n[i + 1])) * 57.2958);
        if (r > 100) { const a = Math.floor((Math.atan2(p[i], -p[i + 2]) * 57.2958 + 360) % 360); sky[a] = Math.max(sky[a], Math.atan2(p[i + 1] - eye, r) * 57.2958); } } }
    const m = sky.reduce((x, y) => x + y) / 360, sd = Math.sqrt(sky.reduce((x, y) => x + (y - m) ** 2, 0) / 360);
    slopes.sort((x, y) => x - y);
    // 機位離地、太陽遮擋：每 10 幀抽一幀。太陽圓盤中心在畫面內且仰角 > 6° 時，視線不可碰到地形、岩塊或地標
    let clear = 1e9, seen = 0; const blocked = [], down = new V(0, -1, 0);
    for (let f = 1; f <= 2700; f += 10) {
      window.trisolaris.renderFrame(f);
      const c = d.camera.position.clone(), h = hit(c.clone().setY(50), down, ground); clear = Math.min(clear, c.y - h.point.y);
      for (const s of d.sky.suns) { const q = s.position.clone().sub(c).normalize(), p = s.position.clone().project(d.camera);
        if (q.y < Math.sin(6 / 57.2958) || p.z > 1 || Math.abs(p.x) > 1 || Math.abs(p.y) > 1) continue;
        seen++; if (hit(c, q, solid)) blocked.push(f); } }
    // 日落鏡頭（f1062，太陽仰角 5.4°）
    window.trisolaris.renderFrame(1062);
    const s = d.sky.suns[1], q = s.position.clone().sub(d.camera.position).normalize();
    return { m, sd, p90: slopes[Math.floor(slopes.length * 0.9)], clear, seen, blocked, set: !hit(d.camera.position.clone(), q, solid), el: Math.asin(q.y) * 57.2958 };
  });
  check(t.sd > 1.0 && t.m > 2.0, `天際線不是平線：平均仰角 ${t.m.toFixed(2)}° > 2、標準差 ${t.sd.toFixed(2)}° > 1`);
  check(t.p90 > 15, `8~60 m 地面坡度 90 百分位 ${t.p90.toFixed(1)}° > 15`);
  check(t.clear > 0.5, `所有機位離地 ≥ ${t.clear.toFixed(2)} m > 0.5`);
  check(t.seen > 20 && t.blocked.length === 0, `畫面內仰角 > 6° 的太陽 ${t.seen} 次都沒被擋：${t.blocked.join(' ') || '無'}`);
  check(t.set, `f1062 日落的太陽（仰角 ${t.el.toFixed(1)}°）沒被擋`);
  // 近地面的局部對比：8 px 方塊與四鄰平均的亮度差，取中位數（單一岩塊或暗角不影響；f2685 白晝，畫面下方 30%）
  const a = await shot(page, 2685), v = [];
  for (let y = Math.round(H * 0.7); y + 8 <= H; y += 8) for (let x = 0; x < W; x += 8) { let s = 0;
    for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) s += lum(px(a, x + i, y + j)); v.push(s / 64); }
  const bw = W / 8, d = [];
  for (let k = bw; k < v.length - bw; k++) { if (k % bw === 0 || k % bw === bw - 1) continue;
    const m = (v[k - 1] + v[k + 1] + v[k - bw] + v[k + bw]) / 4; d.push(Math.abs(v[k] - m) / m); }
  const rel = d.sort((x, y) => x - y)[d.length >> 1];
  check(rel > REL_MIN, `f2685 近地面局部對比 ${rel.toFixed(3)} > ${REL_MIN}`);
}

console.log('=== slide ===');
{
  // 離原點 500~900 m 的陡坡，鏡頭在 85 m 與 82 m 外（近／遠貼圖的過渡帶）各拍一張，比對同一批頂點投影處的亮度。
  // 貼圖尺度若隨相機距離變化，UV 位移與離原點距離成正比，同一點的亮度會對不上
  const cor = await page.evaluate(() => {
    const d = window.trisolaris.debug, T = d.THREE, V = T.Vector3, ray = new T.Raycaster(), ground = [], pts = [];
    ray.firstHitOnly = true;
    window.trisolaris.renderFrame(420);
    d.scene.traverse((o) => { if (o.name === 'GroundChunk') ground.push(o); });
    for (const g of ground) { const p = g.geometry.attributes.position.array, n = g.geometry.attributes.normal.array;
      for (let i = 0; i < p.length; i += 3) { const r = Math.hypot(p[i], p[i + 2]); if (r > 450 && r < 950) pts.push([new V(p[i], p[i + 1], p[i + 2]), new V(n[i], n[i + 1], n[i + 2])]); } }
    const U = d.lens.uniforms, keep = [U.uGrain.value, U.uVignette.value, U.uDispersion.value, d.camera.fov, d.dof?.enabled];
    U.uGrain.value = U.uVignette.value = U.uDispersion.value = 0; if (d.dof) d.dof.enabled = false;
    d.camera.fov = 40; d.camera.updateProjectionMatrix();
    const c = document.createElement('canvas'); c.width = d.renderer.domElement.width; c.height = d.renderer.domElement.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    const view = (at, dir, dist) => { d.camera.position.copy(at).addScaledVector(dir, dist); d.camera.lookAt(at); d.camera.updateMatrixWorld(); d.renderer.updateFrame(1 / 30); d.composer.render();   // 不經 renderFrame，自己推進 frameId，場景與陰影才會重畫

      g.drawImage(d.renderer.domElement, 0, 0); return g.getImageData(0, 0, c.width, c.height).data; };
    const vis = (p) => { const q = p.clone().sub(d.camera.position), L = q.length(); ray.set(d.camera.position, q.normalize()); ray.far = L + 5; const h = ray.intersectObjects(ground, false)[0]; return h && h.distance > L - 0.5; };
    const lum = (a, p) => { const q = p.clone().project(d.camera), x = Math.round((q.x + 1) / 2 * c.width), y = Math.round((1 - q.y) / 2 * c.height);
      if (x < 2 || y < 2 || x > c.width - 3 || y > c.height - 3) return null; let s = 0;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) { const k = ((y + j) * c.width + x + i) * 4; s += (0.2126 * a[k] + 0.7152 * a[k + 1] + 0.0722 * a[k + 2]) / 9; } return s; };
    const out = [], used = [];
    for (const [at, n] of pts) {
      if (out.length >= 8) break;
      if (n.y > 0.8 || used.some((u) => u.distanceTo(at) < 120)) continue;   // 坡度 > 37°
      const dir = new V(n.x, 0, n.z).normalize().setY(0.25).normalize();
      d.camera.position.copy(at).addScaledVector(dir, 85); if (!vis(at)) continue;
      const near = pts.filter(([p, m]) => p.distanceTo(at) < 25 && m.y < 0.9).map(([p]) => p); if (near.length < 25) continue;
      used.push(at);
      const a = view(at, dir, 85), ok = near.filter(vis), A = ok.map((p) => lum(a, p)), b = view(at, dir, 82), B = ok.map((p) => lum(b, p));
      const z = A.map((v, i) => [v, B[i]]).filter(([v, w]) => v !== null && w !== null); if (z.length < 20) continue;
      const m = [0, 1].map((k) => z.reduce((s, v) => s + v[k], 0) / z.length), cv = (i, j) => z.reduce((s, v) => s + (v[i] - m[i]) * (v[j] - m[j]), 0);
      out.push(cv(0, 1) / Math.sqrt(cv(0, 0) * cv(1, 1)));
    }
    [U.uGrain.value, U.uVignette.value, U.uDispersion.value, d.camera.fov] = keep; if (d.dof) d.dof.enabled = keep[4]; d.camera.updateProjectionMatrix();
    return out.sort((x, y) => x - y);
  });
  check(cor.length >= 5 && cor[0] > SLIDE_MIN, `鏡頭前進 3 m，${cor.length} 處山坡同一點亮度的相關係數最低 ${cor[0]?.toFixed(3)} > ${SLIDE_MIN}（${cor.map((v) => v.toFixed(2)).join(' ')}）`);
  // 素材缺檔：不可帶著壞貼圖進入場景
  const p = await browser.newPage(); let msg = '';
  p.on('pageerror', (e) => { msg += e.message; }); p.on('console', (m) => { if (m.type() === 'error') msg += m.text(); });
  await p.route('**/terrain_maps.bin', (r) => r.fulfill({ status: 404, body: 'x' }));
  await p.goto(`${URL0}/?scene=chaotic_era&frame=420`);
  const ready = await p.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 15000 }).then(() => true, () => false);
  check(!ready && msg.includes('載入失敗'), `terrain_maps.bin 缺檔時停在載入並說明原因：ready ${ready}`);
  await p.close();
}

console.log('=== atmo ===');
{
  const skyDiff = (a, b, y0 = 0, y1 = Math.round(H * 0.55)) => {
    let s = 0, m = 0, rb = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = 0; x < W; x++) {
      const p = px(a, x, y), q = px(b, x, y), d = Math.abs(lum(p) - lum(q));
      s += d; m = Math.max(m, d); rb += (p[0] - p[2]) - (q[0] - q[2]); n++;
    }
    return { mean: s / n, max: m, dRB: rb / n };
  };
  // 1. 冰晶光學（22° 暈、幻日、光柱）：結冰飛星期有作用，恆紀元無變化
  const iceOn = await shot(page, 1893), iceOff = await shot(page, 1893, { ice: 0 });
  const iceD = skyDiff(iceOn, iceOff);
  const iceDay = skyDiff(await shot(page, 191), await shot(page, 191, { ice: 0 }));
  check(iceD.max > 8 && iceD.mean > 0.5 && iceDay.max === 0,
    `f1893 冰晶光學：最大差 ${iceD.max.toFixed(1)} > 8、平均 ${iceD.mean.toFixed(2)} > 0.5；f191 差 ${iceDay.max}`);
  // 2. 深度冰封大氣塌縮：f1661 空氣透視距離拉長、夜空背景變暗；f191 無變化
  const thinOn = await shot(page, 1661), hlOn = await page.evaluate(() => window.trisolaris.debug.sky.domeMat.uniforms.uAtmo.value);
  const thinOff = await shot(page, 1661, { thin: 0 });
  const bgLum = (a) => { let s = 0, n = 0; for (let y = 10; y < 120; y++) for (let x = 10; x < 300; x++) { const l = lum(px(a, x, y)); if (l < 40) { s += l; n++; } } return s / Math.max(n, 1); };
  const lOn = bgLum(thinOn), lOff = bgLum(thinOff);
  const thinDay = skyDiff(await shot(page, 191), await shot(page, 191, { thin: 0 }));
  check(hlOn < 0.5 && lOn < lOff - 3 && thinDay.max === 0,
    `f1661 大氣塌縮：uAtmo ${hlOn.toFixed(2)} < 0.5、背景暗度 ${lOn.toFixed(1)} < ${lOff.toFixed(1)} - 3；f191 差 ${thinDay.max}`);
  // 3. 炙烤高空煙雲與焦土紅光：f2597 天空明顯偏紅；f191 無變化
  const embOn = await shot(page, 2597), embOff = await shot(page, 2597, { ember: 0 });
  const embD = skyDiff(embOn, embOff, Math.round(H * 0.25), Math.round(H * 0.65));
  const embDay = skyDiff(await shot(page, 191), await shot(page, 191, { ember: 0 }));
  check(embD.dRB > 8 && embD.max > 15 && embDay.max === 0,
    `f2597 焦土煙雲紅光：天空 Δ(R−B) ${embD.dRB.toFixed(1)} > 8、最大差 ${embD.max.toFixed(1)} > 15；f191 差 ${embDay.max}`);
  // 4. 巨日地平線折射壓扁＋跨氣柱色溫：f872 太陽區有明顯變化
  const saOn = await shot(page, 872), saOff = await shot(page, 872, { sunAtmo: 0 });
  const saD = skyDiff(saOn, saOff, Math.round(H * 0.45), Math.round(H * 0.68));
  check(saD.max > 12, `f872 巨日低仰角折射與跨氣柱色溫：太陽區最大差 ${saD.max.toFixed(1)} > 12`);
  // 5. 飛星前向散射微暈：f1882 開關 flyHalo 在飛星處有差
  const flyOn = await shot(page, 1882), flyOff = await shot(page, 1882, { flyHalo: 0 });
  const flyD = skyDiff(flyOn, flyOff, 0, Math.round(H * 0.55));
  check(flyD.max > 10, `f1882 飛星散射微暈：最大差 ${flyD.max.toFixed(1)} > 10`);
  // 6. 雙色暮光：f54 藍星地平線方向開 dual 比關 dual 更偏冷藍（Δ(R−B) < -2）
  const duOn = await shot(page, 54), duOff = await shot(page, 54, { dual: 0 });
  const duD = skyDiff(duOn, duOff, Math.round(H * 0.35), Math.round(H * 0.62));
  check(duD.dRB < -2, `f54 雙星冷暖暮光：藍星低空 Δ(R−B) ${duD.dRB.toFixed(2)} < -2`);
}

console.log('=== novel ===');
{
  const info = await page.evaluate(() => {
    const d = window.trisolaris.debug;
    window.trisolaris.renderFrame(600);
    const pivots = [], counts = { dryhouse: 0, lake: 0, bronze: 0, portal: 0, rope: 0, tree: 0, scroll: 0 };
    d.scene.traverse((o) => {
      if (o.name.startsWith('Pivot')) pivots.push(o.rotation.x);
      if (!o.isMesh) return;
      if (o.name.startsWith('DryhouseBase')) counts.dryhouse++;
      if (o.name === 'Lake') counts.lake++;
      if (o.name.startsWith('Bronze')) counts.bronze++;
      if (o.name === 'PyramidPortalVoid') counts.portal++;
      if (o.name.startsWith('Rope')) counts.rope++;
      if (o.name.startsWith('DeadTree')) counts.tree++;
      if (o.name.startsWith('Dehydrated')) counts.scroll++;
    });
    const syncErr = Math.max(...pivots) - Math.min(...pivots);
    return { pivots: pivots.length, syncErr, counts };
  });
  check(info.pivots === 3 && info.syncErr < 1e-6, `C1 三座巨擺完全同步：${info.pivots} 座，相位差 ${info.syncErr.toFixed(6)}`);
  check(info.counts.dryhouse === 5 && info.counts.lake === 1 && info.counts.bronze >= 4 && info.counts.portal === 1
    && info.counts.rope >= 21 && info.counts.tree >= 4 && info.counts.scroll >= 8,
    `C6~C9 場景物件齊備：乾倉 ${info.counts.dryhouse}、湖 ${info.counts.lake}、青銅觀星 ${info.counts.bronze}、洞門 ${info.counts.portal}、麻繩 ${info.counts.rope}、枯樹枝 ${info.counts.tree}、皮卷 ${info.counts.scroll}`);
  // C2 三階段降雪：酷寒有雪、常溫無雪
  const maxDiff = (a, b) => { let m = 0, n = 0; for (let i = 0; i < a.length; i += 4) { const e = Math.abs(lum(a.subarray(i, i + 3)) - lum(b.subarray(i, i + 3))); if (e > 4) n++; if (e > m) m = e; } return { m, n }; };
  const sIce = maxDiff(await shot(page, 1882), await shot(page, 1882, { snow: 0 }));
  const sDay = maxDiff(await shot(page, 191), await shot(page, 191, { snow: 0 }));
  check(sIce.n > 80 && sDay.m === 0, `C2 極寒降雪：f1882 影響 ${sIce.n} px（最大差 ${sIce.m.toFixed(1)}），f191 差 ${sDay.m}`);
  // C4 恆紀元夜篝火：找恆紀元中 night > 0.7 的幀，開關 fires 有差；亂紀元 f1500 篝火全滅
  const stNightF = await page.evaluate(async () => {
    const t = await (await fetch('/scenes/chaotic_era/timeline.json')).json();
    const k = t.frames.findIndex((f) => f.t < t.meta.stable_end - 0.2 && f.night > 0.7);
    return k + 1;
  });
  const fSt = maxDiff(await shot(page, stNightF), await shot(page, stNightF, { fires: 0 }));
  const campCh = await page.evaluate(() => { window.trisolaris.renderFrame(1500); return window.trisolaris.debug.novelFx.fires.campfires.some((g) => g.sp.visible); });
  check(stNightF > 0 && fSt.n > 40 && !campCh, `C4 恆紀元夜篝火：f${stNightF} 影響 ${fSt.n} px，亂紀元 f1500 篝火熄滅 (${!campCh})`);
  // C7 湖泊蒸汽雲：巨日酷熱 f2490 可見、恆紀元 f191 隱藏
  const stHot = await page.evaluate(() => { window.trisolaris.renderFrame(2490); return window.trisolaris.debug.novelFx.steam.mesh.visible; });
  const stCold = await page.evaluate(() => { window.trisolaris.renderFrame(191); return window.trisolaris.debug.novelFx.steam.mesh.visible; });
  check(stHot && !stCold, `C7 湖泊蒸發水蒸氣雲：f2490 可見 (${stHot})、f191 隱藏 (${!stCold})`);
}

console.log('=== record ===');
{
  const a = await shot(page, 640), b = await (await shot(page, 1500), shot(page, 640));
  check(a.every((v, i) => v === b[i]), 'f640 重算逐像素相同');
  // 分鏡裡沒有鏡頭看得到 2 m 內的地面（14 mm、仰角 ≥ 11°），景深改以俯視的機位驗證：f1965 的仰角換成 -8°、離地 1.2 m
  const low = await open(`record&w=${W}&h=${H}&mb=1`, async (p) => p.route('**/timeline.json', async (r) => {
    const res = await r.fetch(), t = await res.json(), c = t.frames[1964].cam, yaw = -250 * Math.PI / 180, pit = -8 * Math.PI / 180;
    c[1] = 1.2;   // three.js 四元數 = 繞 Y 轉 yaw × 繞 X 轉 pitch
    c.splice(3, 4, Math.cos(yaw / 2) * Math.sin(pit / 2), Math.sin(yaw / 2) * Math.cos(pit / 2), -Math.sin(yaw / 2) * Math.sin(pit / 2), Math.cos(yaw / 2) * Math.cos(pit / 2));
    await r.fulfill({ response: res, json: t }); }));
  const soft = await shot(low, 1965), sharp = await shot(low, 1965, { dof: false });
  let near = 0, far = 0;   // 最大差：畫面下緣（前景）與上半（遠景）
  soft.forEach((v, i) => { const y = i / 4 / W, e = Math.abs(v - sharp[i]); if (y > H * 0.85) near = Math.max(near, e); else if (y < H * 0.5) far = Math.max(far, e); });
  check(near > 8 && far <= 3, `錄影：景深只軟化前景：前景最大差 ${near} > 8、遠景 ${far} ≤ 3`);
  // 3.3 m 外的地面與岩塊（前方地面 3.3 m 處的螢幕高度以上）不受景深影響
  for (const [page, f] of [[low, 1965], [low, 915]]) {
    const on = await shot(page, f), row = await page.evaluate(() => { const { camera: c, THREE: T } = window.trisolaris.debug;
      const d = c.getWorldDirection(new T.Vector3()).setY(0).normalize().multiplyScalar(3.3).add(c.position); d.y = 0; return (1 - d.project(c).y) / 2; });
    const off = await shot(page, f, { dof: false }), y1 = Math.min(H, Math.floor(row * H)); let bad = 0;
    for (let k = 0; k < y1 * W * 4; k++) bad = Math.max(bad, Math.abs(on[k] - off[k]));
    check(bad <= 3, `錄影：f${f} 3.3 m 外（上方 ${y1} 列）景深前後最大差 ${bad} ≤ 3`);
  }
  await low.close();
  const mb = await open(`record&w=${W}&h=${H}&mb=4`);
  const m = await shot(mb, 1661), still = await shot(page, 1661);
  check(m.some((v, i) => Math.abs(v - still[i]) > 12), 'f1661 星空錄影：mb = 4 有運動模糊');
  // 鏡頭俯仰時運動模糊不可讓靜止的岩塊失焦：子幀期間鏡頭不動
  const cams = await mb.evaluate(() => { const d = window.trisolaris.debug, out = new Set(), o = d.renderer.render;
    d.renderer.render = function (sc, c) { if (sc === d.scene && c === d.camera) out.add(c.matrixWorld.elements.join()); return o.call(this, sc, c); };
    window.trisolaris.renderFrame(915); d.renderer.render = o; return out.size; });
  check(cams === 1, `錄影：f915 各子幀共用同一個鏡頭：${cams} 種`);
  // 切鏡：包一層 state 讀子幀的時間，必須全部留在該幀所屬的鏡頭內
  const [A, B] = await mb.evaluate(async () => (await (await fetch('/scenes/chaotic_era/timeline.json')).json()).meta.shots);
  for (const [f, [lo, hi]] of [[A[1], A], [B[0], B]]) {
    const seen = await mb.evaluate((f) => { const d = window.trisolaris.debug, out = [], o = d.sky.update;
      d.sky.update = function (s, c) { out.push(s.frame); return o.call(this, s, c); };
      window.trisolaris.renderFrame(f); d.sky.update = o; return out; }, f);
    check(seen.length >= 5 && seen.every((x) => x >= lo && x <= hi), `f${f} 子幀留在鏡頭 [${lo}, ${hi}]：${seen.map((x) => x.toFixed(2)).join(' ')}`);
  }
  await mb.close();
  const live = await open('frame=640&mb=8');
  const s = await live.evaluate(() => { const d = window.trisolaris.debug; return { dof: d.dof, mb: d.MB }; });
  check(s.dof === null && s.mb === 1, `互動模式沒有景深與運動模糊：dof ${s.dof}、MB ${s.mb}`);
  await live.close();
}
check(errors.length === 0, `主控台無錯誤 ${errors.slice(0, 3).join(' | ')}`);
await browser.close();
console.log(fails ? `=== ${fails} FAIL ===` : '=== all pass ===');
process.exit(fails ? 1 : 0);
