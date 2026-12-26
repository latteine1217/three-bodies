// 人列計算機電路驗證：佈局合法性、8 位元加法器窮舉、穩定後改輸入、示範門真值表、決定性。
// 用法：node scripts/test_circuit.mjs [--ascii]   （--ascii 另印示範區 + bit 7、bit 6 切片的佈局圖）
import { buildLayout, Sim, TAU, DEMO_W, SLICE_W } from '../src/scenes/human_computer/circuit.js';

let failures = 0;
function check(cond, msg) {
  if (!cond) { failures++; if (failures <= 20) console.error('FAIL:', msg); }
}
function section(name) { console.log(`\n=== ${name} ===`); }

const L = buildLayout();
const { cells, width, height } = L;
const n = cells.length;

// ---------- 佈局檢查 ----------
section('Layout');
{
  const seen = new Map();
  const down = Array.from({ length: n }, () => []);
  cells.forEach((c, id) => {
    check(Number.isInteger(c.x) && Number.isInteger(c.y) && c.x >= 0 && c.x < width && c.y >= 0 && c.y < height,
      `cell ${id} (${c.x},${c.y}) 超出 ${width}x${height}`);
    const key = `${c.x},${c.y}`;
    check(!seen.has(key), `cell ${id} 與 ${seen.get(key)} 位置重複 (${key})`);
    seen.set(key, id);
    check(L.at(c.x, c.y) === id, `at(${key}) != ${id}`);
    for (const s of c.src) {
      check(Number.isInteger(s) && s >= 0 && s < n && s !== id, `cell ${id} 上游 ${s} 無效`);
      down[s]?.push(id);
    }
    const S = c.src.map((s) => cells[s]);
    if (c.kind === 'input') {
      check(c.src.length === 0, `input ${id} 不應有上游`);
      check(L.inputOf(id) !== null, `input ${id} 沒有 inputOf 資訊`);
    } else if (c.kind === 'relay') {
      check(c.src.length === 1, `relay ${id} 上游數 ${c.src.length} != 1`);
      if (S[0]) check(Math.abs(S[0].x - c.x) + Math.abs(S[0].y - c.y) === 1, `relay ${id} (${key}) 與上游不相鄰`);
    } else if (c.kind === 'gate') {
      if (c.op === 'NOT') {
        check(c.src.length === 1 && S[0].x === c.x && S[0].y === c.y - 1, `NOT ${id} (${key}) 形狀錯誤`);
      } else {
        check(['AND', 'OR', 'XOR'].includes(c.op), `gate ${id} op=${c.op} 無效`);
        check(c.src.length === 2 && S[0].x === c.x - 1 && S[0].y === c.y - 1 && S[1].x === c.x + 1 && S[1].y === c.y - 1,
          `gate ${id} ${c.op} (${key}) 不符三人門形狀`);
      }
      for (const s of c.src) check(cells[s].kind !== 'gate', `gate ${id} 的輸入 ${s} 應為導線末端或輸入兵，不是門輸出`);
    } else check(false, `cell ${id} kind=${c.kind} 無效`);
    if (c.kind !== 'input') check(L.inputOf(id) === null, `非輸入兵 ${id} 卻有 inputOf`);
  });
  check(L.at(-1, 0) === -1 && L.at(width, 0) === -1 && L.at(0, height) === -1, 'at() 範圍外應回傳 -1');

  // 無循環（Kahn 拓樸排序）
  const indeg = cells.map((c) => c.src.length);
  const q = indeg.flatMap((d, i) => (d === 0 ? [i] : []));
  let visited = 0;
  while (q.length) { const i = q.pop(); visited++; for (const d of down[i]) if (--indeg[d] === 0) q.push(d); }
  check(visited === n, `有循環：拓樸排序只走到 ${visited}/${n}`);

  // 沒有懸空的傳令兵：非終點的 relay / gate 都要有下游
  const sinks = new Set([...L.outputs, ...L.demo.map((g) => g.out)]);
  cells.forEach((c, id) => {
    if (c.kind !== 'input' && !sinks.has(id)) check(down[id].length > 0, `cell ${id} (${c.x},${c.y}) 沒有下游`);
    if (c.kind === 'input') check(down[id].length > 0, `input ${id} 沒有下游`);
  });

  // 介面結構
  const { a, b, cin } = L.inputs;
  check(a.length === 8 && b.length === 8 && L.outputs.length === 9, 'inputs.a/b 應各 8 位元、outputs 應 9 個');
  for (let k = 0; k < 8; k++) {
    for (const [arr, name] of [[a, 'a'], [b, 'b']]) {
      check(arr[k].length >= 1, `${name}[${k}] 沒有複本`);
      for (const id of arr[k]) { const info = L.inputOf(id); check(info?.name === name && info.bit === k, `inputOf(${id}) != ${name}${k}`); }
    }
  }
  check(L.inputOf(cin)?.name === 'cin', 'inputOf(cin) 錯誤');
  for (const id of L.outputs) check(cells[id].y === height - 1, `輸出 ${id} 不在最南排`);
  L.demo.forEach((g, gi) => g.in.forEach((id, pin) => {
    const info = L.inputOf(id);
    check(info?.name === 'demo' && info.gate === gi && info.pin === pin, `demo ${gi} pin ${pin} inputOf 錯誤`);
  }));
  check(L.demo.map((g) => g.op).join() === 'AND,OR,XOR,NOT', 'demo 應為 AND,OR,XOR,NOT');

  const count = (k) => cells.filter((c) => c.kind === k).length;
  console.log(`grid ${width} x ${height}, ${n} cells: ${count('input')} input / ${count('relay')} relay / ${count('gate')} gate`);
  console.log(failures === 0 ? 'layout OK: in-bounds, unique positions, relays adjacent with 1 upstream, gate shapes, acyclic, no dangling wires'
    : `layout FAILED (${failures})`);
}
if (failures) process.exit(1);

