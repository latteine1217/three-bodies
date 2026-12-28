"""人列計算機的觀陣台：秦代高台城樓，以及台上的秦始皇與隨從。

依原著第十八章與秦代高台建築自行設計（不參考任何改編作品的美術）：
  - 三層收分夯土台：版築（每版 0.9 m 高、上下錯縫）、包磚台基（石土襯、壓面石）、牆腳石砌散水，各層台緣木欄杆；
    南面中央大石階（三段，第一段有中途平台；踏面石板前緣外挑、每階分數塊石、石垂帶）
  - 台頂主殿：朱漆圓柱立於石柱礎、黑漆樑枋、柱頭斗栱（一跳華栱、令栱）與補間人字栱、白灰牆與朱漆護壁、銅釘殿門；
    重檐廡殿頂（筒瓦列與瓦當、數層脊瓦的正脊與垂脊、鴟尾；簷下望板、圓檐椽與方飛椽）；
    殿內御座（席台、几案、屏風）、青銅燈與博山爐、兵器架、北面帷幔
  - 北面突出的觀台：秦始皇站在最前緣面向方陣；持戟衛士、文官、華蓋侍從、信號官，以及牛頓與馮·諾伊曼
  - 台頂四角青銅大鼎、渾儀與圭表；中層一排旗手、北面兩層台站滿傳令兵（士兵網格）；黑色大旗（秦尚黑）
所有幾何依材質累積到各自的 bmesh（Acc），最後每種材質一個物件（名稱以 Platform 開頭，export_web 匯出）：
同材質合併讓 draw call ≈ 材質數。UV 以公尺為單位、依面法線主軸投影（同 common.geometry.uv_box）。
局部座標：原點在台的中軸、地面；Blender Z 向上、+Y 向北（朝方陣）。build.py 把根物件放在 (0, ORIGIN_Y, 0)。
"""

import math
import random

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

from common.nodes import NodeKit

# ---------------------------------------------------------------- 形制尺寸（公尺）
# 三層夯土台：頂面 (x 半寬, y 南緣, y 北緣, 頂高)。南面台階要在每層頂面落腳（第二、三段階梯各需 ~15 m），
# 北面各留 ~4 m 給傳令兵站隊。牆面收分 BATTER：每公尺高外擴 8 cm（秦漢夯土台常見 1:10 上下）
TIERS = [(49.0, -35.0, 20.0, 10.0), (38.0, -19.5, 15.0, 19.0), (27.0, -4.5, 10.0, 28.0)]
BATTER = 0.08
PLINTH = (0.3, 1.2)  # 包磚台基：比夯土牆腳外凸 0.3 m、高 1.2 m
BAND = 0.35  # 台緣磚砌壓沿高
BALCONY = (10.0, 10.0, 24.0)  # 北面觀台頂面：x 半寬、y 南（接第三層）、y 北；頂高 = TOP
TOP = TIERS[-1][3]  # 觀台與台頂高度 28 m
# 踏步：自由視角的擋路射線在腳上 0.5 m、前瞻「本幀步長 + 0.4 m」；兩階合計 < 0.5 m 時射線只會碰到第三階之後的踢面
# （≥ 2 × TREAD = 0.8 m 外），低幀率（dt 0.1 s）或奔跑時也不會被台階卡住
STAIR_W, TREAD, RISE = 10.0, 0.4, 0.245  # RISE 為上限，各段取整數階
CHEEK = 1.0  # 階梯兩側的磚砌垂帶寬
LANDING = 2.5  # 第一段階梯的中途平台深


def _steps(h):
    return math.ceil(h / RISE)


def _flight_run(h):
    return _steps(h) * TREAD


# 第一段：地面 → 第一層，分兩半、中間平台；終點在第一層頂面南緣
F1_START = TIERS[0][1] - 2 * _flight_run(TIERS[0][3] / 2) - LANDING
# 平面範圍（含台基外凸）：build.py 的 PLATFORM 由此算出，建模完成後再以實際網格核對
FOOTPRINT = (
    -(TIERS[0][0] + BATTER * (TIERS[0][3] - BAND) + PLINTH[0]),
    TIERS[0][0] + BATTER * (TIERS[0][3] - BAND) + PLINTH[0],
    F1_START,
    BALCONY[2] + BATTER * (TOP - BAND) + PLINTH[0],
)

# 主殿：外圈簷柱 8 × 3（開間 5 m），中排內柱升高撐上檐；殿基高 0.6 m
HALL_X = [-17.5 + 5.0 * i for i in range(8)]
HALL_Y = (-3.0, 1.5, 6.0)
HALL_BASE = 0.6
COL_H, COL_R = 5.5, 0.34

# 秦始皇站的位置（觀台前緣、面向方陣）：web 端開場鏡頭與自由視角「城樓」位置依此安排
EMPEROR = (0.0, BALCONY[2] - 1.4)

# ---------------------------------------------------------------- 顏色（線性 RGB）
SKIN = (0.46, 0.25, 0.14)  # 暖膚色（線性）；原 0.50/0.33/0.24 飽和度不足，在 AgX 與日光下偏灰白
HAIR = (0.02, 0.016, 0.014)
BLACK_ROBE = (0.022, 0.02, 0.022)  # 玄衣
RED_SKIRT = (0.40, 0.09, 0.035)  # 纁裳
VERMILION = (0.55, 0.06, 0.03)
SILK = (0.66, 0.60, 0.50)
GOLD = (0.62, 0.42, 0.13)
JADE = (0.55, 0.66, 0.52)
LACQUER = (0.035, 0.03, 0.028)  # 漆甲
CORD = (0.42, 0.07, 0.05)
BRONZE = (0.56, 0.37, 0.18)
VERDIGRIS = (0.20, 0.40, 0.34)
# 建築與禮器的青銅（鼎、渾儀、燈、熏爐、兵器、門釘）：出土秦器的暗綠褐鏽色，不見金屬本色。
# 頂點色為線性值：(0.085, 0.062, 0.035) ≈ sRGB (0.32, 0.28, 0.21) 暗褐，(0.045, 0.085, 0.06) ≈ sRGB (0.24, 0.32, 0.27) 暗綠。
# 人物佩件仍用 BRONZE／VERDIGRIS（另一 worker 的範圍）。
AGED_BRONZE = (0.085, 0.062, 0.035)
AGED_VERDIGRIS = (0.045, 0.085, 0.06)
WHITE = (1.0, 1.0, 1.0)


# ---------------------------------------------------------------- 材質
def tex_material(name, tex_id, size, tint=None, rough=None, normal_strength=1.0, rot=0.0, diff="diff"):
    """照片貼圖接 Principled BSDF；tint 以 Multiply 混合（glTF 匯出成 baseColorFactor，同一組貼圖可共用給
    朱漆、黑漆等加色材質）；rough 給定時不接粗糙度貼圖（漆面比原木光滑）。rot 旋轉貼圖（匯出成
    KHR_texture_transform）；diff 選顏色變體（見 NodeKit.pbr）。"""
    mat = bpy.data.materials.new(name)
    k = NodeKit(mat.node_tree)
    bsdf = k.N["Principled BSDF"]
    color, rough_tex, nor = k.pbr(tex_id, k.uv_tile(size, rot=rot), diff=diff)
    if tint is not None:
        color = k.mix(1.0, color, tuple(tint), blend="MULTIPLY")
    k.L.new(color, bsdf.inputs["Base Color"])
    if rough is None:
        k.L.new(rough_tex, bsdf.inputs["Roughness"])
    else:
        bsdf.inputs["Roughness"].default_value = rough
    k.L.new(k.normal_map(nor, normal_strength), bsdf.inputs["Normal"])
    return mat


def vcol_material(name, rough, metallic=0.0):
    """以頂點顏色 Col 上色（人物、青銅）：glTF 匯出成 COLOR_0，three.js 自動啟用 vertexColors。"""
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    attr = nt.nodes.new("ShaderNodeVertexColor")
    attr.layer_name = "Col"
    nt.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metallic
    return mat


# 建築材質（CC0：ambientCG Ground100；Poly Haven rough_wood、brick_wall_08、pavement_01、clay_roof_tiles_02、
# stone_pavers、clay_plaster）。
# 這裡只給材料本身；大尺度色差、牆腳髒污、雨痕、台面積塵在網頁端依世界座標疊加（weathering.js），
# 遠看才不會因 mipmap 平均成一片均勻色。
WOOD_ROT = math.pi / 2  # rough_wood 的木紋沿貼圖 v；轉 90° 後沿 u，與 Acc 的 grain 規則（構件長向為 u）一致
ROOF_TILE = 23 * 0.19  # clay_roof_tiles_02 一張 23 列瓦（自相關週期 89 px / 2048）；每列 0.19 m，兩列對一道筒瓦間距 0.38 m


def lacquer(name, tint, rough):
    """朱漆、黑漆：去色降對比的舊木紋（rough_wood_paint）乘漆色，看得到漆下的木紋與裂紋；法線減弱（漆面填平）。"""
    return tex_material(name, "rough_wood", 0.8, tint=tint, rough=rough, normal_strength=0.35, rot=WOOD_ROT,
                        diff="paint")


def make_materials():
    return {
        # 夯土：水平層理的侵蝕土（ambientCG Ground100，每張 2 m 約 30 道層理 ≈ 夯層厚）；版築的分版在幾何
        # （rammed_wall），每版各取一段貼圖。原為 ground104 每 1.3 m 重複一次、加上每 4 m 一根木壁柱，遠看像直條木板
        "Earth": tex_material("RammedEarth", "ground100", 2.0, tint=(0.95, 0.86, 0.74), normal_strength=0.8),
        # 石材（Poly Haven stone_pavers 長方石塊）：階梯、垂帶、散水、柱礎、台基壓面石
        "Stone": tex_material("Stone", "stone_pavers", 2.4, tint=(0.95, 0.92, 0.88)),
        # 白灰牆（clay_plaster 的 lime 變體：亮度與色相改成石灰牆的米白，保留原圖的抹痕與裂紋）
        "Plaster": tex_material("Plaster", "clay_plaster", 2.0, tint=(0.92, 0.88, 0.82), diff="lime"),
        # 秦磚：青灰。淺色灰縫在遠處 mipmap 平均後整面泛白，tint 壓暗
        "Brick": tex_material("GreyBrick", "brick_wall_08", 1.9, tint=(0.62, 0.62, 0.65)),
        # 秦代方磚約 0.4 m：pavement_01 一張 8 塊
        "Paving": tex_material("Paving", "pavement_01", 3.2, tint=(0.92, 0.88, 0.82)),
        # 風化舊木（原為亮面橡木地板）；tint 讓灰白的舊木偏褐
        "Wood": tex_material("Wood", "rough_wood", 0.8, tint=(0.68, 0.50, 0.36), rot=WOOD_ROT),
        "Red": lacquer("LacquerRed", (0.45, 0.026, 0.008), 0.42),
        "Black": lacquer("LacquerBlack", (0.03, 0.022, 0.018), 0.45),
        # 青灰筒板瓦（clay_roof_tiles_02 去色）；原為歐式石板瓦。UV：u 沿簷口、v 沿坡（hip_roof 的 roof_uv）
        "Roof": tex_material("RoofTiles", "clay_roof_tiles_02_grey", ROOF_TILE, tint=(0.8, 0.8, 0.82)),
        "Bronze": vcol_material("Bronze", 0.42, metallic=0.85),
        "Figures": vcol_material("Figures", 0.82),  # 人物的布料（麻、絲）
        "FigSkin": vcol_material("FigSkin", 0.5),  # 皮膚、頭髮、眼睛
        "FigLacquer": vcol_material("FigLacquer", 0.45),  # 漆甲、漆鞘：半光澤（0.3 在較亮的天空下反出整片白光）
        "FigSilk": vcol_material("FigSilk", 0.42),  # 冕服的絲：玄衣在逆光下靠光澤顯出衣褶
        "Banner": vcol_material("Banner", 0.9),
    }


VCOL = {"Bronze", "Figures", "FigSkin", "FigLacquer", "FigSilk", "Banner"}


# ---------------------------------------------------------------- 依材質累積的網格
class Acc:
    """每種材質一個 bmesh。add() 接受頂點與面（逆時針＝朝外），套用目前的變換 M，
    並依面法線主軸投影 UV（公尺；垂直面以 Z 為 v，夯層與磚縫保持水平；grain=True 時垂直面以 Z 為 u，
    木紋順著柱子）。顏色只寫進頂點顏色材質。"""

    def __init__(self):
        self.parts = {}
        self.M = Matrix.Identity(4)

    def _bm(self, mat):
        if mat not in self.parts:
            bm = bmesh.new()
            uv = bm.loops.layers.uv.new("UVMap")
            col = bm.verts.layers.float_color.new("Col") if mat in VCOL else None
            self.parts[mat] = (bm, uv, col)
        return self.parts[mat]

    def at(self, M):
        """以 with 區塊套用局部變換（人物、器物在自己的座標系建模）。"""
        acc = self

        class _Ctx:
            def __enter__(self):
                self.prev = acc.M
                acc.M = acc.M @ M

            def __exit__(self, *exc):
                acc.M = self.prev

        return _Ctx()

    def add(self, mat, pts, faces, color=WHITE, smooth=False, grain=False, uv=None):
        bm, uvl, col = self._bm(mat)
        if self.M.to_3x3().determinant() < 0:  # 鏡射的局部座標（hand 的右手）：繞序反過來，面才維持朝外
            faces = [tuple(reversed(f)) for f in faces]
        vs = [bm.verts.new(self.M @ Vector(p)) for p in pts]
        if col is not None:
            # color 可為函數 f(局部座標) → rgb：同一形體內依位置上色（綁腿的斜紋、衣緣、唇色）；
            # 或與 pts 等長的 list（逐頂點，形體由程式逐點生成時用：袂的下緣、垂簷的金邊）
            for k, (v, p) in enumerate(zip(vs, pts)):
                c = color(p) if callable(color) else color[k] if isinstance(color, list) else color
                v[col] = (*c, 1.0)
        for f in faces:
            face = bm.faces.new([vs[i] for i in f])
            face.smooth = smooth
            face.normal_update()
            n = face.normal
            if uv is not None:  # 自訂投影 uv(世界座標, 面法線) → (u, v)
                for lp in face.loops:
                    lp[uvl].uv = uv(lp.vert.co, n)
                continue
            ax = max(range(3), key=lambda i: abs(n[i]))
            a, b = [i for i in range(3) if i != ax]
            if grain and ax != 2:
                a, b = b, a
            for lp in face.loops:
                co = lp.vert.co
                lp[uvl].uv = (co[a], co[b])

    def build(self, mats, parent, prefix="Platform"):
        """每種材質一個物件 {prefix}{材質鍵}（mats：材質鍵 → bpy 材質；鼓樓以自己的材質與前綴共用這些建模函式）。"""
        objs = []
        for name, (bm, _, _) in self.parts.items():
            me = bpy.data.meshes.new(f"{prefix}{name}")
            bm.to_mesh(me)
            bm.free()
            o = bpy.data.objects.new(f"{prefix}{name}", me)
            o.data.materials.append(mats[name])
            bpy.context.scene.collection.objects.link(o)
            o.parent = parent
            objs.append(o)
        self.parts = {}
        return objs


# ---------------------------------------------------------------- 基本形體
QUAD_FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


def hexa(acc, mat, bottom, top, **kw):
    """六面體：bottom、top 各 4 點（由上往下看逆時針）。"""
    acc.add(mat, list(bottom) + list(top), QUAD_FACES, **kw)


def box(acc, mat, c, size, **kw):
    x, y, z = c
    sx, sy, sz = (s / 2 for s in size)
    ring = [(x - sx, y - sy), (x + sx, y - sy), (x + sx, y + sy), (x - sx, y + sy)]
    hexa(acc, mat, [(a, b, z - sz) for a, b in ring], [(a, b, z + sz) for a, b in ring], **kw)


