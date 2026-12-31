// 人列計算機各測試共用：頁面端的讀回工具 window.__hc（以 addInitScript(HC_GPU) 注入）。
// 像素一律由 #view 畫布或 GPU render target 實際讀回；列由下而上（與 WebGL 的 readPixels 相同，各測試的座標換算不必改）。
//   draw()                        重畫目前的場景狀態（不推進時間）
//   read(x, y, w, h, out)         畫布的一塊 RGBA（8 位元）。必須與算圖在同一個 task 內呼叫
//   keep()、last                  留下整幅畫面供之後的 task 使用
//   target(w, h, opt)             浮點 render target
//   readTarget(rt, x, y, w, h)    讀回 render target（Promise，緊密排列）
//   quad(node, w, h)              以全螢幕四邊形跑一個 fragment 節點，讀回浮點結果
export function HC_GPU() {
  // 陰影測試的參考貼圖寬 16384；WebGPU 裝置預設上限 8192，測試時要求到硬體上限
  const { requestDevice } = GPUAdapter.prototype;
  GPUAdapter.prototype.requestDevice = function (d = {}) {
    return requestDevice.call(this, { ...d, requiredLimits: { ...d.requiredLimits, maxTextureDimension2D: this.limits.maxTextureDimension2D } });
  };
  // 記下每張貼圖實際搭配的 sampler 設定（GPUSampler 本身查不到各向異性）：three 的 WGSL 中 sampler 綁在貼圖的前一個編號
  const { createSampler, createBindGroup } = GPUDevice.prototype, { createView } = GPUTexture.prototype;
  const samplers = new WeakMap(), views = new WeakMap(), samplersOf = new WeakMap();
  GPUTexture.prototype.createView = function (d) {
    const v = createView.call(this, d);
    if (d?.mipLevelCount !== 1 || this.mipLevelCount === 1) views.set(v, this);   // 單層的檢視是產生 mip 用的，不是材質取樣
    return v;
  };
  GPUDevice.prototype.createBindGroup = function (d) {
    const entries = [...d.entries];
    for (const e of entries) {
      const tex = views.get(e.resource), desc = tex && samplers.get(entries.find((o) => o.binding === e.binding - 1)?.resource);
      if (desc) samplersOf.set(tex, [...(samplersOf.get(tex) ?? []), desc]);
    }
    return createBindGroup.call(this, d);
  };
  GPUDevice.prototype.createSampler = function (d) { const s = createSampler.call(this, d); samplers.set(s, { ...d }); return s; };
  const debug = () => window.trisolaris.debug;
  let ctx = null;
  const flip = (px, w, h) => {
    const n = px.length / h, out = new px.constructor(px.length);
    for (let y = 0; y < h; y++) out.set(px.subarray((h - 1 - y) * n, (h - y) * n), y * n);
    return out;
  };
  window.__hc = {
    samplersOf: (tex) => samplersOf.get(tex) ?? [],
    get width() { return debug().renderer.domElement.width; },
    get height() { return debug().renderer.domElement.height; },
    // 推進 frameId：同一個 task 內連續算圖時，場景 pass 與陰影每個 frameId 只畫一次
    draw() { const d = debug(); d.renderer.updateFrame(0); d.composer.render(); },
    read(x, y, w, h, out = new Uint8Array(w * h * 4)) {
      const cv = debug().renderer.domElement;
      if (!ctx || ctx.canvas.width !== w || ctx.canvas.height !== h) ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(cv, x, cv.height - y - h, w, h, 0, 0, w, h);
      out.set(flip(ctx.getImageData(0, 0, w, h).data, w, h));
      return out;
    },
    // WebGPU 畫布的內容只在算圖的那個 task 內讀得到：先留一份整幅畫面，供之後的 evaluate 使用（last）
    keep() { this.last = this.read(0, 0, this.width, this.height); },
    target(w, h, opt = {}) { const T = debug().THREE; return new T.RenderTarget(w, h, { type: T.FloatType, ...opt }); },
    async readTarget(rt, x, y, w, h) {
      return flip(await debug().renderer.readRenderTargetPixelsAsync(rt, x, rt.height - y - h, w, h), w, h);
    },
    async quad(node, w, h) {
      const { THREE: T, renderer } = debug(), mat = new T.NodeMaterial(), rt = this.target(w, h, { depthBuffer: false });
      mat.fragmentNode = node; mat.depthTest = mat.depthWrite = false;
      const prev = renderer.getRenderTarget();
      renderer.setRenderTarget(rt);
      new T.QuadMesh(mat).render(renderer);
      renderer.setRenderTarget(prev);
      const px = await this.readTarget(rt, 0, 0, w, h);
      rt.dispose(); mat.dispose();
      return px;
    },
  };
}
