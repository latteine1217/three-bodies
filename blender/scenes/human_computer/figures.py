"""城樓觀台上的人物與北面的傳令兵、旗手：讀入 figures_gen.py 產生的快取（assets/models/hc_figures/*.npz），
依站位加入城樓的材質累積器（tower.Acc）。

人物以 MPFB2 寫實人體（CC0）為底、穿秦漢服飾，生成需要 MPFB2 與布料模擬，耗時且結果固定，故與城樓建模分開：
  1. figures_gen.py 產生快取（人物或服飾改了才需重跑，用法見該檔）
  2. build.py → tower.build_platform → 本檔 build_figures、build_messengers
人物的局部座標：面向 +Y、腳底 z = 0（同 tower.py）。材質名沿用 tower 的頂點色材質（Figures、FigSkin、FigSilk、
FigLacquer、Banner、Bronze），網頁端 figtex.js 的 PLATFORM_FIG 依名稱套照片材質。
"""

import math

import numpy as np
from mathutils import Matrix, Vector

import tower
from common.paths import ROOT
from tower import BALCONY, BATTER, EMPEROR, TIERS, TOP, place

CACHE = ROOT / "assets" / "models" / "hc_figures"
# 三角形預算（城樓人物＋傳令兵、旗手合計約 60 萬；STATUS.md）：主要人物每人、主要人物合計、傳令兵與旗手每人
FIG_TRI_MAX, FIG_TRI_TOTAL, MESSENGER_TRI_MAX = 40000, 320000, 1300
GUARD_TUNICS = [(0.40, 0.12, 0.08), (0.14, 0.24, 0.14), (0.12, 0.17, 0.28), (0.22, 0.12, 0.22)]  # figures_gen 同值
FLAG_POLE = Vector((-0.35, 0.15, 0.0))  # 旗手的大旗旗桿（人物座標；figures_gen 同值）
_cache = {}


def load(name):
    """讀快取：{材質: (頂點, 頂點色, [(面, 平滑)])}。找不到快取時丟錯並指出生成指令。"""
    if name in _cache:
        return _cache[name]
    path = CACHE / f"{name}.npz"
    if not path.exists():
        raise RuntimeError(f"找不到人物快取 {path}：先執行 blender/scenes/human_computer/figures_gen.py（用法見該檔）")
    z = np.load(path)
    mats = sorted({k.split("/")[0] for k in z.files})
    out = {}
    for m in mats:
        flat, lens, smooth = z[f"{m}/faces"], z[f"{m}/face_len"], z[f"{m}/smooth"]
        faces, i = [], 0
        for n, s in zip(lens.tolist(), smooth.tolist()):
            faces.append((tuple(flat[i:i + n].tolist()), s))
            i += n
        out[m] = (z[f"{m}/verts"].tolist(), z[f"{m}/colors"].tolist(), faces)
    _cache[name] = out
    return out


def tri_count(name):
    return sum(len(f) - 2 for _, _, faces in load(name).values() for f, _ in faces)


def add(acc, name, M):
    """把人物 name 以變換 M 加入 acc（平滑面與硬邊面分開加，各自決定頂點法線；每批只帶它用到的頂點，
    否則另一批的頂點會成為不連任何面的孤點，review hc-polish 第 8 項）。回傳三角形數。"""
    with acc.at(M):
        for mat, (pts, cols, faces) in load(name).items():
            for smooth in (True, False):
                sub = [f for f, s in faces if s == smooth]
                if not sub:
                    continue
                used = sorted({i for f in sub for i in f})
                k = {i: j for j, i in enumerate(used)}
                acc.add(mat, [pts[i] for i in used], [tuple(k[i] for i in f) for f in sub],
                        color=[cols[i] for i in used], smooth=smooth)
    return tri_count(name)


def build_figures(acc):
    """觀台上的人物：皇帝在前緣正中，左後方侍從撐華蓋，兩側與後方衛士、文官，信號官在東側前緣，
    牛頓與馮·諾伊曼在渾儀旁交談。逐一核對三角形預算（Fail Fast）。回傳 {人物: 三角形數}。"""
    ex, ey = EMPEROR
    z = TOP
    spots = [("emperor", place(ex, ey, z) @ Matrix.Scale(1.05, 4)),  # 皇帝略高於隨從
             ("canopy_bearer", place(ex - 0.75, ey - 0.75, z, math.radians(-45)))]  # 面向皇帝；傘頂在皇帝頭頂（figures_gen）
    for k, (x, y, rot) in enumerate(((-2.3, ey - 0.3, 0.0), (2.3, ey - 0.3, 0.0), (-4.6, ey - 3.6, 0.2),
                                     (4.6, ey - 3.6, -0.2))):
        spots.append((f"guard{k}", place(x, y, z, rot)))
    for k, (x, y, rot) in enumerate(((-1.4, ey - 3.4, 0.15), (0.3, ey - 3.9, 0.0), (1.9, ey - 3.3, -0.2))):
        spots.append((f"official{k}", place(x, y, z, rot)))
    spots += [("signal_officer", place(4.3, ey + 0.4, z, math.radians(-25))),
              ("newton", place(-5.0, 16.6, z, math.radians(160))),
              ("von_neumann", place(-6.0, 17.4, z, math.radians(-128)))]
    tris = {}
    for name, M in spots:
        tris[name] = add(acc, name, M)
        if tris[name] > FIG_TRI_MAX:
            raise RuntimeError(f"人物 {name} 三角形 {tris[name]} 超過預算 {FIG_TRI_MAX}")
    total = sum(tris.values())
    if total > FIG_TRI_TOTAL:
        raise RuntimeError(f"人物三角形合計 {total} 超過預算 {FIG_TRI_TOTAL}")
    return tris