// ---------- 輔助 ----------
const sim = new Sim(L);
const adderCells = cells.map((_, id) => id).filter((id) => L.inputOf(id)?.name !== 'demo' && !L.demo.some((g) => g.out === id));
function lastChange() {
  let m = -Infinity;
  for (const id of adderCells) if (sim.changedAt(id) > m) m = sim.changedAt(id);
  return m;
}
function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- 窮舉（從 reset 下令） ----------
section('Exhaustive from reset');
let worst = { dt: -Infinity, a: 0, b: 0, cin: 0 };
{
  const t0 = performance.now();
  let bad = 0;
  for (let cin = 0; cin <= 1; cin++) for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) {
    sim.reset();
    sim.setAdder(a, b, cin, 0);
    sim.advance(Infinity);
    const got = sim.readAdder();
    if (got !== a + b + cin || sim.pending !== 0) { bad++; check(false, `${a}+${b}+${cin}: got ${got}, pending ${sim.pending}`); }
    const dt = lastChange();
    if (dt > worst.dt) worst = { dt, a, b, cin };
  }
  console.log(`131072 cases, ${bad} wrong, ${((performance.now() - t0) / 1000).toFixed(1)} s wall`);
  console.log(`TAU = ${TAU}: worst settle from reset = ${worst.dt.toFixed(2)} s (${(worst.dt / TAU).toFixed(0)} TAU) at a=${worst.a}, b=${worst.b}, cin=${worst.cin}`);
}

// ---------- 在穩定狀態上改輸入 / 未穩定就改輸入 ----------
section('Transitions (seed 20261227)');
{
  const rnd = mulberry32(20261227);
  const pick = () => [Math.floor(rnd() * 256), Math.floor(rnd() * 256), rnd() < 0.5 ? 0 : 1];
  let worstTr = { dt: -Infinity };
  for (const mode of ['settled', 'interrupted']) {
    sim.reset();
    let t = 0, bad = 0;
    let [a, b, cin] = pick();
    sim.setAdder(a, b, cin, t);
    sim.advance(Infinity);
    for (let i = 0; i < 2000; i++) {
      if (mode === 'interrupted') {
        // 先下一組輸入，跑到穩定前的隨機時刻就改下另一組
        const [ia, ib, ic] = pick();
        t = sim.now;
        sim.setAdder(ia, ib, ic, t);
        t += rnd() * worst.dt;
        sim.advance(t);
      } else t = sim.now;
      [a, b, cin] = pick();
      sim.setAdder(a, b, cin, t);
      sim.advance(Infinity);
      const got = sim.readAdder();
      if (got !== a + b + cin) { bad++; check(false, `${mode} #${i}: ${a}+${b}+${cin} got ${got}`); }
      if (mode === 'settled' && lastChange() - t > worstTr.dt) worstTr = { dt: lastChange() - t, a, b, cin };
    }
    console.log(`${mode}: 2000 transitions, ${bad} wrong`);
  }
  console.log(`worst settle for a settled→new transition: ${worstTr.dt.toFixed(2)} s`);
}

