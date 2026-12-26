"""亂紀元・地面視角：站在三體星地表看三顆太陽。

讀 data/<data>_sky.npz（sim/sky.py 輸出），建出地表、三顆太陽、多日照大氣與星空。
用法（參數放在 -- 之後）：
  blender --background --factory-startup --python blender/build_pov.py -- [選項]
    --preview 100 900     只算這幾幀的預覽圖（renders/pov_<data>_XXXX.png）
    --percent 50          解析度百分比（預設 100 = 1920x1080）
    --animation           算整段 PNG 序列到 renders/pov_<data>/
    --samples 32          EEVEE 取樣數
場景存成 renders/pov_<data>.blend。
"""

import argparse
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT = Path(__file__).resolve().parent.parent
TEX = ROOT / "assets" / "textures"  # Poly Haven 照片掃描 PBR 材質（CC0），2k diffuse / normal(GL) / roughness
FPS = 30
D_SKY = 3000.0  # 太陽球體放在此距離；只影響擺放，視大小由視半徑決定
SUN_COLORS = [(1.0, 0.82, 0.55), (1.0, 0.45, 0.18), (0.6, 0.75, 1.0)]  # 與俯瞰版一致
SUN_LIGHT_GAIN = 4.0  # 恆紀元平均照度（flux=1）對應的 Sun light 強度 [W/m²]
SKY_GAIN = 0.04  # 天空散射亮度 / flux；Nishita 天空本身很亮，需壓低
NIGHT_GLOW = 0.006  # 夜間氣輝亮度；搭配曝光適應（夜裡最多 +3 EV）後約為白天的 1/50
HAZE_LENGTH = 4000.0  # 空氣透視的能見長度 [m]：霧化 = 1 - exp(-d/L)，金字塔（750 m）~17%、3 km 山脊 ~53%
MIST_DEPTH = 20000.0  # Mist pass 線性對應 0..MIST_DEPTH 公尺
# 不用 EEVEE 體積：實測 anisotropy 0.6 時背光方向出現大片暗盤，anisotropy 0 時整片天空泛青綠


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="frames")
    ap.add_argument("--preview", type=int, nargs="*", default=None)
    ap.add_argument("--percent", type=int, default=100)
    ap.add_argument("--animation", action="store_true")
    # 16 → 32 samples：與 64-sample 參考圖的 PSNR 只差 0.1 dB，時間 +45%（profile_pov.py，1080p）
    ap.add_argument("--samples", type=int, default=16)
    return ap.parse_args(argv)


def smoothstep(x, a, b):
    s = np.clip((x - a) / (b - a), 0, 1)
    return s * s * (3 - 2 * s)


def key_socket(sock, values):
    for f, v in enumerate(values, start=1):
        sock.default_value = float(v)
        sock.keyframe_insert("default_value", frame=f)


def link_math(nt, op, a, b):
    n = nt.nodes.new("ShaderNodeMath")
    n.operation = op
    for i, x in enumerate((a, b)):
        if isinstance(x, (int, float)):
            n.inputs[i].default_value = x
        else:
            nt.links.new(x, n.inputs[i])
    return n.outputs[0]


# ---------------------------------------------------------------- materials
def temperature_bands(nt):
    """讀場景自訂屬性 temperature（逐幀 keyframe，所有材質共用）→ (冰封程度, 灼燒程度)，皆 0..1。"""
    attr = nt.nodes.new("ShaderNodeAttribute")
    attr.attribute_type = "VIEW_LAYER"  # 依序查 view layer → scene → world 的自訂屬性
    attr.attribute_name = "temperature"

    def band(lo, hi):
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.inputs["From Min"].default_value = lo
        mr.inputs["From Max"].default_value = hi
        nt.links.new(attr.outputs["Fac"], mr.inputs["Value"])
        return mr.outputs[0]

    return band(-0.3, -1.2), band(0.25, 0.65)


def weathered(nt, base_color, cold, hot, bsdf, rough, burnt_color=(0.03, 0.02, 0.02, 1)):
    """把基底色依溫度混入霜白或焦黑；粗糙度由貼圖值往冰面的 0.35 過渡。"""
    N, L = nt.nodes, nt.links
    frost = N.new("ShaderNodeMix")
    frost.data_type = "RGBA"
    frost.inputs["B"].default_value = (0.8, 0.88, 0.95, 1)
    L.new(cold, frost.inputs["Factor"])
    L.new(base_color, frost.inputs["A"])
    burnt = N.new("ShaderNodeMix")
    burnt.data_type = "RGBA"
    burnt.inputs["B"].default_value = burnt_color
    L.new(hot, burnt.inputs["Factor"])
    L.new(frost.outputs["Result"], burnt.inputs["A"])
    L.new(burnt.outputs["Result"], bsdf.inputs["Base Color"])
    mr = N.new("ShaderNodeMapRange")
    L.new(rough, mr.inputs["To Min"])
    mr.inputs["To Max"].default_value = 0.35
    L.new(cold, mr.inputs["Value"])
    L.new(mr.outputs[0], bsdf.inputs["Roughness"])


class NodeKit:
    """材質節點的小工具：統一以物件座標（公尺）取樣。"""

    def __init__(self, nt):
        self.nt, self.N, self.L = nt, nt.nodes, nt.links
        self.coord = self.N.new("ShaderNodeTexCoord").outputs["Object"]

    def noise(self, scale, detail=8.0, rough=0.55, out="Fac"):
        n = self.N.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        n.inputs["Roughness"].default_value = rough
        self.L.new(self.coord, n.inputs["Vector"])
        return n.outputs[out]

    def voronoi(self, scale, feature="F1", out="Distance"):
        n = self.N.new("ShaderNodeTexVoronoi")
        n.feature = feature
        n.inputs["Scale"].default_value = scale
        self.L.new(self.coord, n.inputs["Vector"])
        return n.outputs[out]

    def ramp(self, fac, stops):
        """stops: [(position, (r,g,b)), ...]"""
        r = self.N.new("ShaderNodeValToRGB")
        els = r.color_ramp.elements
        while len(els) < len(stops):
            els.new(0.5)
        for el, (pos, col) in zip(els, stops):
            el.position = pos
            el.color = (*col, 1)
        self.L.new(fac, r.inputs["Fac"])
        return r.outputs["Color"]

    def mix(self, fac, a, b, blend="MIX"):
        m = self.N.new("ShaderNodeMix")
        m.data_type = "RGBA"
        m.blend_type = blend
        for sock, v in (("Factor", fac), ("A", a), ("B", b)):
            if isinstance(v, (int, float)):
                m.inputs[sock].default_value = v
            elif isinstance(v, tuple):
                m.inputs[sock].default_value = (*v, 1)
            else:
                self.L.new(v, m.inputs[sock])
        return m.outputs["Result"]

    def add(self, *vals):
        acc = vals[0]
        for v in vals[1:]:
            acc = link_math(self.nt, "ADD", acc, v)
        return acc

    def mul(self, a, b):
        return link_math(self.nt, "MULTIPLY", a, b)

    def uv_tile(self, size, rot=0.0, offset=(0.0, 0.0)):
        """UV（公尺）→ 一張貼圖涵蓋 size 公尺；rot/offset 用於同一貼圖的第二次取樣，打散重複感。"""
        uv = self.N.new("ShaderNodeUVMap")
        uv.uv_map = "UVMap"
        m = self.N.new("ShaderNodeMapping")
        m.inputs["Scale"].default_value = (1 / size, 1 / size, 1)
        m.inputs["Rotation"].default_value = (0, 0, rot)
        m.inputs["Location"].default_value = (*offset, 0)
        self.L.new(uv.outputs["UV"], m.inputs["Vector"])
        return m.outputs["Vector"]

    def pbr(self, tex_id, vector, projection="FLAT"):
        """回傳 (color, roughness, normal 貼圖顏色) 三個輸出。"""
        outs = []
        for kind, data in (("diff", False), ("rough", True), ("nor_gl", True)):
            img = bpy.data.images.load(str(TEX / tex_id / f"{tex_id}_{kind}_2k.jpg"), check_existing=True)
            if data:
                img.colorspace_settings.name = "Non-Color"
            n = self.N.new("ShaderNodeTexImage")
            n.image = img
            n.projection = projection
            n.projection_blend = 0.3
            self.L.new(vector, n.inputs["Vector"])
            outs.append(n.outputs["Color"])
        return outs

    def mixf(self, fac, a, b):
        m = self.N.new("ShaderNodeMix")
        m.data_type = "FLOAT"
        for sock, v in (("Factor", fac), ("A", a), ("B", b)):
            self.L.new(v, next(x for x in m.inputs if x.name == sock and x.enabled))
        return next(x for x in m.outputs if x.name == "Result" and x.enabled)

    def maprange(self, v, lo, hi):
        mr = self.N.new("ShaderNodeMapRange")
        mr.inputs["From Min"].default_value = lo
        mr.inputs["From Max"].default_value = hi
        self.L.new(v, mr.inputs["Value"])
        return mr.outputs[0]

    def normal_map(self, color, strength=1.0):
        nm = self.N.new("ShaderNodeNormalMap")
        nm.uv_map = "UVMap"
        nm.inputs["Strength"].default_value = strength
        self.L.new(color, nm.inputs["Color"])
        return nm.outputs["Normal"]


