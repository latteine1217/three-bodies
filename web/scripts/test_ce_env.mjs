// 環境光預濾（engine/env_prefilter_gpu.js，需先開 vite dev server）：
//   table    第 1 級的 GGX 取樣表（方向、權重、來源級數）與依 three 0.188 的公式重算的結果逐項相同
//   pattern  固定圖樣畫進 64² 來源 cube，讀回每一級核對：常數 HDR 不變、六面方向正確（x 只翻轉一次）、亮點與 f64 逐 texel 積分相符且跨接縫連續、沒有殘留的舊 mip
//   three    PMREMNode 對 isPMREMTexture 的約定沒變：maxLod = 3、粗糙度對應的級數正確、沒有第二次預濾
//   scene    固定天空狀態與鏡頭：重畫逐位元相同；與 THREE.PMREMGenerator 的差異在門檻內（附不同粗糙度的球）
// 用法：HC_URL=http://localhost:5173 node scripts/test_ce_env.mjs [--shots DIR]（DIR：輸出 before／after／放大 16 倍的差圖，before = PMREMGenerator）
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { groundUrl, installFrames } from './ce_page.mjs';

const { values: opt } = parseArgs({ options: { shots: { type: 'string' } } });
const BASE = (process.env.HC_URL ?? 'http://localhost:5173').replace(/\/$/, ''), W = 1920, H = 1080;
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails++; };
if (opt.shots) mkdirSync(opt.shots, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const errors = [];
const page = await browser.newPage({ viewport: { width: W, height: H } });
page.setDefaultTimeout(180000);
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(groundUrl(BASE, W, H));
await page.waitForFunction(() => document.body.dataset.backendError || document.body.classList.contains('ready'));
await installFrames(page);

// ---- 頁面端
await page.evaluate(async () => {
  const { THREE: T, renderer, scene, camera, ground: G } = window.trisolaris.debug, device = renderer.backend.device;
  const { createEnvPrefilterGPU, ggxSamples } = await import('/src/engine/env_prefilter_gpu.js');
  const X = window.__env = { make: () => createEnvPrefilterGPU(renderer), table: (r) => ggxSamples(r).map((v) => v.toArray()) };
  X.half = (h) => T.DataUtils.fromHalfFloat(h);
  // 讀回 cube 的一級：六面 × n × n × RGBA 的 half 位元
  X.read = async (tex, lod, n = 64 >> lod) => {
    const row = Math.ceil(n * 8 / 256) * 256, buf = device.createBuffer({ size: row * n * 6, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: renderer.backend.get(tex).texture, mipLevel: lod }, { buffer: buf, bytesPerRow: row, rowsPerImage: n }, [n, n, 6]);
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const all = new Uint16Array(buf.getMappedRange()), out = new Uint16Array(6 * n * n * 4);
    for (let y = 0; y < 6 * n; y++) out.set(all.subarray(y * row / 2, y * row / 2 + n * 4), y * n * 4);
    buf.destroy();
    return out;
  };
  X.levels = async (tex) => { const r = []; for (let l = 0; l < 4; l++) r.push(await X.read(tex, l)); return r; };
  // WebGPU cube 的 texel 方向；three 取樣時把 x 反向，所以場景方向的 x 要再反一次
  X.dir = (f, x, y, n) => {
    const u = (x + 0.5) / n * 2 - 1, v = (y + 0.5) / n * 2 - 1;
    const d = [[1, -v, -u], [-1, -v, u], [u, 1, v], [u, -1, -v], [u, -v, 1], [-u, -v, -1]][f], l = Math.hypot(...d);
    return [-d[0] / l, d[1] / l, d[2] / l, 1 / l ** 3];   // 第 4 個是 texel 的立體角（相對值）
  };
  // 以天空相同的方式（CubeCamera 拍 BackSide 球）畫出來源
  X.source = (body) => {
    const rt = new T.CubeRenderTarget(64, { type: T.HalfFloatType, generateMipmaps: false }), s = new T.Scene();
    const mat = new T.MeshBasicNodeMaterial({ side: T.BackSide, fog: false, depthWrite: false });
    const d = T.TSL.positionGeometry.toVarying().normalize();
    mat.colorNode = T.TSL.wgslFn(`fn pattern(d: vec3<f32>) -> vec3<f32> { ${body} }`)({ d });
    const box = new T.Mesh(new T.BoxGeometry(2, 2, 2), mat);
    s.add(box);
    new T.CubeCamera(0.1, 10, rt).update(renderer, s);
    return rt.texture;
  };
  // PMREMNode 與直接指定級數的取樣，各畫成 64×32 經緯圖
  X.latlong = async (node) => {
    const { Fn, uv, vec3, vec4, sin, cos } = T.TSL, rt = new T.RenderTarget(64, 32, { type: T.FloatType, depthBuffer: false }), mat = new T.NodeMaterial();
    mat.fragmentNode = Fn(() => { const a = uv().x.mul(2 * Math.PI), b = uv().y.sub(0.5).mul(Math.PI); return vec4(node(vec3(cos(b).mul(cos(a)), sin(b), cos(b).mul(sin(a)))), 1); })();
    const q = new T.QuadMesh(mat), old = renderer.getRenderTarget();
    renderer.setRenderTarget(rt); q.render(renderer); renderer.setRenderTarget(old);
    const r = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 64, 32);
    rt.dispose(); mat.dispose();
    return r;
  };

  // ---- 場景：env.update 換成 three 的 PMREMGenerator 就是改動前的畫法
  const light = G.envLight, mine = { update: light.update, texture: light.texture }, pm = new T.PMREMGenerator(renderer);
  let rt = null;
  X.original = (on) => {
    if (on) { rt ??= pm.fromCubemap(G.sky.cubeRT.texture); light.texture = rt.texture; light.update = (s) => pm.fromCubemap(s, rt); } else Object.assign(light, mine);
  };
  const DEG = Math.PI / 180;
  X.cam = ([x, z], az, el, up = 1.65) => { const q = new T.Quaternion().setFromEuler(new T.Euler(el * DEG, -az * DEG, 0, 'YXZ')); return [x, G.player.groundAt(x, 500, z) + up, z, ...q.toArray(), 24]; };
  // 站在物件旁 dist 公尺（方位 az），看著它
  X.at = (name, dist, az, up) => {
    const c = new T.Box3().setFromObject(scene.getObjectByName(name)).getCenter(new T.Vector3()), eye = c.clone().add(new T.Vector3(-Math.sin(az * DEG) * dist, 0, Math.cos(az * DEG) * dist));
    eye.y = (up === undefined ? c.y : Math.max(G.player.groundAt(eye.x, 500, eye.z), c.y) + up);
    return [...eye.toArray(), ...new T.Quaternion().setFromRotationMatrix(new T.Matrix4().lookAt(eye, c, new T.Vector3(0, 1, 0))).toArray(), 24];
  };
  // 粗糙度 0～1 的金屬球（上排）與非金屬球（下排），放在鏡頭前
  const balls = new T.Group();
  [0, 0.1, 0.25, 0.5, 0.75, 1].forEach((roughness, i) => [1, 0].forEach((metalness, j) => {
    const m = new T.Mesh(new T.SphereGeometry(0.45, 96, 48), new T.MeshStandardNodeMaterial({ color: metalness ? 0xffffff : 0x999999, roughness, metalness, fog: false }));
    m.position.set((i - 2.5) * 1.02, j ? -0.52 : 0.52, -9);
    balls.add(m);
  }));
  X.shot = (f, cam, withBalls) => {
    if (withBalls) { balls.position.set(...cam.slice(0, 3)); balls.quaternion.set(...cam.slice(3, 7)); scene.add(balls); }
    window.__ce.draw(f, cam);
    scene.remove(balls);
    const c = document.createElement('canvas'), v = renderer.domElement; c.width = v.width; c.height = v.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(v, 0, 0);
    return { c, data: g.getImageData(0, 0, c.width, c.height).data };
  };
  X.png = (c) => c.toDataURL('image/png').split(',')[1];
  X.hash = async (data) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 16);
  X.compare = async ({ f, cam, balls: b, shots }) => {
    X.original(true); const was = X.shot(f, cam, b); X.original(false);
    const now = X.shot(f, cam, b), h = await X.hash(now.data);
    X.shot(1500, X.cam([50, 50], 200, 0), false);   // 中間畫別的天空，再重畫
    const again = await X.hash(X.shot(f, cam, b).data);
    const r = { same: h === again, n: was.data.length / 4, diff: 0, over2: 0, over4: 0, max: 0, sum: 0 }, d = new ImageData(was.c.width, was.c.height);
    for (let i = 0; i < was.data.length; i += 4) {
      let m = 0;
      for (let k = 0; k < 3; k++) { const e = Math.abs(was.data[i + k] - now.data[i + k]); m = Math.max(m, e); d.data[i + k] = e * 16; }
      d.data[i + 3] = 255;
      r.diff += m > 0; r.over2 += m > 2; r.over4 += m > 4; r.max = Math.max(r.max, m); r.sum += m;
    }
    if (shots) { const c = document.createElement('canvas'); c.width = was.c.width; c.height = was.c.height; c.getContext('2d').putImageData(d, 0, 0); r.png = { before: X.png(was.c), after: X.png(now.c), diff_x16: X.png(c) }; }
    return r;
  };
});

