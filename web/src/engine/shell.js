// 互動介面（各場景共用）：時間軸播放、電影鏡頭／自由視角切換、資訊列。
// 場景提供 frames、fps、update(frame, cinematic)、hud(frame) → { era, clock }，可選 player 與 onResize。
import * as THREE from 'three';

const $ = (s) => document.querySelector(s);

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
  const setPlaying = (p) => { playing = p; playBtn.textContent = p ? '暫停' : '播放'; };

  playBtn.onclick = () => setPlaying(!playing);
  modeBtn.onclick = () => setMode(!cinematic);
  modeBtn.hidden = !player;
  speedSel.onchange = () => { speed = +speedSel.value; };
  slider.oninput = () => { frame = +slider.value; };
  if (player) {
    $('#view').addEventListener('click', () => { if (!cinematic) player.controls.lock(); });
    player.controls.addEventListener('lock', () => help.classList.add('dim'));
    player.controls.addEventListener('unlock', () => help.classList.remove('dim'));
  }
  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type !== 'range') return;   // 場景面板的輸入框
    if (e.code === 'KeyC') setMode(!cinematic);
    else if (e.code === 'KeyP') setPlaying(!playing);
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
    if (playing) {
      frame += dt * sc.fps * speed;
      if (frame > sc.frames) frame = 1;
    }
    player?.update(dt);
    sc.update(frame, cinematic, dt);
    slider.value = frame;
    const h = sc.hud(frame);
    $('#era').textContent = h.era;
    $('#clock').textContent = h.clock;
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { $('#fps').textContent = `${(fpsN / fpsAcc).toFixed(0)} fps`; fpsAcc = 0; fpsN = 0; }
    requestAnimationFrame(tick);
  };
  setMode(true);
  setPlaying(true);
  sc.onShell?.({ setMode, isCinematic: () => cinematic });   // 讓場景面板能切換模式（例如點選鏡頭預設時改成自由視角）
  requestAnimationFrame(tick);
}
