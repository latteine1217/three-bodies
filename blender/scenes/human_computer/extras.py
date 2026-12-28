"""三體遊戲・人列計算機：總線上的秦代輕騎兵、主幹交叉口的鼓樓（全陣時鐘）。

獨立於 build.py 執行（只借用它的 Builder、材質與士兵身體），直接匯出給 three.js：
  cavalry.glb  CavalryL0（近景）、CavalryL1（遠景）：小型馬＋騎士（短甲、無馬鐙）＋短矛與矛上小旗。無材質；
               頂點屬性 _part（顏色編號，對應物件自訂屬性 palette）與 _rig（動作部位：0 身體、1~4 上肢、5~8 下肢、
               9 頭頸、10 矛與小旗、11 尾）。物件自訂屬性（glTF extras → three userData，JSON 字串）：
               palette = {part: [r, g, b, 粗糙度]}，pivots = {rig: [x, y, z]}（three.js 座標，網頁端繞此點做步態）。
               馬頭朝 Blender +Y（three −Z）。
  clock.glb    鼓樓：台基、十二柱亭、腰檐與上層、歇山式頂、臥鼓與鼓架（Principled + 照片貼圖），
               鼓手 ClockDrummer{k}（頂點色），手臂 ClockArm{k}{L|R} 原點在肩、靜止姿勢為鼓棒擊中鼓面，
               網頁端繞手臂本身的 X 軸舉起。鼓樓中心在原點，網頁端依 components.js 的 CLOCK 擺放。
用法：
  blender --background --factory-startup --python blender/scenes/human_computer/extras.py -- [--preview]
--preview 另算騎兵與鼓樓預覽圖到 renders/human_computer_{cavalry,clock}.png。
"""

import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build as hc  # noqa: E402  Builder、PALETTE、士兵身體與 PBR 材質（build 會把 blender/ 加進 sys.path）
import tower  # noqa: E402  建築材質與城樓共用
from common.geometry import box  # noqa: E402
from common.paths import ROOT, web_scene_dir  # noqa: E402
from common.web import to3  # noqa: E402

OUT = web_scene_dir("human_computer")

# ---------------------------------------------------------------- 騎兵
# _part → (顏色, 粗糙度)。0 號毛色與 10 號小旗由網頁端依每名騎兵取色（毛色表、總線色）
CAV_PALETTE = {
    0: ((0.28, 0.13, 0.06), 0.75),   # 馬毛（實際依實例取 COATS）
    1: ((0.03, 0.025, 0.02), 0.8),   # 鬃與尾（秦馬剪鬃、結尾）
    2: ((0.05, 0.045, 0.04), 0.6),   # 馬蹄、騎士靴
    3: ((0.42, 0.08, 0.05), 0.75),   # 鞍韉、甲片綴繩（朱紅）
    4: ((0.50, 0.33, 0.24), 0.6),    # 皮膚
    5: ((0.30, 0.11, 0.07), 0.85),   # 戰袍
    6: ((0.035, 0.03, 0.028), 0.35),  # 短甲（漆皮）
    7: ((0.12, 0.09, 0.06), 0.8),    # 弁（騎兵小帽）
    8: ((0.30, 0.20, 0.11), 0.6),    # 矛桿
    9: ((0.45, 0.33, 0.15), 0.35),   # 青銅矛頭
    10: ((0.8, 0.7, 0.2), 0.9),      # 小旗（實際為總線色）
    11: ((0.16, 0.14, 0.12), 0.9),   # 褲
    12: ((0.10, 0.06, 0.04), 0.6),   # 轡頭、韁繩
}
# 馬與騎士以截面放樣（loft）建出平滑的形體（Blender 座標：x 左右、y 前後（+Y 為馬頭）、z 上）。
# 截面 = (中心, 左右半徑, 另一軸半徑)；另一軸 = 左右軸 × 走向：水平走向時朝上，垂直向下走向時朝前。
# 小型的秦馬（肩高約 1.33 m）：桶狀軀幹、拱起的頸、楔形頭、剪短的鬃、結起的尾。
BODY = [((0, -0.84, 1.03), 0.05, 0.06), ((0, -0.80, 1.03), 0.16, 0.20), ((0, -0.70, 1.03), 0.23, 0.28),
        ((0, -0.55, 1.02), 0.255, 0.30), ((0, -0.35, 1.0), 0.265, 0.305), ((0, -0.10, 0.98), 0.27, 0.31),
        ((0, 0.15, 0.99), 0.27, 0.315), ((0, 0.38, 1.02), 0.25, 0.32), ((0, 0.54, 1.02), 0.21, 0.28),
        ((0, 0.64, 1.0), 0.14, 0.19), ((0, 0.69, 0.99), 0.05, 0.07)]
NECK_ST = [((0, 0.40, 1.08), 0.15, 0.22), ((0, 0.56, 1.30), 0.13, 0.19), ((0, 0.70, 1.50), 0.10, 0.15),
           ((0, 0.82, 1.66), 0.08, 0.11), ((0, 0.90, 1.74), 0.07, 0.09)]
HEAD_ST = [((0, 0.86, 1.75), 0.06, 0.08), ((0, 0.94, 1.70), 0.085, 0.13), ((0, 1.06, 1.60), 0.07, 0.10),
           ((0, 1.18, 1.49), 0.055, 0.075), ((0, 1.28, 1.41), 0.05, 0.065), ((0, 1.33, 1.37), 0.022, 0.03)]
TAIL_ST = [((0, -0.80, 1.20), 0.05, 0.05), ((0, -0.90, 1.08), 0.06, 0.07), ((0, -0.95, 0.88), 0.075, 0.06),
           ((0, -0.96, 0.66), 0.06, 0.045), ((0, -0.95, 0.52), 0.015, 0.015)]


