// 部件標籤：每個部件、三條總線與時鐘各一個「中文名 English」標籤，畫在 WebGL 裡（錄影讀 canvas，HTML 疊層拍不到）。
// 做法：主畫面（含後製）畫完後，以像素座標的正交相機把標籤疊上去：不受色調映射、泛光與色散影響，螢幕上固定大小。
// 每個標籤以一條引線連到地面錨點的上方；每幀依螢幕位置排版：CPU 類（運算器、控制器、寄存器、狀態寄存器、堆棧、時鐘）
// 優先，其餘由近到遠；與已放好的重疊就往上推，推超過 MAX_PUSH 仍重疊（或出了畫面）就不畫，所以標籤彼此不重疊，
// 也不會疊成一長欄；遠處依距離淡出。排版只看當幀鏡頭，錄影可重現。
// 錨點來自 components.js（labelAnchors 保證落在自己的部件內；BUS、CLOCK）。
import * as THREE from 'three';
import { BUS, CLOCK, COMPONENTS, labelAnchors } from './components.js';

const FONT = '"PingFang TC", "Heiti TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
const LIFT = 40;       // 標籤底邊在錨點上方的最小距離 [px]
const MAX_PUSH = 80;   // 為了避開別的標籤最多再往上推 [px]
const CPU = new Set(['alu', 'control', 'register', 'status', 'stack', 'clock']);
const PAD = 3;         // 標籤之間的間隔 [px]
const FADE = [7000, 9500];   // 距離淡出 [m]（方陣對角 9.2 km）
// 總線標籤的色塊（線性 RGB）：只在 UI 疊加層區分三條總線；場景裡騎兵的矛上小旗一律是黑旗（cavalry.js）
const BUS_COLORS = { address: [0.80, 0.55, 0.06], data: [0.06, 0.28, 0.70], control: [0.65, 0.06, 0.04] };

// 標籤貼圖（極簡標註，hc-look-color）：不畫實心框，只有極淡的半透明底（不透明度 0.12，貼著字）＋米白中文＋淡灰的大寫英文，
// 字小、字距加寬；字加一圈柔和的暗影，在亮的地面上仍讀得出。總線另加一塊小色塊
const BG_ALPHA = 0.12;
function drawLabel(zh, en, color) {
  const dpr = 2, h = 26, fz = 14, fe = 9;
  const ctx = document.createElement('canvas').getContext('2d');
  const zhFont = `500 ${fz}px ${FONT}`, enFont = `500 ${fe}px ${FONT}`;
  const EN = en.toUpperCase();
  ctx.font = zhFont; ctx.letterSpacing = '2.5px';
  const wz = ctx.measureText(zh).width;
  ctx.font = enFont; ctx.letterSpacing = '1.8px';
  const we = ctx.measureText(EN).width;
  const chip = color ? 10 : 0;
  const w = Math.ceil(8 + chip + wz + 8 + we + 8);
  const c = ctx.canvas;
  c.width = w * dpr; c.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = `rgba(10, 9, 8, ${BG_ALPHA})`;
  ctx.fillRect(0, 0, w, h);
  let x = 8;
  if (color) {
    ctx.fillStyle = new THREE.Color(...color).getStyle(THREE.SRGBColorSpace);
    ctx.fillRect(x, h / 2 - 3, 6, 6);
    x += chip;
  }
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = 3;
  ctx.font = zhFont; ctx.letterSpacing = '2.5px';
  ctx.fillStyle = 'rgba(246, 240, 226, 0.95)';
  ctx.fillText(zh, x, h / 2 + 1);
  ctx.font = enFont; ctx.letterSpacing = '1.8px';
  ctx.fillStyle = 'rgba(220, 212, 194, 0.8)';
  ctx.fillText(EN, x + wz + 8, h / 2 + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return { tex, w, h };
}

export function createLabels({ meta }) {
  const S = meta.spacing, HALF = meta.half;
  const W = (i, j, y) => new THREE.Vector3(-HALF + i * S, y, HALF - j * S);
  const items = labelAnchors().map((a) => ({ zh: a.zh, en: a.en, pos: W(a.i, a.j, 4), cpu: CPU.has(a.key) }));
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
  // 錨點的小圓點（3 px）：引出線在地面那一端
  const dotGeo = new THREE.BufferGeometry();
  const dotPos = new Float32Array(items.length * 3), dotCol = new Float32Array(items.length * 4);
  dotGeo.setAttribute('position', new THREE.BufferAttribute(dotPos, 3));
  dotGeo.setAttribute('color', new THREE.BufferAttribute(dotCol, 4));
  const dots = new THREE.Points(dotGeo, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, vertexColors: true,
    transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
  dots.frustumCulled = false;
  scene.add(dots);

  let visible = false, shown = 0, fade = 1;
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
    linePos.fill(0); lineCol.fill(0); dotPos.fill(0); dotCol.fill(0);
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
      it.mesh.material.opacity = alpha * fade;
      it.mesh.visible = true;
      linePos.set([o.x, o.y, 0, o.x, y0, 0], k * 6);
      lineCol.set([1, 0.95, 0.85, 0.6 * alpha * fade, 1, 0.95, 0.85, 0.3 * alpha * fade], k * 8);   // 細引出線，錨點端較實
      dotPos.set([o.x, o.y, 0], k * 3);
      dotCol.set([1, 0.95, 0.85, 0.8 * alpha * fade], k * 4);
      count++;
    }
    dotGeo.attributes.position.needsUpdate = true;
    dotGeo.attributes.color.needsUpdate = true;
    lineGeo.attributes.position.needsUpdate = true;
    lineGeo.attributes.color.needsUpdate = true;
    return count;
  }

  return {
    items,
    get visible() { return visible; },
    get shown() { return visible ? shown : 0; },   // 上一幀畫出的標籤數
    get fade() { return visible ? fade : 0; },
    // on：是否畫；a：整體不透明度 0..1（電影鏡頭依場景時間淡入淡出，見 shots.js labelsAt）
    setVisible(on, a = 1) { visible = !!on && a > 0; fade = Math.min(Math.max(a, 0), 1); },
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
