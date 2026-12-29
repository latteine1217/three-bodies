// 人列計算機「電影感升級」顏色、軍陣與標註的回歸測試（hc-look-color；需先開 vite dev server）。
// 每一段都能抓到升級前的問題（以升級前的程式跑會 FAIL）：
//   sat      高空鏡頭沒有高飽和的大色塊（舊版：顯示陣列進度條是整塊純綠，v6 70 s）
//   white    高空翻旗時白旗不過曝
//   green    高空鏡（62~82 s、112~120 s）沒有綠色塊；警報的紅不是大面積平塗（hc-v8-assets）
//   crisp    標註的銳利度：貼圖與畫布 1:1，record（mb 8、景深、bloom、色散、沙塵）下與關閉後製時逐像素相同（hc-v8-assets）
//   persons  每人的身高 ±5%、朝向 ±8°（顯示陣列的大旗身體 ±4°）：分布、確定性、近景網格與遠景代理一致（hc-v8-assets）
//   jitter   軍陣微擾：同一格兩次結果相同、舉起程度有差異、不超出 1（旗面不出格）
//   display  顯示陣列是點陣螢幕：沒有大面積實心圖形、內容隨時間變化
//   labels   標註沒有實心底框、依場景時間淡入淡出
//   dust     騎兵揚塵只在奔馳時出現；不在未跑過的路段生成、跨奔馳門檻不突現突滅、高空鏡頭不畫（review-hc-look-color）
//   cloth    華蓋與旗的背光透光強度 ≈ 正面漫射的 0.2 倍（review：曾漏乘 RECIPROCAL_PI，實為 0.63 倍）
// 用法：HC_URL=http://localhost:5173/ node scripts/test_hc_look.mjs [section ...]
import { chromium } from 'playwright';

const URL0 = (process.env.HC_URL ?? 'http://localhost:5173/').replace(/\/?$/, '/');
const only = process.argv.slice(2);
const run = (s) => only.length === 0 || only.includes(s);
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };
const errors = [];
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const W = 960, H = 540;
const page = await browser.newPage({ viewport: { width: W, height: H } });
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
await page.goto(`${URL0}?scene=human_computer&record&w=${W}&h=${H}`);
await page.waitForFunction(() => document.body.classList.contains('ready') || window.__fail, null, { timeout: 240000 });
const HALF = 3240;

// record 模式算第 f 幀；cam 給定時覆寫鏡頭（shots.place），回傳 canvas 的 RGBA 像素
async function frame(f, cam, pg = page) {
  return pg.evaluate(async ([f, cam]) => {
    const d = window.trisolaris.debug;
    if (!d.shots.__place) d.shots.__place = d.shots.place;
    d.shots.place = cam ? (c) => { c.position.set(...cam.pos); c.fov = cam.fov ?? 50; c.updateProjectionMatrix(); c.lookAt(...cam.look); }
      : d.shots.__place;
    window.trisolaris.renderFrame(f);
    const gl = d.renderer.getContext(), sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    const a = new Uint8Array(sz.x * sz.y * 4);
    gl.readPixels(0, 0, sz.x, sz.y, gl.RGBA, gl.UNSIGNED_BYTE, a);
    d.shots.place = d.shots.__place;
    return Array.from(a);
  }, [f, cam ?? null]);
}

