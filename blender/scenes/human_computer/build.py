"""三體遊戲・人列計算機：秦始皇的三千萬大軍組成計算機，士兵舉黑白旗運算。

場景為依小說文字自行設計（不參考任何改編作品的美術）。本腳本建出：
  - 秦兵模型（近景 LOD0／中景 LOD1），身體與「左臂＋白旗」「右臂＋黑旗」分開，網頁端依每名士兵的狀態舉旗；
    頂點屬性 _part（部位編號，對應 PALETTE）與 _seg（0 = 隨肩旋轉的手臂，1 = 隨手移動的旗桿與旗面）
  - 觀陣台（夯土台＋木構亭＋黑旗）、地面、預覽用的一小塊方陣（Geometry Nodes 實例）
用法：
  blender --background --factory-startup --python blender/scenes/human_computer/build.py -- [--preview] [--percent 50]
場景存成 renders/human_computer.blend；--preview 另算觀陣台視角與陣中視角兩張預覽圖。
座標：Blender Z 向上；士兵面向 -Y（觀陣台在方陣南側）。格子 (i, j) 的中心 x = -HALF + (i + 0.5)·SPACING，
y = -HALF + (j + 0.5)·SPACING，j = 0 是最南（最靠近觀陣台）的一排。
"""

import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # blender/
from common.geometry import box  # noqa: E402
from common.nodes import NodeKit  # noqa: E402
from common.paths import ROOT  # noqa: E402

# ---------------------------------------------------------------- 方陣尺寸（網頁端讀 meta.json 共用）
SPACING = 1.2  # 士兵間距 [m]：肩寬 ~0.5 m＋舉旗揮動空間
N_SIDE = 5400  # 每邊人數：5400² ≈ 2916 萬人（原著「三千萬」）
HALF = N_SIDE * SPACING / 2  # 3240 m：方陣是 6.48 km 見方
MODULE = 290  # 部件 290 格見方＋AISLE 格寬的通道（12 m）：週期 300 格，每邊恰好 18 個部件
AISLE = 10
PLATFORM = {"center": (0.0, -HALF - 55.0), "size": (70.0, 40.0), "height": 24.0}

# 部位編號 → (顏色, 粗糙度)。戰袍顏色依士兵隨機取 TUNICS 之一（秦俑出土彩繪的常見色）
PALETTE = {
    0: ((0.50, 0.33, 0.24), 0.6),   # 皮膚
    1: ((0.45, 0.10, 0.07), 0.85),  # 戰袍（實際顏色見 TUNICS）
    2: ((0.035, 0.03, 0.028), 0.35),  # 漆皮甲
    3: ((0.30, 0.20, 0.11), 0.6),   # 旗桿
    4: ((0.82, 0.80, 0.74), 0.9),   # 白旗
    5: ((0.018, 0.018, 0.02), 0.9),  # 黑旗
    6: ((0.02, 0.016, 0.014), 0.5),  # 髮髻
    7: ((0.16, 0.14, 0.12), 0.9),   # 綁腿與鞋
    8: ((0.42, 0.07, 0.05), 0.7),   # 甲片綴繩與腰帶（朱紅）
}
TUNICS = [(0.40, 0.12, 0.08), (0.14, 0.24, 0.14), (0.22, 0.12, 0.22), (0.12, 0.17, 0.28)]

# 舉旗動作（網頁端在 vertex shader 重現）：手臂繞肩膀的 X 軸轉 ARM_RAISE；旗桿跟著手移動、再前傾 POLE_TILT
SHOULDER_X, SHOULDER_Z = 0.27, 1.38
HAND = (0.29, 0.0, 0.78)  # 左手（白旗）靜止位置；右手（黑旗）x 取負
ARM_RAISE = math.radians(-150)
POLE_TILT = math.radians(15)
FURL = 0.1  # 放下的旗收捲成窄條（旗面寬度 × FURL），每名士兵只展開舉起的那面旗：一人一個位元，畫面乾淨
# 旗面：旗桿 +X 側 x0..x1（兩面旗都朝 +X 飄＝風從西來；白旗在左手 +X 側，故與東鄰的黑旗相距 2 cm、不重疊）、
# 高度 z0..z1（靜止姿勢）
FLAG = {"x0": 0.02, "x1": 0.6, "z0": 1.72, "z1": 2.28}

