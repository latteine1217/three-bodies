// 原生 WebGPU 後製（對應 engine/post.js）：4× MSAA HalfFloat 主緩衝 → [景深] → BloomNode → 色散 + 熱浪 + 暗角 + 飽和度 + 對比 + 底片顆粒 → AgX tone mapping + sRGB。
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, uv, float, vec2, vec3, vec4, dot, exp, sin, cos, max, min, pow, mix, clamp,
  smoothstep, sqrt, abs, fract, screenCoordinate, screenSize, Loop, int, If, pass, rtt, perspectiveDepthToViewZ,
  ivec2, textureLoad,
} from 'three/tsl';
import { bloom as createBloomNode } from 'three/examples/jsm/tsl/display/BloomNode.js';

const grainHash = Fn(([p]) => {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  a.addAssign(dot(a, vec3(a.y, a.z, a.x).add(33.33)));
  return fract(a.x.add(a.y).mul(a.z));
});

const EMPTY = new THREE.Texture();   // 貼圖節點建立時的佔位，第一次繪製前就會換掉

// opts.dof：主緩衝景深（預設停用，錄影時開啟）
export function makePostGPU(renderer, scene, camera, w, h, opts = {}) {
  // 4× MSAA HalfFloat 主場景緩衝，對應 WebGL 版 WebGLRenderTarget(..., { type: HalfFloatType, samples: 4 })
  const scenePass = pass(scene, camera, {
    type: THREE.HalfFloatType,
    samples: 4,
    depthBuffer: true,
  });
  const scenePassColor = scenePass.getTextureNode('output');
  // 主緩衝的內容已由 renderAccum 準備好時略過場景，直接做後製。不改 updateBeforeType：節點在第一次編譯時才登記更新，
  // 那時若是 NONE，之後就再也不會畫場景
  let sceneReady = false;
  const drawScene = scenePass.updateBefore.bind(scenePass);
  scenePass.updateBefore = (frame) => { if (!sceneReady) drawScene(frame); };

  // 可選景深（薄透鏡 64 點黃金角螺旋 gather，與 post.js DofShader 數學等價）
  let dof = null;
  let sceneTex = scenePassColor;   // bloom 與 lens 的輸入：有景深時是景深後的影像（與 post.js 的 pass 順序相同）
  if (opts.dof) {
    const depthTex = scenePass.getTextureNode('depth');
    const uNear = uniform(0.1);
    const uFar = uniform(1000);
    const uFocus = uniform(10);
    const uK = uniform(0);
    const uMaxR = uniform(16);
    const uMinC = uniform(0);
    const uNearOnly = uniform(0);
    const uTexel = uniform(new THREE.Vector2(1 / Math.max(w, 1), 1 / Math.max(h, 1)));
    const uDofOn = uniform(0);

    const viewZAt = Fn(([sampleUv]) => {
      const d = depthTex.sample(sampleUv).r;
      // perspectiveDepthToViewZ 回傳負值視空間 z；取負得正距離
      return perspectiveDepthToViewZ(d, uNear, uFar).negate();
    });
    const cocAt = Fn(([z]) => {
      const e = float(1.0).div(max(z, 1e-4)).sub(float(1.0).div(uFocus));
      const err = uNearOnly.greaterThan(0.5).select(max(e, 0.0), abs(e));
      return min(uK.mul(err), uMaxR);
    });

    sceneTex = rtt(Fn(() => {
      const baseUv = uv();
      const centerCol = scenePassColor.sample(baseUv).rgb.toVar();
      If(uDofOn.greaterThan(0.5), () => {
        const zC = viewZAt(baseUv).toConst();
        const cC = cocAt(zC).toConst();
        const acc = centerCol.toVar();
        const wsum = float(1.0).toVar();
        Loop({ start: int(1), end: int(64), type: 'int', condition: '<' }, ({ i }) => {
          const fi = float(i);
          const r = sqrt(fi.div(63.0)).mul(uMaxR);
          const a = fi.mul(2.39996);
          const sUv = baseUv.add(vec2(cos(a), sin(a)).mul(r).mul(uTexel));
          const zS = viewZAt(sUv);
          const cS = cocAt(zS).toVar();
          If(zS.greaterThan(zC), () => { cS.assign(min(cS, cC)); });
          const weight = clamp(cS.sub(r).add(1.0), 0.0, 1.0);
          acc.addAssign(scenePassColor.sample(sUv).rgb.mul(weight));
          wsum.addAssign(weight);
        });
        const blurred = acc.div(wsum).toVar();
        If(uMinC.greaterThan(0.0), () => {
          blurred.assign(mix(centerCol, blurred, smoothstep(uMinC, uMinC.mul(2.0), cC)));
        });
        centerCol.assign(blurred);
      });
      return vec4(centerCol, 1.0);
    })(), null, null, { type: THREE.HalfFloatType, depthBuffer: false });

    dof = {
      uniforms: { uNear, uFar, uFocus, uK, uMaxR, uMinC, uNearOnly, uTexel },
      get enabled() { return uDofOn.value > 0.5; },
      set enabled(v) { uDofOn.value = v ? 1 : 0; },
    };
  }

  // Bloom（半解析度 5 層分離高斯模糊，門檻由場景依曝光動態更新）
  // WebGL UnrealBloomPass 的合成階段有內建 3.0× 係數（BloomNode 移除該常數），此處換算 ×3 以維持等價光暈強度
  const BLOOM_SCALE = 3.0;
  const bloomNode = createBloomNode(sceneTex, 0.25 * BLOOM_SCALE, 0.6, 3.0);
  const bloomTex = bloomNode.getTextureNode();
  let bloomEnabled = true;

  // Lens 階段（對應 post.js LensShader）
  const uDispersion = uniform(0.006);
  const uVignette = uniform(0.45);
  const uAspect = uniform(16 / 9);
  const uSaturation = uniform(1.15);
  const uBloom = uniform(1.0);
  const uContrast = uniform(1.0);
  const uHeat = uniform(0.0);
  const uHorizon = uniform(0.5);
  const uTime = uniform(0.0);
  const uGrain = uniform(0.0);

  const lensNode = Fn(() => {
    const baseUv = uv();
    // QuadMesh 的 uv.y = 0 在畫面頂端、1 在底端；uHorizon 以底端為 0、頂端為 1，轉成同座標系
    const yUp = float(1.0).sub(baseUv.y);
    const c = baseUv.sub(0.5).toVar();

    If(uHeat.greaterThan(0.0), () => {
      const dy = yUp.sub(uHorizon).div(0.055);
      const band = exp(dy.mul(dy).negate());
      const wave = sin(baseUv.x.mul(95.0).add(yUp.mul(210.0)).sub(uTime.mul(9.0)))
        .add(sin(baseUv.x.mul(41.0).sub(yUp.mul(330.0)).add(uTime.mul(13.0))).mul(0.6));
      c.addAssign(vec2(0.35, -1.0).mul(uHeat).mul(band).mul(wave));
    });

    const r2 = dot(c, c);
    const uR = c.mul(float(1.0).add(uDispersion.mul(r2).mul(2.0))).add(0.5);
    const uG = c.mul(float(1.0).add(uDispersion.mul(r2))).add(0.5);
    const uB = c.add(0.5);

    const col = vec3(
      sceneTex.sample(uR).r.add(uBloom.mul(bloomTex.sample(uR).r)),
      sceneTex.sample(uG).g.add(uBloom.mul(bloomTex.sample(uG).g)),
      sceneTex.sample(uB).b.add(uBloom.mul(bloomTex.sample(uB).b)),
    ).toVar();

    // 暗角：柔邊橢圓遮罩
    const e = c.div(vec2(0.475, 0.425));
    const mask = float(1.0).sub(smoothstep(0.55, 1.45, e.length()));

    // 飽和度
    const lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col.assign(max(mix(vec3(lum), col, uSaturation), vec3(0.0)));

    // 對比（以 18% 灰為軸在對數域縮放亮度）
    If(uContrast.notEqual(1.0), () => {
      col.mulAssign(pow(max(lum, 1e-6).div(0.18), uContrast.sub(1.0)));
    });

    // 底片顆粒（同時打散天空漸層 8-bit 色帶）
    If(uGrain.greaterThan(0.0), () => {
      // y 由下往上，與 WebGL 的 gl_FragCoord 相同：同一幀的顆粒圖樣兩個後端一致
      const px = vec2(screenCoordinate.x, screenSize.y.sub(screenCoordinate.y));
      const g = grainHash(px.add(fract(uTime.mul(7.13)).mul(511.0))).sub(0.5);
      col.mulAssign(float(1.0).add(uGrain.mul(g)));
    });

    return vec4(col.mul(mix(1.0, mask, uVignette)), 1.0);
  })();

  const pipeline = new THREE.RenderPipeline(renderer, lensNode);
  pipeline.outputColorTransform = true;   // 自動套用 renderer.toneMapping (AgX) + exposure + sRGB

  const bloom = {
    node: bloomNode,
    get strength() { return bloomNode.strength.value / BLOOM_SCALE; },
    set strength(v) { bloomNode.strength.value = v * BLOOM_SCALE; },
    get radius() { return bloomNode.radius.value; },
    set radius(v) { bloomNode.radius.value = v; },
    get threshold() { return bloomNode.threshold.value; },
    set threshold(v) { bloomNode.threshold.value = v; },
    get enabled() { return bloomEnabled; },
    set enabled(v) {
      bloomEnabled = !!v;
      bloomNode.updateBeforeType = bloomEnabled ? THREE.NodeUpdateType.FRAME : THREE.NodeUpdateType.NONE;
      uBloom.value = bloomEnabled ? 1.0 : 0.0;
    },
  };

  const lens = {
    uniforms: {
      uDispersion, uVignette, uAspect, uSaturation, uBloom, uContrast, uHeat, uHorizon, uTime, uGrain,
    },
  };

  const composer = {
    renderer,
    pipeline,
    scenePass,
    bloomNode,
    render() {
      uBloom.value = bloomEnabled ? 1.0 : 0.0;
      pipeline.render();
    },
    setSize(nw, nh) {
      const pr = renderer.getPixelRatio();
      const pw = Math.max(1, Math.floor(nw * pr));
      const ph = Math.max(1, Math.floor(nh * pr));
      scenePass.setSize(pw, ph);
      if (dof) dof.uniforms.uTexel.value.set(1 / pw, 1 / ph);
    },
    dispose() {
      scenePass.dispose();
      if (sceneTex !== scenePassColor) sceneTex.dispose();
      bloomNode.dispose();
      pipeline.dispose();
      for (const t of acc?.targets ?? []) t.dispose();
      for (const q of acc ? [acc.add, acc.copy] : []) q.material.dispose();
    },
  };

  // 運動模糊（錄影，與 post.js 的 renderAccum 相同）：場景在 n 個子幀各自設定狀態（setSub(k)），各畫一次進主緩衝，以 1/n 權重
  // 累加到線性 HDR 的累積緩衝，再寫回主緩衝、跑一次其餘後製（bloom、色散、tone mapping 都在平均之後，等同快門期間的光量平均）。
  // 景深用最後一個子幀的深度（寫回時不寫深度）。全部只依 setSub 給的狀態：同一幀重算結果相同。
  // setPost：子幀都畫完、跑後製之前呼叫，把場景狀態（曝光、鏡頭、景深對焦）設回幀時間本身。
  // 累積用兩張 32-bit float 交替讀寫，不用加法混色：32-bit float 的混色是 WebGPU 的選用功能，不是每張 GPU 都有
  let acc = null, rendererState;
  function makeAccum() {
    const target = () => {
      const t = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false, generateMipmaps: false });
      t.texture.minFilter = t.texture.magFilter = THREE.NearestFilter;
      return t;
    };
    const px = ivec2(screenCoordinate.xy);
    const flat = (name, node) => {
      const m = new THREE.NodeMaterial();
      Object.assign(m, { name, depthTest: false, depthWrite: false, fragmentNode: node });
      return new THREE.QuadMesh(m);
    };
    const src = textureLoad(scenePass.renderTarget.texture, px), prev = textureLoad(EMPTY, px), sum = textureLoad(EMPTY, px);
    const uW = uniform(1.0), uKeep = uniform(0.0);
    return {
      targets: [target(), target()], prev, sum, uW, uKeep,
      add: flat('Motion Blur / Add', vec4(src.rgb.mul(uW).add(uKeep.greaterThan(0.5).select(prev.rgb, vec3(0.0))), 1.0)),
      copy: flat('Motion Blur / Copy', vec4(sum.rgb, 1.0)),
    };
  }
  function renderAccum(n, setSub, setPost) {
    acc ??= makeAccum();
    const main = scenePass.renderTarget;
    for (let k = 0; k < n; k++) {
      setSub(k);
      renderer.updateFrame(0);   // 陰影貼圖每個 frameId 只畫一次：不推進的話所有子幀都沿用第一個子幀的陰影
      drawScene({ renderer });
      rendererState = THREE.RendererUtils.resetRendererState(renderer, rendererState);
      const [from, to] = k % 2 ? acc.targets : [acc.targets[1], acc.targets[0]];
      to.setSize(main.width, main.height);
      from.setSize(main.width, main.height);
      acc.prev.value = from.texture;
      acc.uKeep.value = k ? 1 : 0;
      acc.uW.value = 1 / n;
      renderer.setRenderTarget(to);
      acc.add.render(renderer);
      if (k === n - 1) {
        acc.sum.value = to.texture;
        renderer.autoClear = false;   // 保留主緩衝的深度給景深
        renderer.setRenderTarget(main);
        acc.copy.render(renderer);
      }
      THREE.RendererUtils.restoreRendererState(renderer, rendererState);
    }
    setPost?.();
    sceneReady = true;
    try { composer.render(); } finally { sceneReady = false; }
  }

  return { composer, bloom, lens, dof, renderAccum };
}
