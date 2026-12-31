// 各場景共用的照片貼圖快取。
import * as THREE from 'three';

const loader = new THREE.TextureLoader();
const texCache = new Map();
const texPending = [];   // 每張貼圖下載完成（或失敗）的 promise
// Poly Haven 2k 貼圖（public/common/textures/<id>/<id>_<kind>_2k.jpg；kind = diff / rough / nor_gl）
export function tex(id, kind, maxAniso) {
  const key = `${id}/${kind}`;
  if (!texCache.has(key)) {
    const url = `common/textures/${id}/${id}_${kind}_2k.jpg`;
    let t;
    texPending.push(new Promise((res, rej) => {
      t = loader.load(url, res, undefined, () => rej(new Error(`貼圖載入失敗：${url}`)));
    }));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = kind === 'diff' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = maxAniso;
    texCache.set(key, t);
  }
  return texCache.get(key);
}
// 等圖片下載完成。注意不可等 onUpdate：那是上傳到 GPU 時才觸發，第一次算圖前永遠不會發生（曾因此每次載入都卡滿 20 s 逾時）
export function texturesLoaded() {
  return Promise.all(texPending);
}