def leg_stations(x, front):
    """一條腿的（上肢, 下肢, 蹄）截面。前腿：肩 → 肘 → 前臂 → 腕（膝）；後腿：髖 → 膝（向前）→ 小腿 → 跗關節（向後）。
    下肢：關節 → 管骨（最細）→ 球節（凸起）→ 繫部 → 蹄冠。上肢轉軸在第一個截面，下肢轉軸在下肢第一個截面。"""
    if front:
        up = [((x, 0.47, 1.06), 0.09, 0.12), ((x, 0.47, 0.80), 0.08, 0.10), ((x, 0.47, 0.64), 0.06, 0.065),
              ((x, 0.47, 0.52), 0.048, 0.055)]
        y = 0.47
    else:
        up = [((x, -0.55, 1.06), 0.11, 0.16), ((x, -0.47, 0.82), 0.09, 0.11), ((x, -0.57, 0.64), 0.06, 0.07),
              ((x, -0.64, 0.51), 0.045, 0.06)]
        y = -0.64
    lo = [((x, y, 0.53), 0.05, 0.055), ((x, y + 0.01, 0.34), 0.033, 0.038), ((x, y + 0.02, 0.20), 0.034, 0.039),
          ((x, y + 0.025, 0.13), 0.044, 0.048), ((x, y + 0.04, 0.075), 0.032, 0.034), ((x, y + 0.05, 0.055), 0.038, 0.04)]
    hy = y + 0.05
    hoof = [((x, hy, 0.06), 0.040, 0.042), ((x, hy + 0.012, 0.0), 0.05, 0.056)]
    return up, lo, hoof


LEGS = {1: leg_stations(0.15, True), 2: leg_stations(-0.15, True),   # 左前、右前
        3: leg_stations(0.15, False), 4: leg_stations(-0.15, False)}  # 左後、右後
NECK = Vector(NECK_ST[0][0])
TAIL = Vector(TAIL_ST[0][0])
HAND_R = Vector((-0.24, 0.25, 1.55))  # 右手握矛
HAND_L = Vector((0.13, 0.33, 1.50))   # 左手持韁
SPEAR_DIR = Vector((0.0, 0.33, 0.94)).normalized()


class Rig(hc.Builder):
    """build.Builder 的 _seg 層在這裡當作 _rig（動作部位）使用，建好後改名。"""

    def loft(self, stations, part, seg=0, n=12, arc=None, caps=True):
        """沿截面放樣成平滑的管狀體；arc = (θ0, θ1) 時只取截面的一段弧（開放曲面，例如鞍韉）。
        截面點 = 中心 + 左右軸·rx·cos θ + 另一軸·rz·sin θ。"""
        pts = [Vector(c) for c, _, _ in stations]
        X = Vector((1, 0, 0))
        rings = []
        for k, (_, rx, rz) in enumerate(stations):
            t = (pts[min(k + 1, len(pts) - 1)] - pts[max(k - 1, 0)]).normalized()
            a = (X - t * X.dot(t)).normalized()
            b = a.cross(t)
            angs = ([arc[0] + (arc[1] - arc[0]) * m / n for m in range(n + 1)] if arc
                    else [2 * math.pi * m / n for m in range(n)])
            rings.append([self.bm.verts.new(pts[k] + a * (rx * math.cos(q)) + b * (rz * math.sin(q))) for q in angs])
        m = len(rings[0])
        faces = []
        for k in range(len(rings) - 1):
            for j in range(m - 1 if arc else m):
                faces.append(self.bm.faces.new((rings[k][j], rings[k][(j + 1) % m], rings[k + 1][(j + 1) % m],
                                                rings[k + 1][j])))
        if not arc:
            if caps:
                faces.append(self.bm.faces.new(list(reversed(rings[0]))))
                faces.append(self.bm.faces.new(rings[-1]))
            bmesh.ops.recalc_face_normals(self.bm, faces=faces)
        for v in (v for r in rings for v in r):
            v[self.part], v[self.seg] = float(part), float(seg)
        for f in faces:
            f.smooth = True

    def mesh(self, name):
        me = super().mesh(name)
        me.attributes["_seg"].name = "_rig"
        return me


def sub(st, hi):
    """LOD1 隔一個截面取一個（保留兩端）。"""
    if hi:
        return st
    out = st[::2]
    return out if out[-1] is st[-1] else out + [st[-1]]


def horse(b, hi):
    b.loft(sub(BODY, hi), 0, n=18 if hi else 6)  # 軀幹
    b.loft(sub(NECK_ST, hi), 0, seg=9, n=14 if hi else 4)  # 頸（rig 9：頭頸一起點頭）
    b.loft(sub(HEAD_ST, hi), 0, seg=9, n=14 if hi else 5)  # 楔形頭
    if hi:
        # 剪短的鬃：沿頸頂（截面另一軸方向）立起一道窄脊，前端一撮額鬃
        crest = []
        for k, (c, rx, rz) in enumerate(NECK_ST):
            p0 = Vector(NECK_ST[max(k - 1, 0)][0])
            p1 = Vector(NECK_ST[min(k + 1, len(NECK_ST) - 1)][0])
            t = (p1 - p0).normalized()
            up = Vector((1, 0, 0)).cross(t)
            crest.append((tuple(Vector(c) + up * (rz * 0.92)), 0.02, 0.045))
        b.loft(crest, 1, seg=9, n=6)
        b.loft([((0, 0.92, 1.80), 0.03, 0.02), ((0, 0.98, 1.78), 0.025, 0.015), ((0, 1.02, 1.74), 0.008, 0.006)],
               1, seg=9, n=6)
        for s in (1, -1):
            b.loft([((s * 0.04, 0.89, 1.79), 0.028, 0.02), ((s * 0.047, 0.875, 1.86), 0.022, 0.016),
                    ((s * 0.05, 0.86, 1.93), 0.003, 0.003)], 0, seg=9, n=6)  # 耳
            b.sphere((s * 0.078, 0.98, 1.70), 0.02, 1, seg=9, u=8, v=5)  # 眼
        b.loft([((0, 1.19, 1.485), 0.064, 0.082), ((0, 1.21, 1.465), 0.064, 0.082)], 12, seg=9, n=12, caps=False)  # 鼻革
        b.loft([((0, 0.93, 1.715), 0.092, 0.135), ((0, 0.95, 1.70), 0.092, 0.135)], 12, seg=9, n=12, caps=False)  # 項革
        for s in (1, -1):  # 韁繩：馬口 → 騎士左手
            b.cyl((s * 0.05, 1.25, 1.43), HAND_L, 0.007, 0.007, 12, n=3)
    b.loft(sub(TAIL_ST, hi), 1, seg=11, n=8 if hi else 3)  # 結尾（rig 11）
    for rig, (up, lo, hoof) in LEGS.items():  # 上肢 rig 1~4、下肢與蹄 rig 5~8
        b.loft(sub(up, hi), 0, seg=rig, n=10 if hi else 3)
        b.loft(sub(lo, hi), 0, seg=rig + 4, n=10 if hi else 3)
        if hi:
            b.loft(hoof, 2, seg=rig + 4, n=10)
    # 鞍韉：貼著背部的一片（截面上半弧），肚帶
    b.loft([((0, y, 0.985), 0.285, 0.33) for y in ((-0.22, 0.0, 0.22) if hi else (-0.22, 0.22))], 3,
           n=12 if hi else 4, arc=(math.radians(5), math.radians(175)))
    if hi:
        b.loft([((0, 0.24, 0.99), 0.283, 0.323), ((0, 0.28, 0.995), 0.281, 0.323)], 12, n=18, caps=False)