// ---------------------------------------------------------------- 飽和度
if (run('sat')) {
  console.log('=== 高空鏡頭沒有高飽和的大色塊（v6 70 s 的純綠模組＝顯示陣列進度條）===');
  // 彩度 = max − min（sRGB 8 位元）：HSV 的 S 在暗處失真（黃土地面 (101, 83, 48) 的 S = 0.52，與舊版的純綠 (92, 144, 71) 的 0.51
  // 相同），彩度則分得開（地面 ~53、舊版純綠 ~73、新的磷光綠 ~39）。高彩度像素 = 彩度 ≥ 64；比例門檻 0.3%。
  // 塵土的橘褐另計：這條檢查防的是亮綠的顯示陣列與過豔的旗子，但塵天本身就是高彩度的橘褐——電視劇劇照 6、8、10 有
  // 14%、68%、55% 的像素彩度 ≥ 64，色相第 5~95 百分位各為 23.5~30.0°、25.3~35.5°、21.3~31.9°。只豁免三張的聯集 21~36°，
  // 其他色相（紅、黃、綠、藍）照舊計入 0.3%。
  // 豁免的暖色另有上限，取三張劇照裡最橘的劇照 8：全畫面彩度的中位數 ≤ 68、暖色且彩度 ≥ 90 的像素 ≤ 4.3%
  const HUE = [21, 36], MED = 68, HOT = 4.3;
  // 暖光下黃、橘旗的色相也落在豁免區間。三個空拍機位（aerial）畫面裡沒有天空，不需要豁免：另限不分色相、彩度 ≥ 64 的像素 < 3%
  // （現況 0.9~1.3%；內存黃旗換回 v6 是 9.4%、顯示陣列換成亮橘是 3.4%）
  const ALL = 3;
  // 只看畫面上方 85%：v6 機位的下緣是城樓（朱漆柱是建築本色，不在此限）。片中鏡頭與 v6 70 s 的舊機位（進度條時段）
  const views = [
    { name: 'v6 70 s 機位（進度條 T = 17）', f: 2071, cam: { pos: [0, 95, HALF + 130], look: [0, 0, HALF - 380], fov: 50 } },
    { name: '進度條空拍（500 m）', aerial: true, f: 2071, cam: { pos: [-1200, 500, HALF + 300], look: [-1200, 0, HALF - 400], fov: 50 } },
    { name: '顯示陣列運算中空拍（500 m）', aerial: true, f: 3451, cam: { pos: [-1200, 500, HALF + 300], look: [-1200, 0, HALF - 400], fov: 50 } },
    { name: '內存空拍（300 m，運算中）', aerial: true, f: 3300, cam: { pos: [-1700, 300, 1900], look: [-1700, 0, 1500], fov: 50 } },
    { name: '鏡頭 progress（幀 2101）', f: 2101 },
    { name: '鏡頭 finale（幀 3511）', f: 3511 },
  ];
  const chroma = (a) => {
    const hist = new Uint32Array(256);
    let n = 0, all = 0, hi = 0, hot = 0;
    for (let k = Math.floor(0.15 * H) * W * 4; k < a.length; k += 4) {   // readPixels 由下往上：跳過下緣 15%
      const R = a[k], G = a[k + 1], B = a[k + 2], mx = Math.max(R, G, B), c = mx - Math.min(R, G, B);
      n++; hist[c]++;
      if (c < 64) continue;
      all++;
      const h = 60 * (mx === R ? ((G - B) / c + 6) % 6 : mx === G ? (B - R) / c + 2 : (R - G) / c + 4);
      if (h < HUE[0] || h > HUE[1]) hi++; else if (c >= 90) hot++;
    }
    let med = 0;
    for (let s = hist[0]; s < n / 2;) s += hist[++med];
    return { all: 100 * all / n, pct: 100 * hi / n, med, hot: 100 * hot / n };
  };
  for (const v of views) {
    const a = await frame(v.f, v.cam);
    const { all, pct, med, hot } = chroma(a);
    check(pct < 0.3, `${v.name}：塵土色相以外的高彩度像素（max − min ≥ 64）${pct.toFixed(3)}%（< 0.3%）`);
    check(med <= MED && hot <= HOT, `${v.name}：塵土不過橘，彩度中位數 ${med}（≤ ${MED}）、暖色且彩度 ≥ 90 的像素 ${hot.toFixed(2)}%（≤ ${HOT}%）`);
    if (v.aerial) check(all < ALL, `${v.name}：不分色相、彩度 ≥ 64 的像素 ${all.toFixed(2)}%（< ${ALL}%）`);
  }

  // 反例：換掉送到瀏覽器的原始碼裡的顏色，確認這條檢查仍擋得住（豁免塵土色相之後不可變成擺設）
  console.log('=== 反例：亮綠或亮橘的顯示陣列、v6 的紅旗與黃旗（逐色）、過橘的天空都要被抓到 ===');
  const negatives = [
    { name: '顯示陣列的進度條換回 v6 的亮綠', file: 'army.js', subs: [[/C_PAPER = vec3\([^)]*\)/, 'C_PAPER = vec3(0.07, 0.40, 0.05)']], v: views[1], hit: (r) => r.pct >= 0.3 },
    { name: '顯示陣列的進度條換成亮橘', file: 'army.js', subs: [[/C_PAPER = vec3\([^)]*\)/, 'C_PAPER = vec3(0.60, 0.30, 0.05)']], v: views[1], hit: (r) => r.all >= ALL },
    { name: '只把內存的紅旗換回 v6', file: 'army.js', subs: [[/C_RED = vec3\([^)]*\)/, 'C_RED = vec3(0.50, 0.035, 0.025)']], v: views[3], hit: (r) => r.pct >= 0.3 },
    { name: '只把內存的黃旗換回 v6', file: 'army.js', subs: [[/C_YELLOW = vec3\([^)]*\)/, 'C_YELLOW = vec3(0.62, 0.42, 0.03)']], v: views[3], hit: (r) => r.all >= ALL },
    { name: '天空與霾的藍色分量減半（過橘）', file: 'sky_hc.js', v: views[4], hit: (r) => r.med > MED || r.hot > HOT,
      subs: [[/uSkyGain \* mix\(vec3\(([^)]*)\), vec3\(([^)]*)\), w\)/, 'uSkyGain * vec3(1.0, 1.0, 0.5) * mix(vec3($1), vec3($2), w)']] },
  ];
  for (const g of negatives) {
    const pg = await browser.newPage({ viewport: { width: W, height: H } });
    let applied = 0;
    await pg.route((u) => u.pathname.endsWith(`/human_computer/${g.file}`), async (route) => {
      const res = await route.fetch();
      let body = await res.text();
      for (const [re, to] of g.subs) if (re.test(body)) { body = body.replace(re, to); applied++; }
      await route.fulfill({ response: res, body });
    });
    await pg.goto(`${URL0}?scene=human_computer&record&w=${W}&h=${H}`);
    await pg.waitForFunction(() => document.body.classList.contains('ready') || window.__fail, null, { timeout: 240000 });
    const r = chroma(await frame(g.v.f, g.v.cam, pg));
    await pg.close();
    check(applied === g.subs.length && g.hit(r), `${g.name}（${g.v.name}）會被抓到：不分色相 ${r.all.toFixed(2)}%、其他色相 ${r.pct.toFixed(2)}%、彩度中位數 ${r.med}、≥ 90 的暖色 ${r.hot.toFixed(2)}%（替換 ${applied}/${g.subs.length} 處）`);
  }
}

