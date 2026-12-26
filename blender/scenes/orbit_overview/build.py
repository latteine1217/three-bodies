"""亂紀元：由 data/frames.npz 建出 Blender 場景並算圖。

用法（參數放在 -- 之後）：
  blender --background --factory-startup --python blender/scenes/orbit_overview/build.py -- [選項]
    --preview 1 300 700   只算這幾幀的靜態預覽圖（renders/preview_XXXX.png）
    --percent 50          解析度百分比（預設 100 = 1920x1080）
    --animation           算整段 PNG 序列到 renders/frames/
    --samples 32          EEVEE 取樣數
場景存成 renders/chaotic_era_<data>.blend，可直接打開調整與播放。
"""

import argparse
import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[3]
SCALE = 4.0  # 模擬長度單位 → Blender 單位
FPS = 30
TRAIL_SUN = 150  # 太陽尾巴長度（幀）
TRAIL_PLANET = 240  # 行星尾巴較長，看得出它被不同太陽拉扯的路徑
SUN_COLORS = [(1.0, 0.82, 0.55), (1.0, 0.45, 0.18), (0.6, 0.75, 1.0)]  # 暖白、橙紅、藍白
PLANET_TRAIL_COLOR = (0.35, 0.85, 1.0)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--preview", type=int, nargs="*", default=None)
    ap.add_argument("--percent", type=int, default=100)
    ap.add_argument("--animation", action="store_true")
    ap.add_argument("--samples", type=int, default=32)
    ap.add_argument("--data", default="frames", help="讀 data/<data>.npz；輸出也以此為前綴")
    return ap.parse_args(argv)


# ---------------------------------------------------------------- materials
def emission_material(name, color, strength):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*color, 1)
    em.inputs["Strength"].default_value = strength
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(em.outputs[0], out.inputs[0])
    return mat