def rider(b, hi):
    n = 14 if hi else 5
    m = 8 if hi else 3
    b.loft(sub([((0, -0.03, 1.30), 0.22, 0.19), ((0, -0.03, 1.40), 0.19, 0.15), ((0, -0.02, 1.50), 0.155, 0.115)],
               hi), 5, n=n)  # 戰袍下擺
    b.loft(sub([((0, -0.02, 1.46), 0.16, 0.12), ((0, -0.01, 1.58), 0.155, 0.115), ((0, 0.0, 1.70), 0.17, 0.12),
                ((0, 0.0, 1.80), 0.17, 0.10), ((0, 0.0, 1.86), 0.07, 0.06)], hi), 6, n=n)  # 短甲（只到腰）
    if hi:
        for z in (1.60, 1.70):  # 甲片綴繩
            b.loft([((0, 0.0, z), 0.162, 0.122), ((0, 0.0, z + 0.014), 0.165, 0.122)], 3, n=n, caps=False)
        for s in (1, -1):  # 披膊
            b.sphere((s * 0.17, 0.0, 1.77), 0.075, 6, scale=(1.0, 0.95, 0.7), u=10, v=6)
        b.loft([((0, 0.01, 1.84), 0.045, 0.045), ((0, 0.02, 1.93), 0.042, 0.042)], 4, n=8)  # 頸
        b.sphere((0, 0.01, 2.05), 0.096, 7, scale=(0.95, 1.0, 0.75), u=14, v=7)  # 弁
        b.loft([((0.0, 0.07, 1.945), 0.095, 0.09), ((0.0, 0.09, 1.955), 0.095, 0.09)], 7, n=10, caps=False)  # 帽帶
    b.sphere((0, 0.03, 2.0), 0.10, 4, scale=(0.88, 1.0, 1.1), u=16 if hi else 5, v=10 if hi else 3)  # 頭
    for s in (1, -1):  # 腿跨在馬腹兩側，無馬鐙而自然下垂
        b.loft(sub([((s * 0.10, 0.0, 1.38), 0.08, 0.08), ((s * 0.29, 0.22, 1.12), 0.06, 0.06),
                    ((s * 0.27, 0.12, 0.74), 0.045, 0.045)], hi), 11, n=m)
        if hi:
            b.loft([((s * 0.27, 0.10, 0.72), 0.045, 0.045), ((s * 0.27, 0.16, 0.67), 0.045, 0.04),
                    ((s * 0.27, 0.26, 0.66), 0.03, 0.025)], 2, n=m)  # 靴
    # 左手持韁、右手握矛
    for sh, el, hand in (((0.18, 0.0, 1.78), (0.24, 0.12, 1.58), HAND_L),
                         ((-0.18, 0.0, 1.78), (-0.27, 0.07, 1.60), HAND_R)):
        b.loft(sub([(sh, 0.052, 0.052), (el, 0.044, 0.044), (tuple(hand), 0.033, 0.033)], hi), 5,
               n=m if hi else 3)
        if hi:
            b.sphere(hand, 0.04, 4, u=8, v=5)


def spear(b, hi):
    """短矛（rig 10）：手握處前後 0.8 / 2.0 m，矛頭下方繫一面燕尾小旗（朝後飄，網頁端依總線上色）。"""
    p0, p1 = HAND_R - SPEAR_DIR * 0.8, HAND_R + SPEAR_DIR * 2.0
    b.cyl(p0, p1, 0.016, 0.013, 8, seg=10, n=8 if hi else 3)
    b.cyl(p1, p1 + SPEAR_DIR * 0.24, 0.03, 0.002, 9, seg=10, n=6 if hi else 3)
    # 小旗：上緣 0.06 m 在矛頭下、長 0.55 m、寬 0.32 m，燕尾（尾端中央內凹）
    nx, nz = (8, 2) if hi else (2, 1)
    top = p1 - SPEAR_DIR * 0.06
    bm = b.bm
    rows = []
    for k in range(nz + 1):
        v = k / nz  # 0 = 上緣、1 = 下緣
        row = []
        for m in range(nx + 1):
            u = m / nx  # 0 = 旗桿、1 = 旗尾
            notch = 0.16 * u * (1 - abs(2 * v - 1)) if hi else 0.0
            along = 0.55 * u - notch
            p = top - SPEAR_DIR * (0.32 * v * (1 - 0.25 * u)) + Vector((0, -along, 0))
            vert = bm.verts.new(p)
            vert[b.part], vert[b.seg] = 10.0, 10.0
            row.append(vert)
        rows.append(row)
    for k in range(nz):
        for m in range(nx):
            bm.faces.new((rows[k][m], rows[k][m + 1], rows[k + 1][m + 1], rows[k + 1][m]))


def cavalry_mesh(lod):
    b = Rig()
    hi = lod == 0
    horse(b, hi)
    rider(b, hi)
    spear(b, hi)
    return b.mesh(f"CavalryL{lod}")


def cavalry_pivots():
    piv = {0: Vector((0, 0, 1.0)), 9: NECK, 10: HAND_R, 11: TAIL}
    for rig, (up, lo, _) in LEGS.items():
        piv[rig] = Vector(up[0][0])
        piv[rig + 4] = Vector(lo[0][0])
    return {str(k): to3(v) for k, v in sorted(piv.items())}


def bake_colors(me, palette, name="Col"):
    """依 _part 查表寫入頂點色（鼓手與預覽用）。"""
    col = me.color_attributes.new(name, "FLOAT_COLOR", "POINT")
    for d, p in zip(col.data, me.attributes["_part"].data):
        c = palette[int(round(p.value))][0]
        d.color = (*c, 1.0)
    return col


