"""亂紀元・地面視角：站在三體星地表看三顆太陽。

讀 data/<data>_sky.npz（sim/sky.py 輸出），建出地表、三顆太陽、多日照大氣與星空。
用法（參數放在 -- 之後）：
  blender --background --factory-startup --python blender/scenes/chaotic_era/build.py -- [選項]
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

import bpy
import numpy as np
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))  # blender/
sys.path.insert(0, str(Path(__file__).resolve().parent))
import terrain  # noqa: E402  高度場（同資料夾）
from common.geometry import box, uv_box  # noqa: E402
from common.nodes import NodeKit, key_socket, link_math, smoothstep  # noqa: E402
from common.paths import ROOT  # noqa: E402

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


def ground_mesh(ter=None):
    """terrain.py 的高度場 → 放射狀網格。頂點屬性 scatter = 碎石密度（露頭與陡坡腳下多、積沙平地少、湖盆為 0）。"""
    ter = ter or terrain.Terrain()
    v, quads, fan = terrain.polar_mesh(ter)
    me = bpy.data.meshes.new("Ground")
    me.vertices.add(len(v))
    me.vertices.foreach_set("co", v.astype(np.float32).ravel())
    loops = np.concatenate([quads.ravel(), fan.ravel()]).astype(np.int32)
    starts = np.concatenate([np.arange(len(quads)) * 4, 4 * len(quads) + np.arange(len(fan)) * 3]).astype(np.int32)
    me.loops.add(len(loops))
    me.loops.foreach_set("vertex_index", loops)
    me.polygons.add(len(starts))
    me.polygons.foreach_set("loop_start", starts)
    me.update(calc_edges=True)
    nor = np.empty(len(v) * 3, np.float32)
    me.vertex_normals.foreach_get("vector", nor)
    slope = 1 - nor.reshape(-1, 3)[:, 2]
    crop = terrain.near_detail(v[:, 0], v[:, 1])
    dens = 0.006 + 0.05 * terrain.smooth(slope, 0.01, 0.10) + 0.03 * terrain.smooth(crop, 0.15, 0.6)
    # 近處加密當尺度參照；金字塔視線走廊（舊版被一塊巨石擋住）只留零星小石；湖盆與岸內不撒岩塊
    r, az = np.hypot(v[:, 0], v[:, 1]), np.degrees(np.arctan2(v[:, 0], v[:, 1]))
    dens = dens * (1 + 2.5 * (1 - terrain.smooth(r, 25, 70)))
    off = np.abs(terrain.wrap_deg(az - terrain.PADS["pyramid"][0]))
    dens = dens * np.where(r < 80, 0.05 + 0.95 * terrain.smooth(off, 14, 24), 1.0)
    dens = dens * (1 - terrain.smooth(terrain.lake_mask(v[:, 0], v[:, 1]), 0.02, 0.12))
    me.attributes.new("scatter", "FLOAT", "POINT").data.foreach_set("value", dens.astype(np.float32))
    print(f"=== Terrain: {len(v)} verts, z {v[:, 2].min():.1f}..{v[:, 2].max():.1f} m ===")
    return me


def build_terrain(ter=None):
    """侵蝕荒原（形狀見 terrain.py）；Geometry Nodes 只負責 UV、材質與撒碎石。"""
    ng = bpy.data.node_groups.new("Terrain", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    setp = N.new("NodeGroupInput")
    length = N.new("ShaderNodeVectorMath")
    length.operation = "LENGTH"
    L.new(N.new("GeometryNodeInputPosition").outputs[0], length.inputs[0])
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

    # 碎石：只撒在 8~400 m 的環帶（腳下留空，遠處看不見也不必付陰影成本），密度依 scatter
    dist = N.new("GeometryNodeDistributePointsOnFaces")
    dens = N.new("GeometryNodeInputNamedAttribute")
    dens.data_type = "FLOAT"
    dens.inputs["Name"].default_value = "scatter"
    L.new(dens.outputs["Attribute"], dist.inputs["Density"])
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
    size = N.new("FunctionNodeRandomValue")  # 冪次分布：大多是小石，偶有一兩公尺的石塊（大形體由地形的露頭負責）
    size.data_type = "FLOAT"
    size.inputs["Seed"].default_value = 3
    # 近處的石塊不超過一公尺多：鏡頭高 1~2 m，再大就遮住遠景
    grow = N.new("ShaderNodeMapRange")
    grow.inputs["From Min"].default_value, grow.inputs["From Max"].default_value = 12.0, 70.0
    grow.inputs["To Min"].default_value, grow.inputs["To Max"].default_value = 1.1, 1.8
    L.new(near_len.outputs["Value"], grow.inputs["Value"])
    big = link_math(ng, "MULTIPLY", link_math(ng, "POWER", size.outputs["Value"], 6.0), grow.outputs[0])
    s_vec = N.new("ShaderNodeCombineXYZ")
    sc = link_math(ng, "ADD", big, 0.09)
    for ax in ("X", "Y"):
        L.new(sc, s_vec.inputs[ax])
    L.new(link_math(ng, "MULTIPLY", sc, 0.85), s_vec.inputs["Z"])  # 略壓扁，像半埋在沙裡
    L.new(s_vec.outputs[0], inst.inputs["Scale"])
    sink = N.new("ShaderNodeCombineXYZ")  # 埋進地裡三成：石塊任意旋轉，底部切平面不一定朝下
    L.new(link_math(ng, "MULTIPLY", sc, -0.3), sink.inputs["Z"])
    bury = N.new("GeometryNodeSetPosition")
    L.new(dist.outputs["Points"], bury.inputs["Geometry"])
    L.new(sink.outputs[0], bury.inputs["Offset"])
    L.new(bury.outputs[0], inst.inputs["Points"])

    join = N.new("GeometryNodeJoinGeometry")
    L.new(setm.outputs[0], join.inputs[0])
    L.new(inst.outputs[0], join.inputs[0])
    out = N.new("NodeGroupOutput")
    L.new(join.outputs[0], out.inputs[0])

    obj = bpy.data.objects.new("Ground", ground_mesh(ter))
    bpy.context.scene.collection.objects.link(obj)
    obj.modifiers.new("Terrain", "NODES").node_group = ng
    return obj


# ---------------------------------------------------------------- landmarks
def _simple_mat(name, color, rough=0.85, metal=0.0):
    mat = bpy.data.materials.new(name)
    mat.node_tree.nodes.clear()
    bsdf = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    mat.node_tree.links.new(bsdf.outputs[0], mat.node_tree.nodes.new("ShaderNodeOutputMaterial").inputs[0])
    return mat


def _cyl(name, p0, p1, r0, r1, mat, parent, verts=8):
    """兩點之間的圓柱／圓台（用於多股麻繩、望遠鏡鏡筒、枯樹枝幹）。"""
    v0, v1 = Vector(p0), Vector(p1)
    d = v1 - v0
    L = d.length
    if L < 1e-4:
        return None
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r0, radius2=r1, depth=L, location=(v0 + v1) / 2)
    o = bpy.context.object
    o.name = name
    o.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    o.data.materials.append(mat)
    o.parent = parent
    return o


# 金字塔基座洞門火炬位置（相對於金字塔局部座標，供 export_web.py 匯出給網頁端點火）
PYRAMID_TORCHES_LOCAL = [(-12.5, -116.0, 21.5), (12.5, -116.0, 21.5)]


def build_pyramid(az, dist, base=220.0, height=140.0, tiers=14):
    """階梯金字塔（第 4、12 章）：逐層縮小石台、基座洞門與火炬墩、頂端開放阿茲特克式觀星台
    （低矮石護牆、墨子雙殼大銅球宇宙機器與大型天文望遠鏡剪影）。"""
    mat = stone_material("PyramidStone", "sandstone_blocks_05", 3.0, tint=(1.0, 0.85, 0.7))
    bronze = _simple_mat("BronzeObs", (0.24, 0.20, 0.12), rough=0.45, metal=0.8)
    dark = _simple_mat("PortalDark", (0.015, 0.012, 0.010), rough=0.95)
    root = bpy.data.objects.new("Pyramid", None)
    bpy.context.scene.collection.objects.link(root)
    root.location = (dist * math.sin(az), dist * math.cos(az), -15.0)  # 基座下沉，貼合起伏地形
    root.rotation_euler = (0, 0, -az + math.radians(20))
    h = height / tiers
    for k in range(tiers):
        w = base * (1 - 0.88 * k / tiers)
        box(f"PyramidTier{k}", (w, w, h), (0, 0, h * (k + 0.5)), mat, root, bevel=0.5)
    # 正面中央長石階（直通觀星台）
    run = 0.44 * base
    stair = box("PyramidStair", (base * 0.11, math.hypot(run, height), 6.0),
                (0, -base / 2 + run / 2, height / 2), mat, root)
    stair.rotation_euler = (math.atan2(height, run), 0, 0)
    # C8：基座洞門（厚石門框、深暗隧道口與左右火炬石墩；朝向原點鏡頭）
    py = -base / 2 - 4.0
    box("PyramidPortalL", (8.0, 14.0, 26.0), (-11.0, py, 20.0), mat, root, bevel=0.3)
    box("PyramidPortalR", (8.0, 14.0, 26.0), (11.0, py, 20.0), mat, root, bevel=0.3)
    box("PyramidPortalLintel", (32.0, 16.0, 7.0), (0.0, py, 34.5), mat, root, bevel=0.4)
    box("PyramidPortalVoid", (14.0, 6.0, 22.0), (0.0, py + 2.5, 19.0), dark, root)
    for idx, (tx, ty, tz) in enumerate(PYRAMID_TORCHES_LOCAL):
        box(f"PyramidBrazier{idx}", (3.4, 3.4, 6.5), (tx, ty, tz - 3.5), mat, root, bevel=0.15)
    # C8：頂端開放觀星台（低護牆、中央齒輪石座托起大銅球與外環、斜舉天文望遠鏡）
    top = base * (1 - 0.88 * (tiers - 1) / tiers)
    pw = top * 0.44
    for nm, sz, loc in (
        ("PyramidObsWallN", (top * 0.92, 2.2, 3.2), (0, pw, height + 1.6)),
        ("PyramidObsWallE", (2.2, top * 0.92, 3.2), (pw, 0, height + 1.6)),
        ("PyramidObsWallW", (2.2, top * 0.92, 3.2), (-pw, 0, height + 1.6)),
        ("PyramidObsWallSL", (top * 0.34, 2.2, 3.2), (-top * 0.28, -pw, height + 1.6)),
        ("PyramidObsWallSR", (top * 0.34, 2.2, 3.2), (top * 0.28, -pw, height + 1.6)),
        ("PyramidObsPedestal", (12.0, 12.0, 4.5), (0, 0, height + 2.25)),
    ):
        box(nm, sz, loc, mat, root, bevel=0.2)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, radius=6.2, location=(0, 0, height + 11.2))
    sph = bpy.context.object
    sph.name = "BronzeSphere"
    sph.data.materials.append(bronze)
    bpy.ops.object.shade_smooth()
    sph.parent = root
    for rk, rot in enumerate(((0.4, 0.2, 0.0), (1.3, -0.5, 0.7))):
        bpy.ops.mesh.primitive_torus_add(major_radius=8.4 + rk * 1.1, minor_radius=0.45,
                                         major_segments=32, minor_segments=8, location=(0, 0, height + 11.2))
        ring = bpy.context.object
        ring.name = f"BronzeRing{rk}"
        ring.rotation_euler = rot
        ring.data.materials.append(bronze)
        ring.parent = root
    # 觀星台一角的數米高大型天文望遠鏡（斜指夜空）
    box("PyramidObsScopeBase", (4.5, 4.5, 5.0), (10.5, -5.0, height + 2.5), mat, root, bevel=0.15)
    _cyl("BronzeScope", (10.5, -5.0, height + 5.5), (15.5, -13.5, height + 18.5), 1.35, 1.05, bronze, root, verts=12)
    return root


# 乾倉群配置（方位角 deg、距離 m、寬、深、高、旋轉 deg）：立於金字塔側翼與湖畔，最大仰角 ≤ 4°、遠離日落區 283°
DRYHOUSES = [
    (205.5, 650.0, 34.0, 44.0, 36.0, 18.0),
    (209.5, 735.0, 40.0, 50.0, 42.0, -12.0),
    (231.5, 535.0, 32.0, 42.0, 32.0, 32.0),
    (240.0, 615.0, 36.0, 48.0, 40.0, -24.0),
    (245.5, 555.0, 26.0, 34.0, 26.0, 8.0),
]


def build_dryhouses(ter):
    """C6：乾倉（幹倉）建築群（第 4、12 章）：高大厚壁石砌穀倉，收分主體、扶壁與重石拱頂，用來存貯脫水人皮卷。"""
    mat = stone_material("DryhouseStone", "sandstone_blocks_05", 2.5, tint=(0.88, 0.78, 0.66))
    dark = _simple_mat("DryhouseDoor", (0.015, 0.012, 0.010), rough=0.95)
    root = bpy.data.objects.new("Dryhouses", None)
    bpy.context.scene.collection.objects.link(root)
    for k, (az_d, dist, w, d, h, yaw_d) in enumerate(DRYHOUSES):
        az = math.radians(az_d)
        x, y = dist * math.sin(az), dist * math.cos(az)
        z = float(ter.height(np.array([x]), np.array([y]))[0])
        sub = bpy.data.objects.new(f"Dryhouse{k}", None)
        bpy.context.scene.collection.objects.link(sub)
        sub.parent = root
        sub.location = (x, y, z - 6.0)  # 深基座嵌入起伏地形
        sub.rotation_euler = (0, 0, -az + math.radians(yaw_d))
        # 三層收分厚壁穀倉體＋頂部石拱冠
        box(f"DryhouseBase{k}", (w, d, h * 0.45 + 6.0), (0, 0, h * 0.225 + 3.0), mat, sub, bevel=0.35)
        box(f"DryhouseMid{k}", (w * 0.88, d * 0.88, h * 0.35), (0, 0, h * 0.625 + 6.0), mat, sub, bevel=0.35)
        box(f"DryhouseRoof{k}", (w * 0.72, d * 0.76, h * 0.20), (0, 0, h * 0.90 + 6.0), mat, sub, bevel=0.4)
        # 側壁扶壁柱（表現厚重石倉結構）
        for side in (-1, 1):
            for by in (-d * 0.28, 0.0, d * 0.28):
                box(f"DryhouseBut{k}_{side}_{int(by)}", (3.2, 4.2, h * 0.68 + 6.0),
                    (side * (w * 0.48), by, h * 0.34 + 3.0), mat, sub, bevel=0.15)
        # 朝向鏡頭／湖泊的石門
        box(f"DryhousePortal{k}", (w * 0.24, 3.0, h * 0.30), (0, -d * 0.49, h * 0.15 + 6.0), dark, sub)
    return root


def build_lake():
    """C7：金字塔旁的淺水湖面（第 4、12 章）：覆蓋 terrain.lake_mask 凹盆，高程固定 LAKE_Z；
    網頁端依溫度在鏡面湖水、積塵封凍冰面與蒸發乾涸泥床間平滑過渡。"""
    az_d, dist, rx, ry, _ = terrain.LAKE
    az = math.radians(az_d)
    cx, cy = dist * math.sin(az), dist * math.cos(az)
    ang = math.radians(-az + 22.0)
    ca, sa = math.cos(ang), math.sin(ang)
    nx, ny = 48, 36
    us = np.linspace(-rx * 1.22, rx * 1.22, nx)
    vs = np.linspace(-ry * 1.22, ry * 1.22, ny)
    U, V = np.meshgrid(us, vs, indexing="ij")
    X = cx + U * ca + V * sa
    Y = cy - U * sa + V * ca
    Z = np.full_like(X, terrain.LAKE_Z)
    verts = np.stack([X.ravel(), Y.ravel(), Z.ravel()], 1).astype(np.float32)
    i, j = np.meshgrid(np.arange(nx - 1), np.arange(ny - 1), indexing="ij")
    quads = np.stack([i * ny + j, (i + 1) * ny + j, (i + 1) * ny + j + 1, i * ny + j + 1], -1).reshape(-1, 4).astype(np.int32)
    me = bpy.data.meshes.new("Lake")
    me.vertices.add(len(verts))
    me.vertices.foreach_set("co", verts.ravel())
    me.loops.add(quads.size)
    me.loops.foreach_set("vertex_index", quads.ravel())
    me.polygons.add(len(quads))
    me.polygons.foreach_set("loop_start", np.arange(len(quads), dtype=np.int32) * 4)
    me.update(calc_edges=True)
    obj = bpy.data.objects.new("Lake", me)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(_simple_mat("LakeMat", (0.05, 0.08, 0.12), rough=0.08))
    return obj


def build_pendulums(az, dist, n_frames, count=3, spacing=140.0):
    """C1 + C8：巨擺（第 4 章）：雙石塔撐起天橋、一大束多股粗麻繩吊起巨石擺錘與驅動拉索；所有巨擺完全同步擺動。"""
    stone = stone_material("PendulumStone", "sandstone_blocks_05", 2.0, tint=(0.72, 0.7, 0.72))
    bob_mat = stone_material("PendulumBob", "rock_face", 2.38, tint=(0.7, 0.66, 0.66), normal_strength=1.5)
    rope_mat = _simple_mat("HempRope", (0.24, 0.18, 0.12), rough=0.92, metal=0.0)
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
        # 地面拉索石樁（士兵合號拉動懸索的處所）
        for sy in (-1, 1):
            box(f"Bollard{i}_{sy}", (4.0, 4.0, 3.2), (x, sy * 44.0, 1.6), stone, root, bevel=0.15)
        pivot = bpy.data.objects.new(f"Pivot{i}", None)
        bpy.context.scene.collection.objects.link(pivot)
        pivot.parent = root
        pivot.location = (x, 0, H - 3)
        # C8：一大束多股粗麻繩（中心主股＋6 股外束微張）＋繞石巨索箍
        _cyl(f"Rope{i}_c", (0, 0, 0), (0, 0, -L_rope), 0.36, 0.42, rope_mat, pivot, verts=6)
        for sk in range(6):
            a = sk * math.pi / 3
            ox, oy = math.cos(a) * 0.58, math.sin(a) * 0.58
            _cyl(f"Rope{i}_{sk}", (ox * 0.75, oy * 0.75, 0), (ox * 1.35, oy * 1.35, -L_rope - 2.0),
                 0.26, 0.30, rope_mat, pivot, verts=5)
        # 左右斜向拉索（自擺錘頂環斜垂向地面拉索處，隨擺動傾斜）
        for sy in (-1, 1):
            _cyl(f"RopePull{i}_{sy}", (0, sy * 4.5, -L_rope - 3.0), (0, sy * 34.0, -L_rope - 24.0),
                 0.22, 0.16, rope_mat, pivot, verts=5)
        bpy.ops.mesh.primitive_uv_sphere_add(radius=10.0, location=(0, 0, -L_rope - 8))
        bob = bpy.context.object
        bob.name = f"Bob{i}"
        uv_box(bob)
        bob.data.materials.append(bob_mat)
        bpy.ops.object.shade_smooth()
        bob.parent = pivot
        # C1：原著「所有巨擺的擺動都是同步的」（phase = 0）；週期 4 s（縮時節奏）
        period, amp = 4.0 * FPS, math.radians(32)
        for f in range(1, n_frames + 1, 2):
            pivot.rotation_euler = (amp * math.sin(2 * math.pi * f / period), 0, 0)
            pivot.keyframe_insert("rotation_euler", index=0, frame=f)
    return root


# C9：曠野散落物（枯樹與廢棄脫水人皮卷）——避開原點 10 m 與所有太陽路徑（仰角 ≤ 4.8°、遠離日落 283°）
DEAD_TREES = [
    (211.0, 36.0, 2.7, 11),   # 西向鏡左前景（金字塔旁構圖平衡）
    (269.0, 44.0, 3.1, 23),   # 西向鏡右前景（仰角 ~4.0°，遠離日落 283°）
    (83.0, 38.0, 2.8, 37),    # 東向鏡左前景（巨擺左前）
    (138.0, 31.0, 2.5, 49),   # 東向鏡右前景（巨擺右前）
]
DEHYDRATED_SCROLLS = [
    (232.0, 14.5, 1.15, 0.4, True),    # 半展開乾纖維人皮
    (247.0, 19.0, 0.95, 1.9, False),   # 捲起皮卷
    (259.0, 16.0, 1.25, 2.7, True),
    (218.0, 23.0, 1.05, 0.9, False),
    (99.0, 15.0, 1.20, 1.2, True),     # 東向鏡前景
    (118.0, 18.5, 0.90, 2.4, False),
    (106.0, 24.0, 1.10, 0.3, True),
    (129.0, 13.5, 0.95, 3.1, False),
]


def build_props(ter):
    """C9：近中景枯樹（第 4 章）與廢棄脫水人皮卷（第 4 章）。皆依 terrain.height 落地。"""
    wood = _simple_mat("DeadWood", (0.18, 0.14, 0.10), rough=0.92)
    fiber = _simple_mat("DryFiber", (0.42, 0.33, 0.23), rough=0.90)
    root = bpy.data.objects.new("Props", None)
    bpy.context.scene.collection.objects.link(root)

    def add_branch(parent, name, p0, vec, r0, depth, rng):
        p1 = p0 + vec
        r1 = r0 * (0.58 if depth > 0 else 0.28)
        _cyl(name, p0, p1, r0, r1, wood, parent, verts=6 if depth > 0 else 5)
        if depth <= 0:
            return
        n_sub = 3 if depth == 2 else 2
        for k in range(n_sub):
            yaw = rng.uniform(0, 2 * math.pi)
            spread = rng.uniform(0.45, 0.85)
            up = rng.uniform(0.45, 0.95)
            d = Vector((math.cos(yaw) * spread, math.sin(yaw) * spread, up)).normalized()
            add_branch(parent, f"{name}_{k}", p1, d * (vec.length * rng.uniform(0.58, 0.78)), r1, depth - 1, rng)

    for idx, (az_d, dist, h, seed) in enumerate(DEAD_TREES):
        rng = np.random.default_rng(seed)
        az = math.radians(az_d)
        x, y = dist * math.sin(az), dist * math.cos(az)
        z = float(ter.height(np.array([x]), np.array([y]))[0])
        tree = bpy.data.objects.new(f"DeadTree{idx}", None)
        bpy.context.scene.collection.objects.link(tree)
        tree.parent = root
        tree.location = (x, y, z - 0.15)
        lean = Vector((rng.uniform(-0.22, 0.22), rng.uniform(-0.22, 0.22), 1.0)).normalized()
        add_branch(tree, f"DeadTree{idx}_t", Vector((0, 0, 0)), lean * (h * 0.48), 0.16, 2, rng)

    for idx, (az_d, dist, length, yaw, unrolled) in enumerate(DEHYDRATED_SCROLLS):
        az = math.radians(az_d)
        x, y = dist * math.sin(az), dist * math.cos(az)
        z = float(ter.height(np.array([x]), np.array([y]))[0])
        if unrolled:
            # 略捲曲的乾纖維薄片（貼地、邊緣微翹，像風化脫水人皮）
            nx, ny = 10, 5
            xs = np.linspace(-length * 0.5, length * 0.5, nx)
            ys = np.linspace(-0.28, 0.28, ny)
            X, Y = np.meshgrid(xs, ys, indexing="ij")
            # 兩端微捲＋不規則皺褶
            curl = 0.09 * (np.abs(Y) / 0.28) ** 2 + 0.04 * np.sin(X * 5.0 + idx) * np.cos(Y * 6.0)
            Z = curl + 0.025
            me = bpy.data.meshes.new(f"Dehydrated{idx}")
            verts = np.stack([X.ravel(), Y.ravel(), Z.ravel()], 1).astype(np.float32)
            ii, jj = np.meshgrid(np.arange(nx - 1), np.arange(ny - 1), indexing="ij")
            qs = np.stack([ii * ny + jj, (ii + 1) * ny + jj, (ii + 1) * ny + jj + 1, ii * ny + jj + 1], -1).reshape(-1, 4).astype(np.int32)
            me.vertices.add(len(verts))
            me.vertices.foreach_set("co", verts.ravel())
            me.loops.add(qs.size)
            me.loops.foreach_set("vertex_index", qs.ravel())
            me.polygons.add(len(qs))
            me.polygons.foreach_set("loop_start", np.arange(len(qs), dtype=np.int32) * 4)
            me.update(calc_edges=True)
            o = bpy.data.objects.new(f"Dehydrated{idx}", me)
            bpy.context.scene.collection.objects.link(o)
            o.location = (x, y, z + 0.01)
            o.rotation_euler = (0, 0, yaw)
            o.data.materials.append(fiber)
            o.parent = root
        else:
            # 捲成一卷的脫水人皮卷（略壓扁的粗纖維圓筒）
            bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=0.11, depth=length * 0.72,
                                                location=(x, y, z + 0.08))
            o = bpy.context.object
            o.name = f"Dehydrated{idx}"
            o.rotation_euler = (math.pi / 2, 0, yaw)
            o.scale = (1.15, 0.72, 1.0)
            o.data.materials.append(fiber)
            bpy.ops.object.shade_smooth()
            o.parent = root
    return root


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
    night = night_amount(flux, np.degrees(elev))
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
    key_socket(gain.inputs[1], 8.0 * night)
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
    key_socket(glow_gain.inputs[0], NIGHT_GLOW * night)
    is_cam = N.new("ShaderNodeLightPath").outputs["Is Camera Ray"]
    L.new(link_math(nt, "SUBTRACT", 1.0, link_math(nt, "MULTIPLY", is_cam, 0.6)), glow_gain.inputs[1])
    L.new(glow_gain.outputs[0], glow.inputs["Strength"])
    add2 = N.new("ShaderNodeAddShader")
    L.new(add.outputs[0], add2.inputs[0])
    L.new(glow.outputs[0], add2.inputs[1])
    out = N.new("ShaderNodeOutputWorld")
    L.new(add2.outputs[0], out.inputs[0])
    return elev, daylight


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


LENS = 14.0  # 全片統一超廣角 [mm]，36 mm 片幅：水平視角 104°、垂直 72°
# 分鏡（鏡頭少、長、穩）。start 為起始幀（1 起算），到下一鏡前一幀為止；yaw / pitch 為 [起, 訖] 度，
# move 為沿視線的前進量 [m]、truck 為向右的橫移量 [m]（皆以原點為中點）、height 為離地高 [m]。
# 太陽都從東（方位 65~118°）升、往西（250~290°）落：東向鏡看升起＋巨擺（120°），西向鏡看落下＋金字塔（220°），
# 切鏡放在夜裡或太陽越過頭頂時。機位都在原點 4 m 內（terrain.py 只保證這個範圍的視線與近景淨空）
SHOTS = [
    dict(start=1, name="stable", yaw=(250, 250), pitch=(11, 11), move=4.0, truck=0.0, height=(1.6, 1.6)),
    dict(start=471, name="heat", yaw=(112, 112), pitch=(13, 13), move=0.0, truck=5.0, height=(1.7, 1.7)),
    dict(start=897, name="giant_set", yaw=(255, 255), pitch=(14, 14), move=1.0, truck=0.0, height=(1.5, 4.5)),
    dict(start=1331, name="flying_rise", yaw=(94, 102), pitch=(15, 15), move=0.0, truck=0.0, height=(1.6, 1.6)),
    dict(start=1791, name="frozen", yaw=(250, 250), pitch=(13, 13), move=4.0, truck=0.0, height=(1.1, 1.1)),
    dict(start=2251, name="giant_near", yaw=(200, 200), pitch=(20, 24), move=2.0, truck=0.0, height=(1.3, 1.3)),
]


def shot_ranges(F):
    """各鏡的 [起, 訖] 幀（1 起算、含兩端）。"""
    starts = [s["start"] for s in SHOTS]
    return [[a, b] for a, b in zip(starts, [s - 1 for s in starts[1:]] + [F])]


def build_camera(F):
    scene = bpy.context.scene
    cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
    cam.data.clip_end = 20000
    cam.data.lens = LENS
    scene.collection.objects.link(cam)
    scene.camera = cam
    ranges = shot_ranges(F)
    print("=== Shots ===")
    for shot, (f0, f1) in zip(SHOTS, ranges):
        n = f1 - f0 + 1
        u = np.linspace(0, 1, n)
        ue = u * u * (3 - 2 * u)  # 緩入緩出

        def ramp(key):
            a, b = shot[key]
            return a + (b - a) * ue

        yaw, pitch = np.radians(ramp("yaw")), np.radians(ramp("pitch"))
        Y = math.radians(sum(shot["yaw"]) / 2)
        fwd = np.array([math.sin(Y), math.cos(Y), 0.0])
        right = np.array([math.cos(Y), -math.sin(Y), 0.0])
        loc = np.outer(shot["move"] * (ue - 0.5), fwd) + np.outer(shot["truck"] * (ue - 0.5), right)
        loc[:, 2] = ramp("height")
        for j in range(n):
            cam.location = loc[j]
            # Blender 相機預設看 -Z；rot_x=90° 看向 +Y，rot_z = -方位角（方位由 +Y 往 +X 量）
            cam.rotation_euler = (math.pi / 2 + pitch[j], 0.0, -yaw[j])
            cam.keyframe_insert("location", frame=f0 + j)
            cam.keyframe_insert("rotation_euler", frame=f0 + j)
        w = np.degrees(np.hypot(np.diff(yaw) * np.cos(pitch[1:]), np.diff(pitch))).max() * FPS
        print(f"{shot['name']:12s} {f0:4d}-{f1:4d} ({n / FPS:4.1f} s) yaw {shot['yaw']} pitch {shot['pitch']} max {w:.2f} deg/s")
    # 鏡頭內線性內插（動態模糊需要連續運動）；每個鏡頭最後一幀改常數，切鏡瞬間不被插值抹開
    last = {f1 for _, f1 in ranges}
    for fc in iter_fcurves(cam):
        for kp in fc.keyframe_points:
            kp.interpolation = "CONSTANT" if int(round(kp.co[0])) in last else "LINEAR"


def night_amount(flux, elev_deg):
    """夜間程度 0~1（星空、氣輝、夜間曝光）：1 − Σ 各太陽的暮光權重 × min(照度 / 0.3, 1)。
    照度先各自封頂再乘權重：巨日照度是恆紀元的數倍，不封頂時還在 -7° 就把夜晚整個抵銷，單幀由 1 跳到 0。
    權重自天文暮光 -18° 起算，日出最快（5.7°/幀，f868）時也有約 4 幀過渡。"""
    return np.clip(1 - (np.minimum(flux / 0.3, 1) * smoothstep(elev_deg, -18, 3)).sum(1), 0, 1)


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
    ter = terrain.Terrain()
    build_terrain(ter)
    elev, daylight = build_world(sky)
    build_suns(sky, elev)
    auto_exposure(sky, elev, daylight)
    # 地標方位與地形的整平區、視線走廊同源（terrain.PADS）
    az_pyr, d_pyr, _ = terrain.PADS["pyramid"]
    az_pend, d_pend, _ = terrain.PADS["pendulums"]
    build_pyramid(math.radians(az_pyr), d_pyr)
    build_dryhouses(ter)
    build_lake()
    build_pendulums(math.radians(az_pend), d_pend, F)
    build_props(ter)
    build_camera(F)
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
