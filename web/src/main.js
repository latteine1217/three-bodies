// 進入點：?scene=<id> 載入該場景；沒有指定時顯示場景選單。
// 錄影 API：window.trisolaris.renderFrame(f)（見 engine/engine.js 的網址參數與 scripts/shoot.mjs）
import { createEngine } from './engine/engine.js';
import { SCENES } from './scenes/index.js';

const availableScenes = Array.isArray(__DEPLOY_SCENES__)
  ? SCENES.filter((s) => __DEPLOY_SCENES__.includes(s.id))
  : SCENES;

const params = new URLSearchParams(location.search);
const id = params.get('scene');
const entry = availableScenes.find((s) => s.id === id);

if (!entry) {
  document.body.classList.add('menu');
  const list = document.querySelector('#menu ul');
  for (const s of availableScenes) {
    const li = document.createElement('li');
    li.innerHTML = `<a href="?scene=${s.id}"><b></b><span></span></a>`;
    li.querySelector('b').textContent = s.title;
    li.querySelector('span').textContent = s.desc;
    list.append(li);
  }
  if (id) document.querySelector('#menu p').textContent = `找不到場景「${id}」，請從下列選擇：`;
} else {
  const eng = createEngine();
  const setup = (await entry.load()).default;
  const sc = await setup(eng);
  document.title = sc.title;
  document.querySelector('#title').textContent = sc.title;
  sc.update(eng.startFrame, true, 0);
  document.body.classList.add('ready');

  window.trisolaris = {
    frames: sc.frames,
    debug: sc.debug,
    renderFrame(f) {
      sc.update(f, true, 1 / sc.fps);   // 錄影端的 toDataURL 會等 GPU 完成，這裡不必同步
      return true;
    },
  };
  if (!eng.record) {
    const shell = await import('./engine/shell.js');
    shell.start(sc, { camera: eng.camera, renderer: eng.renderer, initialFrame: eng.startFrame });
  }
}
