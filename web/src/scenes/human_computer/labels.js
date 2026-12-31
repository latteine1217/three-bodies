// 部件標籤：每個部件、三條總線與時鐘各一個「中文名 English」標籤，畫在主畫布上（錄影讀 canvas，HTML 疊層拍不到）。
// 做法：主畫面（含後製）畫完後，以像素座標的正交相機把標籤疊上去：不受沙塵、景深、運動模糊、色調映射、泛光與色散影響，
// 螢幕上固定大小。貼圖與畫布像素 1:1（依 pixelRatio 重畫、最近點取樣、位置對齊整數像素）：v7 的字發糊是因為貼圖以 2 倍
// 解析度畫再雙線性縮小（每個像素取 2 × 2 平均）、字又小（14／9 px）且帶一圈模糊暗影，不是被後製處理到。
// 每個標籤以一條引線連到地面錨點的上方；每幀依螢幕位置排版：CPU 類（運算器、控制器、寄存器、狀態寄存器、堆棧、時鐘）
// 優先，其餘由近到遠；與已放好的重疊就往上推，推超過 MAX_PUSH 仍重疊（或出了畫面）就不畫，所以標籤彼此不重疊，
// 也不會疊成一長欄；遠處依距離淡出。排版只看當幀鏡頭，錄影可重現。
// 錨點來自 components.js（labelAnchors 保證落在自己的部件內；BUS、CLOCK）。
import * as THREE from 'three/webgpu';
import { attribute, positionGeometry, uniform, varying, vec4 } from 'three/tsl';
import { BUS, CLOCK, COMPONENTS, labelAnchors } from './components.js';

const FONT = '"PingFang TC", "Heiti TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
// 以下尺寸以 1080p 畫面為準，依畫面高度縮放（uiScale）
const LIFT = 44;       // 標籤底邊在錨點上方的最小距離 [px]
const MAX_PUSH = 110;  // 為了避開別的標籤最多再往上推 [px]
const uiScale = (Hpx) => Math.max(Hpx / 1080, 0.75);   // 小視窗不低於 0.75 倍：英文字高 9 px 以下讀不出
const CPU = new Set(['alu', 'control', 'register', 'status', 'stack', 'clock']);
const PAD = 3;         // 標籤之間的間隔 [px]
const FADE = [7000, 9500];   // 距離淡出 [m]（方陣對角 9.2 km）
// 總線標籤的色塊（線性 RGB）：只在 UI 疊加層區分三條總線；場景裡騎兵的矛上小旗一律是黑旗（cavalry.js）
const BUS_COLORS = { address: [0.80, 0.55, 0.06], data: [0.06, 0.28, 0.70], control: [0.65, 0.06, 0.04] };

