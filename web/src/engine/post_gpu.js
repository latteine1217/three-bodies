// 原生 WebGPU 後製（對應 engine/post.js）：4× MSAA HalfFloat 主緩衝 → [景深] → BloomNode → 色散 + 熱浪 + 暗角 + 飽和度 + 對比 + 底片顆粒 → AgX tone mapping + sRGB。
import * as THREE from 'three/webgpu';
import {
  Fn, uniform, uv, float, vec2, vec3, vec4, dot, exp, sin, cos, max, min, pow, mix, clamp,
  smoothstep, sqrt, abs, fract, screenCoordinate, Loop, int, If, pass, perspectiveDepthToViewZ,
} from 'three/tsl';
import { bloom as createBloomNode } from 'three/examples/jsm/tsl/display/BloomNode.js';

const grainHash = Fn(([p]) => {
  const a = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  a.addAssign(dot(a, vec3(a.y, a.z, a.x).add(33.33)));
  return fract(a.x.add(a.y).mul(a.z));
});

// opts.dof：主緩衝景深（預設停用，錄影時開啟）
export function makePostGPU(renderer, scene, camera, w, h, opts = {}) {
  // 4× MSAA HalfFloat 主場景緩衝，對應 WebGL 版 WebGLRenderTarget(..., { type: HalfFloatType, samples: 4 })
  const scenePass = pass(scene, camera, {
    type: THREE.HalfFloatType,
    samples: 4,
    depthBuffer: true,
  });
  const scenePassColor = scenePass.getTextureNode('output');

  // 可選景深（薄透鏡 64 點黃金角螺旋 gather，與 post.js DofShader 數學等價）
  let dof = null;
  let uDofOn = null;
  let colorAfterDof = null;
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
    uDofOn = uniform(0);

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

    colorAfterDof = Fn(() => {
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
    })();

    dof = {
      uniforms: { uNear, uFar, uFocus, uK, uMaxR, uMinC, uNearOnly, uTexel },
      get enabled() { return uDofOn.value > 0.5; },
      set enabled(v) { uDofOn.value = v ? 1 : 0; },
    };
  }

  // Bloom（半解析度 5 層分離高斯模糊，門檻由場景依曝光動態更新）
  // WebGL UnrealBloomPass 的合成階段有內建 3.0× 係數（BloomNode 移除該常數），此處換算 ×3 以維持等價光暈強度
  const BLOOM_SCALE = 3.0;
  const bloomNode = createBloomNode(scenePassColor, 0.25 * BLOOM_SCALE, 0.6, 3.0);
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
      scenePassColor.sample(uR).r.add(uBloom.mul(bloomTex.sample(uR).r)),
      scenePassColor.sample(uG).g.add(uBloom.mul(bloomTex.sample(uG).g)),
      scenePassColor.sample(uB).b.add(uBloom.mul(bloomTex.sample(uB).b)),
    ).toVar();

    if (opts.dof && colorAfterDof && uDofOn) {
      If(uDofOn.greaterThan(0.5), () => {
        col.assign(colorAfterDof.rgb.add(vec3(
          uBloom.mul(bloomTex.sample(uR).r),
          uBloom.mul(bloomTex.sample(uG).g),
          uBloom.mul(bloomTex.sample(uB).b),
        )));
      });
    }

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
      const g = grainHash(screenCoordinate.xy.add(fract(uTime.mul(7.13)).mul(511.0))).sub(0.5);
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
      bloomNode.dispose();
      pipeline.dispose();
    },
  };

  return { composer, bloom, lens, dof, renderAccum: null };
}