SUN_ELEV, SUN_AZIM = math.radians(22), math.radians(240)  # 恆紀元午後：太陽在西南偏西，側光照亮方陣
SUN_LIGHT, SKY_STRENGTH = 4.0, 0.04  # 與亂紀元恆紀元段一致（flux = 1）


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--percent", type=int, default=50)
    ap.add_argument("--samples", type=int, default=16)
    return ap.parse_args(argv)


# ---------------------------------------------------------------- 低多邊形人體
class Builder:
    """以 bmesh 基本形體組合網格，每個頂點帶 _part / _seg 屬性。"""

    def __init__(self):
        self.bm = bmesh.new()
        self.part = self.bm.verts.layers.float.new("_part")
        self.seg = self.bm.verts.layers.float.new("_seg")

    def _tag(self, geom, part, seg, smooth):
        verts = [g for g in geom if isinstance(g, bmesh.types.BMVert)]
        for v in verts:
            v[self.part], v[self.seg] = float(part), float(seg)
        for f in {f for v in verts for f in v.link_faces}:
            f.smooth = smooth

    def cyl(self, p0, p1, r0, r1, part, seg=0, n=8, sx=1.0, smooth=True):
        """p0→p1 的錐台；sx 為 X 方向相對 Y 的縮放（壓扁的軀幹）。"""
        p0, p1 = Vector(p0), Vector(p1)
        d = p1 - p0
        rot = d.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
        m = Matrix.Translation((p0 + p1) / 2) @ rot @ Matrix.Diagonal((sx, 1.0, 1.0, 1.0))
        g = bmesh.ops.create_cone(self.bm, cap_ends=True, cap_tris=False, segments=n, radius1=r0, radius2=r1,
                                  depth=d.length, matrix=m)
        self._tag(g["verts"], part, seg, smooth)

    def sphere(self, c, r, part, seg=0, scale=(1, 1, 1), u=10, v=6):
        m = Matrix.Translation(c) @ Matrix.Diagonal((*scale, 1.0))
        g = bmesh.ops.create_uvsphere(self.bm, u_segments=u, v_segments=v, radius=r, matrix=m)
        self._tag(g["verts"], part, seg, True)

    def cube(self, c, size, part, seg=0):
        m = Matrix.Translation(c) @ Matrix.Diagonal((*size, 1.0))
        g = bmesh.ops.create_cube(self.bm, size=1.0, matrix=m)
        self._tag(g["verts"], part, seg, False)

    def flag(self, x0, x1, z0, z1, part, nx=6, nz=3):
        """垂直旗面（XZ 平面），細分讓網頁端能做飄動。"""
        g = bmesh.ops.create_grid(self.bm, x_segments=nx, y_segments=nz, size=0.5,
                                  matrix=Matrix.Translation(((x0 + x1) / 2, 0, (z0 + z1) / 2))
                                  @ Matrix.Rotation(math.pi / 2, 4, "X")
                                  @ Matrix.Diagonal((x1 - x0, z1 - z0, 1.0, 1.0)))
        self._tag(g["verts"], part, 1, False)

    def mesh(self, name):
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        return me


