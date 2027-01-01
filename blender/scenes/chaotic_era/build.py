"""三體星地表的建模：地形、岩塊與地標，供 export_web.py 匯出給網頁。

用法：在 web/ 執行 npm run rebuild:assets -- ground（建模後接著匯出）。只跑這一步：
  blender --background --factory-startup --python-exit-code 1 --python blender/scenes/chaotic_era/build.py
場景存成 renders/pov_frames.blend。
這裡只負責幾何；外觀、天空與動畫都在網頁端。材質只用純色分辨物件，但 glb 依材質槽切分網格，材質槽不可隨意增減。
"""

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
from common.nodes import link_math  # noqa: E402
from common.paths import ROOT  # noqa: E402


def plain_material(name, color):
    """純色材質：只用來在 .blend 裡分辨物件，網頁依物件名稱重建外觀。"""
    mat = bpy.data.materials.new(name)
    mat.node_tree.nodes.clear()
    bsdf = mat.node_tree.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    mat.node_tree.links.new(bsdf.outputs[0], mat.node_tree.nodes.new("ShaderNodeOutputMaterial").inputs[0])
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
    setm.inputs["Material"].default_value = bpy.data.materials.get("Rock") or plain_material("Rock", (0.36, 0.25, 0.18))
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
    setm.inputs["Material"].default_value = plain_material("Ground", (0.48, 0.32, 0.20))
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
    # 近景只有 ~200 顆，用 subdiv 4 的成本可忽略；全部用則明顯變慢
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
    mat = plain_material("PyramidStone", (0.50, 0.42, 0.35))
    bronze = plain_material("BronzeObs", (0.24, 0.20, 0.12))
    dark = plain_material("PortalDark", (0.015, 0.012, 0.010))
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
    mat = plain_material("DryhouseStone", (0.44, 0.39, 0.33))
    dark = plain_material("DryhouseDoor", (0.015, 0.012, 0.010))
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
    obj.data.materials.append(plain_material("LakeMat", (0.05, 0.08, 0.12)))
    return obj


def build_pendulums(az, dist, count=3, spacing=140.0):
    """C1 + C8：巨擺（第 4 章）：雙石塔撐起天橋、一大束多股粗麻繩吊起巨石擺錘與驅動拉索；所有巨擺完全同步擺動。
    這裡只建靜止姿勢（Pivot 不旋轉），擺動由網頁端計算。"""
    stone = plain_material("PendulumStone", (0.36, 0.35, 0.36))
    bob_mat = plain_material("PendulumBob", (0.28, 0.26, 0.26))
    rope_mat = plain_material("HempRope", (0.24, 0.18, 0.12))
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
    wood = plain_material("DeadWood", (0.18, 0.14, 0.10))
    fiber = plain_material("DryFiber", (0.42, 0.33, 0.23))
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


# ---------------------------------------------------------------- main
def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ter = terrain.Terrain()
    build_terrain(ter)
    # 地標方位與地形的整平區、視線走廊同源（terrain.PADS）
    az_pyr, d_pyr, _ = terrain.PADS["pyramid"]
    az_pend, d_pend, _ = terrain.PADS["pendulums"]
    build_pyramid(math.radians(az_pyr), d_pyr)
    build_dryhouses(ter)
    build_lake()
    build_pendulums(math.radians(az_pend), d_pend)
    build_props(ter)

    out_blend = ROOT / "renders" / "pov_frames.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))
    print(f"=== Saved {out_blend} ===")


if __name__ == "__main__":
    main()
