// 後製（與 build_compositor 對應）：[景深] → bloom → 色散 + 暗角 + 對比 → AgX tone mapping（OutputPass，含曝光）。
// 空氣透視在材質內完成（materials.js 的 FOG），不在此處。
// 錄影用（場景自行啟用）：景深 DofShader（makeComposer 的 opts.dof：主緩衝附深度貼圖）、運動模糊 renderAccum（子幀累積）。
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const LensShader = {
  uniforms: { tDiffuse: { value: null }, tBloom: { value: null }, uDispersion: { value: 0.006 }, uVignette: { value: 0.45 },
    uAspect: { value: 16 / 9 }, uSaturation: { value: 1.15 }, uBloom: { value: 1.0 }, uContrast: { value: 1.0 },
    uHeat: { value: 0 }, uHorizon: { value: 0.5 }, uTime: { value: 0 }, uGrain: { value: 0 } },
  vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse, tBloom; uniform float uDispersion, uVignette, uAspect, uSaturation, uBloom, uContrast, uHeat, uHorizon, uTime, uGrain; varying vec2 vUv;
    float grainHash(vec2 p) { vec3 a = fract(vec3(p.xyx) * 0.1031); a += dot(a, a.yzx + 33.33); return fract((a.x + a.y) * a.z); }
    void main() {
      vec2 c = vUv - 0.5;
      // 熱浪：貼近地平線的熱空氣使影像上下抖動（uHeat = 振幅，畫面高的比例；0 = 關）。只在地平線附近的窄帶
      if (uHeat > 0.0) {
        float dy = (vUv.y - uHorizon) / 0.055, band = exp(-dy * dy);
        c += vec2(0.35, 1.0) * uHeat * band * (sin(vUv.x * 95.0 + vUv.y * 210.0 - uTime * 9.0) + 0.6 * sin(vUv.x * 41.0 - vUv.y * 330.0 + uTime * 13.0));
      }
      // 色散：紅綠藍以不同放大率取樣，邊緣才明顯（Blender Lens Distortion dispersion 0.012）
      float r2 = dot(c, c);
      // bloom 在此相加（見 makeComposer）：與先疊加到場景再取樣只差在半解析度的 bloom 少一次雙線性內插（它已模糊成平滑的光暈）
      vec2 uR = 0.5 + c * (1.0 + uDispersion * r2 * 2.0), uG = 0.5 + c * (1.0 + uDispersion * r2), uB = 0.5 + c;
      // uBloom = 0：bloom 停用（見 makeComposer），緩衝裡是停用前最後一幀的結果，不可再加
      vec3 col = vec3(texture2D(tDiffuse, uR).r + uBloom * texture2D(tBloom, uR).r,
                      texture2D(tDiffuse, uG).g + uBloom * texture2D(tBloom, uG).g,
                      texture2D(tDiffuse, uB).b + uBloom * texture2D(tBloom, uB).b);
      // 暗角：柔邊橢圓遮罩（Blender：Ellipse 0.95×0.85 + 模糊，MULTIPLY 0.45）
      vec2 e = c / vec2(0.475, 0.425);
      float mask = 1.0 - smoothstep(0.55, 1.45, length(e));
      // 飽和度：three.js 的 AgX 比 Blender「AgX - Base Contrast」淡（與 v4 同幀比對，網頁版飽和度低 ~10~20%）
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(lum), col, uSaturation), 0.0);
      // 對比（three 的 AgX 沒有 Look；近似 Blender「AgX - Medium High Contrast」）：在對數域以 18% 灰為軸放大亮度
      // （log2 亮度 × uContrast），依亮度等比縮放三色，色相與飽和度不變。uContrast = 1 時不變
      if (uContrast != 1.0) col *= pow(max(lum, 1e-6) / 0.18, uContrast - 1.0);
      // 底片顆粒：乘上去的比例雜訊（uGrain = 振幅），同時打散天空漸層的 8 位元色帶；隨 uTime 變化，同一幀重算相同
      if (uGrain > 0.0) col *= 1.0 + uGrain * (grainHash(gl_FragCoord.xy + fract(uTime * 7.13) * 511.0) - 0.5);
      gl_FragColor = vec4(col * mix(1.0, mask, uVignette), 1.0);
    }`,
};

// 景深（薄透鏡，gather）：每個像素依深度算模糊圈半徑 coc = uK · |1/z_f − 1/z|（像素，uK 由場景依焦距、光圈與對焦距離算），
// 在 uMaxR 內以黃金角螺旋取 64 點。樣本比中心遠時模糊圈取兩者較小（清楚的前景不被背景蓋過、背景不暈進清楚的主體），
// 較近的模糊前景可蓋到中心（前景的散景邊緣）
const DofShader = {
  uniforms: { tDiffuse: { value: null }, tDepth: { value: null }, uNear: { value: 0.1 }, uFar: { value: 1000 },
    uFocus: { value: 10 }, uK: { value: 0 }, uMaxR: { value: 16 }, uMinC: { value: 0 }, uNearOnly: { value: 0 }, uTexel: { value: new THREE.Vector2() } },
  vertexShader: LensShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse, tDepth; uniform float uNear, uFar, uFocus, uK, uMaxR, uMinC, uNearOnly; uniform vec2 uTexel; varying vec2 vUv;
    float viewZ(vec2 uv) { float z = texture2D(tDepth, uv).x * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
    // uNearOnly = 1：只有比對焦距離近的才模糊
    float coc(float z) { float e = 1.0 / z - 1.0 / uFocus; return min(uK * (uNearOnly > 0.5 ? max(e, 0.0) : abs(e)), uMaxR); }
    void main() {
      float zC = viewZ(vUv), cC = coc(zC);
      vec3 acc = texture2D(tDiffuse, vUv).rgb; float wsum = 1.0;
      for (int i = 1; i < 64; i++) {
        float r = sqrt(float(i) / 63.0) * uMaxR, a = float(i) * 2.39996;
        vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uTexel;
        float zS = viewZ(uv), cS = coc(zS);
        if (zS > zC) cS = min(cS, cC);
        float w = clamp(cS - r + 1.0, 0.0, 1.0);
        acc += w * texture2D(tDiffuse, uv).rgb; wsum += w;
      }
      acc /= wsum;
      // 權重有 1 px 的柔邊，uMaxR 小時連合焦處也會糊掉約 1 px：uMinC > 0 時模糊圈半徑低於它的像素保持原樣
      if (uMinC > 0.0) acc = mix(texture2D(tDiffuse, vUv).rgb, acc, smoothstep(uMinC, 2.0 * uMinC, cC));
      gl_FragColor = vec4(acc, 1.0);
    }`,
};

