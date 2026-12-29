// 互動介面（各場景共用）：時間軸播放、電影鏡頭／自由視角切換、資訊列。
// 場景提供 frames、fps、update(frame, cinematic)、hud(frame) → { era, clock }，可選 player、onResize 、view（get／set 'ground'｜'space'：太空／地面視角切換）
// 與 hold()（回傳字串時時間軸凍結、不能切換視角，按 V 顯示該字串；回傳 null 時正常）。
import * as THREE from 'three';

const $ = (s) => document.querySelector(s);
const FADE_MS = 200;   // 與 index.html 的 #view transition 相同

export function start(sc, { camera, renderer, initialFrame }) {
  let frame = initialFrame;
  let playing = true;
  let speed = 1;
  let cinematic = true;
  const { player } = sc;
  const slider = $('#time');
  slider.max = sc.frames;
  const playBtn = $('#play'), modeBtn = $('#mode'), speedSel = $('#speed');
  const help = $('#help');

  const setMode = (cin) => {
    if (!player) return;
    cinematic = cin;
    modeBtn.textContent = cin ? '自由視角 (C)' : '電影鏡頭 (C)';
    document.body.classList.toggle('free', !cin);
    if (cin) player.disable();
    else player.enable(camera);
  };
  // C 鍵與 #mode 按鈕共用：太空視角與淡出期間鎖住，否則會在換場後凍結成自由視角、回地面時不是原本的電影鏡頭
  const toggleMode = () => { if (!inSpace && !target) setMode(!cinematic); };
  // 太空／地面視角：畫面淡出到黑、換場、再淡入；時間軸不動。太空視角期間凍結第一人稱，回地面時停在原處
  const { view } = sc, viewBtn = $('#view-toggle'), canvas = $('#view');
  let inSpace = view?.get() === 'space', target = inSpace, fade = 0;
  const applyView = () => {
    inSpace = target;
    if (view.get() !== (inSpace ? 'space' : 'ground')) view.set(inSpace ? 'space' : 'ground');
    document.body.classList.toggle('space', inSpace);
    if (player && !cinematic) {
      player.enabled = !inSpace;
      if (inSpace) { player.keys.clear(); player.jumpQueued = false; player.controls.unlock(); }
    }
    canvas.style.opacity = 1;
  };
  const labelView = () => { viewBtn.textContent = target ? '回到地面 (V)' : '從太空看 (V)'; };
  const toggleView = () => {
    if (!view) return;
    const held = sc.hold?.();
    if (held) { notify(held); return; }
    target = !target;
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

  // 畫面上方的短暫提示
  let noticeTimer = 0;
  const notify = (text) => {
    const n = $('#notice');
    n.textContent = text;
    n.classList.add('show');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => n.classList.remove('show'), 3000);
  };

  const setPlaying = (p) => { playing = p; playBtn.textContent = p ? '暫停' : '播放'; };

  playBtn.onclick = () => setPlaying(!playing);
  modeBtn.onclick = toggleMode;
  modeBtn.hidden = !player;
  speedSel.onchange = () => { speed = +speedSel.value; };
  slider.oninput = () => { frame = +slider.value; };
  if (player) {
    $('#view').addEventListener('click', () => { if (!cinematic && !inSpace) player.controls.lock(); });
    player.controls.addEventListener('lock', () => help.classList.add('dim'));
    player.controls.addEventListener('unlock', () => help.classList.remove('dim'));
  }
  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;   // 場景面板的輸入框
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
    sc.composer.setSize(innerWidth, innerHeight);
    sc.onResize?.();
  });

  const clock = new THREE.Clock();
  let fpsAcc = 0, fpsN = 0;
  const tick = () => {
    const dt = clock.getDelta();
    if (playing && !sc.hold?.()) {
      frame += dt * sc.fps * speed;
      if (frame > sc.frames) frame = 1;
    }
    if (!inSpace) player?.update(dt);
    sc.update(frame, cinematic, dt);
    slider.value = frame;
    const h = sc.hud(frame);
    $('#era').textContent = h.era;
    $('#clock').textContent = h.clock;
    $('#readout').textContent = h.readout ?? '';
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { $('#fps').textContent = `${(fpsN / fpsAcc).toFixed(0)} fps`; fpsAcc = 0; fpsN = 0; }
    requestAnimationFrame(tick);
  };
  setMode(true);
  if (view) applyView();
  setPlaying(true);
  sc.onShell?.({ setMode, isCinematic: () => cinematic });   // 讓場景面板能切換模式（例如點選鏡頭預設時改成自由視角）
  requestAnimationFrame(tick);
}