def rect_frustum(acc, mat, top_mat, x0, x1, y0, y1, z0, z1, out, **kw):
    """收分台體：頂面 [x0,x1]×[y0,y1] 在 z1，牆腳每邊外擴 out（在 z0）。頂面另給材質（鋪地），不建底面。"""
    b = [(x0 - out, y0 - out, z0), (x1 + out, y0 - out, z0), (x1 + out, y1 + out, z0), (x0 - out, y1 + out, z0)]
    t = [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    acc.add(mat, b + t, QUAD_FACES[2:], **kw)
    if top_mat:
        acc.add(top_mat, t, [(0, 1, 2, 3)], **kw)


def beam(acc, mat, p0, p1, w, h, up=(0, 0, 1), **kw):
    """p0→p1 的方材（斷面 w × h，h 沿 up 方向）。"""
    p0, p1 = Vector(p0), Vector(p1)
    d = (p1 - p0).normalized()
    side = d.cross(Vector(up))
    if side.length < 1e-6:
        side = d.cross(Vector((1, 0, 0)))
    side.normalize()
    u = side.cross(d)
    ring = [-side * w / 2 - u * h / 2, side * w / 2 - u * h / 2, side * w / 2 + u * h / 2, -side * w / 2 + u * h / 2]
    # ring 依 side → u 繞行，而 side × u = (d × up) × d 的方向是 −d：繞序須與 (0, 1, 5, 4) 相反面才朝外
    # （舊繞序六個面全部朝內：陰影的 normalBias 會把取樣點往材料內推，web/scripts/test_hc_figures.mjs 檢查）
    acc.add(mat, [p0 + r for r in ring] + [p1 + r for r in ring],
            [(4, 5, 1, 0), (5, 6, 2, 1), (6, 7, 3, 2), (7, 4, 0, 3), (1, 2, 3, 0), (7, 6, 5, 4)], **kw)


def _frame(d):
    d = Vector(d).normalized()
    a = Vector((1, 0, 0)) if abs(d.x) < 0.9 else Vector((0, 1, 0))
    u = d.cross(a).normalized()
    return u, d.cross(u)


def cyl(acc, mat, p0, p1, r0, r1, n=8, caps=True, sx=1.0, **kw):
    """p0→p1 的錐台（sx：u 方向相對縮放，做扁的形體）。"""
    p0, p1 = Vector(p0), Vector(p1)
    u, v = _frame(p1 - p0)
    pts = []
    for p, r in ((p0, r0), (p1, r1)):
        for i in range(n):
            a = 2 * math.pi * i / n
            pts.append(p + u * (math.cos(a) * r * sx) + v * (math.sin(a) * r))
    faces = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    acc.add(mat, pts, faces, smooth=kw.pop("smooth", True), **kw)
    if caps:
        acc.add(mat, pts[:n], [tuple(reversed(range(n)))], **kw)
        acc.add(mat, pts[n:], [tuple(range(n))], **kw)


def lathe(acc, mat, profile, n=16, c=(0, 0), sx=1.0, sy=1.0, cap_top=True, cap_bottom=True, warp=None, fold=None,
          **kw):
    """繞 Z 軸旋轉的形體：profile = [(r, z)]（由下往上）。warp(x, y, z) → (x, y, z) 可再變形（衣擺拖地）；
    fold = (k, amp, z_top)：z_top 以下加 k 道縱褶，越往下越深（衣擺的垂墜）；或函數 fold(a, z) → 半徑倍率
    （a = 方位角，sin a < 0 為背後；見 robe_fold）。"""
    pts = []
    for r, z in profile:
        for i in range(n):
            a = 2 * math.pi * i / n
            rr = r
            if callable(fold):
                rr *= fold(a, z)
            elif fold and z < fold[2]:
                rr *= 1 + fold[1] * (fold[2] - z) / fold[2] * math.sin(fold[0] * a)
            p = (c[0] + math.cos(a) * rr * sx, c[1] + math.sin(a) * rr * sy, z)
            pts.append(warp(*p) if warp else p)
    m = len(profile)
    faces = [(k * n + i, k * n + (i + 1) % n, (k + 1) * n + (i + 1) % n, (k + 1) * n + i)
             for k in range(m - 1) for i in range(n)]
    acc.add(mat, pts, faces, smooth=kw.pop("smooth", True), **kw)
    if cap_bottom and profile[0][0] > 0:
        acc.add(mat, pts[:n], [tuple(reversed(range(n)))], **kw)
    if cap_top and profile[-1][0] > 0:
        acc.add(mat, pts[-n:], [tuple(range(n))], **kw)


def ellipsoid(acc, mat, c, r, u=10, v=6, **kw):
    prof = [(math.sin(math.pi * k / v), -math.cos(math.pi * k / v)) for k in range(v + 1)]
    pts_prof = [(s, c[2] + z * r[2]) for s, z in prof]
    lathe(acc, mat, pts_prof, n=u, c=c[:2], sx=r[0], sy=r[1], cap_top=False, cap_bottom=False, **kw)


def torus(acc, mat, R, r, n=32, m=6, **kw):
    """XY 平面上的圓環（以 acc.at 擺放方向）。"""
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        for j in range(m):
            b = 2 * math.pi * j / m
            rr = R + r * math.cos(b)
            pts.append((rr * math.cos(a), rr * math.sin(a), r * math.sin(b)))
    # 管斷面（b）× 環（a）的繞序：外赤道處 ∂/∂a × ∂/∂b 才指向外（反過來全部朝內，渾儀的環曾整圈朝內）
    faces = [(((i + 1) % n) * m + j, ((i + 1) % n) * m + (j + 1) % m, i * m + (j + 1) % m, i * m + j)
             for i in range(n) for j in range(m)]
    acc.add(mat, pts, faces, smooth=True, **kw)


def cloth(acc, mat, p0, along, down, nx, ny, amp, waves=2.0, **kw):
    """旗面：p0 為上緣靠旗桿的角，along（水平、離開旗桿）× down 張開；沿法線方向以正弦起伏（靜態的飄動）。"""
    p0, along, down = Vector(p0), Vector(along), Vector(down)
    nrm = along.cross(down).normalized()
    pts = []
    for j in range(ny + 1):
        for i in range(nx + 1):
            s, t = i / nx, j / ny
            w = amp * s * math.sin(math.pi * waves * s + 1.3 * t)
            pts.append(p0 + along * s + down * t + nrm * w)
    faces = [(j * (nx + 1) + i, j * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i)
             for j in range(ny) for i in range(nx)]
    acc.add(mat, pts, faces, smooth=True, **kw)


def place(x, y, z=0.0, rot=0.0):
    """局部座標系：平移到 (x, y, z)，繞 Z 轉 rot（0 = 面向 +Y，即朝方陣）。"""
    return Matrix.Translation((x, y, z)) @ Matrix.Rotation(rot, 4, "Z")


def solid(acc, mat, pts, faces, **kw):
    """凸多面體：依質心把每個面的繞序調成朝外（斗、栱、石塊等手寫頂點的形體不必逐面推繞序）。
    面法線以 Newell 法求（多邊形可為任意凸 n 邊形）。"""
    P = [Vector(p) for p in pts]
    c = sum(P, Vector()) / len(P)
    out = []
    for f in faces:
        n = Vector()
        for i in range(len(f)):
            a, b = P[f[i]], P[f[(i + 1) % len(f)]]
            n += Vector(((a.y - b.y) * (a.z + b.z), (a.z - b.z) * (a.x + b.x), (a.x - b.x) * (a.y + b.y)))
        fc = sum((P[i] for i in f), Vector()) / len(f)
        out.append(tuple(f) if n.dot(fc - c) >= 0 else tuple(reversed(f)))
    acc.add(mat, pts, out, **kw)


HEX_ALL = [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


def block(acc, mat, x0, x1, y0, y1, z0, z1, skip=(), **kw):
    """軸向方塊；skip 為省略的面：'b' 底、't' 頂、'S' 南（−y）、'N'、'W'、'E'（看不到的面不建，省三角形）。"""
    pts = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    keys = ["b", "t", "S", "E", "N", "W"]
    solid(acc, mat, pts, [f for f, k in zip(HEX_ALL, keys) if k not in skip], **kw)


def uv_shift(du, dv):
    """依面法線主軸投影的公尺 UV（同 Acc 預設）再平移 (du, dv)：每塊石、每版夯土各取一段貼圖，打散重複。"""
    def f(co, n):
        ax = max(range(3), key=lambda i: abs(n[i]))
        a, b = [i for i in range(3) if i != ax]
        return (co[a] + du, co[b] + dv)
    return f


def split_run(a0, a1, rng, lo, hi, first=1.0):
    """把 [a0, a1] 分成長 lo~hi 的段（第一段乘 first，用來錯縫）；最後不足 lo/2 的零頭併入前一段。"""
    cuts, a = [a0], a0
    k = 0
    while True:
        a += rng.uniform(lo, hi) * (first if k == 0 else 1.0)
        k += 1
        if a >= a1 - lo / 2:
            break
        cuts.append(a)
    cuts.append(a1)
    return list(zip(cuts[:-1], cuts[1:]))


def prism(acc, mat, prof, o, ax_s, ax_z, ax_w, w0, w1, **kw):
    """凸多邊形斷面 prof = [(s, z)] 沿 ax_w 自 w0 擠出到 w1（o 為原點；ax_s、ax_z 為斷面的兩軸）。"""
    o, ax_s, ax_z, ax_w = Vector(o), Vector(ax_s), Vector(ax_z), Vector(ax_w)
    n = len(prof)
    pts = [o + ax_s * s + ax_z * z + ax_w * w for w in (w0, w1) for s, z in prof]
    faces = [tuple(range(n)), tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    solid(acc, mat, pts, faces, **kw)


# ---------------------------------------------------------------- 夯土台、台階、欄杆
def railing(acc, p0, p1, h=1.1, post=2.2, baluster=0.32):
    """木欄杆（尋杖、盆唇、地栿三道橫木＋直欞）：p0→p1 為欄杆底線，可傾斜（階梯）。"""
    p0, p1 = Vector(p0), Vector(p1)
    L = (p1 - p0).length
    if L < 0.5:
        return
    up = Vector((0, 0, 1))
    for z, w, hh in ((h, 0.12, 0.1), (h * 0.55, 0.08, 0.08), (0.08, 0.14, 0.12)):
        beam(acc, "Wood", p0 + up * z, p1 + up * z, w, hh)
    n_post = max(1, round(L / post))
    for i in range(n_post + 1):
        p = p0.lerp(p1, i / n_post)
        beam(acc, "Wood", p, p + up * (h + 0.12), 0.16, 0.16, up=(1, 0, 0), grain=True)
    n_bal = max(1, round(L / baluster))
    for i in range(n_bal):
        p = p0.lerp(p1, (i + 0.5) / n_bal)
        beam(acc, "Wood", p + up * 0.12, p + up * (h * 0.55 - 0.04), 0.045, 0.045, up=(1, 0, 0), grain=True)


def rail_edges(acc, x0, x1, y0, y1, z, gaps, inset=0.3):
    """矩形台緣的欄杆，gaps = {邊: [(a, b), ...]}：該邊在 a..b（x 或 y）留出入口。邊：S, N, W, E。"""
    x0, x1, y0, y1 = x0 + inset, x1 - inset, y0 + inset, y1 - inset
    edges = {"S": ((x0, y0), (x1, y0), 0), "N": ((x0, y1), (x1, y1), 0),
             "W": ((x0, y0), (x0, y1), 1), "E": ((x1, y0), (x1, y1), 1)}
    for key, (a, b, ax) in edges.items():
        lo, hi = a[ax], b[ax]
        cuts = sorted(gaps.get(key, []))
        segs, cur = [], lo
        for g0, g1 in cuts:
            if g0 > cur:
                segs.append((cur, min(g0, hi)))
            cur = max(cur, g1)
        if cur < hi:
            segs.append((cur, hi))
        for s0, s1 in segs:
            p, q = list(a), list(a)
            p[ax], q[ax] = s0, s1
            railing(acc, (*p, z), (*q, z))


# 版築的全域格網（與網頁端 weathering.js WX_GRID 相同：版的明暗與版縫畫在同一格上，test_hc_figures 第 7 節核對）：
# 版界在 z = LIFT0 + k·LIFT（各層牆頂 z1 − BAND = 9.65、18.65、27.65 都在格上），豎縫在沿牆座標
# s = (s / PANEL_L + 版序 k 的奇偶 × 0.5) 為整數處，s 為網頁世界座標 (x, z) 在牆面水平切向 (−n.z, n.x) 上的投影
LIFT0, LIFT, PANEL_L = 0.65, 0.9, 3.0


def rammed_wall(acc, x, y0, y1, zw, z_from, rng, origin_y):
    """收分夯土牆面的版築：每版 LIFT 高、PANEL_L 長，上下版錯半版；各版前凸 1.5~2.5 cm、版的下緣略鼓出，
    版與版之間留下水平的陰影線與錯開的豎縫（取代舊的木壁柱：遠看不再像一片片直條木板）。版界與豎縫在全域格網上
    （見 LIFT0），網頁端依同一格網給每版不同的明暗。版是貼在收分台體（rect_frustum）外的薄殼：看不到的背面不建；
    每版各取一段貼圖（uv_shift）。origin_y：城樓根物件的 y（換算網頁世界座標）。"""
    def out(z):
        return BATTER * (zw - z)

    if abs((zw - LIFT0) / LIFT - round((zw - LIFT0) / LIFT)) > 1e-6:
        raise ValueError(f"牆頂 {zw} 不在版築格網 LIFT0 + k·LIFT 上：網頁端的版色會與幾何錯開")
    bounds = [zw]
    while bounds[-1] - LIFT > z_from + 0.05:
        bounds.append(bounds[-1] - LIFT)
    bounds.append(z_from)
    bounds.reverse()

    up = Vector((0, 0, 1))
    faces = (((0, -1), (0.0, y0), x), ((0, 1), (0.0, y1), x),
             ((-1, 0), (-x, (y0 + y1) / 2), (y1 - y0) / 2), ((1, 0), (x, (y0 + y1) / 2), (y1 - y0) / 2))
    for (nx, ny), (cx, cy), half in faces:
        n = Vector((nx, ny, 0))
        t = up.cross(n)  # 從牆外看向右
        C = Vector((cx, cy, 0))
        s0 = ny * cx - nx * (cy + origin_y)  # 牆面中心的沿牆座標 s；沿 t 前進 a 時 s = s0 − a

        def P(a, z, off, C=C, t=t, n=n):
            return C + t * a + n * off + up * z

        for za, zb in zip(bounds[:-1], bounds[1:]):
            gi = math.floor(((za + zb) / 2 - LIFT0) / LIFT)  # 全域版序
            hm = half + out((za + zb) / 2)
            # 豎縫：s / PANEL_L + (gi 奇偶) / 2 為整數 → a = s0 − PANEL_L·(m − (gi 奇偶) / 2)
            off = 0.5 * (gi % 2)
            m0, m1 = math.ceil((s0 - hm) / PANEL_L + off), math.floor((s0 + hm) / PANEL_L + off)
            cuts = sorted(s0 - PANEL_L * (m - off) for m in range(m0, m1 + 1))
            cuts = [c for c in cuts if -hm + 0.3 < c < hm - 0.3]
            edges = [-hm] + cuts + [hm]
            runs = list(zip(edges[:-1], edges[1:]))
            for i, (a0, a1) in enumerate(runs):
                d = rng.uniform(0.015, 0.025)  # 各版前凸量：差太多時豎縫的錯台比水平版線醒目，像砌石
                ob, ot = out(za) + d + 0.012, out(zb) + d  # 版的下緣略鼓出：上一版的底在下一版頂之外，形成水平陰影線
                back = 0.03 + rng.uniform(0.0, 0.01)  # 各版不同：相鄰版的背面頂點不重合（不焊成一塊，法線檢查才有意義）
                back_b, back_t = out(za) - back, out(zb) - back
                end0 = i == 0
                end1 = i == len(runs) - 1
                ab0 = -(half + ob) if end0 else a0  # 牆角的版延伸到收分斜邊（各 z 不同）
                at0 = -(half + ot) if end0 else a0
                ab1 = half + ob if end1 else a1
                at1 = half + ot if end1 else a1
                pts = [P(ab0, za, back_b), P(ab1, za, back_b), P(at1, zb, back_t), P(at0, zb, back_t),
                       P(ab0, za, ob), P(ab1, za, ob), P(at1, zb, ot), P(at0, zb, ot)]
                solid(acc, "Earth", pts, [(4, 5, 6, 7), (0, 1, 5, 4), (3, 2, 6, 7), (0, 4, 7, 3), (1, 2, 6, 5)],
                      uv=uv_shift(rng.uniform(0, 4), rng.uniform(0, 4)))


def stone_ring(acc, x0, x1, y0, y1, w, za, z_in, z_out, mat="Stone"):
    """矩形外圍一圈石帶（散水、台基壓面石）：內緣為矩形 [x0, x1] × [y0, y1]、外擴 w；頂面內緣高 z_in、外緣 z_out
    （散水向外洩水），底 za。四邊各一塊梯形石，角上斜接。"""
    inner = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    outer = [(x0 - w, y0 - w), (x1 + w, y0 - w), (x1 + w, y1 + w), (x0 - w, y1 + w)]
    for i in range(4):
        j = (i + 1) % 4
        ring = [inner[i], inner[j], outer[j], outer[i]]
        zt = [z_in, z_in, z_out, z_out]
        pts = [(a, b, za) for a, b in ring] + [(a, b, z) for (a, b), z in zip(ring, zt)]
        solid(acc, mat, pts, HEX_ALL[1:])


def tier(acc, x, y0, y1, z0, z1, rng, origin_y, apron=1.4):
    """一層夯土台：收分夯土牆（版築）＋包磚台基（底下石土襯、頂上壓面石）＋台緣磚砌壓沿（其頂面即鋪地的台面）
    ＋牆腳外一圈石砌散水（apron 寬，接地面或下層台面）。夯土牆只到壓沿下緣，台面只有一層。"""
    zw = z1 - BAND
    out = BATTER * (zw - z0)
    rect_frustum(acc, "Earth", None, -x, x, y0, y1, z0, zw, out)
    po, ph = PLINTH
    rammed_wall(acc, x, y0, y1, zw, z0 + ph - 0.2, rng, origin_y)
    # 台基包磚：牆腳一圈，底部外凸 PLINTH[0]
    top_out = BATTER * (zw - z0 - ph) + 0.05
    rect_frustum(acc, "Brick", "Brick", -x - top_out, x + top_out, y0 - top_out, y1 + top_out, z0, z0 + ph,
                 po + out - top_out)
    # 壓面石：蓋住台基頂與夯土牆腳的交接（外挑 6 cm），夯土版自其下長出
    ci = BATTER * (zw - z0 - ph) - 0.04
    stone_ring(acc, -x - ci, x + ci, y0 - ci, y1 + ci, top_out + 0.06 - ci, z0 + ph - 0.03, z0 + ph + 0.11,
               z0 + ph + 0.1)
    # 土襯石：台基底一圈外凸 5 cm、高 0.22 m
    bo = po + out
    stone_ring(acc, -x - bo + 0.02, x + bo - 0.02, y0 - bo + 0.02, y1 + bo - 0.02, 0.07, z0 - 0.02, z0 + 0.22,
               z0 + 0.22)
    # 散水：土襯外向外洩水的石板帶與外緣牙子石
    a0 = bo + 0.05
    stone_ring(acc, -x - a0, x + a0, y0 - a0, y1 + a0, apron, z0 - 0.08, z0 + 0.07, z0 + 0.03)
    stone_ring(acc, -x - a0 - apron, x + a0 + apron, y0 - a0 - apron, y1 + a0 + apron, 0.16, z0 - 0.1, z0 + 0.09,
               z0 + 0.09)
    # 台緣壓沿：外凸 5 cm 的磚帶，頂面鋪石即台面
    rect_frustum(acc, "Brick", "Paving", -x - 0.05, x + 0.05, y0 - 0.05, y1 + 0.05, zw, z1, 0.0)


NOSE = 0.03  # 踏面石板前緣外挑
SLAB = 0.08  # 踏面石板厚


def step(acc, y, z_base, z_top, rng, depth=TREAD):
    """一階：沿寬度分 3~5 塊石（接縫 1.2 cm），每塊是踢面石（自下方台面升起）上壓一塊前緣外挑 3 cm 的踏面石板，
    前緣的陰影讓遠看也分得出一階一階。各塊各取一段貼圖、高度差 ±4 mm（踏面高度上限仍為 RISE）。"""
    hw = STAIR_W / 2
    g = 0.006
    for a0, a1 in split_run(-hw, hw, rng, 1.6, 3.2, first=rng.uniform(0.4, 1.0)):
        uv = uv_shift(rng.uniform(0, 4), rng.uniform(0, 4))
        zt = z_top - rng.uniform(0.0, 0.008)
        block(acc, "Stone", a0 + g, a1 - g, y, y + depth, z_base, zt - SLAB, skip=("b", "t", "N"), uv=uv)
        block(acc, "Stone", a0 + g, a1 - g, y - NOSE, y + depth, zt - SLAB, zt, uv=uv)


def stair_flight(acc, y_start, z_base, height, rng, landing_at=None):
    """南面中央階梯一段：自 y_start 向北升 height。landing_at = 中途平台高度（相對 z_base）。
    每階只到自己的踏面寬（沒有 z-fighting）；兩側石砌垂帶：帶身＋頂上順坡的垂帶石（兩側各外挑 4 cm）、
    前端立面的象眼石，垂帶上木欄杆。回傳終點 y。"""
    parts = [height] if landing_at is None else [landing_at, height - landing_at]
    y, z = y_start, z_base
    hw = STAIR_W / 2
    rail_pts = []
    for k, h in enumerate(parts):
        n = _steps(h)
        rise = h / n
        y_a, z_a = y, z
        for i in range(n):
            step(acc, y, z_base, z + rise, rng)
            y += TREAD
            z += rise
        rail_pts.append(((y_a, z_a), (y, z)))
        if k < len(parts) - 1:  # 中途平台：大塊石板
            for a0, a1 in split_run(-hw, hw, rng, 2.0, 3.4):
                block(acc, "Stone", a0 + 0.006, a1 - 0.006, y, y + LANDING, z_base, z, skip=("b",),
                      uv=uv_shift(rng.uniform(0, 4), rng.uniform(0, 4)))
            rail_pts.append(((y, z), (y + LANDING, z)))
            y += LANDING
    for s in (-1, 1):  # 垂帶：頂面高出踏步 0.3 m，順著階梯斜上
        xc = s * (hw + CHEEK / 2)
        for (ya, za), (yb, zb) in rail_pts:
            x0, x1 = xc - CHEEK / 2, xc + CHEEK / 2
            hexa(acc, "Stone", [(x0, ya, z_base), (x1, ya, z_base), (x1, yb, z_base), (x0, yb, z_base)],
                 [(x0, ya, za + 0.16), (x1, ya, za + 0.16), (x1, yb, zb + 0.16), (x0, yb, zb + 0.16)])
            cap = [(x0 - 0.04, ya - 0.04, za + 0.16), (x1 + 0.04, ya - 0.04, za + 0.16),
                   (x1 + 0.04, yb, zb + 0.16), (x0 - 0.04, yb, zb + 0.16)]
            hexa(acc, "Stone", cap, [(a, b, c + 0.16) for a, b, c in cap])
            railing(acc, (xc, ya, za + 0.32), (xc, yb, zb + 0.32))
    return y


def build_terraces(acc, origin_y):
    rng = random.Random(20261228)
    for k, (x, y0, y1, z1) in enumerate(TIERS):
        tier(acc, x, y0, y1, TIERS[k - 1][3] if k else 0.0, z1, rng, origin_y, apron=1.4 if k == 0 else 0.6)
    bx, by0, by1 = BALCONY
    tier(acc, bx, by0, by1, 0.0, TOP, rng, origin_y)  # 觀台：自地面起的獨立墩台，穿過下兩層台的北緣

    # 南面中央大階梯：三段，第一段有中途平台；各段終點在上一層頂面南緣
    stair_flight(acc, F1_START, 0.0, TIERS[0][3], rng, landing_at=TIERS[0][3] / 2)
    for (_, _, _, za), (_, yb, _, zb) in zip(TIERS[:-1], TIERS[1:]):
        stair_flight(acc, yb - _flight_run(zb - za), za, zb - za, rng)
    # 第一段階梯的土襯（鋪磚，埋在第一階下）：城樓平面範圍以 Earth／Brick／Paving 網格核對（build.py PLATFORM），
    # 階梯改用石材後由它標出南端 F1_START
    block(acc, "Paving", -STAIR_W / 2, STAIR_W / 2, F1_START, F1_START + TREAD, -0.05, 0.01)
    # 階前月台：第一階前 3 m 的石板地
    for a0, a1 in split_run(-STAIR_W / 2 - CHEEK, STAIR_W / 2 + CHEEK, rng, 1.8, 3.0):
        block(acc, "Stone", a0 + 0.006, a1 - 0.006, F1_START - 3.0, F1_START - NOSE, -0.08, 0.05, skip=("b",),
              uv=uv_shift(rng.uniform(0, 4), rng.uniform(0, 4)))

    # 台緣欄杆：南面讓出階梯，北面讓出觀台（各層高度上觀台的半寬含收分）
    sgap = (-STAIR_W / 2 - CHEEK, STAIR_W / 2 + CHEEK)
    for x, y0, y1, z1 in TIERS:
        half = bx + BATTER * (TOP - z1) + 0.2 if z1 < TOP else bx
        rail_edges(acc, -x, x, y0, y1, z1, {"S": [sgap], "N": [(-half, half)]})
    rail_edges(acc, -bx, bx, by0, by1, TOP, {"S": [(-bx, bx)]})


# ---------------------------------------------------------------- 主殿（重檐廡殿頂）
def roof_z(z0, z1, t):
    """屋面高度：舉折讓近簷處較平、近脊處較陡（秦代屋面平緩，不做明清式起翹）。"""
    return z0 + (z1 - z0) * t * (0.6 + 0.4 * t)


BOARD = 0.12  # 望板（屋面下的木板）在瓦面下的深度


def frame_at(o, z_dir, x_dir):
    """局部座標系：原點 o、局部 Z 沿 z_dir、局部 X 沿 x_dir（與 z_dir 正交化）。"""
    z = Vector(z_dir).normalized()
    x = (Vector(x_dir) - z * Vector(x_dir).dot(z)).normalized()
    y = z.cross(x)
    M = Matrix((x, y, z)).transposed().to_4x4()
    M.translation = Vector(o)
    return M


def wadang(acc, p, tang, lateral, r):
    """瓦當：筒瓦簷口端的圓形瓦頭（外緣凸起的邊輪、中心乳丁），面朝屋面下坡方向 −tang。"""
    prof = [(r * 1.08, 0.0), (r * 1.08, 0.035), (r * 0.86, 0.035), (r * 0.82, 0.022), (r * 0.3, 0.022),
            (r * 0.22, 0.04), (0.0, 0.045)]
    with acc.at(frame_at(p - tang * 0.01, -tang, lateral)):
        lathe(acc, "Roof", prof, n=8, smooth=False)


def up_uv(co, n):
    """脊與鴟尾的 UV：v = z（沿面向上遞增，瓦紋不倒置；test_hc_figures 第 7 節檢查屋瓦材質的坡面），u 沿面的水平方向；
    近水平的面（|n.z| > 0.965，v = z 會退化）改用平面投影。"""
    if abs(n.z) > 0.965:
        return (co.x, co.y)
    h = Vector((-n.y, n.x, 0)).normalized()
    return (co.dot(h), co.z)


def ridge_stack(acc, p0, p1, w, h, courses=3):
    """脊：數層逐層內收的脊瓦（線道瓦、當溝、正通脊），頂上一道筒瓦。p0→p1 為脊底中線。"""
    p0, p1 = Vector(p0), Vector(p1)
    z = 0.0
    for k in range(courses):
        ww = w * (1.0 - 0.12 * k)
        hh = h / courses
        beam(acc, "Roof", p0 + Vector((0, 0, z + hh / 2)), p1 + Vector((0, 0, z + hh / 2)), ww, hh, uv=up_uv)
        z += hh
    cyl(acc, "Roof", p0 + Vector((0, 0, z)), p1 + Vector((0, 0, z)), w * 0.3, w * 0.3, n=8, uv=up_uv)


def chiwei(acc, base, inward, h, mat="Roof", up=Vector((0, 0, 1))):
    """鴟尾（正脊兩端；漢代起有、唐代定型的魚尾形脊飾）：底寬、向上收窄並向脊內彎的尾身，
    外側（背）一道鰭脊、內側一排鰭片。base 為尾底中心；inward 為朝脊中央的水平方向。"""
    inward = Vector(inward).normalized()
    side = up.cross(inward)
    base = Vector(base)
    K = 9
    rings = []
    for k in range(K + 1):
        t = k / K
        c = base + up * (h * t) + inward * (0.34 * h * t * t - 0.05 * h * t)
        wu = 0.5 * h * (1 - 0.75 * t) ** 0.9 + 0.04 * h  # 沿脊方向的寬
        th = 0.16 * h * (1 - 0.55 * t) + 0.02  # 厚
        back = -inward * (wu * 0.5 + 0.06 * h * math.sin(math.pi * t))  # 背部外鼓
        rings.append([c + back - side * th, c + back + side * th, c + inward * wu * 0.5 + side * th * 0.8,
                      c + inward * wu * 0.5 - side * th * 0.8])
    # 一個封閉的殼：各節側面依該節（凸）的中心定繞序，兩端蓋依鄰節中心（分節的凸塊會在節間留下重合的內部面）
    pts = [p for r in rings for p in r]
    faces = []
    for k in range(K):
        c = sum(rings[k] + rings[k + 1], Vector()) / 8
        for i in range(4):
            faces.append(((4 * k + i, 4 * k + (i + 1) % 4, 4 * k + 4 + (i + 1) % 4, 4 * k + 4 + i), c))
    faces.append(((0, 1, 2, 3), sum(rings[0] + rings[1], Vector()) / 8))
    faces.append(((4 * K, 4 * K + 1, 4 * K + 2, 4 * K + 3), sum(rings[K - 1] + rings[K], Vector()) / 8))
    out = []
    for f, c in faces:
        P = [pts[i] for i in f]
        n = (P[2] - P[0]).cross(P[3] - P[1])
        out.append(f if n.dot(sum(P, Vector()) / 4 - c) >= 0 else tuple(reversed(f)))
    acc.add(mat, pts, out, uv=up_uv)
    for k in range(2, K - 1):  # 內側鰭片：向上斜的小三角板
        a = rings[k]
        c = (a[2] + a[3]) / 2
        tip = c + inward * 0.12 * h + up * 0.1 * h
        pts = [c - up * 0.04 * h - side * 0.03, c - up * 0.04 * h + side * 0.03, tip + side * 0.02,
               tip - side * 0.02, c + up * 0.06 * h]
        solid(acc, mat, pts, [(0, 1, 2, 3), (0, 3, 4), (1, 4, 2), (0, 4, 1), (3, 2, 4)], uv=up_uv)


def hip_roof(acc, cy, outer, inner, z0, z1, K=6, row=0.38, tile_r=0.085, chiwei_h=0.0):
    """廡殿屋面：簷口矩形 outer = (ex0, ey0) 在 z0，往上收到 inner = (ex1, ey1) 在 z1；ey1 = 0 時收成正脊。
    外加筒瓦列（半圓斷面沿屋面爬升，簷口端加圓形瓦當）、垂脊與正脊（數層脊瓦；chiwei_h > 0 時兩端鴟尾）、
    簷口大連檐；屋面下：望板（木板，從簷下與殿內仰看是木構而不是瓦面的背面）、圓形檐椽順坡到上緣，
    簷口一段方形飛椽。"""
    (ex0, ey0), (ex1, ey1) = outer, inner

    def ring(t, dz=0.0):
        ex, ey, z = ex0 + (ex1 - ex0) * t, ey0 + (ey1 - ey0) * t, roof_z(z0, z1, t) + dz
        return [(ex, cy + ey, z), (-ex, cy + ey, z), (-ex, cy - ey, z), (ex, cy - ey, z)]

    faces = []
    for k in range(K):
        a, b = 4 * k, 4 * (k + 1)
        for i in range(4):
            j = (i + 1) % 4
            if ey1 == 0 and k == K - 1 and i in (1, 3):  # 收到正脊：兩側坡面成三角形
                faces.append((a + i, a + j, b + i))
            else:
                faces.append((a + i, a + j, b + j, b + i))
    pts = [p for k in range(K + 1) for p in ring(k / K)]

    def roof_uv(co, n):
        # 瓦壟沿坡：前後坡 u 沿簷口（x）、兩山坡 u 沿 y；依面法線主軸投影的話兩山坡的瓦壟會與簷口平行。
        # 瓦片有上下搭接的方向（貼圖上端 = +v 為上瓦窄頭），四坡都要沿坡向上 +v、從坡外看 +u 向右（不鏡射）：
        # 北坡、東坡向上是 −y、−x，原本取 v = y、x 使搭接上下顛倒（review r4 Finding 4）
        if abs(n.x) > abs(n.y):
            return (co.y, -co.x) if n.x > 0 else (-co.y, co.x)
        return (-co.x, -co.y) if n.y > 0 else (co.x, co.y)

    acc.add("Roof", pts, faces, uv=roof_uv)
    # 望板：瓦面下 BOARD 的同形曲面，繞序反過來朝下
    under = [p for k in range(K + 1) for p in ring(k / K, -BOARD)]
    acc.add("Wood", under, [tuple(reversed(f)) for f in faces])
    # 望板外緣封口（簷口側立面），由大連檐蓋住外側
    e, eu = ring(0.0), ring(0.0, -BOARD)
    for i in range(4):
        j = (i + 1) % 4
        acc.add("Wood", [e[i], e[j], eu[j], eu[i]], [(3, 2, 1, 0)])

    # 簷口大連檐：沿外緣的立板
    for i in range(4):
        p, q = Vector(e[i]), Vector(e[(i + 1) % 4])
        beam(acc, "Black", p - Vector((0, 0, 0.16)), q - Vector((0, 0, 0.16)), 0.12, 0.26)

    def rafters(side, axis):
        """一坡的椽：axis = 0 時為前後坡（沿 x 排列、順 y 爬升），1 為兩山坡。"""
        e_a, e_b = (ex0, ey0) if axis == 0 else (ey0, ex0)  # 沿簷口半長、簷口到中線
        i_a, i_b = (ex1, ey1) if axis == 0 else (ey1, ex1)
        for a in frange(-e_a + 0.3, e_a - 0.3, 0.45):
            t_end = 1.0 if abs(a) <= i_a else (e_a - abs(a)) / (e_a - i_a)
            if t_end < 0.12:
                continue

            def at(t, drop, a=a):
                b = e_b + (i_b - e_b) * t
                z = roof_z(z0, z1, t) - BOARD - drop
                return Vector((a, cy + side * b, z)) if axis == 0 else Vector((side * b, cy + a, z))

            span = e_b - i_b
            t_fly = min(t_end, 1.3 / span)
            # 飛椽：簷口方椽，自連檐內 4 cm 起
            beam(acc, "Wood", at(0.04 / span, 0.055), at(t_fly, 0.055), 0.1, 0.1, grain=True)
            # 檐椽：圓椽，自簷口內 0.5 m 起順坡到上緣（兩段折線貼合下凹的屋面）
            ts = [0.5 / span] + [t_end * k / 3 for k in range(1, 4)]
            ts = sorted(t for t in ts if t >= 0.5 / span - 1e-9)
            for t0, t1 in zip(ts[:-1], ts[1:]):
                cyl(acc, "Wood", at(t0, 0.075), at(t1, 0.075), 0.068, 0.068, n=6, smooth=False, grain=True)

    for side in (1, -1):
        rafters(side, 0)
        rafters(side, 1)

    # 筒瓦列：前後坡沿 x、兩山坡沿 y 每 row 一列；簷口端圓形瓦當
    def tile_row(path, lateral):
        sec = [math.pi * i / 4 for i in range(5)]
        ring_pts = []
        tang0 = None
        for k, p in enumerate(path):
            tang = (path[min(k + 1, len(path) - 1)] - path[max(k - 1, 0)]).normalized()
            if k == 0:
                tang0 = tang
            nrm = lateral.cross(tang).normalized()
            if nrm.z < 0:
                nrm = -nrm
            for a in sec:
                ring_pts.append(p + (lateral * math.cos(a) + nrm * math.sin(a)) * tile_r)
        m = len(sec)
        faces = [(k * m + i, k * m + i + 1, (k + 1) * m + i + 1, (k + 1) * m + i)
                 for k in range(len(path) - 1) for i in range(m - 1)]
        acc.add("Roof", ring_pts, faces)
        wadang(acc, path[0], tang0, lateral, tile_r)

    def ts_until(t_end):
        n = max(2, math.ceil(t_end * K))
        return [t_end * i / n for i in range(n + 1)]

    for side in (1, -1):
        for x in frange(-ex0 + row / 2, ex0 - row / 2, row):
            t_end = 1.0 if abs(x) <= ex1 else (ex0 - abs(x)) / (ex0 - ex1)
            if t_end < 0.04:
                continue
            path = [Vector((x, cy + side * (ey0 + (ey1 - ey0) * t), roof_z(z0, z1, t))) for t in ts_until(t_end)]
            tile_row(path, Vector((side, 0, 0)))
        for y in frange(-ey0 + row / 2, ey0 - row / 2, row):
            t_end = 1.0 if abs(y) <= ey1 else (ey0 - abs(y)) / (ey0 - ey1)
            if t_end < 0.04:
                continue
            path = [Vector((side * (ex0 + (ex1 - ex0) * t), cy + y, roof_z(z0, z1, t))) for t in ts_until(t_end)]
            tile_row(path, Vector((0, -side, 0)))

    # 垂脊：四個轉角沿斜脊到上緣（兩層脊瓦），簷角收頭一塊勾頭；正脊：三層脊瓦＋鴟尾
    top = ring(1.0)
    for i in range(4):
        corner, end = Vector(e[i]), Vector(top[i])
        d = (end - corner).normalized()
        ridge_stack(acc, corner + Vector((0, 0, 0.05)), end + Vector((0, 0, 0.05)), 0.34, 0.3, courses=2)
        wadang(acc, corner + Vector((0, 0, 0.2)), d, Vector((-d.y, d.x, 0)).normalized(), 0.16)
    if ey1 == 0:
        ridge_stack(acc, Vector((-ex1 - 0.2, cy, z1)), Vector((ex1 + 0.2, cy, z1)), 0.55, 0.7)
        if chiwei_h > 0:
            for s in (1, -1):
                chiwei(acc, (s * (ex1 + 0.05), cy, z1 + 0.62), (-s, 0, 0), chiwei_h)


def frange(a, b, step):
    n = int(math.floor((b - a) / step + 1e-6))
    return [a + i * step for i in range(n + 1)]


def dou(acc, mat, c, w, h, along=(1, 0)):
    """斗：上部斗耳＋斗平（方塊，60% 高）、下部斗欹（向下收到 72% 寬的斜面）。c = 斗底中心。"""
    x, y, z = c
    ax = Vector((along[0], along[1], 0)).normalized()
    ay = Vector((-ax.y, ax.x, 0))

    def sq(hw, zz):
        return [tuple(Vector((x, y, zz)) + ax * sx * hw + ay * sy * hw) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]

    # 一個封閉的實體（兩個 hexa 疊起來會有一對重合的內部面，法線檢查的射線奇偶會失效）
    pts = sq(w * 0.36, z) + sq(w / 2, z + 0.4 * h) + sq(w / 2, z + h)
    faces = [(0, 1, 2, 3), (8, 9, 10, 11)] + [(r + i, r + (i + 1) % 4, r + 4 + (i + 1) % 4, r + 4 + i)
                                               for r in (0, 4) for i in range(4)]
    solid(acc, mat, pts, faces)


def gong(acc, mat, c, along, L, h, th):
    """栱：沿 along 長 L、高 h、厚 th 的木枋，兩端下緣卷殺（四瓣弧線收到 55% 高）。c = 栱底中心。"""
    ax = Vector((along[0], along[1], 0)).normalized()
    side = Vector((-ax.y, ax.x, 0))
    k = 0.22 * L  # 卷殺長
    prof = [(-L / 2 + k, 0.0), (L / 2 - k, 0.0)]
    for j in range(1, 4):
        th_ = j / 4 * math.pi / 2
        prof.append((L / 2 - k + k * math.sin(th_), 0.55 * h * (1 - math.cos(th_))))
    prof += [(L / 2, 0.55 * h), (L / 2, h), (-L / 2, h), (-L / 2, 0.55 * h)]
    for j in range(3, 0, -1):
        th_ = j / 4 * math.pi / 2
        prof.append((-L / 2 + k - k * math.sin(th_), 0.55 * h * (1 - math.cos(th_))))
    prism(acc, mat, prof, c, ax, (0, 0, 1), side, -th / 2, th / 2, grain=True)


def bracket(acc, x, y, z, nx, ny, s=1.0, out=0.75):
    """柱頭斗栱（依漢代陶樓明器與《營造法式》的一跳華栱、令栱）：櫨斗承泥道栱（一斗三升）與向外挑出的華栱，
    華栱端交互斗承令栱（三散斗）與替木，其上即撩檐枋（build_hall 另建）。(nx, ny) 為朝外方向；s 為整組縮放、
    out 為華栱挑出長（≈ 撩檐枋到柱中心的距離）。斗用黑漆、栱用朱漆。高約 0.72 s。"""
    n = Vector((nx, ny, 0))
    t = Vector((abs(ny), abs(nx), 0))  # 沿牆
    p = Vector((x, y, z))
    zl = 0.24 * s  # 櫨斗高
    dou(acc, "Black", p, 0.6 * s, zl, along=t)
    zg = z + zl - 0.08 * s  # 栱底：坐進斗口
    hg, tg = 0.22 * s, 0.2 * s
    gong(acc, "Red", p + Vector((0, 0, zg - z)), t, 1.5 * s, hg, tg)  # 泥道栱
    gong(acc, "Red", p + n * (out * 0.45 - 0.15 * s) + Vector((0, 0, zg - z)), n, out * 0.9 + 0.6 * s, hg, tg)  # 華栱
    zs = zg + hg - 0.05 * s
    for a in (-0.58, 0.0, 0.58):
        dou(acc, "Black", p + t * a * s + Vector((0, 0, zs - z)), 0.3 * s, 0.15 * s, along=t)
    q = p + n * out
    dou(acc, "Black", q + Vector((0, 0, zs - z)), 0.32 * s, 0.15 * s, along=t)  # 交互斗
    zl2 = zs + 0.15 * s - 0.05 * s
    gong(acc, "Red", q + Vector((0, 0, zl2 - z)), t, 1.3 * s, hg * 0.9, tg)  # 令栱
    zs2 = zl2 + hg * 0.9 - 0.05 * s
    for a in (-0.5, 0.0, 0.5):
        dou(acc, "Black", q + t * a * s + Vector((0, 0, zs2 - z)), 0.28 * s, 0.13 * s, along=t)
    zt = zs2 + 0.13 * s
    beam(acc, "Black", q - t * 0.85 * s + Vector((0, 0, zt - z + 0.06 * s)),
         q + t * 0.85 * s + Vector((0, 0, zt - z + 0.06 * s)), 0.2 * s, 0.12 * s)  # 替木
    return zt + 0.12 * s  # 撩檐枋底


def renzi(acc, p0, p1, z0, z1):
    """補間的人字栱（漢代石闕、明器與北朝石窟常見）：額枋上兩根斜撐成 ∧，頂上一斗承柱頭枋。
    p0、p1 為兩柱（只取 x、y），z0 為額枋頂、z1 為斗頂（= 柱頭枋底）。"""
    p0, p1 = Vector(p0), Vector(p1)
    m = (p0 + p1) / 2
    d = (p1 - p0).normalized()
    zd = z1 - 0.18
    for s in (-1, 1):
        a = Vector((m.x, m.y, z0 + 0.05)) + d * s * 0.8
        b = Vector((m.x, m.y, zd + 0.02)) + d * s * 0.1
        beam(acc, "Red", a, b, 0.16, 0.14, up=(d.y, -d.x, 0))
    dou(acc, "Black", (m.x, m.y, zd), 0.34, 0.18, along=(d.x, d.y))


def door(acc, x0, x1, y, z, h, wall):
    """殿門：朱漆門框（門柱、門楣、木門檻），兩扇黑漆木門向內開 70°，各 5 × 5 銅門釘與一枚銜環鋪首。"""
    t = wall / 2
    for x in (x0, x1):
        block(acc, "Red", x - 0.12, x + 0.12, y - t - 0.04, y + t + 0.04, z, z + h)
    block(acc, "Red", x0 - 0.3, x1 + 0.3, y - t - 0.05, y + t + 0.05, z + h, z + h + 0.35)
    block(acc, "Wood", x0 + 0.12, x1 - 0.12, y - t, y + t, z, z + 0.18)
    w = (x1 - x0) / 2 - 0.14
    for s in (-1, 1):  # s = −1：西扇，鉸在 x0
        hinge = Vector((x0 + 0.13 if s < 0 else x1 - 0.13, y + t - 0.05, z + 0.18))
        ang = s * math.radians(70)  # 向北（殿內）開
        R = Matrix.Rotation(-ang, 4, "Z")
        with acc.at(Matrix.Translation(hinge) @ R):
            xs = (0.0, w) if s < 0 else (-w, 0.0)
            block(acc, "Black", xs[0], xs[1], 0.0, 0.08, 0.0, h - 0.2, grain=True)
            for i in range(5):
                for j in range(5):
                    u = xs[0] + w * (i + 0.5) / 5
                    aged_bronze(acc, block, u - 0.035, u + 0.035, -0.03, 0.0, 0.5 + j * (h - 1.0) / 4 - 0.035,
                               0.5 + j * (h - 1.0) / 4 + 0.035)
            u = xs[1] - 0.25 if s < 0 else xs[0] + 0.25
            with acc.at(Matrix.Translation((u, -0.05, h * 0.48)) @ Matrix.Rotation(math.pi / 2, 4, "X")):
                aged_bronze(acc, torus, 0.12, 0.018, n=16, m=6)


def screen(acc, x, y, z, w=5.4, h=2.6):
    """屏風：三扇黑漆框、朱漆心板，下有雙足座（置於御座之後）。"""
    for i, (a0, a1) in enumerate(((-w / 2, -w / 6), (-w / 6, w / 6), (w / 6, w / 2))):
        ang = (-0.25, 0.0, 0.25)[i]
        cx = x + (a0 + a1) / 2
        with acc.at(Matrix.Translation((cx, y + abs(ang) * 0.4, z)) @ Matrix.Rotation(ang, 4, "Z")):
            hw = (a1 - a0) / 2 - 0.02
            for s in (-1, 1):
                block(acc, "Black", s * hw - 0.06, s * hw + 0.06, -0.05, 0.05, 0.18, h, grain=True)
                block(acc, "Black", s * hw * 0.7 - 0.08, s * hw * 0.7 + 0.08, -0.25, 0.25, 0.0, 0.18)
            for zz in (0.3, h - 0.08):
                block(acc, "Black", -hw, hw, -0.05, 0.05, zz - 0.06, zz + 0.06)
            block(acc, "Red", -hw + 0.06, hw - 0.06, -0.02, 0.02, 0.36, h - 0.14)
            for zz in (0.62, h - 0.42):  # 心板上下的黑漆橫帶
                block(acc, "Black", -hw + 0.06, hw - 0.06, -0.03, 0.03, zz - 0.05, zz + 0.05)


def lamp(acc, x, y, z, h=1.5):
    """青銅豆形燈：圓座、細柄、承盤與燈盞。"""
    with acc.at(Matrix.Translation((x, y, z))):
        aged_bronze(acc, lathe, [(0.3, 0.0), (0.32, 0.04), (0.22, 0.1), (0.06, 0.16), (0.045, 0.3), (0.04, h - 0.25),
                                (0.06, h - 0.2), (0.28, h - 0.12), (0.3, h - 0.06), (0.26, h - 0.05)], n=16)
        aged_bronze(acc, lathe, [(0.1, h - 0.05), (0.14, h + 0.02), (0.12, h + 0.06), (0.0, h + 0.03)], n=12)


def table(acc, x, y, z, w=1.9, d=0.75, h=0.42):
    """几案：黑漆案面（朱漆內緣）、四足。"""
    block(acc, "Black", x - w / 2, x + w / 2, y - d / 2, y + d / 2, z + h - 0.06, z + h, grain=True)
    block(acc, "Red", x - w / 2 + 0.06, x + w / 2 - 0.06, y - d / 2 + 0.06, y + d / 2 - 0.06, z + h, z + h + 0.008)
    for sx in (-1, 1):
        for sy in (-1, 1):
            block(acc, "Black", x + sx * (w / 2 - 0.12) - 0.04, x + sx * (w / 2 - 0.12) + 0.04,
                  y + sy * (d / 2 - 0.1) - 0.04, y + sy * (d / 2 - 0.1) + 0.04, z, z + h - 0.06)


def censer(acc, x, y, z):
    """博山爐：高足承盤、圓腹、山形蓋。"""
    with acc.at(Matrix.Translation((x, y, z))):
        aged_bronze(acc, lathe, [(0.3, 0.0), (0.32, 0.03), (0.2, 0.06), (0.05, 0.1), (0.04, 0.42), (0.08, 0.46),
                                (0.2, 0.55), (0.22, 0.68), (0.19, 0.72)], n=16)
        prof = [(0.2, 0.72), (0.17, 0.8), (0.19, 0.84), (0.12, 0.9), (0.13, 0.95), (0.06, 1.02), (0.0, 1.08)]
        aged_bronze(acc, lathe, prof, n=16)


def weapon_rack(acc, x, y0, y1, z, face):
    """蘭錡（兵器架）：兩柱三橫木，斜倚數支戟。face = ±1：朝殿內的方向（x）。"""
    for y in (y0, y1):
        block(acc, "Black", x - 0.05, x + 0.05, y - 0.05, y + 0.05, z, z + 2.0, grain=True)
    for zz in (0.5, 1.7):
        beam(acc, "Black", (x, y0, z + zz), (x, y1, z + zz), 0.08, 0.08)
    n = max(2, int((y1 - y0) / 0.45))
    for k in range(n):
        y = y0 + (y1 - y0) * (k + 0.5) / n
        p0 = Vector((x + face * 0.25, y, z + 0.02))
        p1 = Vector((x - face * 0.05, y, z + 2.7))
        cyl(acc, "Wood", p0, p1, 0.022, 0.02, n=6, grain=True)
        d = (p1 - p0).normalized()
        aged_bronze(acc, cyl, p1, p1 + d * 0.35, 0.025, 0.004, n=6)  # 矛刃
        aged_bronze(acc, block, p1.x - 0.01, p1.x + 0.01, y - 0.2, y + 0.02, p1.z - 0.25, p1.z - 0.18)  # 戈援


def curtain(acc, x, y, z0, z1, w, s):
    """帷幔：殿北敞開面每間兩側束起的垂幔（深紅），s = ±1 為束向的一側。"""
    cloth(acc, "Banner", (x, y, z1), (s * w, 0, 0), (0, 0, -(z1 - z0)), 4, 8, 0.06, waves=3.0, color=(0.22, 0.03, 0.025))


def build_hall(acc):
    z0 = TOP
    zb = z0 + HALL_BASE
    # 殿基：包磚、鋪地；南面正中兩級踏步接第三段階梯
    y_south = HALL_Y[0] - 0.6
    rect_frustum(acc, "Brick", "Paving", -20.5, 20.5, y_south, 8.2, z0, zb, 0.0)
    stone_ring(acc, -20.5 - 0.04, 20.5 + 0.04, y_south - 0.04, 8.2 + 0.04, 0.1, zb - 0.12, zb + 0.02, zb + 0.02)
    for i in (1, 2):  # 每級 0.2 m，可走上殿基
        box(acc, "Stone", (0, y_south - 0.2 * (3 - i), z0 + 0.1 * i), (6.0, 0.4 * (3 - i), 0.2 * i))
    y_mid = HALL_Y[1]
    cols = [(x, y) for x in HALL_X for y in HALL_Y if y != y_mid or abs(x) == HALL_X[-1]]
    inner = [(x, y_mid) for x in HALL_X if abs(x) < HALL_X[-1]]
    z_top = zb + COL_H
    z_up = z_top + 3.0  # 內柱撐到上檐
    for x, y in cols + inner:
        lathe(acc, "Stone", [(0.6, zb), (0.6, zb + 0.1), (0.52, zb + 0.26), (0.4, zb + 0.32)], n=12, c=(x, y))
        lathe(acc, "Black", [(0.4, zb + 0.3), (0.42, zb + 0.36), (0.36, zb + 0.42)], n=14, c=(x, y))  # 櫍
        cyl(acc, "Red", (x, y, zb + 0.4), (x, y, z_top if (x, y) in cols else z_up), COL_R, COL_R * 0.92,
            n=14, grain=True)
    # 額枋（黑漆）
    xa, xb = HALL_X[0], HALL_X[-1]
    ya, yb = HALL_Y[0], HALL_Y[-1]
    for y in (ya, yb):
        beam(acc, "Black", (xa - 0.3, y, z_top - 0.35), (xb + 0.3, y, z_top - 0.35), 0.42, 0.62)
    for x in (xa, xb):
        beam(acc, "Black", (x, ya - 0.3, z_top - 0.35), (x, yb + 0.3, z_top - 0.35), 0.42, 0.62)
    # 殿內：每排柱上的梁（南北向）與內柱間的檁（東西向），殿內仰看是木構架
    for x in HALL_X[1:-1]:
        beam(acc, "Black", (x, ya, z_top - 0.3), (x, yb, z_top - 0.3), 0.36, 0.55)
    for y in (ya + 1.2, y_mid, yb - 1.2):
        beam(acc, "Wood", (xa, y, z_top + 1.2 if y != y_mid else z_up - 0.3),
             (xb, y, z_top + 1.2 if y != y_mid else z_up - 0.3), 0.3, 0.34)
    # 柱頭斗栱與補間人字栱
    lao, bs = 0.75, 0.85  # 撩檐枋到柱中心、斗栱縮放（撩檐枋頂正好承下檐的檐椽）
    zp = z_top
    for x, y in cols:
        nx = (1 if x == xb else -1) if abs(x) == xb else 0
        ny = (1 if y == yb else -1) if y in (ya, yb) else 0
        if nx and ny:  # 轉角：兩個方向都挑出
            bracket(acc, x, y, z_top, nx, 0, s=bs, out=lao)
            zp = bracket(acc, x, y, z_top, 0, ny, s=bs, out=lao)
        else:
            zp = bracket(acc, x, y, z_top, nx, ny, s=bs, out=lao)
    # 柱頭枋：泥道栱散斗頂上沿牆一道，補間人字栱承托
    z_fang = z_top + (0.24 - 0.08 + 0.22 - 0.05 + 0.15) * bs
    for y in (ya, yb):
        beam(acc, "Black", (xa - 0.3, y, z_fang + 0.06), (xb + 0.3, y, z_fang + 0.06), 0.2, 0.12)
        for x0, x1 in zip(HALL_X[:-1], HALL_X[1:]):
            renzi(acc, (x0, y, 0), (x1, y, 0), z_top - 0.04, z_fang)
    for x in (xa, xb):
        beam(acc, "Black", (x, ya - 0.3, z_fang + 0.06), (x, yb + 0.3, z_fang + 0.06), 0.2, 0.12)
        for y0, y1 in ((ya, y_mid), (y_mid, yb)):
            renzi(acc, (x, y0, 0), (x, y1, 0), z_top - 0.04, z_fang)
    # 撩檐枋：華栱端點連成一圈，承下檐
    for y, s in ((ya, -1), (yb, 1)):
        beam(acc, "Black", (xa - lao - 0.1, y + s * lao, zp + 0.09), (xb + lao + 0.1, y + s * lao, zp + 0.09), 0.22, 0.18)
    for x, s in ((xa, -1), (xb, 1)):
        beam(acc, "Black", (x + s * lao, ya - lao - 0.1, zp + 0.09), (x + s * lao, yb + lao + 0.1, zp + 0.09), 0.22, 0.18)
    # 牆：南、東、西三面白灰牆（南牆正中開門），北面朝觀台敞開；內外牆腳一道朱漆護壁
    wz = (zb + z_top - 0.66) / 2
    wh = z_top - 0.66 - zb
    walls = [((x0 + x1) / 2, ya, x1 - x0, 0.6) for x0, x1 in ((xa, -2.0), (2.0, xb))]
    walls += [(x, (ya + yb) / 2, 0.6, yb - ya) for x in (xa, xb)]
    for cx, cy, sx, sy in walls:
        box(acc, "Plaster", (cx, cy, wz), (sx, sy, wh))
        box(acc, "Red", (cx, cy, zb + 0.45), (sx + 0.04 if sy > sx else sx, sy + 0.04 if sx > sy else sy, 0.9))
        box(acc, "Black", (cx, cy, z_top - 0.72), (sx + 0.03 if sy > sx else sx, sy + 0.03 if sx > sy else sy, 0.12))
    door(acc, -2.0, 2.0, ya, zb, 3.9, 0.6)
    box(acc, "Plaster", (0, ya, (zb + 4.25 + z_top - 0.66) / 2), (4.0, 0.6, z_top - 0.66 - zb - 4.25))  # 門上的牆
    # 下檐（腰檐）：自簷柱外 2.8 m 收到上層屋身
    cl_x, cl_y = 13.0, 2.6
    hip_roof(acc, y_mid, (xb + 2.8, (yb - ya) / 2 + 2.8), (cl_x, cl_y), z_top + 0.65, z_top + 2.9)
    # 上層屋身：白灰牆與黑漆枋木（大半在下檐之下，只露出斗栱一帶），上承上檐
    z_cl0, z_cl1 = z_top + 2.6, z_up + 0.2
    for y in (y_mid - cl_y, y_mid + cl_y):
        box(acc, "Plaster", (0, y, (z_cl0 + z_cl1) / 2), (2 * cl_x, 0.4, z_cl1 - z_cl0))
        beam(acc, "Black", (-cl_x - 0.2, y, z_cl1 - 0.25), (cl_x + 0.2, y, z_cl1 - 0.25), 0.5, 0.5)
    for x in (-cl_x, cl_x):
        box(acc, "Plaster", (x, y_mid, (z_cl0 + z_cl1) / 2), (0.4, 2 * cl_y, z_cl1 - z_cl0))
        beam(acc, "Black", (x, y_mid - cl_y - 0.2, z_cl1 - 0.25), (x, y_mid + cl_y + 0.2, z_cl1 - 0.25), 0.5, 0.5)
    # 上檐斗栱：每 2.6 m 一朵
    lao2 = 0.6
    zp2 = z_cl1
    for x in frange(-cl_x, cl_x, 2.6):
        for y, s in ((y_mid - cl_y, -1), (y_mid + cl_y, 1)):
            zp2 = bracket(acc, x, y, z_cl1, 0, s, out=lao2)
    for y in frange(y_mid - cl_y + 1.3, y_mid + cl_y - 1.3, 2.6):
        for x, s in ((-cl_x, -1), (cl_x, 1)):
            bracket(acc, x, y, z_cl1, s, 0, out=lao2)
    for y, s in ((y_mid - cl_y, -1), (y_mid + cl_y, 1)):
        beam(acc, "Black", (-cl_x - lao2, y + s * lao2, zp2 + 0.07), (cl_x + lao2, y + s * lao2, zp2 + 0.07), 0.18, 0.14)
    for x, s in ((-cl_x, -1), (cl_x, 1)):
        beam(acc, "Black", (x + s * lao2, y_mid - cl_y - lao2, zp2 + 0.07), (x + s * lao2, y_mid + cl_y + lao2,
                                                                            zp2 + 0.07), 0.18, 0.14)
    # 上檐：廡殿頂，正脊沿東西，兩端鴟尾
    ey = cl_y + 2.5
    hip_roof(acc, y_mid, (cl_x + 2.5, ey), (cl_x + 2.5 - ey, 0.0), z_cl1 + 0.35, z_cl1 + 0.35 + 0.62 * ey,
             chiwei_h=1.7)
    hall_furnishings(acc, zb, y_mid, yb, xb)


def hall_furnishings(acc, zb, y_mid, yb, xb):
    """殿內陳設：北半部正中的御座（席台、几案）面南（帝王南面），座後三扇屏風隔開北面觀台，兩側青銅燈與博山爐；
    東西山牆內側兵器架；北面敞開的各間兩側束起深紅帷幔。人物不在殿內，御座空著。"""
    # 御座：黑漆木台（高 0.3 m）上鋪席，席上几案
    block(acc, "Black", -2.3, 2.3, 2.3, 4.9, zb, zb + 0.3, grain=True)
    block(acc, "Red", -2.36, 2.36, 2.24, 4.96, zb + 0.24, zb + 0.32)  # 朱漆台緣
    block(acc, "Figures", -1.5, 1.5, 3.0, 4.7, zb + 0.32, zb + 0.35, color=(0.42, 0.34, 0.2))  # 莞席
    block(acc, "Figures", -0.45, 0.45, 3.7, 4.3, zb + 0.35, zb + 0.43, color=(0.12, 0.03, 0.03))  # 坐墊
    table(acc, 0.0, 2.85, zb + 0.32)
    screen(acc, 0.0, 5.2, zb)
    for s in (-1, 1):
        lamp(acc, s * 2.9, 2.5, zb)
        censer(acc, s * 4.3, 3.4, zb)
        lamp(acc, s * 9.0, 0.0, zb, h=1.3)
        weapon_rack(acc, s * (xb - 0.55), -1.6, 4.4, zb, -s)
    # 帷幔：北面各間（柱間 5 m）兩側
    for x0, x1 in zip(HALL_X[:-1], HALL_X[1:]):
        for x, s in ((x0 + COL_R + 0.02, 1), (x1 - COL_R - 0.02, -1)):
            curtain(acc, x, yb - 0.25, zb + 0.4, zb + COL_H - 0.75, 0.55, s)


# ---------------------------------------------------------------- 青銅器與天文儀器
def patina(p, base=BRONZE, green=VERDIGRIS):
    """青銅的銅綠：低處與凹處較多（以平滑的位置函數近似，靜態即可）。"""
    x, y, z = p
    n = 0.5 + 0.5 * math.sin(3.1 * x + 1.7) * math.sin(2.7 * y - 0.6) * math.cos(4.3 * z + 0.9)
    w = max(0.0, min(1.0, 1.3 * n - 0.25 + 0.35 * max(0.0, 1.0 - z)))
    return tuple(a + (b - a) * w for a, b in zip(base, green))


def bronze_add(acc, fn, *args, aged=False, **kw):
    """以 fn 建立青銅形體，再依頂點位置塗上銅綠（同一物件內顏色不同）。aged：建築與禮器的暗綠褐鏽色（AGED_BRONZE）。"""
    bm, _, col = acc._bm("Bronze")
    n0 = len(bm.verts)
    fn(acc, "Bronze", *args, **kw)
    bm.verts.ensure_lookup_table()
    pal = (AGED_BRONZE, AGED_VERDIGRIS) if aged else (BRONZE, VERDIGRIS)
    for v in bm.verts[n0:]:
        v[col] = (*patina(acc.M.inverted() @ v.co, *pal), 1.0)


def aged_bronze(acc, fn, *args, **kw):
    """建築與禮器的青銅（暗綠褐鏽色）。"""
    bronze_add(acc, fn, *args, aged=True, **kw)


def ding(acc, x, y, z, s=1.0):
    """青銅大鼎（原著：台頂四角）：三足、圓腹、立耳、蓋。s = 縮放（s=1 高約 2.6 m）。"""
    with acc.at(Matrix.Translation((x, y, z)) @ Matrix.Scale(s, 4)):
        for k in range(3):
            a = 2 * math.pi * k / 3 + math.pi / 2
            c = (0.62 * math.cos(a), 0.62 * math.sin(a))
            aged_bronze(acc, lathe, [(0.2, 0.0), (0.15, 0.12), (0.12, 0.55), (0.17, 0.95)], n=10, c=c)
        aged_bronze(acc, lathe, [(0.35, 0.72), (0.85, 0.85), (1.08, 1.2), (1.05, 1.62), (0.98, 1.72),
                                (1.06, 1.78), (1.04, 1.84)], n=28)
        aged_bronze(acc, lathe, [(1.0, 1.84), (0.85, 2.02), (0.45, 2.16), (0.0, 2.2)], n=28)
        for sx in (1, -1):  # 立耳：口沿兩側的 ㄇ 形把手
            for dy in (-0.3, 0.3):
                aged_bronze(acc, box, (sx * 1.0, dy, 2.05), (0.12, 0.1, 0.5))
            aged_bronze(acc, box, (sx * 1.0, 0.0, 2.3), (0.12, 0.7, 0.1))
        for k in range(3):  # 蓋上三環鈕
            a = 2 * math.pi * k / 3
            aged_bronze(acc, box, (0.55 * math.cos(a), 0.55 * math.sin(a), 2.12), (0.14, 0.14, 0.14))


def armillary(acc, x, y, z):
    """渾儀：十字底座與四柱承地平環，子午環（南北鉛直）、赤道環（依咸陽緯度 34.3° 傾斜）、窺管。"""
    lat = math.radians(34.3)
    with acc.at(Matrix.Translation((x, y, z))):
        for a in (0, math.pi / 2):
            d = Vector((math.cos(a), math.sin(a), 0)) * 1.3
            aged_bronze(acc, beam, -d + Vector((0, 0, 0.1)), d + Vector((0, 0, 0.1)), 0.18, 0.2)
        for a in (math.pi / 4, 3 * math.pi / 4, 5 * math.pi / 4, 7 * math.pi / 4):
            p = Vector((math.cos(a), math.sin(a), 0)) * 1.0
            aged_bronze(acc, cyl, p + Vector((0, 0, 0.2)), p + Vector((0, 0, 1.25)), 0.07, 0.06, n=8)
        c = Matrix.Translation((0, 0, 1.3))
        with acc.at(c):
            aged_bronze(acc, torus, 1.05, 0.05)  # 地平環
        with acc.at(c @ Matrix.Rotation(math.pi / 2, 4, "Y")):
            aged_bronze(acc, torus, 1.0, 0.045)  # 子午環（南北向的鉛直面）
        with acc.at(c @ Matrix.Rotation(math.pi / 2 - lat, 4, "X")):
            aged_bronze(acc, torus, 0.92, 0.04)  # 赤道環
        with acc.at(c @ Matrix.Rotation(-lat, 4, "X")):
            aged_bronze(acc, torus, 0.8, 0.035)  # 四遊環
            aged_bronze(acc, cyl, (0, -0.8, 0), (0, 0.8, 0), 0.03, 0.03, n=6)  # 窺管
        aged_bronze(acc, cyl, (0, 0, 0.2), (0, 0, 1.3), 0.06, 0.05, n=8)


def gnomon(acc, x, y, z, length=6.0):
    """圭表：南端立表（八尺），向北平放石圭，圭面嵌銅刻度。"""
    box(acc, "Paving", (x, y + length / 2, z + 0.25), (0.6, length, 0.5))
    for k in range(1, int(length / 0.5)):
        aged_bronze(acc, box, (x, y + 0.5 * k, z + 0.505), (0.5, 0.03, 0.01))
    aged_bronze(acc, box, (x, y - 0.15, z + 0.5 + 0.95), (0.16, 0.16, 1.9))
    aged_bronze(acc, box, (x, y - 0.15, z + 0.25), (0.5, 0.5, 0.5))


# ---------------------------------------------------------------- 人物（寫實比例約 1.75 m，參考秦俑服制）
# 人物的局部座標：腳底在原點、面向 +Y、右手在 +X。頂點顏色是線性值（glTF COLOR_0 與 three.js 都當線性讀）。
# 材質依表面分三種（皆以頂點顏色上色、粗糙度不同）：Figures（布）、FigSkin（皮膚、頭髮、眼睛）、FigLacquer（漆甲、漆鞘）。
# 頭部以 SDF 描述（顱、上下頷、顴骨、眉弓、鼻、唇的平滑聯集，再減去眼窩與口縫），從頭心沿非均勻的方向網格找最外層的
# 表面點建網格：五官連成一體，沒有多個球體相交的折痕。build.py 的近景士兵也用這裡的頭與手（以顏色編碼部位，見 head_pal）。
CLOTH, SKIN_M, LAC = "Figures", "FigSkin", "FigLacquer"
LIP = (0.33, 0.13, 0.08)  # 唇：只比膚色略紅（頂點色在臉上內插，太紅會像塗了一塊）
SCLERA = (0.42, 0.37, 0.32)  # 眼白：比白布暗，避免在陰影中的臉上發亮
IRIS = (0.035, 0.02, 0.012)
RIVET = (0.30, 0.22, 0.12)  # 甲釘（青銅）
WRAP = (0.16, 0.14, 0.12)  # 綁腿（行縢）
SOLE = (0.05, 0.04, 0.035)
SHOE = (0.1, 0.08, 0.07)  # 方口履（深褐）
FIG_TRI_MAX, FIG_TRI_TOTAL = 40000, 300000  # 三角形預算：每個主要人物、全部人物（不含傳令兵）


def head_pal(skin=None, hair=HAIR, cord=CORD):
    """頭部各部位的（材質, 顏色）。vary = True 時皮膚依位置加深（眼窩、鼻下、口縫的假 AO）與頰紅、頭髮加梳紋；
    build.py 以部位編碼色呼叫時設 vary = False（顏色必須原樣保留才能解碼）。"""
    return {"skin": (SKIN_M, skin or SKIN), "hair": (SKIN_M, hair), "lip": (SKIN_M, LIP), "sclera": (SKIN_M, SCLERA),
            "iris": (SKIN_M, IRIS), "cord": (CLOTH, cord), "vary": True}


# ---- 頭部 SDF（頭心在原點、公尺）：numpy 向量化，一次求所有方向
def _sd_ell(p, c, r):
    """橢球的近似距離（零等值面精確）：k0·(k0 − 1) / k1。"""
    r = np.asarray(r)
    q = (p - np.asarray(c)) / r
    k0 = np.linalg.norm(q, axis=-1)
    k1 = np.linalg.norm(q / r, axis=-1)
    return k0 * (k0 - 1.0) / np.maximum(k1, 1e-9)


def _sd_cone(p, a, b, ra, rb):
    a, b = np.asarray(a), np.asarray(b)
    pa, ba = p - a, b - a
    h = np.clip((pa @ ba) / (ba @ ba), 0.0, 1.0)
    return np.linalg.norm(pa - h[..., None] * ba, axis=-1) - (ra + (rb - ra) * h)


def _smin(a, b, k):
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0.0, 1.0)
    return b + (a - b) * h - k * h * (1.0 - h)


def _smax(a, b, k):
    return -_smin(-a, -b, k)


# (中心, 半徑, 平滑寬度)：顱以外的聯集成分。比例取成年男性（頭高 0.23 m、寬 0.15 m、長 0.19 m），眼在頭高一半
HEAD_PARTS = [
    ((0, 0.03, -0.03), (0.062, 0.06, 0.06), 0.02),  # 上頷
    ((0, 0.022, -0.07), (0.054, 0.058, 0.046), 0.02),  # 下頷
    ((0, 0.062, -0.097), (0.024, 0.02, 0.02), 0.012),  # 下巴
    ((0.046, 0.046, -0.012), (0.026, 0.03, 0.022), 0.014),  # 顴骨
    ((-0.046, 0.046, -0.012), (0.026, 0.03, 0.022), 0.014),
    ((0, 0.066, 0.03), (0.058, 0.022, 0.013), 0.012),  # 眉弓
    ((0, 0.081, -0.054), (0.023, 0.012, 0.008), 0.006),  # 上唇
    ((0, 0.078, -0.069), (0.019, 0.012, 0.0075), 0.006),  # 下唇
    ((0, 0.099, -0.03), (0.012, 0.012, 0.011), 0.006),  # 鼻頭
    ((0.0135, 0.088, -0.034), (0.009, 0.009, 0.008), 0.005),  # 鼻翼
    ((-0.0135, 0.088, -0.034), (0.009, 0.009, 0.008), 0.005),
]
LIPS = [((0, 0.081, -0.054), (0.022, 0.012, 0.008)), ((0, 0.078, -0.069), (0.018, 0.012, 0.0075))]
# 頂點在 LIPS 橢球外 LIP_TOL 以內就上唇色：頭殼是各部位的平滑聯集（_smin 使表面落在每個成分之外），
# 實測 res 1、2 的網格頂點到 LIPS 的距離最小都是 0~1.1 mm、沒有任何頂點在橢球內（唇色從未出現）；
# 1.5 mm 取到的頂點全在嘴上（|x| ≤ 19 mm），下一群是 2.6 mm 的嘴角外側
LIP_TOL = 0.0015
SOCKET_R = (0.019, 0.016, 0.012)
EYE = (0.031, 0.008)  # 眼心的 |x|、z


def head_sdf(p, sockets=True):
    d = _sd_ell(p, (0, -0.012, 0.02), (0.075, 0.096, 0.098))  # 顱
    for c, r, k in HEAD_PARTS:
        d = _smin(d, _sd_ell(p, c, r), k)
    d = _smin(d, _sd_cone(p, (0, 0.08, 0.022), (0, 0.098, -0.024), 0.008, 0.011), 0.006)  # 鼻樑
    if sockets:
        for sx in (1, -1):
            d = _smax(d, -_sd_ell(p, (sx * EYE[0], 0.088, EYE[1]), SOCKET_R), 0.008)
    return _smax(d, -_sd_ell(p, (0, 0.092, -0.0625), (0.022, 0.012, 0.0012)), 0.002)  # 口縫


def _march(dirs, sdf, r_max=0.2, step=0.0015):
    """沿方向 dirs（自原點）找最外層的表面距離：由外往內取樣到第一個在內部的點，再二分 14 次。"""
    rs = np.arange(r_max, 0.0, -step)
    d = sdf((dirs[:, None, :] * rs[None, :, None]).reshape(-1, 3)).reshape(len(dirs), len(rs))
    inside = d < 0
    if not inside.any(axis=1).all():
        raise RuntimeError("頭部 SDF：有方向沒有碰到表面")
    k = np.argmax(inside, axis=1)
    lo, hi = rs[k], rs[np.maximum(k - 1, 0)]
    for _ in range(14):
        mid = 0.5 * (lo + hi)
        ins = sdf(dirs * mid[:, None]) < 0
        lo, hi = np.where(ins, mid, lo), np.where(ins, hi, mid)
    return 0.5 * (lo + hi)


def _front_y(x, z, sdf=head_sdf):
    """臉前表面在 (x, z) 處的 y（沿 −Y 方向由外往內找）：放眉毛、鬍鬚與眼球用。"""
    x, z = np.atleast_1d(np.asarray(x, float)), np.atleast_1d(np.asarray(z, float))
    ys = np.arange(0.16, -0.02, -0.0008)
    P = np.stack(np.broadcast_arrays(x[:, None], ys[None, :], z[:, None]), axis=-1)
    inside = sdf(P.reshape(-1, 3)).reshape(len(x), len(ys)) < 0
    return ys[np.argmax(inside, axis=1)]


# 髮際線高度（頭心座標的 z）對方位角 |a|（0 = 正前、π = 正後）：額頭、太陽穴、耳前鬢角、耳上、耳後、後頸
_HAIRLINE = [(0.0, 0.062), (0.35, 0.058), (0.7, 0.046), (1.0, 0.03), (1.22, -0.002), (1.38, -0.012), (1.5, 0.03),
             (1.78, 0.03), (2.1, -0.02), (2.6, -0.072), (math.pi, -0.082)]


def _interp(table, x):
    return np.interp(x, [a for a, _ in table], [b for _, b in table])


def _grid_faces(rows, cols, ccw=False):
    """rows（由下往上）× cols（環繞）頂點格網的四邊形，法線朝外。ccw：環上的順序由上往下看是逆時針
    （lathe 的慣例）；頭部的方位角由正前往 +X 走，由上往下看是順時針。"""
    faces = []
    for k in range(rows - 1):
        for i in range(cols):
            j = (i + 1) % cols
            a, b, c, d = k * cols + i, k * cols + j, (k + 1) * cols + j, (k + 1) * cols + i
            faces.append((a, b, c, d) if ccw else (a, d, c, b))
    return faces


_HEAD_CACHE = {}


def _head_geom(na, ne):
    """頭與髮帽的頂點（依解析度快取：SDF 取樣是主要成本）。回傳 (dirs, 臉的半徑, 無眼窩的半徑, 方位角, 仰角)。"""
    if (na, ne) not in _HEAD_CACHE:
        s = np.linspace(-1, 1, na, endpoint=False)
        az = math.pi * (0.5 * s + 0.5 * s ** 3)  # 正面的取樣密度是背面的 4 倍
        t = np.linspace(-1, 1, ne)
        el = -0.3 + np.where(t > 0, 1.82, 1.15) * (0.6 * t + 0.4 * t ** 3)  # 眼到下巴之間最密
        A, E = np.meshgrid(az, el)
        dirs = np.stack([np.sin(A) * np.cos(E), np.cos(A) * np.cos(E), np.sin(E)], axis=-1).reshape(-1, 3)
        up = np.array([[0.0, 0.0, 1.0]])
        r = _march(np.vstack([dirs, up]), head_sdf)
        r0 = _march(np.vstack([dirs, up]), lambda p: head_sdf(p, sockets=False))
        _HEAD_CACHE[(na, ne)] = (np.vstack([dirs, up]), r, r0, A.ravel(), E.ravel())
    return _HEAD_CACHE[(na, ne)]


def _skin_shade(p, base):
    """皮膚的位置色：眼窩、鼻下、口縫、鼻孔加深（假 AO），兩頰微紅。"""
    x, y, z = p
    q = np.array([p])
    ao = 1.0
    for sx in (1, -1):
        e = float(_sd_ell(q, (sx * EYE[0], 0.084, EYE[1] + 0.004), (0.022, 0.02, 0.016))[0])
        ao *= 1.0 - 0.3 * max(0.0, min(1.0, -e / 0.004))
        n = math.exp(-((x - sx * 0.0075) ** 2 + (z + 0.039) ** 2) / 0.004 ** 2) * (y > 0.08)
        ao *= 1.0 - 0.6 * n  # 鼻孔
    ao *= 1.0 - 0.25 * math.exp(-(x ** 2 / 0.012 ** 2 + (z + 0.043) ** 2 / 0.005 ** 2)) * (y > 0.07)  # 鼻下
    ao *= 1.0 - 0.45 * math.exp(-(x ** 2 / 0.02 ** 2 + (z + 0.0625) ** 2 / 0.002 ** 2)) * (y > 0.07)  # 口縫
    blush = math.exp(-((abs(x) - 0.042) ** 2 + (y - 0.06) ** 2 + (z + 0.025) ** 2) / 0.02 ** 2)
    return (base[0] * ao * (1 + 0.12 * blush), base[1] * ao * (1 - 0.04 * blush), base[2] * ao * (1 - 0.04 * blush))


def _shell(acc, mat, c, R, fwd, az0, az1, el0, el1, nu, nv, color):
    """球殼的一塊（中心 c、半徑 R、朝 fwd 的經緯範圍）：眼瞼。"""
    f = Vector(fwd).normalized()
    side = f.cross(Vector((0, 0, 1))).normalized()
    up = side.cross(f)
    pts = []
    for j in range(nv + 1):
        e = el0 + (el1 - el0) * j / nv
        for i in range(nu + 1):
            a = az0 + (az1 - az0) * i / nu
            d = f * (math.cos(a) * math.cos(e)) + side * (math.sin(a) * math.cos(e)) + up * math.sin(e)
            pts.append(Vector(c) + d * R)
    faces = [(j * (nu + 1) + i + 1, j * (nu + 1) + i, (j + 1) * (nu + 1) + i, (j + 1) * (nu + 1) + i + 1)
             for j in range(nv) for i in range(nu)]
    acc.add(mat, pts, faces, smooth=True, color=color)


def eye(acc, z, sx, pal, res):
    """眼球（眼白、虹膜、瞳孔依與視線的夾角上色；網格的極點朝前，虹膜邊緣有一圈頂點）＋上下眼瞼（貼著眼球的球殼，
    留出杏仁形的眼裂）。"""
    x = sx * EYE[0]
    y_s = float(_front_y(x, EYE[1])[0])
    R = 0.0115
    c = Vector((x, y_s + 0.0022 - R, z + EYE[1]))
    f = Vector((sx * 0.12, 1.0, -0.05)).normalized()
    mat, sclera = pal["sclera"]
    iris = pal["iris"][1]
    n = 12 if res > 1 else 8
    th = [math.radians(t) for t in (170, 130, 95, 65, 42, 27, 22, 10, 0)]

    def col(p):
        k = p[2] / R
        if pal["vary"] and k > 0.983:
            return (0.004, 0.003, 0.003)  # 瞳孔
        return iris if k > 0.9 else sclera

    with acc.at(Matrix.Translation(c) @ f.to_track_quat("Z", "Y").to_matrix().to_4x4()):
        lathe(acc, mat, [(R * math.sin(t), R * math.cos(t)) for t in th], n=n, cap_top=False, color=col)
    skin_mat, skin = pal["skin"]
    _shell(acc, skin_mat, c, R + 0.0012, f, -1.45, 1.45, 0.4, 1.3, n, 4, skin)  # 上眼瞼：眼裂高約 9 mm
    _shell(acc, skin_mat, c, R + 0.0010, f, -1.4, 1.4, -1.3, -0.42, n, 3, skin)  # 下眼瞼


def head(acc, z, hair=HAIR, bun="top", mustache=False, beard=0.0, skin=None, pal=None, res=2, braid=False):
    """寫實的頭：SDF 頭殼（五官一體）、眼球與眼瞼、眉、耳、頸；髮帽（髮際線依方位角）、髮髻（top 頭頂、side 秦俑式
    右側髻）、braid 後腦辮（秦俑：髮辮由頸後上梳至髻）；mustache 秦俑式上翹八字鬍、beard = 長鬚長度（公尺）。
    z 為頭心（眼的高度）；res 2 = 城樓人物、1 = 近景士兵（三角形約 1/3）。"""
    pal = pal or head_pal(skin=skin, hair=hair)
    vary = pal["vary"]
    na, ne = (60, 40) if res > 1 else (36, 24)
    dirs, r, r0, A, E = _head_geom(na, ne)
    skin_mat, skin_c = pal["skin"]
    hair_mat, hair_c = pal["hair"]
    lip_c = pal["lip"][1]
    P = dirs * r[:, None]
    n_ring = na * ne

    def skin_col(p):
        if min(float(_sd_ell(np.array([p]), c, rr)[0]) for c, rr in LIPS) < LIP_TOL:
            return lip_c
        return _skin_shade(p, skin_c) if vary else skin_c

    with acc.at(Matrix.Translation((0, 0, z))):
        pts = [tuple(p) for p in P]
        faces = _grid_faces(ne, na) + [(n_ring, (ne - 1) * na + (i + 1) % na, (ne - 1) * na + i) for i in range(na)]
        acc.add(skin_mat, pts, faces, smooth=True, color=skin_col)
        for sx in (1, -1):
            eye(acc, 0.0, sx, pal, res)
            # 眉：沿眉弓表面的弧，內粗外細
            xs = np.linspace(0.011, 0.054, 7)
            zs = 0.027 + 0.007 * np.sin(np.pi * (xs - 0.011) / 0.05) - 0.004 * (xs > 0.045) * (xs - 0.045) / 0.009
            ys = _front_y(sx * xs, zs) + 0.0012
            sweep(acc, hair_mat, [(sx * a, b, c) for a, b, c in zip(xs, ys, zs)], [0.0018] * 7,
                  list(np.linspace(0.0034, 0.0016, 7)), n=6, color=hair_c)
            # 耳：扁橢球＋內側耳甲（略暗）
            ellipsoid(acc, skin_mat, (sx * 0.071, -0.012, -0.006), (0.01, 0.017, 0.027), u=10, v=7, color=skin_c)
            ellipsoid(acc, skin_mat, (sx * 0.077, -0.009, -0.009), (0.004, 0.009, 0.014), u=8, v=5,
                      color=tuple(0.7 * v for v in skin_c) if vary else skin_c)
        cyl(acc, skin_mat, (0, -0.012, -0.21), (0, -0.004, -0.07), 0.052, 0.05, n=14, caps=False, color=skin_c)  # 頸
        # 髮帽：無眼窩的頭殼外推 2~11 mm（髮際處最薄），只留髮際線以上的面
        hz = r0 * dirs[:, 2]
        haz = np.abs(np.append(A, 0.0))
        line = _interp(_HAIRLINE, haz)
        top = np.clip((hz - line) / 0.03, 0, 1)
        off = 0.0018 + top * (0.004 + 0.005 * np.clip((0.1 - dirs[:, 1]) / 0.2, 0, 1))
        Ph = dirs * (r0 + off)[:, None]
        ok = hz > line - 0.003
        hfaces = [f for f in faces if all(ok[i] for i in f)]

        def hair_col(p):
            if not vary:
                return hair_c
            a = math.atan2(p[0], p[1])
            g = 0.82 + 0.3 * (0.5 + 0.5 * math.sin(na * 0.45 * a + 9.0 * p[2]))  # 梳紋
            return tuple(v * g for v in hair_c)

        acc.add(hair_mat, [tuple(p) for p in Ph], hfaces, smooth=True, color=hair_col)
        cord_mat, cord_c = pal["cord"]
        if bun == "top":
            ellipsoid(acc, hair_mat, (0, -0.02, 0.122), (0.04, 0.04, 0.034), u=14, v=8, color=hair_c)
            cyl(acc, cord_mat, (0, -0.02, 0.1), (0, -0.02, 0.112), 0.03, 0.03, n=12, color=cord_c)  # 束髮帶
        elif bun == "side":  # 秦俑常見的右側髮髻：髻＋朱色髮帶
            ellipsoid(acc, hair_mat, (0.048, -0.03, 0.098), (0.034, 0.036, 0.03), u=14, v=8, color=hair_c)
            cyl(acc, cord_mat, (0.03, -0.026, 0.078), (0.042, -0.028, 0.092), 0.024, 0.024, n=10, color=cord_c)
        if braid:  # 後腦的髮辮：沿後腦表面由頸後往右上斜梳到髻
            k = 9
            ts = np.linspace(0, 1, k)
            pa = np.stack([0.042 * ts, -0.06 - 0.03 * np.sin(np.pi * ts * 0.8), -0.07 + 0.155 * ts], axis=-1)
            d = pa / np.linalg.norm(pa, axis=1)[:, None]
            rr = _march(d, lambda p: head_sdf(p, sockets=False)) + 0.009
            path = [tuple(v) for v in d * rr[:, None]]
            bulge = [0.009 + 0.003 * abs(math.sin(math.pi * 3.5 * t)) for t in ts]  # 一節一節的辮股
            sweep(acc, hair_mat, path, bulge, [b * 0.6 for b in bulge], n=8, color=hair_c)
        if mustache:  # 秦俑式八字鬍：自人中向兩側、末端上翹
            for sx in (1, -1):
                xs = np.array([0.003, 0.013, 0.024, 0.033, 0.039])
                zs = np.array([-0.045, -0.047, -0.05, -0.048, -0.042])
                ys = _front_y(sx * xs, zs) + 0.003
                sweep(acc, hair_mat, [(sx * a, b, c) for a, b, c in zip(xs, ys, zs)],
                      [0.004, 0.0045, 0.004, 0.003, 0.001], [0.0055, 0.006, 0.0048, 0.003, 0.001], n=6,
                      color=hair_c)
        if beard:  # 長鬚：自下巴向下略前
            y0 = float(_front_y(0.0, -0.095)[0])
            path = [(0, y0 - 0.006, -0.088), (0, y0 + 0.004, -0.1 - beard * 0.3), (0, y0 + 0.006, -0.1 - beard * 0.7),
                    (0, y0, -0.1 - beard)]
            sweep(acc, hair_mat, path, [0.022, 0.016, 0.008, 0.0015], [0.008, 0.009, 0.006, 0.0015], n=12,
                  color=hair_c)


# ---- 身體
def sweep(acc, mat, path, rw, rh, drop=None, n=12, cap=True, cap_color=None, color=WHITE):
    """沿 path 掃出管狀體：斷面為水平半寬 rw、垂直半高 rh 的橢圓，中心再往下垂 drop（寬袖的袂）。
    斷面依 side → up 繞行，(side, up, t) 是左手系（side × up = −t），故用 _grid_faces 的 ccw=False 繞序、
    末端蓋反向，面與頂點法線才朝外（review r3 第 2 項：原本袖管、手指、冠纓、傘骨全部朝內）。"""
    path = [Vector(p) for p in path]
    m = len(path)
    pts = []
    for k, p in enumerate(path):
        t = (path[min(k + 1, m - 1)] - path[max(k - 1, 0)]).normalized()
        side = t.cross(Vector((0, 0, 1)))
        if side.length < 1e-3:  # 垂直的段落：斷面的「水平」取 X
            side = Vector((1, 0, 0))
        side.normalize()
        up = side.cross(t).normalized()
        if up.z < 0:
            up = -up
        c = p - Vector((0, 0, drop[k] if drop else 0.0))
        for i in range(n):
            a = 2 * math.pi * i / n
            pts.append(c + side * (rw[k] * math.cos(a)) + up * (rh[k] * math.sin(a)))
    acc.add(mat, pts, _grid_faces(m, n, ccw=False), smooth=True, color=color)
    if cap:
        acc.add(mat, pts[-n:], [tuple(reversed(range(n)))], smooth=True, color=cap_color or color)


def bend(a, b, c, k=10):
    """經過肩 a、肘 b、腕 c 的平滑曲線（二次 Bézier，控制點取在使 t = 0.5 時正好通過肘）。"""
    a, b, c = Vector(a), Vector(b), Vector(c)
    ctrl = 2 * b - (a + c) / 2
    return [(1 - t) ** 2 * a + 2 * t * (1 - t) * ctrl + t * t * c for t in (i / (k - 1) for i in range(k))]


def hand(acc, wrist, fwd, dorsal, thumb, color=None, mat=SKIN_M):
    """手：手掌、三節微彎的四指（指節略粗）與拇指。fwd = 指尖方向、dorsal = 手背朝向；右手 thumb = -1、左手 +1。"""
    y = Vector(fwd).normalized()
    z = Vector(dorsal)
    z = (z - y * z.dot(y)).normalized()
    x = y.cross(z) * thumb
    w = Vector(wrist)
    M = Matrix(((x.x, y.x, z.x, w.x), (x.y, y.y, z.y, w.y), (x.z, y.z, z.z, w.z), (0, 0, 0, 1)))
    c = color or SKIN
    with acc.at(M):
        ellipsoid(acc, mat, (0, 0.045, 0.002), (0.037, 0.052, 0.016), u=12, v=7, color=c)
        for xi, L in ((-0.025, 0.06), (-0.0085, 0.074), (0.0085, 0.08), (0.025, 0.07)):  # 小指 → 食指
            p0 = Vector((xi, 0.086, 0.002))
            p1 = p0 + Vector((0, L * 0.45, -0.008))
            p2 = p1 + Vector((0, L * 0.3, -0.02))
            p3 = p2 + Vector((0, L * 0.2, -0.022))
            cyl(acc, mat, p0, p1, 0.0092, 0.0085, n=6, caps=False, color=c)
            cyl(acc, mat, p1, p2, 0.0085, 0.0078, n=6, caps=False, color=c)
            cyl(acc, mat, p2, p3, 0.0078, 0.0065, n=6, color=c)
        p0, p1, p2 = Vector((0.028, 0.018, -0.006)), Vector((0.052, 0.05, -0.016)), Vector((0.06, 0.08, -0.026))
        cyl(acc, mat, p0, p1, 0.013, 0.011, n=6, caps=False, color=c)
        cyl(acc, mat, p1, p2, 0.011, 0.0085, n=6, color=c)


def fist(acc, c, side, color=None, mat=SKIN_M, n=8):
    """握住直立桿子（軸心 c、半徑約 0.017 m）的拳：手背朝外（side·X）、四指由前方繞過桿子、拇指壓在食指上。"""
    c = Vector(c)
    col = color or SKIN
    ellipsoid(acc, mat, c + Vector((side * 0.028, 0.004, 0.0)), (0.017, 0.037, 0.047), u=10, v=6, color=col)
    for k, dz in enumerate((-0.03, -0.01, 0.01, 0.03)):  # 小指（下）→ 食指（上）
        path = []
        for i in range(6):  # 從手背外側繞過前方到內側（約 220°）
            a = math.radians(-20 + 44 * i)
            path.append(c + Vector((side * 0.026 * math.cos(a), -0.026 * math.sin(a), dz)))
        r = 0.0085 if 0 < k < 3 else 0.0078
        sweep(acc, mat, path, [r] * 6, [r] * 6, n=6, color=col)
    sweep(acc, mat, [c + Vector((side * 0.03, -0.012, 0.035)), c + Vector((side * 0.012, -0.03, 0.046)),
                     c + Vector((-side * 0.004, -0.028, 0.043))], [0.01, 0.009, 0.008], [0.01, 0.009, 0.008], n=6,
          color=col)


def arm(acc, shoulder, elbow, wrist, r, color, fwd, dorsal, cuff=None, wide=0.0, hand_color=None, mat=CLOTH):
    """手臂：肩→肘→腕的平滑曲線掃出袖管（肘彎處略收、前臂略細）。wide > 0 為寬袖：前臂段袖口張開、袂往下垂，
    袖口內側取袖緣色的暗部；cuff 為袖緣色。手接在腕上（略縮進袖口）。右手在 +X：依肩的 x 正負決定拇指側。"""
    path = bend(shoulder, elbow, wrist, k=12)
    m = len(path)
    g = [max(0.0, (k / (m - 1) - 0.45) / 0.55) ** 1.4 for k in range(m)]
    # 布料在肘部堆出兩道皺（半徑小幅起伏），前臂比上臂細 15%
    ripple = [1.0 + 0.06 * math.sin(math.pi * 5.0 * k / (m - 1)) * math.exp(-((k / (m - 1) - 0.5) / 0.2) ** 2)
              for k in range(m)]
    taper = [1.0 - 0.15 * k / (m - 1) for k in range(m)]
    rw = [(r * t + wide * 0.35 * a) * q for a, t, q in zip(g, taper, ripple)]
    rh = [(r * t + wide * 0.85 * a) * q for a, t, q in zip(g, taper, ripple)]
    drop = [wide * 0.6 * a for a in g]
    lining = tuple(0.35 * v for v in (cuff or color))  # 寬袖口內側：袖緣色的暗部
    sweep(acc, mat, path, rw, rh, drop, n=18, cap_color=lining if wide else color, color=color)
    if cuff:
        d = (path[-1] - path[-2]).normalized()
        band = [path[-1] - d * 0.05, path[-1] + d * 0.004]
        sweep(acc, mat, band, [rw[-1] + 0.006] * 2, [rh[-1] + 0.006] * 2, [drop[-1]] * 2, n=18, cap=False,
              color=cuff)
    side = 1 if shoulder[0] > 0 else -1
    w = Vector(wrist) - Vector(fwd).normalized() * (0.03 if wide else 0.0)
    hand(acc, w, fwd, dorsal, -side, hand_color)


def drape_arm(acc, mat, shoulder, elbow, wrist, r, color, fwd, dorsal, depth, mouth=0.09, cuff=None,
              hand_color=None, folds=3.5):
    """寬袖（深衣「袂圜以應規」）：上臂是略放寬的袖管；前臂下方的袖身（袂）自然下垂成圓弧的袋狀，最深 depth
    （公尺，自前臂往下，約在前臂 60% 處），到腕部收成高 mouth 的袖口（袪）。垂布有沿前臂起伏的縱褶，下緣與袖口
    鑲 cuff 色的緣，袖口內側是緣色的暗部。前臂近水平（拱手、執笏）時用：斷面的上下取世界 Z，垂布才會鉛直下垂。
    取代 arm(wide=...)：那是把整條袖管吹大，拱手時兩袖在正面圍成一個圓環。"""
    path = bend(shoulder, elbow, wrist, k=25)
    mid = 12  # bend 在 t = 0.5 通過肘
    upper = path[:mid + 2]
    mu = len(upper)
    ru = [r * (1 + 0.25 * k / (mu - 1)) for k in range(mu)]
    sweep(acc, mat, upper, ru, ru, n=16, cap=False, color=color)
    fore = path[mid:]
    mf, n = len(fore), 20
    trim = cuff or color
    top, rw = r * 1.2, r * 1.3

    def drop(t):
        if t <= 0.7:
            u = min(1.0, t / 0.6)
            return top + (depth - top) * u * u * (3 - 2 * u)
        u = (t - 0.7) / 0.3
        return mouth + (drop(0.7) - mouth) * math.sqrt(max(0.0, 1 - u * u))

    pts, cols = [], []
    for k, p in enumerate(fore):
        t = k / (mf - 1)
        tg = fore[min(k + 1, mf - 1)] - fore[max(k - 1, 0)]
        side = Vector((tg.y, -tg.x, 0.0)).normalized()  # 水平、垂直於前臂（同 sweep 的 side）
        L, g = drop(t), min(1.0, t / 0.5)
        for i in range(n):
            a = 2 * math.pi * i / n
            sa, ca = math.sin(a), math.cos(a)
            if sa >= 0:  # 上半貼著前臂
                z, w = top * sa, rw * ca
            else:  # 下半拉長成垂布，越往下褶越深
                z = L * sa
                w = rw * ca * (1 + 0.5 * -sa * g * math.sin(2 * math.pi * folds * t + 0.8))
            pts.append(p + side * w + Vector((0.0, 0.0, z)))
            cols.append(trim if cuff and (sa < -0.93 or t > 0.96) else color)
    # 斷面依 side → +Z 繞行，(side, Z, 前臂) 是左手系：與 sweep 相同用 ccw=False、袖口蓋反向，法線才朝外
    acc.add(mat, pts, _grid_faces(mf, n, ccw=False), smooth=True, color=cols)
    acc.add(mat, pts[-n:], [tuple(reversed(range(n)))], smooth=True, color=tuple(0.35 * v for v in trim))  # 袖口內側
    side = 1 if shoulder[0] > 0 else -1
    hand(acc, Vector(wrist) - Vector(fwd).normalized() * 0.03, fwd, dorsal, -side, hand_color)


def robe_fold(z_top, amp=0.075, seed=0.0):
    """長衣下擺的縱褶（lathe 的 fold 函數）：三個頻率疊加成不規則的褶，越往下越深；背後（sin a < 0）的褶較深，
    背中央再一道內摺（背縫下的箱褶）。只用單一頻率時，背面看起來是規則的星形斷面，整體像圓錐。"""
    def f(a, z):
        if z >= z_top:
            return 1.0
        d = (z_top - z) / z_top
        back = max(0.0, -math.sin(a))
        w = 0.55 * math.sin(7 * a + 0.4 + seed) + 0.3 * math.sin(12 * a + 1.3 + 2 * seed) + 0.15 * math.sin(19 * a + 2.1)
        pleat = -0.7 * math.exp(-((a - 1.5 * math.pi) / 0.07) ** 2)
        return 1 + amp * d * ((0.6 + 0.9 * back) * w + back * pleat)
    return f


def belt(acc, color, z0, z1, width=1.25, r=0.205):
    """腰帶：貼著長衣的腰身（x 半徑 r·width、y 半徑 r·0.88），蓋住上衣與下裳的接縫，前後不再浮出衣身。"""
    lathe(acc, CLOTH, [(r, z0), (r, z1)], n=48, sx=width, sy=0.88, color=color)


def shoes(acc, color, y=0.05, x=0.1, size=(0.048, 0.13, 0.042), mat=CLOTH, sole=SOLE, n=16, levels=(0, 1, 2, 3)):
    """方口履：方頭、鞋頭微翹，深色鞋底 sole。size = (半寬, 半長, 高)。n（16 的因數）與 levels（四圈斷面取哪幾圈）
    給低細節版用：取高細節版頂點的子集，斷面外凸，低細節的鞋因此整個落在高細節的鞋內（build.py 的 LOD0 代 H 投影）。"""
    hw, hl, h = size
    rings = [((0.0, 1.0), (0.012, 1.0), (h * 0.55, 0.96), (h, 0.7))[k] for k in levels]
    for s in (1, -1):
        rows = []
        for z, k in rings:
            ring = []
            for i in range(0, 16, 16 // n):  # 超橢圓斷面（指數 4）：方頭
                a = 2 * math.pi * i / 16
                ca, sa = math.cos(a), math.sin(a)
                ex, ey = abs(ca) ** 0.5 * math.copysign(1, ca), abs(sa) ** 0.5 * math.copysign(1, sa)
                yy = ey * hl * k
                lift = 0.012 * max(0.0, yy / hl - 0.7) / 0.3  # 鞋頭微翹
                ring.append((s * x + ex * hw * k * (0.85 if yy < 0 else 1.0), y + yy, z + lift))
            rows += ring
        acc.add(mat, rows, _grid_faces(len(rings), n, ccw=True), smooth=True,
                color=lambda p: sole if p[2] < 0.013 + 0.012 else color)
        acc.add(mat, rows[-n:], [tuple(range(n))], smooth=True, color=color)
        acc.add(mat, rows[:n], [tuple(reversed(range(n)))], smooth=True, color=sole)


def legs(acc, color, shoe, z_top=0.95, wrap=None, vary=True):
    """腿（小腿肚、膝）＋方口履；wrap 給定時小腿纏行縢：斜纏的布帶（半徑起伏＋明暗相間）。
    vary = False 時不加明暗、鞋底同鞋色（build.py 以部位編碼色呼叫）。"""
    prof = [(0.042, 0.06), (0.044, 0.1), (0.052, 0.17), (0.062, 0.26), (0.064, 0.33), (0.058, 0.42), (0.054, 0.47),
            (0.058, 0.53), (0.07, 0.62), (0.08, 0.75), (0.085, 0.95)]
    prof = [p for p in prof if p[1] < z_top - 0.01] + [(0.085 if z_top > 0.75 else 0.07, z_top)]
    for s in (1, -1):
        if wrap:
            zs = np.linspace(0.06, 0.47, 30)
            rr = np.interp(zs, [z for _, z in prof], [r for r, _ in prof])
            n = 14
            pts = []
            for z, r in zip(zs, rr):
                for i in range(n):
                    a = 2 * math.pi * i / n
                    band = (z / 0.045 + s * a / (2 * math.pi)) % 1.0
                    rr2 = r + 0.006 + 0.0025 * math.sin(2 * math.pi * band)
                    pts.append((s * 0.1 + math.cos(a) * rr2, math.sin(a) * rr2, z))

            def wcol(p, s=s):
                if not vary:
                    return wrap
                a = math.atan2(p[1], p[0] - s * 0.1)
                band = (p[2] / 0.045 + s * a / (2 * math.pi)) % 1.0
                return tuple(v * (0.75 + 0.35 * band) for v in wrap)

            acc.add(CLOTH, pts, _grid_faces(len(zs), n, ccw=True), smooth=True, color=wcol)
        lathe(acc, CLOTH, prof, n=14, c=(s * 0.1, 0), color=color)
    shoes(acc, shoe, sole=SOLE if vary else shoe)


def robe_top(waist=1.0, shoulder=1.42):
    """長袍上衣（腰到肩）的 lathe 外形 [(r, z)]（robe 與 collar 共用）。"""
    return [(0.19, waist - 0.05), (0.2, 1.1), (0.21, 1.25), (0.205, shoulder - 0.06), (0.17, shoulder - 0.01),
            (0.12, shoulder + 0.03), (0.06, shoulder + 0.06)]


SKIRT = [(0.36, 0.015), (0.355, 0.05), (0.352, 0.072), (0.348, 0.08), (0.33, 0.2), (0.3, 0.45), (0.255, 0.72),
         (0.215, 0.92)]  # 長袍下裳的外形（腰帶處另接）：自臀部近乎直落、近下擺才略外擴（直線外擴到 0.41 m 時背影像圓錐）


def skirt_r(z):
    """下裳在高度 z 的半徑（未乘 sy、未加褶）：掛在下裳外的紳、綬用來貼著衣面。"""
    return float(np.interp(z, [q for _, q in SKIRT], [r for r, _ in SKIRT]))


def robe(acc, body, skirt, waist=1.0, shoulder=1.42, width=1.25, train=0.0, shoe=VERMILION, border=None, mat=CLOTH,
         seed=0.0):
    """長袍：下裳（腰到地，下擺外擴、有不規則縱褶，背後較深）與上衣（腰到肩，腰帶上方的衣身微微鼓出）；
    train > 0 時後擺沿地面向後拖出 train 公尺；border 為下擺的衣緣色（秦漢深衣的緣）；seed 讓每人的褶不同。"""
    def warp(x, y, z):
        if train and y < 0 and z < 0.35:
            f = (0.35 - z) / 0.35
            back = (-y / 0.4) ** 1.5
            return (x * (1 + 0.3 * f * back), y - train * f * f * back, max(0.01, z - 0.02 * f))
        return (x, y, z)

    def hem(p):
        return border if border and p[2] < 0.075 else skirt

    shoes(acc, shoe, y=0.24, x=0.09, size=(0.045, 0.09, 0.035))  # 鞋尖（舄）露出衣擺
    lathe(acc, mat, SKIRT + [(0.19, waist + 0.06)], n=80, sy=0.86, warp=warp, fold=robe_fold(0.85, 0.1, seed=seed),
          color=hem)
    lathe(acc, mat, robe_top(waist, shoulder), n=40, sx=width, sy=0.74, fold=(13, 0.025, waist + 0.25), color=body)
    lathe(acc, mat, [(0.196, waist + 0.05), (0.206, waist + 0.1), (0.2, waist + 0.17)], n=40, sx=width, sy=0.8,
          fold=(11, 0.05, waist + 0.2), cap_top=False, cap_bottom=False, color=body)  # 束帶處上衣微鼓


def collar(acc, color, z=1.42, width=1.25, depth=0.74, prof=None):
    """交領右衽：左襟壓右襟，領緣自頸後左側繞過胸前斜下到右腋前；右襟的領緣只露出頸前一小段。
    領緣貼著上衣外形（prof = lathe 外形，預設 robe_top；sx = width、sy = depth）外 5 mm。"""
    prof = prof or robe_top(shoulder=z)
    zs, rs = [q for _, q in prof], [r for r, _ in prof]

    def surf(a, dz):
        zz = z + dz
        r = float(np.interp(zz, zs, rs)) * 1.03 + 0.005
        return (math.cos(a) * r * width, math.sin(a) * r * depth, zz)

    h = math.pi / 2  # 正前
    left = [surf(h + 1.25, 0.035), surf(h + 0.7, 0.012), surf(h + 0.2, -0.06), surf(h - 0.3, -0.16),
            surf(h - 0.75, -0.25)]
    right = [surf(h - 1.15, 0.035), surf(h - 0.55, 0.005), surf(h - 0.15, -0.06)]
    sweep(acc, CLOTH, right, [0.005] * 3, [0.016] * 3, n=8, color=color)
    sweep(acc, CLOTH, left, [0.006] * 5, [0.018] * 5, n=8, color=color)


def lamellar(acc, prof, z0, z1, rows, cols, sx=1.0, sy=1.0, c=(0.0, 0.0), a0=0.0, a1=2 * math.pi, color=LACQUER,
             rivet=RIVET, mat=LAC):
    """秦俑式札甲：沿 lathe 外形（prof = [(r, z)]、sx、sy、中心 c）鋪 rows × cols 片長方甲片，上排壓下排，
    每片下緣外翻 7 mm（露出一階厚度）、上緣兩角各一枚甲釘；片間留 8% 縫隙讓底下的朱色綴繩露出。"""
    zs, rs = [z for _, z in prof], [r for r, _ in prof]
    h = (z1 - z0) / rows
    rng = 7

    def at(a, z, out):
        r = float(np.interp(z, zs, rs)) + out
        return Vector((c[0] + math.cos(a) * r * sx, c[1] + math.sin(a) * r * sy, z))

    for i in range(rows):
        zt = z1 - i * h
        zb = zt - h * 1.18
        for j in range(cols):
            rng = (rng * 1103515245 + 12345) % 2147483648
            jit = 0.85 + 0.3 * rng / 2147483648
            col = tuple(v * jit for v in color)
            da = (a1 - a0) / cols
            aa, ab = a0 + (j + 0.04) * da, a0 + (j + 0.96) * da
            p = [at(aa, zb, 0.009), at(ab, zb, 0.009), at(ab, zt, 0.003), at(aa, zt, 0.003)]
            q = [at(aa, zb, 0.002), at(ab, zb, 0.002)]
            acc.add(mat, [*p, *q], [(0, 1, 2, 3), (4, 5, 1, 0)], color=col)
            for t in (0.22, 0.78):  # 甲釘：四角錐
                a = aa + (ab - aa) * t
                b = at(a, zt - h * 0.22, 0.0045)
                n = (b - at(a, zt - h * 0.22, 0.0)).normalized()
                u = Vector((0, 0, 0.0035))
                v = n.cross(u)
                acc.add(mat, [b + u, b + v, b - u, b - v, b + n * 0.003],
                        [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)], color=rivet)


def pauldron(acc, sx, color=LACQUER):
    """披膊：肩頭三層甲片環（上層壓下層），罩住上臂上段。"""
    for k in range(3):
        z1 = 1.43 - 0.065 * k
        prof = [(0.085 + 0.008 * k, z1 - 0.085), (0.078 + 0.008 * k, z1)]
        lathe(acc, LAC, [(r + 0.002, z) for r, z in prof], n=14, c=(sx * 0.255, 0.0), cap_top=False,
              cap_bottom=False, color=tuple(0.45 * v for v in CORD))
        lamellar(acc, prof, z1 - 0.075, z1, 1, 9, c=(sx * 0.255, 0.0), color=color)
    ellipsoid(acc, LAC, (sx * 0.25, 0.0, 1.42), (0.085, 0.08, 0.045), u=14, v=6, color=color)


def emperor(acc):
    """秦始皇：冕服（玄衣纁裳）——玄衣肩上日、月二章與背上星辰，朱緣；纁裳朱色蔽膝、大帶、綬帶與玉佩；冕冠前後十二旒、
    朱纓結於頷下；拱手於胸前（寬袖下垂）、八字鬍與長鬚、左腰長劍（鞘尾與後擺拖地）。"""
    robe(acc, BLACK_ROBE, RED_SKIRT, train=0.85, border=(0.16, 0.035, 0.015), mat="FigSilk")
    collar(acc, VERMILION)
    belt(acc, SILK, 0.98, 1.07, r=0.207)  # 大帶
    beam(acc, CLOTH, (0.05, 0.2, 0.98), (0.06, 0.25, 0.45), 0.06, 0.012, up=(0, 1, 0), color=SILK)  # 紳
    # 蔽膝：朱色，上窄下寬，緣與中央一道金色紋帶
    hexa(acc, CLOTH, [(-0.13, 0.25, 0.42), (0.13, 0.25, 0.42), (0.13, 0.27, 0.42), (-0.13, 0.27, 0.42)],
         [(-0.11, 0.2, 0.96), (0.11, 0.2, 0.96), (0.11, 0.22, 0.96), (-0.11, 0.22, 0.96)], color=VERMILION)
    for zz in (0.5, 0.62, 0.74):
        box(acc, CLOTH, (0, 0.268 - (zz - 0.42) * 0.09, zz), (0.2, 0.006, 0.018), color=GOLD)
    for s in (1, -1):  # 綬：大帶兩側垂到膝下，末端各掛一枚玉璧
        p0, p1 = Vector((s * 0.2, 0.13, 0.99)), Vector((s * 0.24, 0.2, 0.42))
        beam(acc, CLOTH, p0, p1, 0.05, 0.008, up=(s, 0.3, 0), color=(0.30, 0.12, 0.05))
        with acc.at(Matrix.Translation(p1 + Vector((0, 0.012, -0.05))) @ Matrix.Rotation(math.pi / 2, 4, "X")):
            torus(acc, SKIN_M, 0.03, 0.012, n=16, m=6, color=JADE)
    # 日、月二章（左肩日、右肩月），背上三星
    for x, colr in ((-0.2, (0.62, 0.12, 0.03)), (0.2, (0.72, 0.68, 0.55))):
        with acc.at(Matrix.Translation((x, 0.03, 1.39)) @ Matrix.Rotation(-0.35, 4, "X")):
            cyl(acc, CLOTH, (0, 0, 0.0), (0, 0, 0.006), 0.035, 0.035, n=14, color=colr)
    for x, zz in ((-0.07, 1.3), (0.0, 1.22), (0.07, 1.3)):
        cyl(acc, CLOTH, (x, -0.155, zz), (x, -0.163, zz), 0.016, 0.016, n=10, color=GOLD)
    for s in (1, -1):  # 拱手：兩手在胸前相疊，指尖朝內，拇指朝上；袂垂到膝上
        drape_arm(acc, "FigSilk", (s * 0.23, 0, 1.38), (s * 0.29, 0.1, 1.13), (s * 0.1, 0.27, 1.09), 0.07,
                  BLACK_ROBE, fwd=(-s, 0.35, 0.12), dorsal=(0, 1, 0.1), depth=0.44, mouth=0.1, cuff=VERMILION,
                  folds=3.0 + 0.5 * s)
    head(acc, 1.6, bun=None, mustache=True, beard=0.15)
    # 冕：冠卷、綖板（前低後高、上玄下朱）、笄、前後各十二旒（玉珠與朱珠相間）、兩側充耳、朱纓
    cyl(acc, CLOTH, (0, -0.012, 1.66), (0, -0.012, 1.79), 0.083, 0.078, n=24, color=HAIR)
    with acc.at(Matrix.Translation((0, 0, 1.82)) @ Matrix.Rotation(math.radians(-4), 4, "X")):
        box(acc, LAC, (0, 0, 0), (0.25, 0.5, 0.025), color=BLACK_ROBE)
        box(acc, CLOTH, (0, 0, -0.016), (0.24, 0.48, 0.01), color=VERMILION)
        for yy in (0.245, -0.245):
            for i in range(12):
                x = -0.11 + 0.02 * i
                cyl(acc, CLOTH, (x, yy, -0.01), (x, yy, -0.2), 0.002, 0.002, n=3, caps=False, color=SILK)
                for j in range(6):
                    ellipsoid(acc, SKIN_M, (x, yy, -0.04 - 0.03 * j), (0.0065, 0.0065, 0.0065), u=6, v=4,
                              color=JADE if j % 2 == 0 else VERMILION)
    bronze_add(acc, cyl, (-0.16, -0.012, 1.74), (0.16, -0.012, 1.74), 0.008, 0.008, n=8)  # 笄（金）
    for s in (1, -1):
        cyl(acc, CLOTH, (s * 0.12, 0.0, 1.8), (s * 0.12, 0.0, 1.62), 0.002, 0.002, n=3, caps=False, color=SILK)
        ellipsoid(acc, SKIN_M, (s * 0.12, 0.0, 1.6), (0.014, 0.014, 0.02), u=8, v=5, color=JADE)
        sweep(acc, CLOTH, [(s * 0.13, -0.01, 1.74), (s * 0.088, 0.0, 1.6), (s * 0.062, 0.028, 1.5),
                           (s * 0.02, 0.05, 1.468), (0.0, 0.052, 1.466)], [0.003] * 5, [0.003] * 5, n=5,
              color=VERMILION)  # 纓：沿兩頰外側繫於頷下
    # 長劍：佩於左腰，劍首向前上，劍鞘斜向後下，鞘尾拖在地上
    guard = Vector((-0.25, 0.1, 0.98))
    tip = Vector((-0.33, -0.78, 0.03))
    d = (tip - guard).normalized()
    beam(acc, LAC, guard, tip, 0.075, 0.03, up=(1, 0, 0), color=LACQUER)  # 漆鞘
    bronze_add(acc, beam, tip - d * 0.1, tip, 0.085, 0.04, up=(1, 0, 0))  # 鞘尾銅飾
    bronze_add(acc, box, tuple(guard - d * 0.01), (0.1, 0.04, 0.04))  # 劍格
    hilt = guard - d * 0.26
    cyl(acc, CLOTH, guard - d * 0.02, hilt, 0.016, 0.016, n=8, color=CORD)
    bronze_add(acc, cyl, hilt, hilt - d * 0.015, 0.035, 0.035, n=12)  # 劍首


ARMOR = [(0.262, 0.78), (0.26, 0.9), (0.228, 0.99), (0.216, 1.06), (0.222, 1.18), (0.236, 1.3), (0.236, 1.37),
         (0.19, 1.43), (0.1, 1.47)]  # 甲衣外形（sx 1.15、sy 0.8）


def armored(acc, tunic):
    """甲士的身體（秦俑服制）：行縢綁腿與方口履、交領長襦的下擺（外擴、有褶）、札甲（朱色綴繩、甲片、甲釘）與披膊、
    皮帶與銅帶鉤、盆領、右側髮髻與後腦髮辮、八字鬍。"""
    legs(acc, WRAP, SHOE, z_top=0.62, wrap=WRAP)
    lathe(acc, CLOTH, [(0.3, 0.44), (0.29, 0.5), (0.275, 0.6), (0.25, 0.75), (0.21, 1.0)], n=48, sy=0.85,
          fold=(9, 0.07, 0.75), color=tunic)  # 長襦下擺
    lathe(acc, LAC, ARMOR, n=40, sx=1.15, sy=0.8, color=tuple(0.45 * v for v in CORD))  # 甲片底下的朱色綴繩（襯）
    lamellar(acc, ARMOR, 0.8, 1.38, 9, 22, sx=1.15, sy=0.8)
    lathe(acc, LAC, [(0.237, 1.37), (0.19, 1.43), (0.1, 1.47)], n=32, sx=1.155, sy=0.805, cap_bottom=False,
          color=LACQUER)  # 肩上的整片護肩
    lathe(acc, CLOTH, [(0.238, 0.99), (0.236, 1.035)], n=40, sx=1.15, sy=0.8, color=(0.12, 0.08, 0.05))  # 皮帶
    bronze_add(acc, box, (0.0, 0.195, 1.012), (0.05, 0.012, 0.028))  # 帶鉤
    lathe(acc, CLOTH, [(0.07, 1.41), (0.085, 1.44), (0.075, 1.48), (0.06, 1.49)], n=20, sy=0.95,
          color=tuple(0.8 * v for v in tunic))  # 盆領
    for s in (1, -1):
        pauldron(acc, s)
    head(acc, 1.62, bun="side", mustache=True, braid=True)


def guard_soldier(acc, tunic):
    """持戟衛士：右手握戟（青銅戟頭：刺＋戈），左手垂於體側。"""
    armored(acc, tunic)
    arm(acc, (0.25, 0, 1.36), (0.33, 0.02, 1.12), (0.3, 0.06, 1.0), 0.058, tunic, fwd=(0, 1, 0), dorsal=(1, 0, 0))
    arm(acc, (-0.25, 0, 1.36), (-0.3, -0.01, 1.1), (-0.29, 0.03, 0.88), 0.058, tunic, fwd=(0, 0.1, -1),
        dorsal=(-1, 0, 0))
    base, top = Vector((0.3, 0.13, 0.02)), Vector((0.3, 0.13, 3.0))
    cyl(acc, LAC, base, top, 0.018, 0.016, n=8, color=(0.18, 0.11, 0.06))
    bronze_add(acc, cyl, top, top + Vector((0, 0, 0.3)), 0.03, 0.002, n=8)  # 刺
    bronze_add(acc, beam, top - Vector((0, 0, 0.12)), top + Vector((0, 0.32, -0.08)), 0.012, 0.05)  # 戈
    bronze_add(acc, box, tuple(top - Vector((0, 0, 0.2))), (0.05, 0.05, 0.12))


def official(acc, color, beard, seed=0.0):
    """文官：深衣（白緣、背後有褶）、寬袖下垂成袂，雙手執笏於胸前；腹前垂紳、腰後垂綬；
    長冠（劉氏冠，秦文官俑的板狀冠：前低後高、尾端向後下彎），朱纓繫於頷下；八字鬍與長鬚。"""
    robe(acc, color, color, shoe=HAIR, border=SILK, seed=seed)
    collar(acc, SILK)
    belt(acc, HAIR, 1.0, 1.06)
    for s in (1, -1):
        drape_arm(acc, CLOTH, (s * 0.23, 0, 1.38), (s * 0.27, 0.1, 1.13), (s * 0.06, 0.25, 1.13), 0.064, color,
                  fwd=(-s * 0.5, 0.45, 0.75), dorsal=(s, 0.6, -0.2), depth=0.36, mouth=0.09, cuff=SILK,
                  folds=3.0 + 0.5 * s + seed)
    beam(acc, LAC, (0, 0.31, 1.08), (0, 0.33, 1.44), 0.07, 0.012, up=(0, 1, 0), color=(0.78, 0.74, 0.6))  # 笏
    # 紳：大帶在腹前打結後垂下的兩條帶頭；後綬：腰後垂下的寬綬帶，貼著下裳（深度取下裳外形 × 褶的最大外凸）
    for dx in (-0.035, 0.03):
        path = [(dx, skirt_r(z) * 0.86 * 1.1 + 0.012, z) for z in (1.02, 0.85, 0.68, 0.55)]
        sweep(acc, CLOTH, path, [0.02, 0.021, 0.022, 0.022], [0.004] * 4, n=6, color=HAIR)
    path = [(0.012 * (1.03 - z), -(skirt_r(z) * 0.86 * 1.17 + 0.012), z) for z in (1.03, 0.9, 0.75, 0.6, 0.47)]
    sweep(acc, CLOTH, path, [0.034, 0.037, 0.04, 0.042, 0.042], [0.004] * 5, n=6, color=(0.11, 0.05, 0.08))
    head(acc, 1.58, bun="top", mustache=True, beard=beard)
    cyl(acc, LAC, (0, -0.012, 1.67), (0, -0.016, 1.72), 0.072, 0.066, n=20, color=HAIR)  # 冠卷（束髻）
    crown = [(0, 0.06, 1.715), (0, 0.0, 1.735), (0, -0.06, 1.775), (0, -0.11, 1.825), (0, -0.15, 1.855),
             (0, -0.185, 1.85), (0, -0.205, 1.82)]
    sweep(acc, LAC, crown, [0.03, 0.036, 0.04, 0.042, 0.042, 0.04, 0.035], [0.007] * 7, n=8, color=HAIR)  # 長冠
    for s in (1, -1):  # 冠纓：自冠卷兩側沿頰外繫於頷下
        sweep(acc, CLOTH, [(s * 0.07, -0.01, 1.7), (s * 0.088, 0.0, 1.58), (s * 0.062, 0.028, 1.48),
                           (s * 0.02, 0.05, 1.448), (0.0, 0.052, 1.446)], [0.003] * 5, [0.003] * 5, n=5,
              color=VERMILION)


def canopy_bearer(acc, robe_c, top_world_local):
    """華蓋侍從：雙手斜握長柄，傘蓋撐在皇帝頭頂（top_world_local = 傘頂在本人座標系的位置）。"""
    legs(acc, WRAP, SHOE, z_top=0.62, wrap=WRAP)
    lathe(acc, CLOTH, [(0.3, 0.4), (0.285, 0.48), (0.27, 0.55), (0.24, 0.75), (0.2, 1.0)], n=72, sy=0.85,
          fold=robe_fold(0.85, 0.09, seed=1.7), color=robe_c)
    lathe(acc, CLOTH, [(0.2, 0.95), (0.21, 1.25), (0.2, 1.38), (0.14, 1.44), (0.06, 1.48)], n=40, sx=1.2,
          sy=0.76, fold=(11, 0.025, 1.2), color=robe_c)
    lathe(acc, CLOTH, [(0.198, 1.03), (0.21, 1.08), (0.205, 1.14)], n=40, sx=1.2, sy=0.8, fold=(11, 0.05, 1.2),
          cap_top=False, cap_bottom=False, color=robe_c)  # 束帶處上衣微鼓
    collar(acc, tuple(0.6 * v for v in robe_c), z=1.43, width=1.2, depth=0.76,
           prof=[(0.2, 0.95), (0.21, 1.25), (0.2, 1.38), (0.14, 1.44), (0.06, 1.48)])
    belt(acc, HAIR, 0.98, 1.04, width=1.2)
    for da, L in ((0.0, 0.32), (0.12, 0.26)):  # 帶結垂下的兩條帶頭（右後側），貼著下裳（外形 × 褶的最大外凸）
        a = math.radians(-60) + da
        path = []
        for k in range(4):
            z = 0.99 - L * k / 3
            r = float(np.interp(z, [0.4, 0.48, 0.55, 0.75, 1.0], [0.3, 0.285, 0.27, 0.24, 0.2])) * 1.12 + 0.01
            path.append((math.cos(a) * r, math.sin(a) * r * 0.85, z))
        sweep(acc, CLOTH, path, [0.018] * 4, [0.004] * 4, n=6, color=HAIR)
    top = Vector(top_world_local)
    low = Vector((0.12, 0.25, 0.55))
    d = (top - low).normalized()
    cyl(acc, LAC, low, top, 0.022, 0.02, n=8, color=(0.25, 0.04, 0.02))
    h1, h2 = low + d * 0.55, low + d * 0.95
    # 袖子：有厚度的布（比手臂粗）、前臂段略往下垂
    arm(acc, (0.23, 0, 1.38), (0.32, 0.08, 1.12), tuple(h1 - Vector((0, 0.07, 0))), 0.068, robe_c,
        fwd=(0, 1, 0), dorsal=(1, 0, 0), cuff=tuple(0.6 * v for v in robe_c), wide=0.05)
    arm(acc, (-0.23, 0, 1.38), (-0.14, 0.12, 1.28), tuple(h2 - Vector((0, 0.07, 0))), 0.068, robe_c,
        fwd=(0, 1, 0), dorsal=(-1, 0, 0), cuff=tuple(0.6 * v for v in robe_c), wide=0.05)
    head(acc, 1.6, bun="top")
    canopy(acc, top, d)


def canopy(acc, top, pole, R=1.3, ribs=16):
    """華蓋（top = 頂心、pole = 柄的方向）：黑色蓋面由頂向外下斜，傘骨（ribs 根）之間的布略往下凹、外緣在骨間略內縮
    成波狀；骨下有撐桿接到柄上的滑套；朱色垂簷（縱褶、上下鑲金邊、下緣在骨間下垂成弧）；每根骨尖垂一束流蘇
    （繩、金結、朱穗）；頂上金色寶頂。"""
    cx, cy, zt = top.x, top.y, top.z
    zr = zt - 0.32  # 蓋緣高度
    prof = [(R, zr), (0.95, zt - 0.2), (0.6, zt - 0.11), (0.25, zt - 0.03), (0.0, zt)]
    pr, pz = [r for r, _ in reversed(prof)], [z for _, z in reversed(prof)]

    def sag(x, y, z):
        dx, dy = x - cx, y - cy
        rr = math.hypot(dx, dy)
        if rr < 1e-6:
            return (x, y, z)
        f = (math.atan2(dy, dx) * ribs / (2 * math.pi)) % 1.0
        s = math.sin(math.pi * f) * rr / R
        k = 1 - 0.035 * s * (rr / R) ** 2
        return (cx + dx * k, cy + dy * k, z - 0.045 * s)

    lathe(acc, "Banner", prof, n=ribs * 4, c=(cx, cy), cap_bottom=False, warp=sag, color=(0.03, 0.025, 0.025))
    runner = top - pole * 0.6
    for j in range(ribs):
        a = 2 * math.pi * j / ribs
        ca, sa = math.cos(a), math.sin(a)
        rib = [Vector((cx + ca * r, cy + sa * r, float(np.interp(r, pr, pz)) - 0.012)) for r in (0.05, 0.3, 0.6, 0.95)]
        rib += [Vector((cx + ca * R, cy + sa * R, zr - 0.01)), Vector((cx + ca * (R + 0.06), cy + sa * (R + 0.06), zr))]
        sweep(acc, LAC, rib, [0.008] * 6, [0.008] * 6, n=4, color=(0.25, 0.04, 0.02))  # 傘骨（朱漆）
        cyl(acc, LAC, runner, rib[2], 0.005, 0.005, n=4, caps=False, color=(0.25, 0.04, 0.02))  # 撐桿
        tip = rib[-1]
        cyl(acc, CLOTH, tip, tip - Vector((0, 0, 0.11)), 0.003, 0.003, n=4, caps=False, color=VERMILION)  # 流蘇
        ellipsoid(acc, CLOTH, tip - Vector((0, 0, 0.125)), (0.014, 0.014, 0.018), u=6, v=4, color=GOLD)
        cyl(acc, CLOTH, tip - Vector((0, 0, 0.14)), tip - Vector((0, 0, 0.3)), 0.01, 0.022, n=8, color=VERMILION)
    # 垂簷：由蓋緣往下 0.285 m，下緣在骨間多垂 4.5 cm；32 道縱褶越往下越深
    # 自蓋緣往下的距離（由下往上排）；金邊兩側各多一排，頂點色內插的漸層才不會拖長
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
    acc.add("Banner", pts, _grid_faces(len(rows), M, ccw=True), smooth=True, color=cols)
    lathe(acc, "Banner", [(0.06, zt), (0.04, zt + 0.15), (0.0, zt + 0.2)], n=10, c=(cx, cy), color=GOLD)  # 寶頂


def signal_officer(acc):
    """信號官：甲冑，右手高舉號旗（朱色，與士兵的黑白旗區隔），左手垂於體側。"""
    tunic = (0.40, 0.12, 0.08)
    armored(acc, tunic)
    wrist = Vector((0.36, 0.03, 1.92))
    arm(acc, (0.25, 0, 1.38), (0.36, 0.03, 1.64), tuple(wrist), 0.058, tunic, fwd=(0, 1, 0.15), dorsal=(1, 0, 0))
    arm(acc, (-0.25, 0, 1.36), (-0.3, -0.01, 1.1), (-0.29, 0.03, 0.88), 0.058, tunic, fwd=(0, 0.1, -1),
        dorsal=(-1, 0, 0))
    g = wrist + Vector((0, 0.07, 0.03))
    base, top = g - Vector((0, 0, 0.7)), g + Vector((0, 0, 2.2))
    cyl(acc, LAC, base, top, 0.018, 0.015, n=8, color=(0.18, 0.11, 0.06))
    cloth(acc, "Banner", top - Vector((0, 0, 0.05)), (0.0, 1.25, 0.0), (0, 0, -0.85), 8, 4, 0.12,
          color=(0.55, 0.07, 0.03))


def newton(acc):
    """牛頓（原著：也在台上）：及膝外套（justaucorps）、背心、馬褲、白長襪、及肩長捲假髮、白領巾；不留鬍。"""
    coat = (0.09, 0.055, 0.035)
    for s in (1, -1):
        lathe(acc, CLOTH, [(0.042, 0.06), (0.05, 0.17), (0.062, 0.3), (0.058, 0.42), (0.065, 0.5)], n=14,
              c=(s * 0.1, 0), color=(0.72, 0.7, 0.64))
        lathe(acc, CLOTH, [(0.07, 0.46), (0.08, 0.62)], n=14, c=(s * 0.1, 0), color=coat)
    shoes(acc, HAIR)
    lathe(acc, CLOTH, [(0.3, 0.5), (0.27, 0.62), (0.235, 0.78), (0.19, 0.98), (0.2, 1.22), (0.205, 1.36),
                       (0.15, 1.42), (0.06, 1.48)], n=48, sx=1.15, sy=0.8, fold=(7, 0.05, 0.8), color=coat)
    box(acc, CLOTH, (0, 0.16, 1.05), (0.16, 0.03, 0.36), color=(0.25, 0.17, 0.08))  # 背心
    for k in range(5):  # 鈕扣
        bronze_add(acc, ellipsoid, (0.1, 0.165, 0.9 + 0.08 * k), (0.011, 0.008, 0.011), u=8, v=4)
    box(acc, CLOTH, (0, 0.13, 1.4), (0.08, 0.04, 0.1), color=(0.85, 0.84, 0.8))  # 領巾
    arm(acc, (0.22, 0, 1.36), (0.29, 0.06, 1.1), (0.2, 0.2, 1.02), 0.06, coat, fwd=(-0.2, 1, 0.1),
        dorsal=(0, 0, 1), cuff=(0.75, 0.73, 0.68), wide=0.03)
    arm(acc, (-0.22, 0, 1.36), (-0.27, -0.01, 1.1), (-0.27, 0.03, 0.86), 0.06, coat, fwd=(0, 0.1, -1),
        dorsal=(-1, 0, 0), cuff=(0.75, 0.73, 0.68), wide=0.03)
    wig = (0.72, 0.7, 0.66)
    head(acc, 1.58, hair=wig, bun=None)
    for s in (1, -1):  # 及肩長捲：兩側各一串捲
        for k in range(4):
            ellipsoid(acc, SKIN_M, (s * 0.095, -0.03 + 0.005 * k, 1.55 - 0.055 * k), (0.045, 0.06, 0.04),
                      u=12, v=7, color=wig)
    for k in range(3):
        ellipsoid(acc, SKIN_M, (0, -0.085, 1.52 - 0.05 * k), (0.09, 0.05, 0.045), u=12, v=7, color=wig)


def von_neumann(acc):
    """馮·諾伊曼：1950 年代深灰西裝、白襯衫、深色領帶、往後梳的短髮；不留鬍。右手抬起比劃。"""
    suit = (0.11, 0.11, 0.12)
    for s in (1, -1):
        lathe(acc, CLOTH, [(0.075, 0.06), (0.078, 0.4), (0.088, 0.75), (0.092, 0.92)], n=14, c=(s * 0.1, 0),
              color=suit)
    shoes(acc, HAIR)
    lathe(acc, CLOTH, [(0.22, 0.72), (0.225, 0.9), (0.23, 1.15), (0.22, 1.36), (0.15, 1.42), (0.06, 1.47)],
          n=40, sx=1.15, sy=0.85, color=suit)
    beam(acc, CLOTH, (0, 0.17, 1.42), (0, 0.205, 1.12), 0.1, 0.01, up=(0, 1, 0), color=(0.8, 0.8, 0.78))
    beam(acc, CLOTH, (0, 0.21, 1.4), (0, 0.215, 1.08), 0.04, 0.01, up=(0, 1, 0), color=(0.12, 0.03, 0.03))
    arm(acc, (0.23, 0, 1.36), (0.29, 0.06, 1.12), (0.19, 0.24, 1.14), 0.065, suit, fwd=(-0.3, 1, 0.35),
        dorsal=(0.3, -0.2, 1), cuff=(0.8, 0.8, 0.78), wide=0.005)
    arm(acc, (-0.23, 0, 1.36), (-0.27, -0.01, 1.1), (-0.26, 0.03, 0.85), 0.065, suit, fwd=(0, 0.1, -1),
        dorsal=(-1, 0, 0), cuff=(0.8, 0.8, 0.78), wide=0.005)
    head(acc, 1.58, hair=(0.07, 0.05, 0.04), bun=None)


def _fig_tris(acc):
    return sum(len(f.verts) - 2 for m in ("Figures", "FigSkin", "FigLacquer", "FigSilk", "Bronze", "Banner") if m in acc.parts
               for f in acc.parts[m][0].faces)


def build_figures(acc):
    """觀台上的人物：皇帝在前緣正中，左後方侍從撐華蓋，兩側與後方衛士、文官，信號官在東側前緣。
    逐一記下三角形數，超出預算時停下（Fail Fast）。回傳 {人物: 三角形數}。"""
    ex, ey = EMPEROR
    z = TOP
    tris = {}
    n0 = _fig_tris(acc)

    def done(name):
        nonlocal n0
        n1 = _fig_tris(acc)
        tris[name] = n1 - n0
        n0 = n1
        if tris[name] > FIG_TRI_MAX:
            raise RuntimeError(f"人物 {name} 三角形 {tris[name]} 超過預算 {FIG_TRI_MAX}")

    with acc.at(place(ex, ey, z) @ Matrix.Scale(1.05, 4)):  # 皇帝略高於隨從
        emperor(acc)
    done("emperor")
    with acc.at(place(ex - 0.75, ey - 0.75, z, math.radians(-15))):
        # 傘頂在皇帝頭頂上方：換算到侍從座標系（轉 -15°）
        rel = Matrix.Rotation(math.radians(15), 3, "Z") @ Vector((0.75, 0.75, 3.05))
        canopy_bearer(acc, (0.18, 0.1, 0.06), rel)
    done("canopy_bearer")
    tunics = [(0.40, 0.12, 0.08), (0.14, 0.24, 0.14), (0.12, 0.17, 0.28), (0.22, 0.12, 0.22)]
    for k, ((x, y, rot), t) in enumerate(zip(((-2.3, ey - 0.3, 0.0), (2.3, ey - 0.3, 0.0), (-4.6, ey - 3.6, 0.2),
                                              (4.6, ey - 3.6, -0.2)), tunics)):
        with acc.at(place(x, y, z, rot)):
            guard_soldier(acc, t)
        done(f"guard{k}")
    for k, ((x, y, rot), c, beard) in enumerate(zip(((-1.4, ey - 3.4, 0.15), (0.3, ey - 3.9, 0.0), (1.9, ey - 3.3, -0.2)),
                                                    ((0.20, 0.05, 0.03), (0.05, 0.07, 0.15), (0.08, 0.14, 0.09)),
                                                    (0.24, 0.12, 0.18))):
        with acc.at(place(x, y, z, rot)):
            official(acc, c, beard, seed=0.9 * k)
        done(f"official{k}")
    with acc.at(place(4.3, ey + 0.4, z, math.radians(-25))):
        signal_officer(acc)
    done("signal_officer")
    # 牛頓與馮·諾伊曼：站在渾儀旁交談
    with acc.at(place(-5.0, 16.6, z, math.radians(160))):
        newton(acc)
    done("newton")
    with acc.at(place(-6.0, 17.4, z, math.radians(-128))):
        von_neumann(acc)
    done("von_neumann")
    total = sum(tris.values())
    if total > FIG_TRI_TOTAL:
        raise RuntimeError(f"人物三角形合計 {total} 超過預算 {FIG_TRI_TOTAL}")
    return tris


# ---------------------------------------------------------------- 傳令兵、旗手、大旗
def soldier_into(acc, parts, palette, tunic, M):
    """把士兵網格（含 _part 屬性）依 PALETTE 轉成頂點顏色，以變換 M 加入人物材質。"""
    bm, uvl, col = acc._bm("Figures")
    for me in parts:
        attr = me.attributes["_part"].data
        vs = []
        for v, p in zip(me.vertices, attr):
            nv = bm.verts.new(acc.M @ M @ v.co)
            pid = int(round(p.value))
            c = tunic if pid == 1 else palette[pid][0]
            nv[col] = (*c, 1.0)
            vs.append(nv)
        for poly in me.polygons:
            f = bm.faces.new([vs[i] for i in poly.vertices])
            f.smooth = poly.use_smooth


def build_messengers(acc, soldier, palette, tunics):
    """北面（朝方陣）兩層台站滿傳令兵；第二層台緣一排旗手各執黑色大旗。soldier = {"body", "W": [r→mesh], ...}：
    已擺好姿勢的士兵網格（LOD1）。傳令兵多數垂旗待命，少數舉黑旗或白旗示意。"""
    bx = BALCONY[0]
    rng = 0
    n_soldiers = 0
    face_north = Matrix.Rotation(math.pi, 4, "Z")  # 士兵模型面向 -Y，轉成面向方陣
    rows = []
    t1, t2, t3 = TIERS
    for x_half, z, ys, x_min in ((t1[0], t1[3], (t2[2] + BATTER * 9 + 1.0, t2[2] + BATTER * 9 + 2.2,
                                                 t1[2] - 0.9), bx + BATTER * (TOP - t1[3]) + 1.0),
                                 (t2[0], t2[3], (t3[2] + BATTER * 9 + 1.0, t3[2] + BATTER * 9 + 2.2),
                                  bx + BATTER * (TOP - t2[3]) + 1.0)):
        for y in ys:
            rows.append((x_half - 2.6, z, y, x_min))
    for x_half, z, y, x_min in rows:
        for s in (1, -1):
            x = x_min
            while x < x_half:
                rng = (rng * 1103515245 + 12345) % 2147483648
                r = rng / 2147483648
                pose = "B" if r < 0.12 else ("W" if r < 0.2 else "rest")
                parts = [soldier["body"], soldier["W"][1 if pose == "W" else 0], soldier["B"][1 if pose == "B" else 0]]
                M = Matrix.Translation((s * x, y, z)) @ face_north
                soldier_into(acc, parts, palette, tunics[int(r * 1000) % len(tunics)], M)
                n_soldiers += 1
                x += 1.2
    # 旗手：第二層北緣一排，各執 6 m 黑色大旗
    t2x, _, t2n, t2z = t2
    y = t2n - 0.9
    n_flags = 0
    x0 = bx + BATTER * (TOP - t2z) + 1.5
    for s in (1, -1):
        x = x0
        while x < t2x - 2.6:
            M = Matrix.Translation((s * x, y, t2z)) @ face_north
            soldier_into(acc, [soldier["body"], soldier["W"][0], soldier["B"][0]], palette, tunics[0], M)
            p = Vector((s * x - 0.35, y + 0.15, t2z))
            cyl(acc, "Wood", p + Vector((0, 0, 0.05)), p + Vector((0, 0, 6.0)), 0.035, 0.03, n=6, grain=True)
            cloth(acc, "Banner", p + Vector((0, 0, 5.9)), (s * 1.7, 0, 0), (0, 0, -2.6), 6, 6, 0.18,
                  color=(0.02, 0.02, 0.022))
            n_flags += 1
            x += 3.0
    return n_soldiers, n_flags


def build_banners(acc):
    """台角與觀台兩側的黑色大旗（秦尚黑）：14 m 旗桿、3 × 6 m 旗面。"""
    spots = []
    for x, y0, y1, z in TIERS[:2]:
        for sx in (1, -1):
            spots += [(sx * (x - 1.2), y0 + 1.2, z), (sx * (x - 1.2), y1 - 1.2, z)]
    bx, _, by1 = BALCONY
    spots += [(bx - 0.8, by1 - 0.8, TOP), (-bx + 0.8, by1 - 0.8, TOP)]
    for x, y, z in spots:
        cyl(acc, "Black", (x, y, z), (x, y, z + 14.0), 0.12, 0.09, n=10, grain=True)
        bronze_add(acc, cyl, (x, y, z + 14.0), (x, y, z + 14.6), 0.08, 0.0, n=8)
        s = 1 if x > 0 else -1  # 旗面向外側飄
        cloth(acc, "Banner", (x, y, z + 13.8), (s * 3.0, 0.4, 0), (0, 0, -6.0), 10, 10, 0.35,
              color=(0.02, 0.02, 0.022))
        for k in range(4):  # 旗面下緣的燕尾飄帶
            p = Vector((x + s * (0.4 + 0.75 * k), y + 0.1 * k, z + 7.8))
            cloth(acc, "Banner", p, (s * 0.2, 0, 0), (0.0, 0.1, -1.6), 1, 4, 0.0, color=(0.02, 0.02, 0.022))
    return len(spots)


# ---------------------------------------------------------------- 入口
def build_platform(origin_y, soldier, palette, tunics):
    """建出城樓全部物件（以 Platform 為名的空物件為根，放在 (0, origin_y, 0)）。回傳統計。"""
    root = bpy.data.objects.new("Platform", None)
    bpy.context.scene.collection.objects.link(root)
    root.location = (0.0, origin_y, 0.0)
    mats = make_materials()
    acc = Acc()
    build_terraces(acc, origin_y)
    build_hall(acc)
    t3x, t3s, t3n, _ = TIERS[-1]
    for x in (t3x - 2.5, -t3x + 2.5):  # 台頂四角青銅大鼎
        for y in (t3s + 2.5, t3n - 2.5):
            ding(acc, x, y, TOP)
    armillary(acc, -6.3, 12.8, TOP)
    gnomon(acc, 7.2, 11.2, TOP)
    fig_tris = build_figures(acc)
    n_soldiers, n_flags = build_messengers(acc, soldier, palette, tunics)
    n_banners = build_banners(acc)
    objs = acc.build(mats, root)
    stats = {"messengers": n_soldiers, "flag_bearers": n_flags, "banners": n_banners, "figure_tris": fig_tris}
    for o in objs:
        o.data.calc_loop_triangles()
        stats[o.name] = len(o.data.loop_triangles)
    return root, objs, stats
