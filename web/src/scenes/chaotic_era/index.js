// 三體遊戲・亂紀元（原生 WebGPU）：站在三體星地表看三顆太陽（電影鏡頭依 Blender 匯出的分鏡播放，可切自由視角）。
// 場景與材質來源：blender/scenes/chaotic_era/build.py → export_web.py（public/scenes/chaotic_era/）
import * as THREE from 'three/webgpu';
import { Timeline, newState, hudText } from './timeline.js';
import { tempGPU as temp, dustGPU as dust, contactGPU as contact } from './materials_gpu.js';
import { createGroundWorldGPU as createGroundWorld } from './ground_gpu.js';
import { createSpaceGPU as createSpace } from './space_gpu.js';
import { AutoAim } from './live.js';
import { createSandbox } from './sandbox.js';

const DIR = 'scenes/chaotic_era/';
const LIVE_LENS = 14;   // 與全片相同的焦距 [mm]

export default async function setup({ record: RECORD, params, W, H, canvas, renderer, scene, camera, say, backendInfo, gpuSync }) {
  say('載入時間軸與天空…');
  const tl = await Timeline.load(DIR + 'timeline.json');

  let failed = false;   // 兩邊同時載入：太空資料失敗後，地面的進度不可蓋掉錯誤訊息
  const [ground, space] = await Promise.all([
    createGroundWorld({ dir: DIR, meta: tl.meta, record: RECORD, params, W, H, canvas, renderer, scene, camera, say: (m) => { if (!failed) say(m); } }),
    createSpace({ dir: DIR, tl, renderer, canvas, W, H }).catch((e) => { failed = true; say(e.message); throw e; }),
  ]);

  const {
    sky, csm, sunLights, composer, lens, bloom, dof, renderAccum, player, opts, novelFx, MB, SHUTTER,
  } = ground;

  // 太空視角（space.js）與地面視角共用 frame；?view=space 為起始視角（錄影也適用），預設地面
  const sandbox = RECORD ? null : createSandbox({ space, tl });
  let view = 'ground', stale = false;
  const setView = (v) => {
    view = v;
    space.setActive(v === 'space');
    stale = v === 'ground';   // 太空視角期間時間可能已改變：回地面的第一幀就重算環境光
  };
  setView(params.get('view') === 'space' ? 'space' : 'ground');

  // 地面改由推演沙盒供應天象；離開時顏色、陰影太陽、環境光都回到進入前，資料播放的畫面不受影響
  const aim = new AutoAim();
  let live = false, liveStars = null, savedShadow = 0;
  function syncLive() {
    const on = !!sandbox?.active;
    if (on && !live) savedShadow = ground.getShadowSun();
    if (!on && live) ground.setShadowSun(savedShadow);
    const stars = on ? sandbox.stars : null;
    if (stars !== liveStars) {   // 每次套用輸入都是新的一組
      ground.setSunColors(stars?.color);
      if (on) aim.yaw = null;   // 重新對準，不從舊方向轉過去
    }
    if (stars !== liveStars || on !== live) stale = true;
    live = on; liveStars = stars;
  }

  const state = newState(), camState = newState(), aimEuler = new THREE.Euler();
  function prepare(frame, cinematic, envNow, camFrame = frame) {
    if (!live) tl.state(frame, state);   // 推演時 state 已由 update 填好
    if (cinematic && live) {
      camera.position.set(0, 1.6, 0);   // 影片的機位都在原點 4 m 內，近景淨空
      camera.quaternion.setFromEuler(aimEuler.set(aim.pitch, -aim.yaw, 0, 'YXZ'));
      ground.setLens(LIVE_LENS);
    } else if (cinematic) {
      tl.state(camFrame, camState);
      camera.position.copy(camState.camPos);
      camera.quaternion.copy(camState.camQuat);
      ground.setLens(state.lens);
    } else {
      ground.setFreeLens();
    }
    ground.applyState(state, frame, envNow);
  }

  function update(frame, cinematic, dt = 0) {
    if (view === 'space') { space.update(frame, dt); return; }
    syncLive();
    if (live) {
      sandbox.update(dt);
      sandbox.ground(state);
      aim.update(sandbox.live, sandbox.mode === 'run' ? dt : 0, stale);
      frame += sandbox.clock * tl.meta.fps;   // 時間軸凍結；巨擺、塵霧、熱浪跟著推演的時鐘動
    }
    if (cinematic && MB > 1) {
      // 快門窗整個留在所屬鏡頭內，切鏡不混入上一鏡；環境光每幀只算一次（子幀間天空變化極小）
      const [s0, s1] = tl.shotAt(frame), h = SHUTTER / 2;
      const c = Math.min(Math.max(frame, s0 + h), s1 - h);
      prepare(c, true, true);
      renderAccum(MB, (k) => prepare(c + ((k + 0.5) / MB - 0.5) * SHUTTER, true, false, frame), () => prepare(frame, true, false));
    } else {
      prepare(frame, cinematic, ground.shouldEnv(stale));
      stale = false;
      composer.render();
    }
  }

  const hudState = newState();
  return {
    title: '三體遊戲・亂紀元', frames: tl.F, fps: tl.meta.fps, update, player, composer,
    onResize: () => { ground.onResize(innerWidth, innerHeight); space.resize(innerWidth, innerHeight); },
    hud: (frame) => {
      if (sandbox?.active) return sandbox.hud(view === 'ground');
      const h = hudText(tl, frame, hudState);
      return view === 'space' ? space.hud(frame, h) : h;
    },
    view: { get: () => view, set: setView },
    hold: () => !!sandbox?.active,
    autoCamera: () => (sandbox?.active ? '對準太陽 (C)' : '電影鏡頭 (C)'),
    onShell: () => { space.bindUI(); sandbox.bindUI(); },
    // 給測試與 scripts/bench_backend.mjs 用
    debug: { scene, csm, sunLights, renderer, camera, THREE, opts, composer, sky, lens, bloom, dof, dust, contact, temp, MB, SHUTTER, space, sandbox, setView, state, novelFx, backendInfo, gpuSync },
  };
}