def ground_material():
    """荒原地表：照片掃描的礫石沙地（sandy_gravel_02）為主，同一貼圖以 3.1 倍尺度、旋轉再取樣一次
    並以雜訊混合，消除 2.5 m 的重複紋；零星區塊換成龜裂乾土（dry_ground_01）；
    再乘上 250 m 尺度的色調起伏。溫度 <0 結霜冰封，>0 焦黑並裂出熔岩。"""
    mat = bpy.data.materials.new("Ground")
    nt = mat.node_tree
    nt.nodes.clear()
    k = NodeKit(nt)
    bsdf = k.N.new("ShaderNodeBsdfPrincipled")
    out = k.N.new("ShaderNodeOutputMaterial")
    cold, hot = temperature_bands(nt)

    sand = k.pbr("sandy_gravel_02", k.uv_tile(2.53))
    sand2 = k.pbr("sandy_gravel_02", k.uv_tile(2.53 * 3.1, rot=0.9, offset=(0.37, 0.71)))
    dry = k.pbr("dry_ground_01", k.uv_tile(4.0, rot=0.4))
    var = k.maprange(k.noise(0.12, 4), 0.35, 0.65)  # 兩種尺度的沙地交錯
    crack_zone = k.maprange(k.noise(0.012, 4), 0.58, 0.63)  # 零星的乾裂泥地
    col = k.mix(var, sand[0], sand2[0])
    col = k.mix(crack_zone, col, k.mix(1.0, dry[0], (1.05, 0.78, 0.6), "MULTIPLY"))  # 灰泥調成赭色
    macro = k.ramp(k.noise(0.004, 4), [(0.3, (1.05, 0.95, 0.9)), (0.7, (0.72, 0.62, 0.58))])
    col = k.mix(1.0, col, macro, "MULTIPLY")
    rough = k.mixf(crack_zone, k.mixf(var, sand[1], sand2[1]), dry[1])
    nor = k.mix(crack_zone, k.mix(var, sand[2], sand2[2]), dry[2])
    weathered(nt, col, cold, hot, bsdf, rough)

    # 熔岩裂縫：Voronoi 到邊距離很小處＝龜裂網的縫；雜訊扭曲座標讓裂縫不呈規則多邊形
    warp = k.N.new("ShaderNodeVectorMath")
    warp.operation = "ADD"
    k.L.new(k.coord, warp.inputs[0])
    k.L.new(k.noise(0.6, out="Color"), warp.inputs[1])
    cracks = k.N.new("ShaderNodeTexVoronoi")
    cracks.feature = "DISTANCE_TO_EDGE"
    cracks.inputs["Scale"].default_value = 0.35
    k.L.new(warp.outputs[0], cracks.inputs["Vector"])
    crack_mask = k.maprange(cracks.outputs["Distance"], 0.02, 0.0)
    bsdf.inputs["Emission Color"].default_value = (1.0, 0.16, 0.02, 1)
    k.L.new(k.mul(crack_mask, k.mul(hot, 6.0)), bsdf.inputs["Emission Strength"])

    # 法線：照片貼圖的 normal map，再疊風吹沙紋的凹凸（只在積沙區；冰封時被霜填平）
    wave = k.N.new("ShaderNodeTexWave")
    wave.inputs["Scale"].default_value = 0.9
    wave.inputs["Distortion"].default_value = 6.0
    wave.inputs["Detail"].default_value = 3.0
    k.L.new(k.coord, wave.inputs["Vector"])
    ripple_zone = k.maprange(k.noise(0.02, 3), 0.45, 0.6)
    no_crack = link_math(nt, "SUBTRACT", 1.0, crack_zone)
    ripples = k.mul(k.mul(wave.outputs["Fac"], k.mul(ripple_zone, no_crack)),
                    link_math(nt, "SUBTRACT", 1.0, cold))
    bump = k.N.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.2
    bump.inputs["Distance"].default_value = 0.05
    k.L.new(ripples, bump.inputs["Height"])
    k.L.new(k.normal_map(nor), bump.inputs["Normal"])
    k.L.new(bump.outputs[0], bsdf.inputs["Normal"])
    k.L.new(bsdf.outputs[0], out.inputs[0])
    return mat


def stone_material(name, tex_id, size, tint=(1.0, 1.0, 1.0), normal_strength=1.0):
    """建築石材：以 UV（公尺，見 uv_box）貼照片掃描石材；與地表共用溫度變化。"""
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree
    nt.nodes.clear()
    k = NodeKit(nt)
    bsdf = k.N.new("ShaderNodeBsdfPrincipled")
    out = k.N.new("ShaderNodeOutputMaterial")
    cold, hot = temperature_bands(nt)
    col, rough, nor = k.pbr(tex_id, k.uv_tile(size))
    # 風化：大塊污漬＋垂直流痕（雜訊在 Z 方向拉長 12 倍），遠看整面牆才不是均勻的一片
    grime = k.ramp(k.noise(0.05, 6), [(0.35, (1.0, 1.0, 1.0)), (0.75, (0.62, 0.55, 0.48))])
    streak_vec = k.N.new("ShaderNodeVectorMath")
    streak_vec.operation = "MULTIPLY"
    k.L.new(k.coord, streak_vec.inputs[0])
    streak_vec.inputs[1].default_value = (0.4, 0.4, 0.033)
    sn = k.N.new("ShaderNodeTexNoise")
    sn.inputs["Detail"].default_value = 4.0
    k.L.new(streak_vec.outputs[0], sn.inputs["Vector"])
    streaks = k.ramp(sn.outputs["Fac"], [(0.45, (1.0, 1.0, 1.0)), (0.7, (0.6, 0.55, 0.5))])
    col = k.mix(1.0, k.mix(1.0, k.mix(1.0, col, tint, "MULTIPLY"), grime, "MULTIPLY"), streaks, "MULTIPLY")
    # 基部積沙：世界高度 3 m 以下漸混入地面沙色
    wz = k.N.new("ShaderNodeSeparateXYZ")
    k.L.new(k.N.new("ShaderNodeNewGeometry").outputs["Position"], wz.inputs[0])
    sand_line = k.maprange(k.add(wz.outputs["Z"], k.mul(k.noise(0.3, 4), 2.0)), 4.0, 0.5)
    col = k.mix(sand_line, col, (0.5, 0.3, 0.17))
    weathered(nt, col, cold, hot, bsdf, rough, burnt_color=(0.05, 0.035, 0.03, 1))
    k.L.new(k.normal_map(nor, normal_strength), bsdf.inputs["Normal"])
    k.L.new(bsdf.outputs[0], out.inputs[0])
    return mat


