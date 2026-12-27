"""人列計算機的觀陣台：秦代高台城樓，以及台上的秦始皇與隨從。

依原著第十八章與秦代高台建築自行設計（不參考任何改編作品的美術）：
  - 三層收分夯土台：夯層貼圖、木壁柱、包磚台基，各層台緣木欄杆；南面中央大階梯（三段，第一段有中途平台）
  - 台頂主殿：朱漆圓柱立於石柱礎、黑漆樑枋、簡化斗栱、重檐廡殿頂（青灰板瓦＋筒瓦列、正脊、垂脊、瓦當、椽）
  - 北面突出的觀台：秦始皇站在最前緣面向方陣；持戟衛士、文官、華蓋侍從、信號官，以及牛頓與馮·諾伊曼
  - 台頂四角青銅大鼎、渾儀與圭表；中層一排旗手、北面兩層台站滿傳令兵（士兵網格）；黑色大旗（秦尚黑）
所有幾何依材質累積到各自的 bmesh（Acc），最後每種材質一個物件（名稱以 Platform 開頭，export_web 匯出）：
同材質合併讓 draw call ≈ 材質數。UV 以公尺為單位、依面法線主軸投影（同 common.geometry.uv_box）。
局部座標：原點在台的中軸、地面；Blender Z 向上、+Y 向北（朝方陣）。build.py 把根物件放在 (0, ORIGIN_Y, 0)。
"""

import math

import bmesh
import bpy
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
WHITE = (1.0, 1.0, 1.0)


# ---------------------------------------------------------------- 材質
def tex_material(name, tex_id, size, tint=None, rough=None, normal_strength=1.0):
    """照片貼圖接 Principled BSDF；tint 以 Multiply 混合（glTF 匯出成 baseColorFactor，同一組貼圖可共用給
    朱漆、黑漆等加色材質）；rough 給定時不接粗糙度貼圖（漆面比原木光滑）。"""
    mat = bpy.data.materials.new(name)
    k = NodeKit(mat.node_tree)
    bsdf = k.N["Principled BSDF"]
    color, rough_tex, nor = k.pbr(tex_id, k.uv_tile(size))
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


def make_materials():
    wood_tint = (0.30, 0.19, 0.11)  # 舊木的深褐（原木貼圖偏亮橘）
    return {
        "Earth": tex_material("RammedEarth", "concrete_layers", 1.55, tint=(0.95, 0.74, 0.48)),  # 灰階夯層 × 黃土色
        "Brick": tex_material("GreyBrick", "brick_wall_08", 1.9),  # 秦磚：青灰
        "Paving": tex_material("Paving", "pavement_01", 1.5, tint=(0.92, 0.88, 0.82)),
        "Wood": tex_material("Wood", "oak_wood_planks", 1.2, tint=wood_tint),
        "Red": tex_material("LacquerRed", "oak_wood_planks", 1.2, tint=(0.62, 0.07, 0.03), rough=0.38,
                            normal_strength=0.3),
        "Black": tex_material("LacquerBlack", "oak_wood_planks", 1.2, tint=(0.05, 0.04, 0.035), rough=0.4,
                              normal_strength=0.3),
        "Roof": tex_material("RoofTiles", "grey_roof_tiles_02", 3.0, tint=(0.62, 0.64, 0.66)),
        "Bronze": vcol_material("Bronze", 0.42, metallic=0.85),
        "Figures": vcol_material("Figures", 0.78),
        "Banner": vcol_material("Banner", 0.9),
    }


