"""地面視角算圖效能剖析：逐一調整元件（消融／升降品質），比較每幀算圖時間與畫質。

用法：
  blender --background renders/pov_frames.blend --python blender/scenes/chaotic_era/profile.py -- \
      --frames 300 1100 1700 2465 [--configs baseline no_rocks] [--save-dir DIR]
每個設定、每個時段：先算 1 幀暖機（含 shader 編譯，不計），再連續算 N 幀取平均，
模擬動畫算圖時的快取狀態。每個設定都重新載入 .blend，避免設定之間互相污染。
--save-dir：把每個時段的第一個量測幀存成 <DIR>/<config>_<frame>.png，供與 reference 比 PSNR。
"""

import argparse
import sys
import time

import bpy

BLEND = bpy.data.filepath


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", type=int, nargs="+", default=[300, 1100, 1700, 2465])
    ap.add_argument("--n", type=int, default=4, help="每個時段連續量測的幀數")
    ap.add_argument("--percent", type=int, default=50)
    ap.add_argument("--samples", type=int, default=16)
    ap.add_argument("--configs", nargs="+", default=None)
    ap.add_argument("--save-dir", default=None)
    return ap.parse_args(argv)


def lights():
    return [o.data for o in bpy.data.objects if o.type == "LIGHT"]


def no_shadows():
    for lt in lights():
        lt.use_shadow = False


def small_light_angle():
    # 換幀後把 angle 蓋成 0.5°，energy 等其他動畫不變（巨日時 angle 可達 ~35°，軟陰影成本可能隨之上升）
    def clamp_angle(scene, depsgraph):
        for lt in lights():
            lt.angle = 0.0087

    bpy.app.handlers.frame_change_post.append(clamp_angle)  # 載入下一個設定的 .blend 時自動清除


def no_compositor():
    bpy.context.scene.render.use_compositing = False


def flat_world():
    nt = bpy.context.scene.world.node_tree
    out = next(n for n in nt.nodes if n.type == "OUTPUT_WORLD")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.3, 0.4, 0.6, 1)
    nt.links.new(bg.outputs[0], out.inputs[0])


def simple_ground():
    mat = bpy.data.materials["Ground"]
    nt = mat.node_tree
    out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs[0], out.inputs[0])


def low_terrain():
    ng = bpy.data.node_groups["Terrain"]
    grid = next(n for n in ng.nodes if n.bl_idname == "GeometryNodeMeshGrid")
    grid.inputs["Vertices X"].default_value = grid.inputs["Vertices Y"].default_value = 100


def shadow_res_half():
    bpy.context.scene.eevee.shadow_resolution_scale = 0.5


def brightest_only():
    # 每幀只讓 energy 最大的太陽投影；另兩顆照度常只有主星的 1%，其陰影幾乎不可見
    def pick(scene, depsgraph):
        ls = lights()
        top = max(ls, key=lambda lt: lt.energy)
        for lt in ls:
            lt.use_shadow = lt is top

    bpy.app.handlers.frame_change_post.append(pick)


def eevee(**kw):
    def apply():
        for k, v in kw.items():
            setattr(bpy.context.scene.eevee, k, v)

    return apply


def no_rocks():
    ng = bpy.data.node_groups["Terrain"]
    inst = next(n for n in ng.nodes if n.bl_idname == "GeometryNodeInstanceOnPoints")
    inst.inputs["Selection"].default_value = False


def rock_subdiv(n):
    def apply():
        for node in bpy.data.node_groups["Terrain"].nodes:
            if node.bl_idname == "GeometryNodeMeshIcoSphere":
                node.inputs["Subdivisions"].default_value = n

    return apply


def terrain_res(n):
    def apply():
        ng = bpy.data.node_groups["Terrain"]
        grid = next(n for n in ng.nodes if n.bl_idname == "GeometryNodeMeshGrid")
        grid.inputs["Vertices X"].default_value = grid.inputs["Vertices Y"].default_value = n

    return apply


def samples(n):
    def apply():
        bpy.context.scene.eevee.taa_render_samples = n

    return apply


def no_motion_blur():
    bpy.context.scene.render.use_motion_blur = False


def reference():
    """品質上限：64 samples、全解析度陰影、陰影 2 rays / 12 steps。"""
    e = bpy.context.scene.eevee
    e.taa_render_samples = 64
    e.shadow_resolution_scale = 1.0
    e.shadow_ray_count, e.shadow_step_count = 2, 12


CONFIGS = {
    "reference": reference,
    "baseline": lambda: None,
    "no_shadows": no_shadows,
    "small_light_angle": small_light_angle,
    "no_compositor": no_compositor,
    "flat_world": flat_world,
    "simple_ground": simple_ground,
    "low_terrain": low_terrain,
    "shadow_res_half": shadow_res_half,
    "brightest_only": brightest_only,
    "samples8": samples(8),
    "samples32": samples(32),
    "shadow_res_quarter": eevee(shadow_resolution_scale=0.25),
    "shadow_res_full": eevee(shadow_resolution_scale=1.0),
    "shadow_steps3": eevee(shadow_step_count=3),
    "shadow_hq": eevee(shadow_resolution_scale=1.0, shadow_ray_count=2, shadow_step_count=12),
    "shadow_full_rays2": eevee(shadow_resolution_scale=1.0, shadow_ray_count=2),
    "no_fast_gi": eevee(use_fast_gi=False),
    "raytracing": eevee(use_raytracing=True),
    "no_motion_blur": no_motion_blur,
    "no_rocks": no_rocks,
    "rock_subdiv2": rock_subdiv(2),
    "rock_subdiv4": rock_subdiv(4),
    "terrain_400": terrain_res(400),
}


def measure(f0, n, save_path=None):
    scene = bpy.context.scene
    scene.frame_set(f0 - 1)
    bpy.ops.render.render(write_still=False)  # 暖機
    t0 = time.perf_counter()
    for f in range(f0, f0 + n):
        scene.frame_set(f)
        if save_path and f == f0:
            scene.render.filepath = save_path
            bpy.ops.render.render(write_still=True)
        else:
            bpy.ops.render.render(write_still=False)
    return (time.perf_counter() - t0) / n


def main():
    args = parse_args()
    results = {}
    names = args.configs or list(CONFIGS)
    for name in names:
        apply = CONFIGS[name]
        for f0 in args.frames:
            bpy.ops.wm.open_mainfile(filepath=BLEND)
            scene = bpy.context.scene
            scene.render.resolution_percentage = args.percent
            scene.eevee.taa_render_samples = args.samples
            apply()
            save = f"{args.save_dir}/{name}_{f0}.png" if args.save_dir else None
            results[(name, f0)] = measure(f0, args.n, save)
            print(f"PROFILE {name:18s} frame {f0:5d}: {results[(name, f0)]:.2f} s/frame", flush=True)

    print("=== Summary: s/frame (change vs baseline) ===")
    print("config".ljust(20) + "".join(f"f{f:<12d}" for f in args.frames))
    if ("baseline", args.frames[0]) not in results:
        return  # 只跑單一設定時（每設定獨立程序）沒有基準可比
    for name in names:
        row = name.ljust(20)
        for f0 in args.frames:
            v, b = results[(name, f0)], results[("baseline", f0)]
            row += f"{v:5.2f} ({(v - b) / b:+4.0%}) ".ljust(13)
        print(row)


if __name__ == "__main__":
    main()