def soldier_body(lod):
    b = Builder()
    hi = lod == 0
    n = 10 if hi else 6
    for s in (1, -1):  # 腿、鞋
        b.cube((s * 0.11, -0.04, 0.04), (0.11, 0.26, 0.08), 7)
        b.cyl((s * 0.11, 0, 0.08), (s * 0.10, 0, 0.56), 0.07, 0.085, 7, n=n // 2 + 2)
    b.cyl((0, 0, 0.45), (0, 0, 1.0), 0.27, 0.2, 1, n=n + 2)  # 戰袍下擺
    b.cyl((0, 0, 0.8), (0, 0, 1.02), 0.255, 0.225, 2, n=n + 2)  # 甲裙
    b.cyl((0, 0, 0.98), (0, 0, 1.43), 0.21, 0.235, 2, n=n, sx=1.0 / 0.72)  # 胸甲（前後扁）
    if hi:
        b.cyl((0, 0, 0.99), (0, 0, 1.04), 0.225, 0.225, 8, n=n + 2)  # 腰帶
        for z in (1.12, 1.22, 1.32):  # 甲片的橫向綴繩
            b.cyl((0, 0, z), (0, 0, z + 0.012), 0.228, 0.232, 8, n=n, sx=1.0 / 0.72)
        for s in (1, -1):  # 披膊
            b.sphere((s * 0.25, 0, 1.38), 0.095, 2, scale=(1.0, 0.9, 0.7), u=8, v=5)
    b.cyl((0, 0, 1.42), (0, 0, 1.52), 0.05, 0.05, 0, n=6)  # 頸
    b.sphere((0, -0.005, 1.61), 0.11, 0, scale=(0.88, 1.0, 1.1), u=18 if hi else 8, v=10 if hi else 5)  # 頭
    b.sphere((0, 0.018, 1.635), 0.112, 6, scale=(0.9, 0.95, 1.0), u=16 if hi else 6, v=9 if hi else 4)  # 頭髮（偏後上方）
    if hi:
        b.sphere((-0.055, 0.02, 1.735), 0.045, 6, u=8, v=5)  # 右側髮髻（秦俑式）
    return b.mesh(f"SoldierBody_L{lod}")


def soldier_arm(side, lod):
    """side = +1 左臂（白旗），-1 右臂（黑旗）。旗桿與旗面標 _seg = 1。"""
    b = Builder()
    hi = lod == 0
    n = 8 if hi else 4
    sx = side * SHOULDER_X
    hx = side * HAND[0]
    b.cyl((sx, 0, SHOULDER_Z), (side * 0.29, 0, 1.08), 0.062, 0.055, 1, n=n)  # 上臂（袖）
    b.cyl((side * 0.29, 0, 1.08), (hx, 0, HAND[2] + 0.03), 0.05, 0.044, 1, n=n)  # 前臂
    if hi:
        b.sphere((hx, 0, HAND[2]), 0.045, 0, u=8, v=5)  # 手
    b.cyl((hx, 0, 0.15), (hx, 0, 2.32), 0.018, 0.016, 3, seg=1, n=6 if hi else 3)  # 旗桿
    part = 4 if side > 0 else 5
    b.flag(hx + FLAG["x0"], hx + FLAG["x1"], FLAG["z0"], FLAG["z1"], part,
           nx=6 if hi else 2, nz=3 if hi else 1)
    return b.mesh(f"SoldierArm{'W' if side > 0 else 'B'}_L{lod}")


def pose(me, r):
    """回傳 me 的複本，擺出舉旗程度 r ∈ [0, 1] 的姿勢（與網頁端 vertex shader 相同的變換）：
    手臂繞肩轉 ARM_RAISE·r；旗桿隨手移動並前傾 POLE_TILT·r；旗面寬度 mix(FURL, 1, r)。"""
    me = me.copy()
    side = 1 if me.name.startswith("SoldierArmW") else -1
    pivot = Vector((side * SHOULDER_X, 0, SHOULDER_Z))
    hand = Vector((side * HAND[0], HAND[1], HAND[2]))
    r_arm = Matrix.Rotation(ARM_RAISE * r, 3, "X")
    r_pole = Matrix.Rotation(POLE_TILT * r, 3, "X")
    hand_new = pivot + r_arm @ (hand - pivot)
    furl = FURL + (1 - FURL) * r
    seg = me.attributes["_seg"].data
    part = me.attributes["_part"].data
    for v, s, p in zip(me.vertices, seg, part):
        if s.value < 0.5:
            v.co = pivot + r_arm @ (v.co - pivot)
            continue
        co = v.co.copy()
        if p.value > 3.5:  # 旗面：以旗桿為軸收捲
            x0 = hand.x + FLAG["x0"]
            co.x = x0 + (co.x - x0) * furl
        v.co = hand_new + r_pole @ (co - hand)
    return me


def soldier_material():
    """依 _part 屬性查表上色；戰袍依實例隨機取色（網頁端以同一張表重建）。"""
    mat = bpy.data.materials.new("Soldier")
    nt = mat.node_tree
    k = NodeKit(nt)
    N, L = k.N, k.L
    bsdf = N["Principled BSDF"]
    attr = N.new("ShaderNodeAttribute")
    attr.attribute_name = "_part"
    norm = N.new("ShaderNodeMath")
    norm.operation = "DIVIDE"
    L.new(attr.outputs["Fac"], norm.inputs[0])
    norm.inputs[1].default_value = 10.0

    def ramp(fac, stops):
        """CONSTANT 色帶；stops = [(位置, rgb)]。元素在設定位置時會重新排序，故每個都以最終位置建立。"""
        r = N.new("ShaderNodeValToRGB")
        r.color_ramp.interpolation = "CONSTANT"
        els = r.color_ramp.elements
        while len(els) > 1:
            els.remove(els[-1])
        els[0].position, els[0].color = stops[0][0], (*stops[0][1], 1)
        for pos, rgb in stops[1:]:
            els.new(pos).color = (*rgb, 1)
        L.new(fac, r.inputs["Fac"])
        return r.outputs["Color"]

    def table(values):
        stops = [((pid - 0.5) / 10 if pid else 0.0, v if isinstance(v, tuple) else (v, v, v))
                 for pid, v in sorted(values.items())]
        return ramp(norm.outputs[0], stops)

    color = table({p: c for p, (c, _) in PALETTE.items()})
    rough = table({p: r for p, (_, r) in PALETTE.items()})
    rnd = N.new("ShaderNodeObjectInfo").outputs["Random"]
    tunic = ramp(rnd, [(i / len(TUNICS), c) for i, c in enumerate(TUNICS)])
    is_tunic = N.new("ShaderNodeMath")
    is_tunic.operation = "COMPARE"
    L.new(attr.outputs["Fac"], is_tunic.inputs[0])
    is_tunic.inputs[1].default_value = 1.0
    is_tunic.inputs[2].default_value = 0.5
    L.new(k.mix(is_tunic.outputs[0], color, tunic), bsdf.inputs["Base Color"])
    L.new(rough, bsdf.inputs["Roughness"])
    return mat


# ---------------------------------------------------------------- 觀陣台
def pbr_material(name, tex_id, size, normal_strength=1.0):
    """照片貼圖直接接 Principled BSDF（glTF 匯出器可原樣輸出，網頁端不必重寫材質）。"""
    mat = bpy.data.materials.new(name)
    k = NodeKit(mat.node_tree)
    bsdf = k.N["Principled BSDF"]
    color, rough, nor = k.pbr(tex_id, k.uv_tile(size))
    k.L.new(color, bsdf.inputs["Base Color"])
    k.L.new(rough, bsdf.inputs["Roughness"])
    k.L.new(k.normal_map(nor, normal_strength), bsdf.inputs["Normal"])
    return mat


def battered(name, size, z0, top_scale, mat, parent):
    """夯土台：上窄下寬的梯形台（收分），UV 依法線主軸投影（公尺）。"""
    o = box(name, size, (0, 0, z0 + size[2] / 2), mat, parent, bevel=0.3)
    for v in o.data.vertices:
        if v.co.z > 0:
            v.co.x *= top_scale
            v.co.y *= top_scale
    return o


def build_platform():
    cx, cy = PLATFORM["center"]
    W, D = PLATFORM["size"]
    H = PLATFORM["height"]
    root = bpy.data.objects.new("Platform", None)
    bpy.context.scene.collection.objects.link(root)
    root.location = (cx, cy, 0)
    earth = pbr_material("RammedEarth", "excavated_soil_wall", 2.0)
    wood = pbr_material("Wood", "dark_wood", 2.0)
    roof = pbr_material("RoofTiles", "clay_roof_tiles_02", 2.5)
    battered("PlatformBase", (W, D, H), 0.0, 0.9, earth, root)
    # 南側階梯：每階 0.3 m 高、0.5 m 深
    steps = int(H / 0.3)
    for i in range(steps):
        box(f"PlatformStep{i:02d}", (10.0, 0.5, 0.3 * (i + 1)), (0, -D / 2 - 0.5 * (steps - i) + 0.25,
            0.15 * (i + 1)), earth, root)
    # 台頂木構亭：6×3 根柱、橫樑、四坡屋頂
    top = H
    for ix in range(6):
        for iy in range(3):
            x, y = -15 + ix * 6.0, -5 + iy * 5.0
            box(f"PlatformColumn{ix}{iy}", (0.55, 0.55, 7.0), (x, y, top + 3.5), wood, root)
    box("PlatformBeamN", (32, 0.7, 0.8), (0, 5, top + 7.4), wood, root)
    box("PlatformBeamS", (32, 0.7, 0.8), (0, -5, top + 7.4), wood, root)
    rf = box("PlatformRoof", (38, 16, 3.5), (0, 0, top + 9.55), roof, root)
    for v in rf.data.vertices:  # 四坡：頂邊收成屋脊
        if v.co.z > 0:
            v.co.x *= 0.7
            v.co.y *= 0.08
    # 黑旗（秦尚黑）：台緣八面大旗
    flag_mat = bpy.data.materials.new("Banner")
    flag_mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.02, 0.02, 0.022, 1)
    flag_mat.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.9
    for i, x in enumerate((-30, -20, 20, 30)):
        for j, y in enumerate((-D / 2 * 0.9 + 1, D / 2 * 0.9 - 1)):
            box(f"PlatformPole{i}{j}", (0.2, 0.2, 12), (x, y, top + 6), wood, root)
            box(f"PlatformBanner{i}{j}", (2.4, 0.05, 4.0), (x + 1.3, y, top + 9.6), flag_mat, root)
    return root