def rock_material():
    """散落岩塊：GN 實例沒有 UV，改用物件座標的 box projection；每顆以隨機位移錯開紋理，
    凹凸取自 diffuse 亮度。"""
    mat = bpy.data.materials.new("Rock")
    nt = mat.node_tree
    nt.nodes.clear()
    k = NodeKit(nt)
    bsdf = k.N.new("ShaderNodeBsdfPrincipled")
    out = k.N.new("ShaderNodeOutputMaterial")
    cold, hot = temperature_bands(nt)
    shift = k.N.new("ShaderNodeVectorMath")
    shift.operation = "ADD"
    k.L.new(k.coord, shift.inputs[0])
    k.L.new(k.mul(k.N.new("ShaderNodeObjectInfo").outputs["Random"], 37.0), shift.inputs[1])
    vec = k.N.new("ShaderNodeVectorMath")
    vec.operation = "SCALE"
    k.L.new(shift.outputs[0], vec.inputs[0])
    vec.inputs["Scale"].default_value = 1 / 1.2
    col, rough, _ = k.pbr("worn_rock_natural_01", vec.outputs[0], projection="BOX")
    col = k.mix(1.0, col, (0.95, 0.72, 0.58), "MULTIPLY")  # 偏黃的砂岩調成與地面一致的赭色
    weathered(nt, col, cold, hot, bsdf, rough, burnt_color=(0.05, 0.035, 0.03, 1))
    bw = k.N.new("ShaderNodeRGBToBW")
    k.L.new(col, bw.inputs[0])
    bump = k.N.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.8
    bump.inputs["Distance"].default_value = 0.03
    k.L.new(k.add(bw.outputs[0], k.mul(k.noise(3.0, 8), 0.5)), bump.inputs["Height"])
    k.L.new(bump.outputs[0], bsdf.inputs["Normal"])
    k.L.new(bsdf.outputs[0], out.inputs[0])
    return mat


# ---------------------------------------------------------------- terrain
def rock_variant(ng, seed, subdiv=3, n_cuts=14):
    """一種岩塊形狀：雜訊起伏的球，再被 n_cuts 個隨機平面切削（點超出平面就投影回平面），
    形成風化崩裂的平整斷面；底部一刀切平。斷面間夾角 > 30° 的邊保持銳利。"""
    N, L = ng.nodes, ng.links
    rng = np.random.default_rng(100 + seed)
    ico = N.new("GeometryNodeMeshIcoSphere")
    ico.inputs["Subdivisions"].default_value = subdiv
    pos = N.new("GeometryNodeInputPosition").outputs[0]
    rn = N.new("ShaderNodeTexNoise")
    rn.noise_dimensions = "4D"
    rn.inputs["W"].default_value = 1.7 * seed
    rn.inputs["Scale"].default_value = 0.6
    rn.inputs["Detail"].default_value = 4.0
    L.new(pos, rn.inputs["Vector"])
    off = N.new("ShaderNodeVectorMath")
    off.operation = "SUBTRACT"
    L.new(rn.outputs["Color"], off.inputs[0])
    off.inputs[1].default_value = (0.5, 0.5, 0.5)
    vec = N.new("ShaderNodeVectorMath")
    vec.operation = "MULTIPLY_ADD"
    L.new(off.outputs[0], vec.inputs[0])
    vec.inputs[1].default_value = (0.9, 0.9, 0.9)
    L.new(pos, vec.inputs[2])
    cur = vec.outputs[0]
    normals = rng.normal(size=(n_cuts, 3))
    normals[:, 2] = np.abs(normals[:, 2]) * 0.6  # 斷面多朝上與側面
    # d 在 0.55~0.85：每刀只削掉一角，多刀交錯成多面體；太深（d<0.5、低起伏）會切成同一種楔形薄片
    planes = [(n / np.linalg.norm(n), rng.uniform(0.55, 0.85)) for n in normals] + [(np.array([0, 0, -1.0]), 0.45)]
    for n, d in planes:
        dot = N.new("ShaderNodeVectorMath")
        dot.operation = "DOT_PRODUCT"
        L.new(cur, dot.inputs[0])
        dot.inputs[1].default_value = tuple(n)
        excess = link_math(ng, "MAXIMUM", link_math(ng, "SUBTRACT", dot.outputs["Value"], float(d)), 0.0)
        push = N.new("ShaderNodeVectorMath")
        push.operation = "SCALE"
        push.inputs[0].default_value = tuple(-n)
        L.new(excess, push.inputs["Scale"])
        nxt = N.new("ShaderNodeVectorMath")
        nxt.operation = "ADD"
        L.new(cur, nxt.inputs[0])
        L.new(push.outputs[0], nxt.inputs[1])
        cur = nxt.outputs[0]
    # 切削後再疊中頻起伏（~0.4 m 尺度、±6 cm）：斷面不再是完美平面，像風化崩裂的岩面
    crumble = N.new("ShaderNodeTexNoise")
    crumble.noise_dimensions = "4D"
    crumble.inputs["W"].default_value = 3.1 * seed + 0.5
    crumble.inputs["Scale"].default_value = 2.5
    crumble.inputs["Detail"].default_value = 6.0
    crumble.inputs["Roughness"].default_value = 0.65
    L.new(pos, crumble.inputs["Vector"])
    cr = N.new("ShaderNodeVectorMath")
    cr.operation = "SUBTRACT"
    L.new(crumble.outputs["Color"], cr.inputs[0])
    cr.inputs[1].default_value = (0.5, 0.5, 0.5)
    rough_surf = N.new("ShaderNodeVectorMath")
    rough_surf.operation = "MULTIPLY_ADD"
    L.new(cr.outputs[0], rough_surf.inputs[0])
    rough_surf.inputs[1].default_value = (0.12, 0.12, 0.12)
    L.new(cur, rough_surf.inputs[2])
    stretch = N.new("ShaderNodeVectorMath")  # 各形狀不等比拉伸：長條、扁平、方塊狀都有
    stretch.operation = "MULTIPLY"
    L.new(rough_surf.outputs[0], stretch.inputs[0])
    stretch.inputs[1].default_value = (rng.uniform(0.9, 1.5), rng.uniform(0.7, 1.1), rng.uniform(0.6, 1.0))
    sp = N.new("GeometryNodeSetPosition")
    L.new(ico.outputs["Mesh"], sp.inputs["Geometry"])
    L.new(stretch.outputs[0], sp.inputs["Position"])
    smooth = N.new("GeometryNodeSetShadeSmooth")
    smooth.domain = "FACE"
    L.new(sp.outputs[0], smooth.inputs[0])
    sharp = N.new("GeometryNodeSetShadeSmooth")
    sharp.domain = "EDGE"
    sharp.inputs["Shade Smooth"].default_value = False
    L.new(smooth.outputs[0], sharp.inputs[0])
    L.new(link_math(ng, "GREATER_THAN", N.new("GeometryNodeInputMeshEdgeAngle").outputs["Unsigned Angle"],
                    math.radians(30)), sharp.inputs["Selection"])
    setm = N.new("GeometryNodeSetMaterial")
    setm.inputs["Material"].default_value = bpy.data.materials.get("Rock") or rock_material()
    L.new(sharp.outputs[0], setm.inputs["Geometry"])
    return setm.outputs[0]


