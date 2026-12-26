// 後製（與 build_compositor 對應）：bloom → 色散 + 暗角 → AgX tone mapping（OutputPass，含曝光）。
// 空氣透視在材質內完成（materials.js 的 FOG），不在此處。
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const LensShader = {
  uniforms: { tDiffuse: { value: null }, uDispersion: { value: 0.006 }, uVignette: { value: 0.45 },
    uAspect: { value: 16 / 9 }, uSaturation: { value: 1.15 } },
  vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uDispersion, uVignette, uAspect, uSaturation; varying vec2 vUv;
    void main() {
      vec2 c = vUv - 0.5;
      // 色散：紅綠藍以不同放大率取樣，邊緣才明顯（Blender Lens Distortion dispersion 0.012）
      float r2 = dot(c, c);
      vec3 col = vec3(texture2D(tDiffuse, 0.5 + c * (1.0 + uDispersion * r2 * 2.0)).r,
                      texture2D(tDiffuse, 0.5 + c * (1.0 + uDispersion * r2)).g,
                      texture2D(tDiffuse, 0.5 + c).b);
      // 暗角：柔邊橢圓遮罩（Blender：Ellipse 0.95×0.85 + 模糊，MULTIPLY 0.45）
      vec2 e = c / vec2(0.475, 0.425);
      float mask = 1.0 - smoothstep(0.55, 1.45, length(e));
      // 飽和度：three.js 的 AgX 比 Blender「AgX - Base Contrast」淡（與 v4 同幀比對，網頁版飽和度低 ~10~20%）
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(lum), col, uSaturation), 0.0);
      gl_FragColor = vec4(col * mix(1.0, mask, uVignette), 1.0);
    }`,
};

export function makeComposer(renderer, scene, camera, w, h) {
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  // 門檻每幀依曝光設定（main.js）：只讓曝光後仍超過 ~3 倍白的地方（太陽本體、熔岩）泛光，
  // 否則亮天空整片 bloom、畫面泛白（實測）
  const bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.25, 0.6, 3.0);
  composer.addPass(bloom);
  const lens = new ShaderPass(LensShader);
  composer.addPass(lens);
  composer.addPass(new OutputPass());
  return { composer, bloom, lens };
}
