// 人列計算機的士兵級邏輯模擬：8 位元 ripple-carry 加法器 + 4 個示範門（純 JS，不依賴 three 或瀏覽器）。
//
// 座標：x 向東遞增、y 向南遞增；y = 0 是最北一排，訊號由北往南流，結果在最南排（觀陣台在南方）。
// 每名士兵佔一格；狀態 -1 = 待命、0 = 白旗、1 = 黑旗。
//   input：輸入兵（terminal），由 setInput 下令。
//   relay：傳令兵，複製唯一上游（上下左右相鄰）；同一傳令兵可分支給多個下游。
//   gate ：門輸出兵。三人門 in1 (x,y)、in2 (x+2,y)、out (x+1,y+1)；NOT 門 in (x,y)、out (x,y+1)。
//
// 佈局（寬 DEMO_W + 8 * 15 = 136、高 12）：
//   示範區 x 0..15：AND / OR / XOR 的輸入兵在 (1,3)(5,7)(9,11) @ y=10，輸出在 (2)(6)(10) @ y=11；
//     NOT 輸入 (13,10)、輸出 (13,11)。輸出放最南排，與加法器結果同排。
//   位元切片寬 15、高 12，bit k 原點 x = DEMO_W + (7 - k) * 15（bit 0 在最東）。切片內 local 座標：
//     輸入兵 y=2：a 在 x=1,5,11；b 在 x=3,7,13（同一位元三個複本同時下令，避免導線交叉）。
//     第一層：A1 = AND(a@1, b@3) → (2,3)；X1 = XOR(a@5, b@7) → (6,3)；X1' = XOR(a@11, b@13) → (12,3)。
//     進位軌：(14,0) 向西到 (9,0)，再往南到 (9,5)。bit 0 的 (14,0) 是 cin 輸入兵，其餘位元的 (14,0)
//       接東側切片 cout 導線的末端 (0,0)。
//     導線：X1 (6,4)→(7,4)→(7,5)；X1' (12,4)→(11,4)→(11,5)。
//     第二層：A2 = AND(X1@(7,5), cin@(9,5)) → (8,6)；S = XOR(cin@(9,5), X1'@(11,5)) → (10,6)。
//       (9,5) 的 cin 兵同時是兩個門的輸入。
//     導線：A1 (2,4)..(2,8)；A2 (8,7)→(4,7)→(4,8)；S (10,7)..(10,11)，(10,11) 即輸出位元 S_k。
//     第三層：cout = OR(A1@(2,8), A2@(4,8)) → (3,9)。
//     cout 導線：bit 0..6 走 (2,9)→(0,9)→(0,0)，接西側切片的 (14,0)；bit 7 走 (3,10)→(3,11) 作為 C8。
//   以上即任務建議的佈局，未發生衝突，沒有調整。
//
// 模擬語意（事件驅動、可重現）：
//   某格在時間 t 改變值 → 所有下游在 t + tau 重新求值；結果與目前值不同才改變並繼續傳。
//   同一格同一時間只排一個事件；同時間的事件依 cell id 遞增處理。
//   輸入兵：setInput(id, v, t) 於 t + tau 舉旗。

export const TAU = 0.3;
export const DEMO_W = 16;
export const SLICE_W = 15;
export const HEIGHT = 12;
export const BITS = 8;

// 由一串轉折點展開成逐格路徑（含第一點；相鄰兩點須同列或同行）。
function poly(...corners) {
  const out = [corners[0]];
  for (let i = 1; i < corners.length; i++) {
    let [x, y] = corners[i - 1];
    const [tx, ty] = corners[i];
    if (x !== tx && y !== ty) throw new Error(`poly: (${x},${y})→(${tx},${ty}) 不是直線`);
    while (x !== tx || y !== ty) {
      x += Math.sign(tx - x); y += Math.sign(ty - y);
      out.push([x, y]);
    }
  }
  return out;
}