// opts.dof：主緩衝附深度貼圖、加入景深（預設停用，dof.enabled 由場景切換；錄影才開）
export function makeComposer(renderer, scene, camera, w, h, opts = {}) {
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  // 只有場景本身需要 MSAA：RenderPass 畫進 renderTarget2（readBuffer）；renderTarget1 只接 lens 的全螢幕輸出（不混色，
  // 每個像素的樣本都相同），多重取樣只多一次 resolve。每幀開始時固定讀寫緩衝的角色，不依賴交換次數
  composer.renderTarget1.samples = 0;
  const render = composer.render.bind(composer);
  let bloom, lens;
  composer.render = (dt) => {
    composer.readBuffer = composer.renderTarget2;
    composer.writeBuffer = composer.renderTarget1;
    // bloom.enabled = false 時 EffectComposer 跳過 bloom.render()，tBloom 不會更新：由 lens 不加它
    lens.uniforms.uBloom.value = bloom.enabled ? 1.0 : 0.0;
    render(dt);
  };
  const renderPass = new RenderPass(scene, camera);
  composer.addPass(renderPass);
  let dof = null;
  if (opts.dof) {
    composer.renderTarget2.depthTexture = new THREE.DepthTexture(w, h);
    dof = new ShaderPass(DofShader);
    dof.uniforms.tDepth.value = composer.renderTarget2.depthTexture;
    dof.uniforms.uTexel.value.set(1 / w, 1 / h);
    dof.enabled = false;
    composer.addPass(dof);
  }
  // 門檻每幀依曝光設定（main.js）：只讓曝光後仍超過 ~3 倍白的地方（太陽本體、熔岩）泛光，
  // 否則亮天空整片 bloom、畫面泛白（實測）
  bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.25, 0.6, 3.0);
  composer.addPass(bloom);
  // bloom 的最後一步原本是把結果疊加回場景緩衝（多重取樣：疊加後整張再 resolve 一次）。改為略過那一步，
  // 由 lens 取樣時把 bloom（renderTargetsHorizontal[0]，最後合成的結果）加上去
  const fsQuad = bloom._fsQuad, quadRender = fsQuad.render.bind(fsQuad);
  fsQuad.render = (r) => { if (fsQuad.material !== bloom.blendMaterial) quadRender(r); };
  lens = new ShaderPass(LensShader);
  lens.uniforms.tBloom.value = bloom.renderTargetsHorizontal[0].texture;
  composer.addPass(lens);
  composer.addPass(new OutputPass());

  // 運動模糊（錄影）：場景在 n 個子幀各自設定狀態（setSub(k)），各畫一次場景進主緩衝，以 1/n 權重累加到線性 HDR 的累積
  // 緩衝，再寫回主緩衝、跑一次其餘後製（bloom、色散、tone mapping 都在平均之後，等同快門期間的光量平均）。
  // 景深用最後一個子幀的深度（寫回時不寫深度）。全部只依 setSub 給的狀態：同一幀重算結果相同。
  // setPost：子幀都畫完、跑後製之前呼叫，把場景狀態（曝光、鏡頭、景深對焦）設回幀時間本身——後製的 tone mapping 用的是
  // 那時的曝光，之後的標籤投影也用那時的鏡頭
  let acc = null, addQ = null, copyQ = null;
  const quadMat = (blend) => new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: null }, uW: { value: 1 } }, vertexShader: LensShader.vertexShader,
    fragmentShader: 'uniform sampler2D tDiffuse; uniform float uW; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tDiffuse, vUv).rgb * uW, 1.0); }',
    depthTest: false, depthWrite: false,
    ...(blend ? { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation } : {}),
  });
  function renderAccum(n, setSub, setPost) {
    const main = composer.renderTarget2;
    if (!acc) {
      acc = new THREE.WebGLRenderTarget(main.width, main.height, { type: THREE.FloatType, depthBuffer: false });
      addQ = new FullScreenQuad(quadMat(true));
      copyQ = new FullScreenQuad(quadMat(false));
    }
    const prevTarget = renderer.getRenderTarget(), autoClear = renderer.autoClear;
    for (let k = 0; k < n; k++) {
      setSub(k);
      renderer.autoClear = true;
      renderer.setRenderTarget(main);
      renderer.render(scene, camera);
      // 全螢幕四邊形不可讓 renderer 自動清除（累積緩衝、寫回時要保留的深度）
      renderer.autoClear = false;
      renderer.setRenderTarget(acc);
      if (k === 0) renderer.clear();
      addQ.material.uniforms.tDiffuse.value = main.texture;
      addQ.material.uniforms.uW.value = 1 / n;
      addQ.render(renderer);
    }
    renderer.setRenderTarget(main);
    copyQ.material.uniforms.tDiffuse.value = acc.texture;
    copyQ.render(renderer);
    renderer.autoClear = autoClear;
    renderer.setRenderTarget(prevTarget);
    if (setPost) setPost();
    renderPass.enabled = false;
    try { composer.render(); } finally { renderPass.enabled = true; }
  }
  return { composer, bloom, lens, dof, renderAccum };
}
