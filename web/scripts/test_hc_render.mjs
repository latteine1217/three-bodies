// 人列計算機的算圖回歸測試（需先開 vite dev server）：陰影相機與陰影貼圖涵蓋範圍、錄影的跨次載入決定性、遠景人群幾何／體積 LOD 一致、
// 遠景地形（horizon.js）的邊界與遠平面、天空的暫存資源、旗色依原著（只有內存與顯示陣列有彩色旗）。
// 用法：HC_URL=http://localhost:5173/ node scripts/test_hc_render.mjs [section ...]
//   section：shadow、shadowedge、determinism、lod、horizon、sky、bloom、bwflags（省略時全部執行；bloom 測 engine/post.js，用 chaotic_era）
import { chromium } from 'playwright';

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

// 自由視角頁：鏡頭由測試直接擺放，shell 每幀呼叫 update（陰影、近景窗口跟著鏡頭）；
// frame() 等兩個 animation frame 後在同一個 task 內重算並讀回（不需 preserveDrawingBuffer）
async function freePage(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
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
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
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
  console.log('=== 陰影貼圖涵蓋範圍：幀 1100、1850、3300 與 ±160 × ±60 m 的參考貼圖相同（review hc-r3-fix Finding 2）===');
  // 參考：光空間 ±160 m × ±60 m、texel 尺寸相同（16384 × 6144）的陰影貼圖，畫面內的陰影不會碰到它的邊界。
  // 受測：場景本身的貼圖，關閉方陣內的邊緣淡出（army.js 的 SHADOW_U，經 debug 取得），只看貼圖範圍；相差 > 15/255 的像素應 ≤ 10
  // （修前 ±40 m 時為 175、17、1300：走道與主幹上的長影、騎兵與鼓樓的影子在貼圖邊界切斷）
  const { ctx, page } = await recordPage(960, 540);
  const r = await page.evaluate(() => {
    const d = window.trisolaris.debug, gl = d.renderer.getContext();
    const SHADOW_U = d.SHADOW_U ?? { uHcArmyHalf: { value: 0 } };   // 修正前的版本沒有淡出
    let sun = null;
    d.scene.traverse((o) => { if (o.isDirectionalLight && o.castShadow) sun = o; });
    const sc = sun.shadow.camera, own = { l: sc.left, r: sc.right, t: sc.top, b: sc.bottom, w: sun.shadow.mapSize.x, h: sun.shadow.mapSize.y };
    const texel = (own.r - own.l) / own.w;
    const setMap = (rx, ry) => {
      Object.assign(sc, { left: -rx, right: rx, top: ry, bottom: -ry });
      sc.updateProjectionMatrix();
      sun.shadow.mapSize.set(Math.round(2 * rx / texel), Math.round(2 * ry / texel));
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    };
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    const grab = (f) => {
      window.trisolaris.renderFrame(f);
      const px = new Uint8Array(sz.x * sz.y * 4);
      gl.readPixels(0, 0, sz.x, sz.y, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const half = SHADOW_U.uHcArmyHalf.value;
    SHADOW_U.uHcArmyHalf.value = 0;
    const out = [];
    for (const f of [1100, 1850, 3300]) {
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

// ---------------------------------------------------------------- 錄影決定性
if (run('determinism')) {
  console.log('=== 錄影跨次載入逐位元組相同：幀 100、600、720（review Finding 1）===');
  const FRAMES = [100, 600, 720];
  // permute：載入後依 material.id 的相反順序重建 platform.glb／clock.glb 的材質（clone 取得新的 id），所有材質對的
  // id 先後都翻轉，等於最壞情況的非同步載入順序（自然載入約 1/6 的機率翻轉，見 review Finding 1；只靠重開頁面碰運氣
  // 的測試在修正前也常通過）。材質內容（貼圖、參數、著色器 hook）不變，畫面只可能因繪製順序而改變
  const grab = async (permute) => {
    const { ctx, page } = await recordPage(1920, 1080);
    const out = await page.evaluate(({ frames, permute }) => {
      const d = window.trisolaris.debug, gl = d.renderer.getContext();
      const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
      const meshes = [];
      d.scene.traverse((o) => { if (o.isMesh && /^(Platform|Clock)/.test(o.name)) meshes.push(o); });
      if (permute) {
        const mats = [...new Set(meshes.map((o) => o.material))].sort((x, y) => y.id - x.id);
        const map = new Map(mats.map((m) => {
          const c = m.clone();
          c.onBeforeCompile = m.onBeforeCompile;
          c.customProgramCacheKey = m.customProgramCacheKey;
          return [m, c];
        }));
        for (const o of meshes) o.material = map.get(o.material);
      }
      const ids = {};
      for (const o of meshes) if (/^(ClockRoofMesh|ClockWoodMesh|PlatformEarth|PlatformBrick)$/.test(o.name)) ids[o.name] = o.material.id;
      const px = new Uint8Array(sz.x * sz.y * 4);
      const shots = frames.map((f) => {
        window.trisolaris.renderFrame(f);
        gl.readPixels(0, 0, sz.x, sz.y, gl.RGBA, gl.UNSIGNED_BYTE, px);   // 同一個 task 內讀回
        let s = '';
        for (let k = 0; k < px.length; k += 0x8000) s += String.fromCharCode.apply(null, px.subarray(k, k + 0x8000));
        return btoa(s);
      });
      return { ids, shots, size: [sz.x, sz.y] };
    }, { frames: FRAMES, permute });
    await ctx.close();
    return { ...out, shots: out.shots.map((s) => Buffer.from(s, 'base64')) };
  };
  const a = await grab(false), b = await grab(true);
  const fmt = (ids) => Object.entries(ids).map(([k, v]) => `${k} ${v}`).join('、');
  console.log(`      material.id：第一次載入 {${fmt(a.ids)}}；第二次載入、反序重建材質 {${fmt(b.ids)}}`);
  FRAMES.forEach((f, k) => {
    const x = a.shots[k], y = b.shots[k];
    let n = 0, maxD = 0;
    for (let i = 0; i < x.length; i += 4) {
      const dm = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
      if (dm) { n++; maxD = Math.max(maxD, dm); }
    }
    check(n === 0, `幀 ${f}（${a.size.join('×')}）兩次載入（第二次材質 id 反序）：相異像素 ${n}、最大差 ${maxD}/255`);
  });
}

// ---------------------------------------------------------------- 遠景人群 LOD
if (run('lod')) {
  console.log('=== 遠景人群：幾何（uLod = 0）與體積（uLod = 1）模式的亮度，100 m／h 12 m 與 400 m／h 30 m（review Finding 5）===');
  const { ctx, page } = await freePage(1280, 720);
  // 內存部件 (5, 5) 的中央（模組 300 格的第 150 格），四周 100 m 內都是士兵
  const T = [-3240 + 1650.5 * 1.2, 1.0, 3240 - 1650.5 * 1.2];
  const res = await page.evaluate(async ({ T }) => {
    const d = window.trisolaris.debug, gl = d.renderer.getContext();
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    // 中央 240 × 160（CSS 像素）區域的平均 RGB
    const W = Math.round(240 * sz.x / 1280), H = Math.round(160 * sz.y / 720);
    const px = new Uint8Array(W * H * 4);
    const mean = () => {
      d.composer.render();
      gl.readPixels((sz.x - W) >> 1, (sz.y - H) >> 1, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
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
  const hz = await page.evaluate(() => {
    const d = window.trisolaris.debug, T = d.THREE, R = d.renderer;
    let src = null;
    d.scene.traverse((o) => { if (o.name === 'Horizon') src = o; });
    const frag = src.material.fragmentShader.replace(/gl_FragColor = vec4\(c, 1\.0\);/, 'gl_FragColor = vec4(h, 0.0, 0.0, 1.0);');
    if (frag === src.material.fragmentShader) return { err: '找不到 horizon 片段著色器的輸出行' };
    const mat = new T.ShaderMaterial({ uniforms: src.material.uniforms, vertexShader: src.material.vertexShader, fragmentShader: frag,
      depthTest: false, depthWrite: false });
    const mesh = new T.Mesh(src.geometry, mat);
    mesh.frustumCulled = false;
    const sc = new T.Scene().add(mesh);
    const N = 32, rt = new T.WebGLRenderTarget(N, N, { type: T.FloatType });
    const cam = new T.OrthographicCamera(-50, 50, 50, -50, 1, 10000);
    const prevRt = R.getRenderTarget(), prevC = R.getClearColor(new T.Color()), prevA = R.getClearAlpha();
    const at = (x, z) => {
      cam.position.set(x, 3000, z);
      cam.up.set(0, 0, -1);
      cam.lookAt(x, 0, z);
      cam.updateMatrixWorld();
      R.setRenderTarget(rt);
      R.setClearColor(0, 0);
      R.clear();
      R.render(sc, cam);
      const px = new Float32Array(N * N * 4);
      R.readRenderTargetPixels(rt, 0, 0, N, N, px);
      let n = 0, maxAbs = 0;
      for (let k = 0; k < N * N; k++) if (px[k * 4 + 3] > 0.5) { n++; maxAbs = Math.max(maxAbs, Math.abs(px[k * 4])); }
      return { n, maxAbs };
    };
    const out = { mid: at(0, -30050), corner: at(30050, -30050) };
    R.setRenderTarget(prevRt); R.setClearColor(prevC, prevA);
    rt.dispose(); mat.dispose();
    return out;
  });
  if (hz.err) check(false, hz.err);
  else for (const [k, name] of [['mid', '北緣中點'], ['corner', '東北角']])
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
  console.log('=== engine/post.js：bloom.enabled = false 時不可再疊加上一幀留下的 bloom（chaotic_era 幀 900 巨日）===');
  const F = 900, W = 1280, H = 720;
  // 讀回幀 F：bloomOn 決定先以 bloom 開啟算一次（緩衝留下巨日輝光）；最後一次算圖時 bloom 停用與否由 bloomFinal 決定
  const grab = async (warm, bloomFinal) => {
    const ctx = await browser.newContext({ viewport: { width: W, height: H } });
    const page = await ctx.newPage();
    watch(page);
    await page.goto(`${URL0}?scene=chaotic_era&record&w=${W}&h=${H}`);
    await ready(page);
    const s = await page.evaluate(({ F, warm, bloomFinal }) => {
      const d = window.trisolaris.debug, gl = d.renderer.getContext();
      const bloom = d.composer.passes.find((p) => p.constructor.name === 'UnrealBloomPass');
      if (warm) { bloom.enabled = true; window.trisolaris.renderFrame(F); }
      bloom.enabled = bloomFinal;
      window.trisolaris.renderFrame(F);
      const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
      const px = new Uint8Array(sz.x * sz.y * 4);
      gl.readPixels(0, 0, sz.x, sz.y, gl.RGBA, gl.UNSIGNED_BYTE, px);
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
// 閃動的紅色、各色標誌。只有內存與顯示陣列可以有彩色旗，其餘部件（含原著沒有的快取、插件、浮點協處理器）與騎兵只能黑白
if (run('bwflags')) {
  console.log('=== 旗色依原著：只有內存與顯示陣列有彩色旗，其餘部件與騎兵只能黑白（hc-flags-novel）===');
  // 1. 靜態：army.js 的 GLSL 在內存（colorFlags）與顯示陣列（displayLook）兩個函式以外，只把 uWhite、uBlack 指定給旗色
  //    L.c0、L.c1（遠景 DDA、近景、高細節層共用這套 GLSL，旗色全由這兩個欄位決定）；colorFlags 只在 Z_RAM 分支呼叫；
  //    騎兵小旗（_part 10）用黑旗色，不依總線上色
  const fs = await import('node:fs');
  const src = (f) => fs.readFileSync(new URL(`../src/scenes/human_computer/${f}`, import.meta.url), 'utf8');
  const armySrc = src('army.js'), cavSrc = src('cavalry.js');
  const outside = armySrc.replace(/\nvoid (colorFlags|displayLook)\([^)]*\) \{[\s\S]*?\n\}\n/g, '\n');
  const bad = [...outside.matchAll(/\bL\.c[01]\s*=\s*([^;]+);/g)].map((m) => m[1].trim()).filter((v) => !/^u(White|Black)$/.test(v));
  const ctor = [...armySrc.matchAll(/\bLook\(vec2\(0\.0\),\s*(\w+),\s*(\w+),/g)].filter((m) => m[1] !== 'uWhite' || m[2] !== 'uBlack');
  // 每個 colorFlags( 呼叫所在的分支 = 它之前最近的 `type == Z_…`
  const cfCalls = [...outside.matchAll(/\bcolorFlags\(/g)].map((m) => [...outside.slice(0, m.index).matchAll(/type == (Z_\w+)/g)].pop()?.[1] ?? '?');
  const cfOk = cfCalls.length > 0 && cfCalls.every((z) => z === 'Z_RAM');
  check(bad.length === 0 && ctor.length === 0, `army.js 在 colorFlags、displayLook 以外指定給 L.c0／L.c1 的值只有 uWhite、uBlack`
    + `（其他：${[...new Set(bad)].join('、') || '無'}；Look 建構子例外 ${ctor.length}）`);
  check(cfOk, `多色旗 colorFlags 只用於內存（呼叫 ${cfCalls.length} 處，所在分支：${cfCalls.join('、') || '無'}）`);
  const cavFlag = cavSrc.match(/cavPart == 10 \? (\w+)/)?.[1];
  check(cavFlag === 'uFlagBlack' && !/uBusCol/.test(cavSrc), `騎兵小旗（_part 10）的顏色 ${cavFlag ?? '找不到'}（應為 uFlagBlack，且不再有 uBusCol）`);

  const { ctx, page } = await freePage(960, 540);
  // 2. GPU 取樣（army.probe 跑與算圖相同的 cellLook）：各部件、各時段（顯示陣列的進度條、標誌、警報），舉起的旗
  //    （舉起程度 > 0.01）：內存、顯示陣列以外一律左手白旗、右手黑旗；內存與顯示陣列要有彩色旗（非白非黑）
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
    const out = { n: 0, raised: 0, bad: [], white: 0, black: 0, colored: { ram: 0, display: 0 }, raisedIn: { ram: 0, display: 0 } };
    for (const key of keys) for (const at of times) {
      for (const x of d.army.probe(d.renderer, cellsOf(key, 120), at)) {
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
            if (big && s !== 0) { out.badN = (out.badN ?? 0) + 1; out.bad.push(`${key} 大旗在右手`); }
            continue;
          }
          const ok = !big && same(c, s ? B : W);
          if (!ok && out.bad.length < 6) out.bad.push(`${key}@${at.time}${at.alarm ? '（警報）' : ''} ${s ? '右' : '左'} [${c.map((v) => v.toFixed(2))}]`);
          if (!ok) out.badN = (out.badN ?? 0) + 1;
        }
      }
    }
    return out;
  });
  check(pr.raised > 1000 && !pr.badN, `${pr.n} 人次、舉起的旗 ${pr.raised} 面：內存與顯示陣列以外左白右黑，不符者 ${pr.badN ?? 0}`
    + `${pr.bad.length ? '（例：' + pr.bad.join('；') + '）' : ''}`);
  check(pr.white > 100 && pr.black > 100, `白旗與黑旗都有用到（白 ${pr.white}、黑 ${pr.black}）`);
  for (const k of ['ram', 'display']) check(pr.colored[k] > 0.3 * pr.raisedIn[k] && pr.raisedIn[k] > 100,
    `${k === 'ram' ? '內存' : '顯示陣列'}有彩色旗：舉起 ${pr.raisedIn[k]} 面，非白非黑 ${pr.colored[k]}（> 30%）`);

  // 3. 畫面：把旗以外會上色的東西（士兵各部位、戰袍、騎兵毛色與騎士）改成灰，比較「旗子舉起／放下」（騎兵：有／無騎兵）
  //    兩張圖，相異的像素即旗子、手臂、人馬與其影子；其中帶色（RGB 最大減最小 ≥ 32/255）的比例：黑白的部件與騎兵應接近 0，
  //    內存與顯示陣列（color: true）應明顯帶色（黑白旗實測全部 < 32；彩旗近景大多 > 100，500 m 空拍經空氣透視後仍多在 32 以上）。
  //    鏡頭涵蓋近景網格（30 m）、高細節層（眼高 1.7 m）與遠景 DDA（500 m 空拍）。黑白部件的鏡頭俯看（自由鏡頭 fov 70°）、不見地平線，
  //    騎兵鏡頭在唯讀記憶體旁（j ≈ 750，顯示陣列在 j < 600），畫面裡只有受測部件（遠處內存、顯示陣列的彩旗不入鏡）
  const views = [
    { name: '顯示陣列 標誌（45 m）', pos: [-500, 45, 3200], look: [-500, 0, 2950], T: 40, color: true },
    { name: '顯示陣列 進度條（45 m）', pos: [-2400, 45, 3200], look: [-2400, 0, 2950], T: 16, color: true },
    { name: '顯示陣列 警報（45 m）', pos: [-500, 45, 3200], look: [-500, 0, 2950], T: 40, alarm: 0.3, color: true },
    { name: '顯示陣列 空拍（500 m，遠景 DDA）', pos: [-300, 500, 3600], look: [-300, 0, 2700], T: 40, color: true },
    { name: '內存（30 m）', pos: [-1626, 30, 1700], look: [-1626, 0, 1580], T: 40, color: true },
    { name: '內存 眼高（高細節層）', pos: [-1794, 1.7, 1600], look: [-1700, 1.2, 1600], T: 40, color: true },
    { name: '快取（30 m，俯角 45°）', pos: [-906, 30, 980], look: [-906, 0, 950], T: 40 },
    { name: '差分插件（30 m，俯角 45°）', pos: [-2706, 30, 2060], look: [-2706, 0, 2030], T: 40 },
    { name: '浮點協處理器（30 m，俯角 45°）', pos: [2334, 30, 1340], look: [2334, 0, 1310], T: 40 },
    { name: '總線騎兵（南北主幹，唯讀記憶體旁）', pos: [6, 20, 2330], look: [6, 0, 2320], T: 40, cav: true },
  ];
  const px = await page.evaluate(async (views) => {
    const d = window.trisolaris.debug, gl = d.renderer.getContext(), U = d.army.U;
    const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const sz = d.renderer.getDrawingBufferSize(new d.THREE.Vector2());
    const grey = (c) => c.setRGB(0.2, 0.2, 0.2);
    U.uPalette.value.forEach(grey); U.uTunics.value.forEach(grey);
    U.uPal.value.forEach((c, k) => { if (k < 6) grey(c); });   // 6、7 是遠景代理的白旗、黑旗
    // 後製的色散會在黑白旗的交界鑲上紅、藍邊（與旗色無關），測試時關掉
    const lens = d.composer.passes.find((p) => p.uniforms?.uDispersion);
    lens.uniforms.uDispersion.value = 0;
    // 騎兵的 uniform 在 createCavalry 內部：從已編譯材質的 renderer.properties 取得（與 U 是同一批物件）
    d.cavalry.group.traverse((o) => {
      if (!o.isMesh) return;
      const u = d.renderer.properties.get(o.material).uniforms;
      u?.uCoats?.value.forEach(grey); u?.uCavPal?.value.forEach(grey);
    });
    const grab = async () => {
      await raf();
      d.composer.render();
      const a = new Uint8Array(sz.x * sz.y * 4);
      gl.readPixels(0, 0, sz.x, sz.y, gl.RGBA, gl.UNSIGNED_BYTE, a);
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
        if (Math.max(a[k], a[k + 1], a[k + 2]) - Math.min(a[k], a[k + 1], a[k + 2]) >= 32) sat++;
      }
      out.push({ name: v.name, n, sat, color: !!v.color });
    }
    return out;
  }, views);
  for (const r of px) {
    const pct = (100 * r.sat / Math.max(r.n, 1)).toFixed(2);
    if (r.color) check(r.n > 2000 && r.sat / r.n > 0.1, `${r.name}：舉旗前後相異 ${r.n} px，其中帶色 ${r.sat}（${pct}%，彩色旗應 > 10%）`);
    else check(r.n > 2000 && r.sat / r.n < 0.005, `${r.name}：舉旗前後相異 ${r.n} px，其中帶色 ${r.sat}（${pct}%，黑白旗應 < 0.5%）`);
  }
  await ctx.close();
}

console.log('=== 主控台 ===');
check(errors.length === 0, `沒有錯誤訊息${errors.length ? '：\n  ' + [...new Set(errors)].slice(0, 8).join('\n  ') : ''}`);
await browser.close();
console.log(fails ? `=== ${fails} FAILED ===` : '=== ALL PASS ===');
process.exit(fails ? 1 : 0);