export function buildLayout() {
  const width = DEMO_W + BITS * SLICE_W, height = HEIGHT;
  const cells = [];
  const grid = new Int32Array(width * height).fill(-1);
  const inputInfo = new Map();

  function place(x, y, kind, src, op) {
    if (x < 0 || x >= width || y < 0 || y >= height) throw new Error(`cell (${x},${y}) 超出範圍`);
    if (grid[y * width + x] !== -1) throw new Error(`cell (${x},${y}) 已被佔用`);
    const id = cells.length;
    const c = { x, y, kind, src };
    if (op) c.op = op;
    cells.push(c);
    grid[y * width + x] = id;
    return id;
  }
  const input = (x, y, info) => { const id = place(x, y, 'input', []); inputInfo.set(id, info); return id; };
  const wire = (from, path) => path.reduce((prev, [x, y]) => place(x, y, 'relay', [prev]), from);
  const gate = (op, in1, in2) => place(cells[in1].x + 1, cells[in1].y + 1, 'gate', [in1, in2], op);
  const not = (inp) => place(cells[inp].x, cells[inp].y + 1, 'gate', [inp], 'NOT');

  // 示範區
  const demo = [];
  [['AND', 1], ['OR', 5], ['XOR', 9]].forEach(([op, x], g) => {
    const i1 = input(x, 10, { name: 'demo', gate: g, pin: 0 });
    const i2 = input(x + 2, 10, { name: 'demo', gate: g, pin: 1 });
    demo.push({ op, in: [i1, i2], out: gate(op, i1, i2) });
  });
  const ni = input(13, 10, { name: 'demo', gate: 3, pin: 0 });
  demo.push({ op: 'NOT', in: [ni], out: not(ni) });

  // 加法器切片：bit 0 先建（最東），cout 往西接下一位元
  const a = [], b = [], outputs = new Array(BITS + 1);
  let cin = -1, carry = -1;
  for (let k = 0; k < BITS; k++) {
    const ox = DEMO_W + (BITS - 1 - k) * SLICE_W;
    const P = (pts) => pts.map(([x, y]) => [ox + x, y]);
    const ak = [1, 5, 11].map((x) => input(ox + x, 2, { name: 'a', bit: k }));
    const bk = [3, 7, 13].map((x) => input(ox + x, 2, { name: 'b', bit: k }));
    a.push(ak); b.push(bk);

    const railHead = k === 0 ? (cin = input(ox + 14, 0, { name: 'cin' })) : wire(carry, P([[14, 0]]));
    const cinTap = wire(railHead, P(poly([13, 0], [9, 0], [9, 5])));

    const A1 = gate('AND', ak[0], bk[0]);
    const X1 = gate('XOR', ak[1], bk[1]);
    const X1b = gate('XOR', ak[2], bk[2]);
    const x1In = wire(X1, P(poly([6, 4], [7, 4], [7, 5])));
    const x1bIn = wire(X1b, P(poly([12, 4], [11, 4], [11, 5])));
    const A2 = gate('AND', x1In, cinTap);
    const S = gate('XOR', cinTap, x1bIn);
    outputs[k] = wire(S, P(poly([10, 7], [10, 11])));
    const a1In = wire(A1, P(poly([2, 4], [2, 8])));
    const a2In = wire(A2, P(poly([8, 7], [4, 7], [4, 8])));
    const cout = gate('OR', a1In, a2In);
    if (k < BITS - 1) carry = wire(cout, P(poly([2, 9], [0, 9], [0, 0])));
    else outputs[BITS] = wire(cout, P(poly([3, 10], [3, 11])));
  }

  return {
    width, height, cells, demo, outputs,
    inputs: { a, b, cin },
    at(x, y) {
      return x >= 0 && x < width && y >= 0 && y < height ? grid[y * width + x] : -1;
    },
    inputOf(id) {
      const info = inputInfo.get(id);
      return info ? { ...info } : null;
    },
  };
}

const K_INPUT = 0, K_RELAY = 1, K_GATE = 2;
const OP_CODE = { AND: 0, OR: 1, XOR: 2, NOT: 3 };

export class Sim {
  constructor(layout, { tau = TAU } = {}) {
    if (!(tau > 0 && Number.isFinite(tau))) throw new Error(`tau 必須為正有限數，收到 ${tau}`);
    this.layout = layout;
    this.tau = tau;
    const cells = layout.cells, n = cells.length;
    this.kind = new Uint8Array(n);
    this.op = new Int8Array(n).fill(-1);
    this.src0 = new Int32Array(n).fill(-1);
    this.src1 = new Int32Array(n).fill(-1);
    const down = Array.from({ length: n }, () => []);
    cells.forEach((c, id) => {
      this.kind[id] = c.kind === 'input' ? K_INPUT : c.kind === 'relay' ? K_RELAY : K_GATE;
      if (c.kind === 'gate') this.op[id] = OP_CODE[c.op];
      if (c.src.length > 0) this.src0[id] = c.src[0];
      if (c.src.length > 1) this.src1[id] = c.src[1];
      for (const s of c.src) down[s].push(id); // id 遞增迭代，下游清單自然有序
    });
    this.down = down.map((l) => Int32Array.from(l));
    this.val = new Int8Array(n);
    this.changed = new Float64Array(n);
    this.lastSched = new Float64Array(n); // 每格最後排定的求值時間；排程時間單調不減，比對最後一個即可去重
    this.reset();
  }