console.log('=== table ===');
{
  // 依 three 0.188 的 PMREMUtils.js（radicalInverse_VdC、hammersley、ggxConvolution）與 PMREMGenerator._applyPMREM 的 lodBias 逐行轉寫，
  // 不可改成呼叫受測的函式。來源 64²、256 點；來源只有 4 級，級數上限 3
  const SIZE = 64, N = 256, MAX_LOD = 3;
  const radicalInverse = (i) => {
    let b = ((i << 16) | (i >>> 16)) >>> 0;
    for (const [m, k] of [[0x55555555, 1], [0x33333333, 2], [0x0f0f0f0f, 4], [0x00ff00ff, 8]]) b = (((b & m) << k) | ((b >>> k) & m)) >>> 0;
    return b * 2.3283064365386963e-10;
  };
  const reference = (roughness) => {
    const alpha = roughness * roughness, alpha2 = alpha * alpha, out = [];
    const lodBias = Math.log2(SIZE) + 0.5 * Math.log2(6 / (N * Math.pow(roughness, 4))) + 0.5;
    for (let i = 0; i < N; i++) {
      const x = i / N, invQ = 1 / ((1 - x) + alpha2 * x), NdotL = ((1 - x) - alpha2 * x) * invQ;
      if (!(NdotL > 0)) continue;
      const phi = radicalInverse(i) * 2 * Math.PI, sinTheta = alpha * 2 * Math.sqrt(x * (1 - x)) * invQ;
      out.push([Math.cos(phi) * sinTheta, Math.sin(phi) * sinTheta, NdotL, Math.min(Math.max(Math.log2(alpha2 * invQ) + lodBias, 0), MAX_LOD)]);
    }
    return out;
  };
  for (const [name, r] of [['第 1 級', 1 - Math.sqrt(1 - 1 / 3)], ['粗糙度 0.5', 0.5]]) {
    const got = await page.evaluate((r) => window.__env.table(r), r), want = reference(r);
    const err = [0, 1, 2, 3].map((k) => want.reduce((m, w, i) => Math.max(m, Math.abs((got[i]?.[k] ?? Infinity) - w[k])), 0)), bad = want.findIndex((w, i) => w.some((v, k) => !(Math.abs((got[i]?.[k] ?? Infinity) - v) < 1e-9)));
    check(got.length === want.length && bad < 0, `GGX 取樣表（${name}）：${got.length}／${want.length} 點，方向最多差 ${Math.max(err[0], err[1]).toExponential(1)}、權重 N·L ${err[2].toExponential(1)}、來源級數 ${err[3].toExponential(1)}${bad < 0 ? '' : `；第一個不符的是第 ${bad} 點`}`);
  }
}