// ---------------------------------------------------------------- 高空的亮綠、警報的紅
if (run('green')) {
  console.log('=== 高空鏡沒有綠色塊、警報的紅不是大面積平塗（v7 1:14、1:56 的磷光綠；78 s 整片紅旗）===');
  // 綠：色相 70°~170°、HSV 飽和度 > 0.2 且明度 > 0.15（v7 的綠在沙塵與日光下 S 只有 0.35~0.45，用 S > 0.5 抓不到）；
  // 另照驗收條件算 S > 0.5。紅：色相 < 20° 或 > 340°、S > 0.5、明度 > 0.45（待命軍陣的褐色更暗）；
  // 門檻 18%：v8 最多 11.5%（幀 2380），v7 整片紅旗 24~27.5%
  for (const f of [1861, 2011, 2101, 2221, 2380, 2461, 3361, 3421, 3481, 3571]) {
    const a = await frame(f);
    let g = 0, g5 = 0, r = 0;
    for (let k = 0; k < a.length; k += 4) {
      const R = a[k], G = a[k + 1], B = a[k + 2], mx = Math.max(R, G, B), c = mx - Math.min(R, G, B);
      if (c === 0) continue;
      const S = c / mx, h = 60 * (mx === R ? ((G - B) / c + 6) % 6 : mx === G ? (B - R) / c + 2 : (R - G) / c + 4);
      if (h > 70 && h < 170) { if (S > 0.2 && mx > 38) g++; if (S > 0.5) g5++; }
      if ((h < 20 || h > 340) && S > 0.5 && mx > 115) r++;
    }
    const pc = (n) => 100 * n / (a.length / 4);
    check(pc(g) < 0.1 && pc(g5) < 0.1, `幀 ${f}：綠色像素 ${pc(g).toFixed(3)}%、其中 S > 0.5 的 ${pc(g5).toFixed(3)}%（都 < 0.1%）`);
    check(pc(r) < 18, `幀 ${f}：飽和紅 ${pc(r).toFixed(1)}%（< 18%）`);
  }
}

// ---------------------------------------------------------------- 每人的身高與朝向
if (run('persons')) {
  console.log('=== 每人的身高、朝向：分布、確定性、近遠景一致 ===');
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug, C = await import('/src/scenes/human_computer/components.js');
    const pick = (key) => {
      const [, x0, y0, x1, y1] = C.REGIONS.find((q) => q[0] === key), out = [];
      for (let k = 0; out.length < 1024; k++) {
        const i = x0 * 300 + (k * 7919) % ((x1 - x0 + 1) * 300), j = y0 * 300 + (k * 104729) % ((y1 - y0 + 1) * 300);
        if (d.grid.occupied(i, j) && C.componentAt(i, j) === C.ID[key]) out.push([i, j]);
      }
      return out;
    };
    const probe = (cells) => { const o = []; for (let k = 0; k < cells.length; k += 256) o.push(...d.army.probe(d.renderer, cells.slice(k, k + 256), { time: 100, start: 40 })); return o; };
    const st = (v) => { const m = v.reduce((a, b) => a + b, 0) / v.length;
      return { min: Math.min(...v), max: Math.max(...v), mean: m, sd: Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) }; };
    const out = {};
    for (const key of ['disk', 'alu', 'display']) {
      const cells = pick(key), a = probe(cells), b = probe(cells), deg = 180 / Math.PI;
      out[key] = { scale: st(a.map((x) => x.scale)), yaw: st(a.map((x) => x.yaw * deg)), head: st(a.map((x) => x.headYaw * deg)),
        same: a.every((x, k) => x.scale === b[k].scale && x.yaw === b[k].yaw && x.headYaw === b[k].headYaw) };
    }
    return out;
  });
  const f2 = (s) => `${s.min.toFixed(3)}~${s.max.toFixed(3)}（標準差 ${s.sd.toFixed(3)}）`;
  for (const [key, zh, lim] of [['disk', '文士', 8], ['alu', '運算器士兵', 8]]) {
    const { scale, yaw, head, same } = r[key];
    // 均勻分布的標準差 = 半幅 / √3
    check(same && scale.min >= 0.95 && scale.max <= 1.05 && scale.sd > 0.025, `${zh}身高 ${f2(scale)}，在 0.95~1.05 內、兩次相同`);
    check(yaw.min >= -lim && yaw.max <= lim && yaw.sd > 0.5 * lim, `${zh}身體朝向 ${f2(yaw)}°，在 ±${lim.toFixed(0)}° 內`);
    check(head.min >= -8 && head.max <= 8 && head.sd > 4, `${zh}頭部朝向 ${f2(head)}°，在 ±8° 內`);
  }
  check(r.display.yaw.min >= -4.02 && r.display.yaw.max <= 4.02, `顯示陣列身體朝向 ${f2(r.display.yaw)}°，在 ±4° 內（大旗要相接）`);
  check(r.display.scale.min === 1 && r.display.scale.max === 1, '顯示陣列（大旗）不縮放');
  // 近遠景一致：同一群文士（鏡頭前方窗口內）分別以近景網格與遠景代理畫，比每個人的肩高。做法：正對一排人、
  // 由深度取出這一排，量離每人中線 0.19 m 處最高的像素（避開頭；太靠畫面兩側時斜看會看到頭，只取中間 10 人）。網格的肩是斜的、代理是平頂圓柱，兩者差一個常數，看的是逐人的差
  const h = await page.evaluate(() => {
    const d = window.trisolaris.debug, T = d.THREE, U = d.army.U, S = 1.2, H = 3240;
    const place = d.shots.place, i0 = 2963, n = 10, D = 10;   // 硬碟部件（9, 16）最南一排；鏡頭在它南邊 10 m 的通道裡（通道寬 12 m，中間沒有人）
    const row = 4810, zr = H - (row + 0.5) * S, xm = -H + (i0 + n / 2) * S;
    d.shots.place = (c) => { c.position.set(xm, 1.7, zr + D); c.fov = 40; c.updateProjectionMatrix(); c.lookAt(xm, 1.7, zr); };
    window.trisolaris.renderFrame(3181);
    const cam = d.camera, W = 1920, Hh = 1080, rt = new T.WebGLRenderTarget(W, Hh, { depthTexture: new T.DepthTexture(W, Hh, T.FloatType) });
    const q = new T.Mesh(new T.PlaneGeometry(2, 2), new T.ShaderMaterial({ uniforms: { t: { value: rt.depthTexture } }, depthTest: false,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: 'uniform sampler2D t; void main() { gl_FragColor = vec4(texelFetch(t, ivec2(gl_FragCoord.xy), 0).r); }' }));
    q.frustumCulled = false;
    const rf = new T.WebGLRenderTarget(W, Hh, { type: T.FloatType }), win = U.uWin.value.clone(), hi = U.uWinHi.value.clone();
    // 最前排的人：深度換成距離，離鏡頭平面 D − 0.7 ~ D + 0.6 m 的像素（後一排在 D + 1.2 m）
    const tops = (near) => {
      if (near) { U.uWin.value.copy(win); U.uWinHi.value.copy(hi); } else { U.uWin.value.w = 0; U.uWinHi.value.w = 0; }
      U.uLod.value = near ? -1 : 0;
      const vis = d.scene.children.map((o) => o.visible);
      d.scene.children.forEach((o) => { o.visible = near ? o === d.army.near : o === d.army.far; });
      d.renderer.setRenderTarget(rt); d.renderer.clear(); d.renderer.render(d.scene, cam);
      d.renderer.setRenderTarget(rf); d.renderer.render(q, cam); d.renderer.setRenderTarget(null);
      d.scene.children.forEach((o, k) => { o.visible = vis[k]; });
      const px = new Float32Array(W * Hh * 4); d.renderer.readRenderTargetPixels(rf, 0, 0, W, Hh, px);
      const out = [], v = new T.Vector3();
      for (let a = 0; a < n; a++) {
        const x = -H + (i0 + a + 0.5) * S;
        v.set(x, 1.0, zr).project(cam);
        const cx = Math.round((v.x + 1) / 2 * W), ppm = Hh / 2 / Math.tan(cam.fov * Math.PI / 360) / D;
        let top = -1;   // 肩高：離中線 0.19 m 處（頭、髮髻之外）最高的像素
        for (const sx of [-1, 1]) for (let y = Hh - 1; y > 0; y--) {
          const z = px[(y * W + cx + sx * Math.round(0.19 * ppm)) * 4] * 2 - 1, dist = 2 * cam.near * cam.far / (cam.far + cam.near - z * (cam.far - cam.near));
          if (dist > D - 0.7 && dist < D + 0.6) { top = Math.max(top, y / ppm); break; }
        }
        out.push(top);
      }
      return out;
    };
    const a = tops(true), b = tops(false), cells = Array.from({ length: n }, (_, k) => [i0 + k, row]);
    U.uWin.value.copy(win); U.uWinHi.value.copy(hi); U.uLod.value = -1; d.shots.place = place;
    return { a, b, s: d.army.probe(d.renderer, cells).map((x) => x.scale), occ: cells.every(([i, k]) => d.grid.occupied(i, k)) };
  });
  const corr = (x, y) => { const m = (v) => v.reduce((p, q) => p + q, 0) / v.length, mx = m(x), my = m(y);
    let a = 0, b = 0, c = 0; x.forEach((v, k) => { a += (v - mx) * (y[k] - my); b += (v - mx) ** 2; c += (y[k] - my) ** 2; }); return a / Math.sqrt(b * c); };
  const dif = h.a.map((v, k) => v - h.b[k]), mean = dif.reduce((p, q) => p + q, 0) / dif.length;
  const worst = Math.max(...dif.map((v) => Math.abs(v - mean)));
  check(h.occ && corr(h.a, h.s) > 0.95 && corr(h.b, h.s) > 0.95,
    `同一排 ${h.a.length} 名文士的肩高與身高倍率的相關係數：近景網格 ${corr(h.a, h.s).toFixed(3)}、遠景代理 ${corr(h.b, h.s).toFixed(3)}（> 0.95）`);
  check(worst < 0.03, `近景與遠景的逐人肩高差（扣除常數 ${(100 * mean).toFixed(1)} cm）最大 ${(100 * worst).toFixed(1)} cm（< 3 cm；身高差範圍 ±7 cm）`);
}