# ---------------------------------------------------------------- 地面、天空、預覽方陣
def build_ground():
    bpy.ops.mesh.primitive_plane_add(size=1.0)
    g = bpy.context.object
    g.name = "Ground"
    g.data.transform(Matrix.Diagonal((16000, 16000, 1, 1)))
    uv = g.data.uv_layers["UVMap"]  # primitive_plane_add 已建立
    for loop in g.data.loops:
        co = g.data.vertices[loop.vertex_index].co
        uv.data[loop.index].uv = (co.x, co.y)
    g.data.materials.append(pbr_material("Dirt", "dirt", 2.0))
    return g


def sun_dir():
    return Vector((math.sin(SUN_AZIM) * math.cos(SUN_ELEV), math.cos(SUN_AZIM) * math.cos(SUN_ELEV),
                  math.sin(SUN_ELEV)))


def build_sky():
    w = bpy.data.worlds.new("Sky")
    bpy.context.scene.world = w
    nt = w.node_tree
    nt.nodes.clear()
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "MULTIPLE_SCATTERING"
    sky.sun_disc = False
    sky.sun_elevation, sky.sun_rotation = SUN_ELEV, SUN_AZIM  # rotation 0 → +Y，90° → +X
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = SKY_STRENGTH
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs[0], out.inputs[0])
    light = bpy.data.lights.new("Sun", "SUN")
    light.energy = SUN_LIGHT
    light.color = (1.0, 0.9, 0.78)
    light.angle = math.radians(0.53)
    o = bpy.data.objects.new("Sun", light)
    bpy.context.scene.collection.objects.link(o)
    o.rotation_euler = (-sun_dir()).to_track_quat("-Z", "Y").to_euler()


