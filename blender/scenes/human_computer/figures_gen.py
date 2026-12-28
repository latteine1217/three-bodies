"""城樓人物的生成（一次性，結果存成快取）：MPFB2 寫實人體（CC0）擺姿勢，加上秦漢服飾，存成 figures.npz。

人體：MPFB2（MakeHuman Blender 擴充）base mesh 與 game_engine 骨架（CC0，見 STATUS.md）。依角色設定體型 macro（男性、
東亞）與臉部 target（每人不同），以二節 IK 擺靜態姿勢後套用骨架變形。服飾：上衣由人體軀幹與手臂往外偏移後平滑
（去掉肌肉起伏），下裳、寬袖（袂）以 Blender 布料模擬垂掛出褶皺；冠冕、甲、兵器等配件以程式建模。
輸出：assets/models/hc_figures/figures.npz（每個角色、每種材質一組頂點、面、頂點色），tower.py 的 build_figures 讀入。

用法（需要安裝 MPFB2 的 Blender 使用者目錄，不可 --factory-startup）：
  BLENDER_USER_RESOURCES=assets/models/mpfb2/blender_user blender --background \
      --python blender/scenes/human_computer/figures_gen.py -- [--preview DIR] [--only emperor,official0]
座標：本檔的人物面向 +Y（同 tower.py），腳底在 z = 0；MPFB 的人面向 -Y，建好後轉 180°。
"""

import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # blender/
sys.path.insert(0, str(Path(__file__).resolve().parent))
from common.paths import ROOT  # noqa: E402

OUT = ROOT / "assets" / "models" / "hc_figures"


def _mpfb():
    """MPFB2 以使用者擴充安裝（BLENDER_USER_RESOURCES），模組名為 bl_ext.user_default.mpfb。"""
    try:
        from bl_ext.user_default.mpfb.services.humanservice import HumanService
        from bl_ext.user_default.mpfb.services.targetservice import TargetService
    except ImportError as e:
        raise RuntimeError("找不到 MPFB2：以 BLENDER_USER_RESOURCES=assets/models/mpfb2/blender_user 執行，且不可加 "
                           "--factory-startup（安裝方式見 STATUS.md）") from e
    return HumanService, TargetService


def F(x, y, z):
    """人物座標（面向 +Y，tower.py 慣例）→ MPFB 座標（面向 -Y）。"""
    return Vector((-x, -y, z))


# ---------------------------------------------------------------- 人體
def make_human(macro, targets=()):
    """建 MPFB 人體與 game_engine 骨架。macro：gender／age／muscle／weight／height／proportions（0~1）與 race；
    targets：[(target 名, 權重)]（臉部細節，讓每人長相不同）。回傳 (人體, 骨架)。"""
    HumanService, TargetService = _mpfb()
    m = TargetService.get_default_macro_info_dict()
    m.update({"gender": 1.0, "cupsize": 0.5, "firmness": 0.5,
              "race": {"asian": 1.0, "african": 0.0, "caucasian": 0.0}})
    m.update(macro)
    h = HumanService.create_human(macro_detail_dict=m, scale=0.1)
    for name, w in targets:
        path = TargetService.target_full_path(name)
        if path is None:
            raise RuntimeError(f"MPFB 沒有 target {name}")
        TargetService.load_target(h, path, weight=w, name=name)
    HumanService.add_builtin_rig(h, "game_engine")
    return h, h.parent


def _upd():
    bpy.context.view_layer.update()


def _set(pb, R):
    """把姿勢骨的方向設為 R（骨架空間 3×3），骨頭起點不動。"""
    M = R.to_4x4()
    M.translation = pb.matrix.translation
    pb.matrix = M
    _upd()


def aim(pb, d):
    """以最小旋轉讓骨頭的 Y 軸指向 d（骨架空間）。"""
    cur = pb.matrix.to_3x3().normalized()
    q = cur.col[1].rotation_difference(Vector(d).normalized())
    _set(pb, q.to_matrix() @ cur)


def twist(pb, axis_vec, target):
    """繞骨頭的 Y 軸轉，讓 axis_vec（骨頭局部軸 0/1/2 的索引）在垂直於 Y 的平面上最接近 target。"""
    cur = pb.matrix.to_3x3().normalized()
    y = cur.col[1]
    a = cur.col[axis_vec] - y * cur.col[axis_vec].dot(y)
    t = Vector(target) - y * Vector(target).dot(y)
    if t.length < 1e-6:
        return
    ang = a.normalized().angle(t.normalized())
    if a.cross(t).dot(y) < 0:
        ang = -ang
    _set(pb, Matrix.Rotation(ang, 3, y) @ cur)


def arm_ik(rig, side, wrist, pole, hand_dir, palm, forearm_twist=0.7):
    """二節 IK：side = "l"／"r"；wrist（手腕位置）、pole（手肘偏向）、hand_dir（手腕→指尖）、palm（掌心朝向）
    皆為人物座標。前臂分擔 forearm_twist 比例的扭轉，避免手腕的頂點擰成一束。"""
    P = rig.pose.bones
    up, lo, hd = P[f"upperarm_{side}"], P[f"lowerarm_{side}"], P[f"hand_{side}"]
    S = up.matrix.translation.copy()
    a, b = up.bone.length, lo.bone.length
    W = F(*wrist)
    u = W - S
    d = min(u.length, (a + b) * 0.999)
    u.normalize()
    cosA = (a * a + d * d - b * b) / (2 * a * d)
    p = F(*pole) - S
    p = (p - u * p.dot(u)).normalized()
    E = S + a * (cosA * u + math.sqrt(max(0.0, 1 - cosA * cosA)) * p)
    aim(up, E - S)
    aim(lo, W - E)
    # 手的目標方向：Y = 指尖方向、Z = 掌心法線（game_engine 骨架的手骨 Z 軸朝掌外）
    y = F(*hand_dir).normalized()
    z = F(*palm)
    z = (z - y * z.dot(y)).normalized()
    D = Matrix((y.cross(z), y, z)).transposed()
    # 前臂扭轉：手的目標相對於「前臂不扭轉時的手」的旋轉，取繞前臂軸的分量的一部分給前臂
    H0 = lo.matrix.to_3x3().normalized() @ (lo.bone.matrix_local.to_3x3().inverted() @ hd.bone.matrix_local.to_3x3())
    q = (D @ H0.inverted()).to_quaternion()
    ax = lo.matrix.to_3x3().normalized().col[1]
    th = 2 * math.atan2(Vector(q[1:]).dot(ax), q[0])
    _set(lo, Matrix.Rotation(forearm_twist * th, 3, ax) @ lo.matrix.to_3x3().normalized())
    _set(hd, D)


FINGERS = ("thumb", "index", "middle", "ring", "pinky")


def curl(rig, side, amount, thumb=None, spread=0.0):
    """手指彎曲：amount = 各指三節的彎曲角 [rad]（純量或每指一個 tuple），thumb 另設。"""
    P = rig.pose.bones
    for f in FINGERS:
        a = thumb if f == "thumb" and thumb is not None else amount
        a = a if isinstance(a, tuple) else (a, a, a)
        for k in range(3):
            pb = P[f"{f}_0{k + 1}_{side}"]
            pb.rotation_mode = "XYZ"
            pb.rotation_euler = (a[k], 0.0, 0.0)
    _upd()


def bone_point(rig, name, t=0.0):
    """骨頭上的一點（t = 0 起點、1 終點），人物座標。"""
    pb = rig.pose.bones[name]
    p = rig.matrix_world @ (pb.head.lerp(pb.tail, t))
    return Vector((-p.x, -p.y, p.z))


ROT = Matrix.Rotation(math.pi, 4, "Z")  # MPFB（面向 -Y）→ 人物座標（面向 +Y）


def bake(h):
    """套用姿勢，取出人體（body 群組）與眼球，轉成人物座標的 bmesh。各頂點記下所屬部位（region 層：
    0 皮膚、1 唇、2 頭皮、3 指甲、4 眼球、5 耳）。不可見的 helper（牙、舌、睫毛、緊身衣等）丟掉。"""
    for m in h.modifiers:
        if m.type == "MASK":
            m.show_viewport = False
    _upd()
    dg = bpy.context.evaluated_depsgraph_get()
    ev = h.evaluated_get(dg)
    me = ev.to_mesh()
    bm = bmesh.new()
    bm.from_mesh(me)
    ev.to_mesh_clear()
    bm.transform(ROT @ h.matrix_world)
    gid = {g.name: g.index for g in h.vertex_groups}
    dl = bm.verts.layers.deform.verify()
    reg = bm.verts.layers.int.new("region")
    keep = {gid["body"], gid["helper-l-eye"], gid["helper-r-eye"]}
    codes = [("lips", 1), ("scalp", 2), ("fingernails", 3), ("toenails", 3), ("ears", 5),
             ("helper-l-eye", 4), ("helper-r-eye", 4)]
    drop = []
    for v in bm.verts:
        w = v[dl]
        if not any(g in w for g in keep):
            drop.append(v)
            continue
        v[reg] = 0
        for name, code in codes:
            if w.get(gid[name], 0.0) > 0.5:
                v[reg] = code
    bmesh.ops.delete(bm, geom=drop, context="VERTS")
    bm.verts.index_update()  # 刪點後 index 有缺號：重新編號，之後各表（部位、顏色）都以 index 為鍵
    return bm


# ---------------------------------------------------------------- 預覽（Workbench）
def preview(objs, path, views=((0, 3.2, 1.0), (2.4, 2.2, 1.0), (0, -3.2, 1.0)), size=(640, 900), target=(0, 0, 0.95)):
    """依序以每個視角算一張 Workbench 預覽（檔名加 _0、_1…）。"""
    sc = bpy.context.scene
    sc.render.engine = "BLENDER_WORKBENCH"
    sc.display.shading.light = "STUDIO"
    sc.display.shading.color_type = "VERTEX" if any(o.data.color_attributes for o in objs if o.type == "MESH") \
        else "MATERIAL"
    sc.render.resolution_x, sc.render.resolution_y = size
    sc.render.resolution_percentage = 100
    cam = bpy.data.objects.get("PreviewCam") or bpy.data.objects.new("PreviewCam", bpy.data.cameras.new("PreviewCam"))
    if cam.name not in sc.collection.objects:
        sc.collection.objects.link(cam)
    cam.data.lens = 50
    sc.camera = cam
    hide = [o for o in sc.objects if o.type in ("MESH", "ARMATURE") and o not in objs]
    for o in hide:
        o.hide_render = True
    for k, v in enumerate(views):
        cam.location = v
        cam.rotation_euler = (Vector(target) - Vector(v)).to_track_quat("-Z", "Y").to_euler()
        sc.render.filepath = f"{path}_{k}.png"
        bpy.ops.render.render(write_still=True)
    for o in hide:
        o.hide_render = False


def mesh_obj(name, bm, smooth=True):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    for p in me.polygons:
        p.use_smooth = smooth
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    return o


# ---------------------------------------------------------------- 身體部位分類
BONE_PART = {"pelvis": "torso", "spine_01": "torso", "spine_02": "torso", "spine_03": "torso",
             "clavicle_l": "torso", "clavicle_r": "torso", "neck_01": "neck", "head": "head",
             "upperarm_l": "uarm", "upperarm_r": "uarm", "lowerarm_l": "farm", "lowerarm_r": "farm",
             "hand_l": "hand", "hand_r": "hand", "thigh_l": "thigh", "thigh_r": "thigh", "calf_l": "calf",
             "calf_r": "calf", "foot_l": "foot", "foot_r": "foot", "ball_l": "foot", "ball_r": "foot"}
for _f in FINGERS:
    for _k in (1, 2, 3):
        BONE_PART[f"{_f}_0{_k}_l"] = BONE_PART[f"{_f}_0{_k}_r"] = "hand"