// ---------------------------------------------------------------- 遠景代理不自我遮蔽（review-hc-v8-assets Finding 1）
if (run('persons')) {
  console.log('=== 顯示陣列的遠景代理：頭頂、肩不落在自己的影子裡 ===');
  // 最南一排（j = 10，南邊是空的通道，太陽在西南，沒有人能投影到它），待命、全 DDA 幾何模式，從南邊俯看。
  // 陰影代理若用 personScale 而畫出來的人不縮放，倍率 > 1.02 的人頭頂與肩整個變黑
  const r = await page.evaluate(() => {
    const d = window.trisolaris.debug, U = d.army.U, S = 1.2, H = 3240, n = 24, row = 10, i0 = 1520;
    const place = d.shots.place, zr = H - (row + 0.5) * S, xm = -H + (i0 + n / 2) * S;
    d.shots.place = (c) => { c.position.set(xm, 8, zr + 18); c.fov = 45; c.updateProjectionMatrix(); c.lookAt(xm, 1.5, zr); };
    window.trisolaris.renderFrame(100);
    U.uWin.value.w = 0; U.uWinHi.value.w = 0; U.uLod.value = 0;
    d.composer.render();
    const gl = d.renderer.getContext(), sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2()), v = new d.THREE.Vector3(), px = new Uint8Array(4);
    const lum = (x, y, z) => { v.set(x, y, z).project(d.camera);
      gl.readPixels(Math.floor((v.x + 1) / 2 * sz.x), Math.floor((v.y + 1) / 2 * sz.y), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return 0.2126 * px[0] + 0.7152 * px[1] + 0.0722 * px[2]; };
    const cells = Array.from({ length: n }, (_, k) => [i0 + k, row]);
    const out = cells.map(([i]) => { const x = -H + (i + 0.5) * S; return { head: lum(x, 1.70, zr + 0.06), sh: (lum(x - 0.17, 1.45, zr) + lum(x + 0.17, 1.45, zr)) / 2 }; });
    U.uLod.value = -1; d.shots.place = place;
    const pr = d.army.probe(d.renderer, cells);
    return out.map((o, k) => ({ ...o, s: pr[k].rawScale, ok: pr[k].kind === 1 && pr[k].occ }));
  });
  const avg = (k, f) => { const v = r.filter((x) => f(x.s)).map((x) => x[k]); return { n: v.length, m: v.reduce((a, b) => a + b, 0) / v.length }; };
  for (const [k, zh] of [['head', '頭頂'], ['sh', '肩頂']]) {
    const hi = avg(k, (s) => s > 1.02), lo = avg(k, (s) => s < 1);
    check(r.every((x) => x.ok) && hi.n >= 4 && lo.n >= 4 && hi.m > 0.7 * lo.m,
      `${zh}亮度：倍率 > 1.02 的 ${hi.n} 人 ${hi.m.toFixed(1)}、倍率 < 1 的 ${lo.n} 人 ${lo.m.toFixed(1)}（前者應 > 後者的 70%）`);
  }
}

