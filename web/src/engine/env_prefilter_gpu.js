// 環境光預濾：把 64² 的天空 cube 以 compute 變成 three.js 可直接當 scene.environment 的預濾 cube（64、32、16、8 四級）。
// 取代 THREE.PMREMGenerator：它一律放大到 256²、每次約 90 個 render pass，天空沒有那麼細的內容。
// 每次更新：來源複製到第 0 級（鏡面）→ compute 縮小成第 1～3 級 → compute 讀這份 mip 鏈做 GGX 預濾 → 覆寫第 1～3 級。
//
// 與 three 0.188 的約定（改版時要重看，由 scripts/test_ce_env.mjs 檢查）：
// - texture.isPMREMTexture 為真時 PMREMNode 直接取樣，不再預濾；maxLod = mipmaps.length − 1；粗糙度與級數的關係見 PMREMGenerator.lodToRoughness
// - storage texture 不能是 cube，所以每級先寫進 6 層的陣列貼圖，再複製到 cube 的對應 mip
// 結果只由來源決定：取樣點固定、每個 texel 依固定順序累加，重算逐位元相同。
import * as THREE from 'three/webgpu';
import { Fn, Loop, abs, cross, cubeTexture, dot, float, instanceIndex, int, inverseSqrt, ivec2, mix, normalize, select, storageTexture, textureStore, uniformArray, vec2, vec3, vec4 } from 'three/tsl';

const SIZE = 64;
const LEVELS = 4;              // 最粗一級 8²，與 PMREMGenerator 相同：再小就存不下漫反射的方向變化
const GGX_SAMPLES = 256;
const INTEGRATION_LOD = 2;     // 粗糙的兩級改為逐 texel 積分 16² 的來源，沒有取樣雜訊
const INTEGRATION_SIZE = SIZE >> INTEGRATION_LOD;

// GGX 波瓣的重點取樣（視線 = 法線）：每點 [切線 x, 切線 y, N·L, 來源級數]。
// 級數讓來源 texel 的立體角與該取樣點代表的立體角相當，很亮的小光源才不會變成散落的斑點；半級的偏移再壓低雜訊。算式同 PMREMGenerator。
// 錯一點在畫面上看不出來，所以匯出給 scripts/test_ce_env.mjs 逐項核對
export function ggxSamples(roughness) {
  const a2 = roughness ** 4, out = [];
  const bias = Math.log2(SIZE) + 0.5 * Math.log2(6 / (GGX_SAMPLES * a2)) + 0.5;
  for (let i = 0; i < GGX_SAMPLES; i++) {
    const x = i / GGX_SAMPLES, q = 1 / (1 - x + a2 * x), NdotL = (1 - x - a2 * x) * q;
    if (NdotL <= 0) continue;
    let y = 0;   // Van der Corput：i 的二進位倒過來當小數
    for (let n = i, f = 0.5; n; n >>= 1, f /= 2) y += (n & 1) * f;
    const sin = 2 * Math.sqrt(a2 * x * (1 - x)) * q, phi = 2 * Math.PI * y;
    out.push(new THREE.Vector4(sin * Math.cos(phi), sin * Math.sin(phi), NdotL, Math.min(Math.max(Math.log2(a2 * q) + bias, 0), LEVELS - 1)));
  }
  return out;
}

// cube 第 face 面、面上座標 p（-1～1，y 向下）的方向，未正規化。three 的 cubeTexture 取樣時會把 x 反向，這裡先反一次，取到的才是同一個 texel
const faceDirection = (face, p) => select(face.lessThan(2), vec3(select(face.equal(0), vec3(-1, p.y.negate(), p.x.negate()), vec3(1, p.y.negate(), p.x))),
  select(face.lessThan(4), vec3(select(face.equal(2), vec3(p.x.negate(), 1, p.y), vec3(p.x.negate(), -1, p.y.negate()))),
    vec3(select(face.equal(4), vec3(p.x.negate(), p.y.negate(), 1), vec3(p.x, p.y.negate(), -1)))));