def vcol_material(name, rough=0.7):
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    ca = nt.nodes.new("ShaderNodeVertexColor")
    ca.layer_name = "Col"
    nt.links.new(ca.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = rough
    return mat


def export_cavalry():
    objs = []
    for lod in (0, 1):
        o = bpy.data.objects.new(f"CavalryL{lod}", cavalry_mesh(lod))
        bpy.context.scene.collection.objects.link(o)
        o["palette"] = json.dumps({str(k): [*c, r] for k, (c, r) in CAV_PALETTE.items()})
        o["pivots"] = json.dumps(cavalry_pivots())
        objs.append(o)
    for o in bpy.data.objects:
        o.select_set(o in objs)
    path = OUT / "cavalry.glb"
    bpy.ops.export_scene.gltf(filepath=str(path), use_selection=True, export_animations=False,
                              export_materials="NONE", export_attributes=True, export_extras=True,
                              export_yup=True)
    tris = {}
    for o in objs:
        o.data.calc_loop_triangles()
        tris[o.name] = len(o.data.loop_triangles)
    print(f"=== cavalry.glb {path.stat().st_size / 1e3:.0f} kB, triangles {tris} ===")
    return objs


# ---------------------------------------------------------------- 鼓樓
BASE = 16.0   # 台基邊長（交叉口空地 36 m 見方）
BASE_H = 2.4
FLOOR = BASE_H + 0.12  # 亭內木地板頂面
COL_H = 4.4   # 柱高（台基頂起算）
SPAN = 3.6    # 開間
DRUM_R, DRUM_L, DRUM_Z = 1.15, 1.7, 1.55  # 臥鼓半徑、長、鼓心離地板高（鼓面朝東西）
CLOCK_ROUGH = 0.7


def flat_material(name, color, rough, metallic=0.0, normal=None):
    """單色 Principled；normal = (貼圖 id, 尺寸 m) 時疊上照片法線（例如漆過的木柱仍看得到木紋）。"""
    mat = bpy.data.materials.new(name)
    k = hc.NodeKit(mat.node_tree)
    bsdf = k.N["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metallic
    if normal:
        _, _, nor = k.pbr(normal[0], k.uv_tile(normal[1]))
        k.L.new(k.normal_map(nor, 0.8), bsdf.inputs["Normal"])
    return mat


def roof_point(hx0, hy0, hx1, hy1, z0, h, lift, u, side, t):
    """roof() 坡面上的點：u = 0（簷口）→ 1（上緣）；side 0~3 依序為南、東、北、西邊，t = 0 → 1 沿邊逆時針。"""
    hx = hx0 + (hx1 - hx0) * (1 - (1 - u) ** 1.4)
    hy = hy0 + (hy1 - hy0) * (1 - (1 - u) ** 1.4)
    c = [(-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)]
    a, bb = c[side], c[(side + 1) % 4]
    corner = (1 - min(t, 1 - t) * 2) ** 3  # 角上 1、邊中央 0
    return Vector((a[0] + (bb[0] - a[0]) * t, a[1] + (bb[1] - a[1]) * t, z0 + h * u ** 1.6 + lift * corner * (1 - u) ** 2))


def roof_uv(co, nrm):
    """屋面 UV：v = z − |x|（或 |y|），沿坡向上兩項同號遞增（原本 |x| + z 在坡度 45° 處 dv 過零，屋面中段對摺、
    上下半坡瓦片反向，review r4 Finding 4），比弧長長 1~1.41 倍；u 的正負依坡向，從坡外看 +u 向右（瓦片不鏡射）。"""
    if abs(nrm.x) > abs(nrm.y):
        return (co.y if nrm.x > 0 else -co.y, co.z - abs(co.x))
    return (-co.x if nrm.y > 0 else co.x, co.z - abs(co.y))


def roof(name, hx0, hy0, hx1, hy1, z0, h, lift, mat, parent, ring=10, under=None):
    """歇山／廡殿式屋面：由簷口矩形（半寬 hx0, hy0）向上收到屋脊（hx1, hy1），坡面下凹（越近屋脊越陡），
    四角翼角起翹 lift（秦代屋角平緩，只略微上揚）。UV：沿簷口方向為 u、沿坡為 v（公尺），瓦壟才會垂直於簷口。
    under = 木材質時底面不封口，另建 {name}Under：瓦面下 tower.BOARD 的同形望板（朝下）與簷口封邊，
    簷下仰看是木構（原本是一整片平的瓦面底）；否則底面以平面封口。"""
    bm = bmesh.new()
    K, M = 8, ring

    def outline(hx, hy):
        pts = []
        for side in range(4):
            for m in range(M):
                t = m / M
                c = [(-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)]
                a, bb = c[side], c[(side + 1) % 4]
                pts.append((a[0] + (bb[0] - a[0]) * t, a[1] + (bb[1] - a[1]) * t, side, t))
        return pts

    rings = []
    for k in range(K + 1):
        u = k / K
        hx = hx0 + (hx1 - hx0) * (1 - (1 - u) ** 1.4)
        hy = hy0 + (hy1 - hy0) * (1 - (1 - u) ** 1.4)
        z = z0 + h * u ** 1.6
        row = []
        for x, y, side, t in outline(hx, hy):
            corner = (1 - min(t, 1 - t) * 2) ** 3  # 角上 1、邊中央 0
            row.append(bm.verts.new((x, y, z + lift * corner * (1 - u) ** 2)))
        rings.append(row)
    n = len(rings[0])
    for k in range(K):
        for m in range(n):
            bm.faces.new((rings[k][m], rings[k][(m + 1) % n], rings[k + 1][(m + 1) % n], rings[k + 1][m]))
    if under is None:
        bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[K])
    if under is None:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    else:
        # 開口的殼：recalc 不可靠。外緣逆時針、由簷口往上的四邊形（ring k → k+1）面朝外上方，頂面逆時針朝上，原樣即正確
        bm.normal_update()
    uv = bm.loops.layers.uv.verify()
    # 頂面與底面（4M 邊的多邊形）跨過 x = 0、y = 0，|x|、|y| 在那裡折返，扇形三角化後有 UV 面積為 0 的三角形：改用平面投影
    for f in bm.faces:
        for lp in f.loops:
            lp[uv].uv = (lp.vert.co.x, lp.vert.co.y) if len(f.loops) > 4 else roof_uv(lp.vert.co, f.normal)
    if under is not None:
        _roof_under(f"{name}Under", [[v.co.copy() for v in r] for r in rings], under, parent)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    o.parent = parent
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def _roof_under(name, rings, mat, parent):
    """望板：屋面各環下移 tower.BOARD、繞序反過來朝下；簷口一圈封邊。UV 同屋面（v = z − |x|，陡處也不退化）。"""
    bm = bmesh.new()
    d = Vector((0, 0, tower.BOARD))
    lo = [[bm.verts.new(p - d) for p in r] for r in rings]
    n = len(rings[0])
    for k in range(len(rings) - 1):
        for m in range(n):
            bm.faces.new((lo[k + 1][m], lo[k + 1][(m + 1) % n], lo[k][(m + 1) % n], lo[k][m]))
    top = [bm.verts.new(p) for p in rings[0]]
    for m in range(n):  # 簷口封邊：朝外
        bm.faces.new((top[m], lo[0][m], lo[0][(m + 1) % n], top[(m + 1) % n]))
    bm.normal_update()
    uv = bm.loops.layers.uv.new("UVMap")  # 與木構件同名：merge_static 依材質合併時 UV 層才會對上（不同名會只匯出另一層）
    for f in bm.faces:
        for lp in f.loops:
            lp[uv].uv = roof_uv(lp.vert.co, f.normal)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    o.parent = parent
    return o


def cyl_obj(name, p0, p1, r0, r1, mat, parent, n=24, caps=True):
    bm = bmesh.new()
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    rot = d.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
    bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=n, radius1=r0, radius2=r1, depth=d.length,
                          matrix=Matrix.Translation((p0 + p1) / 2) @ rot)
    # UV（公尺）：側面 u = 沿軸、v = 弧長（木紋順著柱身，與 tower 的 grain 規則相同），端面 = 平面投影。
    # 原本靠 calc_uvs，但 bmesh 沒有 UV 層時 calc_uvs 不產生任何 UV：鼓面、鼓腔沒有 TEXCOORD_0，
    # 與木構件合併的朱漆柱 UV 全為 0，法線貼圖只取到一個常數
    uvl = bm.loops.layers.uv.new("UVMap")
    inv = (Matrix.Translation(p0) @ rot).inverted()
    r_mid = (r0 + r1) / 2
    for f in bm.faces:
        local = [inv @ lp.vert.co for lp in f.loops]
        if len(f.loops) == 4:
            a_c = math.atan2(sum(q.y for q in local), sum(q.x for q in local))  # 面中心方位，避免跨 ±π 接縫
            for lp, q in zip(f.loops, local):
                a = a_c + (math.atan2(q.y, q.x) - a_c + math.pi) % (2 * math.pi) - math.pi
                lp[uvl].uv = (q.z, a * r_mid)
        else:
            for lp, q in zip(f.loops, local):
                lp[uvl].uv = (q.x, q.y)
    # 側面平滑、端面平面著色，交界的邊設為銳邊：原本整個網格平滑著色，側面與端面共用頂點，
    # 側面頂點法線被拉成上下傾斜約 45°（|n.y| 0.6~0.8），柱面光照像鼓起來（test_hc_figures 第 8 節）
    for f in bm.faces:
        f.smooth = len(f.verts) == 4
    for e in bm.edges:
        if any(len(f.verts) != 4 for f in e.link_faces):
            e.smooth = False
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(mat)
    o.parent = parent
    return o


