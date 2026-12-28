// 人列計算機「電影感升級」顏色、軍陣與標註的回歸測試（hc-look-color；需先開 vite dev server）。
// 每一段都能抓到升級前的問題（以升級前的程式跑會 FAIL）：
//   sat      高空鏡頭沒有高飽和的大色塊（舊版：顯示陣列進度條是整塊純綠，v6 70 s）
//   white    高空翻旗時白旗不過曝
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
async function frame(f, cam) {
  return page.evaluate(async ([f, cam]) => {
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
  // 只看畫面上方 85%：v6 機位的下緣是城樓（朱漆柱是建築本色，不在此限）。片中鏡頭與 v6 70 s 的舊機位（進度條時段）
  const views = [
    { name: 'v6 70 s 機位（進度條 T = 17）', f: 2071, cam: { pos: [0, 95, HALF + 130], look: [0, 0, HALF - 380], fov: 50 } },
    { name: '進度條空拍（500 m）', f: 2071, cam: { pos: [-1200, 500, HALF + 300], look: [-1200, 0, HALF - 400], fov: 50 } },
    { name: '顯示陣列運算中空拍（500 m）', f: 3451, cam: { pos: [-1200, 500, HALF + 300], look: [-1200, 0, HALF - 400], fov: 50 } },
    { name: '內存空拍（300 m，運算中）', f: 3300, cam: { pos: [-1700, 300, 1900], look: [-1700, 0, 1500], fov: 50 } },
    { name: '鏡頭 progress（幀 2101）', f: 2101 },
    { name: '鏡頭 finale（幀 3511）', f: 3511 },
  ];
  for (const v of views) {
    const a = await frame(v.f, v.cam);
    let n = 0, hi = 0;
    for (let k = Math.floor(0.15 * H) * W * 4; k < a.length; k += 4) {   // readPixels 由下往上：跳過下緣 15%
      const mx = Math.max(a[k], a[k + 1], a[k + 2]), mn = Math.min(a[k], a[k + 1], a[k + 2]);
      n++;
      if (mx - mn >= 64) hi++;
    }
    const pct = 100 * hi / n;
    check(pct < 0.3, `${v.name}：高彩度像素（max − min ≥ 64）${pct.toFixed(3)}%（< 0.3%）`);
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
    // 標籤貼圖四角內側（字與色塊之外，避開舊版的圓角）的不透明度：極淡底 ≤ 0.15
    let maxA = 0;
    for (const it of d.labels.items) {
      const cv = it.mesh.material.map.image, cx = cv.getContext('2d');
      for (const [x, y] of [[8, 8], [cv.width - 9, 8], [8, cv.height - 9], [cv.width - 9, cv.height - 9]]) maxA = Math.max(maxA, cx.getImageData(x, y, 1, 1).data[3] / 255);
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
