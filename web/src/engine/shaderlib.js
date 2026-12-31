// 各場景共用的照片貼圖快取。
import * as THREE from 'three';

const loader = new THREE.TextureLoader();
const texCache = new Map();   // `${id}/${kind}` → { t, done, failed }；done：下載完成（或失敗）的 promise
// Poly Haven 2k 貼圖（public/common/textures/<id>/<id>_<kind>_2k.jpg；kind = diff / rough / nor_gl）
export function tex(id, kind, maxAniso) {
  const key = `${id}/${kind}`;
  if (!texCache.has(key)) {
    const url = `common/textures/${id}/${id}_${kind}_2k.jpg`;
    const entry = { failed: false };
    entry.done = new Promise((res, rej) => {
      entry.t = loader.load(url, res, undefined, () => { entry.failed = true; rej(new Error(`貼圖載入失敗：${url}`)); });
    });
    const { t } = entry;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = kind === 'diff' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = maxAniso;
    texCache.set(key, entry);
  }
  return texCache.get(key).t;
}
// 等圖片下載完成。注意不可等 onUpdate：那是上傳到 GPU 時才觸發，第一次算圖前永遠不會發生（曾因此每次載入都卡滿 20 s 逾時）
export function texturesLoaded() {
  return Promise.all([...texCache.values()].map((e) => e.done));
}
// 重試前呼叫：忘掉下載失敗的貼圖，下次 tex() 才會重新下載。不在失敗當下移除，否則同一次載入的 texturesLoaded() 會漏報
export function dropFailedTextures() {
  for (const [key, e] of texCache) if (e.failed) texCache.delete(key);
}
