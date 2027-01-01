// 三體模擬器介面：右側參數與週期解抽屜、左下即時紀元儀表板（Canvas2D 折線圖＋紀元時間帶＋事件日誌）、分享與 JSON 匯出入。
// 設計依循 glanceable-ui：只留必要標籤、預選預設立即運行、不靠大段說明文字引導、窄螢幕自動收合。
import * as THREE from 'three';
import { NAMES, DEFAULTS, blackbody } from '../chaotic_era/nbody.js';
import { PLANET_COLOR } from '../chaotic_era/space_data.js';
import { PRESETS, DEFAULT_OBSERVER, encodeConfigHash, serializeConfig, deserializeConfig } from './presets.js';
import { SOURCES, DATA_SOURCES, STABILITY_SOURCE } from './periodic.js';
import { createOrbitGallery } from './orbit_gallery.js';
import { ERA_META } from './telemetry.js';
import { SENS_RANGE } from '../../engine/player.js';

const fmt = (x) => String(+Number(x).toFixed(5));
const SHORT = 560;   // 低於此高度（px）時，儀表板與觸控搖桿放不下同一側
const NARROW = 900;  // 此寬度（px）以下，參數面板橫跨整個畫面（同 index.html 的 media query）
const hexRgb = (rgb) => `#${new THREE.Color(...rgb).getHexString()}`;

// 面板只列週期解：數量多，用懸浮窗的軌跡縮圖挑選（orbit_gallery.js），選了才顯示該解的資料。情境預設不列在面板，供開場與 ?preset= 使用
const ORBITS = PRESETS.filter((p) => p.periodic);

