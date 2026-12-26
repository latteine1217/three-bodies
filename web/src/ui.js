// 互動介面：時間軸播放、電影鏡頭／自由視角切換、資訊列。
import * as THREE from 'three';

const $ = (s) => document.querySelector(s);

function era(tl, f, s) {
  if (f <= 600) return '恆紀元';
  const big = Math.max(...s.ang) > THREE.MathUtils.degToRad(5);
  if (big) return '亂紀元・巨日';
  if (s.temp < -1.0) return '亂紀元・飛星不動，嚴寒';
  if (s.temp > 0.35) return '亂紀元・酷熱';
  return '亂紀元';
}

export function start({ tl, update, player, camera, renderer, composer, csm, initialFrame }) {
  let frame = initialFrame;
  let playing = true;
  let speed = 1;
  let cinematic = true;
  const slider = $('#time');
  slider.max = tl.F;
  const playBtn = $('#play'), modeBtn = $('#mode'), speedSel = $('#speed');
  const help = $('#help');

  const setMode = (cin) => {
    cinematic = cin;
    modeBtn.textContent = cin ? '自由視角 (C)' : '電影鏡頭 (C)';
    document.body.classList.toggle('free', !cin);
    if (cin) player.disable();
    else player.enable(camera);
  };
  const setPlaying = (p) => { playing = p; playBtn.textContent = p ? '暫停' : '播放'; };

  playBtn.onclick = () => setPlaying(!playing);
  modeBtn.onclick = () => setMode(!cinematic);
  speedSel.onchange = () => { speed = +speedSel.value; };
  slider.oninput = () => { frame = +slider.value; };
  $('#view').addEventListener('click', () => { if (!cinematic) player.controls.lock(); });
  player.controls.addEventListener('lock', () => help.classList.add('dim'));
  player.controls.addEventListener('unlock', () => help.classList.remove('dim'));
  addEventListener('keydown', (e) => {
    if (e.code === 'KeyC') setMode(!cinematic);
    else if (e.code === 'KeyP') setPlaying(!playing);
    else if (e.code === 'BracketRight') { speedSel.selectedIndex = Math.min(speedSel.length - 1, speedSel.selectedIndex + 1); speedSel.onchange(); }
    else if (e.code === 'BracketLeft') { speedSel.selectedIndex = Math.max(0, speedSel.selectedIndex - 1); speedSel.onchange(); }
  });
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    composer.setSize(innerWidth, innerHeight);
    csm.updateFrustums();
  });

  const clock = new THREE.Clock();
  let fpsAcc = 0, fpsN = 0;
  const tick = () => {
    const dt = clock.getDelta();
    if (playing) {
      frame += dt * tl.meta.fps * speed;
      if (frame > tl.F) frame = 1;
    }
    player.update(dt);
    update(frame, cinematic);
    slider.value = frame;
    const s = tl.state(frame);
    const tSim = tl.meta.t_sim[0] + (tl.meta.t_sim[1] - tl.meta.t_sim[0]) * (frame - 1) / (tl.F - 1);
    $('#era').textContent = era(tl, frame, s);
    $('#clock').textContent = `${(frame / tl.meta.fps).toFixed(1)} s ・ 模擬時間 t = ${tSim.toFixed(2)}`;
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { $('#fps').textContent = `${(fpsN / fpsAcc).toFixed(0)} fps`; fpsAcc = 0; fpsN = 0; }
    requestAnimationFrame(tick);
  };
  setMode(true);
  setPlaying(true);
  requestAnimationFrame(tick);
}
