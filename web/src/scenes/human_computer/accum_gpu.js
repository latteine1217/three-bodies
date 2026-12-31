// 錄影的運動模糊：與 engine/post.js 的 renderAccum(n, setSub, setPost) 同介面、同結果的 WebGPU 版。
// TODO: engine/post_gpu.js 提供 renderAccum 後刪除本檔（index.js 已優先使用共用版；見 .agent-team/result.md）。
import * as THREE from 'three/webgpu';
import { ivec2, screenCoordinate, textureLoad, uniform, vec3, vec4 } from 'three/tsl';

// 場景在 n 個子幀各自設定狀態（setSub(k)），各畫一次進主緩衝，以 1/n 權重累加到線性 HDR 的累積緩衝，再寫回主緩衝、跑一次其餘
// 後製（bloom、色散、tone mapping 都在平均之後）。景深用最後一個子幀的深度（寫回時不寫深度）。setPost：跑後製之前把場景狀態設回幀時間。
// 累積用兩張 32-bit float 交替讀寫，不用加法混色：32-bit float 的混色是 WebGPU 的選用功能
export function makeRenderAccum(renderer, composer) {
  const { scenePass } = composer, main = scenePass.renderTarget;
  let ready = false;   // 主緩衝已備妥：composer.render 略過場景
  const drawScene = scenePass.updateBefore.bind(scenePass);
  scenePass.updateBefore = (frame) => { if (!ready) drawScene(frame); };
  const target = () => {
    const t = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false, generateMipmaps: false });
    t.texture.minFilter = t.texture.magFilter = THREE.NearestFilter;
    return t;
  };
  const quad = (name, node) => {
    const m = new THREE.NodeMaterial();
    Object.assign(m, { name, depthTest: false, depthWrite: false, fragmentNode: node });
    return new THREE.QuadMesh(m);
  };
  const px = ivec2(screenCoordinate.xy), empty = new THREE.Texture();
  const src = textureLoad(main.texture, px), prev = textureLoad(empty, px), sum = textureLoad(empty, px);
  const uW = uniform(1), uKeep = uniform(0), targets = [target(), target()];
  const add = quad('Motion Blur / Add', vec4(src.rgb.mul(uW).add(uKeep.greaterThan(0.5).select(prev.rgb, vec3(0))), 1));
  const copy = quad('Motion Blur / Copy', vec4(sum.rgb, 1));
  let state;
  return (n, setSub, setPost) => {
    for (let k = 0; k < n; k++) {
      setSub(k);
      renderer.updateFrame(0);   // 陰影貼圖每個 frameId 只畫一次：不推進的話所有子幀都沿用第一個子幀的陰影
      drawScene({ renderer });
      state = THREE.RendererUtils.resetRendererState(renderer, state);
      const to = targets[k % 2], from = targets[1 - k % 2];
      for (const t of targets) t.setSize(main.width, main.height);
      prev.value = from.texture; uKeep.value = k ? 1 : 0; uW.value = 1 / n;
      renderer.setRenderTarget(to);
      add.render(renderer);
      if (k === n - 1) {
        sum.value = to.texture;
        renderer.autoClear = false;   // 保留主緩衝的深度給景深
        renderer.setRenderTarget(main);
        copy.render(renderer);
      }
      THREE.RendererUtils.restoreRendererState(renderer, state);
    }
    setPost?.();
    ready = true;
    try { composer.render(); } finally { ready = false; }
  };
}
