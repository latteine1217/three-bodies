// 引擎核心：網址參數、renderer、場景與相機。各場景共用同一套色調映射與陰影設定。
// 網址參數：?scene=<id>（場景）  ?record&w=1920&h=1080（錄影模式：不跑動畫迴圈，由
//          window.trisolaris.renderFrame 逐幀驅動）  ?frame=915（起始幀）
import * as THREE from 'three';
import { computeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export const screenPixelRatio = () => Math.min(devicePixelRatio, 1.5);

export function createEngine() {
  const params = new URLSearchParams(location.search);
  const record = params.has('record');
  const W = record ? +(params.get('w') || 1920) : innerWidth;
  const H = record ? +(params.get('h') || 1080) : innerHeight;

  const canvas = document.querySelector('#view');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: record,
    powerPreference: 'high-performance' });
  renderer.setPixelRatio(record ? 1 : screenPixelRatio());
  renderer.setSize(W, H, !record);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, W / H, 0.1, 30000);
  const status = document.querySelector('#loading');
  const say = (s) => { if (status) status.textContent = s; };
  return { params, record, W, H, canvas, renderer, scene, camera, say,
    startFrame: +(params.get('frame') || 1) };
}