def build_terrain():
    """遠處起伏的荒原：近處平坦（觀測者腳下），遠處漸成低矮山脊；鏡頭附近散落碎石與巨石。"""
    ng = bpy.data.node_groups.new("Terrain", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    # 徑向加密：單位方格上的點 v 映射到 R·|v|^p·v/|v|。p=2.5 時 14 m 處網格間距 ~1 m、
    # 400 m 處 ~6 m，鏡頭附近的沙丘起伏有真實幾何，遠處維持低成本
    grid = N.new("GeometryNodeMeshGrid")
    grid.inputs["Size X"].default_value = grid.inputs["Size Y"].default_value = 2.0
    grid.inputs["Vertices X"].default_value = grid.inputs["Vertices Y"].default_value = 800
    gpos = N.new("GeometryNodeInputPosition").outputs[0]
    glen = N.new("ShaderNodeVectorMath")
    glen.operation = "LENGTH"
    L.new(gpos, glen.inputs[0])
    radial = N.new("ShaderNodeVectorMath")
    radial.operation = "SCALE"
    L.new(gpos, radial.inputs[0])
    L.new(link_math(ng, "MULTIPLY", link_math(ng, "POWER", glen.outputs["Value"], 1.5), 4000.0),
          radial.inputs["Scale"])
    remap = N.new("GeometryNodeSetPosition")
    L.new(grid.outputs["Mesh"], remap.inputs["Geometry"])
    L.new(radial.outputs[0], remap.inputs["Position"])
    pos = N.new("GeometryNodeInputPosition").outputs[0]
    length = N.new("ShaderNodeVectorMath")
    length.operation = "LENGTH"
    L.new(pos, length.inputs[0])

    def noise(scale, detail, vec=pos):
        n = N.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        L.new(vec, n.inputs["Vector"])
        return link_math(ng, "SUBTRACT", n.outputs["Fac"], 0.5)

    def ramp(lo, hi):
        mr = N.new("ShaderNodeMapRange")
        mr.interpolation_type = "SMOOTHSTEP"
        mr.inputs["From Min"].default_value = lo
        mr.inputs["From Max"].default_value = hi
        L.new(length.outputs["Value"], mr.inputs["Value"])
        return mr.outputs[0]

    far = link_math(ng, "MULTIPLY", link_math(ng, "MULTIPLY", noise(1 / 900, 6), 500.0), ramp(300, 2500))
    near = link_math(ng, "MULTIPLY", link_math(ng, "MULTIPLY", noise(1 / 60, 4), 6.0), ramp(15, 120))
    # 沙丘：數公尺起伏，鏡頭 12 m 內保持平坦，讓機位高度不必隨地形修正
    dunes = link_math(ng, "MULTIPLY", link_math(ng, "MULTIPLY", noise(1 / 25, 3), 2.4), ramp(12, 60))
    comb = N.new("ShaderNodeCombineXYZ")
    L.new(link_math(ng, "ADD", link_math(ng, "ADD", far, near), dunes), comb.inputs["Z"])
    setp = N.new("GeometryNodeSetPosition")
    L.new(remap.outputs[0], setp.inputs["Geometry"])
    L.new(comb.outputs[0], setp.inputs["Offset"])
    uvs = N.new("GeometryNodeStoreNamedAttribute")  # 世界 XY（公尺）當 UV：normal map 需要切線空間
    uvs.data_type, uvs.domain = "FLOAT2", "CORNER"
    uvs.inputs["Name"].default_value = "UVMap"
    L.new(setp.outputs[0], uvs.inputs["Geometry"])
    L.new(N.new("GeometryNodeInputPosition").outputs[0], uvs.inputs["Value"])
    shade = N.new("GeometryNodeSetShadeSmooth")
    L.new(uvs.outputs[0], shade.inputs[0])
    setm = N.new("GeometryNodeSetMaterial")
    setm.inputs["Material"].default_value = ground_material()
    L.new(shade.outputs[0], setm.inputs["Geometry"])

    # 碎石：只撒在 8~400 m 的環帶（腳下留空，遠處看不見也不必付陰影成本）
    dist = N.new("GeometryNodeDistributePointsOnFaces")
    dist.inputs["Density"].default_value = 0.02
    dist.inputs["Seed"].default_value = 7
    near_band = link_math(ng, "MULTIPLY", link_math(ng, "GREATER_THAN", length.outputs["Value"], 8.0),
                          link_math(ng, "LESS_THAN", length.outputs["Value"], 400.0))
    L.new(setp.outputs[0], dist.inputs["Mesh"])
    L.new(near_band, dist.inputs["Selection"])
    # 6 種形狀 × 兩種細緻度：0~5 為 subdiv 3（遠景），6~11 為同形狀的 subdiv 4（60 m 內近景）。
    # profile_pov.py：全部用 subdiv 4 每幀 +30~48%；近景只有 ~200 顆，成本可忽略
    # 注意：multi-input socket 新連線會插在最前面，最終順序與連線順序相反，故倒序連線
    variants = N.new("GeometryNodeGeometryToInstance")
    for subdiv in (4, 3):
        for seed in reversed(range(6)):
            L.new(rock_variant(ng, seed, subdiv), variants.inputs["Geometry"])
    inst = N.new("GeometryNodeInstanceOnPoints")
    L.new(dist.outputs["Points"], inst.inputs["Points"])
    L.new(variants.outputs[0], inst.inputs["Instance"])
    inst.inputs["Pick Instance"].default_value = True
    pick = N.new("FunctionNodeRandomValue")
    pick.data_type = "INT"
    pick.inputs["Min"].default_value, pick.inputs["Max"].default_value = 0, 5
    pick.inputs["Seed"].default_value = 5
    near_len = N.new("ShaderNodeVectorMath")
    near_len.operation = "LENGTH"
    L.new(N.new("GeometryNodeInputPosition").outputs[0], near_len.inputs[0])
    lod = link_math(ng, "MULTIPLY", link_math(ng, "LESS_THAN", near_len.outputs["Value"], 60.0), 6.0)
    L.new(link_math(ng, "ADD", pick.outputs["Value"], lod), inst.inputs["Instance Index"])
    rot = N.new("FunctionNodeRandomValue")
    rot.data_type = "FLOAT_VECTOR"
    rot.inputs["Max"].default_value = (6.3, 6.3, 6.3)
    L.new(rot.outputs["Value"], inst.inputs["Rotation"])
    size = N.new("FunctionNodeRandomValue")  # 冪次分布：大多是小石，偶有數公尺的巨石
    size.data_type = "FLOAT"
    size.inputs["Seed"].default_value = 3
    big = link_math(ng, "MULTIPLY", link_math(ng, "POWER", size.outputs["Value"], 6.0), 3.0)
    s_vec = N.new("ShaderNodeCombineXYZ")
    sc = link_math(ng, "ADD", big, 0.15)
    for ax in ("X", "Y"):
        L.new(sc, s_vec.inputs[ax])
    L.new(link_math(ng, "MULTIPLY", sc, 0.85), s_vec.inputs["Z"])  # 略壓扁，像半埋在沙裡
    L.new(s_vec.outputs[0], inst.inputs["Scale"])

    join = N.new("GeometryNodeJoinGeometry")
    L.new(setm.outputs[0], join.inputs[0])
    L.new(inst.outputs[0], join.inputs[0])
    out = N.new("NodeGroupOutput")
    L.new(join.outputs[0], out.inputs[0])

    me = bpy.data.meshes.new("Ground")
    obj = bpy.data.objects.new("Ground", me)
    bpy.context.scene.collection.objects.link(obj)
    obj.modifiers.new("Terrain", "NODES").node_group = ng
    return obj


# ---------------------------------------------------------------- landmarks
def uv_box(obj, offset=(0.0, 0.0, 0.0)):
    """每個面依法線主軸投影成 UV（單位公尺，垂直面以 Z 為 v，石材層理保持水平）。
    offset 加上物件位置，讓相鄰石塊的紋理不重複。"""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    uv = bm.loops.layers.uv.verify()
    off = Vector(offset)
    for f in bm.faces:
        ax = max(range(3), key=lambda i: abs(f.normal[i]))
        a, b = [i for i in range(3) if i != ax]
        for lp in f.loops:
            co = lp.vert.co + off
            lp[uv].uv = (co[a], co[b])
    bm.to_mesh(obj.data)
    bm.free()


def box(name, size, loc, mat, parent=None, bevel=0.0):
    """以公尺建模的方塊（網格本身縮放，物件 scale 保持 1，紋理與倒角才是真實尺寸）。"""
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc)
    o = bpy.context.object
    o.name = name
    o.data.transform(Matrix.Diagonal((*size, 1.0)))
    uv_box(o, loc)
    o.data.materials.append(mat)
    if bevel:  # 真實石材沒有零厚度的銳角；倒角讓邊緣接到高光
        mod = o.modifiers.new("Bevel", "BEVEL")
        mod.width, mod.segments = bevel, 2
    if parent:
        o.parent = parent
    return o