def drum(root, floor, mats):
    """臥鼓：鼓腔微鼓（三段錐台）、朱漆，兩端皮面＋一圈銅釘；下方木鼓架。"""
    x = DRUM_L / 2
    z = floor + DRUM_Z
    cyl_obj("ClockDrumBodyW", (-x, 0, z), (-x * 0.3, 0, z), DRUM_R, DRUM_R * 1.09, mats["lacquer"], root, n=40,
            caps=False)
    cyl_obj("ClockDrumBodyM", (-x * 0.3, 0, z), (x * 0.3, 0, z), DRUM_R * 1.09, DRUM_R * 1.09, mats["lacquer"], root,
            n=40, caps=False)
    cyl_obj("ClockDrumBodyE", (x * 0.3, 0, z), (x, 0, z), DRUM_R * 1.09, DRUM_R, mats["lacquer"], root, n=40,
            caps=False)
    for s in (1, -1):
        cyl_obj(f"ClockDrumHead{'E' if s > 0 else 'W'}", (s * x, 0, z), (s * (x + 0.02), 0, z), DRUM_R * 1.005,
                DRUM_R * 1.005, mats["hide"], root, n=40)
        for k in range(28):  # 銅釘
            a = 2 * math.pi * k / 28
            bpy.ops.mesh.primitive_uv_sphere_add(radius=0.035, segments=8, ring_count=5,
                                                 location=(s * (x - 0.08), DRUM_R * 1.02 * math.cos(a),
                                                           z + DRUM_R * 1.02 * math.sin(a)))
            o = bpy.context.object
            o.name = f"ClockDrumStud{'E' if s > 0 else 'W'}{k:02d}"
            o.data.materials.append(mats["brass"])
            o.parent = root
    # 鼓架：兩副 X 形木架托住鼓腔
    for s in (1, -1):
        for t in (1, -1):
            o = box(f"ClockDrumStand{s}{t}", (0.14, 0.14, 2.0), (s * 0.45, 0, floor + 0.65), mats["wood"], root)
            o.rotation_euler = (t * math.radians(38), 0, 0)
    box("ClockDrumRail", (1.2, 0.16, 0.14), (0, 0, floor + 0.08), mats["wood"], root)


DRUMMER_SHOULDER = Vector((0.27, 0.0, hc.SHOULDER_Z))


def drummer_arm(side):
    """鼓手手臂（含鼓棒），以肩為原點、靜止姿勢＝鼓棒頭打在前方（−Y）0.95 m、高 1.5 m 的鼓面上。"""
    b = hc.Builder()
    sh = Vector((side * DRUMMER_SHOULDER.x, 0, DRUMMER_SHOULDER.z))
    elbow = Vector((side * 0.26, -0.26, 1.18))
    hand = Vector((side * 0.17, -0.52, 1.30))
    tip = Vector((side * 0.10, -0.95, 1.50))
    b.cyl(sh, elbow, 0.062, 0.055, 1, n=8)
    b.cyl(elbow, hand, 0.05, 0.044, 1, n=8)
    b.sphere(hand, 0.045, 0, u=8, v=5)
    b.cyl(hand - (tip - hand).normalized() * 0.08, tip, 0.02, 0.022, 3, n=6)
    b.sphere(tip, 0.04, 8, u=8, v=5)  # 鼓棒頭（朱紅布包）
    me = b.mesh(f"ClockArm{'L' if side > 0 else 'R'}")
    me.transform(Matrix.Translation(-sh))  # 原點移到肩
    return me, sh


