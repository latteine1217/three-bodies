// 自由視角：第一人稱行走。滑鼠轉頭、WASD、Shift 奔跑、Space 跳躍。
// 觸控由場景呼叫 enableTouch() 啟用（目前只有三體模擬器）：左下搖桿移動、其餘畫面拖曳轉頭、右下按鈕跳躍。
// 貼地：自腳上方 1.2 m 往下射線，取第一個表面（可走上金字塔的斜坡，不會被橫樑「接住」）。
// 碰撞：沿移動方向在膝部高度射線，或前方地面高出 0.7 m 以上（牆、巨石、階梯台面）即擋下，並沿牆面滑動。
// 轉頭直接套用、不加平滑或慣性：延遲與放手後的漂移都會讓人暈。平滑只用在移動速度與眼高。
import * as THREE from 'three';
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js';

const EYE = 1.7, WALK = 4, RUN = 14, STEP = 0.7;
// 每幀的水平移動切成 ≤ SUBSTEP 的子步，每步各自檢查擋路與貼地：擋路射線前瞻「步長 + 0.4 m」，奔跑（14 m/s、dt 0.05 s
// 一步 0.7 m）時會碰到第三階的踢面而停在台階前（人列計算機城樓南面大階梯，review hc-polish 第 2 項）
const SUBSTEP = 0.3;
// 水平速度以指數趨近目標（時間常數，秒）：起步約 0.25 s 到全速、放開後更快停下；空中只能稍微修正方向
const TAU_GO = 0.1, TAU_STOP = 0.07, TAU_AIR = 0.5;
// 下降的重力較大，跳起約 1.3 m、滯空約 0.8 s，落地不飄
const JUMP = 6, G_UP = 14, G_DOWN = 20;
const JUMP_BUFFER = 0.15, COYOTE = 0.1;   // 落地前提早按、剛離開邊緣才按，仍算跳躍（秒）
// 眼高偏移的臨界阻尼彈簧：跨台階、踩上石塊與落地時，眼睛約 0.25 s 內跟上腳，不瞬間跳動
// 偏移越大彈簧越硬：固定剛性時落後量正比於爬升速度，奔跑上大階梯眼睛會降到腳上 1.05 m。
// 上限 0.35 m 是單次落差的截斷，彈簧收回後實測偏移 ≤ 0.28 m；截在 0.25 m 時碎石上奔跑的抖動 p99 多一半（4.4 → 6.6 cm／幀）
const EYE_OMEGA = 14, EYE_STIFFEN = 8, EYE_MAX = 0.35;
const LAND_DIP = 0.3;                     // 落地速度傳給眼睛的比例（一般跳躍下沉約 5 cm）
const MAX_PITCH = 85 * Math.PI / 180;     // 不到正上／正下，避免水平朝向在極點翻轉
const TOUCH_LOOK = 0.005;                 // 觸控拖曳：弧度／px（390 px 寬約 110°）；滑鼠用 PointerLockControls 的 0.002
const STICK_R = 52;                       // 搖桿半徑（px）
const SENS_KEY = 'trisolaris.lookSensitivity';
export const SENS_RANGE = [0.3, 2.5];
const DOWN = new THREE.Vector3(0, -1, 0);

// 輸入框、選單打字時不算移動鍵
const isTyping = (el) => !!el?.matches?.('input:not([type=range], [type=checkbox], [type=button]), textarea, select, [contenteditable]');

