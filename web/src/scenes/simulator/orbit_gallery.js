// 週期解圖鑑：面板上的觸發按鈕（目前軌道的名稱與縮圖），按下開啟懸浮窗，以軌跡縮圖挑選週期解。
// 軌跡由 scripts/build_orbit_paths.mjs 預先算好；資料只在第一次需要縮圖時載入（開啟懸浮窗，或分享連結直接還原到某個週期解）。
export const UNIT = 1000;   // orbit_paths.json 的座標為整數，外框的長邊是 −UNIT 到 UNIT
const VIEW = UNIT * 1.05;   // 留邊，線寬才不會被裁掉
const COLORS = ['#ff8a50', '#ffd772', '#6cbcff'];   // 太陽 A、B、C；三色固定，與推演時依溫度上的顏色無關

// 依線條的總長（外框長邊的倍數）決定粗細與透明度：越密越細、越透，重疊處較亮，縮圖才看得出結構
const strokeOf = (length) => (length > 60 ? [0.55, 0.62] : length > 30 ? [0.75, 0.8] : [1.2, 1]);

function trackSVG({ suns }) {
  let length = 0;
  for (const s of suns) for (let i = 2; i < s.length; i += 2) length += Math.hypot(s[i], s[i + 1]);
  const [width, opacity] = strokeOf(length / (2 * UNIT));
  // 座標為軌道面的 x、y（y 向上），SVG 的 y 向下。起點的圓點讓同軌的三顆太陽（如 8 字形）也看得出是三顆
  return `<svg viewBox="${-VIEW} ${-VIEW} ${2 * VIEW} ${2 * VIEW}" aria-hidden="true"><g transform="scale(1 -1)" fill="none" stroke-width="${width}" stroke-opacity="${opacity}" stroke-linejoin="round">
    ${suns.map(([x, y, ...d], i) => `<path vector-effect="non-scaling-stroke" stroke="${COLORS[i]}" d="M${x} ${y}l${d.join(' ')}"/>`).join('')}
    ${suns.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="38" fill="${COLORS[i]}"/>`).join('')}</g></svg>`;
}

const CSS = `
  #sim-panel #sim-orbit { width: 100%; display: flex; align-items: center; gap: 10px; padding: 5px 8px; text-align: left; font-size: 12.5px; }
  #sim-panel #sim-orbit.on { border-color: #e9a45a; color: #ffd4a3; }
  #sim-orbit [data-orbit-thumb] { width: 36px; height: 36px; flex: none; }
  #sim-orbit [data-orbit-thumb]:empty { display: none; }
  #sim-orbit svg, #orbit-gallery svg { display: block; width: 100%; height: 100%; }
  #sim-orbit svg g { stroke-width: 0.6; }
  #sim-orbit [data-orbit-name] { flex: 1; min-width: 0; font-size: 14px; font-weight: 600; }
  #sim-orbit .act { flex: none; padding: 5px 9px; border: 1px solid #e9a45a88; border-radius: 5px; color: #ffd4a3; font-size: 12px; }
  @media (pointer: coarse) { #sim-panel #sim-orbit { min-height: 44px; } }
  #orbit-gallery { box-sizing: border-box; width: min(1040px, calc(100vw - 24px)); max-width: none; height: fit-content; max-height: calc(100vh - 24px); max-height: calc(100dvh - 24px);
    padding: 0; overflow: hidden; background: #110e0d; color: #e8e2d8; border: 1px solid #fff3; border-radius: 10px; }
  #orbit-gallery::backdrop { background: #000a; }
  #orbit-gallery .frame { display: flex; flex-direction: column; max-height: inherit; }
  #orbit-gallery header { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 8px 10px 8px 16px; border-bottom: 1px solid #fff2; }
  #orbit-gallery h2 { margin: 0; font-size: 15px; font-weight: 600; }
  #orbit-gallery h3 { margin: 14px 0 6px; font-size: 12px; font-weight: 500; opacity: 0.7; }
  #orbit-gallery section:first-child h3 { margin-top: 0; }
  #orbit-gallery button { font: inherit; color: inherit; cursor: pointer; background: none; border: 1px solid transparent; border-radius: 8px; }
  #orbit-gallery header button { min-width: 44px; min-height: 36px; padding: 0 12px; border-color: #fff3; font-size: 13px; }
  #orbit-gallery button:hover { background: #fff1; }
  #orbit-gallery button:focus-visible { outline: 2px solid #ffd4a3; outline-offset: 1px; }
  #orbit-gallery .list { overflow-y: auto; overscroll-behavior: contain; padding: 12px 16px 16px; }
  #orbit-gallery .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
  #orbit-gallery .cell { display: flex; flex-direction: column; min-width: 0; padding: 8px; text-align: left; }
  #orbit-gallery .cell[aria-pressed="true"] { border-color: #e9a45a; background: #e9a45a22; }
  #orbit-gallery .track { width: 100%; aspect-ratio: 1; margin-bottom: 6px; }
  #orbit-gallery .cell b { font-size: 13px; font-weight: 500; }
  #orbit-gallery .cell small { font-size: 11.5px; min-height: 1.4em; opacity: 0.65; }
  #orbit-gallery .cell small.stable { color: #9be8cd; opacity: 1; }
  #orbit-gallery .fail { margin: 0 0 10px; color: #ff9a8c; font-size: 12.5px; }`;

// presets：週期解的預設條目；trigger：面板上的按鈕；onOpen()：開窗當下呼叫，用來中止已在進行的場景操作；
// onSelect(id)：選定後呼叫，此時懸浮窗已關閉。回傳 { show(id, name), open(), load(), path(id) }
export function createOrbitGallery({ presets, trigger, onOpen, onSelect }) {
  const orbits = presets.map((p) => p.periodic), families = [...new Set(orbits.map((o) => o.family))];
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);

  const badge = (o) => (o.stable ? '<small class="stable">穩定</small>' : o.holds ? `<small>約 ${o.holds} 個週期</small>` : '<small></small>');
  const dialog = document.createElement('dialog');
  dialog.id = 'orbit-gallery';
  dialog.setAttribute('aria-labelledby', 'orbit-gallery-title');
  dialog.innerHTML = `<div class="frame">
    <header><h2 id="orbit-gallery-title">選擇週期解</h2><button type="button" data-close>關閉</button></header>
    <div class="list">${families.map((f) => `<section><h3>${f}</h3><div class="grid">${orbits.filter((o) => o.family === f).map((o) => `
      <button type="button" class="cell" data-orbit-id="${o.id}" aria-pressed="false"><span class="track"></span><b>${o.name}</b>${badge(o)}</button>`).join('')}</div></section>`).join('')}</div>
  </div>`;
  document.body.append(dialog);

  const list = dialog.querySelector('.list'), cells = new Map([...dialog.querySelectorAll('.cell')].map((b) => [b.dataset.orbitId, b]));
  const thumb = trigger.querySelector('[data-orbit-thumb]'), label = trigger.querySelector('[data-orbit-name]');
  let current = null, paths = null, loading = null;

  const drawThumb = () => { thumb.innerHTML = current && paths ? trackSVG(paths[current]) : ''; };
  function load() {
    loading ??= import('./orbit_paths.json').then((m) => { paths = m.default; drawThumb(); }).catch((e) => { loading = null; throw e; });   // 失敗後下次開啟再試
    return loading;
  }

  async function open() {
    dialog.showModal();
    onOpen();
    const cell = cells.get(current);
    if (cell) { cell.focus({ preventScroll: true }); cell.scrollIntoView({ block: 'center' }); }
    dialog.querySelector('.fail')?.remove();
    try {
      await load();
      for (const [id, b] of cells) { const t = b.querySelector('.track'); if (!t.firstChild) t.innerHTML = trackSVG(paths[id]); }
    } catch (e) {
      console.warn('週期解軌跡圖載入失敗', e);
      if (!dialog.querySelector('.fail')) list.insertAdjacentHTML('afterbegin', '<p class="fail" role="alert">軌跡圖載入失敗，仍可依名稱選擇</p>');
    }
  }

  trigger.onclick = open;
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  for (const [id, b] of cells) b.onclick = () => { dialog.close(); onSelect(id); };
  // 點背景關閉：背景的事件目標是 dialog 本身。按下時也要在背景，否則在窗內按下、拖到窗外放開也會關閉
  let downOutside = false;
  dialog.addEventListener('pointerdown', (e) => { downOutside = e.target === dialog; });
  dialog.addEventListener('click', (e) => { if (e.target === dialog && downOutside) dialog.close(); });
  // 瀏覽器會把焦點還給觸發按鈕，地表按 Space 跳躍就會再次開窗，所以交出焦點
  dialog.addEventListener('close', () => document.activeElement?.blur());
  // 場景的快捷鍵與移動鍵都掛在 window 的冒泡階段，在捕獲階段攔下；瀏覽器內建的 Tab、Enter、Esc 不受影響。
  // 不攔 keyup：開窗前按住的移動鍵放開時，場景要收得到
  // 按住 Enter 開窗時，重複的按鍵會落在取得焦點的格子上，等於立刻選取，所以取消其預設動作（Space 在放開時才觸發按鈕，沒有這個問題）
  addEventListener('keydown', (e) => {
    if (!dialog.open) return;
    e.stopImmediatePropagation();
    if (e.repeat && (e.code === 'Enter' || e.code === 'NumpadEnter')) e.preventDefault();
  }, true);

  return {
    open,
    load,
    // 一個週期內三顆太陽經過的位置 [x, y, x, y, …]（軌道面座標）；資料尚未載入時為 null
    path(id) {
      const o = paths?.[id];
      if (!o) return null;
      return o.suns.flatMap((d) => { let x = 0, y = 0; return d.map((c, i) => (i % 2 ? (y += c) / UNIT * o.half + o.center[1] : (x += c) / UNIT * o.half + o.center[0])); });
    },
    // name：不是週期解時顯示的軌道名稱
    show(id, name) {
      cells.get(current)?.setAttribute('aria-pressed', 'false');
      current = cells.has(id) ? id : null;
      cells.get(current)?.setAttribute('aria-pressed', 'true');
      trigger.classList.toggle('on', !!current);
      label.textContent = current ? orbits.find((o) => o.id === current).name : name;
      drawThumb();
      if (current) load().catch(() => {});   // 按鈕上的縮圖載入失敗時只顯示名稱；開窗時會再試並說明
    },
  };
}