def drummers(root, floor, mat):
    """四名鼓手：鼓的東西兩面各兩人並肩，面向鼓面。"""
    palette = {p: (TUNIC_DRUMMER if p == 1 else c, r) for p, (c, r) in hc.PALETTE.items()}
    k = 0
    for s in (1, -1):  # s = +1：站在東面、面向西
        for y in (0.42, -0.42):
            g = bpy.data.objects.new(f"ClockDrummer{k}", None)
            bpy.context.scene.collection.objects.link(g)
            g.parent = root
            g.location = (s * (DRUM_L / 2 + 0.02 + 0.95), y, floor)
            g.rotation_euler = (0, 0, -s * math.pi / 2)  # 士兵身體面向 −Y；繞 Z 轉 −s·90° 後面向鼓（−s·X）
            body = hc.soldier_body(0)
            bake_colors(body, palette)
            ob = bpy.data.objects.new(f"ClockDrummerBody{k}", body)
            bpy.context.scene.collection.objects.link(ob)
            ob.data.materials.append(mat)
            ob.parent = g
            for side in (1, -1):
                me, sh = drummer_arm(side)
                bake_colors(me, palette)
                oa = bpy.data.objects.new(f"ClockArm{k}{'L' if side > 0 else 'R'}", me)
                bpy.context.scene.collection.objects.link(oa)
                oa.data.materials.append(mat)
                oa.parent = g
                oa.location = sh
            k += 1


TUNIC_DRUMMER = (0.42, 0.10, 0.06)


def battered(name, size, z0, top_scale, mat, parent):
    """上窄下寬的梯形台（收分），UV 依法線主軸投影（公尺）。原為 build.py 的函式，城樓改寫到 tower.py 時被移除，在此自帶。"""
    o = box(name, size, (0, 0, z0 + size[2] / 2), mat, parent, bevel=0.3)
    for v in o.data.vertices:
        if v.co.z > 0:
            v.co.x *= top_scale
            v.co.y *= top_scale
    return o


def build_clock():
    root = bpy.data.objects.new("Clock", None)
    bpy.context.scene.collection.objects.link(root)
    mats = {
        "stone": hc.pbr_material("ClockStone", "sandstone_blocks_05", 2.5),
        # 木構、瓦、漆與城樓同一組貼圖（tower.make_materials）；原為亮面木皮 dark_wood、歐式石板瓦、無紋理的單色漆
        "wood": tower.tex_material("ClockWood", "rough_wood", 0.8, tint=(0.68, 0.50, 0.36), rot=tower.WOOD_ROT),
        "roof": tower.tex_material("ClockRoof", "clay_roof_tiles_02_grey", tower.ROOF_TILE, tint=(0.8, 0.8, 0.82)),
        "column": tower.lacquer("ClockColumn", (0.45, 0.026, 0.008), 0.45),
        "lacquer": tower.lacquer("ClockLacquer", (0.62, 0.07, 0.05), 0.35),
        "hide": flat_material("ClockHide", (0.60, 0.42, 0.22), 0.65, normal=("dirt", 1.5)),  # 牛皮鼓面
        "brass": flat_material("ClockBrass", (0.62, 0.45, 0.20), 0.35, metallic=1.0),
        "black": flat_material("ClockBlack", (0.02, 0.02, 0.022), 0.6),
        "ridge": tower.tex_material("ClockRidge", "clay_roof_tiles_02_grey", tower.ROOF_TILE, tint=(0.3, 0.3, 0.31)),
        "plaster": tower.tex_material("ClockPlaster", "clay_plaster", 2.0, tint=(0.92, 0.88, 0.82), diff="lime"),
    }
    # 斗栱、椽、脊與鴟尾、上層門窗以 tower 的建模函式累積（材質鍵對到鼓樓自己的材質），最後與其他靜態網格一起依材質合併
    acc = tower.Acc()
    # 台基：石砌（上窄下寬），四面各一道階梯
    battered("ClockBase", (BASE, BASE, BASE_H), 0.0, 0.96, mats["stone"], root)
    box("ClockFloor", (BASE * 0.96 - 0.6, BASE * 0.96 - 0.6, 0.12), (0, 0, BASE_H + 0.06), mats["wood"], root)
    steps = 10  # 每階 0.24 m：自由視角的擋路射線在腳上 0.5 m，兩階合計須 < 0.5 m 才走得上去（見 STATUS.md）
    rise = BASE_H / steps
    # 階梯內緣嵌進台基頂緣（收分後半寬 BASE·0.96/2，再扣 0.3 m 倒角與餘裕）：對齊底緣 BASE/2 的話，
    # 頂階與收分台基之間留下 0.32 m 寬、近 2 m 深的縫，玩家在頂階停步會掉進去出不來
    inner = BASE * 0.96 / 2 - 0.4
    for side in range(4):
        rot = Matrix.Rotation(side * math.pi / 2, 3, "Z")
        for i in range(steps):
            depth = 0.36
            c = rot @ Vector((0, -inner - depth * (steps - i) + depth / 2, rise * (i + 1) / 2))
            size = (3.2, depth, rise * (i + 1)) if side % 2 == 0 else (depth, 3.2, rise * (i + 1))
            box(f"ClockStep{side}{i}", size, tuple(c), mats["stone"], root)
    floor = FLOOR
    # 十二根朱漆柱（3 × 3 開間的外圈），柱礎石
    h = 1.5 * SPAN
    cols = [(x, y) for x in (-h, -SPAN / 2, SPAN / 2, h) for y in (-h, -SPAN / 2, SPAN / 2, h)
            if abs(x) == h or abs(y) == h]
    for k, (x, y) in enumerate(cols):
        box(f"ClockPlinth{k:02d}", (0.75, 0.75, 0.25), (x, y, floor + 0.125), mats["stone"], root, bevel=0.04)
        cyl_obj(f"ClockColumn{k:02d}", (x, y, floor + 0.25), (x, y, floor + COL_H), 0.24, 0.21, mats["column"], root,
                n=16)
    # 柱頭斗栱（tower.bracket：櫨斗、泥道栱一斗三升、華栱、令栱、替木），轉角柱兩向各一跳
    z_col = floor + COL_H
    zp = z_col
    for x, y in cols:
        nx = (1 if x > 0 else -1) if abs(x) == h else 0
        ny = (1 if y > 0 else -1) if abs(y) == h else 0
        for dx, dy in ((nx, 0), (0, ny)) if nx and ny else ((nx, ny),):
            zp = tower.bracket(acc, x, y, z_col, dx, dy, s=0.9, out=0.55)
    for s in (1, -1):  # 撩檐枋：華栱端連成一圈
        tower.beam(acc, "Black", (-h - 0.65, s * (h + 0.55), zp + 0.06), (h + 0.65, s * (h + 0.55), zp + 0.06), 0.18, 0.12)
        tower.beam(acc, "Black", (s * (h + 0.55), -h - 0.65, zp + 0.06), (s * (h + 0.55), h + 0.65, zp + 0.06), 0.18, 0.12)
    top = floor + COL_H + 0.56
    for s in (1, -1):  # 闌額（四面）
        box(f"ClockBeamX{s}", (2 * h + 0.6, 0.35, 0.5), (0, s * h, floor + COL_H - 0.2), mats["column"], root)
        box(f"ClockBeamY{s}", (0.35, 2 * h + 0.6, 0.5), (s * h, 0, floor + COL_H - 0.2), mats["column"], root)
    # 腰檐（四周一圈出簷 2.3 m 的屋面，簷下望板與椽）與上層屋身
    eave = (h + 2.3, h + 2.3, h - 0.4, h - 0.4, top, 1.6, 0.15)
    roof("ClockEaveRoof", *eave, mats["roof"], root, under=mats["wood"])
    clock_rafters(acc, eave, h)
    up = 2.8  # 上層屋身邊長的一半
    upper_storey(acc, up, top + 1.0, top + 4.0)
    ztop = top + 1.0 + 2.6
    # 上層斗栱：牆頂（ztop + 0.4）上每面三朵，承上檐
    zq = ztop + 0.4
    for a in (-up, 0.0, up):
        for s in (1, -1):
            zp2 = tower.bracket(acc, a, s * up, zq, 0, s, s=0.6, out=0.45)
            tower.bracket(acc, s * up, a, zq, s, 0, s=0.6, out=0.45)
    for s in (1, -1):
        tower.beam(acc, "Black", (-up - 0.55, s * (up + 0.45), zp2 + 0.05), (up + 0.55, s * (up + 0.45), zp2 + 0.05), 0.15, 0.1)
        tower.beam(acc, "Black", (s * (up + 0.45), -up - 0.55, zp2 + 0.05), (s * (up + 0.45), up + 0.55, zp2 + 0.05), 0.15, 0.1)
    # 上檐簷口高：坡面在撩檐枋外緣處，椽底（瓦面下 BOARD + 0.105 m）恰好壓在枋頂。原本簷口取 ztop，
    # 上層斗栱與撩檐枋（頂高 zp2 + 0.1）穿出上檐瓦面最多 55 cm（review hc-polish 第 1 項）
    top_roof = (up + 2.2, up + 2.2, up * 0.55, 0.15, ztop, 3.3, 0.2)
    z_eave = max(ztop, eave_for(top_roof, up + 0.45 + 0.075, zp2 + 0.1))
    top_roof = top_roof[:4] + (z_eave,) + top_roof[5:]
    roof("ClockRoof", *top_roof, mats["roof"], root, under=mats["wood"])
    clock_rafters(acc, top_roof, up)
    # 正脊（三層脊瓦＋筒瓦）與兩端鴟尾；原為一根方條與兩塊直立的方塊
    zr = z_eave + 3.3
    tower.ridge_stack(acc, (-up * 0.55 - 0.25, 0, zr - 0.05), (up * 0.55 + 0.25, 0, zr - 0.05), 0.34, 0.42)
    for s in (1, -1):
        tower.chiwei(acc, (s * (up * 0.55 + 0.1), 0, zr + 0.36), (-s, 0, 0), 0.95)
    # 鼓、鼓手、亭內四面掛的黑旗
    drum(root, floor, mats)
    drummers(root, floor, vcol_material("ClockDrummerSkin", CLOCK_ROUGH))
    for s in (1, -1):
        box(f"ClockBannerN{s}", (1.4, 0.04, 2.4), (s * SPAN / 2, h, floor + COL_H - 1.8), mats["black"], root)
        box(f"ClockBannerS{s}", (1.4, 0.04, 2.4), (s * SPAN / 2, -h, floor + COL_H - 1.8), mats["black"], root)
    acc.build({"Red": mats["column"], "Black": mats["black"], "Wood": mats["wood"], "Roof": mats["ridge"],
               "Plaster": mats["plaster"]}, root, prefix="ClockAcc")
    print(f"=== clock tower: height {zr + 1.3:.1f} m ===")
    return root