export class Player {
  // extraBlocked(from, dir, dist)：場景自訂的阻擋判斷（例如以格子計算、沒有網格可射線的士兵方陣）
  constructor(camera, dom, groundMeshes, obstacleMeshes, extraBlocked = null) {
    this.camera = camera;
    this.dom = dom;
    this.controls = new PointerLockControls(camera, dom);
    this.controls.minPolarAngle = Math.PI / 2 - MAX_PITCH;
    this.controls.maxPolarAngle = Math.PI / 2 + MAX_PITCH;
    this.ground = groundMeshes;
    this.obstacles = obstacleMeshes;
    this.extraBlocked = extraBlocked;
    this.ray = new THREE.Raycaster();
    this.ray.firstHitOnly = true;
    this.keys = new Set();
    this.stick = { x: 0, y: 0 };   // 觸控搖桿，右、前為正，長度 ≤ 1
    this.vel = new THREE.Vector3();
    this.vy = 0;
    this.jumpBuffer = 0;
    this.coyote = 0;
    this.eye = 0;                  // 眼高相對於「腳 + EYE」的偏移與其速度
    this.eyeV = 0;
    this.feet = new THREE.Vector3();
    this.onGround = true;
    this.enabled = false;
    this.pointerType = 'mouse';
    let saved = NaN;
    try { saved = parseFloat(localStorage.getItem(SENS_KEY)); } catch { /* 瀏覽器禁用儲存時用預設值 */ }
    this.setSensitivity(saved || 1, false);

    addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) { this.keys.clear(); return; }   // macOS 按住 Cmd 時收不到其他鍵的 keyup，會一直走
      if (!this.enabled || isTyping(e.target)) return;
      if (e.code === 'Space') {
        if (e.target.matches?.('button, summary, input')) return;   // 焦點在按鈕上時 Space 是按按鈕
        e.preventDefault();
        // 跳躍在 keydown 時記下：只看按住狀態的話，按下與放開落在同兩幀之間（低幀率）會漏掉
        if (!e.repeat) this.jump();
      }
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('focusin', (e) => { if (isTyping(e.target)) this.keys.clear(); });
    addEventListener('blur', () => this.halt());   // 切到別的視窗時收不到 keyup
    this.controls.addEventListener('lock', () => document.activeElement?.blur());
    dom.addEventListener('pointerdown', (e) => { this.pointerType = e.pointerType; });
  }

  get sensitivity() { return this.controls.pointerSpeed; }

  setSensitivity(v, save = true) {
    this.controls.pointerSpeed = THREE.MathUtils.clamp(v, ...SENS_RANGE);
    if (save) try { localStorage.setItem(SENS_KEY, String(this.sensitivity)); } catch { /* 同上：只在本次有效 */ }
  }

  // 剛按 Esc 後約 1 秒內瀏覽器會拒絕再次鎖定，此時再點一次即可；觸控不需要鎖定
  lock() {
    if (this.pointerType === 'touch') return;
    this.dom.requestPointerLock?.()?.catch?.(() => {});
  }

  jump() { this.jumpBuffer = JUMP_BUFFER; }

  look(dx, dy) {
    const e = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ');
    e.y -= dx;
    e.x = THREE.MathUtils.clamp(e.x - dy, -MAX_PITCH, MAX_PITCH);
    this.camera.quaternion.setFromEuler(e);
  }

  // 放開所有輸入並停住（切視角、視窗失焦）；位置與朝向不變
  halt() {
    this.keys.clear();
    this.vel.set(0, 0, 0);
    this.jumpBuffer = 0;
    this.releaseTouch?.();
  }

  // 觸控：手指落在左下區＝搖桿（以落點為中心），其餘＝轉頭；兩指各自獨立，可以邊走邊看
  enableTouch() {
    const { dom } = this;
    let pad = null, base, knob, move = null, look = null;
    const build = () => {
      if (pad) return;
      document.body.classList.add('touch');
      const css = document.createElement('style');
      css.textContent = `#touch-pad { display: none; }
        body.free:not(.space) #touch-pad { display: block; }
        #touch-pad > * { position: fixed; bottom: var(--pad-bottom, 84px); border-radius: 50%; box-sizing: border-box; border: 1px solid #fff6; background: #0005;
          -webkit-user-select: none; user-select: none; touch-action: none; }
        #touch-stick { left: 28px; width: ${2 * STICK_R}px; height: ${2 * STICK_R}px; pointer-events: none; opacity: 0.6; }
        #touch-stick.on { opacity: 1; }
        #touch-stick i { position: absolute; left: 50%; top: 50%; width: 44px; height: 44px; margin: -22px; border-radius: 50%; background: #fff9; }
        #touch-jump { right: var(--pad-right, 28px); width: 68px; height: 68px; color: #fff; font: inherit; }
        #touch-jump:active { background: #fff5; }`;
      document.head.append(css);
      pad = document.createElement('div');
      pad.id = 'touch-pad';
      pad.innerHTML = '<div id="touch-stick"><i></i></div><button type="button" id="touch-jump">跳</button>';
      document.body.append(pad);
      base = pad.firstChild;
      knob = base.firstChild;
      pad.lastChild.addEventListener('pointerdown', (e) => { e.preventDefault(); if (this.enabled) this.jump(); });
    };
    const setStick = (x, y) => {
      this.stick.x = x; this.stick.y = -y;
      knob.style.transform = `translate(${x * STICK_R}px, ${y * STICK_R}px)`;
    };
    const endMove = () => {
      move = null;
      setStick(0, 0);
      base.classList.remove('on');
      base.style.cssText = '';
    };
    this.releaseTouch = () => { look = null; if (move) endMove(); };
    dom.style.touchAction = 'none';
    if (matchMedia('(pointer: coarse)').matches) build();
    dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      build();
      if (!this.enabled) return;
      document.activeElement?.blur();   // 收起螢幕鍵盤
      // 場景以 visibility 隱藏搖桿時（面板蓋住、矮螢幕放不下），左下區也用來轉頭，不留看不見的搖桿
      const stickShown = getComputedStyle(base).visibility === 'visible';
      if (stickShown && !move && e.clientX < innerWidth * 0.45 && e.clientY > innerHeight * 0.45) {
        move = { id: e.pointerId, x: e.clientX, y: e.clientY };
        base.classList.add('on');
        base.style.cssText = `left: ${e.clientX - STICK_R}px; top: ${e.clientY - STICK_R}px; bottom: auto;`;
      } else if (!look) look = { id: e.pointerId, x: e.clientX, y: e.clientY };
      else return;
      dom.setPointerCapture(e.pointerId);   // 手指滑過面板或按鈕時不中斷
    });
    dom.addEventListener('pointermove', (e) => {
      if (e.pointerId === move?.id) {
        const x = (e.clientX - move.x) / STICK_R, y = (e.clientY - move.y) / STICK_R, k = 1 / Math.max(Math.hypot(x, y), 1);
        setStick(x * k, y * k);
      } else if (e.pointerId === look?.id) {
        const k = TOUCH_LOOK * this.sensitivity;
        this.look((e.clientX - look.x) * k, (e.clientY - look.y) * k);
        look.x = e.clientX; look.y = e.clientY;
      }
    });
    for (const t of ['pointerup', 'pointercancel']) dom.addEventListener(t, (e) => {
      if (e.pointerId === move?.id) endMove();
      else if (e.pointerId === look?.id) look = null;
    });
  }

  groundAt(x, y, z) {
    this.ray.set(new THREE.Vector3(x, y + 1.2, z), DOWN);
    this.ray.far = 400;
    const hit = this.ray.intersectObjects(this.ground, false)[0];
    return hit ? hit.point.y : null;
  }

  // 從目前電影鏡頭的位置與朝向接手
  enable(fromCamera) {
    this.enabled = true;
    const p = fromCamera.position;
    const g = this.groundAt(p.x, p.y + 50, p.z);
    this.feet.set(p.x, g ?? p.y - EYE, p.z);
    const e = new THREE.Euler().setFromQuaternion(fromCamera.quaternion, 'YXZ');
    this.camera.quaternion.setFromEuler(new THREE.Euler(e.x, e.y, 0, 'YXZ'));
    this.halt();
    this.vy = this.eye = this.eyeV = this.coyote = 0;
    this.onGround = true;
    this.sync();
  }

  disable() {
    this.enabled = false;
    this.halt();
    this.controls.unlock();
  }

  sync() {
    this.camera.position.set(this.feet.x, this.feet.y + EYE + this.eye, this.feet.z);
  }

  // 腳瞬間換高度，眼睛留在原處再由彈簧跟上
  setFeetY(y) {
    this.eye = THREE.MathUtils.clamp(this.eye + this.feet.y - y, -EYE_MAX, EYE_MAX);
    this.feet.y = y;
  }

  // 前方的阻擋：null，或 { normal }（牆面的水平法線；extraBlocked 沒有法線）
  obstacle(from, dir, dist) {
    if (this.extraBlocked?.(from, dir, dist)) return { normal: null };
    this.ray.set(new THREE.Vector3(from.x, from.y + 0.5, from.z), dir);
    this.ray.far = dist + 0.4;
    const hit = this.ray.intersectObjects(this.obstacles, false)[0];
    if (!hit) return null;
    const m = hit.object.matrixWorld.clone();
    if (hit.instanceId !== undefined) {
      const inst = new THREE.Matrix4();
      hit.object.getMatrixAt(hit.instanceId, inst);
      m.multiply(inst);
    }
    const normal = hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(m)).setY(0);
    return { normal: normal.lengthSq() > 1e-4 ? normal.normalize() : null };
  }

  // 試著水平移動 d（≤ SUBSTEP）；成功回傳 null，擋下時回傳 { normal }
  tryMove(d) {
    const dist = d.length();
    if (dist < 1e-5) return { normal: null };
    const hit = this.obstacle(this.feet, d.clone().divideScalar(dist), dist);
    if (hit) return hit;
    const nx = this.feet.x + d.x, nz = this.feet.z + d.z, g = this.groundAt(nx, this.feet.y, nz);
    if (g === null || g > this.feet.y + STEP) return { normal: null };
    this.feet.x = nx;
    this.feet.z = nz;
    // 站在地上時貼著地面上下：下一子步的擋路射線要從新的腳高出發；落差超過一階才算踩空
    if (this.onGround && this.feet.y - g <= STEP) this.setFeetY(g);
    return null;
  }

  // 目標水平速度（世界座標）
  wishVelocity() {
    const k = this.keys, { stick } = this;
    let f = k.has('KeyW') - k.has('KeyS'), r = k.has('KeyD') - k.has('KeyA'), speed;
    if (f || r) speed = k.has('ShiftLeft') || k.has('ShiftRight') ? RUN : WALK;
    else {
      // 搖桿：前 70% 行程為步行，推到底漸增到奔跑（不必另設奔跑鍵）
      f = stick.y; r = stick.x;
      const m = Math.hypot(f, r);
      if (m < 0.08) return new THREE.Vector3();
      speed = m < 0.7 ? WALK * m / 0.7 : THREE.MathUtils.lerp(WALK, RUN, (m - 0.7) / 0.3);
    }
    const yaw = new THREE.Euler().setFromQuaternion(this.camera.quaternion, 'YXZ').y;
    return new THREE.Vector3(r, 0, -f).normalize().multiplyScalar(speed).applyAxisAngle(this.camera.up, yaw);
  }

  update(dt) {
    if (!this.enabled || !(dt > 0)) return;
    dt = Math.min(dt, 0.1);   // 防止切頁回來時一次跳太遠；低幀率下仍維持正確速度

    // 水平：指數趨近的解析積分，位移與幀率無關
    const want = this.wishVelocity(), v = this.vel;
    const tau = !this.onGround ? TAU_AIR : want.lengthSq() > 0 ? TAU_GO : TAU_STOP;
    const decay = 1 - Math.exp(-dt / tau);
    const total = want.clone().multiplyScalar(dt).addScaledVector(v.clone().sub(want), tau * decay);
    v.addScaledVector(want.clone().sub(v), decay);
    if (want.lengthSq() === 0 && v.length() < 0.02) v.set(0, 0, 0);
    if (total.lengthSq() > 1e-10) {
      const n = Math.ceil(total.length() / SUBSTEP), d = total.clone().divideScalar(n);
      const x0 = this.feet.x, z0 = this.feet.z;
      let hitWall = false;
      for (let i = 0; i < n; i++) {
        const hit = this.tryMove(d);
        if (!hit) continue;
        hitWall ||= !!hit.normal;
        // 沿牆面切線滑動；沒有法線（士兵、過高的台面）或切線也擋住時，沿兩軸以原速繞開（只取分量會在士兵方陣中慢一半以上）
        const L = d.length(), axis = (c) => (Math.abs(c) < 1e-3 * L ? 0 : Math.sign(c) * L);
        const slides = [new THREE.Vector3(axis(d.x), 0, 0), new THREE.Vector3(0, 0, axis(d.z))];
        if (hit.normal) slides.unshift(d.clone().addScaledVector(hit.normal, -d.dot(hit.normal)));
        for (const s of slides) if (!this.tryMove(s)) break;
      }
      // 撞牆後不保留衝向牆的速度。只限有法線的牆面：士兵是每幀繞開的小障礙，改寫速度會反覆重新加速，方陣中奔跑慢 27%
      if (hitWall) v.set((this.feet.x - x0) / dt, 0, (this.feet.z - z0) / dt);
    }

    // 垂直
    const g = this.groundAt(this.feet.x, this.feet.y, this.feet.z);
    if (this.onGround) {
      if (g !== null && this.feet.y - g <= STEP) this.setFeetY(g);
      else { this.onGround = false; this.vy = 0; this.coyote = COYOTE; }
    }
    if (this.jumpBuffer > 0 && (this.onGround || this.coyote > 0)) {
      this.vy = JUMP;
      this.onGround = false;
      this.jumpBuffer = this.coyote = 0;
    }
    this.jumpBuffer -= dt;
    this.coyote -= dt;
    if (!this.onGround) {
      const a = this.vy > 0 ? G_UP : G_DOWN;
      const y0 = this.feet.y;
      this.feet.y += this.vy * dt - a * dt * dt / 2;
      this.vy -= a * dt;
      if (g !== null && this.feet.y <= g) {
        this.feet.y = Math.min(y0, g);   // 由上方落下的穿入量不算眼高落差（否則下沉幅度隨幀率變）；從低處被抬上來的才算
        this.setFeetY(g);
        if (this.vy <= 0) {
          this.eyeV += Math.max(this.vy, -12) * LAND_DIP;
          this.vy = 0;
          this.onGround = true;
        }
      }
    }

    // 眼高彈簧（這一幀剛性固定，臨界阻尼的解析解）
    const w = EYE_OMEGA * (1 + EYE_STIFFEN * Math.abs(this.eye)), c = this.eyeV + w * this.eye, e = Math.exp(-w * dt);
    this.eyeV = (this.eyeV - w * c * dt) * e;
    this.eye = (this.eye + c * dt) * e;
    if (Math.abs(this.eye) < 1e-5 && Math.abs(this.eyeV) < 1e-4) this.eye = this.eyeV = 0;
    this.sync();
  }
}