// ---------- 示範門真值表 ----------
section('Demo gates');
{
  const F = { AND: (p, q) => p & q, OR: (p, q) => p | q, XOR: (p, q) => p ^ q, NOT: (p) => 1 - p };
  for (const g of L.demo) {
    const rows = [];
    for (let m = 0; m < 1 << g.in.length; m++) {
      const bits = g.in.map((_, i) => (m >> i) & 1);
      sim.reset();
      g.in.forEach((id, i) => sim.setInput(id, bits[i], 0));
      sim.advance(Infinity);
      const got = sim.value(g.out), want = F[g.op](...bits);
      check(got === want, `${g.op}(${bits}) = ${got}, want ${want}`);
      rows.push(`${bits.join('')}->${got}`);
    }
    // 只有部分輸入下令時輸出維持待命
    sim.reset();
    if (g.in.length === 2) { sim.setInput(g.in[0], 1, 0); sim.advance(Infinity); check(sim.value(g.out) === -1, `${g.op} 缺一輸入應為 -1`); }
    console.log(`${g.op.padEnd(3)} ${rows.join('  ')}`);
  }
}

// ---------- 決定性 ----------
section('Determinism');
{
  const rnd = mulberry32(7);
  const script = Array.from({ length: 50 }, () => [Math.floor(rnd() * 256), Math.floor(rnd() * 256), rnd() < 0.5 ? 0 : 1, rnd()]);
  const dump = (s) => Array.from({ length: n }, (_, i) => `${s.value(i)}@${s.changedAt(i)}`).join();
  function trace(s) {
    s.reset();
    const snaps = [];
    let t = 0;
    for (const [a, b, cin, frac] of script) {
      s.setAdder(a, b, cin, t);
      t += frac * worst.dt;
      s.advance(t);
      snaps.push(dump(s));
    }
    s.advance(Infinity);
    snaps.push(dump(s));
    return snaps.join('|');
  }
  const r1 = trace(sim), r2 = trace(sim), r3 = trace(new Sim(buildLayout()));
  check(r1 === r2 && r1 === r3, '同一輸入序列的 value/changedAt 不一致');
  console.log(r1 === r2 && r1 === r3 ? 'identical value/changedAt across 2 runs on one Sim and 1 fresh Sim (50-step script)' : 'MISMATCH');
}

// ---------- ASCII 佈局圖 ----------
if (process.argv.includes('--ascii')) {
  section('ASCII layout (demo + bit 7 + bit 6)');
  const ch = (c) => c.kind === 'input' ? 'I' : c.kind === 'relay' ? (L.outputs.includes(L.at(c.x, c.y)) ? '@' : '+')
    : { AND: '&', OR: '|', XOR: '^', NOT: '!' }[c.op];
  const W = DEMO_W + 2 * SLICE_W;
  console.log('   ' + Array.from({ length: W }, (_, x) => (x === DEMO_W || x === DEMO_W + SLICE_W ? '|' : x % 10)).join(''));
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < W; x++) { const id = L.at(x, y); row += id < 0 ? '.' : ch(cells[id]); }
    console.log(String(y).padStart(2) + ' ' + row);
  }
  console.log("legend: I input, + relay, @ output relay, & AND, | OR, ^ XOR, ! NOT, . empty");
}

section('Result');
console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURE(S)`);
process.exit(failures ? 1 : 0);
