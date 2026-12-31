// 近景士兵 H／LOD0 切換的跳變量測（review r3 第 3 項），並存下近看截圖。需 dev server：
//   HC_URL=http://localhost:5196/ node scripts/measure_hc_lod.mjs [輸出資料夾] [標籤]
// 量法（960 × 540，像素任一通道差 > 25/255 計數）：鏡頭固定，只改變決定 LOD 的那一台鏡頭（army.update 的參數），
// 兩張圖的差就只有 LOD 切換造成的跳變，不含鏡頭移動的視差：
//   height：鏡頭在士兵 c (2720, 310) 南方 3 m、高 6.1 m 看 c；LOD 依 5.9 m 與依 6.1 m 的鏡頭決定
//   (參考) h_vs_l0：同一畫面，近處全用 H（LOD 依眼高 1.7 m）與全部 LOD0（LOD 依 10 m）的差 ＝ 整批切換的量
//   height_sweep：同一視角，鏡頭由 3.9 m 升到 6.1 m、每步 2 cm，每步只因 LOD 造成的變化取最大
//   walk：眼高 1.7 m 在 c 所在部件南側的通道朝北看、往東走 1.2 m（一格），每步 5 cm（步行約一幀）；每步的跳變取最大值
// 另存截圖：height 兩張、walk 跳變最大的一步前後、士兵正面／背面（3/4 後側）／鞋的近看。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { HC_GPU } from './test_hc_util.mjs';