def build_pyramid(az, dist, base=220.0, height=140.0, tiers=14):
    """階梯金字塔（依小說「金字塔」的文字描述自行設計）：逐層縮小的石台，頂端一座小殿。"""
    mat = stone_material("PyramidStone", "sandstone_blocks_05", 3.0, tint=(1.0, 0.85, 0.7))
    root = bpy.data.objects.new("Pyramid", None)
    bpy.context.scene.collection.objects.link(root)
    root.location = (dist * math.sin(az), dist * math.cos(az), -15.0)  # 基座下沉，貼合起伏地形
    root.rotation_euler = (0, 0, -az + math.radians(20))
    h = height / tiers
    for k in range(tiers):
        w = base * (1 - 0.92 * k / tiers)
        box(f"PyramidTier{k}", (w, w, h), (0, 0, h * (k + 0.5)), mat, root, bevel=0.5)
    top = base * (1 - 0.92 * (tiers - 1) / tiers)
    box("PyramidShrine", (top * 0.6, top * 0.6, h * 1.6), (0, 0, height + h * 0.8), mat, root, bevel=0.3)
    # 正面中央的階梯坡道：貼著階梯外緣的連線（水平 run、垂直 height）放一塊斜板
    run = 0.46 * base
    stair = box("PyramidStair", (base * 0.12, math.hypot(run, height), 6.0),
                (0, -base / 2 + run / 2, height / 2), mat, root)
    stair.rotation_euler = (math.atan2(height, run), 0, 0)
    return root


def build_pendulums(az, dist, n_frames, count=3, spacing=140.0):
    """巨擺（依小說「巨擺」的文字描述自行設計）：雙石塔撐起橫樑，鋼索吊著巨石擺錘。"""
    stone = stone_material("PendulumStone", "sandstone_blocks_05", 2.0, tint=(0.72, 0.7, 0.72))
    bob_mat = stone_material("PendulumBob", "rock_face", 2.38, tint=(0.7, 0.66, 0.66), normal_strength=1.5)
    cable = bpy.data.materials.new("Cable")
    cable.node_tree.nodes.clear()
    cb = cable.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
    cb.inputs["Base Color"].default_value = (0.05, 0.05, 0.05, 1)
    cb.inputs["Metallic"].default_value = 1.0
    cable.node_tree.links.new(cb.outputs[0], cable.node_tree.nodes.new("ShaderNodeOutputMaterial").inputs[0])
    root = bpy.data.objects.new("Pendulums", None)
    bpy.context.scene.collection.objects.link(root)
    root.location = (dist * math.sin(az), dist * math.cos(az), -4.0)
    root.rotation_euler = (0, 0, -az + math.radians(55))  # 擺動面與視線斜交，看得出擺幅
    H, L_rope, gap = 120.0, 88.0, 56.0
    for i in range(count):
        x = (i - (count - 1) / 2) * spacing
        for side in (-1, 1):
            tx = x + side * gap / 2
            box(f"Tower{i}{side}", (7, 7, H), (tx, 0, H / 2), stone, root, bevel=0.15)
            box(f"Plinth{i}{side}", (13, 13, 8), (tx, 0, 4), stone, root, bevel=0.2)  # 基座
            box(f"Capital{i}{side}", (10, 10, 5), (tx, 0, H - 2), stone, root, bevel=0.2)  # 柱頭
        box(f"Beam{i}", (gap + 10, 6, 6), (x, 0, H), stone, root, bevel=0.15)
        pivot = bpy.data.objects.new(f"Pivot{i}", None)
        bpy.context.scene.collection.objects.link(pivot)
        pivot.parent = root
        pivot.location = (x, 0, H - 3)
        bpy.ops.mesh.primitive_cylinder_add(radius=0.5, depth=L_rope, location=(0, 0, -L_rope / 2))
        rope = bpy.context.object
        rope.name = f"Rope{i}"
        rope.data.materials.append(cable)
        rope.parent = pivot
        bpy.ops.mesh.primitive_uv_sphere_add(radius=10.0, location=(0, 0, -L_rope - 8))
        bob = bpy.context.object
        bob.name = f"Bob{i}"
        uv_box(bob)
        bob.data.materials.append(bob_mat)
        bpy.ops.object.shade_smooth()
        bob.parent = pivot
        # 擺動：各擺相位錯開；週期 4 s（縮時畫面下的藝術化節奏，非真實 88 m 擺長的 19 s）
        period, amp, phase = 4.0 * FPS, math.radians(32), i * 2.1
        for f in range(1, n_frames + 1, 2):
            pivot.rotation_euler = (amp * math.sin(2 * math.pi * f / period + phase), 0, 0)
            pivot.keyframe_insert("rotation_euler", index=0, frame=f)
    return root


def landmark_azimuths(yaw_per_frame, daylight, min_sep=math.radians(70)):
    """把地標放在鏡頭最常朝向的方向（依白晝程度加權），金字塔與巨擺至少相隔 min_sep。"""
    bins = np.radians(np.arange(0, 360, 10))
    score = np.array([(daylight * (np.abs(wrap(yaw_per_frame - b)) < math.radians(30))).sum() for b in bins])
    first = bins[int(np.argmax(score))]
    score2 = np.where(np.abs(wrap(bins - first)) >= min_sep, score, -1)
    return first, bins[int(np.argmax(score2))]


