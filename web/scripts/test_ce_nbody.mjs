// 推演沙盒物理測試（不需瀏覽器）：守恆、週期解、邊界收束、行星不受收束力、輸入檢查。用法：node scripts/test_ce_nbody.mjs
import { NBody, FIG8_PERIOD, figure8, randomBound, parseInput, luminosity, blackbody, DEFAULTS, T_REF } from '../src/scenes/chaotic_era/nbody.js';

let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const run = (s, T, each) => { for (let i = Math.round(T / s.dt); i > 0; i--) { s.step(); each?.(s); } return s; };
const dist = (a, b, n = 9) => { let m = 0; for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

// 1. 8 字形解，關閉收束：能量守恆、回到起點
{
  const s = new NBody(figure8(), { contain: false }), x0 = s.x.slice();
  let worst = 0;
  run(s, FIG8_PERIOD);
  const one = dist(s.x, x0);
  run(s, FIG8_PERIOD * 9, () => { if (s.steps % 100 === 0) worst = Math.max(worst, Math.abs(s.drift())); });
  check('8 字形解 10 週期能量漂移 < 1e-6', worst < 1e-6, worst.toExponential(1));
  check('8 字形解回到起點附近', one < 0.005 && dist(s.x, x0) < 0.05, `1 週期 ${one.toExponential(1)}，10 週期 ${dist(s.x, x0).toExponential(1)}`);
}

// 2. 收束：太陽 C 帶逃逸速度向外飛。開啟時越界後減速折返，關閉時逃逸
// 質量不等：反作用力的分攤用錯質量時，等質量看不出來
const fling = () => ({ mass: [0.7, 1, 1.5], pos: [[-0.5, 0, 0], [0.5, 0, 0], [0, 2, 0], [0, -1.5, 0]], vel: [[0, -0.7, 0], [0, 0.7, 0], [0, 3, 0], [1.2, 0, 0]] });
{
  const s = new NBody(fling());
  let rmax = 0, far = 0, crossed = null, turned = null, prev = 0, worst = 0;
  run(s, 60, () => {
    const r = s.radii(); rmax = Math.max(rmax, ...r);
    if (crossed === null && r[2] > DEFAULTS.containR) crossed = s.t;
    if (crossed !== null && turned === null && r[2] < prev) { turned = s.t; far = prev; }
    prev = r[2];
    if (s.steps % 100 === 0) { worst = Math.max(worst, Math.abs(s.drift())); }
  });
  check('收束開啟：越界後減速折返，最大距離有界', crossed !== null && turned > crossed && rmax < 2 * DEFAULTS.containR, `t=${crossed?.toFixed(2)} 越界、t=${turned?.toFixed(2)} 於 ${far.toFixed(2)} 折返，60 單位內最遠 ${rmax.toFixed(2)}`);
  check('收束期間能量帳平衡（含彈簧位能與阻尼耗散）', worst < 1e-3 && s.dissipated > 0, `漂移 ${worst.toExponential(1)}，阻尼帶走 ${s.dissipated.toFixed(3)}`);
  const c = [...s.centerOfMass()], want = [0.15 / 3.2, (3 + 4.71 * s.t) / 3.2, 0];   // 總質量 3.2、初始動量 (0, 4.71, 0)
  check('收束不改變總動量', dist(c, want, 3) < 1e-6, `質心偏差 ${dist(c, want, 3).toExponential(1)}`);
  const f = run(new NBody(fling(), { contain: false }), 20);
  check('收束關閉：太陽逃逸', f.radii()[2] > 10, `t=20 距離 ${f.radii()[2].toFixed(1)}`);
}

// 3. 行星不受收束力：在圈外時，開關收束的加速度完全相同；高速時會被甩出
{
  const init = { ...figure8() };
  init.pos = [...init.pos.slice(0, 3), [0, 5, 0]]; init.vel = [...init.vel.slice(0, 3), [0, 3, 0]];
  const a = [true, false].map((contain) => { const s = new NBody(init, { contain }); s.accelerations(); return [...s.a.slice(9)]; });
  const s = run(new NBody(init), 5);
  check('行星不受收束力', a[0].every((x, i) => x === a[1][i]) && Math.hypot(...a[0]) > 0, a[0].map((x) => x.toFixed(4)).join(' '));
  check('行星被甩出的判定', s.ejected() && !new NBody(figure8()).ejected(), `距離 ${Math.hypot(...s.x.slice(9)).toFixed(1)}`);
  const hit = figure8(); hit.vel[3] = [...hit.vel[0]];   // 相對太陽 A 靜止：直接墜入
  check('行星撞上太陽的判定', run(new NBody(hit), 0.5).crashed === 0, '墜入太陽 A');
}

// 4. 隨機預設：受束縛、收束下有界
{
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let far = 0, worst = 0;
  for (let i = 0; i < 6; i++) { const s = new NBody(randomBound(rnd)); run(s, 15, () => { if (s.steps % 200 === 0) far = Math.max(far, ...s.radii()); }); worst = Math.max(worst, Math.abs(s.drift())); }
  check('隨機預設能量漂移 < 1e-3', worst < 1e-3, worst.toExponential(1));
  check('隨機預設有界', far < 2 * DEFAULTS.containR, `6 組各 15 單位，最遠 ${far.toFixed(2)}，能量漂移最大 ${worst.toExponential(1)}`);
}

// 5. 大質量：三顆太陽靜止墜落後近掠，全程取最大漂移；步長在推演期間不變
for (const m of [1, 3, 10]) {
  const s = new NBody({ mass: [m, m, m], pos: [[-1, 0, 0], [1, 0, 0], [0, 2, 0], [0, -2, 0]], vel: [0, 1, 2, 3].map(() => [0, 0, 0]) }), dt = s.dt;
  let worst = 0;
  run(s, 2, () => { worst = Math.max(worst, Math.abs(s.drift())); });
  check(`質量 ${m} 近掠能量漂移 < 1e-3`, worst < 1e-3 && s.dt === dt && Math.abs(s.t - 2) < 1e-9, `${worst.toExponential(1)}，步長 ${dt.toExponential(2)}`);
}

// 6. 動能與位能恰好相消（E0 = 0）：漂移仍是有限的小數值
{
  const s = new NBody({ mass: [1, 1, 1], pos: [[-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0]], vel: [[0, 1.9566313710704517, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] }, { contain: false });
  const E0 = s.E0, d = [s.drift()];
  run(s, 0.1, () => d.push(s.drift()));
  check('總能量為 0 時漂移仍有限', Math.abs(E0) < 1e-12 && d.every((x) => Math.abs(x) < 1e-9), `E0 = ${E0}，最大 ${Math.max(...d.map(Math.abs)).toExponential(1)}`);
}

// 7. 光度、黑體色、輸入檢查
{
  const [cold, hot] = [blackbody(3000), blackbody(20000)];
  check('光度 ∝ R²T⁴、R ∝ M^0.8；黑體色冷紅熱藍', Math.abs(luminosity(1, 2 * T_REF) - 16) < 1e-9 && Math.abs(luminosity(2, T_REF) - 2 ** 1.6) < 1e-9 && cold[0] > cold[2] && hot[2] > hot[0], `3000 K ${cold.map((c) => c.toFixed(2))}，20000 K ${hot.map((c) => c.toFixed(2))}`);
  const raw = (edit) => { const q = figure8(), r = { mass: q.mass.map(String), temp: q.temp.map(String), pos: q.pos.map((p) => p.map(String)), vel: q.vel.map((p) => p.map(String)), contain: true, containR: '3', containK: '1', containDamp: '0.5' }; edit?.(r); return parseInput(r).errors.map((e) => e.key).join(); };
  const got = [raw(), raw((r) => { r.pos[1][2] = 'abc'; }), raw((r) => { r.vel[3][0] = ''; }), raw((r) => { r.mass[0] = '0'; }), raw((r) => { r.mass[2] = '-1'; }), raw((r) => { r.temp[1] = '999'; }), raw((r) => { r.containR = 'x'; }), raw((r) => { r.pos[1] = [...r.pos[0]]; })];
  const want = ['', 'pos.1.2', 'vel.3.0', 'mass.0', 'mass.2', 'temp.1', 'containR', 'pos.1.0'];
  check('輸入檢查', got.join('|') === want.join('|'), got.join(' | '));
}
process.exit(failed ? 1 : 0);
