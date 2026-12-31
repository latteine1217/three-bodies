// 三體推演物理測試（不需瀏覽器）：守恆、週期解、邊界收束、行星不受收束力、輸入檢查。用法：node scripts/test_ce_nbody.mjs
import { NBody, STEP, FIG8_PERIOD, figure8, randomBound, parseInput, sunRadius, luminosity, blackbody, DEFAULTS, T_REF } from '../src/scenes/chaotic_era/nbody.js';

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
  // 太陽 C 帶著行星（a = 0.15）飛出圈外，A、B 互繞：相對質心的能量瞬間為正，但行星始終繞著 C
  const carry = new NBody({ mass: [1, 1, 1], pos: [[-0.4, 0, 0], [0.4, 0, 0], [0, 2, 0], [0.15, 2, 0]], vel: [[0, -0.7, 0], [0, -2.3, 0], [0, 3, 0], [0, 3 + Math.sqrt(1 / 0.15), 0]] });
  let wrong = 0, far = 0, out = 0;
  while (carry.t < 2.5 && carry.crashed < 0) { carry.step(); wrong += carry.ejected(); far = Math.max(far, carry.sunDistance(2)); out = Math.max(out, carry.radii()[2]); }
  check('繞著飛出圈外的太陽時不算甩出', wrong === 0 && out > 3 && far < 0.4, `太陽 C 最遠 ${out.toFixed(2)}，行星離 C ≤ ${far.toFixed(3)}，誤判 ${wrong} 步`);
  const hit = figure8(); hit.vel[3] = [...hit.vel[0]];   // 相對太陽 A 靜止：直接墜入
  check('行星撞上太陽的判定', run(new NBody(hit), 0.5).crashed === 0, '墜入太陽 A');
}

// 4. 隨機預設：受束縛、收束下有界
{
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let far = 0, worst = 0, done = 0, hit = 0;
  while (done < 6 && hit < 60) {   // 太陽相撞的組提前停止，不算數，換下一組
    const s = new NBody(randomBound(rnd)); let r = 0;
    while (s.t < 15 - 1e-9 && !s.collision) { s.step(); if (s.steps % 200 === 0) r = Math.max(r, ...s.radii()); }
    worst = Math.max(worst, Math.abs(s.drift()));
    if (s.collision) { hit++; continue; }
    done++; far = Math.max(far, r);
  }
  check('隨機預設能量漂移 < 1e-3', worst < 1e-3, worst.toExponential(1));
  check('隨機預設有界', done === 6 && far < 2 * DEFAULTS.containR, `${done} 組各 15 單位（另有 ${hit} 組相撞而換掉），最遠 ${far.toFixed(2)}，能量漂移最大 ${worst.toExponential(1)}`);
}

// 5. 固定步長：兩顆太陽以拋物線軌道掠過，近日距只比接觸距離大 5%（不相撞時最近的情況），全程取最大漂移。
// 三顆同質量才會走固定步長；質量小的要等分成多份（sub），公式失效時質量 0.02 的漂移約 3e-4
for (const [m, sub] of [[0.02, 14], [0.1, 5], [1, 1], [3, 1], [10, 1]]) {
  const touch = 2 * sunRadius(m), q = 1.05 * touch, r = 25 * touch, v = Math.sqrt(4 * m / r), vt = Math.sqrt(4 * m * q) / r, vr = -Math.sqrt(v * v - vt * vt), T = 1.5 * r / v;
  const s = new NBody({ mass: [m, m, m], pos: [[r / 2, 0, 0], [-r / 2, 0, 0], [0, 0, 60], [0, 0, -60]], vel: [[vr / 2, vt / 2, 0], [-vr / 2, -vt / 2, 0], [0, 0, 0], [0, 0, 0]] }, { contain: false });
  let worst = 0, near = 9;
  run(s, T, () => { worst = Math.max(worst, Math.abs(s.drift())); near = Math.min(near, Math.hypot(s.x[0] - s.x[3], s.x[1] - s.x[4])); });
  check(`質量 ${m} 固定步長近掠能量漂移 < 1e-6`, worst < 1e-6 && !s.adaptive && s.sub === sub && Math.abs(near / q - 1) < 0.01 && !s.collision && Math.abs(s.t - T) < STEP, `${worst.toExponential(1)}，最近 ${near.toFixed(4)}，步長 1e-4 / ${s.sub}`);
}
// 三顆靜止墜落（對稱，A、B 正面相撞）必須停在接觸處，到停止為止能量仍守恆
for (const m of [1, 3, 10]) {
  const f = run(new NBody({ mass: [m, m, m], pos: [[-1, 0, 0], [1, 0, 0], [0, 2, 0], [0, -2, 0]], vel: [0, 1, 2, 3].map(() => [0, 0, 0]) }), 2);
  check(`質量 ${m} 靜止墜落停在接觸處`, f.collision?.i === 0 && f.collision.j === 1 && Math.abs(f.drift()) < 1e-6, `t = ${f.collision?.t.toFixed(3)}，漂移 ${f.drift().toExponential(1)}`);
}