export function createSimulatorUI({
  onSelectPreset,
  onApply,
  onPreviewEdit,
  onToggleRun,
  onReset,
  onResetView,
  onImportConfig,
  onRetryGround,
  onLayout,
  getConfig,
}) {
  const host = document.createElement('div');
  host.id = 'sim-ui';
  host.innerHTML = `
    <a id="sim-back" href="./" aria-label="返回場景選單">← 選單</a>
    <div id="sim-top-tools">
      <button type="button" id="sim-panel-toggle" aria-expanded="true">參數</button>
      <button type="button" id="sim-dash-toggle" aria-expanded="true">儀表板</button>
    </div>

    <aside id="sim-panel" aria-label="模擬器參數">
      <header>
        <b>三體模擬器</b>
        <div class="sim-actions">
          <button type="button" data-act="reset" title="重跑目前初值">重跑</button>
          <button type="button" data-act="fold" aria-label="收合參數面板">收合</button>
        </div>
      </header>
      <div class="sim-body">
        <section class="sim-sec sim-periodic">
          <div class="sim-sec-head"><span id="sim-orbit-label">目前軌道</span></div>
          <button type="button" id="sim-orbit" aria-haspopup="dialog" aria-labelledby="sim-orbit-label sim-orbit-name sim-orbit-act"><span data-orbit-thumb></span><span id="sim-orbit-name" data-orbit-name></span><span id="sim-orbit-act" class="act">選擇軌道</span></button>
          <div class="sim-orbit-info" data-orbit-info hidden></div>
        </section>

        <details class="sim-sec sim-init">
          <summary><span>天體初值</span><button type="button" class="sim-link" data-act="apply" hidden>套用變更</button></summary>
          <div class="sim-bodies">
            ${NAMES.map((n, i) => `
              <details class="sim-body-card">
                <summary><i class="dot" data-dot="${i}"></i><span>${n}</span><small data-mini="${i}"></small></summary>
                <div class="sim-fields">
                  ${i < 3 ? `<div class="row two"><span>質量</span><input inputmode="decimal" data-key="mass.${i}" aria-label="${n} 質量"><span>溫度 K</span><input inputmode="decimal" data-key="temp.${i}" aria-label="${n} 溫度"></div>` : ''}
                  <div class="row"><span>位置 xyz</span>${[0, 1, 2].map((k) => `<input inputmode="decimal" data-key="pos.${i}.${k}" aria-label="${n} 位置 ${'xyz'[k]}">`).join('')}</div>
                  <div class="row"><span>速度 xyz</span>${[0, 1, 2].map((k) => `<input inputmode="decimal" data-key="vel.${i}.${k}" aria-label="${n} 速度 ${'xyz'[k]}">`).join('')}</div>
                </div>
              </details>
            `).join('')}
          </div>
        </details>

        <section class="sim-sec">
          <details class="sim-body-card">
            <summary><span>行星觀測與邊界收束</span></summary>
            <div class="sim-fields">
              <div class="row two">
                <span>自轉倍率</span><input inputmode="decimal" data-key="spinScale" aria-label="行星自轉倍率">
                <span>緯度 °</span><input inputmode="decimal" data-key="latDeg" aria-label="觀測者緯度">
              </div>
              <label class="sim-check"><input type="checkbox" data-key="pointMass">點質量（忽略碰撞）</label>
              <label class="sim-check"><input type="checkbox" data-key="contain" checked>飛太遠時減速折返</label>
              <div class="row two">
                <span>半徑</span><input inputmode="decimal" data-key="containR" aria-label="收束半徑">
                <span>強度</span><input inputmode="decimal" data-key="containK" aria-label="收束強度">
              </div>
              <div class="row two">
                <span>阻尼</span><input inputmode="decimal" data-key="containDamp" aria-label="收束阻尼">
                <span></span><span></span>
              </div>
            </div>
          </details>
        </section>

        <section class="sim-sec sim-look" hidden>
          <div class="sim-sec-head"><label for="sim-sens">轉視角靈敏度</label><output data-sens></output></div>
          <input id="sim-sens" type="range" min="${SENS_RANGE[0]}" max="${SENS_RANGE[1]}" step="0.1">
        </section>

        <section class="sim-sec sim-share">
          <button type="button" data-act="share">複製連結</button>
          <button type="button" class="quiet" data-act="export">匯出 JSON</button>
          <button type="button" class="quiet" data-act="import">匯入 JSON</button>
          <input type="file" accept="application/json,.json" data-file hidden>
        </section>
        <div class="sim-toast" role="status" aria-live="polite"></div>
        <p class="sim-note">非官方粉絲作品，與劉慈欣及《三體》版權方無關。</p>
      </div>
      <footer hidden>
        <div class="error" role="alert"></div>
        <button type="button" class="primary" data-act="apply-foot" hidden>套用並推演</button>
      </footer>
    </aside>

    <section id="sim-dash" aria-label="紀元儀表板">
      <header>
        <div class="dash-kpis">
          <div><span>恆紀元</span><b data-kpi="stable">0%</b></div>
          <div><span>最長恆紀元</span><b data-kpi="longest">0.00</b></div>
          <div><span>主星易手</span><b data-kpi="handoff">0</b></div>
        </div>
        <div class="dash-tabs" role="tablist">
          <button type="button" role="tab" data-tab="temp" aria-selected="true">溫度</button>
          <button type="button" role="tab" data-tab="dist" aria-selected="false">距離</button>
          <button type="button" role="tab" data-tab="log" aria-selected="false">事件</button>
        </div>
      </header>
      <div class="dash-ribbon" aria-label="紀元時間帶"><canvas data-canvas="ribbon"></canvas></div>
      <div class="dash-body">
        <div class="dash-pane" data-pane="temp">
          <canvas data-canvas="temp"></canvas>
          <div class="dash-foot"><span data-stat="temp-now">—</span><span class="muted">宜居帶 −20 ~ 60 °C</span></div>
        </div>
        <div class="dash-pane" data-pane="dist" hidden>
          <canvas data-canvas="dist"></canvas>
          <div class="dash-foot"><span data-stat="dist-now">—</span><span class="muted" data-stat="drift">漂移 0</span></div>
        </div>
        <div class="dash-pane" data-pane="log" hidden>
          <ul class="dash-log" data-log></ul>
        </div>
      </div>
    </section>

    <div id="sim-notices">
      <div class="notice" data-notice="load" role="alert" hidden>
        <p><b>地表載入失敗</b><small data-reason></small></p>
        <button type="button" class="primary" data-act="retry">重試</button>
        <button type="button" class="close" data-act="close-load" aria-label="關閉">×</button>
      </div>
      <div class="notice" data-notice="halt" role="alert" hidden>
        <p><b data-reason></b></p>
        <button type="button" class="primary" data-act="rerun">重跑</button>
        <button type="button" data-act="other">選擇其他軌道</button>
      </div>
      <div class="notice light" data-notice="crash" role="status" hidden>
        <p data-reason></p>
        <button type="button" data-act="rerun-crash">重跑</button>
        <button type="button" class="close" data-act="close-crash" aria-label="關閉">×</button>
      </div>
    </div>

    <div id="sim-loader" hidden>
      <div class="loader-card">
        <div class="loader-title">載入三體星地表場景</div>
        <div class="loader-bar"><i data-bar></i></div>
        <div class="loader-msg" data-msg>準備中…</div>
      </div>
    </div>
  `;
  // --pad-bottom、--pad-right：觸控搖桿與跳躍鈕（engine/player.js）避開儀表板與參數面板
  const css = document.createElement('style');
  css.textContent = `body.space .sim-look { display: none; }
    #sim-panel #sim-sens { padding: 0; accent-color: #e9a45a; }
    .sim-orbit-info { margin-top: 6px; font-size: 11.5px; line-height: 1.6; }
    .sim-orbit-info[hidden] { display: none; }
    .sim-orbit-info b { font-weight: 600; font-variant-numeric: tabular-nums; }
    .sim-orbit-info a { color: inherit; }
    .sim-orbit-info .tag { margin-left: 10px; color: #9be8cd; }
    .sim-orbit-info small { display: block; font-size: 11px; opacity: 0.65; }
    body.sim-dash-open { --pad-bottom: 216px; }
    #sim-notices { position: fixed; left: 50%; bottom: 68px; transform: translateX(-50%); z-index: 6; width: max-content; max-width: calc(100vw - 24px);
      display: flex; flex-direction: column; align-items: center; gap: 8px; pointer-events: none; }
    .notice { box-sizing: border-box; max-width: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 14px; pointer-events: auto;
      background: #0e1117f2; border: 1px solid #fff3; border-radius: 10px; backdrop-filter: blur(12px); font-size: 13px; }
    .notice[hidden] { display: none; }
    .notice p { margin: 0 8px 0 0; max-width: 340px; overflow-wrap: anywhere; }
    .notice b { display: block; font-size: 15px; font-weight: 600; }
    .notice small { display: block; margin-top: 2px; font-size: 11.5px; opacity: 0.7; }
    .notice button { min-height: 34px; padding: 5px 12px; background: #fff1; color: inherit; border: 1px solid #fff3; border-radius: 5px; font: inherit; cursor: pointer; }
    .notice button:hover { background: #fff2; }
    .notice button.primary { background: #e9a45a; color: #1a1108; border-color: transparent; font-weight: 600; }
    .notice button.close { min-width: 34px; padding: 0; border-color: transparent; background: none; font-size: 18px; line-height: 1; }
    .notice.light { padding: 4px 6px 4px 14px; background: #0b0d12d6; border-color: #fff2; }
    @media (max-width: 560px) { .notice:not(.light) p { flex: 1 0 100%; max-width: none; margin: 0; } }
    @media (pointer: coarse) { .notice button { min-height: 44px; } .notice button.close { min-width: 44px; } }
    @media (max-width: ${NARROW}px) {
      body.sim-dash-open #sim-notices { bottom: 262px; }
      body.sim-panel-open .notice:not([data-notice="load"]) { display: none; }   /* 面板蓋住畫面時，面板內就有重跑與選擇軌道 */
    }
    /* 觸控的地表：讓開搖桿與跳躍鈕；矮螢幕開儀表板時搖桿本來就隱藏 */
    body.touch:not(.space) #sim-notices { bottom: calc(var(--pad-bottom, 84px) + 124px); }
    @media (max-height: ${SHORT - 1}px) { body.sim-dash-open:not(.space) #sim-notices { bottom: 262px !important; } }
    @media (min-width: 901px) { body.sim-panel-open { --pad-right: 364px; } }
    @media (max-width: 900px) { body.sim-dash-open { --pad-bottom: 252px; } body.sim-panel-open #touch-pad { visibility: hidden; } }
    /* 矮螢幕（橫式手機）開儀表板後，剩下的高度放不下搖桿，收起儀表板才顯示 */
    @media (max-height: ${SHORT - 1}px) { body.sim-dash-open #touch-pad { visibility: hidden; } }`;
  document.head.append(css);
  document.body.append(host);

  // 地表操作說明：依輸入裝置顯示；觸控開始操作後變淡
  const help = document.querySelector('#help');
  const setHelp = (touch) => {
    help.innerHTML = touch ? '左下搖桿移動，推到底奔跑<br>拖曳畫面轉視角' : '點擊畫面鎖定滑鼠<br>WASD 移動・Shift 奔跑・Space 跳躍<br>Esc 釋放滑鼠';
  };
  setHelp(matchMedia('(pointer: coarse)').matches);
  const viewCanvas = document.querySelector('#view');
  viewCanvas.addEventListener('pointerdown', (e) => {
    setHelp(e.pointerType === 'touch');
    if (e.pointerType === 'touch' && !document.body.classList.contains('space')) help.classList.add('dim');
  });

  const $ = (s) => host.querySelector(s);
  const panel = $('#sim-panel');
  const dash = $('#sim-dash');
  const loader = $('#sim-loader');
  const panelToggle = $('#sim-panel-toggle');
  const dashToggle = $('#sim-dash-toggle');
  const inputs = [...panel.querySelectorAll('[data-key]')];
  const field = Object.fromEntries(inputs.map((e) => [e.dataset.key, e]));
  const dots = [0, 1, 2, 3].map((i) => panel.querySelector(`[data-dot="${i}"]`));
  const minis = [0, 1, 2, 3].map((i) => panel.querySelector(`[data-mini="${i}"]`));
  const orbitInfo = $('[data-orbit-info]');
  const gallery = createOrbitGallery({ presets: ORBITS, trigger: $('#sim-orbit'), onOpen: haltInput, onSelect: (id) => {
    if (innerWidth <= NARROW) setPanelOpen(false);   // 窄螢幕的面板蓋住整個畫面，選完就收起來看軌道
    onSelectPreset(id);
  } });
  // 開窗時中止已在進行的場景操作：showModal() 只擋得住之後才開始的輸入，按住的移動鍵、搖桿、游標鎖定與畫布上的拖曳都會繼續
  let player = null;
  const dragging = new Set();   // 在畫布上按下、尚未放開的 pointerId
  viewCanvas.addEventListener('pointerdown', (e) => dragging.add(e.pointerId));
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, (e) => dragging.delete(e.pointerId), true);
  function haltInput() {
    for (const pointerId of [...dragging]) viewCanvas.dispatchEvent(new PointerEvent('pointercancel', { pointerId, bubbles: true }));   // 太空鏡頭（OrbitControls）據此結束拖曳
    player?.halt();
    player?.controls.unlock();
  }
  // 暫停／繼續在底部列，兩種視角與面板收合時都看得到。按完交出焦點：否則地表按 Space 跳躍會再觸發按鈕
  const runBtn = document.createElement('button');
  runBtn.type = 'button';
  runBtn.dataset.act = 'run';
  document.querySelector('#bar').prepend(runBtn);
  const resetBtn = panel.querySelector('[data-act="reset"]');
  const applyBtns = [panel.querySelector('[data-act="apply"]'), panel.querySelector('[data-act="apply-foot"]')];
  const footEl = panel.querySelector('footer');
  const errEl = panel.querySelector('.error');
  const toastEl = panel.querySelector('.sim-toast');
  const fileInput = panel.querySelector('[data-file]');
  const kpiStable = dash.querySelector('[data-kpi="stable"]');
  const kpiLongest = dash.querySelector('[data-kpi="longest"]');
  const kpiHandoff = dash.querySelector('[data-kpi="handoff"]');
  const tempNow = dash.querySelector('[data-stat="temp-now"]');
  const distNow = dash.querySelector('[data-stat="dist-now"]');
  const driftEl = dash.querySelector('[data-stat="drift"]');
  const logEl = dash.querySelector('[data-log]');
  const cvRibbon = dash.querySelector('[data-canvas="ribbon"]');
  const cvTemp = dash.querySelector('[data-canvas="temp"]');
  const cvDist = dash.querySelector('[data-canvas="dist"]');
  const barEl = loader.querySelector('[data-bar]');
  const msgEl = loader.querySelector('[data-msg]');

  let activeTab = 'temp';
  let dirty = false;
  let toastTimer = 0;
  let sunHex = ['#ffd18c', '#ff732e', '#99bfff'];
  let lastLogSig = '';

  const showToast = (msg) => {
    toastEl.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.textContent = ''; }, 2400);
  };

  // === 畫面上的提示：地表載入失敗、推演停止、行星墜毀 ===
  const notices = Object.fromEntries(['load', 'halt', 'crash'].map((k) => [k, $(`[data-notice="${k}"]`)]));
  const setNotice = (kind, reason) => {
    const el = notices[kind], text = el.querySelector('[data-reason]');
    if (text.textContent !== (reason || '')) text.textContent = reason || '';
    if (el.hidden === !reason) return;
    el.hidden = !reason;
    if (kind !== 'crash') onLayout();   // 訊息可能蓋住太陽，鏡頭讓開
  };
  let crashSeen = false;   // 使用者關閉了這一次的墜毀提示；重跑或換軌道後重新計
  $('#sim-notices').addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.act;
    if (!act) return;
    document.activeElement?.blur();
    if (act === 'retry') { setNotice('load', ''); onRetryGround(); }
    else if (act === 'close-load') setNotice('load', '');
    else if (act === 'close-crash') { crashSeen = true; setNotice('crash', ''); }
    else if (act === 'other') gallery.open();
    else onReset();
  });

  // 沒有被介面遮住的區域中，最能放大半寬 ax、半高 ay 的形狀的矩形（px）。候選邊界是各元件的邊；只在調整鏡頭時計算
  function clearRect(ax, ay) {
    const W = innerWidth, H = innerHeight;
    const boxes = ['#hud', '#sim-back', '#view-toggle', '#sim-top-tools', '#sim-dash', '#bar', '#sim-notices',
      ...(W > NARROW ? ['#sim-panel'] : [])]   // 窄螢幕的面板蓋住整個畫面，以收起後的空位計算
      .map((s) => document.querySelector(s).getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
    const edges = (size, lo, hi) => [...new Set([0, size, ...boxes.flatMap((r) => [r[lo], r[hi]])])].filter((v) => v >= 0 && v <= size).sort((a, b) => a - b);
    const xs = edges(W, 'left', 'right'), ys = edges(H, 'top', 'bottom');
    let best = null, top = 0;
    for (const x0 of xs) for (const x1 of xs) for (const y0 of ys) for (const y1 of ys) {
      const score = Math.min((x1 - x0) / ax, (y1 - y0) / ay);
      if (x1 <= x0 || y1 <= y0 || score <= top) continue;
      if (boxes.some((r) => r.left < x1 && r.right > x0 && r.top < y1 && r.bottom > y0)) continue;
      top = score;
      best = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    return best;
  }

  const setPanelOpen = (open) => {
    panel.classList.toggle('closed', !open);
    panelToggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('sim-panel-open', open);
  };
  const setDashOpen = (open) => {
    dash.classList.toggle('closed', !open);
    dashToggle.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('sim-dash-open', open);
  };

  // 窄螢幕預設收合抽屜與儀表板，避免遮蔽 3D 畫面
  setPanelOpen(innerWidth >= 1080);
  setDashOpen(innerWidth >= 760 && innerHeight >= SHORT);

  panelToggle.onclick = () => { setPanelOpen(panel.classList.contains('closed')); onLayout(); };
  dashToggle.onclick = () => { setDashOpen(dash.classList.contains('closed')); onLayout(); };
  panel.querySelector('[data-act="fold"]').onclick = () => { setPanelOpen(false); onLayout(); };
  runBtn.onclick = () => { runBtn.blur(); onToggleRun(); };
  resetBtn.onclick = () => onReset();

  for (const b of applyBtns) {
    b.onclick = (e) => { e.preventDefault(); onApply(readRaw()); };   // 在 summary 裡的按鈕不可連帶收合初值
  }

  for (const tabBtn of dash.querySelectorAll('[data-tab]')) {
    tabBtn.onclick = () => {
      activeTab = tabBtn.dataset.tab;
      for (const b of dash.querySelectorAll('[data-tab]')) {
        b.setAttribute('aria-selected', String(b === tabBtn));
      }
      for (const pane of dash.querySelectorAll('[data-pane]')) {
        pane.hidden = pane.dataset.pane !== activeTab;
      }
    };
  }

  // 輸入框只顯示 5 位小數；沒有編輯過的欄位送出原始 double，否則按「套用」就會換成另一條軌道
  const original = {};
  const show = (key, x) => { original[key] = { text: field[key].value = fmt(x), x }; };
  const read = (key) => (field[key].value === original[key]?.text ? original[key].x : field[key].value);

  function readRaw() {
    const row = (f, i) => [0, 1, 2].map((k) => read(`${f}.${i}.${k}`));
    return {
      mass: [0, 1, 2].map((i) => read(`mass.${i}`)),
      temp: [0, 1, 2].map((i) => read(`temp.${i}`)),
      pos: [0, 1, 2, 3].map((i) => row('pos', i)),
      vel: [0, 1, 2, 3].map((i) => row('vel', i)),
      collide: !field.pointMass.checked,
      contain: field.contain.checked,
      containR: read('containR'),
      containK: read('containK'),
      containDamp: read('containDamp'),
      spinScale: read('spinScale'),
      latDeg: read('latDeg'),
    };
  }

  function showPreset(id) {
    const o = ORBITS.find((p) => p.id === id)?.periodic;
    gallery.show(o ? id : null, PRESETS.find((p) => p.id === id)?.name ?? '自訂初值');
    orbitInfo.hidden = !o;
    if (!o) return;
    const src = SOURCES[o.src], data = DATA_SOURCES[o.data], stability = SOURCES[o.stableSrc] ?? STABILITY_SOURCE;
    orbitInfo.innerHTML = `週期 <b>${o.T.toFixed(2)}</b>${o.stable ? `<a class="tag" href="${stability.url}" title="${stability.cite}" target="_blank" rel="noopener">線性穩定</a>` : ''}
      ${o.holds ? `<small>不穩定解，約 ${o.holds} 個週期後偏離</small>` : ''}
      <small>來源：<a href="${src.url}" title="${o.at}" target="_blank" rel="noopener">${src.cite}</a></small>
      ${data ? `<small>數值：<a href="${data.url}" target="_blank" rel="noopener">${data.cite}</a>（<a href="${data.licenseUrl}" target="_blank" rel="noopener">${data.license}</a>）</small>` : ''}
      <small>點質量示範，忽略碰撞</small>`;
  }

  const syncFooter = () => { footEl.hidden = !dirty && !errEl.textContent; };

  function setDirty(flag) {
    dirty = flag;
    for (const b of applyBtns) b.hidden = !dirty;
    syncFooter();
  }

  function populate({ init, params, observer = DEFAULT_OBSERVER, preset = null }) {
    for (let i = 0; i < 4; i++) {
      if (i < 3) {
        show(`mass.${i}`, init.mass[i]);
        field[`temp.${i}`].value = String(Math.round(init.temp[i]));
        const col = hexRgb(blackbody(init.temp[i]));
        sunHex[i] = col;
        dots[i].style.background = col;
        minis[i].textContent = `${fmt(init.mass[i])}M · ${Math.round(init.temp[i])}K`;
      } else {
        dots[3].style.background = hexRgb(PLANET_COLOR);
        minis[3].textContent = '試驗行星';
      }
      for (const f of ['pos', 'vel']) {
        init[f][i].forEach((v, k) => show(`${f}.${i}.${k}`, v));
      }
    }
    field.pointMass.checked = params.collide === false;
    field.contain.checked = !!params.contain;
    for (const k of ['containR', 'containK', 'containDamp']) {
      show(k, params[k] ?? DEFAULTS[k]);
      field[k].disabled = !params.contain;
    }
    show('spinScale', observer.spinScale ?? DEFAULT_OBSERVER.spinScale);
    show('latDeg', observer.latDeg ?? DEFAULT_OBSERVER.latDeg);
    showPreset(preset);
    showErrors([]);
    setDirty(false);
  }

  function showErrors(errors) {
    for (const e of inputs) {
      const bad = errors.some((x) => x.key === e.dataset.key);
      e.classList.toggle('bad', bad);
      e.setAttribute('aria-invalid', String(bad));
    }
    errEl.textContent = errors.length
      ? errors[0].msg + (errors.length > 1 ? `（另有 ${errors.length - 1} 處）` : '')
      : '';
    for (const b of applyBtns) b.disabled = errors.length > 0;
    syncFooter();
  }

  panel.addEventListener('input', () => {
    for (const k of ['containR', 'containK', 'containDamp']) field[k].disabled = !field.contain.checked;
    setDirty(true);
    onPreviewEdit(readRaw());
  });

  // 轉視角靈敏度：地表載入後才有玩家。不是推演初值，事件不往上傳，以免面板誤判為「有未套用的變更」
  function setPlayer(p) {
    player = p;
    const input = $('#sim-sens'), out = $('[data-sens]');
    const show = () => { out.textContent = `${player.sensitivity.toFixed(1)}×`; };
    $('.sim-look').hidden = false;
    input.value = player.sensitivity;
    input.oninput = (e) => { e.stopPropagation(); player.setSensitivity(+input.value); show(); };
    show();
  }

  // 分享與匯出入
  panel.querySelector('[data-act="share"]').onclick = async () => {
    const cfg = getConfig();
    const token = encodeConfigHash(cfg);
    const url = `${location.origin}${location.pathname}?scene=simulator#cfg=${token}`;
    history.replaceState(null, '', `?scene=simulator#cfg=${token}`);
    try {
      await navigator.clipboard.writeText(url);
      showToast('已複製分享連結');
    } catch {
      showToast('已更新網址列連結');
    }
  };
  panel.querySelector('[data-act="export"]').onclick = () => {
    const data = JSON.stringify(serializeConfig(getConfig()), null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `trisolaris-${getConfig().preset || 'custom'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    showToast('已匯出組態 JSON');
  };
  panel.querySelector('[data-act="import"]').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const obj = JSON.parse(await file.text());
      const res = deserializeConfig(obj);
      if (res.errors.length) {
        showToast(res.errors[0].msg);
        return;
      }
      onImportConfig(res);
      showToast('已匯入組態');
    } catch {
      showToast('無法解析 JSON 檔案');
    }
  };

  // 重設太空視角按鈕掛在底部 #space-tools
  const spaceTools = document.querySelector('#space-tools');
  let resetCamBtn = null;
  if (spaceTools) {
    resetCamBtn = document.createElement('button');
    resetCamBtn.type = 'button';
    resetCamBtn.id = 'reset-view';
    resetCamBtn.innerHTML = '重設視角<kbd> (R)</kbd>';
    resetCamBtn.onclick = () => onResetView();
    spaceTools.append(resetCamBtn);
  }

  // === Canvas2D 圖表繪製 ===
  function prepCanvas(cv) {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = cv.clientWidth || 280, h = cv.clientHeight || 72;
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function drawRibbon(history) {
    const { ctx, w, h } = prepCanvas(cvRibbon);
    if (!history.length) return;
    const n = history.length;
    const dx = w / Math.max(n, 1);
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = ERA_META[history[i].eraKind]?.color ?? '#d9a45b';
      ctx.fillRect(i * dx, 0, Math.ceil(dx) + 0.5, h);
    }
  }

  function drawTempChart(history) {
    const { ctx, w, h } = prepCanvas(cvTemp);
    if (history.length < 2) return;
    let lo = -80, hi = 120;
    for (const p of history) {
      if (p.tempC < lo) lo = p.tempC;
      if (p.tempC > hi) hi = p.tempC;
    }
    const pad = Math.max((hi - lo) * 0.1, 10);
    lo = Math.max(-273, lo - pad);
    hi += pad;
    const mapY = (v) => h - 6 - ((v - lo) / Math.max(hi - lo, 1)) * (h - 12);

    // 宜居帶（-20 ~ 60 °C）
    const yTop = mapY(60), yBot = mapY(-20);
    ctx.fillStyle = 'rgba(94, 201, 167, 0.14)';
    ctx.fillRect(0, Math.min(yTop, yBot), w, Math.abs(yBot - yTop));

    // 0°C 參考線
    const y0 = mapY(0);
    if (y0 > 4 && y0 < h - 4) {
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(0, y0); ctx.lineTo(w, y0); ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.lineWidth = 1.6;
    const n = history.length;
    for (let i = 1; i < n; i++) {
      const a = history[i - 1], b = history[i];
      ctx.strokeStyle = ERA_META[b.eraKind]?.color ?? '#e9a45a';
      ctx.beginPath();
      ctx.moveTo(((i - 1) / (n - 1)) * w, mapY(a.tempC));
      ctx.lineTo((i / (n - 1)) * w, mapY(b.tempC));
      ctx.stroke();
    }
  }

  function drawDistChart(history) {
    const { ctx, w, h } = prepCanvas(cvDist);
    if (history.length < 2) return;
    let hi = 2.0;
    for (const p of history) for (const d of p.sunDists) if (d > hi) hi = Math.min(d, 8);
    const mapY = (v) => h - 6 - (Math.min(v, hi) / hi) * (h - 12);

    // 飛星參考距離 d = 1.0
    const y1 = mapY(1.0);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(0, y1); ctx.lineTo(w, y1); ctx.stroke();
    ctx.setLineDash([]);

    const n = history.length;
    ctx.lineWidth = 1.4;
    for (let s = 0; s < 3; s++) {
      ctx.strokeStyle = sunHex[s];
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * w, y = mapY(history[i].sunDists[s]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  // halted：推演停止的說明（太陽相撞或數值失效），沒有時為空字串。crashed：行星墜毀的說明，太陽仍在推演
  function updateDashboard(sum, running, broken, halted = '', crashed = '') {
    setNotice('halt', halted || (broken ? '數值發散，推演停止' : ''));
    if (!crashed) crashSeen = false;
    setNotice('crash', broken || crashSeen ? '' : crashed);
    runBtn.textContent = halted ? '已停止' : broken ? '已發散' : running ? '暫停' : '繼續';
    runBtn.title = halted || (broken ? '數值發散，請重跑或調整初值' : '暫停或繼續 (P)');
    runBtn.disabled = broken || !!halted;
    if (dash.classList.contains('closed')) return;
    kpiStable.textContent = `${Math.round(sum.stablePct)}%`;
    kpiLongest.textContent = sum.longestStable.toFixed(2);
    kpiHandoff.textContent = String(sum.hostChanges);
    drawRibbon(sum.history);
    if (activeTab === 'temp') {
      drawTempChart(sum.history);
      tempNow.textContent = `${sum.crashed ? '墜毀前' : '全球平均'} ${Math.round(sum.tempC)} °C（照度 ${sum.flux.toFixed(2)}×）`;
    } else if (activeTab === 'dist') {
      drawDistChart(sum.history);
      distNow.textContent = (sum.crashed ? '墜毀前 ' : '') + sum.sunDists.map((d, i) => `${'ABC'[i]} ${d.toFixed(2)}`).join(' · ');
      driftEl.textContent = `漂移 ${Math.abs(sum.drift).toExponential(1)}`;
    } else {
      const sig = sum.events.length ? `${sum.events.length}:${sum.events[0].t.toFixed(3)}:${sum.events[0].text}` : '0';
      if (sig !== lastLogSig) {
        lastLogSig = sig;
        logEl.innerHTML = sum.events.length
          ? sum.events.map((ev) => `<li><i style="background:${ERA_META[ev.kind]?.color ?? '#d9a45b'}"></i><b>t=${ev.t.toFixed(2)}</b><span>${ev.text}</span></li>`).join('')
          : '<li class="empty">尚未發生紀元轉換事件</li>';
      }
    }
  }

  function setLoading(show, ratio = 0, msg = '') {
    loader.hidden = !show;
    if (show) {
      barEl.style.width = `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
      msgEl.textContent = msg || '載入中…';
    }
  }

  return {
    populate,
    showErrors,
    setDirty,
    updateDashboard,
    setLoading,
    setPanelOpen,
    setDashOpen,
    readRaw,
    setPlayer,
    showToast,
    setNotice,
    clearRect,
    loadOrbits: gallery.load,
    orbitPath: gallery.path,
  };
}
