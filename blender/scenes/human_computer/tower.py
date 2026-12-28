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


# 建築材質（CC0 掃描：ambientCG Ground104；Poly Haven rough_wood、brick_wall_08、pavement_01、clay_roof_tiles_02）。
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
        # 夯土：黃土掃描（水平層理、礫石與孔洞；ground104_diff 已去飽和 40%，原圖偏橄欖黃）；
        # 原用灰色混凝土模板紋 × 橘色，遠看像淺色木板
        "Earth": tex_material("RammedEarth", "ground104", 1.3, tint=(0.85, 0.80, 0.80)),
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

    def roof_uv(co, n):
        # 瓦壟沿坡：前後坡 u 沿簷口（x）、兩山坡 u 沿 y；依面法線主軸投影的話兩山坡的瓦壟會與簷口平行。
        # 瓦片有上下搭接的方向（貼圖上端 = +v 為上瓦窄頭），四坡都要沿坡向上 +v、從坡外看 +u 向右（不鏡射）：
        # 北坡、東坡向上是 −y、−x，原本取 v = y、x 使搭接上下顛倒（review r4 Finding 4）
        if abs(n.x) > abs(n.y):
            return (co.y, -co.x) if n.x > 0 else (-co.y, co.x)
        return (-co.x, -co.y) if n.y > 0 else (co.x, co.y)

    for k in range(K):
        a, b = 4 * k, 4 * (k + 1)
        for i in range(4):
            j = (i + 1) % 4
            if ey1 == 0 and k == K - 1 and i in (1, 3):  # 收到正脊：兩側坡面成三角形
                faces.append((a + i, a + j, b + i))
            else:
                faces.append((a + i, a + j, b + j, b + i))
    acc.add("Roof", pts, faces, uv=roof_uv)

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




# ---------------------------------------------------------------- 大旗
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
    import figures  # 人物在 figures.py（讀 figures_gen.py 的快取）；函式內匯入，避免與 figures 的 import tower 循環
    fig_tris = figures.build_figures(acc)
    n_soldiers, n_flags, msg_tris = figures.build_messengers(acc, tunics)
    n_banners = build_banners(acc)
    objs = acc.build(mats, root)
    stats = {"messengers": n_soldiers, "flag_bearers": n_flags, "banners": n_banners, "figure_tris": fig_tris,
             "messenger_tris": msg_tris}
    for o in objs:
        o.data.calc_loop_triangles()
        stats[o.name] = len(o.data.loop_triangles)
    return root, objs, stats