// ---------------------------------------------------------------- 白旗不過曝
if (run('white')) {
  console.log('=== 高空翻旗時白旗不過曝（米白 0.75, 0.72, 0.65、粗糙度 ≥ 0.85）===');
  const r = await page.evaluate(() => {
    const U = window.trisolaris.debug.army.U;
    return { w: U.uWhite.value.toArray(), rough: U.uRough.value[4] };
  });
  check(Math.max(...r.w) <= 0.76 && r.rough >= 0.85, `白旗反照率 [${r.w.map((v) => v.toFixed(2))}]（≤ 0.76）、粗糙度 ${r.rough}（≥ 0.85）`);
  // 運算器（全陣翻旗最快）上方：順光（太陽在鏡頭後方）時白旗最亮
  const views = [
    { name: '運算器 120 m', f: 3000, cam: { pos: [-360, 120, 520], look: [-360, 0, 360], fov: 50 } },
    { name: '運算器 30 m', f: 3000, cam: { pos: [-360, 30, 400], look: [-360, 0, 360], fov: 50 } },
  ];
  for (const v of views) {
    const a = await frame(v.f, v.cam);
    let hot = 0;
    for (let k = 0; k < a.length; k += 4) if (Math.max(a[k], a[k + 1], a[k + 2]) >= 250) hot++;
    const pct = 100 * hot / (a.length / 4);
    check(pct < 0.1, `${v.name}：≥ 250 的像素 ${pct.toFixed(3)}%（< 0.1%）`);
  }
}

// ---------------------------------------------------------------- 軍陣微擾
if (run('jitter')) {
  console.log('=== 軍陣微擾：決定性、舉起程度有差異、不超出格子 ===');
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug;
    const C = await import('/src/scenes/human_computer/components.js');
    const cells = [];
    for (let k = 0; cells.length < 1024 && k < 40000; k++) {
      const i = 1800 + ((k * 7919) % 1800), j = 1800 + ((k * 104729) % 1800);   // 快取、CPU 一帶
      if (d.grid.occupied(i, j) && C.componentAt(i, j) !== C.ID.display) cells.push([i, j]);
    }
    const at = { time: 60, start: 40 };
    const once = async () => { const out = []; for (let k = 0; k < cells.length; k += 256) out.push(...d.army.probe(d.renderer, cells.slice(k, k + 256), at)); return out; };
    const a = await once(), b = await once();
    let same = true, raised = 0, part = 0, over = 0;
    a.forEach((x, k) => {
      if (x.fl[0] !== b[k].fl[0] || x.fl[1] !== b[k].fl[1]) same = false;
      const f = Math.max(...x.fl);
      if (f > 1 + 1e-6) over++;
      if (x.kind === 0 && f > 0.5) { raised++; if (f < 0.99) part++; }
    });
    return { n: a.length, same, raised, part, over };
  });
  check(r.same, `同一格兩次取樣結果相同（${r.n} 格）`);
  check(r.over === 0, `舉起程度都 ≤ 1（旗面不出格）：超出 ${r.over}`);
  const pct = 100 * r.part / Math.max(r.raised, 1);
  check(r.raised > 200 && pct > 20 && pct < 50, `舉旗的 ${r.raised} 人中 ${pct.toFixed(1)}% 舉不到頂（20~50%，打破複製感）`);
}

// ---------------------------------------------------------------- 顯示陣列
if (run('display')) {
  console.log('=== 顯示陣列是點陣螢幕：沒有大面積實心圖形、內容隨時間變化 ===');
  // 取樣：每 5 格一點（1080 × 120）。實心圖形 = 某點起 40 × 40 格（9 × 9 個取樣點）全部舉旗。
  // 點陣字的一點 ≤ 24 格且字形沒有 2 × 2 的實心塊、太陽圓點直徑 52 格（內接正方形 37 格）、狀態燈高 36 格，都不構成；
  // 舊版的實心圓、菱形（半徑 30~44 格）會
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug;
    const NX = 1080, NY = 120, ST = 5;
    const cells = [];
    for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) cells.push([x * ST + 2, y * ST + 2]);
    const grab = async (at) => {
      const lit = new Uint8Array(cells.length);
      for (let k = 0; k < cells.length; k += 256) {
        const out = d.army.probe(d.renderer, cells.slice(k, k + 256), at);
        out.forEach((x, m) => { lit[k + m] = x.kind === 1 && x.fl[0] > 0.5 ? 1 : 0; });
      }
      return lit;
    };
    const res = [];
    let prev = null;
    for (const T of [40, 41, 60]) {
      const lit = await grab({ time: 100 + T, start: 100 });
      let n = 0, solid = 0;
      for (let y = 0; y + 8 < NY; y++) for (let x = 0; x + 8 < NX; x++) {
        if (!lit[y * NX + x]) continue;
        let all = true;
        for (let b = 0; b < 9 && all; b++) for (let a = 0; a < 9 && all; a++) if (!lit[(y + b) * NX + x + a]) all = false;
        if (all) solid++;
      }
      for (const v of lit) n += v;
      let diff = 0, uni = 0;
      if (prev) for (let k = 0; k < lit.length; k++) { if (lit[k] || prev[k]) uni++; if (lit[k] !== prev[k]) diff++; }
      res.push({ T, lit: n / lit.length, solid, change: prev ? diff / Math.max(uni, 1) : null });
      prev = lit;
    }
    return res;
  });
  for (const x of r) {
    check(x.lit > 0.02 && x.solid === 0, `運算中 T = ${x.T} s：亮點 ${(100 * x.lit).toFixed(1)}%（> 2%）、40 × 40 格的實心塊 ${x.solid} 處（= 0）`);
    if (x.change !== null) check(x.change > 0.05, `T = ${x.T} s 與前一張相比 ${(100 * x.change).toFixed(1)}% 的亮點改變（> 5%）`);
  }
}