VCOL = {"Bronze", "Figures", "Banner"}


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

    def add(self, mat, pts, faces, color=WHITE, smooth=False, grain=False):
        bm, uvl, col = self._bm(mat)
        vs = [bm.verts.new(self.M @ Vector(p)) for p in pts]
        if col is not None:
            c = (*color, 1.0)
            for v in vs:
                v[col] = c
        for f in faces:
            face = bm.faces.new([vs[i] for i in f])
            face.smooth = smooth
            face.normal_update()
            n = face.normal
            ax = max(range(3), key=lambda i: abs(n[i]))
            a, b = [i for i in range(3) if i != ax]
            if grain and ax != 2:
                a, b = b, a
            for lp in face.loops:
                co = lp.vert.co
                lp[uvl].uv = (co[a], co[b])

    def build(self, mats, parent):
        objs = []
        for name, (bm, _, _) in self.parts.items():
            me = bpy.data.meshes.new(f"Platform{name}")
            bm.to_mesh(me)
            bm.free()
            o = bpy.data.objects.new(f"Platform{name}", me)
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
    acc.add(mat, [p0 + r for r in ring] + [p1 + r for r in ring],
            [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7), (0, 3, 2, 1), (4, 5, 6, 7)], **kw)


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
    fold = (k, amp, z_top)：z_top 以下加 k 道縱褶，越往下越深（衣擺的垂墜）。"""
    pts = []
    for r, z in profile:
        for i in range(n):
            a = 2 * math.pi * i / n
            rr = r
            if fold and z < fold[2]:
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
    faces = [(i * m + j, i * m + (j + 1) % m, ((i + 1) % n) * m + (j + 1) % m, ((i + 1) % n) * m + j)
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


def pilasters(acc, x0, x1, y0, y1, z0, z1, skip, every=4.0):
    """夯土牆面的木壁柱：沿收分斜面、半埋入牆。skip(邊, 座標) 為真時略過（台階、觀台處）。"""
    zw = z1 - BAND
    out = BATTER * (zw - z0 - PLINTH[1])  # 台基頂高度處牆面相對牆頂的外凸
    for key, n, (a0, a1) in (("S", (0, -1), (x0, x1)), ("N", (0, 1), (x0, x1)),
                             ("W", (-1, 0), (y0, y1)), ("E", (1, 0), (y0, y1))):
        k = max(1, round((a1 - a0) / every))
        for i in range(1, k):
            a = a0 + (a1 - a0) * i / k
            if skip(key, a):
                continue
            if n[1]:
                yt = y1 if n[1] > 0 else y0
                top = Vector((a, yt + n[1] * 0.06, zw))
                bot = Vector((a, yt + n[1] * (out + 0.06), z0 + PLINTH[1]))
            else:
                xt = x1 if n[0] > 0 else x0
                top = Vector((xt + n[0] * 0.06, a, zw))
                bot = Vector((xt + n[0] * (out + 0.06), a, z0 + PLINTH[1]))
            beam(acc, "Wood", bot, top, 0.32, 0.22, up=(n[0], n[1], 0), grain=True)


def tier(acc, x, y0, y1, z0, z1):
    """一層夯土台：收分夯土牆＋包磚台基＋台緣磚砌壓沿（其頂面即鋪地的台面）。
    夯土牆只到壓沿下緣，台面只有一層，不會有上下兩個近乎共面的面在遠處閃爍。"""
    zw = z1 - BAND
    out = BATTER * (zw - z0)
    rect_frustum(acc, "Earth", None, -x, x, y0, y1, z0, zw, out)
    # 台基包磚：牆腳一圈，底部外凸 PLINTH[0]
    po, ph = PLINTH
    top_out = BATTER * (zw - z0 - ph) + 0.05
    rect_frustum(acc, "Brick", "Brick", -x - top_out, x + top_out, y0 - top_out, y1 + top_out, z0, z0 + ph,
                 po + out - top_out)
    # 台緣壓沿：外凸 5 cm 的磚帶，頂面鋪石即台面
    rect_frustum(acc, "Brick", "Paving", -x - 0.05, x + 0.05, y0 - 0.05, y1 + 0.05, zw, z1, 0.0)


def step(acc, y, z0, z1, depth=TREAD):
    """一階：踏面鋪石、踢面與側面用磚，遠看也分得出一階一階。"""
    hw = STAIR_W / 2
    ring = [(-hw, y), (hw, y), (hw, y + depth), (-hw, y + depth)]
    pts = [(a, b, z0) for a, b in ring] + [(a, b, z1) for a, b in ring]
    acc.add("Brick", pts, QUAD_FACES[2:])
    acc.add("Paving", pts[4:], [(0, 1, 2, 3)])


def stair_flight(acc, y_start, z_base, height, landing_at=None):
    """南面中央階梯一段：自 y_start 向北升 height。landing_at = 中途平台高度（相對 z_base）。
    每階一個方塊（只到自己的踏面寬，側面不重疊、沒有 z-fighting），兩側磚砌垂帶與木欄杆。回傳終點 y。"""
    parts = [height] if landing_at is None else [landing_at, height - landing_at]
    y, z = y_start, z_base
    hw = STAIR_W / 2
    rail_pts = []
    for k, h in enumerate(parts):
        n = _steps(h)
        rise = h / n
        y_a, z_a = y, z
        for i in range(n):
            step(acc, y, z_base, z + rise)
            y += TREAD
            z += rise
        rail_pts.append(((y_a, z_a), (y, z)))
        if k < len(parts) - 1:  # 中途平台
            step(acc, y, z_base, z, LANDING)
            rail_pts.append(((y, z), (y + LANDING, z)))
            y += LANDING
    for s in (-1, 1):  # 垂帶：頂面高出踏步 0.3 m，順著階梯斜上
        xc = s * (hw + CHEEK / 2)
        for (ya, za), (yb, zb) in rail_pts:
            hexa(acc, "Brick",
                 [(xc - CHEEK / 2, ya, z_base), (xc + CHEEK / 2, ya, z_base),
                  (xc + CHEEK / 2, yb, z_base), (xc - CHEEK / 2, yb, z_base)],
                 [(xc - CHEEK / 2, ya, za + 0.3), (xc + CHEEK / 2, ya, za + 0.3),
                  (xc + CHEEK / 2, yb, zb + 0.3), (xc - CHEEK / 2, yb, zb + 0.3)])
            railing(acc, (xc, ya, za + 0.3), (xc, yb, zb + 0.3))
    return y


def build_terraces(acc):
    for k, (x, y0, y1, z1) in enumerate(TIERS):
        tier(acc, x, y0, y1, TIERS[k - 1][3] if k else 0.0, z1)
    bx, by0, by1 = BALCONY
    tier(acc, bx, by0, by1, 0.0, TOP)  # 觀台：自地面起的獨立墩台，穿過下兩層台的北緣

    # 南面中央大階梯：三段，第一段有中途平台；各段終點在上一層頂面南緣
    stair_flight(acc, F1_START, 0.0, TIERS[0][3], landing_at=TIERS[0][3] / 2)
    for (_, _, _, za), (_, yb, _, zb) in zip(TIERS[:-1], TIERS[1:]):
        stair_flight(acc, yb - _flight_run(zb - za), za, zb - za)

    # 台緣欄杆：南面讓出階梯，北面讓出觀台（各層高度上觀台的半寬含收分）
    sgap = (-STAIR_W / 2 - CHEEK, STAIR_W / 2 + CHEEK)
    for x, y0, y1, z1 in TIERS:
        half = bx + BATTER * (TOP - z1) + 0.2 if z1 < TOP else bx
        rail_edges(acc, -x, x, y0, y1, z1, {"S": [sgap], "N": [(-half, half)]})
    rail_edges(acc, -bx, bx, by0, by1, TOP, {"S": [(-bx, bx)]})

    # 木壁柱：略過階梯與觀台
    prev_z = 0.0
    for x, y0, y1, z1 in TIERS:
        def skip(key, a, z1=z1):
            if key == "S":
                return abs(a) < STAIR_W / 2 + CHEEK + 0.6
            if key == "N" and z1 < TOP:
                return abs(a) < bx + BATTER * TOP + 0.6
            return key == "N" and abs(a) < bx + 0.6
        pilasters(acc, -x, x, y0, y1, prev_z, z1, skip)
        prev_z = z1
    pilasters(acc, -bx, bx, by0, by1, 0.0, TOP,
              lambda key, a: key == "S" or (key in "WE" and a < TIERS[0][2] + 0.6))


# ---------------------------------------------------------------- 主殿（重檐廡殿頂）
def roof_z(z0, z1, t):
    """屋面高度：舉折讓近簷處較平、近脊處較陡（秦代屋面平緩，不做明清式起翹）。"""
    return z0 + (z1 - z0) * t * (0.6 + 0.4 * t)


def hip_roof(acc, cy, outer, inner, z0, z1, K=6, row=0.38, tile_r=0.085):
    """廡殿屋面：簷口矩形 outer = (ex0, ey0) 在 z0，往上收到 inner = (ex1, ey1) 在 z1；ey1 = 0 時收成正脊。
    外加筒瓦列（半圓斷面沿屋面爬升，簷口端封面即瓦當）、垂脊、簷口連檐與椽頭。"""
    (ex0, ey0), (ex1, ey1) = outer, inner

    def ring(t):
        ex, ey, z = ex0 + (ex1 - ex0) * t, ey0 + (ey1 - ey0) * t, roof_z(z0, z1, t)
        return [(ex, cy + ey, z), (-ex, cy + ey, z), (-ex, cy - ey, z), (ex, cy - ey, z)]

    pts = [p for k in range(K + 1) for p in ring(k / K)]
    faces = []
    for k in range(K):
        a, b = 4 * k, 4 * (k + 1)
        for i in range(4):
            j = (i + 1) % 4
            if ey1 == 0 and k == K - 1 and i in (1, 3):  # 收到正脊：兩側坡面成三角形
                faces.append((a + i, a + j, b + i))
            else:
                faces.append((a + i, a + j, b + j, b + i))
    acc.add("Roof", pts, faces)

    # 簷口連檐：沿外緣向下 0.3 m 的立板；下方一圈椽頭（黑漆）
    e = ring(0.0)
    for i in range(4):
        p, q = Vector(e[i]), Vector(e[(i + 1) % 4])
        beam(acc, "Black", p - Vector((0, 0, 0.18)), q - Vector((0, 0, 0.18)), 0.12, 0.3)
    for side in (1, -1):  # 前後坡的椽：從簷口往內 2.4 m，避開轉角
        for x in frange(-ex0 + 2.0, ex0 - 2.0, 0.42):
            p = Vector((x, cy + side * (ey0 - 0.05), z0 - 0.32))
            q = Vector((x, cy + side * (ey0 - 2.4), roof_z(z0, z1, 2.35 / (ey0 - ey1)) - 0.3))
            cyl(acc, "Black", p, q, 0.07, 0.07, n=6)
        for y in frange(-ey0 + 2.0, ey0 - 2.0, 0.42):
            p = Vector((side * (ex0 - 0.05), cy + y, z0 - 0.32))
            q = Vector((side * (ex0 - 2.4), cy + y, roof_z(z0, z1, 2.35 / (ex0 - ex1)) - 0.3))
            cyl(acc, "Black", p, q, 0.07, 0.07, n=6)

    # 筒瓦列：前後坡沿 x、兩山坡沿 y 每 row 一列
    def tile_row(path, lateral):
        sec = [math.pi * i / 4 for i in range(5)]
        ring_pts = []
        for k, p in enumerate(path):
            tang = (path[min(k + 1, len(path) - 1)] - path[max(k - 1, 0)]).normalized()
            nrm = lateral.cross(tang).normalized()
            if nrm.z < 0:
                nrm = -nrm
            for a in sec:
                ring_pts.append(p + (lateral * math.cos(a) + nrm * math.sin(a)) * tile_r)
        m = len(sec)
        faces = [(k * m + i, k * m + i + 1, (k + 1) * m + i + 1, (k + 1) * m + i)
                 for k in range(len(path) - 1) for i in range(m - 1)]
        faces.append(tuple(range(m)))  # 瓦當
        acc.add("Roof", ring_pts, faces)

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

    # 垂脊：四個轉角沿斜脊到上緣；正脊
    top = ring(1.0)
    for i in range(4):
        corner, end = Vector(e[i]), Vector(top[i])
        beam(acc, "Roof", corner + Vector((0, 0, 0.12)), end + Vector((0, 0, 0.12)), 0.34, 0.34)
    if ey1 == 0:
        beam(acc, "Roof", Vector((-ex1 - 0.3, cy, z1 + 0.25)), Vector((ex1 + 0.3, cy, z1 + 0.25)), 0.5, 0.75)
        for s in (1, -1):  # 脊端略高起的收頭
            box(acc, "Roof", (s * (ex1 + 0.35), cy, z1 + 0.55), (0.5, 0.55, 0.9))


def frange(a, b, step):
    n = int(math.floor((b - a) / step + 1e-6))
    return [a + i * step for i in range(n + 1)]


def bracket(acc, x, y, z, nx, ny):
    """簡化斗栱：櫨斗、沿牆的泥道栱與三散斗、向外挑出的華栱與交互斗。(nx, ny) 為朝外方向。"""
    along = (abs(ny), abs(nx))  # 沿牆方向
    box(acc, "Black", (x, y, z + 0.15), (0.62, 0.62, 0.3))
    arm = (1.7 * along[0] + 0.24 * along[1], 1.7 * along[1] + 0.24 * along[0], 0.26)
    box(acc, "Black", (x, y, z + 0.43), arm)
    for s in (-0.7, 0.0, 0.7):
        box(acc, "Red", (x + s * along[0], y + s * along[1], z + 0.66), (0.32, 0.32, 0.2))
    beam(acc, "Black", (x - nx * 0.3, y - ny * 0.3, z + 0.43), (x + nx * 1.25, y + ny * 1.25, z + 0.43), 0.24, 0.26)
    box(acc, "Red", (x + nx * 1.1, y + ny * 1.1, z + 0.66), (0.32, 0.32, 0.2))


def build_hall(acc):
    z0 = TOP
    zb = z0 + HALL_BASE
    # 殿基：包磚、鋪地；南面正中兩級踏步接第三段階梯
    y_south = HALL_Y[0] - 0.6
    rect_frustum(acc, "Brick", "Paving", -20.5, 20.5, y_south, 8.2, z0, zb, 0.0)
    for i in (1, 2):  # 每級 0.2 m，可走上殿基
        box(acc, "Paving", (0, y_south - 0.2 * (3 - i), z0 + 0.1 * i), (6.0, 0.4 * (3 - i), 0.2 * i))
    y_mid = HALL_Y[1]
    cols = [(x, y) for x in HALL_X for y in HALL_Y if y != y_mid or abs(x) == HALL_X[-1]]
    inner = [(x, y_mid) for x in HALL_X if abs(x) < HALL_X[-1]]
    z_top = zb + COL_H
    z_up = z_top + 3.0  # 內柱撐到上檐
    for x, y in cols + inner:
        lathe(acc, "Paving", [(0.58, zb), (0.58, zb + 0.12), (0.5, zb + 0.28), (0.4, zb + 0.34)], n=12, c=(x, y))
        cyl(acc, "Red", (x, y, zb + 0.3), (x, y, z_top if (x, y) in cols else z_up), COL_R, COL_R * 0.92,
            n=14, grain=True)
    # 額枋（黑漆）與斗栱
    xa, xb = HALL_X[0], HALL_X[-1]
    ya, yb = HALL_Y[0], HALL_Y[-1]
    for y in (ya, yb):
        beam(acc, "Black", (xa - 0.3, y, z_top - 0.35), (xb + 0.3, y, z_top - 0.35), 0.42, 0.62)
    for x in (xa, xb):
        beam(acc, "Black", (x, ya - 0.3, z_top - 0.35), (x, yb + 0.3, z_top - 0.35), 0.42, 0.62)
    for x, y in cols:
        nx = (1 if x == xb else -1) if abs(x) == xb else 0
        ny = (1 if y == yb else -1) if y in (ya, yb) else 0
        if nx and ny:  # 轉角：兩個方向都挑出
            bracket(acc, x, y, z_top, nx, 0)
            bracket(acc, x, y, z_top, 0, ny)
        else:
            bracket(acc, x, y, z_top, nx, ny)
    # 撩檐枋：華栱端點連成一圈，承下檐
    zp = z_top + 0.86
    for y, s in ((ya, -1), (yb, 1)):
        beam(acc, "Black", (xa - 1.45, y + s * 1.15, zp), (xb + 1.45, y + s * 1.15, zp), 0.24, 0.3)
    for x, s in ((xa, -1), (xb, 1)):
        beam(acc, "Black", (x + s * 1.15, ya - 1.45, zp), (x + s * 1.15, yb + 1.45, zp), 0.24, 0.3)
    # 牆：南、東、西三面夯土牆（南牆正中開門），北面朝觀台敞開
    wz = (zb + z_top - 0.66) / 2
    wh = z_top - 0.66 - zb
    for x0, x1 in ((xa, -2.0), (2.0, xb)):
        box(acc, "Earth", ((x0 + x1) / 2, ya, wz), (x1 - x0, 0.6, wh))
    for x in (xa, xb):
        box(acc, "Earth", (x, (ya + yb) / 2, wz), (0.6, yb - ya, wh))
    # 下檐（腰檐）：自簷柱外 2.8 m 收到上層屋身
    cl_x, cl_y = 13.0, 2.6
    hip_roof(acc, y_mid, (xb + 2.8, (yb - ya) / 2 + 2.8), (cl_x, cl_y), z_top + 0.55, z_top + 2.9)
    # 上層屋身：黑漆枋木與夯土牆，上承上檐
    z_cl0, z_cl1 = z_top + 2.6, z_up + 0.2
    for y in (y_mid - cl_y, y_mid + cl_y):
        box(acc, "Earth", (0, y, (z_cl0 + z_cl1) / 2), (2 * cl_x, 0.4, z_cl1 - z_cl0))
        beam(acc, "Black", (-cl_x - 0.2, y, z_cl1 - 0.25), (cl_x + 0.2, y, z_cl1 - 0.25), 0.5, 0.5)
    for x in (-cl_x, cl_x):
        box(acc, "Earth", (x, y_mid, (z_cl0 + z_cl1) / 2), (0.4, 2 * cl_y, z_cl1 - z_cl0))
        beam(acc, "Black", (x, y_mid - cl_y - 0.2, z_cl1 - 0.25), (x, y_mid + cl_y + 0.2, z_cl1 - 0.25), 0.5, 0.5)
    for x in frange(-cl_x, cl_x, 2.6):
        for y in (y_mid - cl_y, y_mid + cl_y):
            box(acc, "Black", (x, y, z_cl1 + 0.15), (0.5, 0.6, 0.3))
    # 上檐：廡殿頂，正脊沿東西
    ey = cl_y + 2.5
    hip_roof(acc, y_mid, (cl_x + 2.5, ey), (cl_x + 2.5 - ey, 0.0), z_cl1 + 0.35, z_cl1 + 0.35 + 0.62 * ey)


# ---------------------------------------------------------------- 青銅器與天文儀器
def patina(p):
    """青銅的銅綠：低處與凹處較多（以平滑的位置函數近似，靜態即可）。"""
    x, y, z = p
    n = 0.5 + 0.5 * math.sin(3.1 * x + 1.7) * math.sin(2.7 * y - 0.6) * math.cos(4.3 * z + 0.9)
    w = max(0.0, min(1.0, 1.3 * n - 0.25 + 0.35 * max(0.0, 1.0 - z)))
    return tuple(a + (b - a) * w for a, b in zip(BRONZE, VERDIGRIS))


def bronze_add(acc, fn, *args, **kw):
    """以 fn 建立青銅形體，再依頂點位置塗上銅綠（同一物件內顏色不同）。"""
    bm, _, col = acc._bm("Bronze")
    n0 = len(bm.verts)
    fn(acc, "Bronze", *args, **kw)
    bm.verts.ensure_lookup_table()
    for v in bm.verts[n0:]:
        v[col] = (*patina(acc.M.inverted() @ v.co), 1.0)


def ding(acc, x, y, z, s=1.0):
    """青銅大鼎（原著：台頂四角）：三足、圓腹、立耳、蓋。s = 縮放（s=1 高約 2.6 m）。"""
    with acc.at(Matrix.Translation((x, y, z)) @ Matrix.Scale(s, 4)):
        for k in range(3):
            a = 2 * math.pi * k / 3 + math.pi / 2
            c = (0.62 * math.cos(a), 0.62 * math.sin(a))
            bronze_add(acc, lathe, [(0.2, 0.0), (0.15, 0.12), (0.12, 0.55), (0.17, 0.95)], n=10, c=c)
        bronze_add(acc, lathe, [(0.35, 0.72), (0.85, 0.85), (1.08, 1.2), (1.05, 1.62), (0.98, 1.72),
                                (1.06, 1.78), (1.04, 1.84)], n=28)
        bronze_add(acc, lathe, [(1.0, 1.84), (0.85, 2.02), (0.45, 2.16), (0.0, 2.2)], n=28)
        for sx in (1, -1):  # 立耳：口沿兩側的 ㄇ 形把手
            for dy in (-0.3, 0.3):
                bronze_add(acc, box, (sx * 1.0, dy, 2.05), (0.12, 0.1, 0.5))
            bronze_add(acc, box, (sx * 1.0, 0.0, 2.3), (0.12, 0.7, 0.1))
        for k in range(3):  # 蓋上三環鈕
            a = 2 * math.pi * k / 3
            bronze_add(acc, box, (0.55 * math.cos(a), 0.55 * math.sin(a), 2.12), (0.14, 0.14, 0.14))


def armillary(acc, x, y, z):
    """渾儀：十字底座與四柱承地平環，子午環（南北鉛直）、赤道環（依咸陽緯度 34.3° 傾斜）、窺管。"""
    lat = math.radians(34.3)
    with acc.at(Matrix.Translation((x, y, z))):
        for a in (0, math.pi / 2):
            d = Vector((math.cos(a), math.sin(a), 0)) * 1.3
            bronze_add(acc, beam, -d + Vector((0, 0, 0.1)), d + Vector((0, 0, 0.1)), 0.18, 0.2)
        for a in (math.pi / 4, 3 * math.pi / 4, 5 * math.pi / 4, 7 * math.pi / 4):
            p = Vector((math.cos(a), math.sin(a), 0)) * 1.0
            bronze_add(acc, cyl, p + Vector((0, 0, 0.2)), p + Vector((0, 0, 1.25)), 0.07, 0.06, n=8)
        c = Matrix.Translation((0, 0, 1.3))
        with acc.at(c):
            bronze_add(acc, torus, 1.05, 0.05)  # 地平環
        with acc.at(c @ Matrix.Rotation(math.pi / 2, 4, "Y")):
            bronze_add(acc, torus, 1.0, 0.045)  # 子午環（南北向的鉛直面）
        with acc.at(c @ Matrix.Rotation(math.pi / 2 - lat, 4, "X")):
            bronze_add(acc, torus, 0.92, 0.04)  # 赤道環
        with acc.at(c @ Matrix.Rotation(-lat, 4, "X")):
            bronze_add(acc, torus, 0.8, 0.035)  # 四遊環
            bronze_add(acc, cyl, (0, -0.8, 0), (0, 0.8, 0), 0.03, 0.03, n=6)  # 窺管
        bronze_add(acc, cyl, (0, 0, 0.2), (0, 0, 1.3), 0.06, 0.05, n=8)


def gnomon(acc, x, y, z, length=6.0):
    """圭表：南端立表（八尺），向北平放石圭，圭面嵌銅刻度。"""
    box(acc, "Paving", (x, y + length / 2, z + 0.25), (0.6, length, 0.5))
    for k in range(1, int(length / 0.5)):
        bronze_add(acc, box, (x, y + 0.5 * k, z + 0.505), (0.5, 0.03, 0.01))
    bronze_add(acc, box, (x, y - 0.15, z + 0.5 + 0.95), (0.16, 0.16, 1.9))
    bronze_add(acc, box, (x, y - 0.15, z + 0.25), (0.5, 0.5, 0.5))


# ---------------------------------------------------------------- 人物（風格化，比例約 1.75 m）
# 人物的局部座標：腳底在原點、面向 +Y、右手在 +X。頂點顏色是線性值（glTF COLOR_0 與 three.js 都當線性讀）
DARK = (0.008, 0.006, 0.006)  # 眼睛
LIP = (0.20, 0.06, 0.045)
FIG_TRI_MAX, FIG_TRI_TOTAL = 40000, 300000  # 三角形預算：每個主要人物、全部人物（不含傳令兵）


def sweep(acc, mat, path, rw, rh, drop=None, n=12, cap=True, cap_color=None, color=WHITE):
    """沿 path 掃出管狀體：斷面為水平半寬 rw、垂直半高 rh 的橢圓，中心再往下垂 drop（寬袖的袂）。"""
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
    faces = [(k * n + i, k * n + (i + 1) % n, (k + 1) * n + (i + 1) % n, (k + 1) * n + i)
             for k in range(m - 1) for i in range(n)]
    acc.add(mat, pts, faces, smooth=True, color=color)
    if cap:
        acc.add(mat, pts[-n:], [tuple(range(n))], smooth=True, color=cap_color or color)


def bend(a, b, c, k=10):
    """經過肩 a、肘 b、腕 c 的平滑曲線（二次 Bézier，控制點取在使 t = 0.5 時正好通過肘）。"""
    a, b, c = Vector(a), Vector(b), Vector(c)
    ctrl = 2 * b - (a + c) / 2
    return [(1 - t) ** 2 * a + 2 * t * (1 - t) * ctrl + t * t * c for t in (i / (k - 1) for i in range(k))]


def hand(acc, wrist, fwd, dorsal, thumb, color=None):
    """手：手掌、微彎的四指與拇指。fwd = 指尖方向、dorsal = 手背朝向；右手 thumb = -1、左手 +1。"""
    y = Vector(fwd).normalized()
    z = Vector(dorsal)
    z = (z - y * z.dot(y)).normalized()
    x = y.cross(z) * thumb
    w = Vector(wrist)
    M = Matrix(((x.x, y.x, z.x, w.x), (x.y, y.y, z.y, w.y), (x.z, y.z, z.z, w.z), (0, 0, 0, 1)))
    c = color or SKIN
    with acc.at(M):
        ellipsoid(acc, "Figures", (0, 0.045, 0), (0.036, 0.05, 0.015), u=12, v=7, color=c)
        for xi, L in ((-0.024, 0.062), (-0.008, 0.075), (0.008, 0.08), (0.024, 0.07)):  # 小指 → 食指
            p0 = Vector((xi, 0.082, 0.0))
            p1 = p0 + Vector((0, L * 0.55, -0.012))
            p2 = p1 + Vector((0, L * 0.38, -0.028))
            cyl(acc, "Figures", p0, p1, 0.0085, 0.008, n=6, caps=False, color=c)
            cyl(acc, "Figures", p1, p2, 0.008, 0.0065, n=6, color=c)
        p0, p1, p2 = Vector((0.026, 0.018, -0.006)), Vector((0.05, 0.05, -0.016)), Vector((0.058, 0.078, -0.026))
        cyl(acc, "Figures", p0, p1, 0.012, 0.01, n=6, caps=False, color=c)
        cyl(acc, "Figures", p1, p2, 0.01, 0.008, n=6, color=c)


def arm(acc, shoulder, elbow, wrist, r, color, fwd, dorsal, cuff=None, wide=0.0, hand_color=None):
    """手臂：肩→肘→腕的平滑曲線掃出袖管。wide > 0 為寬袖：前臂段袖口張開、袂往下垂，袖口內側取袖緣色的暗部；cuff 為袖緣色。
    手接在腕上（略縮進袖口）。右手在 +X：依肩的 x 正負決定拇指側。"""
    path = bend(shoulder, elbow, wrist)
    m = len(path)
    g = [max(0.0, (k / (m - 1) - 0.45) / 0.55) ** 1.4 for k in range(m)]
    rw = [r + wide * 0.35 * a for a in g]
    rh = [r + wide * 0.85 * a for a in g]
    drop = [wide * 0.6 * a for a in g]
    lining = tuple(0.35 * v for v in (cuff or color))  # 寬袖口內側：袖緣色的暗部
    sweep(acc, "Figures", path, rw, rh, drop, n=16, cap_color=lining if wide else color, color=color)
    if cuff:
        d = (path[-1] - path[-2]).normalized()
        band = [path[-1] - d * 0.05, path[-1] + d * 0.004]
        sweep(acc, "Figures", band, [rw[-1] + 0.006] * 2, [rh[-1] + 0.006] * 2, [drop[-1]] * 2, n=16, cap=False,
              color=cuff)
    side = 1 if shoulder[0] > 0 else -1
    w = Vector(wrist) - Vector(fwd).normalized() * (0.03 if wide else 0.0)
    hand(acc, w, fwd, dorsal, -side, hand_color)


def head(acc, z, hair=HAIR, bun="top", mustache=False, beard=0.0, skin=None):
    """頭：顱、下顎、眉弓、眉毛、深色眼睛、鼻、嘴、耳、頸；髮帽與髮髻（top 頭頂、side 秦俑式右側髻）；
    mustache 八字鬍、beard = 長鬚長度（公尺）。z 為頭心高度。"""
    s = skin or SKIN
    F = "Figures"
    cyl(acc, F, (0, -0.005, z - 0.21), (0, 0.0, z - 0.07), 0.05, 0.047, n=12, color=s)
    ellipsoid(acc, F, (0, 0, z), (0.086, 0.098, 0.112), u=24, v=14, color=s)
    ellipsoid(acc, F, (0, 0.018, z - 0.055), (0.066, 0.078, 0.06), u=20, v=10, color=s)
    ellipsoid(acc, F, (0, 0.078, z + 0.03), (0.066, 0.022, 0.016), u=14, v=6, color=s)  # 眉弓
    for sx in (1, -1):
        ellipsoid(acc, F, (sx * 0.031, 0.088, z + 0.008), (0.013, 0.007, 0.0075), u=10, v=6, color=DARK)
        beam(acc, F, (sx * 0.012, 0.099, z + 0.031), (sx * 0.05, 0.081, z + 0.035), 0.009, 0.004, up=(0, 1, 0),
             color=hair or HAIR)
        ellipsoid(acc, F, (sx * 0.085, -0.004, z - 0.005), (0.012, 0.022, 0.032), u=10, v=6, color=s)  # 耳
    cyl(acc, F, (0, 0.097, z + 0.015), (0, 0.112, z - 0.026), 0.008, 0.012, n=8, sx=1.4, color=s)  # 鼻樑
    ellipsoid(acc, F, (0, 0.107, z - 0.03), (0.016, 0.012, 0.011), u=10, v=6, color=s)  # 鼻頭
    beam(acc, F, (-0.019, 0.094, z - 0.064), (0.019, 0.094, z - 0.064), 0.005, 0.006, up=(0, 1, 0), color=LIP)
    if hair:
        ellipsoid(acc, F, (0, -0.012, z + 0.022), (0.091, 0.1, 0.108), u=24, v=14, color=hair)
        if bun == "top":
            ellipsoid(acc, F, (0, -0.01, z + 0.12), (0.042, 0.042, 0.036), u=12, v=7, color=hair)
            cyl(acc, F, (0, -0.01, z + 0.095), (0, -0.01, z + 0.11), 0.03, 0.03, n=12, color=CORD)  # 束髮帶
        elif bun == "side":  # 秦俑常見的右側髮髻
            ellipsoid(acc, F, (0.045, -0.025, z + 0.105), (0.036, 0.036, 0.032), u=12, v=7, color=hair)
            cyl(acc, F, (0.03, -0.02, z + 0.08), (0.04, -0.023, z + 0.096), 0.022, 0.022, n=10, color=CORD)
    if mustache:  # 八字鬍：自人中向兩側斜下
        for sx in (1, -1):
            path = [(sx * 0.004, 0.104, z - 0.046), (sx * 0.028, 0.1, z - 0.056), (sx * 0.046, 0.088, z - 0.078)]
            sweep(acc, F, path, [0.006, 0.006, 0.0015], [0.004, 0.004, 0.0015], n=8, color=hair or HAIR)
    if beard:  # 長鬚：下巴向下、略向前
        path = [(0, 0.083, z - 0.09), (0, 0.095, z - 0.09 - beard * 0.45), (0, 0.09, z - 0.09 - beard)]
        sweep(acc, F, path, [0.04, 0.026, 0.004], [0.02, 0.016, 0.003], n=12, color=hair or HAIR)


def shoes(acc, color, y=0.05, x=0.1, size=(0.05, 0.13, 0.042)):
    for s in (1, -1):
        ellipsoid(acc, "Figures", (s * x, y, size[2]), size, u=12, v=6, color=color)


def legs(acc, color, shoe, z_top=0.95):
    for s in (1, -1):
        lathe(acc, "Figures", [(0.055, 0.06), (0.06, 0.25), (0.07, 0.45), (0.08, 0.7), (0.085, z_top)], n=12,
              c=(s * 0.1, 0), color=color)
    shoes(acc, shoe)


def robe(acc, body, skirt, waist=1.0, shoulder=1.42, width=1.25, train=0.0, shoe=VERMILION):
    """長袍：下裳（腰到地，下擺外擴、有縱褶）與上衣（腰到肩）；train > 0 時後擺沿地面向後拖出 train 公尺。"""
    def warp(x, y, z):
        if train and y < 0 and z < 0.35:
            f = (0.35 - z) / 0.35
            back = (-y / 0.4) ** 1.5
            return (x * (1 + 0.3 * f * back), y - train * f * f * back, max(0.01, z - 0.02 * f))
        return (x, y, z)

    shoes(acc, shoe, y=0.24, x=0.09, size=(0.045, 0.09, 0.035))  # 鞋尖（舄）露出衣擺
    lathe(acc, "Figures", [(0.41, 0.015), (0.405, 0.05), (0.37, 0.2), (0.32, 0.45), (0.26, 0.72), (0.215, 0.92),
                           (0.19, waist + 0.06)], n=40, sy=0.86, warp=warp, fold=(9, 0.06, 0.8), color=skirt)
    lathe(acc, "Figures", [(0.19, waist - 0.05), (0.2, 1.1), (0.21, 1.25), (0.205, shoulder - 0.06),
                           (0.17, shoulder - 0.01), (0.12, shoulder + 0.03), (0.06, shoulder + 0.06)],
          n=32, sx=width, sy=0.74, color=body)


def collar(acc, color, z=1.42):
    """交領右衽：兩條斜帶在胸前交叉成 V。"""
    beam(acc, "Figures", (-0.1, 0.12, z + 0.02), (0.07, 0.155, z - 0.26), 0.05, 0.015, up=(0, 1, 0), color=color)
    beam(acc, "Figures", (0.1, 0.12, z + 0.02), (-0.02, 0.152, z - 0.2), 0.05, 0.015, up=(0, 1, 0), color=color)


def emperor(acc):
    """秦始皇：冕服（玄衣纁裳）、冕冠前後十二旒、拱手於胸前（寬袖下垂）、八字鬍與長鬚、左腰長劍（鞘尾與後擺拖地）。"""
    robe(acc, BLACK_ROBE, RED_SKIRT, train=0.85)
    collar(acc, VERMILION)
    cyl(acc, "Figures", (0, 0, 0.98), (0, 0, 1.07), 0.222, 0.217, n=32, sx=1.08, color=SILK)  # 大帶
    beam(acc, "Figures", (0.05, 0.2, 0.98), (0.06, 0.25, 0.45), 0.06, 0.012, up=(0, 1, 0), color=SILK)  # 紳
    beam(acc, "Figures", (0, 0.2, 0.96), (0, 0.27, 0.4), 0.3, 0.02, up=(0, 1, 0), color=VERMILION)  # 蔽膝
    for s in (1, -1):  # 拱手：兩手在胸前相疊，指尖朝內，拇指朝上
        arm(acc, (s * 0.23, 0, 1.38), (s * 0.29, 0.1, 1.13), (s * 0.1, 0.27, 1.09), 0.072, BLACK_ROBE,
            fwd=(-s, 0.35, 0.12), dorsal=(0, 1, 0.1), cuff=VERMILION, wide=0.13)
    head(acc, 1.6, bun=None, mustache=True, beard=0.2)
    # 冕：冠卷、綖板（前低後高）、笄、前後各十二旒、兩側充耳
    cyl(acc, "Figures", (0, -0.012, 1.66), (0, -0.012, 1.79), 0.083, 0.078, n=20, color=HAIR)
    with acc.at(Matrix.Translation((0, 0, 1.82)) @ Matrix.Rotation(math.radians(-4), 4, "X")):
        box(acc, "Figures", (0, 0, 0), (0.25, 0.5, 0.025), color=BLACK_ROBE)
        box(acc, "Figures", (0, 0, -0.016), (0.24, 0.48, 0.01), color=VERMILION)
        for yy in (0.245, -0.245):
            for i in range(12):
                x = -0.11 + 0.02 * i
                cyl(acc, "Figures", (x, yy, -0.01), (x, yy, -0.2), 0.003, 0.003, n=3, caps=False, color=SILK)
                for j in range(4):
                    ellipsoid(acc, "Figures", (x, yy, -0.05 - 0.045 * j), (0.008, 0.008, 0.008), u=6, v=4,
                              color=JADE if j % 2 == 0 else VERMILION)
    cyl(acc, "Figures", (-0.16, -0.012, 1.74), (0.16, -0.012, 1.74), 0.008, 0.008, n=8, color=GOLD)
    for s in (1, -1):
        cyl(acc, "Figures", (s * 0.12, 0.0, 1.8), (s * 0.12, 0.0, 1.62), 0.003, 0.003, n=3, caps=False, color=SILK)
        ellipsoid(acc, "Figures", (s * 0.12, 0.0, 1.6), (0.016, 0.016, 0.022), u=8, v=5, color=JADE)
    # 長劍：佩於左腰，劍首向前上，劍鞘斜向後下，鞘尾拖在地上
    guard = Vector((-0.25, 0.1, 0.98))
    tip = Vector((-0.33, -0.78, 0.03))
    d = (tip - guard).normalized()
    beam(acc, "Figures", guard, tip, 0.075, 0.03, up=(1, 0, 0), color=LACQUER)  # 漆鞘
    bronze_add(acc, beam, tip - d * 0.1, tip, 0.085, 0.04, up=(1, 0, 0))  # 鞘尾銅飾
    bronze_add(acc, box, tuple(guard - d * 0.01), (0.1, 0.04, 0.04))  # 劍格
    hilt = guard - d * 0.26
    cyl(acc, "Figures", guard - d * 0.02, hilt, 0.016, 0.016, n=8, color=CORD)
    bronze_add(acc, cyl, hilt, hilt - d * 0.015, 0.035, 0.035, n=12)  # 劍首


def armored(acc, tunic):
    """甲士的身體：綁腿、戰袍下擺（外擴、有褶）、漆甲與綴繩、披膊、右側髮髻與八字鬍。"""
    legs(acc, (0.16, 0.14, 0.12), (0.1, 0.08, 0.07), z_top=0.62)
    lathe(acc, "Figures", [(0.3, 0.44), (0.28, 0.55), (0.25, 0.75), (0.21, 1.0)], n=32, sy=0.85,
          fold=(8, 0.05, 0.75), color=tunic)  # 戰袍下擺
    lathe(acc, "Figures", [(0.26, 0.78), (0.255, 0.95), (0.21, 1.02), (0.215, 1.25), (0.235, 1.38), (0.17, 1.44),
                           (0.08, 1.47)], n=32, sx=1.15, sy=0.8, color=LACQUER)  # 甲衣
    for z in (0.86, 0.98, 1.12, 1.26):  # 甲片綴繩
        cyl(acc, "Figures", (0, 0, z), (0, 0, z + 0.014), 0.24, 0.24, n=32, sx=1.12 * (1 if z > 1 else 1.04),
            caps=False, color=CORD)
    for s in (1, -1):
        ellipsoid(acc, "Figures", (s * 0.25, 0, 1.36), (0.1, 0.1, 0.08), u=14, v=8, color=LACQUER)  # 披膊
    head(acc, 1.6, bun="side", mustache=True)


def guard_soldier(acc, tunic):
    """持戟衛士：右手握戟（青銅戟頭：刺＋戈），左手垂於體側。"""
    armored(acc, tunic)
    arm(acc, (0.25, 0, 1.36), (0.33, 0.02, 1.12), (0.3, 0.06, 1.0), 0.058, tunic, fwd=(0, 1, 0), dorsal=(1, 0, 0))
    arm(acc, (-0.25, 0, 1.36), (-0.3, -0.01, 1.1), (-0.29, 0.03, 0.88), 0.058, tunic, fwd=(0, 0.1, -1),
        dorsal=(-1, 0, 0))
    base, top = Vector((0.3, 0.13, 0.02)), Vector((0.3, 0.13, 3.0))
    cyl(acc, "Figures", base, top, 0.018, 0.016, n=8, color=(0.18, 0.11, 0.06))
    bronze_add(acc, cyl, top, top + Vector((0, 0, 0.3)), 0.03, 0.002, n=8)  # 刺
    bronze_add(acc, beam, top - Vector((0, 0, 0.12)), top + Vector((0, 0.32, -0.08)), 0.012, 0.05)  # 戈
    bronze_add(acc, box, tuple(top - Vector((0, 0, 0.2))), (0.05, 0.05, 0.12))


def official(acc, color, beard):
    """文官：深衣、進賢冠（冠梁前傾），雙手執笏於胸前，八字鬍與長鬚。"""
    robe(acc, color, color, shoe=HAIR)
    collar(acc, SILK)
    cyl(acc, "Figures", (0, 0, 1.0), (0, 0, 1.06), 0.212, 0.207, n=32, sx=1.08, color=HAIR)
    for s in (1, -1):
        arm(acc, (s * 0.23, 0, 1.38), (s * 0.27, 0.1, 1.13), (s * 0.06, 0.25, 1.13), 0.066, color,
            fwd=(-s * 0.5, 0.45, 0.75), dorsal=(s, 0.6, -0.2), cuff=SILK, wide=0.1)
    beam(acc, "Figures", (0, 0.31, 1.08), (0, 0.33, 1.44), 0.07, 0.012, up=(0, 1, 0), color=(0.78, 0.74, 0.6))  # 笏
    head(acc, 1.58, bun="top", mustache=True, beard=beard)
    cyl(acc, "Figures", (0, -0.012, 1.67), (0, -0.016, 1.73), 0.075, 0.07, n=16, color=HAIR)  # 冠卷
    beam(acc, "Figures", (0, -0.07, 1.71), (0, 0.08, 1.85), 0.11, 0.02, up=(0, 1, 0), color=HAIR)  # 冠梁


def canopy_bearer(acc, robe_c, top_world_local):
    """華蓋侍從：雙手斜握長柄，傘蓋撐在皇帝頭頂（top_world_local = 傘頂在本人座標系的位置）。"""
    legs(acc, (0.16, 0.14, 0.12), HAIR, z_top=0.62)
    lathe(acc, "Figures", [(0.3, 0.4), (0.27, 0.55), (0.24, 0.75), (0.2, 1.0)], n=32, sy=0.85, fold=(8, 0.05, 0.75),
          color=robe_c)
    lathe(acc, "Figures", [(0.2, 0.95), (0.21, 1.25), (0.2, 1.38), (0.14, 1.44), (0.06, 1.48)], n=32, sx=1.2,
          sy=0.76, color=robe_c)
    cyl(acc, "Figures", (0, 0, 0.98), (0, 0, 1.04), 0.212, 0.207, n=32, color=HAIR)
    top = Vector(top_world_local)
    low = Vector((0.12, 0.25, 0.55))
    d = (top - low).normalized()
    cyl(acc, "Figures", low, top, 0.022, 0.02, n=8, color=(0.25, 0.04, 0.02))
    h1, h2 = low + d * 0.55, low + d * 0.95
    arm(acc, (0.23, 0, 1.38), (0.32, 0.08, 1.12), tuple(h1 - Vector((0, 0.07, 0))), 0.06, robe_c,
        fwd=(0, 1, 0), dorsal=(1, 0, 0))
    arm(acc, (-0.23, 0, 1.38), (-0.14, 0.12, 1.28), tuple(h2 - Vector((0, 0.07, 0))), 0.06, robe_c,
        fwd=(0, 1, 0), dorsal=(-1, 0, 0))
    head(acc, 1.58, bun="top")
    # 華蓋：黑頂、朱緣垂幔
    c = (top.x, top.y)
    lathe(acc, "Banner", [(1.3, top.z - 0.32), (0.9, top.z - 0.18), (0.25, top.z - 0.03), (0.0, top.z)],
          n=32, c=c, cap_bottom=False, color=(0.03, 0.025, 0.025))
    lathe(acc, "Banner", [(1.3, top.z - 0.62), (1.31, top.z - 0.32)], n=32, c=c, cap_top=False, cap_bottom=False,
          color=VERMILION)
    lathe(acc, "Banner", [(0.06, top.z), (0.04, top.z + 0.15), (0.0, top.z + 0.2)], n=10, c=c, color=GOLD)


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
    cyl(acc, "Figures", base, top, 0.018, 0.015, n=8, color=(0.18, 0.11, 0.06))
    cloth(acc, "Banner", top - Vector((0, 0, 0.05)), (0.0, 1.25, 0.0), (0, 0, -0.85), 8, 4, 0.12,
          color=(0.55, 0.07, 0.03))


def newton(acc):
    """牛頓（原著：也在台上）：及膝外套（justaucorps）、背心、馬褲、白長襪、及肩長捲假髮、白領巾；不留鬍。"""
    coat = (0.09, 0.055, 0.035)
    for s in (1, -1):
        lathe(acc, "Figures", [(0.05, 0.06), (0.055, 0.25), (0.065, 0.5)], n=12, c=(s * 0.1, 0),
              color=(0.72, 0.7, 0.64))
        lathe(acc, "Figures", [(0.07, 0.46), (0.08, 0.62)], n=12, c=(s * 0.1, 0), color=coat)
    shoes(acc, HAIR)
    lathe(acc, "Figures", [(0.3, 0.5), (0.27, 0.62), (0.235, 0.78), (0.19, 0.98), (0.2, 1.22), (0.205, 1.36),
                           (0.15, 1.42), (0.06, 1.48)], n=32, sx=1.15, sy=0.8, fold=(7, 0.05, 0.8), color=coat)
    box(acc, "Figures", (0, 0.16, 1.05), (0.16, 0.03, 0.36), color=(0.25, 0.17, 0.08))  # 背心
    for k in range(5):  # 鈕扣
        ellipsoid(acc, "Figures", (0.1, 0.165, 0.9 + 0.08 * k), (0.011, 0.008, 0.011), u=8, v=4, color=GOLD)
    box(acc, "Figures", (0, 0.13, 1.4), (0.08, 0.04, 0.1), color=(0.85, 0.84, 0.8))  # 領巾
    arm(acc, (0.22, 0, 1.36), (0.29, 0.06, 1.1), (0.2, 0.2, 1.02), 0.06, coat, fwd=(-0.2, 1, 0.1),
        dorsal=(0, 0, 1), cuff=(0.75, 0.73, 0.68), wide=0.03)
    arm(acc, (-0.22, 0, 1.36), (-0.27, -0.01, 1.1), (-0.27, 0.03, 0.86), 0.06, coat, fwd=(0, 0.1, -1),
        dorsal=(-1, 0, 0), cuff=(0.75, 0.73, 0.68), wide=0.03)
    wig = (0.72, 0.7, 0.66)
    head(acc, 1.58, hair=wig, bun=None)
    for s in (1, -1):  # 及肩長捲：兩側各一串捲
        for k in range(4):
            ellipsoid(acc, "Figures", (s * 0.095, -0.03 + 0.005 * k, 1.55 - 0.055 * k), (0.045, 0.06, 0.04),
                      u=12, v=7, color=wig)
    for k in range(3):
        ellipsoid(acc, "Figures", (0, -0.085, 1.52 - 0.05 * k), (0.09, 0.05, 0.045), u=12, v=7, color=wig)


def von_neumann(acc):
    """馮·諾伊曼：1950 年代深灰西裝、白襯衫、深色領帶、往後梳的短髮；不留鬍。右手抬起比劃。"""
    suit = (0.11, 0.11, 0.12)
    for s in (1, -1):
        lathe(acc, "Figures", [(0.075, 0.06), (0.078, 0.4), (0.088, 0.75), (0.092, 0.92)], n=12, c=(s * 0.1, 0),
              color=suit)
    shoes(acc, HAIR)
    lathe(acc, "Figures", [(0.22, 0.72), (0.225, 0.9), (0.23, 1.15), (0.22, 1.36), (0.15, 1.42), (0.06, 1.47)],
          n=32, sx=1.15, sy=0.85, color=suit)
    beam(acc, "Figures", (0, 0.17, 1.42), (0, 0.205, 1.12), 0.1, 0.01, up=(0, 1, 0), color=(0.8, 0.8, 0.78))
    beam(acc, "Figures", (0, 0.21, 1.4), (0, 0.215, 1.08), 0.04, 0.01, up=(0, 1, 0), color=(0.12, 0.03, 0.03))
    arm(acc, (0.23, 0, 1.36), (0.29, 0.06, 1.12), (0.19, 0.24, 1.14), 0.065, suit, fwd=(-0.3, 1, 0.35),
        dorsal=(0.3, -0.2, 1), cuff=(0.8, 0.8, 0.78), wide=0.005)
    arm(acc, (-0.23, 0, 1.36), (-0.27, -0.01, 1.1), (-0.26, 0.03, 0.85), 0.065, suit, fwd=(0, 0.1, -1),
        dorsal=(-1, 0, 0), cuff=(0.8, 0.8, 0.78), wide=0.005)
    head(acc, 1.58, hair=(0.07, 0.05, 0.04), bun=None)


def _fig_tris(acc):
    return sum(len(f.verts) - 2 for m in ("Figures", "Bronze", "Banner") if m in acc.parts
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
            official(acc, c, beard)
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
    build_terraces(acc)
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