def eave_for(spec, w, z_need):
    """roof() 的簷口高 z0（spec 為其前 7 個參數，其中 z0 不用）：使坡面在半寬 w 處（四邊中較低的一邊、邊中央），
    椽底（瓦面下 tower.BOARD + 0.105，見 clock_rafters）高 z_need。"""
    hx0, hy0, hx1, hy1, _, h, _ = spec

    def u_at(e0, e1):  # 坡面半寬由 e0 收到 e1：半寬 = w 時的 u
        return 1 - (1 - (e0 - w) / (e0 - e1)) ** (1 / 1.4)
    u = min(u_at(hx0, hx1), u_at(hy0, hy1))
    return z_need - h * u ** 1.6 + tower.BOARD + 0.105


def clock_rafters(acc, spec, wall, spacing=0.42):
    """roof()（spec = 其前 7 個參數）簷下的圓椽：每邊每 spacing 一根，自簷口順著望板（瓦面下 tower.BOARD）
    爬到牆或柱線（半寬 wall）為止；靠近翼角的椽止於該處坡面的邊界。三段折線貼合下凹的坡面。"""
    hx0, hy0, hx1, hy1, z0, h, lift = spec

    def u_at(e0, e1, target):  # 坡面半寬由 e0 收到 e1：半寬 = target 時的 u
        f = (e0 - target) / (e0 - e1)
        return 1 - (1 - f) ** (1 / 1.4) if 0 < f < 1 else (0.0 if f <= 0 else 1.0)

    for side in range(4):
        # 南北邊（side 0、2）沿 x 排列、向內收的是 hy；東西邊相反
        e0, e1, l0, l1 = (hy0, hy1, hx0, hx1) if side % 2 == 0 else (hx0, hx1, hy0, hy1)
        u_wall = u_at(e0, e1, wall)
        for a in tower.frange(-l0 + 0.45, l0 - 0.45, spacing):
            u_end = min(u_wall, u_at(l0, l1, abs(a) + 0.12))
            if u_end < 0.08:
                continue

            def at(u, a=a, side=side):
                lat = l0 + (l1 - l0) * (1 - (1 - u) ** 1.4)
                t = (a / lat + 1) / 2 if side in (0, 1) else (1 - a / lat) / 2
                p = roof_point(hx0, hy0, hx1, hy1, z0, h, lift, u, side, t)
                return p - Vector((0, 0, tower.BOARD + 0.055))

            us = [0.02 + (u_end - 0.02) * k / 3 for k in range(4)]
            for u0, u1 in zip(us[:-1], us[1:]):
                tower.cyl(acc, "Wood", at(u0), at(u1), 0.05, 0.05, n=6, smooth=False, grain=True)