// ---------------------------------------------------------------- 標註
if (run('labels')) {
  console.log('=== 標註：沒有實心底框、依場景時間淡入淡出 ===');
  const r = await page.evaluate(() => {
    const d = window.trisolaris.debug;
    // 標籤貼圖左右緣內側、半高處（字與色塊之外、避開上下細線與舊版的圓角）的不透明度：極淡底 ≤ 0.15
    let maxA = 0;
    for (const it of d.labels.items) {
      const cv = it.mesh.material.map.image, cx = cv.getContext('2d');
      for (const [x, y] of [[3, cv.height >> 1], [cv.width - 4, cv.height >> 1]]) maxA = Math.max(maxA, cx.getImageData(x, y, 1, 1).data[3] / 255);
    }
    const fades = [];
    for (const t of [114.0, 114.7, 117, 119.3, 120]) {
      window.trisolaris.renderFrame(Math.round(t * 30) + 1);
      fades.push({ t, fade: d.labels.fade, shown: d.labels.shown });
    }
    return { maxA, fades };
  });
  check(r.maxA <= 0.15, `標籤底色不透明度 ${r.maxA.toFixed(2)}（≤ 0.15，舊版實心框 0.78）`);
  const f = Object.fromEntries(r.fades.map((x) => [x.t, x]));
  check(f[114].fade === 0 && f[120].fade === 0, `標籤窗外不畫（114.0 s：${f[114].fade}、120 s：${f[120].fade}）`);
  check(f[114.7].fade > 0 && f[114.7].fade < 1 && f[119.3].fade > 0 && f[119.3].fade < 1,
    `淡入淡出中（114.7 s：${f[114.7].fade?.toFixed(2)}、119.3 s：${f[119.3].fade?.toFixed(2)}，介於 0 與 1）`);
  check(f[117].fade === 1 && f[117].shown > 5, `窗內全亮（117 s：不透明度 ${f[117].fade}、畫出 ${f[117].shown} 個）`);
}

