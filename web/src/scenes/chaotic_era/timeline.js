// 逐幀時間軸（blender/export_web.py 匯出）：太陽、溫度、曝光、運鏡。frame 為 1 起算的浮點數。
import * as THREE from 'three';

// 二進位素材（不進 git、手動複製）：缺檔時 fetch 不會丟錯，長度不對時 WebGL 只給警告並畫出壞貼圖，所以在這裡擋下
export async function loadBin(url, bytes) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`載入失敗（HTTP ${r.status}）：${url}`);
  const buf = await r.arrayBuffer();
  if (buf.byteLength !== bytes) throw new Error(`${url} 大小不符：${buf.byteLength} ≠ ${bytes} 位元組，請重新匯出或複製`);
  return buf;
}

// 暗夜程度（額外曝光、補光、降飽和）：night 乘上「剩餘太陽照度」的權重。只看 night 會把太陽還在地平線的黃昏（f1426：
// 照度 0.22）也拉亮；改看自動曝光是否到上限則會在日落後曝光爬升的 ~20 幀內近乎全黑。
// 太陽都已沒入地平線時 night 可能還不到 1（暮光），短夜（f165~170）會整段全黑：仰角 0°~-3° 之間補上
function darkness(f, sunGain) {
  const top = THREE.MathUtils.radToDeg(Math.asin(Math.max(...f.sun.map((d) => d[1]))));
  const lit = (f.energy[0] + f.energy[1] + f.energy[2]) / sunGain;
  return Math.max(f.night, 1 - THREE.MathUtils.smoothstep(top, -3, 0)) * THREE.MathUtils.clamp(1 - lit / DARK_LIT, 0, 1);
}
const DARK_LIT = 0.075;   // 恆紀元照度 = 1
const ADAPT = 4;   // 前後各 4 幀平均（0.3 s 的曝光適應）：太陽每幀升落 3~6°，不平滑時單幀跳 2 EV；再寬會讓 6 幀的短夜全黑

export class Timeline {
  static async load(url) {
    const t = new Timeline();
    const data = await fetch(url).then((r) => r.json());
    if (!data.meta?.spin || data.meta.stable_end == null || data.frames?.[0]?.t == null || !data.meta.terrain_maps?.half || !data.meta.shots)
      throw new Error('timeline.json 是舊版（缺 spin、stable_end、t、terrain_maps 或 shots）：請重跑 sim/sky.py 與 export_web.py');
    t.meta = data.meta;
    t.frames = data.frames;
    t.F = data.frames.length;
    const dark = t.frames.map((f) => darkness(f, t.meta.sun_light_gain));
    t.dark = dark.map((_, i) => { const w = dark.slice(Math.max(0, i - ADAPT), i + ADAPT + 1); return w.reduce((x, y) => x + y) / w.length; });
    return t;
  }

  // 第 frame 幀所屬鏡頭的 [起, 訖] 幀（含兩端）；f1 與下一鏡之間的小數幀屬於前一鏡
  shotAt(frame) {
    return this.meta.shots.findLast(([a]) => a <= frame) ?? this.meta.shots[0];
  }

  // 鏡頭內做插值；每個鏡頭最後一幀之後直接切到下一鏡（與 Blender 版的 CONSTANT 插值一致）
  state(frame, out = newState()) {
    const f = THREE.MathUtils.clamp(frame, 1, this.F);
    const i0 = Math.floor(f) - 1;
    const lastOfShot = i0 + 1 === this.shotAt(f)[1];
    const i1 = Math.min(i0 + 1, this.F - 1);
    const a = this.frames[i0], b = this.frames[i1];
    const w = f - (i0 + 1);
    const lerp = (x, y) => x + (y - x) * w;
    for (let k = 0; k < 3; k++) {
      out.sunDir[k].set(...a.sun[k]).lerp(_v.set(...b.sun[k]), w).normalize();
      out.ang[k] = lerp(a.ang[k], b.ang[k]);
      out.flux[k] = lerp(a.flux[k], b.flux[k]);
      out.energy[k] = lerp(a.energy[k], b.energy[k]);
    }
    out.t = lerp(a.t, b.t);
    out.temp = lerp(a.temp, b.temp);
    out.ev = lerp(a.ev, b.ev);
    out.night = lerp(a.night, b.night);
    out.dark = lerp(this.dark[i0], this.dark[i1]);
    const cb = lastOfShot ? a : b;
    const wc = lastOfShot ? 0 : w;
    out.camPos.set(a.cam[0], a.cam[1], a.cam[2]).lerp(_v.set(cb.cam[0], cb.cam[1], cb.cam[2]), wc);
    out.camQuat.set(a.cam[3], a.cam[4], a.cam[5], a.cam[6]).slerp(_q.set(cb.cam[3], cb.cam[4], cb.cam[5], cb.cam[6]), wc);
    out.lens = a.cam[7] + (cb.cam[7] - a.cam[7]) * wc;
    out.frame = f;
    return out;
  }
}

// 介面上的紀元名稱。太陽中心與視半徑都在地平線下時看不見，不算巨日
const BIG = THREE.MathUtils.degToRad(5);
const FLYING = Math.asin(0.02 / 1.0);   // 飛星：距離 > 1 模擬單位（sky.py 的 R_SUN、simulate.py 的 R_FAR）
export function era(s, stableEnd) {
  if (s.t < stableEnd) return '恆紀元';
  if (s.ang.some((a, i) => a > BIG && Math.asin(s.sunDir[i].y) + a > 0)) return '亂紀元・巨日';
  if (s.temp < -1.0) return s.ang.every((a) => a < FLYING) ? '亂紀元・飛星，嚴寒' : '亂紀元・嚴寒';
  if (s.temp > 0.35) return '亂紀元・酷熱';
  return '亂紀元';
}

// 介面文字；s 為暫存狀態。模擬時間取自資料（幀與時間不成線性）
export function hudText(tl, frame, s) {
  tl.state(frame, s);
  return { era: era(s, tl.meta.stable_end), clock: `${(frame / tl.meta.fps).toFixed(1)} s ・ 模擬時間 t = ${s.t.toFixed(2)}` };
}

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();

export function newState() {
  return {
    sunDir: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
    ang: [0, 0, 0], flux: [0, 0, 0], energy: [0, 0, 0],
    t: 0, temp: 0, ev: 0, night: 0, dark: 0, camPos: new THREE.Vector3(), camQuat: new THREE.Quaternion(), lens: 14, frame: 1,
  };
}