console.log('=== pattern ===');
{
  const r = await page.evaluate(async () => {
    const X = window.__env, env = X.make(), out = {}, levels = async (body) => { env.update(X.source(body)); return X.levels(env.texture); };
    const float = (a) => Array.from(a, X.half);
    // 常數：與第 0 級的同一色相差幾個 half 刻度
    out.constant = [];
    for (const c of ['0.7, 1.0, 13.3', '3000.0, 0.01, 0.00013', '60000.0, 0.0, 1.0']) {
      const L = await levels(`return vec3<f32>(${c});`);
      out.constant.push({ c, ulp: L.map((a) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - L[0][i % 4])), 0)), got: float(L[0].subarray(0, 4)) });
    }
    // 方向：來源 = 方向 × 0.5 + 0.5。線性函數經任何對稱的核都仍是 0.5 + 0.5·k·方向，k 只看級數
    const A = await levels('return d * 0.5 + 0.5;');
    out.direction = A.map((a, l) => {
      const n = 64 >> l, v = float(a); let num = 0, den = 0, err = 0, bad = 0;
      const each = (g) => { for (let f = 0; f < 6; f++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) g(X.dir(f, x, y, n), ((f * n + y) * n + x) * 4); };
      each((d, i) => { for (let k = 0; k < 3; k++) { num += (v[i + k] * 2 - 1) * d[k]; den += d[k] ** 2; bad += !Number.isFinite(v[i + k]); } });
      const k0 = num / den;
      each((d, i) => { for (let k = 0; k < 3; k++) err = Math.max(err, Math.abs(v[i + k] - 0.5 - 0.5 * k0 * d[k])); });
      return { k: k0, err, bad };
    });
    // 亮點：與 f64 逐 texel 積分比較；面中央、稜、角
    out.spot = {};
    for (const [name, p] of [['面中央', [1, 0.05, 0.03]], ['稜', [1, 1, 0.1]], ['角', [1, 1, 1]], ['角（反向）', [-1, -1, 1]]]) {
      const q = p.map((v) => v / Math.hypot(...p)), L = await levels(`let c = dot(d, vec3<f32>(${q.map((v) => v.toFixed(8)).join()})); return vec3<f32>(0.1 + 500.0 * smoothstep(0.9975, 0.9990, c));`);
      const src = float(L[0]), S = [];
      for (let f = 0; f < 6; f++) for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) S.push([...X.dir(f, x, y, 64), src[((f * 64 + y) * 64 + x) * 4]]);
      out.spot[name] = [1, 2, 3].map((l) => {
        const n = 64 >> l, v = float(L[l]), a2 = (1 - Math.sqrt(1 - l / 3)) ** 4, r = { peak: 0, got: 0, err: 0, sum: 0, want: 0, bad: v.filter((x) => !Number.isFinite(x)).length };
        for (let f = 0; f < 6; f++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
          const N = X.dir(f, x, y, n);
          if (l === 1 && N[0] * q[0] + N[1] * q[1] + N[2] * q[2] < 0.8) continue;   // 遠處只剩底色
          let s = 0, w = 0;
          for (const t of S) { const c = N[0] * t[0] + N[1] * t[1] + N[2] * t[2]; if (c <= 0) continue; const e = c * t[3] / (1 + a2 + (a2 - 1) * c) ** 2; s += e * t[4]; w += e; }
          const want = s / w, got = v[((f * n + y) * n + x) * 4];
          if (want > r.peak) { r.peak = want; r.got = got; }
          r.err = Math.max(r.err, Math.abs(got - want)); r.sum += (got - 0.1) * N[3]; r.want += (want - 0.1) * N[3];
        }
        return r;
      });
    }
    // 殘留：A → B → A 與只做 A 相同；另一個實例的結果也相同
    const key = async (e) => X.hash(new Uint16Array((await X.levels(e.texture)).flatMap((a) => [...a])));
    const a = X.source('return vec3<f32>(0.1 + 500.0 * smoothstep(0.9975, 0.9990, d.x), d.yz * 0.5 + 0.5);'), b = X.source('return vec3<f32>(2.0, d.zx * 0.5 + 0.5);'), other = X.make();
    env.update(a); const k0 = await key(env); env.update(b); const k1 = await key(env); env.update(a); const k2 = await key(env); other.update(b); const k3 = await key(other);
    const many = []; for (let i = 0; i < 20; i++) { env.update(a); many.push(await key(env)); }
    out.stale = { back: k0 === k2, changed: k0 !== k1, fresh: k1 === k3, repeat: many.every((k) => k === k0) };
    return out;
  });
  for (const c of r.constant) check(c.ulp.every((u) => u <= 1) && c.got[1] >= 0, `常數 (${c.c})：各級與來源最多差 ${c.ulp.join('/')} 個 HalfFloat 刻度`);
  r.direction.forEach((d, l) => check(d.bad === 0 && d.err < 0.01 && (l ? d.k > 0.5 && d.k < 1 : Math.abs(d.k - 1) < 1e-3), `方向色塊第 ${l} 級：六面方向正確，與 0.5 + 0.5 × ${d.k.toFixed(4)} × 方向最多差 ${d.err.toFixed(4)}，NaN/Inf ${d.bad}`));
  // 第 1 級的門檻要能抓到漏乘 N·L（面中央 2.6%，正確時 1.6%）；第 2、3 級積分的是縮小後的來源，與 64² 的積分本來就差較多
  for (const [name, L] of Object.entries(r.spot)) L.forEach((s, i) => check(s.bad === 0 && Math.abs(s.got / s.peak - 1) < 0.1 && s.err < (i ? 0.1 : 0.02) * s.peak && Math.abs(s.sum / s.want - 1) < 0.05,
    `亮點在${name}，第 ${i + 1} 級：峰值 ${s.got.toFixed(2)}（f64 積分 ${s.peak.toFixed(2)}），任一 texel 最多差峰值的 ${(s.err / s.peak * 100).toFixed(1)}%，總能量 ${(s.sum / s.want * 100).toFixed(1)}%`));
  check(r.stale.back && r.stale.changed && r.stale.fresh, `換來源後沒有殘留的舊 mip（${JSON.stringify(r.stale)}）`);
  check(r.stale.repeat, '同一來源重算 20 次，四級逐位元相同');
}