// ---------------------------------------------------------------- 標註的銳利度
if (run('crisp')) {
  console.log('=== 標註銳利：1:1 貼圖、後製與運動模糊都不影響 ===');
  const p2 = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  p2.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  await p2.goto(`${URL0}?scene=human_computer&record&w=1920&h=1080&mb=8`);
  await p2.waitForFunction(() => document.body.classList.contains('ready') || window.__fail, null, { timeout: 240000 });
  const r = await p2.evaluate(() => {
    const d = window.trisolaris.debug, T = d.THREE, gl = d.renderer.getContext(), W = 1920, H = 1080, out = [];
    const read = () => { const a = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, a); return a; };
    for (const f of [2101, 3511]) {   // 70 s、117 s：標籤不透明度 1
      window.trisolaris.renderFrame(f);
      const full = read(), its = d.labels.items.filter((it) => it.mesh.visible);
      // 關閉運動模糊、景深、bloom、色散，同一個鏡頭重畫（背景亮度相同，梯度才可比）
      const dof = d.dof.enabled, disp = d.lens.uniforms.uDispersion.value;
      d.dof.enabled = d.bloom.enabled = false; d.lens.uniforms.uDispersion.value = 0;
      d.composer.render(); d.labels.render(d.renderer, d.camera);
      const bare = read();
      d.dof.enabled = dof; d.bloom.enabled = true; d.lens.uniforms.uDispersion.value = disp;
      const L = (a, x, y) => { const k = (y * W + x) * 4; return 0.2126 * a[k] + 0.7152 * a[k + 1] + 0.0722 * a[k + 2]; };
      // 字框內的邊緣梯度：相鄰像素亮度差最大的 5% 的平均（字緣）；字芯（貼圖 α = 1、近白）的像素兩邊應完全相同
      const grad = (a) => { const g = []; for (const it of its) { const p = it.mesh.position;
        for (let y = p.y + 3; y < p.y + it.h - 3; y++) for (let x = p.x + 3; x < p.x + it.w - 4; x++) g.push(Math.abs(L(a, x + 1, y) - L(a, x, y))); }
        g.sort((x, y) => y - x); const n = Math.round(g.length * 0.05); return g.slice(0, n).reduce((x, y) => x + y, 0) / n; };
      let core = 0, diff = 0, ratio = true;
      for (const it of its) {
        const cv = it.mesh.material.map.image, im = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, p = it.mesh.position;
        if (cv.width !== it.w || cv.height !== it.h || p.x % 1 || p.y % 1 || it.mesh.material.map.magFilter !== T.NearestFilter) ratio = false;
        for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
          const k = (y * cv.width + x) * 4;
          if (im[k + 3] !== 255 || im[k] < 220) continue;
          const q = ((p.y + cv.height - 1 - y) * W + p.x + x) * 4;
          core++;
          if (Math.max(...[0, 1, 2].map((c) => Math.abs(full[q + c] - im[k + c]))) > 2) diff++;
        }
      }
      out.push({ f, n: its.length, ratio, core, diff, gf: grad(full), gb: grad(bare) });
    }
    return out;
  });
  for (const x of r) {
    check(x.n > 4 && x.ratio, `幀 ${x.f}：${x.n} 個標籤的貼圖與畫布像素 1:1、對齊整數像素、最近點取樣`);
    check(x.core > 500 && x.diff === 0, `幀 ${x.f}（mb 8、後製全開）：字芯 ${x.core} 像素與貼圖原色不同的 ${x.diff}（= 0）`);
    check(Math.abs(x.gf / x.gb - 1) < 0.05, `幀 ${x.f}：字緣梯度 後製全開 ${x.gf.toFixed(1)}、關閉 ${x.gb.toFixed(1)}（差 < 5%）`);
  }
  await p2.close();
  // 非整數 devicePixelRatio、除不盡的視窗邊長（畫布 1603 × 903）：只畫標籤，字芯逐像素等於貼圖、
  // 每個框的上緣細線的長度等於貼圖寬（偏離格線時最近點取樣會重複或漏掉一行）（review-hc-v8-assets Finding 4）
  const p3 = await browser.newPage({ viewport: { width: 1283, height: 723 }, deviceScaleFactor: 1.25 });
  p3.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  await p3.goto(`${URL0}?scene=human_computer&frame=3511`);
  await p3.waitForFunction(() => document.body.classList.contains('ready') || window.__fail, null, { timeout: 240000 });
  const q = await p3.evaluate(() => {
    const d = window.trisolaris.debug, gl = d.renderer.getContext(), sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    window.trisolaris.renderFrame(3511);
    d.renderer.setRenderTarget(null); d.renderer.clear();
    // 引出線與錨點不畫：別的標籤的引線可能緊貼框的右緣，會被算進框寬
    for (const o of d.labels.items[0].mesh.parent.children) if (!o.isMesh) o.visible = false;
    d.labels.setVisible(true, 1); d.labels.render(d.renderer, d.camera);
    const a = new Uint8Array(sz.x * sz.y * 4); gl.readPixels(0, 0, sz.x, sz.y, gl.RGBA, gl.UNSIGNED_BYTE, a);
    let core = 0, diff = 0, n = 0, wide = 0;
    for (const it of d.labels.items) {
      if (!it.mesh.visible) continue;
      n++;
      // 標籤左下角的畫布像素：由網格位置與標籤相機的範圍求得，與 labels.js 用什麼座標單位無關
      const cv = it.mesh.material.map.image, im = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, k0 = it.w / cv.width;
      const x0 = Math.round(it.mesh.position.x / k0), y0 = Math.round(it.mesh.position.y / k0);
      const lit = (x) => a[((y0 + cv.height - 1) * sz.x + x) * 4] > 40;
      let e0 = x0 + (cv.width >> 1), e1 = e0;
      while (lit(e0 - 1)) e0--;
      while (lit(e1 + 1)) e1++;
      if (e1 - e0 + 1 !== cv.width) wide++;
      for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
        const k = (y * cv.width + x) * 4, m = ((y0 + cv.height - 1 - y) * sz.x + x0 + x) * 4;
        if (im[k + 3] !== 255 || im[k] < 220) continue;
        core++;
        if (Math.max(...[0, 1, 2].map((c) => Math.abs(a[m + c] - im[k + c]))) > 2) diff++;
      }
    }
    return { w: sz.x, h: sz.y, n, core, diff, wide };
  });
  check(q.w === 1603 && q.h === 903 && q.n > 4 && q.core > 500 && q.diff === 0 && q.wide === 0,
    `1283 × 723、devicePixelRatio 1.25（畫布 ${q.w} × ${q.h}）：${q.n} 個標籤、字芯 ${q.core} 像素與貼圖不同的 ${q.diff}（= 0）、框寬不等於貼圖寬的 ${q.wide} 個（= 0）`);
  await p3.close();
}

// ---------------------------------------------------------------- 揚塵
if (run('dust')) {
  console.log('=== 騎兵揚塵只在奔馳時出現 ===');
  // 同一個機位（cavalry 鏡頭的起點：南北主幹內）、三個時刻
  const r = await page.evaluate(() => {
    const d = window.trisolaris.debug, out = [];
    const place = d.shots.place;
    d.shots.place = (c) => { c.position.set(0, 4.5, 300); c.fov = 50; c.updateProjectionMatrix(); c.lookAt(0, 2, 380); };
    for (const [name, f] of [['待命（40 s）', 1201], ['熱啟動奔馳（92 s）', 2761], ['鎖死後停下（82 s）', 2461]]) {
      window.trisolaris.renderFrame(f);
      out.push({ name, n: d.cavalry.dust ? d.cavalry.dust.geometry.instanceCount : -1 });
    }
    d.shots.place = place;
    return out;
  });
  check(r[0].n === 0, `${r[0].name}：塵團 ${r[0].n}（= 0）`);
  check(r[1].n > 50, `${r[1].name}：塵團 ${r[1].n}（> 50）`);
  check(r[2].n === 0, `${r[2].name}：塵團 ${r[2].n}（= 0）`);
}

