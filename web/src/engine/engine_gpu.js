// 原生 WebGPU 引擎核心（Three.js WebGPURenderer）：與 WebGL 版（engine.js）隔離，供已遷移場景使用。
// 強制要求原生 WebGPU（renderer.backend.isWebGPUBackend === true），禁止隱式退回 WebGL。
import * as THREE from 'three/webgpu';
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

function failWebGPU(reason) {
  const err = new Error(`需要原生 WebGPU 支援：${reason}`);
  err.code = 'WEBGPU_UNAVAILABLE';
  throw err;
}

export async function createWebGPUEngine() {
  const params = new URLSearchParams(location.search);
  const record = params.has('record');
  const W = record ? +(params.get('w') || 1920) : innerWidth;
  const H = record ? +(params.get('h') || 1080) : innerHeight;

  const status = document.querySelector('#loading');
  let deviceLost = false;
  // 裝置中斷後保留中斷訊息，不讓還在進行的載入進度蓋掉
  const say = (s) => { if (status && !deviceLost) status.textContent = s; };

  if (typeof navigator === 'undefined' || !navigator.gpu) {
    failWebGPU(isSecureContext ? '此瀏覽器未提供 navigator.gpu（WebGPU）' : '目前頁面非安全來源（請使用 https 或 localhost）');
  }

  let adapter = null;
  try {
    adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch (e) {
    failWebGPU(`無法取得 GPU adapter（${e?.message ?? e}）`);
  }
  if (!adapter) {
    failWebGPU('找不到可用的 WebGPU 硬體介面卡（requestAdapter 回傳 null）');
  }

  const canvas = document.querySelector('#view');
  // antialias: false — 主場景在 post_gpu.js 的 4× MSAA HalfFloat PassNode 內完成多重取樣
  const renderer = new THREE.WebGPURenderer({
    canvas,
    antialias: false,
    powerPreference: 'high-performance',
  });
  await renderer.init();

  if (!renderer.backend?.isWebGPUBackend) {
    renderer.dispose();
    failWebGPU('初始化後未進入原生 WebGPU 後端（禁止退回 WebGL）');
  }

  const device = renderer.backend.device;
  if (!device) {
    renderer.dispose();
    failWebGPU('無法取得 WebGPU GPUDevice');
  }

  // WebGPU validation / OOM / internal error 一律往上回報到 console.error，避免靜默錯誤
  const onUncapturedError = (ev) => {
    const msg = ev?.error?.message ?? String(ev?.error ?? 'unknown');
    console.error(`[WebGPU uncapturederror] ${msg}`);
  };
  device.addEventListener?.('uncapturederror', onUncapturedError);

  // 原本的 handler 會記錄錯誤並讓 renderer 之後的 render 直接返回，必須保留；main.js 與 shell.js 依 deviceLost 停止啟動與更新
  const onDeviceLost = renderer.onDeviceLost;
  renderer.onDeviceLost = (info) => {
    onDeviceLost.call(renderer, info);
    if (deviceLost) return;
    say(`WebGPU 裝置中斷（${info?.message || info?.reason || 'unknown'}），請重新整理頁面。`);
    deviceLost = true;
    document.body.classList.remove('ready');
  };

  renderer.setPixelRatio(record ? 1 : Math.min(devicePixelRatio, 1.5));
  renderer.setSize(W, H, !record);
  if (record) renderer.frameAutoUpdate = false;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 30000);

  // 真實 GPU 完成同步：等待目前已提交至 WebGPU queue 的所有命令執行完畢（不可用 CPU submit 時間代替）
  async function gpuSync() {
    const dev = renderer.backend?.device;
    if (!dev?.queue?.onSubmittedWorkDone) {
      throw new Error('WebGPU queue.onSubmittedWorkDone 不可用');
    }
    await dev.queue.onSubmittedWorkDone();
  }

  const backendInfo = {
    type: 'webgpu',
    isWebGPUBackend: true,
    adapterInfo: adapter.info ? {
      vendor: adapter.info.vendor ?? '',
      architecture: adapter.info.architecture ?? '',
      device: adapter.info.device ?? '',
      description: adapter.info.description ?? '',
    } : null,
  };

  return {
    params, record, W, H, canvas, renderer, scene, camera, say,
    startFrame: +(params.get('frame') || 1),
    isWebGPU: true,
    backendInfo,
    gpuSync,
    get deviceLost() { return deviceLost; },
  };
}
