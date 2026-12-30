// 互動介面（各場景共用）：時間軸播放、電影鏡頭／自由視角切換、資訊列。
// 場景提供 frames、fps、update(frame, cinematic)、hud(frame) → { era, clock }，可選 player、onResize 、view（get／set 'ground'｜'space'：太空／地面視角切換）
// hold()（回傳 true 時時間軸凍結，P 交給場景處理）與 autoCamera()（自由視角時 #mode 按鈕上的文字，預設「電影鏡頭 (C)」）。
// freeOnly: true：場景沒有電影鏡頭，地面一律是自由視角（沒有 #mode 按鈕與 C 鍵；第一次的機位由場景呼叫 player.enable 決定）。
import * as THREE from 'three';

const $ = (s) => document.querySelector(s);
const FADE_MS = 200;   // 與 index.html 的 #view transition 相同

// isStopped()：回傳 true 時永久停止更新（WebGPU 裝置中斷）
export function start(sc, { camera, renderer, initialFrame, isStopped = () => false }) {
  let frame = initialFrame;
  let playing = true;
  let speed = 1;
  let cinematic = !sc.freeOnly;
  let player = sc.player ?? null;
  const slider = $('#time');
  slider.max = sc.frames;
  const playBtn = $('#play'), modeBtn = $('#mode'), speedSel = $('#speed');
  const help = $('#help');

  const attachPlayer = (p) => {
    player = p;
    modeBtn.hidden = !player || !!sc.freeOnly;
    if (!player) return;
    player.controls.addEventListener('lock', () => help.classList.add('dim'));
    player.controls.addEventListener('unlock', () => help.classList.remove('dim'));
  };

  const labelMode = () => {
    const s = cinematic ? '自由視角 (C)' : sc.autoCamera?.() ?? '電影鏡頭 (C)';
    if (modeBtn.textContent !== s) modeBtn.textContent = s;
  };
  const setMode = (cin) => {
    if (!player || sc.freeOnly) return;
    cinematic = cin;
    labelMode();
    document.body.classList.toggle('free', !cin);
    if (cin) player.disable();
    else player.enable(camera);
  };
  // C 鍵與 #mode 按鈕共用：太空視角與淡出期間鎖住，否則會在換場後凍結成自由視角、回地面時不是原本的電影鏡頭
  const toggleMode = () => { if (!inSpace && !target) setMode(!cinematic); };
  // 太空／地面視角：畫面淡出到黑、換場、再淡入；時間軸不動。若場景提供 view.prepare(next)，可於切入前按需載入素材
  const { view } = sc, viewBtn = $('#view-toggle'), canvas = $('#view');
  let inSpace = view?.get() === 'space', target = inSpace, fade = 0, switching = false;
  const applyView = () => {
    inSpace = target;
    if (view.get() !== (inSpace ? 'space' : 'ground')) view.set(inSpace ? 'space' : 'ground');
    document.body.classList.toggle('space', inSpace);
    if (player && !cinematic) {
      player.enabled = !inSpace;
      if (inSpace) { player.halt(); player.controls.unlock(); }
    }
    canvas.style.opacity = 1;
  };
  const labelView = () => { viewBtn.textContent = target ? '回到地面 (V)' : '從太空看 (V)'; };
  const toggleView = async () => {
    if (!view || switching) return;
    const next = !target;
    if (view.prepare) {
      switching = true;
      viewBtn.disabled = true;
      try {
        await view.prepare(next ? 'space' : 'ground');
      } catch (e) {
        switching = false;
        viewBtn.disabled = false;
        labelView();
        throw e;
      }
      switching = false;
      viewBtn.disabled = false;
    }
    target = next;
    labelView();
    clearTimeout(fade);
    canvas.style.opacity = 0;
    fade = setTimeout(applyView, FADE_MS);
  };
  if (view) {
    document.body.classList.add('has-view');
    labelView();
    viewBtn.onclick = () => { viewBtn.blur(); toggleView(); };   // 不留焦點：否則自由視角按 Space 跳躍會再觸發按鈕
  }

  const setPlaying = (p) => { playing = p; playBtn.textContent = p ? '暫停' : '播放'; };

  playBtn.onclick = () => setPlaying(!playing);
  modeBtn.onclick = toggleMode;
  attachPlayer(player);
  speedSel.onchange = () => { speed = +speedSel.value; };
  slider.oninput = () => { frame = +slider.value; };
  // 選單（倍速、場景面板）選完即交出焦點：焦點留在 select 上時 WASD 與快捷鍵會被略過
  addEventListener('change', (e) => { if (e.target instanceof HTMLSelectElement) e.target.blur(); });
  $('#view').addEventListener('click', () => { if (!cinematic && !inSpace && player) player.lock(); });
  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;   // 場景面板的輸入框
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
    if (e.code === 'KeyC') toggleMode();
    else if (e.code === 'KeyV') { if (!e.repeat) toggleView(); }
    else if (e.code === 'KeyP' && !sc.hold?.()) setPlaying(!playing);
    else if (e.code === 'BracketRight') { speedSel.selectedIndex = Math.min(speedSel.length - 1, speedSel.selectedIndex + 1); speedSel.onchange(); }
    else if (e.code === 'BracketLeft') { speedSel.selectedIndex = Math.max(0, speedSel.selectedIndex - 1); speedSel.onchange(); }
  });
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    sc.composer?.setSize(innerWidth, innerHeight);
    sc.onResize?.();
  });

  const clock = new THREE.Clock();
  let fpsAcc = 0, fpsN = 0;
  const tick = () => {
    if (isStopped()) return;
    const dt = clock.getDelta();
    if (playing && !sc.hold?.()) {
      frame += dt * sc.fps * speed;
      if (frame > sc.frames) frame = 1;
    }
    if (!inSpace) player?.update(dt);
    sc.update(frame, cinematic, dt);
    slider.value = frame;
    labelMode();   // 場景的自動鏡頭可能換了（例如進出推演沙盒）
    const h = sc.hud(frame);
    $('#era').textContent = h.era;
    $('#clock').textContent = h.clock;
    $('#readout').textContent = h.readout ?? '';
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { $('#fps').textContent = `${(fpsN / fpsAcc).toFixed(0)} fps`; fpsAcc = 0; fpsN = 0; }
    requestAnimationFrame(tick);
  };
  document.body.classList.toggle('free', !cinematic);
  setMode(true);
  if (view) applyView();
  setPlaying(true);
  sc.onShell?.({ setMode, isCinematic: () => cinematic, setPlayer: attachPlayer, toggleView });   // 讓場景面板能切換模式、補掛玩家與切換視角
  requestAnimationFrame(tick);
}
