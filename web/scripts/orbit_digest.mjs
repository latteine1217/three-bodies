// orbit_paths.json 的初始條件指紋，由產生腳本與測試共用。
import { createHash } from 'node:crypto';

// 初始條件的指紋：起點只看得出位置有沒有改，質量、速度與週期的改動要靠它
export const orbitDigest = ({ m, x, v, T }) => createHash('sha256').update(JSON.stringify([m, x, v, T])).digest('hex').slice(0, 12);
