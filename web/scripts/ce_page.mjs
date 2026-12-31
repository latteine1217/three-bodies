// 地表畫面測試的共用部分：開啟模擬器的地表（錄影模式，沒有動畫迴圈），以固定資料 fixtures/film_frames.json 的天空狀態與鏡頭畫指定的幀。
// 走的是模擬器建立的同一個地表世界（window.trisolaris.debug.ground），只有天空狀態與鏡頭由測試給定，不經過軌道推演。
import fs from 'node:fs';

export const FILM = JSON.parse(fs.readFileSync(new URL('./fixtures/film_frames.json', import.meta.url), 'utf8'));

export const groundUrl = (base, w, h) => `${base.replace(/\/$/, '')}/?scene=simulator&view=ground&record&w=${w}&h=${h}`;

// 在頁面內安裝 window.__ce：state(f) 填入天空狀態、draw(f) 畫一幀。太陽顏色與星空的觀測者改回場景資料的值
export const installFrames = (page, frames = FILM.frames) => page.evaluate((frames) => {
  const { ground: G, groundState: s, camera, renderer, THREE: T } = window.trisolaris.debug;
  G.setSunColors(null);
  G.setSpin(null);
  const vfov = (mm) => T.MathUtils.radToDeg(2 * Math.atan(G.meta.sensor_width_mm / 2 / mm / camera.aspect));
  const row = (f) => { if (!frames[f]) throw new Error(`film_frames.json 沒有 f${f}`); return frames[f]; };
  const state = (f) => {
    const r = row(f);
    for (let i = 0; i < 3; i++) {
      s.sunDir[i].set(...r.sun[i]).normalize();
      s.ang[i] = r.ang[i]; s.flux[i] = r.flux[i]; s.energy[i] = r.energy[i];
      s.dist[i] = 0.02 / Math.sin(r.ang[i]);   // 資料中三顆太陽的半徑都是 0.02
    }
    for (const k of ['t', 'temp', 'ev', 'night', 'dark']) s[k] = r[k];
    return s;
  };
  window.__ce = {
    state,
    draw(f, cam = row(f).cam) {
      camera.position.set(...cam.slice(0, 3));
      camera.quaternion.set(...cam.slice(3, 7)).normalize();
      if (camera.fov !== vfov(cam[7])) { camera.fov = vfov(cam[7]); camera.updateProjectionMatrix(); G.csm.updateFrustums(); }
      renderer.updateFrame(1 / G.meta.fps);   // 不經 renderFrame，自己推進 frameId，場景與陰影才會重畫
      G.applyState(state(f), f, true);
      G.composer.render();
    },
  };
}, frames);
