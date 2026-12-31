// 進入點：?scene=<id> 載入該場景；沒有指定時顯示場景選單。只打包一個場景時（部署版）沒有選單，直接進入該場景。
// 錄影 API：window.trisolaris.renderFrame(f)（見 engine/engine_gpu.js）
import { SCENES } from './scenes/index.js';

const params = new URLSearchParams(location.search);
const id = params.get('scene');
const single = SCENES.length === 1;
const entry = single ? SCENES[0] : SCENES.find((s) => s.id === id);
document.body.classList.toggle('single', single);

if (!entry) {
  document.body.classList.add('menu');
  const list = document.querySelector('#menu ul');
  for (const s of SCENES) {
    const li = document.createElement('li');
    li.innerHTML = `<a href="?scene=${s.id}"><b></b><span></span></a>`;
    li.querySelector('b').textContent = s.title;
    li.querySelector('span').textContent = s.desc;
    list.append(li);
  }
  if (id) document.querySelector('#menu p').textContent = `找不到場景「${id}」，請從下列選擇：`;
} else {
  const status = document.querySelector('#loading');
  let eng;
  try {
    const { createWebGPUEngine } = await import('./engine/engine_gpu.js');
    eng = await createWebGPUEngine();
  } catch (e) {
    const msg = e?.message ?? String(e);
    if (status) status.textContent = msg;
    document.body.dataset.backendError = msg;
    console.error(msg);
    throw e;
  }

  const setup = (await entry.load()).default;
  const sc = await setup(eng);
  document.title = sc.title;
  document.querySelector('#title').textContent = sc.title;
  // frameId 從 0 起算，而 PassNode 把 0 當成「這一幀已畫過」：不先推進，載入時的首幀不會畫場景，著色器編譯與陰影貼圖都延到 ready 之後
  eng.renderer.updateFrame(1 / sc.fps);
  sc.update(eng.startFrame, true, 0);
  if (!eng.deviceLost) document.body.classList.add('ready');

  window.trisolaris = {
    frames: sc.frames,
    debug: sc.debug,
    backend: eng.backendInfo,
    gpuSync: eng.gpuSync,
    renderFrame(f) {
      // 同一個 JS task 內連續手動呼叫 renderFrame（基準測試／錄影）時，推進 WebGPU nodeFrame.frameId，
      // 讓 PassNode／BloomNode／ShadowNode 每幀皆更新，不影響正常 RAF 迴圈
      eng.renderer.updateFrame(1 / sc.fps);
      return sc.update(f, true, 1 / sc.fps) ?? true;
    },
    async renderFrameSync(f) {
      eng.renderer.updateFrame(1 / sc.fps);
      await sc.update(f, true, 1 / sc.fps);
      await eng.gpuSync();
      return true;
    },
  };
  if (!eng.record) {
    const shell = await import('./engine/shell.js');
    shell.start(sc, { camera: eng.camera, renderer: eng.renderer, initialFrame: eng.startFrame, isStopped: () => !!eng.deviceLost });
  }
}