// ---------------------------------------------------------------- 揚塵的邊界（review-hc-look-color Finding 1、3）
if (run('dust')) {
  console.log('=== 揚塵：起跑、門檻、高空 ===');
  const r = await page.evaluate(() => {
    const d = window.trisolaris.debug, C = d.cavalry, out = {};
    const place = d.shots.place;
    const cam = (pos, look) => { d.shots.place = (c) => { c.position.set(...pos); c.fov = 50; c.updateProjectionMatrix(); c.lookAt(...look); }; };
    const puffs = () => { const g = C.dust.geometry, P = g.attributes.iPos.array, A = g.attributes.iDat.array, o = [];
      for (let i = 0; i < g.instanceCount; i++) o.push([P[i * 4], P[i * 4 + 2], A[i * 2]]); return o; };
    const riders = () => { const o = []; for (let k = 0; k < C.count; k++) o.push([C.state[k * 6], C.state[k * 6 + 1]]); return o; };
    // 1. 熱啟動（88 s，幀 2641）起跑後 0.5~3 s：每個塵團到最近騎兵的距離，不超過該騎兵自起跑點跑過的距離 + 1.5 m（塵團側偏 < 1 m）。
    //    舊版：剛跑 1 m 就在起跑點後方 2.9~13.7 m 冒出 7 團
    cam([0, 4.5, 300], [0, 2, 380]);
    window.trisolaris.renderFrame(2641);
    const P0 = riders();
    let n = 0, bad = 0, worst = 0;
    for (let f = 2656; f <= 2731; f += 5) {
      window.trisolaris.renderFrame(f);
      const R = riders();
      for (const [x, z] of puffs()) {
        let kb = 0, db = 1e9;
        R.forEach(([rx, rz], k) => { const dd = Math.hypot(x - rx, z - rz); if (dd < db) { db = dd; kb = k; } });
        const ran = Math.hypot(R[kb][0] - P0[kb][0], R[kb][1] - P0[kb][1]);
        n++; worst = Math.max(worst, db - ran);
        if (db > ran + 1.5) bad++;
      }
    }
    out.start = { n, bad, worst };
    // 2. 跨奔馳門檻（鎖死減速 77.5 s 起、熱啟動加速 88 s 起）逐幀：塵團最大不透明度的相鄰幀變化。舊版硬切 g > 0.25，單幀 0.105 → 0
    let jump = 0, prev = null, peak = 0;
    for (const [f0, f1] of [[2326, 2440], [2641, 2760]]) {
      prev = null;
      for (let f = f0; f <= f1; f++) {
        window.trisolaris.renderFrame(f);
        const a = Math.max(0, ...puffs().map((p) => p[2]));
        peak = Math.max(peak, a);
        if (prev !== null) jump = Math.max(jump, Math.abs(a - prev));
        prev = a;
      }
    }
    out.jump = jump; out.peak = peak;
    // 3. 500 m 高空俯視總線交叉口（幀 2761 奔馳中）：到騎兵的 3D 距離都 > 160 m，不畫塵。舊版只算水平距離：1720 團
    cam([0, 500, 0], [0, 0, 1]);
    window.trisolaris.renderFrame(2761);
    out.high = C.dust.geometry.instanceCount;
    d.shots.place = place;
    return out;
  });
  check(r.start.n > 50 && r.start.bad === 0,
    `起跑後 0.5~3 s：${r.start.n} 團中落在起跑點後方的 ${r.start.bad} 團（= 0；最差超出 ${r.start.worst.toFixed(1)} m，容許 1.5 m）`);
  check(r.peak > 0.1 && r.jump < 0.05, `跨奔馳門檻逐幀：最大不透明度 ${r.peak.toFixed(3)}，相鄰幀最大變化 ${r.jump.toFixed(3)}（< 0.05）`);
  check(r.high === 0, `500 m 高空俯視（3D 距離 > 160 m）：塵團 ${r.high}（= 0）`);
}

// ---------------------------------------------------------------- 布的透光（review-hc-look-color Finding 2）
if (run('cloth')) {
  console.log('=== 華蓋與旗的背光透光 ===');
  // 一塊華蓋紅布（Banner 材質、頂點色 = CLOTH_LOOK 紅布原色）正對鏡頭，平行光分別從正面、背面照：
  // 背面亮度 / 正面亮度 ≈ gTrans = 0.2（正面另有少量鏡面反射，比例略低）。漏乘 RECIPROCAL_PI 時 ≈ 0.63
  const r = await page.evaluate(async () => {
    const d = window.trisolaris.debug, T = d.THREE;
    const fig = await import('/src/scenes/human_computer/figtex.js');
    const src = fig.CLOTH_LOOK[0][0];
    const geo = new T.PlaneGeometry(2, 2);
    geo.setAttribute('color', new T.Float32BufferAttribute(Array(4).fill(src).flat(), 3));
    const mat = new T.MeshStandardMaterial({ name: 'Banner', vertexColors: true, roughness: 0.9 });
    const { hook } = await import('/src/engine/shaderlib.js');   // 同 index.js：先注入共用 GLSL 與 //__MAT_DECL__ 錨點
    hook(mat, null, fig.figPlatformPatch(mat, d.figTex), 'test-cloth-' + Math.random());
    const scene = new T.Scene(), light = new T.DirectionalLight(0xffffff, 3);
    scene.add(new T.Mesh(geo, mat), light, light.target);
    const cam = new T.PerspectiveCamera(30, 1, 0.1, 10); cam.position.set(0, 0, 3); cam.lookAt(0, 0, 0);
    const rt = new T.WebGLRenderTarget(16, 16, { type: T.FloatType });
    const lum = (z) => {
      light.position.set(0.3, 0.2, z);
      const tm = d.renderer.toneMapping; d.renderer.toneMapping = T.NoToneMapping;
      d.renderer.setRenderTarget(rt); d.renderer.render(scene, cam); d.renderer.setRenderTarget(null);
      d.renderer.toneMapping = tm;
      const px = new Float32Array(16 * 16 * 4); d.renderer.readRenderTargetPixels(rt, 0, 0, 16, 16, px);
      let s = 0; for (let i = 0; i < px.length; i += 4) s += px[i]; return s / 256;
    };
    return { front: lum(5), back: lum(-5) };
  });
  const ratio = r.back / r.front;
  check(ratio > 0.12 && ratio < 0.26, `紅布背光 / 正面亮度 ${ratio.toFixed(3)}（正面 ${r.front.toFixed(4)}、背面 ${r.back.toFixed(4)}；應 ≈ 0.2，介於 0.12 與 0.26）`);
}

console.log('=== 主控台 ===');
check(errors.length === 0, `沒有錯誤訊息${errors.length ? '：\n  ' + [...new Set(errors)].slice(0, 8).join('\n  ') : ''}`);
await browser.close();
console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
