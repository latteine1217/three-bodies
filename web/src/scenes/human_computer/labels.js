// 部件標籤：每個部件、三條總線與時鐘各一個「中文名 English」標籤，畫在 WebGL 裡（錄影讀 canvas，HTML 疊層拍不到）。
// 做法：主畫面（含後製）畫完後，以像素座標的正交相機把標籤疊上去：不受色調映射、泛光與色散影響，螢幕上固定大小。
// 每個標籤以一條引線連到地面錨點的上方；每幀依螢幕位置排版：CPU 類（運算器、控制器、寄存器、狀態寄存器、堆棧、時鐘）
// 優先，其餘由近到遠；與已放好的重疊就往上推，推超過 MAX_PUSH 仍重疊（或出了畫面）就不畫，所以標籤彼此不重疊，
// 也不會疊成一長欄；遠處依距離淡出。排版只看當幀鏡頭，錄影可重現。
// 錨點來自 components.js（labelAnchors、BUS、CLOCK）；錨點不在自己部件內（例如內存的最大分區中心落在 CPU 上）時，
// 改用該部件中離原錨點最近的一個部件格的中心。
import * as THREE from 'three';
import { BUS, CLOCK, COMPONENTS, GRID, ID, MODULE_MAP, PERIOD, componentAt, labelAnchors } from './components.js';
import { BUS_COLORS } from './cavalry.js';

const FONT = '"PingFang TC", "Heiti TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
const LIFT = 26;       // 標籤底邊在錨點上方的最小距離 [px]
const MAX_PUSH = 80;   // 為了避開別的標籤最多再往上推 [px]
const CPU = new Set(['alu', 'control', 'register', 'status', 'stack', 'clock']);
const PAD = 3;         // 標籤之間的間隔 [px]
const FADE = [7000, 9500];   // 距離淡出 [m]（方陣對角 9.2 km）