# ---------------------------------------------------------------- sky
def build_world(sky):
    """三個多重散射天空（各對應一顆太陽）疊加，亮度隨照度變化；天越暗星星越亮。
    夜裡另加微弱的氣輝（airglow）環境光，讓地平線與建築剪影仍可辨識。"""
    w = bpy.data.worlds.new("Trisolaris")
    bpy.context.scene.world = w
    nt = w.node_tree
    nt.nodes.clear()
    N, L = nt.nodes, nt.links
    dirs, flux = sky["dir"], sky["flux"]
    elev = np.arcsin(np.clip(dirs[..., 2], -1, 1))
    azim = np.arctan2(dirs[..., 0], dirs[..., 1])  # Sky 節點：rotation=0 → +Y，90° → +X（已實測）

    acc = None
    for i in range(3):
        tex = N.new("ShaderNodeTexSky")
        tex.sky_type = "MULTIPLE_SCATTERING"
        tex.sun_disc = False  # 太陽本體由球體呈現
        for f in range(len(elev)):
            tex.sun_elevation = float(max(elev[f, i], -0.2))  # 地平線下一段仍有暮光，再低就無意義
            tex.sun_rotation = float(azim[f, i] % (2 * math.pi))
            tex.keyframe_insert("sun_elevation", frame=f + 1)
            tex.keyframe_insert("sun_rotation", frame=f + 1)
        tint = N.new("ShaderNodeMix")
        tint.data_type = "RGBA"
        tint.blend_type = "MULTIPLY"
        tint.inputs["Factor"].default_value = 0.6
        L.new(tex.outputs["Color"], tint.inputs["A"])
        tint.inputs["B"].default_value = (*SUN_COLORS[i], 1)
        bg = N.new("ShaderNodeBackground")
        L.new(tint.outputs["Result"], bg.inputs["Color"])
        key_socket(bg.inputs["Strength"], SKY_GAIN * np.minimum(flux[:, i], 60))
        if acc is None:
            acc = bg.outputs[0]
        else:
            add = N.new("ShaderNodeAddShader")
            L.new(acc, add.inputs[0])
            L.new(bg.outputs[0], add.inputs[1])
            acc = add.outputs[0]

    # 星空：與俯瞰版相同的 Voronoi 點狀星，亮度隨白晝程度淡出
    daylight = (np.minimum(flux, 20) * smoothstep(np.degrees(elev), -10, 3)).sum(1)
    coord = N.new("ShaderNodeTexCoord")
    vor = N.new("ShaderNodeTexVoronoi")
    vor.inputs["Scale"].default_value = 140.0
    L.new(coord.outputs["Generated"], vor.inputs["Vector"])
    star = N.new("ShaderNodeMapRange")
    star.inputs["From Min"].default_value = 0.05
    star.inputs["From Max"].default_value = 0.0
    L.new(vor.outputs["Distance"], star.inputs["Value"])
    sep = N.new("ShaderNodeSeparateColor")
    L.new(vor.outputs["Color"], sep.inputs[0])
    bright = link_math(nt, "MULTIPLY", star.outputs[0], link_math(nt, "POWER", sep.outputs[0], 4.0))
    stars = N.new("ShaderNodeBackground")
    stars.inputs["Color"].default_value = (0.8, 0.85, 1.0, 1)
    gain = N.new("ShaderNodeMath")
    gain.operation = "MULTIPLY"
    L.new(bright, gain.inputs[0])
    key_socket(gain.inputs[1], 8.0 * np.clip(1 - daylight / 0.3, 0, 1))
    L.new(gain.outputs[0], stars.inputs["Strength"])
    add = N.new("ShaderNodeAddShader")
    L.new(acc, add.inputs[0])
    L.new(stars.outputs[0], add.inputs[1])
    glow = N.new("ShaderNodeBackground")  # 氣輝：無月夜空本身的微光，偏藍綠
    glow.inputs["Color"].default_value = (0.32, 0.42, 0.75, 1)
    # 鏡頭直接看到的夜空亮度壓到 40%，照明不變：結霜地景在均勻夜光下與天空幾乎等亮、只剩輪廓線，
    # 壓暗天空讓地景成為較亮的剪影
    glow_gain = N.new("ShaderNodeMath")
    glow_gain.operation = "MULTIPLY"
    key_socket(glow_gain.inputs[0], NIGHT_GLOW * np.clip(1 - daylight / 0.3, 0, 1))
    is_cam = N.new("ShaderNodeLightPath").outputs["Is Camera Ray"]
    L.new(link_math(nt, "SUBTRACT", 1.0, link_math(nt, "MULTIPLY", is_cam, 0.6)), glow_gain.inputs[1])
    L.new(glow_gain.outputs[0], glow.inputs["Strength"])
    add2 = N.new("ShaderNodeAddShader")
    L.new(add.outputs[0], add2.inputs[0])
    L.new(glow.outputs[0], add2.inputs[1])
    out = N.new("ShaderNodeOutputWorld")
    L.new(add2.outputs[0], out.inputs[0])
    return elev, azim, daylight


def build_suns(sky, elev):
    scene = bpy.context.scene
    dirs, ang_r, flux = sky["dir"], sky["ang_r"], sky["flux"]
    horizon = smoothstep(np.degrees(elev), -1.5, 2.0)  # 太陽沒入地平線時，光源跟著熄滅
    for i in range(3):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=1.0, segments=48, ring_count=24)
        sun = bpy.context.object
        sun.name = f"Sun{i + 1}"
        mat = bpy.data.materials.new(f"SunMat{i + 1}")
        nt = mat.node_tree
        nt.nodes.clear()
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = (*SUN_COLORS[i], 1)
        em.inputs["Strength"].default_value = 40.0
        nt.links.new(em.outputs[0], nt.nodes.new("ShaderNodeOutputMaterial").inputs[0])
        sun.data.materials.append(mat)
        sun.visible_shadow = False  # 球體放在 D_SKY 處，不可擋住平行光

        light = bpy.data.lights.new(f"SunLight{i + 1}", "SUN")
        light.color = SUN_COLORS[i]
        lo = bpy.data.objects.new(f"SunLight{i + 1}", light)
        scene.collection.objects.link(lo)
        energy = SUN_LIGHT_GAIN * np.minimum(flux[:, i], 60) * horizon[:, i]
        for f in range(len(dirs)):
            d = Vector(dirs[f, i])
            sun.location = d * D_SKY
            s = D_SKY * math.tan(ang_r[f, i])
            sun.scale = (s, s, s)
            sun.keyframe_insert("location", frame=f + 1)
            sun.keyframe_insert("scale", frame=f + 1)
            lo.rotation_euler = d.to_track_quat("Z", "Y").to_euler()  # 光沿 -Z 射出 = 由太陽射向地面
            lo.keyframe_insert("rotation_euler", frame=f + 1)
            light.energy = float(energy[f])
            light.angle = float(2 * ang_r[f, i])
            light.keyframe_insert("energy", frame=f + 1)
            light.keyframe_insert("angle", frame=f + 1)


def wrap(a):
    return (a + math.pi) % (2 * math.pi) - math.pi


SEG_LEN = 150  # 一個鏡頭 5 s；約為飛星期的半個太陽日


def segment_yaws(sky, elev, azim, seg_len=SEG_LEN, half_fov=math.radians(50)):
    """每段選「最值得看」的方位：太陽隨自轉以 ~50°/s 劃過天空，跟拍會暈且跟不上，
    改為每段朝向固定、讓太陽自己穿過畫面。價值 = 可見度 × (照度^0.5 + 60 × 視半徑)。"""
    F = len(elev)
    w = smoothstep(np.degrees(elev), -3, 5) * (np.sqrt(np.minimum(sky["flux"], 30)) + 60 * sky["ang_r"])
    cands = np.radians(np.arange(0, 360, 5))
    yaws = []
    for s0 in range(0, F, seg_len):
        seg = slice(s0, min(F, s0 + seg_len))
        cover = [(w[seg] * (np.abs(wrap(azim[seg] - c)) < half_fov)).sum() for c in cands]
        yaws.append(cands[int(np.argmax(cover))] if max(cover) > 0 else (yaws[-1] if yaws else 0.0))
    return np.array(yaws)