# ---------------------------------------------------------------- 傳令兵、旗手
WHITE_FLAG, BLACK_FLAG = (0.82, 0.80, 0.74), (0.018, 0.018, 0.02)  # build.py PALETTE 4、5


def _variant(tunic):
    return min(range(len(GUARD_TUNICS)), key=lambda k: sum((a - b) ** 2 for a, b in zip(GUARD_TUNICS[k], tunic)))


def _hand_flags(acc, pose):
    """傳令兵手上的兩面旗（左白右黑；人物座標，與 figures_gen.messenger 的握點一致）：垂旗時旗面收捲成窄條，
    舉起的那面展開。"""
    for x, key, color in ((-0.29, "W", WHITE_FLAG), (0.29, "B", BLACK_FLAG)):
        up = pose == key
        g = Vector((x * 0.9, 0.12, 1.95)) if up else Vector((x, 0.04, 0.8))
        base, top = g - Vector((0, 0, 0.65)), g + Vector((0, 0, 1.52))
        tower.cyl(acc, "Wood", base, top, 0.018, 0.016, n=6, grain=True)
        w = 0.58 if up else 0.06
        tower.cloth(acc, "Banner", top - Vector((0, 0, 0.02)), (w, 0, 0), (0, 0, -0.56), 3 if up else 1, 3, 0.04,
                    color=color)


def build_messengers(acc, tunics):
    """北面（朝方陣）兩層台站滿傳令兵；第二層台緣一排旗手各執黑色大旗。傳令兵多數垂旗待命，少數舉黑旗或白旗示意
    （分布與舊版相同：同一個 LCG 依序決定姿勢與戰袍色）。回傳 (傳令兵數, 旗手數, 三角形數)。"""
    bx = BALCONY[0]
    rng = 0
    n_soldiers = n_tris = 0
    rows = []
    t1, t2, t3 = TIERS
    # 靠上層牆腳的兩排站在散水（tower.tier：寬 1.4 m、外緣 0.16 m 高 9 cm 的石牙）之外的台面上：
    # 牆腳外 1.45、2.4 m（石牙外緣約在牆腳外 1.13 m，人前後各 0.15 m）
    for x_half, z, ys, x_min in ((t1[0], t1[3], (t2[2] + BATTER * 9 + 1.45, t2[2] + BATTER * 9 + 2.4,
                                                 t1[2] - 0.9), bx + BATTER * (TOP - t1[3]) + 1.0),
                                 (t2[0], t2[3], (t3[2] + BATTER * 9 + 1.45, t3[2] + BATTER * 9 + 2.4),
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
                name = f"messenger_{pose}{_variant(tunics[int(r * 1000) % len(tunics)])}"
                M = Matrix.Translation((s * x, y, z))
                n_tris += _check(name)
                add(acc, name, M)
                with acc.at(M):
                    _hand_flags(acc, pose)
                n_soldiers += 1
                x += 1.2
    # 旗手：第二層北緣一排，各執 6 m 黑色大旗（左手扶桿）
    t2x, _, t2n, t2z = t2
    y = t2n - 0.9
    n_flags = 0
    x0 = bx + BATTER * (TOP - t2z) + 1.5
    for s in (1, -1):
        x = x0
        while x < t2x - 2.6:
            n_tris += _check("flag_bearer")
            add(acc, "flag_bearer", Matrix.Translation((s * x, y, t2z)))
            p = Vector((s * x, y, t2z)) + FLAG_POLE
            tower.cyl(acc, "Wood", p, p + Vector((0, 0, 6.0)), 0.035, 0.03, n=6, grain=True)  # 桿底著地
            tower.cloth(acc, "Banner", p + Vector((0, 0, 5.9)), (s * 1.7, 0, 0), (0, 0, -2.6), 6, 6, 0.18,
                        color=(0.02, 0.02, 0.022))
            n_flags += 1
            x += 3.0
    return n_soldiers, n_flags, n_tris


def _check(name):
    n = tri_count(name)
    if n > MESSENGER_TRI_MAX:
        raise RuntimeError(f"{name} 三角形 {n} 超過預算 {MESSENGER_TRI_MAX}")
    return n

