// 地表素材測試（不需瀏覽器）：地形重建公式、高度檔檢查、glb 物件名稱檢查、部署版俯視貼圖的打包與還原。
// 用法：node scripts/test_ce_ground.mjs（需先有 public/scenes/chaotic_era/ 的 scene.glb、rocks.glb、timeline.json）
import fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { parseHeights, buildTerrain, packMaps, unpackMaps, MAPS_DIM } from '../src/scenes/chaotic_era/terrain_mesh.js';
import { checkScene, checkRocks, partMaterial } from '../src/scenes/chaotic_era/ground_gpu.js';

let failed = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${info}`); if (!ok) failed++; };
const errorOf = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

// 與 terrain.py save_heights 相同的格式
function heightFile(nAng, radii, h) {
  const buf = new ArrayBuffer(16 + 8 * radii.length + 4 * (radii.length * nAng + 1));
  new Uint8Array(buf).set([...'TRH1'].map((c) => c.charCodeAt(0)));
  new Uint32Array(buf, 4, 2).set([nAng, radii.length]);
  new Float64Array(buf, 16, radii.length).set(radii);
  const out = new Float32Array(buf, 16 + 8 * radii.length);
  radii.forEach((r, i) => { for (let j = 0; j < nAng; j++) { const a = 2 * Math.PI * j / nAng; out[i * nAng + j] = h(r * Math.sin(a), r * Math.cos(a)); } });
  out[radii.length * nAng] = h(0, 0);
  return buf;
}
const sub3 = (p, a, b) => [0, 1, 2].map((k) => p[3 * a + k] - p[3 * b + k]);
const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];

// 1. 傾斜平面：頂點座標（x 東、z 南）、中心點、每個頂點的法線都等於平面法線（含接縫 j = 0、nAng − 1 與中心）
{
  const nAng = 8, radii = [1, 2, 4], plane = (x, y) => 0.3 * x - 0.2 * y + 5;
  const { position: p, normal: n, index } = buildTerrain(parseHeights(heightFile(nAng, radii, plane)));
  const at = (v) => [...p.subarray(3 * v, 3 * v + 3)], near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 1e-5);
  check('頂點座標：方位 0 朝北（-Z）、往東（+X）增加', near(at(0), [0, 4.8, -1]) && near(at(nAng + 2), [2, 5.6, 0]) && near(at(2 * nAng + 4), [0, 5.8, 4]) && near(at(24), [0, 5, 0]),
    [0, 10, 20, 24].map((v) => `(${at(v).map((x) => x.toFixed(2))})`).join(' '));
  // 平面 y = 0.3 x + 0.2 z + 5（z = −北），法線 ∝ (−0.3, 1, −0.2)
  const L = Math.hypot(0.3, 1, 0.2), want = [-0.3 / L, 1 / L, -0.2 / L];
  let worst = 0;
  for (let v = 0; v < p.length / 3; v++) for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(n[3 * v + k] - want[k]));
  check('平面上所有頂點的法線正確（含接縫與中心）', worst < 1e-5, `最大差 ${worst.toExponential(1)}`);

  // 封閉性：每條有向邊只出現一次；內部的邊必有反向邊，沒有反向邊的恰為最外圈 → 接縫沒有裂縫、繞向一致
  const edges = new Set(); let dup = 0, up = 0;
  for (let t = 0; t < index.length; t += 3) {
    const v = index.subarray(t, t + 3);
    for (let k = 0; k < 3; k++) { const e = `${v[k]},${v[(k + 1) % 3]}`; if (edges.has(e)) dup++; edges.add(e); }
    if (cross(sub3(p, v[1], v[0]), sub3(p, v[2], v[0]))[1] > 0) up++;
  }
  const open = [...edges].map((e) => e.split(',').map(Number)).filter(([a, b]) => !edges.has(`${b},${a}`));
  check('三角形數、朝上、無裂縫', index.length / 3 === 2 * 2 * nAng + nAng && up === index.length / 3 && dup === 0
    && open.length === nAng && open.flat().every((v) => v >= 2 * nAng && v < 3 * nAng), `${index.length / 3} 個，朝上 ${up}，開放邊 ${open.length}（最外圈 ${nAng}）`);
  check('中心扇形的頂點順序', index.subarray(-3 * nAng).join() === Array.from({ length: nAng }, (_, j) => [24, (j + 1) % nAng, j]).join());
  check('四邊形預設沿 ac 切，接縫接回 j = 0', index.subarray(6 * 7, 6 * 8).join() === '7,0,8,7,8,15', index.subarray(6 * 7, 6 * 8).join());
}

// 2. 對折的四邊形改沿 bd 切
{
  const buf = heightFile(4, [1, 1.1], () => 0), h = new Float32Array(buf, 32);
  h[4] = 50;   // 第 0 個四邊形 a b c d = 0 1 5 4 的 d 拉高：ac 兩側仍攤開
  const plain = buildTerrain(parseHeights(buf)).index.subarray(0, 6).join();
  h.set([1.5, 0, 0, 0, 0, 1], 0);   // a、c 拉高、b、d 在下：沿 ac 切時 b 與 d 落在同一側
  const flat = buildTerrain(parseHeights(buf));
  const p = flat.position, side = (v) => cross(sub3(p, v, 0), sub3(p, 5, 0)), dot = side(1).reduce((s, x, k) => s + x * side(4)[k], 0);
  check('切法依對折與否決定', plain === '0,1,5,0,5,4' && (dot > 0) === (flat.index.subarray(0, 6).join() === '0,1,4,1,5,4') && dot > 0, `${plain} → ${flat.index.subarray(0, 6).join()}`);
}

// 2b. 法線依夾角加權。期望值是另外以 Python 算出的常數：逐一寫出頂點周圍各面的座標，面法線用 Newell 公式、夾角用 atan2(|u×v|, u·v)。
// 同一網格改用均勻、面積、夾角 × 面積加權時，各頂點分別差 7.7~19°、2.1~17°、9.1~30°
{
  const buf = heightFile(4, [1, 2, 4], () => 0);
  new Float32Array(buf, 16 + 24).set([0, 1, 0, 0, 1, 0, 0, 2, 0, 0, 3, 1, 0.5]);
  const { normal } = buildTerrain(parseHeights(buf));
  for (const [name, v, want] of [['內部', 6, [0.20182, 0.87486, -0.44032]], ['接縫', 4, [0.17469, 0.97160, -0.15964]], ['最內圈接縫（含中心扇形）', 0, [0.21679, 0.96608, 0.14032]]]) {
    const got = [...normal.subarray(3 * v, 3 * v + 3)];
    check(`非平面網格的夾角加權法線：${name}頂點`, got.every((x, k) => Math.abs(x - want[k]) < 2e-5), got.map((x) => x.toFixed(5)).join(' '));
  }
}

// 3. 高度檔損壞或不是高度檔
{
  const good = heightFile(8, [1, 2, 4], () => 0);
  check('高度檔截斷時報錯', /x\.bin 大小不符/.test(errorOf(() => parseHeights(good.slice(0, -4), 'x.bin'))), errorOf(() => parseHeights(good.slice(0, -4), 'x.bin')));
  check('高度檔過長時報錯', /大小不符/.test(errorOf(() => parseHeights(new Uint8Array([...new Uint8Array(good), 0, 0, 0, 0]).buffer))));
  const html = new TextEncoder().encode('<!doctype html><title>dev server 對缺檔回傳的首頁</title>').buffer;
  check('不是高度檔時報錯', /不是地形高度檔/.test(errorOf(() => parseHeights(html))) && /不是地形高度檔/.test(errorOf(() => parseHeights(new ArrayBuffer(3)))), errorOf(() => parseHeights(html)));
}

// 4. 物件名稱：以 GLTFLoader 實際載入的結果核對（名稱會被清理）；不認得、缺少的全部列出
{
  const DIR = new URL('../public/scenes/chaotic_era/', import.meta.url);
  const load = async (f) => (await new GLTFLoader().parseAsync(new Uint8Array(fs.readFileSync(new URL(f, DIR))).buffer, '')).scene;
  const nRocks = JSON.parse(fs.readFileSync(new URL('timeline.json', DIR))).meta.rock_counts.length;
  const add = (root, name, mesh = true) => { const o = mesh ? new THREE.Mesh() : new THREE.Group(); o.name = name; root.add(o); };
  const scene = await load('scene.glb'), rocks = await load('rocks.glb');
  const ok = errorOf(() => checkScene(scene)) || errorOf(() => checkRocks(rocks, nRocks));
  check('現有 scene.glb、rocks.glb 通過檢查', ok === '', ok);
  const kinds = {};
  scene.traverse((o) => { if (o.isMesh) (kinds[partMaterial(o.name)] ??= []).push(o.name); });
  check('十種材質都有物件使用', Object.keys(kinds).length === 10, Object.entries(kinds).map(([k, v]) => `${k} ${v.length}`).join('、'));

  // 只刪除、不加入別的物件。種類由實際載入的名稱推得（編號換成 #），不讀 ground_gpu.js 的規則表；檢查不看父子關係，所以攤平成一層，刪群組時不連帶刪子物件
  const nodes = [];
  scene.traverse((o) => { if (o !== scene) nodes.push(o); });
  const without = (drop) => { const g = new THREE.Group(); for (const o of nodes) if (!drop(o)) add(g, o.name, !!o.isMesh); return errorOf(() => checkScene(g)); };
  const reported = (msg, name) => !msg.includes('不認得') && msg.split('缺少物件 ')[1]?.includes(name.match(/^[A-Za-z]+/)[0]);
  const kindOf = (o) => o.name.replace(/-?\d+/g, '#'), kinds2 = [...new Set(nodes.map(kindOf))];
  check('攤平後完整的物件清單通過', without(() => false) === '', `${nodes.length} 個物件`);
  const pivot = without((o) => o.name === 'Pivot1');
  check('scene 只缺一個物件時報錯', reported(pivot, 'Pivot1'), pivot);
  const quietKinds = kinds2.filter((k) => !reported(without((o) => kindOf(o) === k), k));
  check('整類刪除必報錯', kinds2.length > 30 && quietKinds.length === 0, `${kinds2.length} 類，漏報：${quietKinds.join('、') || '無'}`);
  const quiet = nodes.filter((d) => !reported(without((o) => o === d), d.name)).map((o) => o.name);
  check('刪除任何一個物件必報錯', quiet.length === 0, `${nodes.length} 個，漏報：${quiet.join('、') || '無'}`);
  const fewer = await load('rocks.glb');
  fewer.getObjectByName('Rock5').removeFromParent();
  const rockMsg = errorOf(() => checkRocks(fewer, nRocks));
  check('rocks 只缺一個形狀時報錯', rockMsg.includes('缺少物件 Rock5。') && !rockMsg.includes('不認得'), rockMsg);

  add(scene, 'Tower9x'); add(scene, 'Obelisk'); add(scene, 'PivotX', false); add(scene, 'Pyramid');   // 網格不可用群組的名稱
  for (const n of ['Pivot1', 'Lake']) scene.getObjectByName(n).removeFromParent();
  const bad = errorOf(() => checkScene(scene, 'a.glb'));
  check('不認得與缺少的物件一次全部列出', ['a.glb', '不認得的物件 Tower9x、Obelisk、PivotX、Pyramid', '缺少物件 Lake、', 'Bob#（應有 3 個，只有 2 個）', 'Pivot#（應有 3 個，只有 2 個）'].every((t) => bad.includes(t)), bad);
  const old = await load('scene.glb'); add(old, 'Ground');
  check('仍含地形的舊版 scene.glb 拒載', /Ground.*舊版/.test(errorOf(() => checkScene(old))), errorOf(() => checkScene(old)));
  rocks.getObjectByName('Rock3').removeFromParent(); add(rocks, `Rock${nRocks}`);
  const rk = errorOf(() => checkRocks(rocks, nRocks));
  check('岩塊形狀缺少或多出時報錯', rk.includes(`不認得的物件 Rock${nRocks}`) && rk.includes('缺少物件 Rock3'), rk);
}

// 5. 俯視貼圖打包：每個通道獨立還原在正確位置，平坦處誤差不超過量化間距的一半，漸層誤差小；原檔原樣通過，損壞時報錯
{
  const S = MAPS_DIM, src = new Uint8Array(S * S * 12), v = (l, c, x, y) => (c === 0 ? 20 * l + 10 : c === 1 ? x >> 3 : c === 2 ? y >> 3 : ((x >> 8) + (y >> 8)) % 2 * 255);
  for (let l = 0, i = 0; l < 3; l++) for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) for (let c = 0; c < 4; c++) src[i++] = v(l, c, x, y);
  const packed = packMaps(src), t0 = performance.now(), out = new Uint8Array(unpackMaps(packed.buffer)), ms = performance.now() - t0, D = S / 2;
  const worst = [0, 0, 0, 0];
  for (let l = 0, i = 0; l < 3; l++) for (let y = 0; y < D; y++) for (let x = 0; x < D; x++) for (let c = 0; c < 4; c++, i++) {
    if (c === 3 ? (x % 128 < 8 || x % 128 > 119 || y % 128 < 8 || y % 128 > 119) : x < 8 || y < 8 || x > D - 9 || y > D - 9) continue;   // 跳變處的過衝不計
    worst[c] = Math.max(worst[c], Math.abs(out[i] - v(l, c, 2 * x, 2 * y)));
  }
  check('俯視貼圖打包後各層各通道還原正確', out.length === D * D * 12 && worst[0] <= 2 && worst[1] <= 3 && worst[2] <= 3 && worst[3] === 0, `最大差 ${worst.join(' / ')} 級，還原 ${ms.toFixed(0)} ms`);
  check('2048 原檔原樣通過', unpackMaps(src.buffer) === src.buffer);
  const cut = errorOf(() => unpackMaps(packed.buffer.slice(0, -1), 'm.bin')), html = errorOf(() => unpackMaps(new ArrayBuffer(500), 'm.bin'));
  check('貼圖截斷或不是貼圖時報錯', /m\.bin 大小不符/.test(cut) && /m\.bin 不是地形貼圖檔/.test(html), `${cut}｜${html}`);
}
process.exit(failed ? 1 : 0);