def upper_storey(acc, up, z0, z1):
    """鼓樓上層屋身：白灰牆、四角與每面中央朱漆壁柱、牆頂黑漆闌額，每面兩樘直欞窗（朱漆窗框、黑漆欞條）。
    牆頂高出上檐簷口 0.4 m，讓上層斗栱坐在牆上。原為一個木箱貼七根黑條。"""
    tower.block(acc, "Plaster", -up, up, -up, up, z0, z1, skip=("b",))
    for s in (1, -1):
        for a in (-up, 0.0, up):
            for x, y in ((a, s * up), (s * up, a)):
                tower.block(acc, "Red", x - 0.14, x + 0.14, y - 0.14, y + 0.14, z0, z1 - 0.3, grain=True)
        tower.block(acc, "Black", -up - 0.05, up + 0.05, s * up - 0.17, s * up + 0.17, z1 - 0.32, z1)
        tower.block(acc, "Black", s * up - 0.17, s * up + 0.17, -up - 0.05, up + 0.05, z1 - 0.32, z1)
    zw0, zw1 = z0 + 1.0, z1 - 0.75
    for s in (1, -1):
        for c in (-up / 2, up / 2):
            w = 0.85
            for horiz in (True, False):  # 前後牆（沿 x）、兩山牆（沿 y）
                def blk(mat, u0, u1, d0, d1, za, zb):
                    if horiz:
                        tower.block(acc, mat, u0, u1, s * up + d0, s * up + d1, za, zb)
                    else:
                        tower.block(acc, mat, s * up + d0, s * up + d1, u0, u1, za, zb)
                blk("Red", c - w - 0.1, c + w + 0.1, -0.06, 0.06, zw0 - 0.1, zw0)
                blk("Red", c - w - 0.1, c + w + 0.1, -0.06, 0.06, zw1, zw1 + 0.1)
                for u in (c - w - 0.05, c + w + 0.05):
                    blk("Red", u - 0.05, u + 0.05, -0.06, 0.06, zw0, zw1)
                blk("Black", c - w, c + w, -0.015, 0.015, zw0, zw1)  # 窗洞內的暗面
                for k in range(11):
                    u = c - w + 2 * w * (k + 0.5) / 11
                    blk("Black", u - 0.025, u + 0.025, -0.04, 0.04, zw0, zw1)


def merge_static(root):
    """鼓樓的靜態網格（鼓手以外）依材質合併成一個物件：約 200 個網格 → 十來個 draw call。
    join 只保留作用中物件的修改器，故先套用各自的倒角。"""
    statics = [o for o in root.children if o.type == "MESH"]
    for o in statics:
        bpy.context.view_layer.objects.active = o
        for m in list(o.modifiers):
            bpy.ops.object.modifier_apply(modifier=m.name)
    by_mat = {}
    for o in statics:
        by_mat.setdefault(o.data.materials[0].name, []).append(o)
    for name, group in by_mat.items():
        for o in bpy.data.objects:
            o.select_set(o in group)
        bpy.context.view_layer.objects.active = group[0]
        bpy.ops.object.join()
        group[0].name = f"{name}Mesh"
    print(f"=== clock: {len(statics)} static meshes merged into {len(by_mat)} ===")


def export_clock(root):
    merge_static(root)
    objs = [root, *root.children_recursive]
    for o in bpy.data.objects:
        o.select_set(o in objs)
    path = OUT / "clock.glb"
    bpy.ops.export_scene.gltf(filepath=str(path), use_selection=True, export_animations=False,
                              export_apply=True, export_materials="EXPORT", export_image_format="JPEG",
                              export_attributes=False, export_yup=True)
    tris = 0
    dg = bpy.context.evaluated_depsgraph_get()
    for o in objs:
        if o.type == "MESH":
            me = o.evaluated_get(dg).to_mesh()
            me.calc_loop_triangles()
            tris += len(me.loop_triangles)
            o.evaluated_get(dg).to_mesh_clear()
    print(f"=== clock.glb {path.stat().st_size / 1e6:.1f} MB, {tris} triangles ===")


# ---------------------------------------------------------------- 預覽
def preview(cav, clock_root, percent):
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 16
    scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
    scene.render.resolution_percentage = percent
    scene.view_settings.view_transform = "AgX"
    hc.build_ground()
    hc.build_sky()
    mat = vcol_material("CavalryPreview")
    clock_root.location = (0, 60, 0)
    for k, (dx, dy, lod) in enumerate(((0, 0, 0), (2.5, -6, 0), (-2.5, -12, 1))):
        me = cav[lod].data.copy()
        bake_colors(me, {**CAV_PALETTE, 0: ((0.28, 0.13, 0.06) if k != 1 else (0.12, 0.07, 0.04), 0.7),
                         10: ((0.75, 0.55, 0.08), 0.9)})
        o = bpy.data.objects.new(f"CavPreview{k}", me)
        scene.collection.objects.link(o)
        o.data.materials.append(mat)
        o.location = (dx, dy, 0)
        o.rotation_euler.z = math.radians(-60)
    for c in cav:
        c.hide_render = True
    shots = {
        "cavalry": ((7.5, -2.0, 1.7), (0, -6.5, 1.3), 35),
        "clock": ((22, 30, 9), (0, 60, 6), 30),
    }
    for name, (loc, target, lens) in shots.items():
        cam = hc.add_camera(f"Cam_{name}", loc, target, lens)
        scene.camera = cam
        scene.render.filepath = str(ROOT / "renders" / f"human_computer_{name}.png")
        bpy.ops.render.render(write_still=True)
        print(f"=== Rendered preview {name} ===")


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--preview", action="store_true")
    ap.add_argument("--percent", type=int, default=50)
    args = ap.parse_args(argv)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    cav = export_cavalry()
    root = build_clock()
    export_clock(root)
    if args.preview:
        preview(cav, root, args.percent)


if __name__ == "__main__":
    main()