console.log('=== three ===');
{
  const r = await page.evaluate(async () => {
    const { THREE: T, renderer } = window.trisolaris.debug, X = window.__env, env = X.make(), { cubeTexture, float, pmremTexture } = T.TSL;
    env.update(X.source('return vec3<f32>(0.1 + 50.0 * smoothstep(0.9, 0.95, d.x), d.yz * 0.5 + 0.5);'));
    // 第二次預濾會經過 renderer 共用的 PMREMGenerator
    const g = renderer.getPMREMGenerator(), from = g.fromCubemap; let second = 0;
    g.fromCubemap = function (...a) { second++; return from.apply(this, a); };
    const diff = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]) / (Math.abs(b[i]) + 0.01)), 0), rows = [];
    for (let l = 0; l < 4; l++) {
      const a = await X.latlong((d) => pmremTexture(env.texture, d, float(T.PMREMGenerator.lodToRoughness(l, 3)))), b = await X.latlong((d) => cubeTexture(env.texture, d).level(l).rgb), c = await X.latlong((d) => cubeTexture(env.texture, d).level(Math.abs(l - 0.1)).rgb);
      rows.push([diff(a, b), diff(c, b)]);
    }
    const plain = X.source('return vec3<f32>(1.0);'); await X.latlong((d) => pmremTexture(plain, d, float(0.5)));
    g.fromCubemap = from;
    return { rows, second, mips: env.texture.mipmaps.length };
  });
  r.rows.forEach(([e, off], l) => check(e < 2e-3 && off > 5 * e, `PMREMNode 在第 ${l} 級的粗糙度取到第 ${l} 級：相對差 ${e.toExponential(1)}（錯 0.1 級會差 ${off.toExponential(1)}）`));
  check(r.mips === 4 && r.second === 1, `maxLod = ${r.mips - 1}；預濾好的 cube 沒有再經過 PMREM（反例：一般 cube 觸發 ${r.second} 次）`);
}