export function createEnvPrefilterGPU(renderer) {
  const target = new THREE.CubeRenderTarget(SIZE, {
    type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: false, colorSpace: THREE.LinearSRGBColorSpace, depthBuffer: false,
  });
  const env = target.texture;
  env.name = 'EnvPrefilter';
  env.isPMREMTexture = true;
  for (let lod = 0; lod < LEVELS; lod++) env.mipmaps.push({ width: SIZE >> lod, height: SIZE >> lod });

  const layers = [], shrink = [], filter = [], regions = [];
  // 對第 lod 級的每個 texel 執行 color(面, 左上角的整數座標, 級寬)，寫入該級的陣列貼圖
  const kernel = (lod, name, color) => {
    const n = SIZE >> lod;
    return Fn(() => {
      const i = int(instanceIndex), face = i.div(n * n).toVar(), xy = ivec2(i.mod(n), i.div(n).mod(n)).toVar();
      textureStore(storageTexture(layers[lod]).depth(face), xy, vec4(color(face, xy, n), 1));
    })().compute(6 * n * n).setName(name);
  };

  for (let lod = 0; lod < LEVELS; lod++) {
    const n = SIZE >> lod;
    regions.push(new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(n, n, 6)));
    if (!lod) { layers.push(null); continue; }
    const layer = new THREE.StorageArrayTexture(n, n, 6);
    layer.type = THREE.HalfFloatType;
    layer.generateMipmaps = false;
    layers.push(layer);

    // 縮小：每次取樣落在 2×2 個 texel 的交點，線性濾波就是它們的平均
    const k = SIZE / 2 / n;
    shrink.push(kernel(lod, `EnvShrink${lod}`, (face, xy) => {
      const sum = vec3(0).toVar();
      Loop({ start: int(0), end: int(k * k), type: 'int', condition: '<' }, ({ i }) => {
        const p = vec2(xy.mul(k).add(ivec2(i.mod(k), i.div(k)))).add(0.5).mul(2 / (k * n)).sub(1);
        sum.addAssign(cubeTexture(env, faceDirection(face, p)).level(0).rgb);
      });
      return sum.div(k * k);
    }));

    const roughness = THREE.PMREMGenerator.lodToRoughness(lod, LEVELS - 1);
    const normal = (face, xy) => normalize(faceDirection(face, vec2(xy).add(0.5).mul(2 / n).sub(1))).toVar();
    filter.push(kernel(lod, `EnvFilter${lod}`, lod < INTEGRATION_LOD ? (face, xy) => {
      const N = normal(face, xy), list = ggxSamples(roughness), samples = uniformArray(list, 'vec4');
      const T = normalize(cross(select(abs(N.z).lessThan(0.999), vec3(0, 0, 1), vec3(1, 0, 0)), N)).toVar(), B = cross(N, T).toVar();
      const sum = vec3(0).toVar();
      Loop({ start: int(0), end: int(list.length), type: 'int', condition: '<' }, ({ i }) => {
        const s = samples.element(i).toVar();
        sum.addAssign(cubeTexture(env, T.mul(s.x).add(B.mul(s.y)).add(N.mul(s.z))).level(s.w).rgb.mul(s.z));
      });
      return sum.div(list.reduce((w, s) => w + s.z, 0));
    } : (face, xy) => {
      const N = normal(face, xy), a2 = roughness ** 4, m = INTEGRATION_SIZE;
      const sum = vec3(0).toVar(), weight = float(0).toVar();
      // 相對的兩個 texel 只有一個在 N 的半球，所以走三面、依 N·L 的正負取其一
      Loop({ start: int(0), end: int(3 * m * m), type: 'int', condition: '<' }, ({ i }) => {
        const p = vec2(ivec2(i.mod(m), i.div(m).mod(m))).add(0.5).mul(2 / m).sub(1).toVar(), side = i.div(m * m);
        const d = select(side.equal(0), vec3(1, p), select(side.equal(1), vec3(p.x, 1, p.y), vec3(p, 1))).toVar();
        const inv = inverseSqrt(dot(p, p).add(1)).toVar(), c = dot(N, d).toVar(), NdotL = abs(c).mul(inv).toVar();
        // GGX 分布（視線 = 法線時 N·H² = (1 + N·L) / 2）× N·L × texel 的立體角；共同的常數在除以總權重時消去
        const q = mix(float(a2 + 1), float(2 * a2), NdotL);
        const w = NdotL.mul(inv).mul(inv).mul(inv).div(q.mul(q)).toVar();
        sum.addAssign(cubeTexture(env, d.mul(select(c.lessThan(0), -1, 1))).level(INTEGRATION_LOD).rgb.mul(w));
        weight.addAssign(w);
      });
      return sum.div(weight);
    }));
  }

  const origin = new THREE.Vector3();
  const run = (passes) => {
    renderer.compute(passes);
    for (let lod = 1; lod < LEVELS; lod++) renderer.copyTextureToTexture(layers[lod], env, regions[lod], origin, 0, lod);
  };
  return {
    texture: env,
    // source：64² 的 HalfFloat cube render target 貼圖，已畫好六面
    update(source) {
      renderer.copyTextureToTexture(source, env, regions[0], origin, 0, 0);
      run(shrink);
      run(filter);
    },
  };
}