def shot_plan(sky, elev, azim, daylight, seg_yaws, landmarks, seg_len=SEG_LEN):
    """依段落內容選運鏡：
    push  巨日（視直徑 > 5°）在畫面內：低機位緩推，仰角跟著太陽抬起
    dolly 白天且地標在畫面內：橫移，讓前景碎石與遠方地標產生視差
    stars 夜裡：仰角較高，緩慢搖鏡掃過星空
    其餘依序輪替，避免連續同一種運鏡：
    crane  升降：由 1.5 m 升到 7.5 m 展開地平線
    dolly  橫移
    reveal 定點由地面仰起（-8° → 22°），從沙地揭示天空"""
    F = len(elev)
    plan = []
    cycle, n_generic = ("crane", "dolly", "reveal"), 0
    for k, Y in enumerate(seg_yaws):
        s0, s1 = k * seg_len, min(F, (k + 1) * seg_len)
        seg = slice(s0, s1)
        in_view = (np.abs(wrap(azim[seg] - Y)) < math.radians(50)) & (elev[seg] > 0)
        big = np.where(in_view, sky["ang_r"][seg], 0).max(0)  # 各太陽在段內入鏡時的最大視半徑
        if big.max() > math.radians(2.5):
            kind, target = "push", int(np.argmax(big))
        elif daylight[seg].mean() > 0.2 and any(abs(wrap(Y - az)) < math.radians(45) for az in landmarks):
            kind, target = "dolly", None
        elif daylight[seg].mean() < 0.05:
            kind, target = "stars", None
        else:
            kind, target = cycle[n_generic % len(cycle)], None
            n_generic += 1
        plan.append(dict(kind=kind, yaw=Y, s0=s0, s1=s1, target=target))
    return plan


def handheld(F, seed=11):
    """手持感：每軸三個不可公約頻率（0.07~0.45 Hz）的正弦疊加，幅度 ~0.3°、位置 ~3 cm。"""
    rng = np.random.default_rng(seed)
    t = np.arange(F) / FPS

    def wobble(amp):
        fr, ph = rng.uniform(0.07, 0.45, 3), rng.uniform(0, 2 * np.pi, 3)
        x = sum(np.sin(2 * np.pi * f * t + p) / (i + 1) for i, (f, p) in enumerate(zip(fr, ph)))
        return amp * x / np.abs(x).max()

    rot = np.stack([wobble(math.radians(0.35)), wobble(math.radians(0.25)), wobble(math.radians(0.3))], 1)
    loc = np.stack([wobble(0.03), wobble(0.03), wobble(0.02)], 1)
    return rot, loc


def build_camera(plan, elev, F):
    scene = bpy.context.scene
    cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
    cam.data.clip_end = 20000
    scene.collection.objects.link(cam)
    scene.camera = cam
    shake_rot, shake_loc = handheld(F)
    for shot in plan:
        s0, s1, Y = shot["s0"], shot["s1"], shot["yaw"]
        n = s1 - s0
        u = np.linspace(0, 1, n)
        ue = u * u * (3 - 2 * u)  # 緩入緩出
        fwd = np.array([math.sin(Y), math.cos(Y), 0.0])
        right = np.array([math.cos(Y), -math.sin(Y), 0.0])
        yaw = np.full(n, Y)
        if shot["kind"] == "push":
            loc = fwd * (-2 + 4 * ue)[:, None] + np.outer(0.7 + 0.5 * ue, [0, 0, 1])
            el = elev[s0:s1, shot["target"]]
            el_s = np.convolve(np.pad(el, 15, mode="edge"), np.ones(31) / 31, "valid")
            pitch = np.clip(0.6 * el_s, math.radians(4), math.radians(30))
            lens = 14
        elif shot["kind"] == "dolly":
            loc = right * (-4 + 8 * ue)[:, None] + np.array([0, 0, 1.7])
            pitch = np.full(n, math.radians(8))
            lens = 18
        elif shot["kind"] == "stars":
            loc = np.tile([0, 0, 1.5], (n, 1))
            pitch = np.full(n, math.radians(28))
            yaw = Y + math.radians(12) * ue
            lens = 14
        elif shot["kind"] == "reveal":
            loc = np.tile([0, 0, 1.2], (n, 1))
            pitch = math.radians(-8) + math.radians(30) * ue
            lens = 14
        else:  # crane
            loc = fwd * (2 * ue)[:, None] + np.outer(1.5 + 6 * ue, [0, 0, 1])
            pitch = math.radians(12) + math.radians(6) * ue
            lens = 12
        for j in range(n):
            f = s0 + j
            cam.location = loc[j] + shake_loc[f]
            # Blender 相機預設看 -Z；rot_x=90° 看向 +Y，rot_z = -方位角（方位由 +Y 往 +X 量）
            cam.rotation_euler = (math.pi / 2 + pitch[j] + shake_rot[f, 0], shake_rot[f, 2], -yaw[j] + shake_rot[f, 1])
            cam.data.lens = lens
            cam.keyframe_insert("location", frame=f + 1)
            cam.keyframe_insert("rotation_euler", frame=f + 1)
            cam.data.keyframe_insert("lens", frame=f + 1)
    # 鏡頭內線性內插（動態模糊需要連續運動）；每個鏡頭最後一幀改常數，切鏡瞬間不被插值抹開
    last = {shot["s1"] for shot in plan}
    for idb in (cam, cam.data):
        for fc in iter_fcurves(idb):
            for kp in fc.keyframe_points:
                kp.interpolation = "CONSTANT" if int(round(kp.co[0])) in last else "LINEAR"
    kinds = [p["kind"] for p in plan]
    print(f"=== Shots ({len(plan)} x {SEG_LEN / FPS:.0f} s): " + " ".join(kinds) + " ===")


def auto_exposure(sky, elev, daylight):
    """模擬眼睛／相機的曝光適應（只補償一半，明暗對比仍保留）：
    EV = -0.5·log2(場景亮度 / 恆紀元白天亮度)，限制在 [-2.5, +3]，再以 1 s 平滑。"""
    lum = (sky["flux"] * np.clip(np.sin(elev), 0, None)).sum(1) + 0.25 * daylight + 1e-3
    ref = np.median(lum[: 600][lum[:600] > 0.05]) if (lum[:600] > 0.05).any() else 1.0
    ev = np.clip(-0.5 * np.log2(lum / ref), -2.5, 3.0)
    ev = np.convolve(np.pad(ev, 15, mode="edge"), np.ones(31) / 31, "valid")
    vs = bpy.context.scene.view_settings
    for f, v in enumerate(ev, start=1):
        vs.exposure = float(v)
        vs.keyframe_insert("exposure", frame=f)
    print(f"=== Auto exposure: EV {ev.min():+.2f} .. {ev.max():+.2f} ===")


def iter_fcurves(obj):
    """Blender 5.x 的 layered action：fcurves 位於 layer → strip → channelbag。obj 可為任何有動畫的 ID。"""
    act = obj.animation_data.action
    slot = obj.animation_data.action_slot
    for layer in act.layers:
        for strip in layer.strips:
            yield from strip.channelbag(slot).fcurves