// 標籤貼圖：深色半透明圓角底＋白色中文＋淺灰英文；總線另加一塊小旗顏色
function drawLabel(zh, en, color) {
  const dpr = 2, h = 30, fz = 17, fe = 13;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = `600 ${fz}px ${FONT}`;
  const wz = ctx.measureText(zh).width;
  ctx.font = `500 ${fe}px ${FONT}`;
  const we = ctx.measureText(en).width;
  const chip = color ? 14 : 0;
  const w = Math.ceil(10 + chip + wz + 7 + we + 10);
  const c = ctx.canvas;
  c.width = w * dpr; c.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = 'rgba(14, 13, 12, 0.78)';
  ctx.strokeStyle = 'rgba(255, 240, 210, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(0.5, 0.5, w - 1, h - 1, 5);
  ctx.fill(); ctx.stroke();
  let x = 10;
  if (color) {
    const srgb = new THREE.Color(...color).getStyle(THREE.SRGBColorSpace);
    ctx.fillStyle = srgb;
    ctx.fillRect(x, 9, 9, 12);
    x += chip;
  }
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.font = `600 ${fz}px ${FONT}`;
  ctx.fillText(zh, x, h / 2 + 1);
  ctx.fillStyle = 'rgba(225, 220, 205, 0.9)';
  ctx.font = `500 ${fe}px ${FONT}`;
  ctx.fillText(en, x + wz + 7, h / 2 + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return { tex, w, h };
}

// 部件的錨點（連續格座標）：原錨點不在自己部件內時，取離它最近的同部件格中心（同距離取南、西側）
function ownAnchor(a) {
  const id = ID[a.key];
  if (componentAt(Math.floor(a.i), Math.floor(a.j)) === id) return a;
  let best = null;
  for (let my = 0; my < GRID; my++) for (let mx = 0; mx < GRID; mx++) {
    if (MODULE_MAP[my * GRID + mx] !== id) continue;
    const i = (mx + 0.5) * PERIOD, j = (my + 0.5) * PERIOD;
    const d = Math.hypot(i - a.i, j - a.j);
    if (!best || d < best.d - 1e-6) best = { d, i, j };
  }
  return { ...a, i: best.i, j: best.j };
}

export function createLabels({ meta }) {
  const S = meta.spacing, HALF = meta.half;
  const W = (i, j, y) => new THREE.Vector3(-HALF + i * S, y, HALF - j * S);
  const items = labelAnchors().map(ownAnchor).map((a) => ({ zh: a.zh, en: a.en, pos: W(a.i, a.j, 4), cpu: CPU.has(a.key) }));
  // 總線：三線分別標在三段主幹臂上（南臂、西臂、東臂的中段），錨點在該線中央
  const [ns, ew] = BUS.trunks;
  const laneC = (t, lane) => (t.axis === 'j' ? t.rect[0] : t.rect[1]) + (lane.cells[0] + lane.cells[1]) / 2;
  const busAt = [
    (lane) => W(laneC(ns, lane), (ns.rect[1] + ew.rect[1]) / 2, 3),   // 南臂中段
    (lane) => W((ew.rect[0] + ns.rect[0]) / 2, laneC(ew, lane), 3),   // 西臂中段
    (lane) => W((ns.rect[2] + ew.rect[2]) / 2, laneC(ew, lane), 3),   // 東臂中段
  ];
  const EN = { address: 'Address bus', data: 'Data bus', control: 'Control bus' };
  BUS.lanes.forEach((lane, k) => items.push({ zh: lane.zh, en: EN[lane.key], pos: busAt[k](lane), color: BUS_COLORS[lane.key], cpu: false }));
  items.push({ zh: CLOCK.zh, en: CLOCK.en, pos: W(CLOCK.i, CLOCK.j, 16), cpu: true });
  if (items.length !== COMPONENTS.length - 1 + BUS.lanes.length + 1) throw new Error('標籤數量與部件表不符');

  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1);
  const quad = new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0);   // 原點在左下角
  for (const it of items) {
    const { tex, w, h } = drawLabel(it.zh, it.en, it.color);
    it.w = w; it.h = h;
    it.mesh = new THREE.Mesh(quad, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false,
      depthWrite: false, toneMapped: false }));
    it.mesh.scale.set(w, h, 1);
    it.mesh.renderOrder = 1;   // 畫在引線之後：別的標籤的引線不會穿過字
    scene.add(it.mesh);
  }
  const lineGeo = new THREE.BufferGeometry();
  const linePos = new Float32Array(items.length * 2 * 3);
  const lineCol = new Float32Array(items.length * 2 * 4);
  lineGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
  lineGeo.setAttribute('color', new THREE.BufferAttribute(lineCol, 4));
  const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true,
    depthTest: false, depthWrite: false, toneMapped: false }));
  lines.frustumCulled = false;
  scene.add(lines);

  let visible = false, shown = 0;
  const v = new THREE.Vector3(), size = new THREE.Vector2();
  const placed = [];
  // 排版：回傳本幀畫出的標籤數
  function layout(camera, Wpx, Hpx) {
    cam.right = Wpx; cam.top = Hpx; cam.updateProjectionMatrix();
    const order = items.map((it) => {
      it.mesh.visible = false;
      v.copy(it.pos).project(camera);
      const d = camera.position.distanceTo(it.pos);
      const front = v.z > -1 && v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
      return { it, d, front, x: (v.x + 1) / 2 * Wpx, y: (v.y + 1) / 2 * Hpx };
    }).filter((o) => o.front).sort((a, b) => (b.it.cpu - a.it.cpu) || a.d - b.d);
    placed.length = 0;
    linePos.fill(0); lineCol.fill(0);
    let count = 0;
    for (const [k, o] of order.entries()) {
      const { it } = o;
      const alpha = 1 - THREE.MathUtils.smoothstep(o.d, FADE[0], FADE[1]);
      if (alpha <= 0.01) continue;
      const x0 = Math.round(THREE.MathUtils.clamp(o.x - it.w / 2, 2, Wpx - it.w - 2));   // 靠邊的標籤推回畫面內，引線不動
      let y0 = o.y + LIFT;
      for (let guard = 0; guard < placed.length + 1; guard++) {
        const hit = placed.find((p) => x0 < p.x1 + PAD && x0 + it.w > p.x0 - PAD && y0 < p.y1 + PAD && y0 + it.h > p.y0 - PAD);
        if (!hit) break;
        y0 = hit.y1 + PAD;
      }
      y0 = Math.round(y0);
      if (y0 - o.y - LIFT > MAX_PUSH || y0 + it.h > Hpx) continue;
      if (placed.some((p) => x0 < p.x1 && x0 + it.w > p.x0 && y0 < p.y1 && y0 + it.h > p.y0)) continue;
      placed.push({ x0, x1: x0 + it.w, y0, y1: y0 + it.h });
      it.mesh.position.set(x0, y0, 0);
      it.mesh.material.opacity = alpha;
      it.mesh.visible = true;
      linePos.set([o.x, o.y, 0, o.x, y0, 0], k * 6);
      lineCol.set([1, 0.95, 0.85, 0.85 * alpha, 1, 0.95, 0.85, 0.5 * alpha], k * 8);
      count++;
    }
    lineGeo.attributes.position.needsUpdate = true;
    lineGeo.attributes.color.needsUpdate = true;
    return count;
  }

  return {
    items,
    get visible() { return visible; },
    get shown() { return visible ? shown : 0; },   // 上一幀畫出的標籤數
    setVisible(on) { visible = !!on; },
    // 在主畫面（composer）畫完後呼叫：疊在畫面最上層
    render(renderer, camera) {
      if (!visible) return 0;
      renderer.getSize(size);
      shown = layout(camera, size.x, size.y);
      const auto = renderer.autoClear;
      renderer.autoClear = false;
      renderer.setRenderTarget(null);
      renderer.render(scene, cam);
      renderer.autoClear = auto;
      return shown;
    },
  };
}