const OUT = process.argv[2] ?? '../.agent-team/shots';
const TAG = process.argv[3] ?? 'run';
fs.mkdirSync(OUT, { recursive: true });
const W = 960, H = 540;
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await b.newPage({ viewport: { width: W, height: H } });
await page.addInitScript(HC_GPU);
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${process.env.HC_URL ?? 'http://localhost:5173/'}?scene=human_computer&record&w=${W}&h=${H}`);
await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 120000 });

const res = await page.evaluate(async ({ W, H }) => {
  const d = window.trisolaris.debug, THREE = d.THREE, cam = d.camera, gpu = window.__hc;
  window.trisolaris.renderFrame(1);   // 初始化（電影鏡頭第 1 幀），之後鏡頭與 LOD 都手動設定
  // 第 1 幀正在淡入（曝光 0）且開著錄影景深：還原曝光、關景深，否則畫面全黑或 LOD 的差異被模糊蓋掉
  d.renderer.toneMappingExposure = d.EXPOSURE; d.dof.enabled = false;
  cam.fov = 60; cam.updateProjectionMatrix();
  const T = 30.0, pixAng = 2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) / H;
  const lodCam = cam.clone();
  const setCam = (c, p, at) => { c.position.set(...p); c.lookAt(...at); c.updateMatrixWorld(); };
  const shot = (p, at, lodP = p, lodAt = at) => {
    setCam(cam, p, at);
    setCam(lodCam, lodP, lodAt);
    d.army.update(lodCam, T, pixAng);
    gpu.draw();
    return gpu.read(0, 0, W, H);
  };
  const diff = (a, c) => { let n = 0; for (let i = 0; i < a.length; i += 4)
    if (Math.max(Math.abs(a[i] - c[i]), Math.abs(a[i + 1] - c[i + 1]), Math.abs(a[i + 2] - c[i + 2])) > 25) n++; return n; };
  const png = () => d.renderer.domElement.toDataURL('image/png');
  const g = d.grid.center(2720, 310), cx = g.x, cz = g.z;
  const out = { soldier: [cx, cz], occupied: d.grid.occupied(2720, 310), shots: {} };

  // 1. 鏡頭跨過 6 m
  const P = (y) => [cx, y, cz + 3], A = [cx, 1.2, cz];
  const lo = shot(P(6.1), A, P(5.9), A); out.shots.height_59 = png();
  const hi = shot(P(6.1), A, P(6.1), A); out.shots.height_61 = png();
  out.height = diff(lo, hi);
  const allH = shot(P(6.1), A, [cx, 1.7, cz + 3], A), allL0 = shot(P(6.1), A, [cx, 10, cz + 3], A);
  out.h_vs_l0 = diff(allH, allL0);
  // 鏡頭由 3.9 m 升到 6.1 m（H 的高度漸變帶 4~6 m 加兩端），每步 2 cm（同 review 的 5.99 → 6.01 m）：
  // 每步只因 LOD 造成的變化取最大
  const sweep = [];
  for (let k = 0; k < 110; k++) { const y = 3.9 + 0.02 * k; sweep.push(diff(shot(P(y + 0.02), A, P(y), A), shot(P(y + 0.02), A))); }
  const mk = sweep.indexOf(Math.max(...sweep));
  out.height_sweep = { max: sweep[mk], at: +(3.9 + 0.02 * mk).toFixed(2), sum: sweep.reduce((a, c) => a + c, 0) };

  // 2. 眼高 1.7 m 站在部件南側的通道（第一排南方 3 m）朝北看，往東走 1.2 m（一格）：高細節窗口每跨一格整體平移，
  //    東西兩側 ~6 m 外的窗口邊界（第 2~5 排）是 review 指出「前後排突然失去五官、冒出三條紅線」的地方
  const wx = cx + 6.0 + 0.3, wz0 = cz + 3;
  const Wp = (k) => [wx + 0.05 * k, 1.7, wz0], Wa = (k) => [wx + 0.05 * k, 1.2, wz0 - 10];
  let prev = shot(Wp(0), Wa(0)), worst = { n: -1, k: -1 };
  const steps = [];
  for (let k = 1; k <= 24; k++) {
    const frozen = shot(Wp(k), Wa(k), Wp(k - 1), Wa(k - 1));
    const now = shot(Wp(k), Wa(k));
    const n = diff(frozen, now);
    steps.push(n);
    if (n > worst.n) worst = { n, k };
    prev = now;
  }
  out.walk = { max: worst.n, at: worst.k, steps };
  shot(Wp(worst.k), Wa(worst.k), Wp(worst.k - 1), Wa(worst.k - 1)); out.shots.walk_before_step = png();
  shot(Wp(worst.k), Wa(worst.k)); out.shots.walk_after_step = png();
  // walk 的參考：同一位置，近處 H（正常）與全部 LOD0 的差
  out.walk_h_vs_l0 = diff(shot(Wp(0), Wa(0)), shot(Wp(0), Wa(0), [wx, 10, wz0], Wa(0)));

  // 3. 近看：c 是部件西南角的士兵（西側是 36 m 主幹、南側是通道），正面、3/4 後側、鞋
  cam.fov = 50; cam.updateProjectionMatrix();
  shot([cx + 0.15, 1.45, cz + 1.7], [cx, 1.15, cz]); out.shots.front = png();
  shot([cx - 1.25, 1.45, cz - 1.0], [cx, 1.15, cz]); out.shots.back = png();
  shot([cx - 0.35, 0.55, cz + 0.9], [cx, 0.08, cz]); out.shots.shoes = png();
  shot([cx + 0.05, 1.62, cz + 0.55], [cx, 1.58, cz]); out.shots.face = png();
  return out;
}, { W, H });

for (const [k, v] of Object.entries(res.shots)) fs.writeFileSync(path.join(OUT, `${TAG}_${k}.png`), Buffer.from(v.split(',')[1], 'base64'));
delete res.shots;
console.log(JSON.stringify(res));
console.log(`=== ${TAG}: height 5.9→6.1 m ${res.height} px（整批 H↔LOD0 ${res.h_vs_l0} px）；`
  + `3.9→6.1 m 每 2 cm 最大 ${res.height_sweep.max} px @ ${res.height_sweep.at} m；`
  + `walk 每步最大 ${res.walk.max} px（第 ${res.walk.at} 步；整批 ${res.walk_h_vs_l0} px）===`);
if (errors.length) console.log('errors:', errors.slice(0, 5));
await b.close();