def build_compositor(scene):
    """後製：空氣透視 → 光暈（bloom）→ 輕微色散（鏡頭邊緣的色差）→ 暗角。"""
    vl = bpy.context.view_layer
    vl.use_pass_mist = True
    vl.use_pass_environment = True
    ms = scene.world.mist_settings
    ms.start, ms.depth, ms.falloff = 0.0, MIST_DEPTH, "LINEAR"
    ng = bpy.data.node_groups.new("Lens", "CompositorNodeTree")
    ng.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    N, L = ng.nodes, ng.links
    rl = N.new("CompositorNodeRLayers")
    glare = N.new("CompositorNodeGlare")
    glare.inputs["Type"].default_value = "Bloom"
    glare.inputs["Quality"].default_value = "High"
    glare.inputs["Threshold"].default_value = 1.0
    glare.inputs["Size"].default_value = 0.85
    glare.inputs["Strength"].default_value = 0.5
    # 空氣透視：物體依距離融入「它背後那片天空」的顏色（Environment pass）。
    # 天空像素本身 Image ≈ Environment，故不受影響
    k = link_math(ng, "MULTIPLY", rl.outputs["Mist"], -MIST_DEPTH / HAZE_LENGTH)
    fog = link_math(ng, "SUBTRACT", 1.0, link_math(ng, "EXPONENT", k, 0.0))
    # 天空像素 Mist = 1（超出 MIST_DEPTH）：不霧化，否則星空會被換成模糊後的版本。
    # 地形最遠 ~9.5 km（Mist < 0.5），以 0.95~1 之間的線性過渡處理反鋸齒邊緣
    not_sky = link_math(ng, "MINIMUM", link_math(ng, "MULTIPLY",
                                                 link_math(ng, "SUBTRACT", 1.0, rl.outputs["Mist"]), 20.0), 1.0)
    fog = link_math(ng, "MULTIPLY", fog, not_sky)
    haze = N.new("ShaderNodeMix")
    haze.data_type = "RGBA"
    h_a, h_b = (next(x for x in haze.inputs if x.name == nm and x.enabled) for nm in ("A", "B"))
    L.new(fog, haze.inputs["Factor"])
    L.new(rl.outputs["Image"], h_a)
    # 霧散射的是平滑的天光，不含星點：先把 Environment 模糊（否則亮星會以霧化比例疊印在物體上）
    env_blur = N.new("CompositorNodeBlur")
    w_px = scene.render.resolution_x * scene.render.resolution_percentage / 100
    env_blur.inputs["Size"].default_value = (0.03 * w_px, 0.03 * w_px)
    L.new(rl.outputs["Environment"], env_blur.inputs["Image"])
    L.new(env_blur.outputs["Image"], h_b)
    L.new(haze.outputs["Result"], glare.inputs["Image"])
    lens = N.new("CompositorNodeLensdist")
    lens.inputs["Dispersion"].default_value = 0.012
    L.new(glare.outputs["Image"], lens.inputs["Image"])
    mask = N.new("CompositorNodeEllipseMask")
    mask.inputs["Size"].default_value = (0.95, 0.85)
    blur = N.new("CompositorNodeBlur")
    w = scene.render.resolution_x * scene.render.resolution_percentage / 100
    blur.inputs["Size"].default_value = (0.25 * w, 0.25 * w)
    L.new(mask.outputs["Mask"], blur.inputs["Image"])
    vig = N.new("ShaderNodeMix")
    vig.data_type = "RGBA"
    vig.blend_type = "MULTIPLY"
    vig.inputs["Factor"].default_value = 0.45
    a_in, b_in = (next(x for x in vig.inputs if x.name == nm and x.enabled) for nm in ("A", "B"))
    L.new(lens.outputs["Image"], a_in)
    L.new(blur.outputs["Image"], b_in)
    out = N.new("NodeGroupOutput")
    L.new(vig.outputs["Result"], out.inputs[0])
    scene.compositing_node_group = ng
    scene.render.use_compositing = True


def main():
    args = parse_args()
    sky = dict(np.load(ROOT / "data" / f"{args.data}_sky.npz"))
    F = len(sky["t"])
    print(f"=== {F} frames, sim t {sky['t'][0]:.2f}..{sky['t'][-1]:.2f}, flux max {sky['flux'].max():.1f} ===")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = args.samples
    scene.eevee.shadow_pool_size = "1024"  # 三盞 Sun light × 9 km 地形，預設 512 MB 會溢出
    # 陰影品質是畫質的主因（profile_pov.py，1080p、16 samples，對 64 samples＋最高陰影的參考圖）：
    #   解析度 0.5           1.8 s/幀  PSNR 30~44 dB（巨日低角度時岩石長影幾乎消失）
    #   1.0 + 2 rays/12 steps 2.3 s/幀  PSNR 58~59 dB（與參考圖無法區分）
    # 早先 50% 算圖時解析度 1.0 有陰影池溢出的尖峰幀；1080p 實測已無此現象，故改回全解析度
    scene.eevee.shadow_resolution_scale = 1.0
    scene.eevee.shadow_ray_count, scene.eevee.shadow_step_count = 2, 12
    scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
    scene.render.resolution_percentage = args.percent
    scene.render.fps = FPS
    scene.frame_start, scene.frame_end = 1, F
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Base Contrast"

    # 地表溫度存成場景自訂屬性，地面、碎石、建築的材質共用同一條動畫曲線
    for f, v in enumerate(sky["temp"], start=1):
        scene["temperature"] = float(v)
        scene.keyframe_insert('["temperature"]', frame=f)
    # 動態模糊：快門在幀起點打開半幀（START），切鏡那一幀不會混入上一個鏡頭
    scene.render.use_motion_blur = True
    scene.render.motion_blur_position = "START"
    scene.render.motion_blur_shutter = 0.5
    build_terrain()
    elev, azim, daylight = build_world(sky)
    build_suns(sky, elev)
    auto_exposure(sky, elev, daylight)
    seg_yaws = segment_yaws(sky, elev, azim)
    yaw = np.repeat(seg_yaws, SEG_LEN)[:F]
    az_pyr, az_pend = landmark_azimuths(yaw, daylight)
    print(f"=== Landmarks: pyramid az {math.degrees(az_pyr):.0f} deg, pendulums az {math.degrees(az_pend):.0f} deg ===")
    for name, az in (("pyramid", az_pyr), ("pendulums", az_pend)):
        seen = np.where((np.abs(wrap(yaw - az)) < math.radians(25)) & (daylight > 0.3))[0] + 1
        print(f"=== {name} in view (daylight) on {len(seen)} frames, e.g. {seen[:: max(1, len(seen) // 6)][:6].tolist()} ===")
    build_pyramid(az_pyr, 750.0)
    build_pendulums(az_pend, 380.0, F)
    build_camera(shot_plan(sky, elev, azim, daylight, seg_yaws, (az_pyr, az_pend)), elev, F)
    build_compositor(scene)

    out_blend = ROOT / "renders" / f"pov_{args.data}.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))
    print(f"=== Saved {out_blend} ===")
    if args.preview:
        for f in args.preview:
            scene.frame_set(f)
            scene.render.filepath = str(ROOT / "renders" / f"pov_{args.data}_{f:04d}.png")
            bpy.ops.render.render(write_still=True)
            print(f"=== Rendered preview frame {f} ===")
    if args.animation:
        scene.render.image_settings.file_format = "PNG"
        scene.render.filepath = str(ROOT / "renders" / f"pov_{args.data}" / "f_")
        bpy.ops.render.render(animation=True)
        print("=== Animation frames done ===")


if __name__ == "__main__":
    main()