// 5b. 太陽相撞：在接觸的那一步停住，之後不再前進；極小質量不會因步長過密而停擺
{
  const still = (mass, d = 0.5) => ({ mass, pos: [[-d, 0, 0], [d, 0, 0], [0, 5, 0], [0, -5, 0]], vel: [0, 1, 2, 3].map(() => [0, 0, 0]) });
  const gap = (s) => Math.hypot(s.x[0] - s.x[3], s.x[1] - s.x[4], s.x[2] - s.x[5]);
  const s = run(new NBody(still([1, 1, 1])), 2), hit = s.collision, x = s.x.slice(), n = s.steps;
  s.step();
  const free = run(new NBody(still([1, 1, 1]), { collide: false }), 0.3);
  check('太陽相撞即停止', hit?.i === 0 && hit.j === 1 && hit.t === s.t && gap(s) < 0.04 && gap(s) > 0.038 && s.steps === n && x.every((v, i) => v === s.x[i]) && free.collision === null, `t = ${hit?.t.toFixed(4)}，距離 ${gap(s).toFixed(4)}`);
  const rows = [1e-2, 1e-4, 1e-8, 1e-300].map((m) => { const q = new NBody(still([1, m, m], 0.2)); let inner = 0; const f = q.advance.bind(q); q.advance = (h) => { inner++; f(h); }; run(q, 0.3); return { m, q, inner }; });
  // 輸入允許的最小質量、最大速度對撞：接觸距離 1.6e-4，仍必須判定到（起點錯開，讓步與接觸的相位不同）
  const miss = [...Array(20)].filter((_, k) => { const q = new NBody({ mass: [0.001, 0.001, 1], pos: [[-0.1 - k * 3.7e-5, 0, 0], [0.1, 0, 0], [0, 5, 0], [0, -5, 0]], vel: [[30, 0, 0], [-30, 0, 0], [0, 0, 0], [0, 0, 0]] }); run(q, 0.01); return !q.collision; }).length;
  check('質量下限 0.001 以最大速度對撞仍判定相撞', miss === 0, `20 次漏判 ${miss} 次`);
  check('極小質量：步數有上限、結果有限、會相撞', rows.every(({ q, inner }) => q.sub <= 16 && inner <= 250 * 3000 && q.x.every(Number.isFinite) && q.collision?.j === 1), rows.map(({ m, q, inner }) => `${m}：${inner} 步、t = ${q.collision?.t.toFixed(3)}`).join('；'));
}

// 5c. 點質量近掠：拋物線軌道，近日距 1e-3（太陽半徑的 1/20），全程能量相對誤差
{
  const q = 1e-3, r = 0.5, v = Math.sqrt(4 / r), vt = Math.sqrt(4 * q) / r, vr = -Math.sqrt(v * v - vt * vt);
  const s = new NBody({ mass: [1, 1, 1e-9], pos: [[r / 2, 0, 0], [-r / 2, 0, 0], [50, 0, 0], [0, 50, 0]], vel: [[vr / 2, vt / 2, 0], [-vr / 2, -vt / 2, 0], [0, 0, 0], [0, 0, 0]] }, { collide: false, contain: false });
  let worst = 0, near = 9, inner = 0; const f = s.advance.bind(s);
  s.advance = (h) => { inner++; f(h); worst = Math.max(worst, Math.abs(s.drift())); near = Math.min(near, Math.hypot(s.x[0] - s.x[3], s.x[1] - s.x[4])); };
  let peak = 0;
  for (let n = 0; n < 200; n++) { const a = inner; run(s, 0.002); peak = Math.max(peak, inner - a); }
  check('點質量近掠 1e-3：能量相對誤差 ≤ 1e-6', worst <= 1e-6 && Math.abs(near - q) < 1e-5 && peak <= 5000, `${worst.toExponential(1)}，最近 ${near.toExponential(3)}，每 20 個基準步長最多 ${peak} 步`);
}

// 6. 動能與位能恰好相消（E0 = 0）：漂移仍是有限的小數值
{
  const s = new NBody({ mass: [1, 1, 1], pos: [[-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0]], vel: [[0, Math.sqrt(1 + 2 * Math.SQRT2), 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]] }, { contain: false });
  const E0 = s.E0, d = [s.drift()];
  run(s, 0.1, () => d.push(s.drift()));
  check('總能量為 0 時漂移仍有限', Math.abs(E0) < 1e-12 && d.every((x) => Math.abs(x) < 1e-9), `E0 = ${E0}，最大 ${Math.max(...d.map(Math.abs)).toExponential(1)}`);
}

// 7. 光度、黑體色、輸入檢查
{
  const [cold, hot] = [blackbody(3000), blackbody(20000)];
  check('光度 ∝ R²T⁴、R ∝ M^0.8；黑體色冷紅熱藍', Math.abs(luminosity(1, 2 * T_REF) - 16) < 1e-9 && Math.abs(luminosity(2, T_REF) - 2 ** 1.6) < 1e-9 && cold[0] > cold[2] && hot[2] > hot[0], `3000 K ${cold.map((c) => c.toFixed(2))}，20000 K ${hot.map((c) => c.toFixed(2))}`);
  const raw = (edit) => { const q = figure8(), r = { mass: q.mass.map(String), temp: q.temp.map(String), pos: q.pos.map((p) => p.map(String)), vel: q.vel.map((p) => p.map(String)), contain: true, containR: '3', containK: '1', containDamp: '0.5' }; edit?.(r); return parseInput(r).errors.map((e) => e.key).join(); };
  const got = [raw(), raw((r) => { r.pos[1][2] = 'abc'; }), raw((r) => { r.vel[3][0] = ''; }), raw((r) => { r.mass[0] = '0'; }), raw((r) => { r.mass[2] = '-1'; }), raw((r) => { r.mass[1] = '0.0009'; }), raw((r) => { r.mass[1] = '0.001'; }), raw((r) => { r.temp[1] = '999'; }), raw((r) => { r.containR = 'x'; }), raw((r) => { r.pos[1] = [...r.pos[0]]; })];
  const want = ['', 'pos.1.2', 'vel.3.0', 'mass.0', 'mass.2', 'mass.1', '', 'temp.1', 'containR', 'pos.1.0'];
  check('輸入檢查', got.join('|') === want.join('|'), got.join(' | '));
}
process.exit(failed ? 1 : 0);