class Body:
    """套用姿勢後的人體：bm（人物座標）、每個頂點的主要部位（part：torso/neck/head/uarm/farm/hand/thigh/calf/foot）
    與部位編號（region），以及骨頭的起訖點（bones，人物座標）。建好後 MPFB 物件即可刪除。"""

    def __init__(self, h, rig):
        self.bones = {b.name: (bone_point(rig, b.name, 0.0), bone_point(rig, b.name, 1.0)) for b in rig.pose.bones}
        self.bm = bake(h)
        bm = self.bm
        gname = {g.index: g.name for g in h.vertex_groups}
        dl = bm.verts.layers.deform.verify()
        self.reg = bm.verts.layers.int["region"]
        self.part = {}
        for v in bm.verts:
            best, bw = "torso", -1.0
            for g, w in v[dl].items():
                p = BONE_PART.get(gname[g])
                if p and w > bw:
                    best, bw = p, w
            self.part[v.index] = best
        bm.verts.ensure_lookup_table()
        bm.faces.ensure_lookup_table()
        # 軀幹在衣服底下：先抹平乳頭與肌肉起伏，碰撞與 push_out 才不會把它們頂到衣面上
        tv = [v for v in bm.verts if self.part[v.index] == "torso"]
        for _ in range(12):
            bmesh.ops.smooth_vert(bm, verts=tv, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
        bm.normal_update()
        self.bvh = BVHTree.FromBMesh(bm)

    def pt(self, name, t=0.0):
        a, b = self.bones[name]
        return a.lerp(b, t)

    def section(self, z, parts=("torso",), band=0.015):
        """高度 z 處軀幹的橫截面：回傳 (中心 x, 中心 y, x 半寬, y 半深)。"""
        P = [v.co for v in self.bm.verts if abs(v.co.z - z) < band and self.part[v.index] in parts]
        if len(P) < 8:
            raise RuntimeError(f"高度 {z:.2f} 的截面點太少（{len(P)}）")
        xs, ys = [p.x for p in P], [p.y for p in P]
        return (min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, (max(xs) - min(xs)) / 2, (max(ys) - min(ys)) / 2

    def push_out(self, bm, min_d):
        """把 bm 的頂點推到人體表面外至少 min_d（沿最近點的法線）。回傳被推的點數。"""
        n = 0
        for v in bm.verts:
            p, nor, _, d = self.bvh.find_nearest(v.co)
            if p is None:
                continue
            s = (v.co - p).dot(nor)
            if s < min_d:
                v.co = p + nor * min_d
                n += 1
        return n


def shell(body, keep, offset, smooth=6, min_d=0.008, fold=None, rim=False, own=False):
    """由人體表面長出貼身的衣服：取 keep(頂點) 為真的面，沿法線外推 offset（可為函數 f(co)），
    再平滑 smooth 次（去掉肌肉與骨骼的起伏），每次平滑後推回人體外 min_d。fold(co) → 額外外推（褶）。
    rim=True：開口的邊界（褲管、袖口）只沿邊界線平滑，不跟著整片平滑：後者使開口沿肢體回縮，與鞋、袖口之間
    露出空隙（review hc-polish 第 4 項，馮·諾伊曼）。
    own=True：只推離取出的那片人體表面：推離整個人體時，橫在身前的手臂會把軀幹的衣面吸過去，拉出長條破面
    （第 3 項，華蓋侍從）。
    兩者預設關閉：皇帝的上衣在寬袖下的腋窩一帶，開了反而皺出更多反面（面朝外比例 95.9% → 94.2%）。"""
    src = body.bm
    bm = bmesh.new()
    own_bm = bmesh.new()
    vmap, omap = {}, {}
    for f in src.faces:
        if not all(keep(v) for v in f.verts):
            continue
        vs, os_ = [], []
        for v in f.verts:
            if v.index not in vmap:
                off = offset(v.co) if callable(offset) else offset
                vmap[v.index] = bm.verts.new(v.co + v.normal * off)
                omap[v.index] = own_bm.verts.new(v.co)
            vs.append(vmap[v.index])
            os_.append(omap[v.index])
        bm.faces.new(vs)
        own_bm.faces.new(os_)
    bm.verts.ensure_lookup_table()
    tree = BVHTree.FromBMesh(own_bm) if own else body.bvh
    own_bm.free()
    inner = [v for v in bm.verts if not (rim and v.is_boundary)]
    # 邊界點與邊界上的兩鄰點平均（切口的鋸齒抹平）。用 Taubin 的 λ/μ 兩步（先 +0.5 再 −0.53）：
    # 單純平均會讓封閉的開口一圈圈縮小、勒進身體
    edge = [(v, [e.other_vert(v) for e in v.link_edges if e.is_boundary]) for v in bm.verts if rim and v.is_boundary]
    for _ in range(smooth):
        bmesh.ops.smooth_vert(bm, verts=inner, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
        for lam in (0.5, -0.53):
            avg = [sum((n.co for n in ns), Vector()) / len(ns) if ns else v.co.copy() for v, ns in edge]
            for (v, _), a in zip(edge, avg):
                v.co = v.co.lerp(a, lam)
        for v in bm.verts:
            p, nor, _, _ = tree.find_nearest(v.co)
            if p is not None and (v.co - p).dot(nor) < min_d:
                v.co = p + nor * min_d
    if fold is not None:
        bm.normal_update()
        for v in bm.verts:
            v.co += v.normal * fold(v.co)
    bm.normal_update()
    return bm


# ---------------------------------------------------------------- 布料模擬
def _collider(name, bm, thickness=0.008, friction=5.0):
    o = mesh_obj(name, bm.copy())
    o.modifiers.new("Collision", "COLLISION")
    o.collision.thickness_outer = thickness
    o.collision.cloth_friction = friction
    return o


def simulate(bm, pin, colliders, frames=70, mass=0.25, tension=12.0, bending=0.3, self_collide=True,
             shrink=0.0, gravity=1.0, damping=6.0, quality=7):
    """以 Blender 布料模擬垂掛 bm：pin = 各頂點的釘住權重（1 = 固定），colliders = 碰撞物件。
    回傳模擬 frames 幀後的 bmesh（同拓撲）。"""
    o = mesh_obj("ClothSim", bm)
    vg = o.vertex_groups.new(name="pin")
    for i, w in enumerate(pin):
        if w > 0:
            vg.add([i], float(w), "REPLACE")
    m = o.modifiers.new("Cloth", "CLOTH")
    s = m.settings
    s.quality = quality
    s.mass = mass
    s.tension_stiffness = s.compression_stiffness = tension
    s.shear_stiffness = tension * 0.5
    s.bending_stiffness = bending
    s.air_damping = damping
    s.vertex_group_mass = "pin"
    s.pin_stiffness = 5.0
    s.shrink_min = shrink
    s.effector_weights.gravity = gravity
    c = m.collision_settings
    c.collision_quality = 4
    c.distance_min = 0.004
    c.use_self_collision = self_collide
    c.self_distance_min = 0.003
    sc = bpy.context.scene
    m.point_cache.frame_start, m.point_cache.frame_end = 1, frames
    sc.frame_start, sc.frame_end = 1, frames
    for f in range(1, frames + 1):
        sc.frame_set(f)
    dg = bpy.context.evaluated_depsgraph_get()
    ev = o.evaluated_get(dg)
    me = ev.to_mesh()
    out = bmesh.new()
    out.from_mesh(me)
    ev.to_mesh_clear()
    sc.frame_set(1)
    me0 = o.data
    bpy.data.objects.remove(o)
    bpy.data.meshes.remove(me0)
    return out


def tube(rings, closed_top=False):
    """依序的環（每環同點數、z 由上而下）連成管，面朝外。回傳 bmesh 與各環的頂點索引。"""
    bm = bmesh.new()
    vs = [[bm.verts.new(p) for p in ring] for ring in rings]
    n = len(rings[0])
    for r in range(len(rings) - 1):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((vs[r][i], vs[r + 1][i], vs[r + 1][j], vs[r][j]))
    bm.verts.index_update()  # 新建的頂點 index 未設定（全是 0），釘住群組依 index 取前兩環
    bm.verts.ensure_lookup_table()
    bm.normal_update()
    return bm


def skirt(body, z_top, length, flare=0.55, scale=1.12, n=72, rows=34, colliders=(), wide=0.0, back=0.0, seed=0, **sim):
    """下裳／袍的下擺：自腰 z_top 往下長 length（沿布面）的管，先以 flare（rad）外張，布料模擬讓它垂下、在下擺擠出褶。
    腰圍取軀幹截面 × scale；wide = 下擺比腰圍多出的半徑（A 字）；back = 後擺多出的長度（拖地）。"""
    cx, cy, ax, ay = body.section(z_top)
    ax, ay = ax * scale, ay * scale
    rings = []
    for r in range(rows + 1):
        t = r / rows
        ring = []
        for i in range(n):
            a = 2 * math.pi * i / n
            ca, sa = math.cos(a), math.sin(a)
            L = length + back * max(0.0, -sa) ** 2  # sa < 0：背面（-Y）
            s = L * t
            # 對稱的圓錐在模擬中不會挫曲成褶：加幾道不等距的低頻起伏（seed 決定）當作初始擾動
            rad = s * math.sin(flare) + wide * t + 0.02 * t * (math.sin(5 * a + seed) + 0.6 * math.sin(9 * a + 2.1 * seed)
                                                               + 0.4 * math.sin(13 * a + 0.7 * seed))
            ring.append((cx + ca * (ax + rad), cy + sa * (ay + rad), z_top - s * math.cos(flare)))
        rings.append(ring)
    bm = tube(rings)
    pin = [1.0 if v.index < 2 * n else 0.0 for v in bm.verts]
    return simulate(bm, pin, colliders, **sim)


def _frames(path, up=Vector((0, 0, 1))):
    """沿折線的切向座標系（平行移動，起始的法向取最接近 up 的方向）。回傳 [(點, 切向, 上, 側)]。"""
    out = []
    u = None
    for k, p in enumerate(path):
        a = path[max(k - 1, 0)]
        b = path[min(k + 1, len(path) - 1)]
        t = (b - a).normalized()
        if u is None:
            u = up - t * up.dot(t)
        else:
            u = u - t * u.dot(t)
        u.normalize()
        out.append((p, t, u, t.cross(u)))
    return out


def sleeve(body, side, depth=0.32, r_arm=0.065, r_cuff=0.1, n=40, rows=40, past=0.03, colliders=(), seed=0,
           sim=True, **kw):
    """寬袖（袂）：截面為「水滴形」——上緣是繞手臂的圓弧（半徑 r_arm），兩側垂直往下、底部圓弧，袋深 depth（手臂中心
    到袋底）沿前臂由肩部的 r_arm 漸深、到袖口收回 r_cuff。初始形狀已是垂掛的樣子，布料模擬只讓它鬆垂出細褶
    （以大圓管模擬時，多出的周長在重力下擠成一團）。上緣的弧與肩端釘住。side = "l"／"r"。"""
    S, E = body.pt(f"upperarm_{side}"), body.pt(f"lowerarm_{side}")
    W = body.pt(f"hand_{side}")
    path = []
    for k in range(rows + 1):
        t = k / rows
        path.append(S.lerp(E, t / 0.4) if t < 0.4 else E.lerp(W + (W - E).normalized() * past, (t - 0.4) / 0.6))
    rings, pin = [], []
    down = Vector((0, 0, -1))
    for k, (p, t, u, s) in enumerate(_frames(path)):
        f = k / rows
        g = max(0.0, (f - 0.25) / 0.75)  # 袋從上臂後段開始
        D = r_arm + (depth - r_arm) * math.sin(math.pi * min(1.0, g * 1.05)) ** 0.6 if f < 0.97 else r_cuff
        D = max(D, r_arm + (r_cuff - r_arm) * f)
        # 截面：在 (s, 垂直) 平面上的水滴形。垂直方向取 −Z 在截面上的投影（前臂不一定水平）
        v = down - t * down.dot(t)
        v = v.normalized() if v.length > 1e-3 else -u
        h = s if abs(s.dot(v)) < 0.9 else u
        h = (h - v * h.dot(v)).normalized()
        wob = 1 + 0.06 * g * math.sin(5 * f * math.pi + seed)
        rb = r_arm * (0.95 + 0.25 * g)  # 袋底圓弧的半徑（略寬於手臂，袋是鼓的）
        for i in range(n):
            a = 2 * math.pi * i / n  # 0 = 正上方
            ca, sa = math.cos(a), math.sin(a)
            if ca >= 0:  # 上半：繞手臂
                q = p + (-v * ca + h * sa) * r_arm
            else:  # 下半：兩側往下拉到袋底
                depth_here = (D - r_arm) * (-ca)
                q = p + h * sa * (r_arm + (rb - r_arm) * (-ca) * wob) + v * (r_arm * (-ca) + depth_here)
            rings.append(q)
            pin.append(1.0 if k < 3 or ca > 0.55 else 0.0)
    bm = tube([rings[k * n:(k + 1) * n] for k in range(rows + 1)])
    bmesh.ops.reverse_faces(bm, faces=bm.faces)  # 環沿手臂前進、角度由上往側：原繞序朝內
    if not sim:
        return bm
    return simulate(bm, pin, colliders, **kw)


# ---------------------------------------------------------------- 顏色與臉部
import tower  # noqa: E402  共用的頂點色材質名、形體函式（cyl、sweep、box…）與服色
from tower import CLOTH, LAC, SKIN_M  # noqa: E402

SKIN = tower.SKIN
HAIR = tower.HAIR
LIP = tower.LIP
NAIL = (0.52, 0.34, 0.24)
SCLERA, IRIS = tower.SCLERA, tower.IRIS
_HAIRLINE = [(0, 0.062), (35, 0.052), (60, 0.036), (80, 0.026), (100, 0.022), (115, -0.01), (135, -0.045),
             (180, -0.07)]  # 方位（度，0 = 正前）→ 髮際線相對眼睛中心的高度 [m]


def _interp(tab, x):
    return float(np.interp(x, [a for a, _ in tab], [b for _, b in tab]))


def _mix(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


class Face:
    """由人體的眼球與唇找出臉部的參考點：眼睛中心 eye（左右平均）、各眼 eyes、口 mouth、頭頂 crown。"""

    def __init__(self, body):
        reg = body.reg
        E = {1: [], -1: []}
        L = []
        for v in body.bm.verts:
            if v[reg] == 4:
                E[1 if v.co.x > 0 else -1].append(v.co.copy())
            elif v[reg] == 1:
                L.append(v.co.copy())
        self.eyes = {s: sum(E[s], Vector()) / len(E[s]) for s in E}
        self.eye_r = max((p - self.eyes[1]).length for p in E[1])
        self.eye = (self.eyes[1] + self.eyes[-1]) / 2
        self.mouth = sum(L, Vector()) / len(L)
        self.mouth_w = max(p.x for p in L) - min(p.x for p in L)
        self.lip_top = max(p.z for p in L)
        self.lip_bot = min(p.z for p in L)
        self.lip_front = max(p.y for p in L)
        head = [v.co for v in body.bm.verts if body.part[v.index] == "head"]
        self.crown = max(p.z for p in head)
        self.back = min(p.y for p in head)
        self.half_w = max(abs(p.x) for p in head)


def skin_color(body, face, skin=SKIN, hair=HAIR, hair_mask=True, brows=True):
    """人體頂點色：皮膚（臉頰與耳略紅）、唇、指甲、頭髮（髮際線以上）、眉。回傳 {頂點 index: rgb} 與頭髮遮罩。"""
    reg = body.reg
    col, hm = {}, {}
    for v in body.bm.verts:
        p = v.co
        r = v[reg]
        c = skin
        if r == 1:
            c = LIP
        elif r == 3:
            c = NAIL
        elif r == 5:
            c = _mix(skin, (0.5, 0.2, 0.12), 0.25)
        h = 0.0
        if body.part[v.index] in ("head", "neck") and r != 5:
            d = p - face.eye
            phi = math.degrees(math.atan2(abs(d.x), d.y))
            zl = _interp(_HAIRLINE, phi)
            if hair_mask:
                h = min(1.0, max(0.0, (d.z - zl) / 0.008 + 0.5))
            if brows:  # 眉：眼上方的弧帶，外側略高、尾端漸淡
                for s in (1, -1):
                    e = face.eyes[s]
                    dx = (p.x - e.x) * s
                    if -0.018 < dx < 0.03 and p.y > e.y - 0.005:
                        zc = e.z + 0.019 + 0.006 * (1 - ((dx - 0.006) / 0.024) ** 2)
                        w = 0.0042 * (1 - 0.5 * max(0.0, dx) / 0.03)
                        k = max(0.0, 1 - abs(p.z - zc) / w)
                        h = max(h, 0.85 * min(1.0, 1.6 * k) * (1 - max(0.0, dx - 0.02) / 0.01))
            # 臉頰略紅
            for s in (1, -1):
                e = face.eyes[s]
                q = (p - (e + Vector((0.012 * s, 0.01, -0.035)))).length
                if q < 0.03:
                    c = _mix(c, (0.5, 0.2, 0.12), 0.18 * (1 - q / 0.03))
        hm[v.index] = h
        col[v.index] = _mix(c, hair, h)
    return col, hm


def eye_mesh(acc, face, s, look=Vector((0, 1, 0)), iris=IRIS):
    """眼球：以眼球中心與半徑重建（MPFB 的 helper 只有 72 點），沿注視方向在虹膜、瞳孔邊界加環，顏色邊界銳利。"""
    c, R = face.eyes[s], face.eye_r * 0.98
    f = (look + Vector((0.06 * s, 0, 0))).normalized()
    x = Vector((0, 0, 1)).cross(f).normalized()
    y = f.cross(x)
    pol = [0, 7, 12, 17, 20, 23, 32, 50, 75, 100, 130, 160, 180]
    n = 16
    pts, cols = [], []
    for th in pol:
        t = math.radians(th)
        for i in range(n):
            a = 2 * math.pi * i / n
            pts.append(tuple(c + R * (f * math.cos(t) + (x * math.cos(a) + y * math.sin(a)) * math.sin(t))))
            cols.append((0.004, 0.003, 0.003) if th <= 7 else iris if th <= 20 else
                        _mix(iris, SCLERA, 0.5) if th <= 23 else SCLERA)
    faces = tower._grid_faces(len(pol), n, ccw=False)  # 繞序朝外（test_hc_figures 第 1 項）
    acc.add(SKIN_M, pts, faces, smooth=True, color=cols)


def decimate(pts, faces, cols, ratio):
    """以 Blender 的 Decimate（collapse）把網格減到 ratio，頂點色隨之內插。"""
    me = bpy.data.meshes.new("Dec")
    me.from_pydata([tuple(p) for p in pts], [], faces)
    attr = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    attr.data.foreach_set("color", [x for c in cols for x in (*c, 1.0)])
    o = bpy.data.objects.new("Dec", me)
    bpy.context.scene.collection.objects.link(o)
    m = o.modifiers.new("Dec", "DECIMATE")
    m.ratio = ratio
    dg = bpy.context.evaluated_depsgraph_get()
    ev = o.evaluated_get(dg)
    m2 = ev.to_mesh()
    pts = [v.co.copy() for v in m2.vertices]
    faces = [tuple(p.vertices) for p in m2.polygons]
    c = m2.color_attributes["Col"]
    cols = [tuple(d.color[:3]) for d in c.data]
    ev.to_mesh_clear()
    bpy.data.objects.remove(o)
    bpy.data.meshes.remove(me)
    return pts, faces, cols


def put(acc, mat, bm, color, keep=None, smooth=True, ratio=1.0):
    """把 bmesh 加入 acc：color = rgb、callable(co) 或 {頂點 index: rgb}；keep(face) 篩選要的面；
    ratio < 1 時先減面（collapse）。"""
    bm.verts.index_update()
    faces = [f for f in bm.faces if keep is None or keep(f)]
    used = sorted({v.index for f in faces for v in f.verts})
    remap = {i: k for k, i in enumerate(used)}
    vs = bm.verts
    vs.ensure_lookup_table()
    pts = [vs[i].co.copy() for i in used]
    if isinstance(color, dict):
        color = [color[i] for i in used]
    faces = [tuple(remap[v.index] for v in f.verts) for f in faces]
    if ratio < 1.0:
        cols = color if isinstance(color, list) else [color(p) if callable(color) else color for p in pts]
        pts, faces, color = decimate(pts, faces, cols, ratio)
    acc.add(mat, pts, faces, color=color, smooth=smooth)


def add_body(acc, body, face, parts, skin=SKIN, hair=HAIR, wrist_ext=0.06, hair_lift=0.004, ratio=0.5, **kw):
    """加入人體的可見部位（parts 之一的面；手另含手腕往前臂 wrist_ext 的一段，讓袖口蓋住切口），眼球另建。
    頭髮（髮際線以上）沿法線外推 hair_lift，像一層貼頭的髮，而不是畫在頭皮上。"""
    col, hm = skin_color(body, face, skin, hair, **kw)
    W = {s: body.pt(f"hand_{s}") for s in "lr"}
    bm = body.bm.copy()
    bm.verts.index_update()
    reg = bm.verts.layers.int["region"]
    bm.verts.ensure_lookup_table()
    for v in bm.verts:
        if hm[v.index] > 0.5 and body.part[v.index] in ("head", "neck"):
            v.co += body.bm.verts[v.index].normal * hair_lift * min(1.0, (hm[v.index] - 0.5) * 4)

    def vis(v):
        p = body.part[v.index]
        if v[reg] == 4:
            return False
        if p in parts:
            return True
        if "hand" in parts and p == "farm":
            return min((v.co - W[s]).length for s in "lr") < wrist_ext
        return False

    put(acc, SKIN_M, bm, col, keep=lambda f: all(vis(v) for v in f.verts), ratio=ratio)
    for s in (1, -1):
        eye_mesh(acc, face, s)
    bm.free()


def mustache(acc, face, beard=0.0, color=HAIR):
    """八字鬍（自人中兩側往外、末端上翹）與頷下長鬚（beard = 長度 m，0 不留）。"""
    m = face.mouth
    y = face.lip_front - 0.004
    z = face.lip_top + 0.006
    w = face.mouth_w / 2
    for s in (1, -1):
        path = [(m.x + s * 0.004, y + 0.002, z + 0.002), (m.x + s * w * 0.6, y - 0.002, z - 0.002),
                (m.x + s * w * 1.05, y - 0.012, z - 0.004), (m.x + s * w * 1.35, y - 0.02, z + 0.006)]
        tower.sweep(acc, SKIN_M, path, [0.0035, 0.004, 0.003, 0.0012], [0.0022, 0.0025, 0.002, 0.001], n=6,
                    color=color)
    if beard > 0:  # 下唇下方一撮，往下收成尖
        zb = face.lip_bot - 0.012
        path = [(m.x, y - 0.004 - 0.02 * k / 5 + 0.03 * (k / 5) ** 2, zb - beard * k / 5) for k in range(6)]
        rw = [0.006 + 0.008 * math.sin(math.pi * min(1, k / 3)) * (1 - k / 6) for k in range(6)]
        tower.sweep(acc, SKIN_M, path, rw, [r * 0.6 for r in rw], n=8, color=color)


# ---------------------------------------------------------------- 貼合衣面的配件
class Surf:
    """多個 bmesh 的聯合表面（BVH），配件（領、帶、蔽膝、甲片）以射線貼在最外層。"""

    def __init__(self, *bms):
        self.trees = [BVHTree.FromBMesh(b) for b in bms]

    def hit(self, origin, direction):
        """自 origin 沿 direction 射出，回傳最先碰到的 (點, 法線)；法線朝向射線來處。"""
        best = None
        for t in self.trees:
            p, n, _, d = t.ray_cast(Vector(origin), Vector(direction).normalized())
            if p is not None and (best is None or d < best[2]):
                best = (p, n, d)
        if best is None:
            return None
        n = best[1] if best[1].dot(direction) < 0 else -best[1]
        return best[0], n

    def plus(self, tree):
        """多加一個 BVH（例如人體本身：衣面沒蓋到的地方改貼皮膚）的新 Surf。"""
        s = Surf()
        s.trees = self.trees + [tree]
        return s

    def outer_radius(self, axis_pt, z, d, gap=0.04, reach=0.6):
        """自軸心 (axis_pt, z) 沿水平方向 d 往外，連續各層衣面中最外一層的半徑：相鄰兩層相隔超過 gap 就停
        （軀幹前垂著的前臂、袖子不算進腰帶，review hc-polish-r3 第 2 項）。都沒碰到回傳 None。"""
        o = Vector((axis_pt[0], axis_pt[1], z))
        r, t = None, 0.0
        while t < reach:
            best = None
            for tr in self.trees:
                p, _, _, dist = tr.ray_cast(o + d * t, d, reach - t)
                if p is not None and (best is None or dist < best):
                    best = dist
            if best is None or (r is not None and t + best - r > gap):
                break
            r = t + best
            t = r + 1e-4
        return r

    def onto(self, p, axis_pt, out=0.005, reach=0.6):
        """把 p 沿「自軸心 axis_pt 往外」的水平方向投到最外層衣面，外推 out。"""
        d = Vector((p[0] - axis_pt[0], p[1] - axis_pt[1], 0.0))
        if d.length < 1e-6:
            d = Vector((0, 1, 0))
        d.normalize()
        o = Vector((axis_pt[0], axis_pt[1], p[2])) + d * reach
        h = self.hit(o, -d)
        if h is None:
            return Vector(p), d
        return h[0] + h[1] * out, h[1]


def ribbon(acc, mat, surf, path, width, axis_pt, color, out=0.005, n_across=3):
    """沿 path（人物座標，粗略位置）貼在衣面上的帶子（交領、綬、行縢）：每點投到衣面、往兩側展開 width。"""
    P = [surf.onto(p, axis_pt, out) for p in path]
    pts, cols = [], []
    for k, (p, nrm) in enumerate(P):
        a = P[max(k - 1, 0)][0]
        b = P[min(k + 1, len(P) - 1)][0]
        t = (b - a).normalized()
        side = nrm.cross(t).normalized()
        for j in range(n_across):
            f = j / (n_across - 1) - 0.5
            pts.append(tuple(p + side * f * width))
            cols.append(color(k / (len(P) - 1), f) if callable(color) else color)
    faces = []
    for k in range(len(P) - 1):
        for j in range(n_across - 1):
            a0, a1 = k * n_across + j, k * n_across + j + 1
            faces.append((a0, a1, a1 + n_across, a0 + n_across))
    acc.add(mat, pts, faces, smooth=True, color=cols)


def band(acc, mat, surf, axis_pt, z0, z1, color, out=0.006, n=48, rows=3, bulge=0.0):
    """繞軀幹一圈的帶（腰帶、大帶）：每個方位取 z0~z1 之間貼著軀幹的最外層衣面半徑（Surf.outer_radius），外推 out。"""
    rad = []
    for i in range(n):
        a = 2 * math.pi * i / n
        d = Vector((math.cos(a), math.sin(a), 0))
        r = 0.0
        for z in np.linspace(z0, z1, 4):
            r = max(r, surf.outer_radius(axis_pt, z, d) or 0.0)
        rad.append(r + out)
    pts = []
    for k in range(rows + 1):
        z = z1 - (z1 - z0) * k / rows
        bz = bulge * math.sin(math.pi * k / rows)
        for i in range(n):
            a = 2 * math.pi * i / n
            pts.append((axis_pt[0] + math.cos(a) * (rad[i] + bz), axis_pt[1] + math.sin(a) * (rad[i] + bz), z))
    faces = [(k * n + i, (k + 1) * n + i, (k + 1) * n + (i + 1) % n, k * n + (i + 1) % n)
             for k in range(rows) for i in range(n)]
    acc.add(mat, pts, faces, smooth=True, color=color)
    return rad


def panel(acc, mat, surf, x0, x1, z0, z1, axis_pt, color, out=0.007, nx=8, nz=14, widen=0.0):
    """前方貼著下裳的布片（蔽膝）：寬 x0~x1（下緣再各寬 widen）、高 z0~z1，每點自正前方投到衣面。"""
    pts, cols = [], []
    for k in range(nz + 1):
        t = k / nz
        z = z1 - (z1 - z0) * t
        for j in range(nx + 1):
            f = j / nx
            x = x0 - widen * t + (x1 - x0 + 2 * widen * t) * f
            h = surf.hit(Vector((x, axis_pt[1] + 0.8, z)), Vector((0, -1, 0)))
            p = (h[0] + h[1] * out) if h else Vector((x, axis_pt[1] + 0.25, z))
            pts.append(tuple(p))
            cols.append(color(f, t) if callable(color) else color)
    faces = [(k * (nx + 1) + j, k * (nx + 1) + j + 1, (k + 1) * (nx + 1) + j + 1, (k + 1) * (nx + 1) + j)
             for k in range(nz) for j in range(nx)]
    acc.add(mat, pts, faces, smooth=True, color=cols)


def plates(acc, surf, axis_pt, z0, z1, rows, cols, size, color, out=0.004, overlap=1.25, a0=0.0, a1=2 * math.pi,
           down=True):
    """札甲：在最外層衣面上排 rows × cols 片甲片（寬、高、厚 = size），相鄰列上下重疊（down：下列壓上列）。"""
    w, h, th = size
    for r in range(rows):
        z = z1 - (z1 - z0) * (r + 0.5) / rows
        for c in range(cols):
            a = a0 + (a1 - a0) * (c + 0.5 * (r % 2)) / cols
            d = Vector((math.cos(a), math.sin(a), 0))
            hh = surf.hit(Vector((axis_pt[0], axis_pt[1], z)) + d * 0.7, -d)
            if hh is None:
                continue
            p, nrm = hh
            p = p + nrm * (out + th * (r if down else rows - r) * 0.15 + th * 0.6 * (c % 2))
            x = nrm.cross(Vector((0, 0, 1))).normalized()  # 局部座標：x 沿水平切向、y = 外法線、z ≈ 上
            up = x.cross(nrm).normalized()
            tilt = Matrix.Rotation(math.radians(-3 if down else 3), 3, x)  # 甲片下緣外翹（下列壓上列）或內收
            M = Matrix((x, tilt @ nrm, tilt @ up)).transposed().to_4x4()
            M.translation = p
            hz = h * overlap / 2
            with acc.at(M):
                tower.hexa(acc, LAC, [(-w / 2, -th / 2, -hz), (w / 2, -th / 2, -hz), (w / 2, th / 2, -hz),
                                      (-w / 2, th / 2, -hz)],
                           [(-w * 0.48, -th / 2, hz), (w * 0.48, -th / 2, hz), (w * 0.48, th / 2, hz),
                            (-w * 0.48, th / 2, hz)], color=color)
                tower.box(acc, LAC, (0.0, th / 2 + 0.0015, hz * 0.55), (0.009, 0.004, 0.009), color=tower.RIVET)  # 甲釘


# ---------------------------------------------------------------- 姿勢與共用部件
def grip(rig, side, point, axis, hand_dir, pole, curl_amt=1.5):
    """握住經過 point、軸向 axis（朝拇指側）的桿子：手指朝 hand_dir（與桿垂直的分量）繞過桿子。"""
    a = Vector(axis).normalized()
    hd = Vector(hand_dir)
    hd = (hd - a * hd.dot(a)).normalized()
    palm = a.cross(hd) * (1 if side == "r" else -1)
    wrist = Vector(point) - hd * 0.072 - palm * 0.024
    arm_ik(rig, side, tuple(wrist), pole, tuple(hd), tuple(palm))
    curl(rig, side, (curl_amt * 0.8, curl_amt, curl_amt * 0.7), thumb=(0.3, 0.5, 0.5))


def relax(rig, side, wrist=None, z=0.79):
    """手臂自然下垂、手指微彎。"""
    x = 0.22 if side == "r" else -0.22
    arm_ik(rig, side, wrist or (x, 0.02, z), (x * 1.3, -0.6, 1.1), (0, 0.1, -1), (-x, 0, 0))
    curl(rig, side, (0.25, 0.35, 0.25), thumb=(0.1, 0.15, 0.1))


def stance(rig, width=0.0):
    """MPFB 預設站姿兩腳開得很寬：大腿往內收 width（rad）。"""
    for s, k in (("l", 1), ("r", -1)):
        pb = rig.pose.bones[f"thigh_{s}"]
        pb.rotation_mode = "XYZ"
        pb.rotation_euler = (0.0, 0.0, 0.0)
        _upd()
        ax = Vector((0, -1, 0))  # MPFB 座標：繞前後軸
        _set(pb, Matrix.Rotation(k * width, 3, ax) @ pb.matrix.to_3x3().normalized())
        foot = rig.pose.bones[f"foot_{s}"]
        _set(foot, Matrix.Rotation(-k * width, 3, ax) @ foot.matrix.to_3x3().normalized())


def human(macro, targets, pose):
    """建人體、擺姿勢（pose(rig)）、取出 Body，刪掉 MPFB 物件。"""
    h, rig = make_human(macro, targets)
    pose(rig)
    b = Body(h, rig)
    me = h.data
    bpy.data.objects.remove(h)
    bpy.data.meshes.remove(me)
    bpy.data.objects.remove(rig)
    return b


def floor_collider():
    bm = bmesh.new()
    for p in ((-3, -3, 0), (3, -3, 0), (3, 3, 0), (-3, 3, 0)):
        bm.verts.new(p)
    bm.faces.new(bm.verts)
    return _collider("Floor", bm, friction=0.5)


def body_collider(body):
    """下擺模擬用的人體碰撞物件：去掉手與前臂（垂手時手在大腿旁，布會被手撐出一片翻起的角）。"""
    bm = body.bm.copy()
    bm.verts.index_update()
    bm.verts.ensure_lookup_table()
    drop = [v for v in bm.verts if body.part[v.index] in ("hand", "farm")]
    bmesh.ops.delete(bm, geom=drop, context="VERTS")
    o = _collider("BodyCol", bm)
    bm.free()
    return o


def clear_colliders():
    for o in list(bpy.data.objects):
        if o.name.startswith(("BodyCol", "Floor", "UpCol", "SkirtCol")):
            me = o.data
            bpy.data.objects.remove(o)
            bpy.data.meshes.remove(me)


def near_wrist(body, v, d=0.05):
    return min((v.co - body.pt(f"hand_{s}")).length for s in "lr") < d


def upper(body, zw, sleeves="none", offset=0.035, min_d=0.022, smooth=40, neck=0.0, **kw):
    """上衣（軀幹＋上臂，sleeves = "narrow" 時含前臂到手腕）：人體外推後平滑。neck > 0 時連頸的下段（盆領）。
    kw 傳給 shell（rim、own）。"""
    P = body.part
    zn = body.pt("neck_01").z + neck

    def keep(v):
        p = P[v.index]
        if p == "torso" or p == "uarm":
            return v.co.z > zw - 0.1
        if p == "neck":
            return v.co.z < zn
        if p == "farm" and sleeves == "narrow":
            return not near_wrist(body, v, 0.035)
        return False
    return shell(body, keep, offset, smooth=smooth, min_d=min_d, **kw)


def shoes(acc, body, color, mat=CLOTH, offset=0.012, up=0.05):
    """鞋：腳與踝上 up 以下的人體外推 offset 後取凸包（腳趾併成圓鞋頭、足弓填平；封閉且法線一致朝外），
    鞋底壓平到地面。（大幅平滑腳再外推會使腳收縮、翻折，法線有三成朝內。）"""
    P = body.part
    src = body.bm.copy()
    src.verts.index_update()
    src.normal_update()
    for side in (1, -1):
        pts = [v.co + v.normal * offset for v in src.verts
               if P[v.index] in ("foot", "calf") and v.co.z < up + 0.06 and v.co.x * side > 0]
        bm = bmesh.new()
        for p in pts:
            bm.verts.new(p)
        r = bmesh.ops.convex_hull(bm, input=bm.verts[:])
        drop = {g for g in r["geom_interior"] + r["geom_unused"] if isinstance(g, bmesh.types.BMVert)}
        bmesh.ops.delete(bm, geom=list(drop), context="VERTS")
        for v in bm.verts:
            if v.co.z < 0.014:
                v.co.z = max(0.0, v.co.z - 0.006)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        put(acc, mat, bm, color)
    src.free()


def leg_wrap(acc, body, z_top, color, stripe=None, offset=0.016, mat=CLOTH):
    """小腿的行縢（或長襪、褲管）：小腿與膝的人體外推、平滑；stripe = 斜紋的深色（行縢的布條纏繞）。"""
    P = body.part
    bm = shell(body, lambda v: (P[v.index] == "calf" or (P[v.index] == "thigh" and v.co.z < z_top))
               and v.co.z > 0.07, offset, smooth=10, min_d=0.012)
    if stripe is None:
        put(acc, mat, bm, color)
        return bm

    def c(p):
        k = (p.z * 18 + math.atan2(p.y, abs(p.x) - 0.1) * 0.5) % 1.0
        return stripe if k < 0.14 else color
    put(acc, mat, bm, c)
    return bm


def collar(acc, mat, surf, body, color, width=0.05, depth=0.2, out=0.006, cross=0.14):
    """交領右衽：外襟的領緣自頸後經左頸側、斜下到右腋前（約胸下 depth）；內襟的領緣自右頸側下到交叉點。"""
    N = body.pt("neck_01")
    zc = N.z
    c = (N.x, N.y)
    # 頸後起點高過上衣領口時射線碰不到衣面：加上人體表面，改貼在頸部皮膚外（否則停在原始座標、懸空在頸後 5 cm，
    # review hc-polish-r3 第 2 項）
    surf = surf.plus(body.bvh)
    path = [(0.0, N.y - 0.09, zc + 0.01), (-0.06, N.y - 0.06, zc + 0.01), (-0.075, N.y + 0.0, zc - 0.005),
            (-0.055, N.y + 0.07, zc - 0.04)]
    path += [(-0.055 + (cross + 0.055) * t, N.y + 0.1, zc - 0.04 - depth * t) for t in np.linspace(0.12, 1.0, 9)]
    ribbon(acc, mat, surf, path, width, c, color, out=out)
    path = [(0.0, N.y - 0.09, zc + 0.01), (0.06, N.y - 0.06, zc + 0.01), (0.075, N.y + 0.0, zc - 0.005),
            (0.05, N.y + 0.07, zc - 0.04), (0.02, N.y + 0.1, zc - 0.075)]
    ribbon(acc, mat, surf, path, width, c, color, out=out * 0.6)


def bun(acc, face, side=0.0, color=HAIR, size=1.0):
    """髮髻：頭頂（side = 0）或右側（side = 1，秦俑式）。"""
    c = face.eye + Vector((0.055 * side, -0.035, face.crown - face.eye.z - 0.005 * side))
    tower.ellipsoid(acc, SKIN_M, tuple(c), (0.035 * size, 0.035 * size, 0.03 * size), u=12, v=7, color=color)
    tower.cyl(acc, SKIN_M, tuple(c + Vector((0, 0, 0.01))), tuple(c + Vector((0, 0, 0.026 * size))), 0.012, 0.012,
              n=8, color=(0.4, 0.07, 0.05))  # 束髮的朱繩


# ---------------------------------------------------------------- 角色
BLACK_ROBE, RED_SKIRT, VERMILION = tower.BLACK_ROBE, tower.RED_SKIRT, tower.VERMILION
SILK, GOLD, JADE, CORD, LACQUER = tower.SILK, tower.GOLD, tower.JADE, tower.CORD, tower.LACQUER
WRAP, SHOE = tower.WRAP, tower.SHOE


def ring_color(n, rows, base, edge, k_edge=2, top_edge=0):
    """tube 生成的布（skirt、sleeve）：依頂點所在的環上色，最後 k_edge 環（下擺、袖口）為緣色。"""
    def f(i):
        k = i // n
        return edge if k > rows - k_edge or k < top_edge else base
    return {i: f(i) for i in range((rows + 1) * n)}


def clap_hands(rig, h=1.18):
    """拱手：右手握拳在內，左手掌蓋在右拳外（左襟在外的同一側），兩手於胸前。"""
    arm_ik(rig, "r", (0.07, 0.26, h), (0.6, -0.2, 1.0), (-0.8, 0.4, 0.2), (0, -1, 0))
    arm_ik(rig, "l", (-0.08, 0.30, h + 0.01), (-0.6, -0.2, 1.0), (0.85, 0.3, 0.2), (0, -1, 0))
    curl(rig, "r", 1.2, thumb=(0.2, 0.4, 0.4))
    curl(rig, "l", (0.35, 0.45, 0.3), thumb=(0.1, 0.2, 0.2))


def robe_body(acc, b, zw, mat, upper_c, skirt_c, edge_c, sleeve_depth, skirt_len, back=0.0, flare=0.4,
              collar_c=None, sleeve_edge=None, seed=0, **kw):
    """深衣／冕服的衣身：上衣、下裳（模擬）、寬袖（模擬）、交領。回傳衣面（Surf）、下裳 bmesh 與兩袖 bmesh。
    kw 傳給上衣的 shell（rim、own；文官用：預設的上衣在袖窿一帶把模擬的寬袖頂出一角尖刺，review hc-polish 第 5 項）。"""
    up = upper(b, zw, **kw)
    body_collider(b)
    floor_collider()
    n, rows = 80, 30
    sk = skirt(b, zw, skirt_len, back=back, flare=flare, n=n, rows=rows, frames=120, bending=1.0, seed=seed)
    _collider("UpCol", up)  # 寬袖模擬時與上衣、下裳碰撞
    _collider("SkirtCol", sk)
    sn, srows = 32, 32
    sl = [sleeve(b, s, depth=sleeve_depth, n=sn, rows=srows, frames=50, bending=2.0, seed=seed + k)
          for k, s in enumerate("lr")]
    clear_colliders()
    put(acc, mat, up, upper_c, ratio=0.5)
    put(acc, mat, sk, ring_color(n, rows, skirt_c, edge_c, k_edge=2))
    for s in sl:
        put(acc, mat, s, ring_color(sn, srows, upper_c, sleeve_edge or edge_c, k_edge=3))
    surf = Surf(up, sk)
    collar(acc, mat, surf, b, collar_c or edge_c)
    return surf, sk, sl


def emperor():
    """秦始皇：冕服（玄衣纁裳）——玄衣（絲）寬袖垂到膝、朱緣；纁裳曳地；大帶、蔽膝、綬與玉璧；冕冠前後十二旒、
    充耳、朱纓；八字鬍與長鬚；拱手；左腰佩長劍。"""
    b = human({"age": 0.62, "height": 0.62, "muscle": 0.5, "weight": 0.62, "proportions": 0.6},
              [("nose-scale-vert-incr", 0.3), ("chin-prominent-incr", 0.4),
               ("eyebrows-angle-up", 0.3)],
              lambda rig: (stance(rig, 0.07), clap_hands(rig)))
    acc = tower.Acc()
    f = Face(b)
    zw = b.pt("spine_01").z
    add_body(acc, b, f, ("head", "neck", "hand"))
    mustache(acc, f, beard=0.13)
    surf, sk, sleeves = robe_body(acc, b, zw, "FigSilk", BLACK_ROBE, RED_SKIRT, (0.16, 0.035, 0.015), 0.48, zw - 0.02,
                         back=0.3, collar_c=VERMILION, sleeve_edge=VERMILION, seed=1.0)
    shoes(acc, b, VERMILION)
    c = (0.0, b.section(zw)[1])
    band(acc, CLOTH, surf, c, zw - 0.03, zw + 0.05, SILK, rows=2)  # 大帶
    panel(acc, CLOTH, surf, -0.11, 0.11, 0.42, zw - 0.04, c,
          lambda u, t: GOLD if u < 0.06 or u > 0.94 or t > 0.95 else VERMILION, nx=16, nz=20, widen=0.03)  # 蔽膝
    for s in (1, -1):  # 綬：大帶兩側垂到膝下
        path = [(s * 0.16, 0.12, zw - 0.02 - 0.55 * t) for t in np.linspace(0, 1, 10)]
        ribbon(acc, CLOTH, surf, path, 0.05, c, (0.30, 0.12, 0.05), out=0.01)
        p, nrm = surf.onto((s * 0.165, 0.12, zw - 0.6), c, out=0.02)
        with acc.at(Matrix.Translation(p) @ nrm.to_track_quat("Z", "Y").to_matrix().to_4x4()):
            tower.torus(acc, SKIN_M, 0.03, 0.011, n=16, m=6, color=JADE)
    # 冕：冠卷、綖板（前低後高、上玄下朱）、笄、前後十二旒、充耳、朱纓
    top = f.crown
    cy = f.eye.y - 0.06
    bun(acc, f, 0.0)
    tower.cyl(acc, CLOTH, (0, cy, top - 0.04), (0, cy, top + 0.035), 0.075, 0.07, n=24, color=HAIR)
    with acc.at(Matrix.Translation((0, cy + 0.03, top + 0.05)) @ Matrix.Rotation(math.radians(4), 4, "X")):
        tower.box(acc, LAC, (0, 0, 0), (0.25, 0.5, 0.022), color=BLACK_ROBE)
        tower.box(acc, CLOTH, (0, 0, -0.015), (0.24, 0.48, 0.008), color=VERMILION)
        for yy in (0.245, -0.245):
            for i in range(12):
                x = -0.11 + 0.02 * i
                tower.cyl(acc, CLOTH, (x, yy, -0.01), (x, yy, -0.2), 0.0018, 0.0018, n=3, caps=False, color=SILK)
                for j in range(6):
                    tower.ellipsoid(acc, SKIN_M, (x, yy, -0.04 - 0.03 * j), (0.006, 0.006, 0.006), u=5, v=3,
                                    color=JADE if j % 2 == 0 else VERMILION)
    tower.bronze_add(acc, tower.cyl, (-0.15, cy, top + 0.01), (0.15, cy, top + 0.01), 0.006, 0.006, n=8)  # 笄
    for s in (1, -1):
        ear = Vector((s * (f.half_w + 0.012), f.eye.y - 0.075, f.eye.z - 0.03))
        tower.cyl(acc, CLOTH, (s * 0.12, cy, top + 0.04), tuple(ear + Vector((0, 0, 0.02))), 0.0018, 0.0018, n=3,
                  caps=False, color=SILK)
        tower.ellipsoid(acc, SKIN_M, tuple(ear), (0.012, 0.012, 0.018), u=8, v=5, color=JADE)  # 充耳
        chin = Vector((s * 0.03, f.lip_front - 0.05, f.lip_bot - 0.05))
        sweep_path = [(s * 0.072, cy, top - 0.03), (s * (f.half_w + 0.004), f.eye.y - 0.04, f.eye.z - 0.04),
                      (s * 0.055, f.eye.y - 0.02, f.lip_bot - 0.025), tuple(chin)]
        tower.sweep(acc, CLOTH, sweep_path, [0.0028] * 4, [0.0028] * 4, n=5, color=VERMILION)  # 纓
    # 長劍：佩於左腰（-X），劍首向前上，鞘斜向後下。護手貼在左腰衣面外（自軀幹軸心往外投到衣面）：
    # 劍柄、劍首不可穿過寬袖面（原本青銅劍首在胸前戳出袖子正面，review hc-polish 第 5 項；漆鞘往後穿出袖子背面是袖子
    # 搭在鞘上，不算），也不可為了避開袖子而離開腰際（外推到 x = −0.36 時整把劍懸空，review hc-polish-r3 第 1 項）。
    # 依序試腰側往後、往下、劍尖抬高的位置，取第一個劍柄與兩袖、衣身都不相交的（劍首不可插進胸前的衣身）
    trees = [BVHTree.FromBMesh(s) for s in sleeves] + surf.trees
    # out：護手中心離衣面 5~8 cm（護手半寬 4.5 cm，最近一面離衣面 ≤ 3.5 cm）；tx：鞘尖往內 8 cm 或正後方（劍柄不朝胸前偏）
    cands = [(gy, dz, tilt, out, tx) for gy in (0.1, 0.04, -0.02, -0.08, -0.14) for dz in (0.0, -0.06, -0.12)
             for tilt in (0.0, 0.15, 0.3) for out in (0.05, 0.065, 0.08) for tx in (-0.08, 0.0)]
    cands.sort(key=lambda c: abs(c[0] - 0.1) + abs(c[1]) + 0.3 * c[2] + (c[3] - 0.05) + 0.5 * abs(c[4] + 0.08))
    for gy, dz, tilt, out, tx in cands:
        guard, _ = surf.onto((-0.2, gy, zw - 0.04 + dz), c, out=out)
        tip = guard + Vector((tx, -0.82, 0.0))
        tip.z = 0.05 + tilt
        tmp = tower.Acc()
        sword(tmp, guard, tip, scabbard=False)
        hit = sum(len(BVHTree.FromBMesh(tmp._bm(m)[0]).overlap(t)) for m in tmp.parts for t in trees)
        if hit == 0:
            break
    else:
        raise RuntimeError("皇帝佩劍：腰側所有候選位置的劍柄都與寬袖或衣身相交")
    print(f"=== emperor sword: guard ({guard.x:.3f}, {guard.y:.3f}, {guard.z:.3f}), tilt {tilt}, out {out}, tip x {tx} ===")
    sword(acc, guard, tip)
    return acc


def sword(acc, guard, tip, scabbard=True):
    """長劍：漆鞘 guard → tip、青銅璏與鐔、纏繩劍柄（沿鞘反向 0.24 m）與青銅劍首。scabbard=False 只建劍柄部分
    （鐔、纏繩、劍首；皇帝佩劍位置的檢查用）。"""
    d = (tip - guard).normalized()
    if scabbard:
        tower.beam(acc, LAC, guard, tip, 0.06, 0.026, up=(1, 0, 0), color=LACQUER)
        tower.bronze_add(acc, tower.beam, tip - d * 0.1, tip, 0.068, 0.034, up=(1, 0, 0))
    tower.bronze_add(acc, tower.box, tuple(guard - d * 0.01), (0.09, 0.036, 0.036))
    hilt = guard - d * 0.24
    tower.cyl(acc, CLOTH, guard - d * 0.02, hilt, 0.014, 0.014, n=8, color=CORD)
    tower.bronze_add(acc, tower.cyl, hilt, hilt - d * 0.015, 0.03, 0.03, n=12)


def official(k):
    """文官（三人）：深衣（白緣）、寬袖、交領，雙手執笏於胸前；長冠（前低後高的板狀冠）與朱纓；黑色大帶；鬍鬚。"""
    color = [(0.20, 0.05, 0.03), (0.05, 0.07, 0.15), (0.08, 0.14, 0.09)][k]
    macro = [{"age": 0.7, "height": 0.5, "weight": 0.45, "muscle": 0.4},
             {"age": 0.55, "height": 0.58, "weight": 0.6, "muscle": 0.45},
             {"age": 0.8, "height": 0.45, "weight": 0.4, "muscle": 0.35}][k]
    tg = [[("nose-hump-incr", 0.4), ("l-cheek-bones-decr", 0.3), ("r-cheek-bones-decr", 0.3)],
          [("nose-width1-incr", 0.4), ("chin-width-incr", 0.4), ("head-round", 0.3)],
          [("nose-scale-vert-incr", 0.4), ("chin-prominent-decr", 0.3), ("head-oval", 0.3)]][k]
    beard = (0.2, 0.08, 0.16)[k]
    b = human(macro, tg, lambda rig: (stance(rig, 0.07), clap_hands(rig, 1.14)))
    acc = tower.Acc()
    f = Face(b)
    zw = b.pt("spine_01").z
    add_body(acc, b, f, ("head", "neck", "hand"))
    mustache(acc, f, beard=beard, color=(0.05, 0.045, 0.04) if k == 2 else HAIR)
    surf, sk, _ = robe_body(acc, b, zw, CLOTH, color, color, SILK, 0.34, zw - 0.07, back=0.05, flare=0.35,
                         seed=2.0 + k, rim=True, own=True)
    shoes(acc, b, HAIR)
    c = (0.0, b.section(zw)[1])
    band(acc, CLOTH, surf, c, zw - 0.02, zw + 0.03, HAIR, rows=2)
    # 笏：象牙板，雙手之間直立、上端略前傾
    hr, hl = b.pt("hand_r", 1.0), b.pt("hand_l", 1.0)
    m = (hr + hl) / 2 + Vector((0, 0.0, -0.06))
    tower.beam(acc, LAC, tuple(m), tuple(m + Vector((0, 0.05, 0.38))), 0.065, 0.01, up=(0, 1, 0),
               color=(0.78, 0.74, 0.6))
    # 長冠：冠卷束髻，冠板自額上向後上翹、尾端下彎
    top = f.crown
    cy = f.eye.y - 0.06
    bun(acc, f, 0.0)
    tower.cyl(acc, LAC, (0, cy, top - 0.03), (0, cy - 0.004, top + 0.025), 0.05, 0.046, n=20, color=HAIR)
    crown = [(0, cy + 0.08, top + 0.0), (0, cy + 0.03, top + 0.03), (0, cy - 0.03, top + 0.06),
             (0, cy - 0.09, top + 0.085), (0, cy - 0.14, top + 0.095), (0, cy - 0.18, top + 0.085),
             (0, cy - 0.2, top + 0.055)]
    tower.sweep(acc, LAC, crown, [0.028, 0.034, 0.038, 0.04, 0.04, 0.038, 0.033], [0.006] * 7, n=8, color=HAIR)
    for s in (1, -1):
        chin = Vector((s * 0.03, f.lip_front - 0.05, f.lip_bot - 0.05))
        tower.sweep(acc, CLOTH, [(s * 0.05, cy, top - 0.02), (s * (f.half_w + 0.004), f.eye.y - 0.04, f.eye.z - 0.04),
                                 (s * 0.055, f.eye.y - 0.02, f.lip_bot - 0.025), tuple(chin)],
                    [0.0028] * 4, [0.0028] * 4, n=5, color=VERMILION)
    return acc


def arm_plates(acc, surf, body, side, rows=3, cols=7, color=LACQUER):
    """披膊：上臂上段外側的甲片（rows 列沿上臂、cols 片繞前、外、後），射線自外側打向上臂軸。"""
    S, E = body.pt(f"upperarm_{side}"), body.pt(f"lowerarm_{side}")
    ax = (E - S).normalized()
    out = Vector((1 if side == "r" else -1, 0, 0))
    out = (out - ax * out.dot(ax)).normalized()
    fw = ax.cross(out).normalized()
    if fw.y < 0:
        fw = -fw
    for r in range(rows):
        c = S + (E - S) * (0.08 + 0.17 * r)
        for k in range(cols):
            a = math.radians(-80 + 160 * (k + 0.5 * (r % 2)) / (cols - 0.5))
            d = (out * math.cos(a) + fw * math.sin(a)).normalized()
            h = surf.hit(c + d * 0.4, -d)
            if h is None:
                continue
            p, nrm = h
            p = p + nrm * (0.006 + 0.002 * (rows - r))
            x = nrm.cross(-ax).normalized()
            up = x.cross(nrm).normalized()
            M = Matrix((x, nrm, up)).transposed().to_4x4()
            M.translation = p
            with acc.at(M):
                tower.box(acc, LAC, (0, 0, 0), (0.06, 0.006, 0.07), color=color)


def armor(acc, b, zw, tunic, plates_on=True, lo=False):
    """秦俑式甲士的身體：交領長襦（窄袖）與下擺（模擬，及膝）、札甲（甲片、朱色綴繩襯底）與披膊、皮帶與帶鉤、
    行縢與方口履、盆領。lo = 傳令兵的低面數版（無甲片，甲衣以頂點色畫出列）。回傳衣面。"""
    knee = b.pt("calf_l").z
    # 窄袖口開 rim：否則袖口沿前臂回縮，手腕與袖口之間空 2.3~2.5 cm（review hc-polish-r3 第 3 項）。傳令兵（lo）在中遠景、
    # 整個人體減面，不開
    up = upper(b, zw, "narrow", offset=0.022, min_d=0.014, smooth=25, neck=-0.01, rim=not lo)
    body_collider(b)
    n, rows = (28, 6) if lo else (64, 16)
    sk = skirt(b, zw, zw - knee + 0.03, flare=0.32, n=n, rows=rows, frames=80, bending=1.5, seed=3.0)
    clear_colliders()
    put(acc, CLOTH, up, tunic, ratio=0.25 if lo else 0.5)
    put(acc, CLOTH, sk, tunic)
    P = b.part
    z_arm = b.pt("clavicle_l").z - 0.04
    mail = shell(b, lambda v: P[v.index] == "torso" and zw - 0.2 < v.co.z < z_arm + 0.06, 0.045, smooth=20,
                 min_d=0.038)
    # 甲裙（腰以下）罩在長襦下擺外：每個頂點沿水平方向推到下擺外 1.5 cm，再平滑一次
    ss = Surf(sk)
    c0 = (0.0, b.section(zw)[1])
    for _ in range(2):
        for v in mail.verts:
            if v.co.z < zw + 0.02:
                d = Vector((v.co.x - c0[0], v.co.y - c0[1], 0))
                if d.length < 1e-6:
                    continue
                d.normalize()
                h = ss.hit(Vector((c0[0], c0[1], v.co.z)) + d * 0.6, -d)
                if h is not None:
                    r = Vector((h[0].x - c0[0], h[0].y - c0[1], 0)).length + 0.015
                    if Vector((v.co.x - c0[0], v.co.y - c0[1], 0)).length < r:
                        v.co.x, v.co.y = c0[0] + d.x * r, c0[1] + d.y * r
        bmesh.ops.smooth_vert(mail, verts=mail.verts, factor=0.5, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    mail.normal_update()
    if lo:  # 遠看只要甲衣的深色與一列列的綴繩
        put(acc, LAC, mail, lambda p: (0.2, 0.04, 0.025) if (p.z * 16.0) % 1.0 < 0.18 else LACQUER, ratio=0.2)
    else:
        put(acc, CLOTH, mail, (0.2, 0.035, 0.022), ratio=0.5)  # 甲片底下的朱色綴繩（襯）
    surf = Surf(mail, up, sk)
    c = (0.0, b.section(zw)[1])
    if plates_on:  # 甲片只貼甲衣與下擺（射線碰到手臂的衣面會把甲片貼到袖子上）
        plates(acc, Surf(mail), c, zw - 0.19, z_arm + 0.02, 9, 16, (0.07, 0.06, 0.005), LACQUER)
        for s in "lr":
            arm_plates(acc, Surf(up), b, s)
    band(acc, CLOTH, surf, c, zw - 0.015, zw + 0.025, (0.12, 0.08, 0.05), n=24 if lo else 40, rows=1)  # 皮帶
    if not lo:
        p, nrm = surf.onto((0.0, 0.3, zw + 0.005), c, out=0.012)
        tower.bronze_add(acc, tower.box, tuple(p), (0.045, 0.012, 0.024))  # 帶鉤
    leg_wrap(acc, b, knee + 0.04, WRAP, stripe=None if lo else tuple(0.6 * x for x in WRAP))
    shoes(acc, b, SHOE)
    N = b.pt("neck_01")
    tower.lathe(acc, CLOTH, [(0.075, N.z - 0.02), (0.08, N.z + 0.0), (0.07, N.z + 0.03)], n=12 if lo else 20,
                c=(N.x, N.y + 0.005), sy=0.95, cap_top=False, cap_bottom=False, color=tuple(0.8 * x for x in tunic))
    return surf


def soldier_head(acc, b, f, lo=False):
    add_body(acc, b, f, ("head", "neck", "hand"), ratio=0.12 if lo else 0.5)
    bun(acc, f, 1.0)
    if not lo:
        mustache(acc, f)


GUARD_TUNICS = [(0.40, 0.12, 0.08), (0.14, 0.24, 0.14), (0.12, 0.17, 0.28), (0.22, 0.12, 0.22)]


def guard(k):
    """持戟衛士（四人）：右手握戟（戟桿直立在身體右前方；青銅戟頭：刺＋戈），左手垂於體側。"""
    tunic = GUARD_TUNICS[k]
    macro = {"age": [0.4, 0.45, 0.5, 0.42][k], "height": [0.62, 0.66, 0.58, 0.6][k], "muscle": 0.65,
             "weight": [0.55, 0.5, 0.6, 0.52][k]}
    tg = [[("nose-flaring-incr", 0.4)], [("chin-width-incr", 0.4), ("nose-hump-incr", 0.3)],
          [("head-square", 0.4), ("nose-width1-incr", 0.3)], [("chin-prominent-incr", 0.3)]][k]
    gp = Vector((0.27, 0.2, 1.0))

    def pose(rig):
        stance(rig, 0.05)
        grip(rig, "r", gp, (0, 0, 1), (-0.25, 1, 0), (0.7, -0.4, 1.1))
        relax(rig, "l")
    b = human(macro, tg, pose)
    acc = tower.Acc()
    f = Face(b)
    zw = b.pt("spine_01").z
    soldier_head(acc, b, f)
    armor(acc, b, zw, tunic)
    base, top = Vector((gp.x, gp.y, 0.02)), Vector((gp.x, gp.y, 2.9))
    tower.cyl(acc, LAC, base, top, 0.016, 0.014, n=8, color=(0.18, 0.11, 0.06))
    tower.bronze_add(acc, tower.cyl, top, top + Vector((0, 0, 0.3)), 0.028, 0.002, n=8)  # 刺
    tower.bronze_add(acc, tower.beam, top - Vector((0, 0, 0.12)), top + Vector((0, 0.32, -0.08)), 0.012, 0.05)  # 戈
    tower.bronze_add(acc, tower.box, tuple(top - Vector((0, 0, 0.2))), (0.045, 0.045, 0.12))
    return acc


def signal_officer():
    """信號官：甲冑，右手高舉朱色號旗，左手垂於體側。"""
    tunic = (0.40, 0.12, 0.08)
    gp = Vector((0.3, 0.12, 1.98))

    def pose(rig):
        stance(rig, 0.05)
        grip(rig, "r", gp, (0, 0, 1), (-0.3, 1, 0), (0.9, -0.3, 1.5))
        relax(rig, "l")
    b = human({"age": 0.45, "height": 0.6, "muscle": 0.6, "weight": 0.5}, [("nose-point-up", 0.3)], pose)
    acc = tower.Acc()
    f = Face(b)
    zw = b.pt("spine_01").z
    soldier_head(acc, b, f)
    armor(acc, b, zw, tunic)
    base, top = gp - Vector((0, 0, 0.7)), gp + Vector((0, 0, 2.2))
    tower.cyl(acc, LAC, base, top, 0.018, 0.015, n=8, color=(0.18, 0.11, 0.06))
    tower.cloth(acc, "Banner", top - Vector((0, 0, 0.05)), (0.0, 1.25, 0.0), (0, 0, -0.85), 8, 4, 0.12,
                color=(0.55, 0.07, 0.03))
    return acc


# 傘頂（侍從座標）：在皇帝頭頂上方。侍從站在皇帝左後方 (−0.75, −0.75) 並轉 −45° 面向皇帝（figures.py），
# 傘頂即在正前方 0.75·√2 m：桿從胸前正中斜向前上，兩手都握得到（原本面向正北，傘頂在右前方，左手要橫過身前、
# 握點超出臂長 10 cm 以上，review hc-polish 第 3 項）
CANOPY_TOP = Vector((0.0, 0.75 * math.sqrt(2), 3.05))
CANOPY_GRIP = Vector((0.0, 0.34, 1.1))  # 桿經過胸前此點
CANOPY_LOW_Z = 0.85  # 桿底（手持、不著地）：再低會碰到下擺


def canopy_bearer():
    """華蓋侍從：短袍（及膝）、窄袖、行縢；雙手一上一下握長柄（握點依肩位與臂長求得，握不到即丟錯），
    傘蓋撐在皇帝頭頂。"""
    robe_c = (0.18, 0.1, 0.06)
    top, g = CANOPY_TOP, CANOPY_GRIP
    d = (top - g).normalized()
    low = g + d * ((CANOPY_LOW_Z - g.z) / d.z)

    def pose(rig):  # 右手握上段、左手握下段，手肘向外
        stance(rig, 0.05)
        _upd()
        for side, pref, hd, pole in (("r", 0.1, (-0.5, 1, 0), (0.6, -0.2, 0.9)),
                                     ("l", -0.08, (0.5, 1, 0), (-0.6, -0.2, 0.9))):
            S = bone_point(rig, f"upperarm_{side}")
            reach = (bone_point(rig, f"upperarm_{side}", 1) - S).length + \
                (bone_point(rig, f"lowerarm_{side}", 1) - bone_point(rig, f"lowerarm_{side}")).length
            a = d
            h_dir = Vector(hd)
            h_dir = (h_dir - a * h_dir.dot(a)).normalized()
            palm = a.cross(h_dir) * (1 if side == "r" else -1)
            for t in sorted(np.arange(-0.3, 0.41, 0.01), key=lambda t: abs(t - pref)):
                h = g + d * float(t)
                if (h - h_dir * 0.072 - palm * 0.024 - S).length <= 0.95 * reach:
                    break
            else:
                raise RuntimeError(f"華蓋侍從 {side} 手握不到傘柄（臂長 {reach:.3f} m）")
            grip(rig, side, h, d, hd, pole)
    b = human({"age": 0.5, "height": 0.6, "muscle": 0.5, "weight": 0.45}, [("head-oval", 0.3)], pose)
    acc = tower.Acc()
    f = Face(b)
    zw = b.pt("spine_01").z
    add_body(acc, b, f, ("head", "neck", "hand"))
    bun(acc, f, 0.0)
    knee = b.pt("calf_l").z
    up = upper(b, zw, "narrow", offset=0.03, min_d=0.02, smooth=30, rim=True, own=True)
    body_collider(b)
    sk = skirt(b, zw, zw - knee - 0.02, flare=0.35, n=64, rows=16, frames=80, bending=1.2, seed=4.0)
    clear_colliders()
    put(acc, CLOTH, up, robe_c, ratio=0.5)
    put(acc, CLOTH, sk, robe_c)
    surf = Surf(up, sk)
    collar(acc, CLOTH, surf, b, tuple(0.6 * x for x in robe_c), width=0.04)
    band(acc, CLOTH, surf, (0.0, b.section(zw)[1]), zw - 0.015, zw + 0.025, HAIR, rows=1)
    leg_wrap(acc, b, knee + 0.04, WRAP, stripe=tuple(0.6 * x for x in WRAP))
    shoes(acc, b, SHOE)
    tower.cyl(acc, LAC, low, top, 0.022, 0.02, n=8, color=(0.25, 0.04, 0.02))
    canopy(acc, top, d)
    return acc


def canopy(acc, top, pole, R=1.3, ribs=16):
    """華蓋（top = 頂心、pole = 柄的方向）：黑色蓋面由頂向外下斜，骨間的布略往下凹、外緣在骨間略內縮成波狀；
    朱漆傘骨與撐桿；朱色垂簷（縱褶、上下鑲金邊、下緣在骨間下垂成弧）；骨尖垂流蘇；頂上金色寶頂。"""
    cx, cy, zt = top.x, top.y, top.z
    zr = zt - 0.32
    prof = [(R, zr), (0.95, zt - 0.2), (0.6, zt - 0.11), (0.25, zt - 0.03), (0.0, zt)]
    pr, pz = [r for r, _ in reversed(prof)], [z for _, z in reversed(prof)]

    def sag(x, y, z):
        dx, dy = x - cx, y - cy
        rr = math.hypot(dx, dy)
        if rr < 1e-6:
            return (x, y, z)
        fr = (math.atan2(dy, dx) * ribs / (2 * math.pi)) % 1.0
        s = math.sin(math.pi * fr) * rr / R
        k = 1 - 0.035 * s * (rr / R) ** 2
        return (cx + dx * k, cy + dy * k, z - 0.045 * s)

    tower.lathe(acc, "Banner", prof, n=ribs * 4, c=(cx, cy), cap_bottom=False, warp=sag, color=(0.03, 0.025, 0.025))
    runner = top - pole * 0.6
    for j in range(ribs):
        a = 2 * math.pi * j / ribs
        ca, sa = math.cos(a), math.sin(a)
        rib = [Vector((cx + ca * r, cy + sa * r, float(np.interp(r, pr, pz)) - 0.012)) for r in (0.05, 0.3, 0.6, 0.95)]
        rib += [Vector((cx + ca * R, cy + sa * R, zr - 0.01)), Vector((cx + ca * (R + 0.06), cy + sa * (R + 0.06), zr))]
        tower.sweep(acc, LAC, rib, [0.008] * 6, [0.008] * 6, n=4, color=(0.25, 0.04, 0.02))
        tower.cyl(acc, LAC, runner, rib[2], 0.005, 0.005, n=4, caps=False, color=(0.25, 0.04, 0.02))
        tip = rib[-1]
        tower.cyl(acc, CLOTH, tip, tip - Vector((0, 0, 0.11)), 0.003, 0.003, n=4, caps=False, color=VERMILION)
        tower.ellipsoid(acc, CLOTH, tip - Vector((0, 0, 0.125)), (0.014, 0.014, 0.018), u=6, v=4, color=GOLD)
        tower.cyl(acc, CLOTH, tip - Vector((0, 0, 0.14)), tip - Vector((0, 0, 0.3)), 0.01, 0.022, n=8,
                  color=VERMILION)
    rows = [0.285, 0.27, 0.255, 0.24, 0.232, 0.17, 0.09, 0.038, 0.03, 0.02, 0.0]
    M = ribs * 8
    pts, cols = [], []
    for v in rows:
        for i in range(M):
            a = 2 * math.pi * i / M
            hang = 0.045 * math.sin(math.pi * (i % 8) / 8) * v / 0.285
            r = (R + 0.006 + 0.03 * v) * (1 + 0.025 * v / 0.285 * math.sin(32 * a))
            pts.append((cx + math.cos(a) * r, cy + math.sin(a) * r, zr - v - hang))
            cols.append(GOLD if v < 0.03 or 0.24 <= v <= 0.27 else VERMILION)
    acc.add("Banner", pts, tower._grid_faces(len(rows), M, ccw=True), smooth=True, color=cols)
    tower.lathe(acc, "Banner", [(0.06, zt), (0.04, zt + 0.15), (0.0, zt + 0.2)], n=10, c=(cx, cy), color=GOLD)


def cuffs(acc, b, color, r=0.055, length=0.1, sides="lr"):
    """袖口反摺（外套、西裝的袖口）：手腕上方一段圓筒。"""
    for s in sides:
        W, E = b.pt(f"hand_{s}"), b.pt(f"lowerarm_{s}")
        d = (W - E).normalized()
        tower.cyl(acc, CLOTH, W - d * length, W - d * 0.008, r * 0.95, r, n=16, color=color)


def newton():
    """牛頓（原著：也在台上）：及膝外套（justaucorps，大反摺袖口）、背心與鈕扣、白領巾、馬褲、白長襪、
    方頭鞋與銅扣、及肩長捲假髮；不留鬍。右手向前攤開比劃。"""
    coat, vest, linen = (0.09, 0.055, 0.035), (0.25, 0.17, 0.08), (0.72, 0.7, 0.64)
    wig = (0.72, 0.7, 0.66)

    def pose(rig):
        stance(rig, 0.03)
        arm_ik(rig, "r", (0.2, 0.26, 1.05), (0.55, -0.3, 1.0), (-0.15, 1, 0.2), (-0.2, 0.1, 1))
        curl(rig, "r", (0.25, 0.3, 0.2), thumb=(0.1, 0.1, 0.1))
        relax(rig, "l")
    b = human({"age": 0.72, "height": 0.5, "muscle": 0.4, "weight": 0.55, "race": {"asian": 0.0, "african": 0.0,
               "caucasian": 1.0}}, [("nose-scale-vert-incr", 0.5), ("nose-hump-incr", 0.4), ("chin-prominent-incr", 0.3)],
              pose)
    acc = tower.Acc()
    f = Face(b)
    zw = b.pt("spine_01").z
    skin = (0.5, 0.33, 0.24)
    add_body(acc, b, f, ("head", "neck", "hand"), skin=skin, hair=wig, hair_lift=0.012, brows=True)
    knee = b.pt("calf_l").z
    up = upper(b, zw, "narrow", offset=0.03, min_d=0.02, smooth=30)

    def coat_c(p):
        if p.y > 0.02 and abs(p.x) < 0.075 - 0.25 * max(0.0, p.z - 1.3) and zw - 0.05 < p.z < 1.42:
            return vest
        return coat
    body_collider(b)
    sk = skirt(b, zw, zw - knee + 0.02, flare=0.45, n=64, rows=18, frames=80, bending=1.5, seed=5.0)
    clear_colliders()
    put(acc, CLOTH, up, coat_c, ratio=0.5)
    put(acc, CLOTH, sk, coat)
    for k in range(6):
        p, nrm = Surf(up).onto((0.03, 0.3, zw + 0.02 + 0.06 * k), (0, b.section(zw)[1]), out=0.004)
        tower.bronze_add(acc, tower.ellipsoid, tuple(p), (0.008, 0.008, 0.008), u=8, v=4)
    cuffs(acc, b, linen, r=0.06, length=0.11)
    N = b.pt("neck_01")
    tower.lathe(acc, CLOTH, [(0.062, N.z - 0.01), (0.065, N.z + 0.02), (0.058, N.z + 0.045)], n=20,
                c=(N.x, N.y + 0.005), cap_top=False, cap_bottom=False, color=(0.85, 0.84, 0.8))  # 領巾
    tower.box(acc, CLOTH, (0, N.y + 0.075, N.z - 0.03), (0.05, 0.02, 0.08), color=(0.85, 0.84, 0.8))
    leg_wrap(acc, b, knee + 0.06, linen, offset=0.01)  # 白長襪
    shoes(acc, b, HAIR, mat=LAC)
    for s in (1, -1):  # 及肩長捲假髮：兩側各三串、後面兩串，自太陽穴垂到肩
        for k in range(4 if s else 0):
            x0 = s * (f.half_w - 0.005 - 0.012 * k)
            y0 = f.eye.y - 0.06 - 0.03 * k
            path = [(x0 + s * 0.01 * math.sin(j * 1.7), y0 + 0.005 * math.cos(j * 1.7), f.eye.z + 0.03 - 0.045 * j)
                    for j in range(6)]
            tower.sweep(acc, SKIN_M, path, [0.022, 0.026, 0.028, 0.028, 0.026, 0.02], [0.022, 0.026, 0.028, 0.028,
                                                                                         0.026, 0.02], n=10,
                        color=wig)
    for x in (-0.04, 0.04):
        path = [(x + 0.008 * math.sin(j * 1.5), f.back + 0.01, f.eye.z + 0.02 - 0.045 * j) for j in range(6)]
        tower.sweep(acc, SKIN_M, path, [0.03] * 6, [0.024] * 6, n=10, color=wig)
    return acc


def von_neumann():
    """馮·諾伊曼：1950 年代深灰西裝（單排釦、短下擺）、白襯衫與深色領帶、西褲、黑皮鞋、往後梳的短髮；不留鬍。
    右手抬起比劃。"""
    suit = (0.11, 0.11, 0.12)

    def pose(rig):
        stance(rig, 0.04)
        arm_ik(rig, "r", (0.19, 0.27, 1.18), (0.55, -0.25, 1.0), (-0.25, 1, 0.45), (-0.1, -0.2, 1))
        curl(rig, "r", (0.3, 0.4, 0.3), thumb=(0.15, 0.15, 0.1))
        relax(rig, "l")
    b = human({"age": 0.55, "height": 0.48, "muscle": 0.45, "weight": 0.68, "race": {"asian": 0.0, "african": 0.0,
               "caucasian": 1.0}}, [("head-round", 0.5), ("chin-width-incr", 0.3), ("nose-width1-incr", 0.3)], pose)
    acc = tower.Acc()
    f = Face(b)
    zw = b.pt("spine_01").z
    add_body(acc, b, f, ("head", "neck", "hand"), skin=(0.5, 0.33, 0.24), hair=(0.07, 0.05, 0.04), hair_lift=0.006)
    up = upper(b, zw, "narrow", offset=0.04, min_d=0.03, smooth=40, rim=True)
    N = b.pt("neck_01")

    def jacket(p):
        if p.y > 0.02 and p.z > 1.12:
            w = 0.07 * (p.z - 1.12) / (N.z - 1.12)
            if abs(p.x) < 0.012 and p.z < N.z - 0.03:
                return (0.12, 0.03, 0.03)  # 領帶
            if abs(p.x) < w + 0.012:
                return (0.8, 0.8, 0.78)  # 襯衫
        return suit
    P = b.part
    pants = shell(b, lambda v: P[v.index] in ("thigh", "calf") and v.co.z > 0.06, 0.03, smooth=30, min_d=0.02, rim=True)
    body_collider(b)
    sk = skirt(b, zw + 0.02, 0.3, flare=0.22, scale=1.2, n=56, rows=8, frames=60, bending=3.0, seed=6.0)
    clear_colliders()
    put(acc, CLOTH, up, jacket, ratio=0.5)
    put(acc, CLOTH, sk, suit)
    put(acc, CLOTH, pants, suit, ratio=0.5)
    cuffs(acc, b, (0.8, 0.8, 0.78), r=0.045, length=0.03)
    shoes(acc, b, HAIR, mat=LAC)
    return acc


MESSENGER_TRIS = 1100  # 傳令兵 254 人＋旗手 16 人，每人約 1.1k 三角形（城樓人物合計預算見 figures.py）
PART_OFFSET = {"torso": 0.03, "uarm": 0.02, "farm": 0.018, "thigh": 0.02, "calf": 0.014, "foot": 0.01}


def messenger(pose_name, tunic):
    """傳令兵、旗手（低面數，遠看用）：整個人體依部位外推（軀幹、手臂＝長襦，小腿＝行縢，腳＝鞋）並上色後減面，
    再加低面數的下擺、甲衣與髮髻。兩手各持一面旗（左白右黑）：pose_name = rest（兩手垂旗）、W／B（舉白／黑旗）、
    flag（旗手：左手扶大旗旗桿）。旗桿與旗面由 tower.build_messengers 另加。
    （分開的薄殼直接減面會破成碎片，體素重建也會丟掉薄殼，故以封閉的人體為底。）"""
    def pose(rig):
        stance(rig, 0.05)
        for s, key in (("l", "W"), ("r", "B")):
            x = -0.29 if s == "l" else 0.29
            if pose_name == key:
                grip(rig, s, (x * 0.9, 0.12, 1.95), (0, 0, 1), (-x, 1, 0), (x * 3, -0.3, 1.4))
            elif pose_name == "flag" and s == "l":
                grip(rig, s, FLAG_POLE + Vector((0, 0, 1.25)), (0, 0, 1), (0.4, 1, 0), (-0.9, -0.4, 1.1))
            elif pose_name == "flag":
                relax(rig, s)
            else:
                grip(rig, s, (x, 0.04, 0.8), (0, 0, 1), (0, 1, 0), (x * 3, -0.5, 1.0), curl_amt=1.4)
    b = human({"age": 0.4, "height": 0.6, "muscle": 0.6, "weight": 0.5}, [], pose)
    f = Face(b)
    zw = b.pt("spine_01").z
    knee = b.pt("calf_l").z
    col, _ = skin_color(b, f)
    bm = b.bm.copy()
    bm.verts.index_update()
    reg = bm.verts.layers.int["region"]
    bm.verts.ensure_lookup_table()
    src = b.bm
    src.verts.ensure_lookup_table()
    cols = []
    for v in bm.verts:
        p = b.part[v.index]
        off = PART_OFFSET.get(p, 0.0)
        if p in ("torso", "uarm") and v.co.z < zw - 0.12:
            off = 0.02
        v.co += src.verts[v.index].normal * off
        cols.append(tunic if p in ("torso", "uarm", "farm", "thigh") else WRAP if p == "calf" else
                    SHOE if p == "foot" else col[v.index])
    drop = [v for v in bm.verts if v[reg] == 4]
    keep_i = [v.index for v in bm.verts if v[reg] != 4]
    bmesh.ops.delete(bm, geom=drop, context="VERTS")
    cols = [cols[i] for i in keep_i]
    bm.verts.index_update()
    pts = [v.co.copy() for v in bm.verts]
    faces = [tuple(v.index for v in fc.verts) for fc in bm.faces]
    bm.free()
    acc = tower.Acc()
    pts, faces, cols = decimate(pts, faces, cols, 750 / (2 * len(faces)))
    seen = set()
    faces = [fc for fc in faces if len(set(fc)) == len(fc) and not (frozenset(fc) in seen or seen.add(frozenset(fc)))]
    # 各部位外推量不同，手臂與軀幹互相穿插：埋在人體內的面（沿法線射出的射線穿過人體奇數次）看不見，刪掉
    tree = BVHTree.FromPolygons(pts, faces)
    hidden = set()
    for k, fc in enumerate(faces):
        a, b2, c2 = (Vector(pts[i]) for i in fc[:3])
        n = (b2 - a).cross(c2 - a)
        if n.length < 1e-12:
            continue
        d = (n.normalized() + Vector((1.3e-3, 0.7e-3, -0.9e-3))).normalized()
        o = sum((Vector(pts[i]) for i in fc), Vector()) / len(fc) + d * 1e-5
        hits = 0
        while True:
            loc, _, idx, _ = tree.ray_cast(o, d)
            if loc is None:
                break
            if idx != k:
                hits += 1
            o = loc + d * 1e-5
        if hits % 2:
            hidden.add(k)
    faces = [fc for k, fc in enumerate(faces) if k not in hidden]
    # 衣服部位（長襦、行縢、鞋的顏色）的面歸布料材質，其餘（臉、手、頭髮）歸皮膚材質：照片材質依材質名套用
    cloth_c = [tunic, WRAP, SHOE]
    is_cloth = [min(sum((a - b) ** 2 for a, b in zip(c, q)) for q in cloth_c) < 1e-4 for c in cols]
    for mat, want in ((CLOTH, True), (SKIN_M, False)):
        sub = [fc for fc in faces if (sum(is_cloth[i] for i in fc) * 2 > len(fc)) == want]
        used = sorted({i for fc in sub for i in fc})
        k = {i: j for j, i in enumerate(used)}
        acc.add(mat, [pts[i] for i in used], [tuple(k[i] for i in fc) for fc in sub], color=[cols[i] for i in used],
                smooth=True)
    # 下擺（及膝）與甲衣：依軀幹截面的低面數環
    cx, cy, ax, ay = b.section(zw)
    tower.lathe(acc, CLOTH, [(1.32, knee + 0.02), (1.25, knee + 0.15), (1.12, zw - 0.12), (1.02, zw)], n=18,
                c=(cx, cy), sx=ax, sy=ay, fold=(9, 0.05, zw), cap_top=False, cap_bottom=False, color=tunic)
    z_arm = b.pt("clavicle_l").z - 0.04
    prof = []
    for z in np.linspace(zw - 0.16, z_arm, 5):
        _, yy, sx, sy = b.section(z)
        prof.append((z, yy, sx + 0.05, sy + 0.05))
    rings = [[(cx + math.cos(2 * math.pi * i / 16) * sx, yy + math.sin(2 * math.pi * i / 16) * sy, z)
              for i in range(16)] for z, yy, sx, sy in reversed(prof)]
    mail = tube(rings)
    put(acc, LAC, mail, lambda p: (0.2, 0.04, 0.025) if (p.z * 16.0) % 1.0 < 0.2 else LACQUER)
    c = f.eye + Vector((0.055, -0.035, f.crown - f.eye.z - 0.005))
    tower.ellipsoid(acc, SKIN_M, tuple(c), (0.035, 0.035, 0.03), u=6, v=4, color=HAIR)  # 右側髮髻
    return acc


FLAG_POLE = Vector((-0.35, 0.15, 0.0))  # 旗手的大旗旗桿（人物座標；tower.build_messengers 同值）


ROLES = {"emperor": emperor, "official0": lambda: official(0), "official1": lambda: official(1),
         "official2": lambda: official(2), "canopy_bearer": canopy_bearer, "signal_officer": signal_officer,
         "newton": newton, "von_neumann": von_neumann}
ROLES.update({f"guard{k}": (lambda k=k: guard(k)) for k in range(4)})
ROLES.update({f"messenger_{p}{k}": (lambda p=p, k=k: messenger(p, GUARD_TUNICS[k])) for p in ("rest", "W", "B")
              for k in range(4)})
ROLES["flag_bearer"] = lambda: messenger("flag", GUARD_TUNICS[0])


# ---------------------------------------------------------------- 預覽與輸出
def acc_objects(acc, prefix):
    """把 tower.Acc 的各材質 bmesh 轉成物件（預覽用；不釋放 bmesh）。"""
    objs = []
    for mat, (bm, _, colr) in acc.parts.items():
        me = bpy.data.meshes.new(f"{prefix}{mat}")
        bm.to_mesh(me)
        if colr is None:
            attr = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
            c = {"Bronze": (0.56, 0.37, 0.18), "Banner": (0.5, 0.1, 0.05)}.get(mat, (0.5, 0.5, 0.5))
            for d in attr.data:
                d.color = (*c, 1.0)
        me.color_attributes.active_color = me.color_attributes[0]
        o = bpy.data.objects.new(f"{prefix}{mat}", me)
        bpy.context.scene.collection.objects.link(o)
        objs.append(o)
    return objs


def tris(acc):
    return {m: sum(len(f.verts) - 2 for f in bm.faces) for m, (bm, _, _) in acc.parts.items()}


def save(name, acc):
    """存成 npz：每種材質 verts (N×3)、colors (N×3)、faces（扁平索引）、face_len、smooth。"""
    OUT.mkdir(parents=True, exist_ok=True)
    data = {}
    for mat, (bm, _, colr) in acc.parts.items():
        bm.verts.index_update()
        data[f"{mat}/verts"] = np.array([v.co[:] for v in bm.verts], np.float32)
        data[f"{mat}/colors"] = np.array([v[colr][:3] for v in bm.verts] if colr else
                                         [(1.0, 1.0, 1.0)] * len(bm.verts), np.float32)
        data[f"{mat}/faces"] = np.array([v.index for f in bm.faces for v in f.verts], np.int32)
        data[f"{mat}/face_len"] = np.array([len(f.verts) for f in bm.faces], np.int8)
        data[f"{mat}/smooth"] = np.array([f.smooth for f in bm.faces], np.bool_)
    np.savez_compressed(OUT / f"{name}.npz", **data)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--preview", default="")
    a = ap.parse_args(argv)
    names = a.only.split(",") if a.only else list(ROLES)
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    for name in names:
        acc = ROLES[name]()
        t = tris(acc)
        print(f"=== {name}: {sum(t.values())} triangles {t} ===")
        save(name, acc)
        if a.preview:
            objs = acc_objects(acc, name)
            preview(objs, f"{a.preview}/{name}", views=((0.3, 3.0, 1.35), (2.2, 2.0, 1.2), (-1.4, -2.6, 1.3),
                                                        (0.15, 0.9, 1.6)), target=(0, 0, 0.95))
            for o in objs:
                me = o.data
                bpy.data.objects.remove(o)
                bpy.data.meshes.remove(me)


if __name__ == "__main__":
    main()
