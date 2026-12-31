// 把手寫 WGSL 接進 three 節點系統的小工具（人列計算機各材質共用）。
// 著色器本體是成段的 WGSL，純量與向量 uniform 以 render.uX 引用、uniform 陣列以 uX.value[i]、貼圖直接以名稱引用；
// 節點系統只會宣告被建置過的節點，所以每一段要把用到的節點列在 includes（見 Bind）。
import * as THREE from 'three/webgpu';
import { uniform, uniformArray, texture, cubeTexture, wgsl, wgslFn, renderGroup, vec2, vec3 } from 'three/tsl';

// 具名 uniform。render 群組：每次 render 更新、所有材質共用一份（預設的 object 群組只在物件自己有變動時更新）
export const named = (name, value, type) => uniform(value, type).setName(name).setGroup(renderGroup);
export const namedArray = (name, values, type) => uniformArray(values, type).setName(name).setGroup(renderGroup);
export const namedTex = (name, tex) => texture(tex, vec2(0)).setName(name);
export const namedCube = (name, tex = undefined) => cubeTexture(tex, vec3(0, 1, 0)).setName(name);

// 讓 node 在目前的 shader stage 被宣告，但不產生任何取值的程式碼
class Bind extends THREE.Node {
  static get type() { return 'HcBind'; }
  constructor(target) { super('void'); this.target = target; }
  isCacheable() { return false; }
  generate(builder) { this.target.build(builder, this.target.isTextureNode ? 'property' : undefined); return ''; }
}
const include = (n) => (n.isCodeNode || n.functionNode ? n : new Bind(n));
// 一段 WGSL（函式、常數、private 變數）與它用到的節點、其他段
export const chunk = (src, includes = []) => wgsl(src, includes.map(include));
// 進入點：一個 WGSL 函式，回傳值與寫入的 private 變數供 priv() 讀取
export const entry = (src, includes = []) => wgslFn(src, includes.map(include));

// 讀取 call 執行後的 module 層 private 變數（一次呼叫輸出多個值；call 須是 .toVar() 過的節點，只會執行一次）
class Priv extends THREE.Node {
  static get type() { return 'HcPriv'; }
  constructor(call, name, type) { super(type); this.call = call; this.variable = name; }
  customCacheKey() { return this.id; }
  generate(builder) { this.call.build(builder); return this.variable; }
}
export const priv = (call, name, type) => THREE.TSL.nodeObject(new Priv(call, name, type));