def trail_material(name, color, strength):
    """尾巴亮度乘上 Geometry Nodes 寫入的 fade 屬性（新=1，舊=0）。"""
    mat = emission_material(name, color, strength)
    nt = mat.node_tree
    em = nt.nodes["Emission"]
    attr = nt.nodes.new("ShaderNodeAttribute")
    attr.attribute_name = "fade"
    mul = nt.nodes.new("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    mul.inputs[1].default_value = strength
    nt.links.new(attr.outputs["Fac"], mul.inputs[0])
    nt.links.new(mul.outputs[0], em.inputs["Strength"])
    return mat


def planet_material(temps):
    """地表：程序化大陸＋海洋；依 temps（逐幀 log 照度）在冰封與熔岩之間過渡。"""
    mat = bpy.data.materials.new("Planet")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    N, L = nt.nodes, nt.links
    out = N.new("ShaderNodeOutputMaterial")
    bsdf = N.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.8
    noise = N.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 3.0
    noise.inputs["Detail"].default_value = 8.0
    land = N.new("ShaderNodeValToRGB")  # 海洋 → 陸地
    land.color_ramp.elements[0].position = 0.5
    land.color_ramp.elements[0].color = (0.02, 0.08, 0.25, 1)
    land.color_ramp.elements[1].position = 0.53
    land.color_ramp.elements[1].color = (0.18, 0.3, 0.1, 1)
    L.new(noise.outputs["Fac"], land.inputs["Fac"])

    temp = N.new("ShaderNodeValue")  # 逐幀 keyframe：<0 冷、>0 熱
    temp.label = "temperature"
    cold = N.new("ShaderNodeMapRange")  # temp ∈ [-0.5, -2] → 冰封程度 0..1
    cold.inputs["From Min"].default_value = -0.5
    cold.inputs["From Max"].default_value = -2.0
    hot = N.new("ShaderNodeMapRange")  # temp ∈ [0.7, 2] → 熔岩程度 0..1
    hot.inputs["From Min"].default_value = 0.7
    hot.inputs["From Max"].default_value = 2.0
    L.new(temp.outputs[0], cold.inputs["Value"])
    L.new(temp.outputs[0], hot.inputs["Value"])

    ice = N.new("ShaderNodeMix")
    ice.data_type = "RGBA"
    ice.inputs["B"].default_value = (0.85, 0.92, 1.0, 1)
    L.new(cold.outputs[0], ice.inputs["Factor"])
    L.new(land.outputs["Color"], ice.inputs["A"])
    scorched = N.new("ShaderNodeMix")
    scorched.data_type = "RGBA"
    scorched.inputs["B"].default_value = (0.05, 0.03, 0.02, 1)
    L.new(hot.outputs[0], scorched.inputs["Factor"])
    L.new(ice.outputs["Result"], scorched.inputs["A"])
    L.new(scorched.outputs["Result"], bsdf.inputs["Base Color"])

    lava = N.new("ShaderNodeValToRGB")  # 熔岩裂縫：雜訊的窄帶
    lava.color_ramp.elements[0].position = 0.45
    lava.color_ramp.elements[0].color = (0, 0, 0, 1)
    lava.color_ramp.elements[1].position = 0.5
    lava.color_ramp.elements[1].color = (1.0, 0.25, 0.02, 1)
    L.new(noise.outputs["Fac"], lava.inputs["Fac"])
    glow = N.new("ShaderNodeMath")
    glow.operation = "MULTIPLY"
    L.new(hot.outputs[0], glow.inputs[0])
    glow.inputs[1].default_value = 6.0
    L.new(lava.outputs["Color"], bsdf.inputs["Emission Color"])
    L.new(glow.outputs[0], bsdf.inputs["Emission Strength"])
    rim = N.new("ShaderNodeLayerWeight")  # 大氣層邊緣光：背光時仍看得到行星輪廓
    rim.inputs["Blend"].default_value = 0.35
    atmo = N.new("ShaderNodeEmission")
    atmo.inputs["Color"].default_value = (*PLANET_TRAIL_COLOR, 1)
    rim_gain = N.new("ShaderNodeMath")
    rim_gain.operation = "MULTIPLY"
    rim_gain.inputs[1].default_value = 3.0
    L.new(rim.outputs["Facing"], rim_gain.inputs[0])
    L.new(rim_gain.outputs[0], atmo.inputs["Strength"])
    add = N.new("ShaderNodeAddShader")
    L.new(bsdf.outputs[0], add.inputs[0])
    L.new(atmo.outputs[0], add.inputs[1])
    L.new(add.outputs[0], out.inputs[0])

    for f, v in enumerate(temps, start=1):
        temp.outputs[0].default_value = float(v)
        temp.outputs[0].keyframe_insert("default_value", frame=f)
    return mat


# ---------------------------------------------------------------- trails
def trail_node_group(tail_frames, width, mat):
    """只顯示 frame ∈ (now - tail, now] 的點，寬度與亮度隨年齡淡出。"""
    ng = bpy.data.node_groups.new(f"Trail_{mat.name}", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    N, L = ng.nodes, ng.links
    gin, gout = N.new("NodeGroupInput"), N.new("NodeGroupOutput")
    now = N.new("GeometryNodeInputSceneTime").outputs["Frame"]
    fr = N.new("GeometryNodeInputNamedAttribute")
    fr.data_type = "FLOAT"
    fr.inputs["Name"].default_value = "frame"

    def math(op, a, b):
        n = N.new("ShaderNodeMath")
        n.operation = op
        for i, x in enumerate((a, b)):
            if isinstance(x, (int, float)):
                n.inputs[i].default_value = x
            else:
                L.new(x, n.inputs[i])
        return n.outputs[0]

    age = math("SUBTRACT", now, fr.outputs["Attribute"])  # 0 = 最新
    hide = math("MAXIMUM", math("LESS_THAN", age, 0.0), math("GREATER_THAN", age, float(tail_frames)))
    delete = N.new("GeometryNodeDeleteGeometry")
    L.new(gin.outputs[0], delete.inputs["Geometry"])
    L.new(hide, delete.inputs["Selection"])
    to_curve = N.new("GeometryNodeMeshToCurve")
    L.new(delete.outputs[0], to_curve.inputs["Mesh"])
    fade = math("POWER", math("SUBTRACT", 1.0, math("DIVIDE", age, float(tail_frames))), 1.5)
    store = N.new("GeometryNodeStoreNamedAttribute")
    store.data_type = "FLOAT"
    store.domain = "POINT"
    store.inputs["Name"].default_value = "fade"
    L.new(to_curve.outputs[0], store.inputs["Geometry"])
    L.new(fade, store.inputs["Value"])
    circle = N.new("GeometryNodeCurvePrimitiveCircle")
    circle.inputs["Resolution"].default_value = 8
    circle.inputs["Radius"].default_value = width
    to_mesh = N.new("GeometryNodeCurveToMesh")
    L.new(store.outputs[0], to_mesh.inputs["Curve"])
    L.new(circle.outputs["Curve"], to_mesh.inputs["Profile Curve"])
    L.new(math("ADD", math("MULTIPLY", fade, 0.8), 0.2), to_mesh.inputs["Scale"])
    set_mat = N.new("GeometryNodeSetMaterial")  # 生成的幾何不會沿用物件上的材質，必須在此指定
    set_mat.inputs["Material"].default_value = mat
    L.new(to_mesh.outputs[0], set_mat.inputs["Geometry"])
    L.new(set_mat.outputs[0], gout.inputs[0])
    return ng


def make_trail(name, path, tail, width, mat):
    """path: (F,3)。每個頂點記下自己的幀號，Geometry Nodes 依目前幀數裁切。"""
    me = bpy.data.meshes.new(name)
    n = len(path)
    me.from_pydata([tuple(p) for p in path], [(i, i + 1) for i in range(n - 1)], [])
    attr = me.attributes.new("frame", "FLOAT", "POINT")
    attr.data.foreach_set("value", np.arange(1, n + 1, dtype=np.float32))
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    mod = obj.modifiers.new("Trail", "NODES")
    mod.node_group = trail_node_group(tail, width, mat)
    return obj


# ---------------------------------------------------------------- scene
def keyframe_path(obj, path, data_path="location"):
    for f, p in enumerate(path, start=1):
        setattr(obj, data_path, Vector(p))
        obj.keyframe_insert(data_path, frame=f)


def smooth(x, window):
    """沿時間軸的移動平均（邊界以端點值延伸），用於鏡頭以免抖動。"""
    pad = window // 2
    xp = np.concatenate([np.repeat(x[:1], pad, 0), x, np.repeat(x[-1:], pad, 0)])
    k = np.ones(window) / window
    return np.stack([np.convolve(xp[:, j], k, mode="valid")[: len(x)] for j in range(x.shape[1])], 1)


def build_world():
    w = bpy.data.worlds.new("Space")
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    N, L = nt.nodes, nt.links
    coord = N.new("ShaderNodeTexCoord")
    vor = N.new("ShaderNodeTexVoronoi")
    vor.inputs["Scale"].default_value = 180.0
    vor.inputs["Randomness"].default_value = 1.0
    L.new(coord.outputs["Generated"], vor.inputs["Vector"])  # world 的 Generated = 視線方向
    star = N.new("ShaderNodeMapRange")  # 只在 Voronoi 中心附近亮 → 點狀星
    star.inputs["From Min"].default_value = 0.035
    star.inputs["From Max"].default_value = 0.0
    L.new(vor.outputs["Distance"], star.inputs["Value"])
    bright = N.new("ShaderNodeMath")  # 星等不一：乘上每顆 cell 的隨機亮度
    bright.operation = "MULTIPLY"
    L.new(star.outputs[0], bright.inputs[0])
    sep = N.new("ShaderNodeSeparateColor")
    L.new(vor.outputs["Color"], sep.inputs[0])
    pw = N.new("ShaderNodeMath")
    pw.operation = "POWER"
    L.new(sep.outputs[0], pw.inputs[0])
    pw.inputs[1].default_value = 6.0
    L.new(pw.outputs[0], bright.inputs[1])
    bg = N.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.75, 0.82, 1.0, 1)
    gain = N.new("ShaderNodeMath")
    gain.operation = "MULTIPLY"
    gain.inputs[1].default_value = 3.0
    L.new(bright.outputs[0], gain.inputs[0])
    L.new(gain.outputs[0], bg.inputs["Strength"])
    out = N.new("ShaderNodeOutputWorld")
    L.new(bg.outputs[0], out.inputs[0])


def build_compositor(scene):
    ng = bpy.data.node_groups.new("Bloom", "CompositorNodeTree")
    ng.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    rl = ng.nodes.new("CompositorNodeRLayers")
    glare = ng.nodes.new("CompositorNodeGlare")
    glare.inputs["Type"].default_value = "Bloom"
    glare.inputs["Quality"].default_value = "High"
    glare.inputs["Threshold"].default_value = 1.0
    glare.inputs["Size"].default_value = 0.8
    glare.inputs["Strength"].default_value = 0.6
    out = ng.nodes.new("NodeGroupOutput")
    ng.links.new(rl.outputs["Image"], glare.inputs["Image"])
    ng.links.new(glare.outputs["Image"], out.inputs[0])
    scene.compositing_node_group = ng
    scene.render.use_compositing = True


def main():
    args = parse_args()
    data = np.load(ROOT / "data" / f"{args.data}.npz")
    meta = json.loads((ROOT / "data" / f"{args.data}.json").read_text())
    pos = data["pos"] * SCALE  # (F, 4, 3)
    mass = data["mass"]
    F = pos.shape[0]

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = args.samples
    scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
    scene.render.resolution_percentage = args.percent
    scene.render.fps = FPS
    scene.frame_start, scene.frame_end = 1, F
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - High Contrast"
    build_world()
    build_compositor(scene)

    # 視覺半徑：太陽不得大於行星實際最近距離，否則行星會「穿進」太陽
    d_ps = np.linalg.norm(pos[:, :3] - pos[:, 3:4], axis=2)  # (F,3)
    sun_r = min(0.07 * SCALE, 0.6 * d_ps.min())
    planet_r = min(0.45 * sun_r, 0.5 * (d_ps.min() - sun_r))  # 主角要看得見，但不能碰到太陽
    print(f"=== Visual radii: sun {sun_r:.3f}, planet {planet_r:.3f} (closest approach {d_ps.min():.3f}) ===")

    lum = mass**3.5  # 主序星質光關係，L ∝ M^3.5
    for i in range(3):
        bpy.ops.mesh.primitive_uv_sphere_add(radius=sun_r, segments=48, ring_count=24)
        sun = bpy.context.object
        sun.name = f"Sun{i + 1}"
        sun.data.materials.append(emission_material(f"SunMat{i + 1}", SUN_COLORS[i], 25.0))
        sun.visible_shadow = False  # 光源在球心，球殼不可擋光
        light = bpy.data.lights.new(f"SunLight{i + 1}", "POINT")
        light.energy = 120.0 * lum[i]
        light.color = SUN_COLORS[i]
        light.shadow_soft_size = sun_r
        lo = bpy.data.objects.new(f"SunLight{i + 1}", light)
        scene.collection.objects.link(lo)
        lo.parent = sun
        keyframe_path(sun, pos[:, i])
        make_trail(f"Trail{i + 1}", pos[:, i], TRAIL_SUN, 0.12 * sun_r,
                   trail_material(f"TrailMat{i + 1}", SUN_COLORS[i], 3.0))

    # 行星溫度：照度 Σ L_i / d_i²，以起始值（恆紀元）為 0 取 log10
    irr = (lum[None] / d_ps**2).sum(1)
    temps = np.log10(irr / irr[0])
    bpy.ops.mesh.primitive_uv_sphere_add(radius=planet_r, segments=48, ring_count=24)
    planet = bpy.context.object
    planet.name = "Trisolaris"
    bpy.ops.object.shade_smooth()
    planet.data.materials.append(planet_material(temps))
    keyframe_path(planet, pos[:, 3])
    spin = np.linspace(0, 2 * math.pi * F / 45, F)  # 自轉：約 1.5 秒一圈
    for f in range(F):
        planet.rotation_euler = (0.4, 0, spin[f])
        planet.keyframe_insert("rotation_euler", frame=f + 1)
    make_trail("TrailPlanet", pos[:, 3], TRAIL_PLANET, 0.25 * planet_r,
               trail_material("TrailPlanetMat", PLANET_TRAIL_COLOR, 4.0))

    # 鏡頭：看向四天體的中心，距離依張開程度調整；兩者都平滑以免晃動
    center = smooth(pos.mean(1), 61)
    spread = np.linalg.norm(pos - pos.mean(1, keepdims=True), axis=2).max(1)
    dist = smooth((2.6 * spread + 2.0)[:, None], 121)[:, 0]
    target = bpy.data.objects.new("CamTarget", None)
    scene.collection.objects.link(target)
    keyframe_path(target, center)
    cam_data = bpy.data.cameras.new("Camera")
    cam_data.lens = 35
    cam = bpy.data.objects.new("Camera", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    track = cam.constraints.new("TRACK_TO")
    track.target = target
    track.track_axis, track.up_axis = "TRACK_NEGATIVE_Z", "UP_Y"
    az = np.linspace(-0.6, 0.6, F)  # 整段緩慢繞行約 70 度
    el = math.radians(38)
    cam_path = center + dist[:, None] * np.stack(
        [np.cos(el) * np.sin(az), -np.cos(el) * np.cos(az), np.full(F, math.sin(el))], 1)
    keyframe_path(cam, cam_path)

    out_blend = ROOT / "renders" / f"chaotic_era_{args.data}.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(out_blend))
    print(f"=== Saved {out_blend} | frames {F} | seed {meta.get('sun_seed')}/{meta.get('planet_seed')} ===")

    if args.preview:
        for f in args.preview:
            scene.frame_set(f)
            scene.render.filepath = str(ROOT / "renders" / f"preview_{args.data}_{f:04d}.png")
            bpy.ops.render.render(write_still=True)
            print(f"=== Rendered preview frame {f} ===")
    if args.animation:
        scene.render.image_settings.file_format = "PNG"
        scene.render.filepath = str(ROOT / "renders" / args.data / "f_")
        bpy.ops.render.render(animation=True)
        print("=== Animation frames done ===")


if __name__ == "__main__":
    main()
