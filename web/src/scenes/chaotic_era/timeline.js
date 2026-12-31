// 地表畫面的天空狀態（LiveSky.fill 寫入、地表與天空讀取）與二進位素材的讀取。
import * as THREE from 'three';

// 二進位素材（不進 git、手動複製）：缺檔時 fetch 不會丟錯，長度不對時 WebGL 只給警告並畫出壞貼圖，所以在這裡擋下
export async function loadBin(url, bytes) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`載入失敗（HTTP ${r.status}）：${url}`);
  const buf = await r.arrayBuffer();
  if (buf.byteLength !== bytes) throw new Error(`${url} 大小不符：${buf.byteLength} ≠ ${bytes} 位元組，請重新匯出或複製`);
  return buf;
}

// dist：與太陽的真實距離；dark：暗夜程度（夜間額外曝光與補光）
export const newState = () => ({
  sunDir: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
  ang: [0, 0, 0], dist: [0, 0, 0], flux: [0, 0, 0], energy: [0, 0, 0],
  t: 0, temp: 0, ev: 0, night: 0, dark: 0,
});