def build_preview_formation(bodies, arms):
    """觀陣台前方一塊 200×60 的方陣（GN 實例），隨機舉黑或白旗，用來與網頁版比對寫實度。"""
    coll = bpy.data.collections.new("SoldierVariants")
    bpy.context.scene.collection.children.link(coll)
    variants = []
    for black in (False, True):
        me = bodies[0].copy()
        bm = bmesh.new()
        bm.from_mesh(me)
        for arm, raised in ((arms["W"][0], not black), (arms["B"][0], black)):
            bm.from_mesh(pose(arm, float(raised)))
        bm.to_mesh(me)
        bm.free()
        o = bpy.data.objects.new(f"Soldier{'B' if black else 'W'}", me)
        o.data.materials.append(bpy.data.materials["Soldier"])
        coll.objects.link(o)
        variants.append(o)
    coll.hide_render = True  # 原件放在原點，只透過實例出現
    nx, ny = 200, 60
    host = bpy.data.objects.new("PreviewFormation", bpy.data.meshes.new("PreviewFormation"))
    bpy.context.scene.collection.objects.link(host)
    ng = bpy.data.node_groups.new("Formation", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    grid = N.new("GeometryNodeMeshGrid")
    grid.inputs["Size X"].default_value = (nx - 1) * SPACING
    grid.inputs["Size Y"].default_value = (ny - 1) * SPACING
    grid.inputs["Vertices X"].default_value = nx
    grid.inputs["Vertices Y"].default_value = ny
    pts = N.new("GeometryNodeMeshToPoints")
    L.new(grid.outputs["Mesh"], pts.inputs["Mesh"])
    inst = N.new("GeometryNodeInstanceOnPoints")
    L.new(pts.outputs[0], inst.inputs["Points"])
    ci = N.new("GeometryNodeCollectionInfo")
    ci.inputs["Collection"].default_value = coll
    ci.inputs["Separate Children"].default_value = True
    ci.inputs["Reset Children"].default_value = True
    L.new(ci.outputs[0], inst.inputs["Instance"])
    inst.inputs["Pick Instance"].default_value = True
    pick = N.new("FunctionNodeRandomValue")
    pick.data_type = "INT"
    pick.inputs["Min"].default_value, pick.inputs["Max"].default_value = 0, 1
    L.new(pick.outputs["Value"], inst.inputs["Instance Index"])
    out = N.new("NodeGroupOutput")
    L.new(inst.outputs[0], out.inputs[0])
    mod = host.modifiers.new("Formation", "NODES")
    mod.node_group = ng
    # 方陣南緣：第 AISLE 排（第一個部件從通道後開始），左右置中
    host.location = (0.0, -HALF + (AISLE + 0.5) * SPACING + (ny - 1) * SPACING / 2, 0.0)


def add_camera(name, loc, target, lens):
    cam = bpy.data.cameras.new(name)
    cam.lens = lens
    cam.clip_end = 20000
    o = bpy.data.objects.new(name, cam)
    bpy.context.scene.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return o


def main():
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = args.samples
    scene.eevee.shadow_resolution_scale = 1.0
    scene.eevee.shadow_ray_count, scene.eevee.shadow_step_count = 2, 12
    scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
    scene.render.resolution_percentage = args.percent
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Base Contrast"

    soldier_material()
    bodies = [soldier_body(lod) for lod in (0, 1)]
    arms = {"W": [soldier_arm(1, lod) for lod in (0, 1)], "B": [soldier_arm(-1, lod) for lod in (0, 1)]}
    # 匯出用的原件（不參與算圖）：放進隱藏的集合
    parts = bpy.data.collections.new("SoldierParts")
    scene.collection.children.link(parts)
    for me in bodies + arms["W"] + arms["B"]:
        o = bpy.data.objects.new(me.name, me)
        o.data.materials.append(bpy.data.materials["Soldier"])
        parts.objects.link(o)
    parts.hide_render = True
    parts.hide_viewport = True

    build_ground()
    build_platform()
    build_sky()
    build_preview_formation(bodies, arms)
    cx, cy = PLATFORM["center"]
    eye = (cx + 4.0, cy + PLATFORM["size"][1] / 2 * 0.9 - 2.0, PLATFORM["height"] + 1.7)
    cams = {
        "platform": add_camera("CamPlatform", eye, (cx + 30, -HALF + 400, 0), 35),
        "ranks": add_camera("CamRanks", (6.0, -HALF + 13 * SPACING, 1.65), (-20, -HALF + 70, 1.6), 30),
        # 第一排（j = AISLE）正前方 2.5 m，看士兵正面
        "front": add_camera("CamFront", (0.6, -HALF + (AISLE + 0.5) * SPACING - 2.5, 1.5),
                            (0.6, -HALF + (AISLE + 0.5) * SPACING, 1.3), 40),
    }
    out_blend = ROOT / "renders" / "human_computer.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))
    print(f"=== Saved {out_blend} ===")
    if args.preview:
        for name, cam in cams.items():
            scene.camera = cam
            scene.render.filepath = str(ROOT / "renders" / f"human_computer_{name}.png")
            bpy.ops.render.render(write_still=True)
            print(f"=== Rendered preview {name} ===")


if __name__ == "__main__":
    main()