  reset() {
    this.val.fill(-1);
    this.changed.fill(-Infinity);
    this.lastSched.fill(-Infinity);
    this.heapT = [];
    this.heapId = [];
    this.pendingIn = new Map(); // input id → Map(事件時間 → 值)
    this._now = -Infinity;     // 最後處理的事件時間
  }

  // 最後處理的事件時間；setInput 的 t 不可早於它（保證事件時間單調）。
  get now() { return this._now; }
  get pending() { return this.heapT.length; }
  nextEventTime() { return this.heapT.length ? this.heapT[0] : Infinity; }
  // 佇列中是否有 pred(cell id) 為真的事件（例如只看加法器、不看示範門）
  hasPending(pred) { return this.heapId.some(pred); }
  value(id) { return this.val[id]; }
  changedAt(id) { return this.changed[id]; }

  setInput(id, value, t) {
    if (this.kind[id] !== K_INPUT || id < 0 || id >= this.val.length) throw new Error(`cell ${id} 不是輸入兵`);
    if (value !== 0 && value !== 1) throw new Error(`輸入值必須為 0 或 1，收到 ${value}`);
    if (!Number.isFinite(t) || t < this._now) throw new Error(`setInput 時間 t=${t} 早於已處理的事件時間 ${this._now}`);
    const te = t + this.tau;
    let m = this.pendingIn.get(id);
    if (!m) this.pendingIn.set(id, (m = new Map()));
    if (!m.has(te)) this._push(te, id);
    m.set(te, value); // 同一時間重複下令，以最後一次為準
  }

  setAdder(a, b, cin, t) {
    const { inputs } = this.layout;
    const bits = inputs.a.length;
    for (const [v, name] of [[a, 'a'], [b, 'b']]) {
      if (!Number.isInteger(v) || v < 0 || v >= 1 << bits) throw new Error(`${name}=${v} 超出 0..${(1 << bits) - 1}`);
    }
    for (let k = 0; k < bits; k++) {
      for (const id of inputs.a[k]) this.setInput(id, (a >> k) & 1, t);
      for (const id of inputs.b[k]) this.setInput(id, (b >> k) & 1, t);
    }
    this.setInput(inputs.cin, cin, t);
  }

  advance(t) {
    const { heapT, heapId, val, changed, down, lastSched, tau } = this;
    while (heapT.length && heapT[0] <= t) {
      const te = heapT[0], id = heapId[0];
      this._pop();
      this._now = te;
      let v;
      if (this.kind[id] === K_INPUT) {
        const m = this.pendingIn.get(id);
        v = m.get(te);
        m.delete(te);
      } else {
        v = this._eval(id);
      }
      if (v === val[id]) continue;
      val[id] = v;
      changed[id] = te;
      const tn = te + tau;
      for (const d of down[id]) {
        if (lastSched[d] !== tn) { lastSched[d] = tn; this._push(tn, d); }
      }
    }
  }

  readAdder() {
    let sum = 0;
    const outs = this.layout.outputs;
    for (let i = 0; i < outs.length; i++) {
      const v = this.val[outs[i]];
      if (v === -1) return null;
      sum += v << i;
    }
    return sum;
  }

  _eval(id) {
    const p = this.val[this.src0[id]];
    if (this.kind[id] === K_RELAY) return p;
    if (p === -1) return -1;
    const op = this.op[id];
    if (op === 3) return 1 - p;
    const q = this.val[this.src1[id]];
    if (q === -1) return -1;
    return op === 0 ? p & q : op === 1 ? p | q : p ^ q;
  }

  // 二元最小堆，鍵為 (時間, cell id)
  _less(i, j) {
    const ti = this.heapT[i], tj = this.heapT[j];
    return ti < tj || (ti === tj && this.heapId[i] < this.heapId[j]);
  }
  _swap(i, j) {
    const T = this.heapT, I = this.heapId;
    [T[i], T[j]] = [T[j], T[i]];
    [I[i], I[j]] = [I[j], I[i]];
  }
  _push(t, id) {
    this.heapT.push(t); this.heapId.push(id);
    let i = this.heapT.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this._less(i, p)) break;
      this._swap(i, p); i = p;
    }
  }
  _pop() {
    const T = this.heapT, I = this.heapId, last = T.length - 1;
    T[0] = T[last]; I[0] = I[last];
    T.pop(); I.pop();
    const n = T.length;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < n && this._less(l, m)) m = l;
      if (r < n && this._less(r, m)) m = r;
      if (m === i) break;
      this._swap(i, m); i = m;
    }
  }
}
