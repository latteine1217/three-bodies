// 自由視角：第一人稱行走（滑鼠轉頭、WASD、Shift 奔跑、Space 跳躍）。
// 貼地：自腳上方 1.2 m 往下射線，取第一個表面（可走上金字塔的斜坡，不會被橫樑「接住」）。
// 碰撞：沿移動方向在膝部高度射線，或前方地面高出 0.7 m 以上（牆、巨石、階梯台面）即擋下。
import * as THREE from 'three';
import { PointerLockControls } from 'three/examples/jsm/controls/PointerLockControls.js';

const EYE = 1.7, WALK = 4, RUN = 14, JUMP = 5.5, GRAVITY = 12, STEP = 0.7;
// 每幀的水平移動切成 ≤ SUBSTEP 的子步，每步各自檢查擋路與貼地：擋路射線前瞻「步長 + 0.4 m」，奔跑（14 m/s、dt 0.05 s
// 一步 0.7 m）時會碰到第三階的踢面而停在台階前（人列計算機城樓南面大階梯，review hc-polish 第 2 項）
const SUBSTEP = 0.3;
const DOWN = new THREE.Vector3(0, -1, 0);

export class Player {
  // extraBlocked(from, dir, dist)：場景自訂的阻擋判斷（例如以格子計算、沒有網格可射線的士兵方陣）
  constructor(camera, dom, groundMeshes, obstacleMeshes, extraBlocked = null) {
    this.camera = camera;
    this.controls = new PointerLockControls(camera, dom);
    this.ground = groundMeshes;
    this.obstacles = obstacleMeshes;
    this.extraBlocked = extraBlocked;
    this.ray = new THREE.Raycaster();
    this.ray.firstHitOnly = true;
    this.keys = new Set();
    this.jumpQueued = false;
    this.vy = 0;
    this.feet = new THREE.Vector3();
    this.onGround = true;
    this.enabled = false;
    // 跳躍在 keydown 時記下、下一次 update 消耗：只看按住狀態的話，按下與放開落在同兩幀之間（低幀率）會漏掉
    addEventListener('keydown', (e) => { if (!this.enabled) return; this.keys.add(e.code); if (e.code === 'Space') this.jumpQueued = true; });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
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
    this.vy = 0;
    this.sync();
  }

  disable() {
    this.enabled = false;
    this.keys.clear();
    this.controls.unlock();
  }

  sync() {
    this.camera.position.set(this.feet.x, this.feet.y + EYE, this.feet.z);
  }

  blocked(from, dir, dist) {
    if (this.extraBlocked?.(from, dir, dist)) return true;
    this.ray.set(new THREE.Vector3(from.x, from.y + 0.5, from.z), dir);
    this.ray.far = dist + 0.4;
    return this.ray.intersectObjects(this.obstacles, false).length > 0;
  }

  update(dt) {
    if (!this.enabled) return;
    dt = Math.min(dt, 0.1);   // 防止切頁回來時一次跳太遠；低幀率下仍維持正確速度
    const k = this.keys;
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    fwd.y = 0;
    fwd.normalize();
    const right = new THREE.Vector3().crossVectors(fwd, this.camera.up).normalize();
    const move = new THREE.Vector3();
    if (k.has('KeyW')) move.add(fwd);
    if (k.has('KeyS')) move.sub(fwd);
    if (k.has('KeyD')) move.add(right);
    if (k.has('KeyA')) move.sub(right);
    if (move.lengthSq() > 0) {
      const total = (k.has('ShiftLeft') || k.has('ShiftRight') ? RUN : WALK) * dt;
      const n = Math.ceil(total / SUBSTEP), dist = total / n;
      move.normalize();
      for (let i = 0; i < n; i++) {
        // 先整體移動，不行再沿兩軸分別嘗試（貼牆滑動）
        for (const d of [move, new THREE.Vector3(move.x, 0, 0), new THREE.Vector3(0, 0, move.z)]) {
          if (d.lengthSq() < 1e-6) continue;
          const dn = d.clone().normalize();
          const nx = this.feet.x + dn.x * dist, nz = this.feet.z + dn.z * dist;
          const g = this.groundAt(nx, this.feet.y, nz);
          if (this.blocked(this.feet, dn, dist) || g === null || g > this.feet.y + STEP) continue;
          this.feet.x = nx;
          this.feet.z = nz;
          // 站在地上時跨上台階：下一子步的擋路射線要從新的腳高出發（下階交給下方的重力）
          if (this.onGround && g > this.feet.y) this.feet.y = g;
          break;
        }
      }
    }
    if (this.jumpQueued && this.onGround) {
      this.vy = JUMP;
      this.onGround = false;
    }
    this.jumpQueued = false;
    const g = this.groundAt(this.feet.x, this.feet.y, this.feet.z);
    this.vy -= GRAVITY * dt;
    this.feet.y += this.vy * dt;
    if (g !== null && this.feet.y <= g) {
      this.feet.y = g;
      this.vy = 0;
      this.onGround = true;
    }
    this.sync();
  }
}