console.log('=== scene ===');
// [檔名, 說明, 幀, 鏡頭, 球]；鏡頭為 X.cam 或 X.at 的參數
const VIEWS = [
  ['day', '白天', 191, ['cam', [0, 0], 40, 2]],
  ['night_snow', '夜雪', 1500, ['cam', [0, 0], 320, 2]],
  ['three_suns', '三日凌空', 640, ['cam', [0, 0], 140, 5]],
  ['low_sun', '低仰角', 680, ['cam', [0, 0], 250, 3]],
  ['rock_near', '近看岩石', 191, ['cam', [0, 0], 40, -25, 0.5]],
  ['lake', '湖面', 191, ['at', 'Lake', 60, 250, 4]],
  ['lake_hot', '湖面・酷熱', 680, ['at', 'Lake', 60, 250, 4]],
  ['bronze', '青銅球', 191, ['at', 'BronzeSphere', 6, 40]],
  ['balls_day', '球・白天', 191, ['cam', [0, 0], 40, 2], true],
  ['balls_night', '球・夜雪', 1500, ['cam', [0, 0], 320, 2], true],
  ['balls_three', '球・三日凌空', 640, ['cam', [0, 0], 140, 5], true],
  ['balls_low', '球・低仰角', 680, ['cam', [0, 0], 250, 3], true],
];
for (const [id, name, f, [fn, ...args], balls] of VIEWS) {
  const r = await page.evaluate(({ f, fn, args, balls, shots }) => window.__env.compare({ f, cam: window.__env[fn](...args), balls, shots }), { f, fn, args, balls, shots: !!opt.shots });
  for (const [k, b] of Object.entries(r.png ?? {})) writeFileSync(`${opt.shots}/${id}_${k}.png`, Buffer.from(b, 'base64'));
  check(r.same, `${name}：畫過別的天空後重畫，RGBA 逐位元相同`);
  // 差異集中在鏡面金屬球的地平線（256² 與 64² 的雙線性濾波不同）；場景裡沒有這麼光滑的金屬
  check(r.diff > 0 && r.max <= (balls ? 24 : 2), `${name}：與 PMREMGenerator 相比，相異 ${r.diff} px（${(r.diff / r.n * 100).toFixed(1)}%）、差 > 2 有 ${r.over2} px、> 4 有 ${r.over4} px、最大 ${r.max}、平均 ${(r.sum / r.n).toFixed(3)}`);
}

await browser.close();
check(errors.length === 0, `0 主控台錯誤${errors.length ? `：${[...new Set(errors)].slice(0, 5).join(' | ')}` : ''}`);
console.log(fails ? `=== ${fails} FAIL ===` : '=== all pass ===');
process.exit(fails ? 1 : 0);
