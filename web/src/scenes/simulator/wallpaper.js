// 動態桌布（?wallpaper，或 build:wallpaper 產出的本機版）：只有太空視角的畫面，沒有介面與輸入，自動環繞、自動換組。邏輯見 wallpaper_logic.js。
// 網址參數：&speed=0.5（推演倍速） &preset=<id>（固定同一組；省略時自動輪播）
// window.trisolaris.wallpaper（給 wallpaper/ 的桌面 app 呼叫）：next() 下一組；setPreset(id|null) 固定某組或自動輪播；
//   setSpeed(倍率) 1 為預設速度；setPaused(bool) 手動暫停；state 目前狀態。參數不合法時丟出 RangeError。
// 頁面隱藏與手動暫停是兩個獨立條件，任一成立即停止推演與繪製。window.trisolaris.debug（除錯與測試用）：advance(秒) 不等動畫迴圈，直接推進並重畫；state 目前狀態
import { screenPixelRatio } from '../../engine/engine.js';
import { PRESETS } from './presets.js';
import { DEFAULT_SPEED, Director, FrameClock, FPS, OrbitRig, buildWallpaperPreset, parseSpeed } from './wallpaper_logic.js';

export function createWallpaper({ params, canvas, renderer, stage, source, applyConfig, step, status }) {
  let speed = parseSpeed(params.get('speed'));
  const { camera, controls } = stage;
  const rig = new OrbitRig(camera.fov);
  const director = new Director({
    preset: params.get('preset'),
    load: (id) => { applyConfig({ ...buildWallpaperPreset(id), preset: id }); rig.cut(); },
  });

  function advance(dt) {
    step(dt, speed);
    const { sim, broken } = status();
    director.update(dt, sim, broken);
    if (status().broken) return;   // 位置已不是有限值：鏡頭停住，等淡出換組
    const { center } = source;
    const suns = source.bodies.slice(0, 3).map(({ position: p }) => [p.x - center.x, p.y - center.y, p.z - center.z]);
    // stage 每幀會把鏡頭連同目標一起移到質心，這裡只給相對目標的位移
    const offset = rig.update(dt, suns, camera.aspect);
    if (offset) camera.position.set(...offset).add(controls.target);
  }

  let opacity = 1;
  stage.overlay.visible = false;   // 天體文字標籤
  stage.setSource({ ...source, update: advance });
  function update(frame, _cinematic, dt = 0) {
    stage.update(frame, dt);
    if (director.opacity !== opacity) canvas.style.opacity = opacity = director.opacity;
  }

  function resize() {
    if (!(innerWidth > 0 && innerHeight > 0)) return;   // 視窗暫時沒有尺寸：保留原本的畫布，恢復時會再收到 resize
    const ratio = screenPixelRatio();
    if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
    renderer.setSize(innerWidth, innerHeight);
    stage.resize(innerWidth, innerHeight);
    stage.composer.setPixelRatio(ratio);   // 須在 stage.resize 之後：composer 初始記錄的寬高已含像素比
  }

  const clock = new FrameClock(FPS);
  const holds = { user: false, hidden: false };
  let paused = false, raf = 0, frames = 0;   // paused：任一條件成立，迴圈已停
  const tick = (now) => {
    raf = requestAnimationFrame(tick);
    const dt = clock.tick(now);
    if (dt === null) return;
    if (screenPixelRatio() !== renderer.getPixelRatio()) resize();   // 換到像素密度不同的螢幕時，視窗尺寸不變就不會有 resize 事件
    frames++;
    update(0, true, dt);
  };
  const still = () => { director.settle(); update(0, true, 0); };   // 停止時留下一幀完整的靜止畫面
  const hold = (reason, on) => {
    holds[reason] = on;
    const stop = holds.user || holds.hidden;
    if (stop === paused) return;
    paused = stop;
    cancelAnimationFrame(raf);
    if (stop) { still(); return; }
    clock.reset();
    raf = requestAnimationFrame(tick);
  };

  // 停止期間沒有動畫迴圈可以淡出：直接換好並重畫一幀
  const swap = (change) => { change(); if (paused) still(); };
  const api = {
    next: () => swap(() => director.next()),
    setPreset: (id) => swap(() => director.setPreset(id)),
    setSpeed(ratio) {
      if (!(Number.isFinite(ratio) && ratio > 0)) throw new RangeError(`速度倍率必須是正數：${ratio}`);
      speed = parseSpeed(DEFAULT_SPEED * ratio);
    },
    setPaused: (on) => hold('user', !!on),
    get state() { return { paused: holds.user, hidden: holds.hidden, running: !paused, preset: director.id, fixed: director.fixed, speed: speed / DEFAULT_SPEED }; },
  };

  // 由 engine/shell.js 呼叫，取代共用的介面迴圈
  function start() {
    addEventListener('resize', () => { resize(); update(0, true, 0); });
    // GPU 程序重啟或資源不足時 WebGL 內容會遺失：整頁重載（重試間隔見 index.html）
    const { started, lost } = window.wallpaperRetry;
    started();
    canvas.addEventListener('webglcontextlost', lost);
    if (renderer.getContext().isContextLost()) lost();   // 初始化途中就遺失，事件已經錯過
    raf = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', () => hold('hidden', document.hidden));
    hold('hidden', document.hidden);
    window.trisolaris.wallpaper = api;
    // 在桌面 app 內：第一幀已畫好、介面可以呼叫。整頁重載後會再送一次
    window.webkit?.messageHandlers?.wallpaper?.postMessage(PRESETS.map(({ id, name }) => ({ id, name })));
  }

  const debug = {
    stage, director, rig,
    get sim() { return status().sim; },
    get state() { const { sim, broken } = status(); return { paused, frames, preset: director.id, phase: director.phase, opacity, t: sim.t, broken, elapsed: director.elapsed }; },
    advance(seconds) {
      for (let n = Math.round(seconds * FPS); n > 0; n--) advance(1 / FPS);
      update(0, true, 0);
    },
  };
  return { title: '三體動態桌布', frames: 1000, fps: FPS, update, start, debug };
}