// 標籤貼圖（極簡標註）：極淡的半透明底（不透明度 0.15）＋上下各一條 1 像素的米白細線（亮的沙塵與暗的軍陣上都看得出框的
// 範圍）＋米白中文＋淡灰的大寫英文。字以 1 像素的深色描邊取代模糊的暗影，邊緣才銳利。總線另加一塊小色塊。
// u：設計尺寸 → 畫布像素的倍率（uiScale × pixelRatio）。回傳的 w、h 是畫布像素（整數）
const LINE = new THREE.Color(1, 0.95, 0.85).convertLinearToSRGB().toArray();   // 引線與錨點的米白（sRGB 編碼值，見 render）
const BG_ALPHA = 0.15;
function drawLabel(zh, en, color, u) {
  const px = (v) => Math.round(v * u);
  const ctx = document.createElement('canvas').getContext('2d');
  const zhFont = `600 ${px(18)}px ${FONT}`, enFont = `600 ${px(11.5)}px ${FONT}`;
  const EN = en.toUpperCase(), sz = `${px(2.5)}px`, se = `${px(1.5)}px`;
  ctx.font = zhFont; ctx.letterSpacing = sz;
  const wz = Math.ceil(ctx.measureText(zh).width);
  ctx.font = enFont; ctx.letterSpacing = se;
  const we = Math.ceil(ctx.measureText(EN).width);
  const pad = px(9), chip = color ? px(13) : 0, W = pad + chip + wz + pad + we + pad, H = px(31);
  const c = ctx.canvas;
  c.width = W; c.height = H;
  ctx.fillStyle = `rgba(10, 9, 8, ${BG_ALPHA})`;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(246, 240, 226, 0.55)';
  ctx.fillRect(0, 0, W, 1); ctx.fillRect(0, H - 1, W, 1);
  let x = pad;
  if (color) {
    const q = px(7);
    ctx.fillStyle = new THREE.Color(...color).getStyle(THREE.SRGBColorSpace);
    ctx.fillRect(x, Math.round((H - q) / 2), q, q);
    x += chip;
  }
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2;   // 描邊跨在字緣上，外側露出 1 像素
  ctx.strokeStyle = 'rgba(12, 10, 8, 0.7)';
  const y = Math.round(H / 2) + 1;
  const text = (s, tx, font, sp, fill) => {
    ctx.font = font; ctx.letterSpacing = sp;
    ctx.strokeText(s, tx, y);
    ctx.fillStyle = fill;
    ctx.fillText(s, tx, y);
  };
  text(zh, x, zhFont, sz, 'rgb(250, 245, 233)');
  text(EN, x + wz + pad, enFont, se, 'rgb(226, 219, 203)');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;   // 疊畫時不做輸出轉換（見 render），貼圖維持 sRGB 編碼的原值
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  return { tex, w: W, h: H };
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
    it.mesh = new THREE.Mesh(quad, new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false,
      depthWrite: false, fog: false }));
    it.mesh.renderOrder = 1;   // 畫在引線之後
    scene.add(it.mesh);
  }
  // 貼圖依畫面高度與 pixelRatio 畫，兩者改變（視窗縮放）時重畫
  let ui = 0;
  function resize(u) {
    if (u === ui) return;
    ui = u;
    for (const it of items) {
      const { tex, w, h } = drawLabel(it.zh, it.en, it.color, u);
      const m = it.mesh.material, fresh = !m.map;
      m.map?.dispose();
      m.map = tex; if (fresh) m.needsUpdate = true;
      it.w = w; it.h = h;
      it.mesh.scale.set(w, h, 1);
    }
    dotSize.value = Math.round(3 * Math.max(1, u));
  }
  const lineGeo = new THREE.BufferGeometry();
  const MAX_SEG = items.length * 8;   // 引出線遇到別的標籤就斷開（見 layout），一條最多幾段
  const linePos = new Float32Array(MAX_SEG * 2 * 3);
  const lineCol = new Float32Array(MAX_SEG * 2 * 4);
  lineGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
  lineGeo.setAttribute('color', new THREE.BufferAttribute(lineCol, 4));
  const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicNodeMaterial({ transparent: true,
    depthTest: false, depthWrite: false, fog: false }));
  lines.material.colorNode = varying(attribute('color', 'vec4'));
  lines.frustumCulled = false;
  scene.add(lines);
  // 錨點的小方點（3 px）：引出線在地面那一端。WebGPU 的 point 固定 1 px，改用 instanced 四邊形
  const dotGeo = new THREE.InstancedBufferGeometry();
  dotGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
  dotGeo.setIndex([0, 1, 2, 0, 2, 3]);
  dotGeo.instanceCount = items.length;
  const dotPos = new Float32Array(items.length * 3), dotCol = new Float32Array(items.length * 4), dotSize = uniform(3);
  dotGeo.setAttribute('iPos', new THREE.InstancedBufferAttribute(dotPos, 3));
  dotGeo.setAttribute('iCol', new THREE.InstancedBufferAttribute(dotCol, 4));
  const dots = new THREE.Mesh(dotGeo, new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, fog: false }));
  dots.material.positionNode = attribute('iPos', 'vec3').add(positionGeometry.mul(dotSize));
  dots.material.colorNode = varying(attribute('iCol', 'vec4'));
  dots.frustumCulled = false;
  scene.add(dots);

  resize(1);

  let visible = false, shown = 0, fade = 1;
  const v = new THREE.Vector3(), size = new THREE.Vector2();
  const placed = [];
  // 排版：回傳本幀畫出的標籤數
  function layout(camera, Wpx, Hpx) {
    // 座標就是畫布像素：線與點對齊像素中心、框對齊像素邊界。不用 css 尺寸 × pixelRatio 換算：非整數縮放時不是
    // 整數，靠右、靠上的標籤會偏離格線。Wpx、Hpx 是畫布的邊長（見 render）
    const mid = (a) => Math.floor(a) + 0.5;
    const lift = LIFT * ui, maxPush = MAX_PUSH * ui;
    cam.right = Wpx; cam.top = Hpx; cam.updateProjectionMatrix();
    const order = items.map((it) => {
      it.mesh.visible = false;
      v.copy(it.pos).project(camera);
      const d = camera.position.distanceTo(it.pos);
      const front = v.z > -1 && v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
      return { it, d, front, x: mid((v.x + 1) / 2 * Wpx), y: mid((v.y + 1) / 2 * Hpx) };
    }).filter((o) => o.front).sort((a, b) => (b.it.cpu - a.it.cpu) || a.d - b.d);
    placed.length = 0;
    linePos.fill(0); lineCol.fill(0); dotPos.fill(0); dotCol.fill(0);
    let count = 0;
    const leaders = [];
    for (const [k, o] of order.entries()) {
      const { it } = o;
      const alpha = 1 - THREE.MathUtils.smoothstep(o.d, FADE[0], FADE[1]);
      if (alpha <= 0.01) continue;
      const x0 = Math.round(THREE.MathUtils.clamp(o.x - it.w / 2, 2, Wpx - it.w - 2));   // 靠邊的標籤推回畫面內，引線不動
      let y0 = o.y + lift;
      for (let guard = 0; guard < placed.length + 1; guard++) {
        const hit = placed.find((p) => x0 < p.x1 + PAD && x0 + it.w > p.x0 - PAD && y0 < p.y1 + PAD && y0 + it.h > p.y0 - PAD);
        if (!hit) break;
        y0 = hit.y1 + PAD;
      }
      y0 = Math.round(y0);
      if (y0 - o.y - lift > maxPush || y0 + it.h > Hpx) continue;
      if (placed.some((p) => x0 < p.x1 && x0 + it.w > p.x0 && y0 < p.y1 && y0 + it.h > p.y0)) continue;
      placed.push({ x0, x1: x0 + it.w, y0, y1: y0 + it.h });
      it.mesh.position.set(x0, y0, 0);
      it.mesh.material.opacity = alpha * fade;
      it.mesh.visible = true;
      leaders.push({ x: o.x, y0: o.y, y1: y0, a: alpha * fade });
      dotPos.set([o.x, o.y, 0], k * 3);
      dotCol.set([...LINE, 0.95 * alpha * fade], k * 4);
      count++;
    }
    // 細引出線（錨點端較實）：全部標籤排好後才畫，經過別的標籤的一段略過，不從字的背後穿過（底框是半透明的）
    let seg = 0;
    const draw = (l, a, b) => {
      if (b - a < 0.5 || seg >= MAX_SEG) return;
      const op = (y) => l.a * (0.85 - 0.25 * (y - l.y0) / (l.y1 - l.y0));
      linePos.set([l.x, a, 0, l.x, b, 0], seg * 6);
      lineCol.set([...LINE, op(a), ...LINE, op(b)], seg * 8);
      seg++;
    };
    for (const l of leaders) {
      let y = l.y0;
      for (const b of placed.filter((p) => l.x > p.x0 && l.x < p.x1 && p.y1 > l.y0 && p.y0 < l.y1).sort((p, q) => p.y0 - q.y0)) {
        draw(l, y, b.y0);
        y = Math.max(y, b.y1);
      }
      draw(l, y, l.y1);
    }
    dotGeo.attributes.iPos.needsUpdate = true;
    dotGeo.attributes.iCol.needsUpdate = true;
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
      // 畫布的實際像素（WebGPURenderer 的畫布與 viewport 都是 css 尺寸 × pixelRatio 捨去），一個單位恰為一個像素
      renderer.getDrawingBufferSize(size);
      resize(uiScale(size.y / renderer.getPixelRatio()) * renderer.getPixelRatio());
      shown = layout(camera, size.x, size.y);
      // 直接疊畫到畫布：關掉 tone mapping 與輸出色彩轉換，否則 three 先畫到中間緩衝再整張蓋掉後製結果。
      // 標籤的顏色都已是 sRGB 編碼值，混色在編碼空間進行（與 WebGL 版畫進 sRGB 畫布相同）
      const { autoClear, toneMapping, outputColorSpace } = renderer;
      renderer.setRenderTarget(null);
      Object.assign(renderer, { autoClear: false, toneMapping: THREE.NoToneMapping, outputColorSpace: THREE.ColorManagement.workingColorSpace });
      try { renderer.render(scene, cam); } finally { Object.assign(renderer, { autoClear, toneMapping, outputColorSpace }); }
      return shown;
    },
  };
}
